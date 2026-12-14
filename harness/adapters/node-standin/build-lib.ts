import { chmodSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { reportText, parseCheck } from './source.ts';
import type { EntryKind } from '../../lib/adapter.ts';

export interface StandinBuild {
  readonly kind: EntryKind;
  readonly moduleRoot: string;
  readonly preludes: readonly string[];
  readonly source: string;
  readonly output: string;
}

const hostPath = join(dirname(new URL(import.meta.url).pathname), 'host.ts');

const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

export const buildStandin = (build: StandinBuild, stamp: string): { readonly status: number; readonly stderr: string } => {
  const failures = [...build.preludes.map((prelude) => parseCheck('script', prelude)), parseCheck(build.kind, build.source)];
  const failure = failures.find((error): error is Error => error !== null);
  if (failure !== undefined) return { status: 1, stderr: reportText('parse', failure) };
  const command = [
    process.execPath,
    '--expose-gc',
    '--allow-natives-syntax',
    '--experimental-vm-modules',
    '--no-warnings',
    hostPath,
    '--kind',
    build.kind,
    '--module-root',
    resolve(build.moduleRoot),
    ...build.preludes.flatMap((prelude) => ['--prelude', resolve(prelude)]),
    resolve(build.source),
  ];
  writeFileSync(build.output, `#!/bin/sh\n# stamp: ${stamp}\nexec ${command.map(quote).join(' ')} -- "$@"\n`);
  chmodSync(build.output, 0o755);
  return { status: 0, stderr: '' };
};
