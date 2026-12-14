import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import type { EntryKind } from '../../lib/adapter.ts';
import type { Phase } from '../../lib/error-report.ts';
import { encodeStandinReport } from '../../lib/report-formats.ts';

export const readSource = (path: string): string => {
  const text = readFileSync(path, 'utf8');
  return /\.[mc]?ts$/.test(path) ? stripTypeScriptTypes(text) : text;
};

export const errorType = (error: unknown): string =>
  typeof error === 'object' && error !== null
    ? typeof (error as { constructor?: { name?: unknown } }).constructor?.name === 'string'
      ? String((error as { constructor: { name: string } }).constructor.name)
      : 'Object'
    : typeof error;

export const describeError = (error: unknown): string =>
  error instanceof Error ? (error.stack ?? error.message) : String(error);

export const reportText = (phase: Phase, error: unknown): string =>
  `${describeError(error)}\n${encodeStandinReport({ phase, type: errorType(error) })}\n`;

const commonjsParameters = ['exports', 'require', 'module', '__filename', '__dirname'];

export const parseCheck = (kind: EntryKind, path: string): Error | null => {
  try {
    const text = readSource(path);
    if (kind === 'script') new vm.Script(text, { filename: path });
    else if (kind === 'commonjs') vm.compileFunction(text, commonjsParameters, { filename: path });
    else new vm.SourceTextModule(text, { identifier: path });
    return null;
  } catch (error) {
    return error as Error;
  }
};
