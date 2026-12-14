import type { Observation } from '../lib/adapter.ts';
import type { ProcessOutcome } from '../lib/process.ts';

export type DiffVerdict =
  | { readonly tag: 'pass' }
  | { readonly tag: 'fail'; readonly reason: DiffFailure }
  | { readonly tag: 'timeout'; readonly side: 'node' | 'compiler' };

export type DiffFailure =
  | { readonly tag: 'reference-unusable'; readonly outcome: ProcessOutcome['tag'] }
  | { readonly tag: 'no-module-kind'; readonly detail: string }
  | { readonly tag: 'build-failed'; readonly output: string }
  | { readonly tag: 'compiled-unusable'; readonly outcome: ProcessOutcome['tag'] }
  | { readonly tag: 'status-differs'; readonly node: number; readonly compiled: number }
  | { readonly tag: 'stdout-differs'; readonly node: string; readonly compiled: string }
  | { readonly tag: 'stderr-first-line-differs'; readonly node: string; readonly compiled: string };

export interface Observed {
  readonly reference: ProcessOutcome;
  readonly build: Observation;
  readonly compiled: Observation | null;
}

const fail = (reason: DiffFailure): DiffVerdict => ({ tag: 'fail', reason });

const firstLine = (text: string): string => text.split('\n')[0] ?? '';

const textOf = (outcome: ProcessOutcome): string =>
  outcome.tag === 'spawn-failed' ? outcome.message : `${outcome.stdout}${outcome.stderr}`;

export const judgeDiff = ({ reference, build, compiled }: Observed): DiffVerdict => {
  if (reference.tag === 'timeout') return { tag: 'timeout', side: 'node' };
  if (reference.tag !== 'exited') return fail({ tag: 'reference-unusable', outcome: reference.tag });
  if (build.outcome.tag === 'timeout') return { tag: 'timeout', side: 'compiler' };
  if (build.outcome.tag !== 'exited' || build.outcome.status !== 0)
    return fail({ tag: 'build-failed', output: textOf(build.outcome) });
  if (compiled === null) return fail({ tag: 'build-failed', output: 'no executable was run' });
  const result = compiled.outcome;
  if (result.tag === 'timeout') return { tag: 'timeout', side: 'compiler' };
  if (result.tag !== 'exited') return fail({ tag: 'compiled-unusable', outcome: result.tag });
  if (result.status !== reference.status)
    return fail({ tag: 'status-differs', node: reference.status, compiled: result.status });
  if (result.stdout !== reference.stdout)
    return fail({ tag: 'stdout-differs', node: reference.stdout, compiled: result.stdout });
  const nodeLine = firstLine(reference.stderr);
  const compiledLine = firstLine(result.stderr);
  return nodeLine === compiledLine
    ? { tag: 'pass' }
    : fail({ tag: 'stderr-first-line-differs', node: nodeLine, compiled: compiledLine });
};

const clip = (text: string): string => JSON.stringify(text.slice(0, 400));

export const describeDiff = (verdict: DiffVerdict): string => {
  switch (verdict.tag) {
    case 'pass': return '';
    case 'timeout': return `${verdict.side} timed out`;
    case 'fail':
      switch (verdict.reason.tag) {
        case 'reference-unusable': return `node run ended as ${verdict.reason.outcome}`;
        case 'no-module-kind': return `could not tell how node loads the program: ${verdict.reason.detail}`;
        case 'build-failed': return `build failed: ${verdict.reason.output.slice(0, 2000)}`;
        case 'compiled-unusable': return `compiled run ended as ${verdict.reason.outcome}`;
        case 'status-differs': return `exit status node ${verdict.reason.node}, compiled ${verdict.reason.compiled}`;
        case 'stdout-differs': return `stdout differs: node ${clip(verdict.reason.node)} compiled ${clip(verdict.reason.compiled)}`;
        case 'stderr-first-line-differs':
          return `stderr first line differs: node ${clip(verdict.reason.node)} compiled ${clip(verdict.reason.compiled)}`;
      }
  }
};
