import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { makeAdapter } from '../lib/adapter.ts';
import type { CompilerAdapter } from '../lib/adapter.ts';
import { adapterConfigFromFlags, adapterOptions, adapterUsage, fail, parsePositiveInt } from '../lib/cli.ts';
import { mapPool } from '../lib/pool.ts';
import { formatTally, serializeDetails, serializeResults } from '../lib/results.ts';
import type { DetailLine, Mode, ResultLine } from '../lib/results.ts';
import { modesOf, parseFrontmatter } from './frontmatter.ts';
import type { Meta } from './frontmatter.ts';
import { describeFail, judge } from './judge.ts';
import type { Verdict } from './judge.ts';

const here = dirname(new URL(import.meta.url).pathname);

const usage = `usage: node harness/test262/run.ts --results FILE [options] [PATH...]
  PATH             test files or directories, absolute, relative to cwd, or relative to the suite (required; pass test to run everything)
  --results FILE   results file (id, mode, outcome per line); details go to FILE.detail.jsonl
  --suite DIR      test262 checkout (default: harness/test262/suite)
  --workers N      parallel workers (default: 2)
  --work-dir DIR   scratch directory (default: system temp)
${adapterUsage}`;

interface Job {
  readonly id: string;
  readonly path: string;
  readonly mode: Mode;
  readonly meta: Meta;
  readonly source: Buffer;
}

interface Finished {
  readonly job: Pick<Job, 'id' | 'mode'>;
  readonly verdict: Verdict;
}

const walk = (path: string): readonly string[] =>
  statSync(path).isDirectory()
    ? readdirSync(path, { withFileTypes: true })
        .sort((a, b) => (a.name < b.name ? -1 : 1))
        .flatMap((entry) => walk(join(path, entry.name)))
    : path.endsWith('.js') && !path.includes('_FIXTURE')
      ? [path]
      : [];

const resolveSelection = (suite: string, selection: string): string => {
  const candidates = [resolve(selection), resolve(suite, selection)];
  return candidates.find(existsSync) ?? fail(`no such test path: ${selection}`);
};

const harnessCache = new Map<string, Buffer>();
const harnessFile = (suite: string, name: string): Buffer => {
  const cached = harnessCache.get(name);
  if (cached !== undefined) return cached;
  const content = readFileSync(join(suite, 'harness', name));
  harnessCache.set(name, content);
  return content;
};

const preludeFor = (suite: string, meta: Meta): Buffer => {
  const names = [
    'assert.js',
    'sta.js',
    ...(meta.flags.has('async') ? ['doneprintHandle.js'] : []),
    ...meta.includes,
  ];
  return Buffer.concat(names.flatMap((name) => [harnessFile(suite, name), Buffer.from('\n')]));
};

