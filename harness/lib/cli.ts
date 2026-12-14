import { readFileSync } from 'node:fs';
import { validateConfig } from './adapter.ts';
import type { AdapterConfig } from './adapter.ts';

export const adapterOptions = {
  adapter: { type: 'string' },
  build: { type: 'string' },
  'prelude-args': { type: 'string' },
  run: { type: 'string' },
  'report-format': { type: 'string' },
  'build-timeout': { type: 'string' },
  'run-timeout': { type: 'string' },
} as const;

export const adapterUsage = `adapter (one of):
  --adapter FILE            JSON adapter config
  --build JSON --run JSON   argv templates as JSON string arrays
    --report-format FORMAT [--prelude-args JSON] [--build-timeout MS] [--run-timeout MS]
build placeholders: {source} {output} {kind} {moduleRoot}; prelude-args placeholder: {prelude}; run placeholder: {output}`;

export interface AdapterFlags {
  readonly adapter?: string | undefined;
  readonly build?: string | undefined;
  readonly 'prelude-args'?: string | undefined;
  readonly run?: string | undefined;
  readonly 'report-format'?: string | undefined;
  readonly 'build-timeout'?: string | undefined;
  readonly 'run-timeout'?: string | undefined;
}

export const fail = (message: string): never => {
  process.stderr.write(`${message}\n`);
  return process.exit(2);
};

const decode = (text: string, what: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return fail(`${what} is not valid JSON: ${text}`);
  }
};

export const adapterConfigFromFlags = (flags: AdapterFlags): AdapterConfig => {
  const inline = [flags.build, flags['prelude-args'], flags.run, flags['report-format'], flags['build-timeout'], flags['run-timeout']];
  const raw: unknown =
    flags.adapter !== undefined
      ? inline.some((value) => value !== undefined)
        ? fail('--adapter excludes the inline adapter flags')
        : decode(readFileSync(flags.adapter, 'utf8'), flags.adapter)
      : {
          build: flags.build === undefined ? undefined : decode(flags.build, '--build'),
          run: flags.run === undefined ? undefined : decode(flags.run, '--run'),
          reportFormat: flags['report-format'],
          ...(flags['prelude-args'] === undefined ? {} : { preludeArgs: decode(flags['prelude-args'], '--prelude-args') }),
          ...(flags['build-timeout'] === undefined ? {} : { buildTimeoutMs: Number(flags['build-timeout']) }),
          ...(flags['run-timeout'] === undefined ? {} : { runTimeoutMs: Number(flags['run-timeout']) }),
        };
  const result = validateConfig(raw);
  return result.tag === 'ok' ? result.config : fail(`invalid adapter: ${result.message}`);
};

export const adapterToArgs = (config: AdapterConfig): readonly string[] => [
  '--build', JSON.stringify(config.build),
  '--prelude-args', JSON.stringify(config.preludeArgs),
  '--run', JSON.stringify(config.run),
  '--report-format', config.reportFormat,
  '--build-timeout', String(config.buildTimeoutMs),
  '--run-timeout', String(config.runTimeoutMs),
];

export const parsePositiveInt = (text: string, what: string): number => {
  const value = Number(text);
  return Number.isInteger(value) && value > 0 ? value : fail(`${what} must be a positive integer`);
};
