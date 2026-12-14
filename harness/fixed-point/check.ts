import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { makeAdapter, withCompiler } from '../lib/adapter.ts';
import type { AdapterConfig } from '../lib/adapter.ts';
import { adapterConfigFromFlags, adapterOptions, adapterToArgs, adapterUsage, fail } from '../lib/cli.ts';
import { execute } from '../lib/process.ts';
import { compareResults, parseResults } from '../lib/results.ts';

const usage = `usage: node harness/fixed-point/check.ts --stage1 JSON --entry FILE --out DIR --test262 PATH... --corpus DIR [options]
  --stage1 JSON       argv (JSON string array) that runs the compiler under Node, e.g. '["node","tsnc.ts"]'
  --entry FILE        the compiler's own source entry, built as an ES module
  --module-root DIR   module root for the entry (default: its directory)
  --out DIR           stages, results and logs are written here
  --test262 PATH      test262 path run with stage 1 and stage 2 (repeatable, at least one)
  --corpus DIR        differential corpus run with stage 1 and stage 2
  --workers N         workers for the harnesses (default: 2)
the adapter is a template whose build argv contains the token {compiler}, replaced by each stage's argv
${adapterUsage}`;

const harnessRoot = resolve(dirname(new URL(import.meta.url).pathname), '..');
const maxHarnessOutputBytes = 64 * 1024 * 1024;
const harnessTimeoutMs = 6 * 60 * 60_000;

const firstDifference = (a: Buffer, b: Buffer): number => {
  const common = Math.min(a.length, b.length);
  let offset = 0;
  while (offset < common && a[offset] === b[offset]) offset += 1;
  return offset;
};

const stringArray = (text: string, what: string): readonly string[] => {
  const parsed: unknown = JSON.parse(text);
  return Array.isArray(parsed) && parsed.length > 0 && parsed.every((item): item is string => typeof item === 'string')
    ? parsed
    : fail(`${what} must be a non-empty JSON array of strings`);
};

const buildStage = async (
  config: AdapterConfig,
  compiler: readonly string[],
  entry: string,
  moduleRoot: string,
  output: string,
): Promise<string> => {
  const built = await makeAdapter(withCompiler(config, compiler)).build({
    kind: 'module',
    source: entry,
    moduleRoot,
    preludes: [],
    output,
  });
  return built.outcome.tag === 'exited' && built.outcome.status === 0
    ? output
    : fail(`building ${output} failed: ${JSON.stringify(built.outcome)}`);
};

const runHarness = async (script: string, args: readonly string[]): Promise<void> => {
  const outcome = await execute([process.execPath, join(harnessRoot, script), ...args], {
    timeoutMs: harnessTimeoutMs,
    maxOutputBytes: maxHarnessOutputBytes,
  });
  if (outcome.tag !== 'exited' || outcome.status !== 0) fail(`${script} failed: ${JSON.stringify(outcome)}`);
  else process.stdout.write(`  ${outcome.stdout}`);
};

const { values } = parseArgs({
  options: {
    ...adapterOptions,
    stage1: { type: 'string' },
    entry: { type: 'string' },
    'module-root': { type: 'string' },
    out: { type: 'string' },
    test262: { type: 'string', multiple: true, default: [] },
    corpus: { type: 'string' },
    workers: { type: 'string', default: '2' },
    help: { type: 'boolean', default: false },
  },
});
if (values.help) {
  process.stdout.write(`${usage}\n`);
} else {
  const stage1 = stringArray(values.stage1 ?? fail(usage), '--stage1');
  const entry = resolve(values.entry ?? fail(usage));
  const out = resolve(values.out ?? fail(usage));
  const corpus = values.corpus ?? fail(usage);
  const test262 = values.test262.length > 0 ? values.test262 : fail(usage);
  const moduleRoot = resolve(values['module-root'] ?? dirname(entry));
  const config = adapterConfigFromFlags(values);
  mkdirSync(out, { recursive: true });
  const stage2 = await buildStage(config, stage1, entry, moduleRoot, join(out, 'stage2'));
  const stage3 = await buildStage(config, [stage2], entry, moduleRoot, join(out, 'stage3'));
  const bytes2 = readFileSync(stage2);
  const bytes3 = readFileSync(stage3);
  const identical = bytes2.equals(bytes3);
  process.stdout.write(
    identical
      ? 'fixed point: stage2 and stage3 are byte-identical\n'
      : `fixed point: stage2 and stage3 DIFFER, first differing byte offset ${firstDifference(bytes2, bytes3)} (sizes ${bytes2.length}, ${bytes3.length})\n`,
  );
  const stages = [
    ['stage1', stage1],
    ['stage2', [stage2]],
  ] as const;
  const suites = [
    { name: 'test262', script: 'test262/run.ts', paths: test262 },
    { name: 'diff', script: 'diff/run.ts', paths: [corpus] },
  ];
  const regressions: string[] = [];
  for (const suite of suites) {
    for (const [stage, argv] of stages) {
      process.stdout.write(`${suite.name} with ${stage}\n`);
      await runHarness(suite.script, [
        '--results', join(out, `${stage}.${suite.name}.tsv`),
        '--workers', values.workers,
        ...adapterToArgs(withCompiler(config, argv)),
        ...suite.paths,
      ]);
    }
    const base = parseResults(readFileSync(join(out, `stage1.${suite.name}.tsv`), 'utf8'));
    const other = parseResults(readFileSync(join(out, `stage2.${suite.name}.tsv`), 'utf8'));
    const comparison = compareResults(base, other);
    process.stdout.write(`${suite.name}: stage2 regressions against stage1: ${comparison.regressions.length}\n`);
    comparison.regressions.forEach((line) => process.stdout.write(`  ${line}\n`));
    regressions.push(...comparison.regressions);
  }
  process.exitCode = identical && regressions.length === 0 ? 0 : 1;
}