const executeJob = async (
  adapter: CompilerAdapter,
  suite: string,
  workRoot: string,
  job: Job,
): Promise<Verdict> => {
  const dir = mkdtempSync(join(workRoot, 'job-'));
  try {
    const output = join(dir, 'exe');
    const moduleRoot = dirname(job.path);
    const input = (() => {
      switch (job.mode) {
        case 'raw':
          return { kind: 'script', source: job.path, moduleRoot, preludes: [], output } as const;
        case 'module': {
          if (job.meta.flags.has('raw')) return { kind: 'module', source: job.path, moduleRoot, preludes: [], output } as const;
          const prelude = join(dir, 'prelude.js');
          writeFileSync(prelude, preludeFor(suite, job.meta));
          return { kind: 'module', source: job.path, moduleRoot, preludes: [prelude], output } as const;
        }
        default: {
          const source = join(dir, 'test.js');
          const strict = job.mode === 'strict' ? Buffer.from('"use strict";\n') : Buffer.alloc(0);
          writeFileSync(source, Buffer.concat([strict, preludeFor(suite, job.meta), job.source]));
          return { kind: 'script', source, moduleRoot, preludes: [], output } as const;
        }
      }
    })();
    const build = await adapter.build(input);
    const run = build.outcome.tag === 'exited' && build.outcome.status === 0 ? await adapter.run(output) : null;
    return judge(job.meta.negative, job.meta.flags.has('async'), { build, run });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const decide = async (
  adapter: CompilerAdapter,
  suite: string,
  workRoot: string,
  job: Job,
): Promise<Finished> => {
  const missingInclude = job.meta.includes.find((name) => !existsSync(join(suite, 'harness', name)));
  const verdict: Verdict =
    job.meta.flags.has('CanBlockIsFalse')
      ? { tag: 'inapplicable', why: 'test needs [[CanBlock]] false, the host has true' }
      : missingInclude !== undefined
        ? { tag: 'fail', reason: { tag: 'missing-include', name: missingInclude } }
        : await executeJob(adapter, suite, workRoot, job).catch(
            (error: unknown): Verdict => ({
              tag: 'fail',
              reason: { tag: 'harness-io-error', message: error instanceof Error ? error.message : String(error) },
            }),
          );
  return { job: { id: job.id, mode: job.mode }, verdict };
};

const detailOf = (verdict: Verdict): string => {
  switch (verdict.tag) {
    case 'pass': return '';
    case 'fail': return describeFail(verdict.reason).slice(0, 2000);
    case 'timeout': return `${verdict.stage} timed out`;
    case 'inapplicable': return verdict.why;
  }
};

const planJobs = (suite: string, files: readonly string[]): { readonly jobs: readonly Job[]; readonly broken: readonly Finished[] } => {
  const planned = files.map((path) => {
    const id = relative(suite, path);
    const source = readFileSync(path);
    const parsed = parseFrontmatter(source.toString('latin1'));
    if (parsed.tag === 'invalid') return { id, problem: parsed.message } as const;
    const modes = modesOf(parsed.meta.flags);
    if (modes.tag === 'invalid') return { id, problem: modes.message } as const;
    return { id, jobs: modes.modes.map((mode): Job => ({ id, path, mode, meta: parsed.meta, source })) } as const;
  });
  return {
    jobs: planned.flatMap((entry) => ('jobs' in entry ? entry.jobs : [])),
    broken: planned.flatMap((entry) =>
      'problem' in entry
        ? [{ job: { id: entry.id, mode: 'sloppy' as const }, verdict: { tag: 'fail', reason: { tag: 'invalid-metadata', message: entry.problem } } as const }]
        : [],
    ),
  };
};

const main = async (): Promise<number> => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ...adapterOptions,
      results: { type: 'string' },
      suite: { type: 'string', default: join(here, 'suite') },
      workers: { type: 'string', default: '2' },
      'work-dir': { type: 'string', default: join(tmpdir(), 'tsnc-harness') },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) return (process.stdout.write(`${usage}\n`), 0);
  const resultsPath = values.results ?? fail(usage);
  const workers = parsePositiveInt(values.workers, '--workers');
  const suite = resolve(values.suite);
  const adapter = makeAdapter(adapterConfigFromFlags(values));
  const selections = positionals.length > 0 ? positionals : fail(usage);
  const files = [...new Set(selections.flatMap((selection) => walk(resolveSelection(suite, selection))))].sort();
  const { jobs, broken } = planJobs(suite, files);
  mkdirSync(values['work-dir'], { recursive: true });
  const workRoot = mkdtempSync(join(values['work-dir'], 'run-'));
  const finished = await mapPool(jobs, workers, (job) => decide(adapter, suite, workRoot, job));
  rmSync(workRoot, { recursive: true, force: true });
  const all = [...broken, ...finished];
  const lines: readonly ResultLine[] = all.map(({ job, verdict }) => ({ id: job.id, mode: job.mode, outcome: verdict.tag }));
  const details: readonly DetailLine[] = all.map(({ job, verdict }) => ({
    id: job.id,
    mode: job.mode,
    outcome: verdict.tag,
    detail: detailOf(verdict),
  }));
  mkdirSync(dirname(resolve(resultsPath)), { recursive: true });
  writeFileSync(resultsPath, serializeResults(lines));
  writeFileSync(`${resultsPath}.detail.jsonl`, serializeDetails(details));
  process.stdout.write(`${formatTally(lines)}\n`);
  return 0;
};

process.exitCode = await main();
