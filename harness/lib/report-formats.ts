import type { ErrorReport, Phase } from './error-report.ts';

export type ReportFormat = 'node-standin';

export const reportFormats: readonly ReportFormat[] = ['node-standin'];

const standinPattern = /^test262-error: phase=(parse|resolution|runtime) type=(\S+)$/;

export const encodeStandinReport = (report: ErrorReport): string =>
  `test262-error: phase=${report.phase} type=${report.type}`;

const decodeStandin = (stderr: string): ErrorReport | null =>
  stderr
    .split('\n')
    .reverse()
    .map((line) => standinPattern.exec(line.trimEnd()))
    .flatMap((match) => (match === null ? [] : [{ phase: match[1] as Phase, type: match[2] ?? '' }]))
    .at(0) ?? null;

export const decodeReport = (format: ReportFormat, stderr: string): ErrorReport | null => {
  switch (format) {
    case 'node-standin': return decodeStandin(stderr);
  }
};
