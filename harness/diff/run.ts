import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { makeAdapter } from '../lib/adapter.ts';
import type { CompilerAdapter, EntryKind } from '../lib/adapter.ts';
import { adapterConfigFromFlags, adapterOptions, adapterUsage, fail, parsePositiveInt } from '../lib/cli.ts';
import { mapPool } from '../lib/pool.ts';
import { defaultMaxOutputBytes, execute } from '../lib/process.ts';
import { formatTally, serializeDetails, serializeResults } from '../lib/results.ts';
import type { DetailLine, ResultLine } from '../lib/results.ts';
import { describeDiff, judgeDiff } from './judge.ts';
import type { DiffVerdict } from './judge.ts';

const usage = `usage: node harness/diff/run.ts --results FILE [options] CORPUS_DIR
  CORPUS_DIR       directory of .js .ts .mjs .mts .cjs .cts programs; each is built as an ES module or CommonJS exactly as node loads it
  --results FILE   results file (id, mode, outcome per line); details go to FILE.detail.jsonl
  --workers N      parallel workers (default: 2)
  --work-dir DIR   scratch directory (default: system temp)
  --node-timeout MS  timeout for the Node reference run (default: 20000)
compared exactly: exit status, stdout, and the first line of stderr
${adapterUsage}`;

const programs = (path: string): readonly string[] =>
  statSync(path).isDirectory()
    ? readdirSync(path, { withFileTypes: true })
        .sort((a, b) => (a.name < b.name ? -1 : 1))
        .flatMap((entry) => programs(join(path, entry.name)))
    : /\.(js|ts|mjs|mts|cjs|cts)$/.test(path)
      ? [path]
      : [];

const hookPath = join(dirname(new URL(import.meta.url).pathname), 'node-format.ts');

const kindOfFormat = (format: string): Exclude<EntryKind, 'script'> | null =>
  format.startsWith('module') ? 'module' : format.startsWith('commonjs') ? 'commonjs' : null;

const loadedKind = (formatFile: string, path: string): Exclude<EntryKind, 'script'> | null => {
  const url = pathToFileURL(path).href;
  const line = readFileSync(formatFile, 'utf8')
    .split('\n')
    .find((candidate) => candidate.startsWith(`${url}\t`));
  return line === undefined ? null : kindOfFormat(line.slice(url.length + 1));
};

const compare = async (
  adapter: CompilerAdapter,
  workRoot: string,
  nodeTimeoutMs: number,
  path: string,
): Promise<DiffVerdict> => {
  const dir = mkdtempSync(join(workRoot, 'prog-'));
  try {
    const output = join(dir, 'exe');
    const formatFile = join(dir, 'format.tsv');
    writeFileSync(formatFile, '');
    const reference = await execute([process.execPath, '--no-warnings', '--import', hookPath, path], {
      timeoutMs: nodeTimeoutMs,
      maxOutputBytes: defaultMaxOutputBytes,
      env: { TSNC_FORMAT_FILE: formatFile },
    });
    const kind = loadedKind(formatFile, path);
    if (kind === null)
      return { tag: 'fail', reason: { tag: 'no-module-kind', detail: readFileSync(formatFile, 'utf8') || 'nothing was loaded' } };
    const build = await adapter.build({ kind, source: path, moduleRoot: dirname(path), preludes: [], output });
    const compiled = build.outcome.tag === 'exited' && build.outcome.status === 0 ? await adapter.run(output) : null;
    return judgeDiff({ reference, build, compiled });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    ...adapterOptions,
    results: { type: 'string' },
    workers: { type: 'string', default: '2' },
    'work-dir': { type: 'string', default: join(tmpdir(), 'tsnc-harness') },
    'node-timeout': { type: 'string', default: '20000' },
    help: { type: 'boolean', default: false },
  },
});
if (values.help) {
  process.stdout.write(`${usage}\n`);
} else {
  const resultsPath = values.results ?? fail(usage);
  const [corpus, ...extra] = positionals;
  if (corpus === undefined || extra.length > 0) fail(usage);
  const root = resolve(corpus as string);
  const adapter = makeAdapter(adapterConfigFromFlags(values));
  const files = programs(root);
  mkdirSync(values['work-dir'], { recursive: true });
  const workRoot = mkdtempSync(join(values['work-dir'], 'diff-'));
  const nodeTimeoutMs = parsePositiveInt(values['node-timeout'], '--node-timeout');
  const verdicts = await mapPool(files, parsePositiveInt(values.workers, '--workers'), (file) =>
    compare(adapter, workRoot, nodeTimeoutMs, file),
  );
  rmSync(workRoot, { recursive: true, force: true });
  const lines: readonly ResultLine[] = files.map((file, index) => ({
    id: relative(root, file),
    mode: 'diff',
    outcome: (verdicts[index] as DiffVerdict).tag,
  }));
  const details: readonly DetailLine[] = lines.map((line, index) => ({
    ...line,
    detail: describeDiff(verdicts[index] as DiffVerdict),
  }));
  mkdirSync(dirname(resolve(resultsPath)), { recursive: true });
  writeFileSync(resultsPath, serializeResults(lines));
  writeFileSync(`${resultsPath}.detail.jsonl`, serializeDetails(details));
  process.stdout.write(`${formatTally(lines)}\n`);
}
