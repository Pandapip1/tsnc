export type OutcomeTag = 'pass' | 'fail' | 'timeout' | 'inapplicable';
export type Mode = 'sloppy' | 'strict' | 'module' | 'raw' | 'diff';

export interface ResultLine {
  readonly id: string;
  readonly mode: Mode;
  readonly outcome: OutcomeTag;
}

export interface DetailLine extends ResultLine {
  readonly detail: string;
}

const outcomes: readonly OutcomeTag[] = ['pass', 'fail', 'timeout', 'inapplicable'];
const modes: readonly Mode[] = ['sloppy', 'strict', 'module', 'raw', 'diff'];

const order = (a: ResultLine, b: ResultLine): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : a.mode < b.mode ? -1 : a.mode > b.mode ? 1 : 0;

export const sortLines = <T extends ResultLine>(lines: readonly T[]): readonly T[] => [...lines].sort(order);

export const serializeResults = (lines: readonly ResultLine[]): string =>
  sortLines(lines)
    .map((line) => `${line.id}\t${line.mode}\t${line.outcome}\n`)
    .join('');

export const serializeDetails = (lines: readonly DetailLine[]): string =>
  sortLines(lines)
    .map((line) => `${JSON.stringify(line)}\n`)
    .join('');

export const parseResults = (text: string): readonly ResultLine[] =>
  text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [id, mode, outcome, ...rest] = line.split('\t');
      if (id === undefined || rest.length > 0 || !modes.includes(mode as Mode) || !outcomes.includes(outcome as OutcomeTag))
        throw new Error(`malformed results line: ${line}`);
      return { id, mode: mode as Mode, outcome: outcome as OutcomeTag };
    });

export const tally = (lines: readonly ResultLine[]): Readonly<Record<OutcomeTag, number>> =>
  lines.reduce(
    (counts, line) => ({ ...counts, [line.outcome]: counts[line.outcome] + 1 }),
    { pass: 0, fail: 0, timeout: 0, inapplicable: 0 } as Record<OutcomeTag, number>,
  );

export const formatTally = (lines: readonly ResultLine[]): string => {
  const counts = tally(lines);
  return `total ${lines.length}  ${outcomes.map((tag) => `${tag} ${counts[tag]}`).join('  ')}`;
};

export interface Comparison {
  readonly regressions: readonly string[];
  readonly improvements: readonly string[];
  readonly otherChanges: readonly string[];
  readonly onlyInOther: readonly string[];
}

const key = (line: ResultLine): string => `${line.id}\t${line.mode}`;

export const compareResults = (base: readonly ResultLine[], other: readonly ResultLine[]): Comparison => {
  const baseMap = new Map(base.map((line) => [key(line), line.outcome] as const));
  const otherMap = new Map(other.map((line) => [key(line), line.outcome] as const));
  const keys = [...baseMap.keys()].filter((k) => otherMap.has(k)).sort();
  const changed = keys.filter((k) => baseMap.get(k) !== otherMap.get(k));
  const label = (k: string): string => `${k.replace('\t', ' ')} ${baseMap.get(k)} -> ${otherMap.get(k)}`;
  return {
    regressions: [
      ...changed.filter((k) => baseMap.get(k) === 'pass').map(label),
      ...[...baseMap.keys()].filter((k) => !otherMap.has(k)).sort().map((k) => `${k.replace('\t', ' ')} missing from other`),
    ],
    improvements: changed.filter((k) => otherMap.get(k) === 'pass').map(label),
    otherChanges: changed.filter((k) => baseMap.get(k) !== 'pass' && otherMap.get(k) !== 'pass').map(label),
    onlyInOther: [...otherMap.keys()].filter((k) => !baseMap.has(k)).sort().map((k) => k.replace('\t', ' ')),
  };
};
