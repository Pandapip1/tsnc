import { defaultMaxOutputBytes, execute } from './process.ts';
import type { ErrorReport } from './error-report.ts';
import { decodeReport, reportFormats } from './report-formats.ts';
import type { ReportFormat } from './report-formats.ts';
import type { ProcessOutcome } from './process.ts';

export type EntryKind = 'script' | 'module' | 'commonjs';

export interface BuildInput {
  readonly kind: EntryKind;
  readonly source: string;
  readonly moduleRoot: string;
  readonly preludes: readonly string[];
  readonly output: string;
}

export interface Observation {
  readonly outcome: ProcessOutcome;
  readonly report: ErrorReport | null;
}

export interface CompilerAdapter {
  readonly build: (input: BuildInput) => Promise<Observation>;
  readonly run: (executable: string) => Promise<Observation>;
}

export interface AdapterConfig {
  readonly build: readonly string[];
  readonly preludeArgs: readonly string[];
  readonly run: readonly string[];
  readonly reportFormat: ReportFormat;
  readonly buildTimeoutMs: number;
  readonly runTimeoutMs: number;
}

export type ConfigResult =
  | { readonly tag: 'ok'; readonly config: AdapterConfig }
  | { readonly tag: 'invalid'; readonly message: string };

const buildPlaceholders = ['source', 'output', 'kind', 'moduleRoot'];
const preludePlaceholders = ['prelude'];
const runPlaceholders = ['output'];

const placeholdersIn = (token: string): readonly string[] =>
  [...token.matchAll(/\{([A-Za-z]+)\}/g)].map((match) => match[1] ?? '');

const unknownPlaceholders = (
  tokens: readonly string[],
  allowed: readonly string[],
): readonly string[] => tokens.flatMap(placeholdersIn).filter((name) => !allowed.includes(name));

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

export const validateConfig = (raw: unknown): ConfigResult => {
  if (typeof raw !== 'object' || raw === null) return { tag: 'invalid', message: 'adapter config must be an object' };
  const record = raw as Record<string, unknown>;
  const { build, run, reportFormat, preludeArgs = [], buildTimeoutMs = 120_000, runTimeoutMs = 20_000 } = record;
  if (!reportFormats.includes(reportFormat as ReportFormat))
    return { tag: 'invalid', message: `reportFormat must be one of ${reportFormats.join(', ')}` };
  if (!isStringArray(build) || build.length === 0) return { tag: 'invalid', message: 'build must be a non-empty string array' };
  if (!isStringArray(run) || run.length === 0) return { tag: 'invalid', message: 'run must be a non-empty string array' };
  if (!isStringArray(preludeArgs)) return { tag: 'invalid', message: 'preludeArgs must be a string array' };
  if (typeof buildTimeoutMs !== 'number' || typeof runTimeoutMs !== 'number')
    return { tag: 'invalid', message: 'timeouts must be numbers' };
  const unknown = [
    ...unknownPlaceholders(build, [...buildPlaceholders, 'compiler']),
    ...unknownPlaceholders(preludeArgs, preludePlaceholders),
    ...unknownPlaceholders(run, runPlaceholders),
  ];
  if (unknown.length > 0) return { tag: 'invalid', message: `unknown placeholders: ${unknown.join(', ')}` };
  return { tag: 'ok', config: { build, preludeArgs, run, reportFormat: reportFormat as ReportFormat, buildTimeoutMs, runTimeoutMs } };
};

export const expand = (template: readonly string[], values: Readonly<Record<string, string>>): readonly string[] =>
  template.map((token) => token.replace(/\{([A-Za-z]+)\}/g, (whole, name: string) => values[name] ?? whole));

export const withCompiler = (config: AdapterConfig, compiler: readonly string[]): AdapterConfig => ({
  ...config,
  build: config.build.flatMap((token) => (token === '{compiler}' ? compiler : [token])),
});

export const buildArgv = (config: AdapterConfig, input: BuildInput): readonly string[] => [
  ...expand(config.build, {
    source: input.source,
    output: input.output,
    kind: input.kind,
    moduleRoot: input.moduleRoot,
  }),
  ...input.preludes.flatMap((prelude) => expand(config.preludeArgs, { prelude })),
];

const observe = (format: ReportFormat, outcome: ProcessOutcome): Observation => ({
  outcome,
  report: outcome.tag === 'spawn-failed' ? null : decodeReport(format, outcome.stderr),
});

export const makeAdapter = (config: AdapterConfig): CompilerAdapter => ({
  build: async (input) =>
    observe(
      config.reportFormat,
      await execute(buildArgv(config, input), { timeoutMs: config.buildTimeoutMs, maxOutputBytes: defaultMaxOutputBytes }),
    ),
  run: async (executable) =>
    observe(
      config.reportFormat,
      await execute(expand(config.run, { output: executable }), {
        timeoutMs: config.runTimeoutMs,
        maxOutputBytes: defaultMaxOutputBytes,
      }),
    ),
});
