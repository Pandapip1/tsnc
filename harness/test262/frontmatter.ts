import { parse } from 'yaml';
import type { Phase } from '../lib/error-report.ts';
import type { Mode } from '../lib/results.ts';

const flagNames = [
  'onlyStrict', 'noStrict', 'module', 'raw', 'async', 'generated', 'CanBlockIsFalse', 'CanBlockIsTrue', 'non-deterministic',
] as const;

export type Flag = (typeof flagNames)[number];

export type Negative =
  | { readonly tag: 'none' }
  | { readonly tag: 'negative'; readonly phase: Phase; readonly type: string };

export interface Meta {
  readonly includes: readonly string[];
  readonly flags: ReadonlySet<Flag>;
  readonly negative: Negative;
  readonly features: readonly string[];
}

export type ParseResult =
  | { readonly tag: 'ok'; readonly meta: Meta }
  | { readonly tag: 'invalid'; readonly message: string };

type Strings = { readonly tag: 'ok'; readonly items: readonly string[] } | { readonly tag: 'invalid'; readonly message: string };

const phases: readonly Phase[] = ['parse', 'resolution', 'runtime'];

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const stringList = (value: unknown, key: string): Strings =>
  value === undefined || value === null
    ? { tag: 'ok', items: [] }
    : Array.isArray(value) && value.every((item): item is string => typeof item === 'string')
      ? { tag: 'ok', items: value }
      : { tag: 'invalid', message: `${key} must be a list of strings` };

const isFlag = (name: string): name is Flag => (flagNames as readonly string[]).includes(name);

const isPhase = (name: unknown): name is Phase => phases.includes(name as Phase);

const negativeOf = (value: unknown): Negative | null => {
  if (value === undefined) return { tag: 'none' };
  if (!isRecord(value)) return null;
  const phase = value['phase'];
  const type = value['type'];
  return isPhase(phase) && typeof type === 'string' && type !== '' ? { tag: 'negative', phase, type } : null;
};

const emptyMeta: Meta = { includes: [], flags: new Set(), negative: { tag: 'none' }, features: [] };

const parseDocument = (text: string): { readonly tag: 'ok'; readonly value: unknown } | { readonly tag: 'invalid'; readonly message: string } => {
  try {
    return { tag: 'ok', value: parse(text) };
  } catch (error) {
    return { tag: 'invalid', message: `frontmatter is not valid YAML: ${error instanceof Error ? error.message : String(error)}` };
  }
};

export const parseFrontmatter = (source: string): ParseResult => {
  const start = source.indexOf('/*---');
  if (start < 0) return { tag: 'ok', meta: emptyMeta };
  const end = source.indexOf('---*/', start);
  if (end < 0) return { tag: 'invalid', message: 'unterminated frontmatter' };
  const document = parseDocument(source.slice(start + 5, end).replace(/\r\n?/g, '\n'));
  if (document.tag === 'invalid') return document;
  if (!isRecord(document.value)) return { tag: 'invalid', message: 'frontmatter must be a mapping' };
  const includes = stringList(document.value['includes'], 'includes');
  const flags = stringList(document.value['flags'], 'flags');
  const features = stringList(document.value['features'], 'features');
  if (includes.tag === 'invalid') return includes;
  if (flags.tag === 'invalid') return flags;
  if (features.tag === 'invalid') return features;
  const unknownFlag = flags.items.find((name) => !isFlag(name));
  if (unknownFlag !== undefined) return { tag: 'invalid', message: `unknown flag ${unknownFlag}` };
  const negative = negativeOf(document.value['negative']);
  if (negative === null) return { tag: 'invalid', message: 'negative needs a valid phase and a type' };
  return {
    tag: 'ok',
    meta: { includes: includes.items, flags: new Set(flags.items.filter(isFlag)), negative, features: features.items },
  };
};

export type ModesResult =
  | { readonly tag: 'ok'; readonly modes: readonly Exclude<Mode, 'diff'>[] }
  | { readonly tag: 'invalid'; readonly message: string };

export const modesOf = (flags: ReadonlySet<Flag>): ModesResult => {
  const chosen = (['onlyStrict', 'noStrict', 'module', 'raw'] as const).filter((flag) => flags.has(flag));
  if (chosen.length === 2 && flags.has('module') && flags.has('raw')) return { tag: 'ok', modes: ['module'] };
  if (chosen.length > 1) return { tag: 'invalid', message: `conflicting flags ${chosen.join(', ')}` };
  const [only] = chosen;
  if (only === undefined) return { tag: 'ok', modes: ['sloppy', 'strict'] };
  const table = { onlyStrict: 'strict', noStrict: 'sloppy', module: 'module', raw: 'raw' } as const;
  return { tag: 'ok', modes: [table[only]] };
};
