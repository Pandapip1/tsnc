import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import ts from 'typescript';

export type SourceFingerprint = {
  readonly files: readonly string[];
  readonly typescript: string;
  readonly test262: string;
  readonly sha256: string;
};

const fixedFiles: readonly string[] = [
  'packages/tsnc/src/negative-codes.ts',
  'packages/tsnc/src/frontend.ts',
  'packages/tsnc/src/goal.ts',
  'packages/tsnc/src/linking.ts',
  'packages/tsnc/src/diagnostic.ts',
  'harness/test262/negative-gap.ts',
  'harness/test262/frontmatter.ts',
  'harness/test262/fingerprint.ts',
];

export const sourceFiles = async (root: string): Promise<readonly string[]> => {
  const pass = (await readdir(join(root, 'packages/tsnc/src/early-errors'), { recursive: true }))
    .filter((name) => name.endsWith('.ts'))
    .map((name) => `packages/tsnc/src/early-errors/${name.split('\\').join('/')}`);
  return [...pass, ...fixedFiles].sort();
};

export const commitOf = (repository: string, revision: string): string =>
  execFileSync('git', ['-C', repository, 'rev-parse', revision], { encoding: 'utf8' }).trim();

export const pinnedTest262 = (root: string): string => commitOf(root, 'HEAD:harness/test262/suite');

export const fingerprint = async (root: string, test262: string): Promise<SourceFingerprint> => {
  const files = await sourceFiles(root);
  const contents = await Promise.all(files.map(async (file) => `${file}\0${await readFile(join(root, file), 'utf8')}\0`));
  const typescript = await readFile(createRequire(import.meta.url).resolve('typescript'), 'utf8');
  const sha256 = createHash('sha256').update(contents.join('')).update(`typescript:${ts.version}\0${typescript}\0test262:${test262}`).digest('hex');
  return { files, typescript: ts.version, test262, sha256 };
};
