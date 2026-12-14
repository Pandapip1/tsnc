import { parseArgs } from 'node:util';
import type { EntryKind } from '../../lib/adapter.ts';
import { buildStandin } from './build-lib.ts';

const kinds: readonly EntryKind[] = ['script', 'module', 'commonjs'];

const isKind = (value: string | undefined): value is EntryKind => kinds.includes(value as EntryKind);

export const runBuildCli = (argv: readonly string[], stamp: string): void => {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      kind: { type: 'string' },
      'module-root': { type: 'string' },
      prelude: { type: 'string', multiple: true, default: [] },
    },
  });
  const [source, output, ...extra] = positionals;
  const moduleRoot = values['module-root'];
  if (source === undefined || output === undefined || extra.length > 0 || !isKind(values.kind) || moduleRoot === undefined) {
    process.stderr.write('usage: --kind script|module|commonjs --module-root DIR [--prelude FILE]... SOURCE OUTPUT\n');
    process.exitCode = 2;
    return;
  }
  const result = buildStandin({ kind: values.kind, moduleRoot, preludes: values.prelude, source, output }, stamp);
  process.stderr.write(result.stderr);
  process.exitCode = result.status;
};
