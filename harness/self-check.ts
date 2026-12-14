import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execute } from './lib/process.ts';
import type { ProcessOutcome } from './lib/process.ts';
import { compareResults, parseResults } from './lib/results.ts';

const here = dirname(new URL(import.meta.url).pathname);
const root = resolve(here, '..');
process.chdir(root);

const standin = ['--adapter', 'harness/adapters/node-standin/adapter.json'];
const fakeCompiler = ['--adapter', 'harness/adapters/fake-compiler/adapter.json'];
const stage1 = (script: string): string =>
  JSON.stringify(['node', '--experimental-vm-modules', '--no-warnings', `harness/adapters/fake-compiler/${script}`]);

const slice = readFileSync(join(here, 'self-check', 'slice.txt'), 'utf8')
  .split('\n')
  .filter((line) => line !== '');
const corpus = 'harness/diff/seed';
const expected = (name: string): string => readFileSync(join(here, 'self-check', name), 'utf8');

const run = (script: string, args: readonly string[]): Promise<ProcessOutcome> =>
  execute([process.execPath, join(here, script), ...args], { timeoutMs: 60 * 60_000, maxOutputBytes: 64 * 1024 * 1024 });

const exitStatus = (outcome: ProcessOutcome): number => (outcome.tag === 'exited' ? outcome.status : -1);

const problems: string[] = [];
const check = (name: string, ok: boolean, detail: string): void => {
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${name}\n`);
  if (!ok) problems.push(`${name}: ${detail}`);
};

const work = mkdtempSync(join(tmpdir(), 'tsnc-self-check-'));
mkdirSync(work, { recursive: true });
try {
  const suites = [
    { name: 'test262', script: 'test262/run.ts', paths: slice, golden: 'expected.test262.tsv' },
    { name: 'diff', script: 'diff/run.ts', paths: [corpus], golden: 'expected.diff.tsv' },
  ];
  for (const suite of suites) {
    const results = join(work, `${suite.name}.tsv`);
    const outcome = await run(suite.script, ['--results', results, ...standin, ...suite.paths]);
    const produced = exitStatus(outcome) === 0 ? readFileSync(results, 'utf8') : '';
    const comparison = compareResults(parseResults(expected(suite.golden)), parseResults(produced));
    check(
      `${suite.name} results match ${suite.golden}`,
      produced === expected(suite.golden),
      JSON.stringify({ exit: exitStatus(outcome), comparison }),
    );
  }

  const base = parseResults(expected('expected.test262.tsv'));
  const firstPass = base.findIndex((line) => line.outcome === 'pass');
  const injected = base.map((line, index) => (index === firstPass ? { ...line, outcome: 'fail' as const } : line));
  check('compare reports an injected regression', compareResults(base, injected).regressions.length === 1, 'no regression reported');
  check('compare reports a missing test', compareResults(base, base.slice(1)).regressions.length === 1, 'missing test not reported');

  const fixedPoint = async (script: string): Promise<ProcessOutcome> =>
    run('fixed-point/check.ts', [
      '--stage1', stage1(script),
      '--entry', `harness/adapters/fake-compiler/${script}`,
      '--out', join(work, `fixed-point-${script}`),
      ...fakeCompiler,
      '--test262', 'test/language/statements/for-of/array.js',
      '--corpus', corpus,
    ]);
  const stable = await fixedPoint('main.ts');
  check('fixed point holds for the deterministic compiler', exitStatus(stable) === 0, JSON.stringify(stable));
  const unstable = await fixedPoint('unstable.ts');
  check(
    'fixed point detects the non-deterministic compiler',
    exitStatus(unstable) === 1 && unstable.tag === 'exited' && unstable.stdout.includes('DIFFER'),
    JSON.stringify(unstable),
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}

process.stdout.write(problems.length === 0 ? 'self-check passed\n' : `self-check failed\n${problems.join('\n')}\n`);
process.exitCode = problems.length === 0 ? 0 : 1;
