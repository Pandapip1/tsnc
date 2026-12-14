import type { Observation } from '../lib/adapter.ts';
import type { ErrorReport } from '../lib/error-report.ts';
import type { ProcessOutcome } from '../lib/process.ts';
import type { Negative } from './frontmatter.ts';

export type FailReason =
  | { readonly tag: 'build-failed'; readonly output: string }
  | { readonly tag: 'nonzero-exit'; readonly status: number; readonly output: string }
  | { readonly tag: 'signaled'; readonly signal: string }
  | { readonly tag: 'spawn-failed'; readonly message: string }
  | { readonly tag: 'output-overflow' }
  | { readonly tag: 'no-error-thrown' }
  | { readonly tag: 'no-error-report'; readonly output: string }
  | { readonly tag: 'wrong-error'; readonly expected: ErrorReport; readonly actual: ErrorReport }
  | { readonly tag: 'async-failure'; readonly message: string }
  | { readonly tag: 'async-incomplete'; readonly output: string }
  | { readonly tag: 'invalid-metadata'; readonly message: string }
  | { readonly tag: 'missing-include'; readonly name: string }
  | { readonly tag: 'harness-io-error'; readonly message: string };

export type Verdict =
  | { readonly tag: 'pass' }
  | { readonly tag: 'fail'; readonly reason: FailReason }
  | { readonly tag: 'timeout'; readonly stage: 'build' | 'run' }
  | { readonly tag: 'inapplicable'; readonly why: string };

export interface Executed {
  readonly build: Observation;
  readonly run: Observation | null;
}

const fail = (reason: FailReason): Verdict => ({ tag: 'fail', reason });

const terminal = (outcome: ProcessOutcome, stage: 'build' | 'run'): Verdict | null => {
  switch (outcome.tag) {
    case 'timeout': return { tag: 'timeout', stage };
    case 'overflow': return fail({ tag: 'output-overflow' });
    case 'signaled': return fail({ tag: 'signaled', signal: outcome.signal });
    case 'spawn-failed': return fail({ tag: 'spawn-failed', message: outcome.message });
    case 'exited': return null;
  }
};

const textOf = (outcome: ProcessOutcome): string =>
  outcome.tag === 'spawn-failed' ? outcome.message : `${outcome.stdout}${outcome.stderr}`;

const succeeded = (outcome: ProcessOutcome): boolean => outcome.tag === 'exited' && outcome.status === 0;

const statusOf = (outcome: ProcessOutcome): number => (outcome.tag === 'exited' ? outcome.status : -1);

const stdoutLines = (outcome: ProcessOutcome): readonly string[] =>
  outcome.tag === 'spawn-failed' ? [] : outcome.stdout.split('\n').map((line) => line.trimEnd());

const asyncVerdict = (outcome: ProcessOutcome): Verdict => {
  const lines = stdoutLines(outcome);
  const failure = lines.find((line) => line.startsWith('Test262:AsyncTestFailure:'));
  return failure !== undefined
    ? fail({ tag: 'async-failure', message: failure })
    : lines.includes('Test262:AsyncTestComplete')
      ? { tag: 'pass' }
      : fail({ tag: 'async-incomplete', output: textOf(outcome) });
};

const positive = (executed: Executed, isAsync: boolean): Verdict => {
  const early = terminal(executed.build.outcome, 'build');
  if (early !== null) return early;
  if (!succeeded(executed.build.outcome)) return fail({ tag: 'build-failed', output: textOf(executed.build.outcome) });
  if (executed.run === null) return fail({ tag: 'build-failed', output: 'no executable was run' });
  const ran = terminal(executed.run.outcome, 'run');
  if (ran !== null) return ran;
  if (!succeeded(executed.run.outcome))
    return fail({ tag: 'nonzero-exit', status: statusOf(executed.run.outcome), output: textOf(executed.run.outcome) });
  return isAsync ? asyncVerdict(executed.run.outcome) : { tag: 'pass' };
};

const negativeVerdict = (expected: ErrorReport, executed: Executed): Verdict => {
  const early = terminal(executed.build.outcome, 'build');
  if (early !== null) return early;
  const buildFailed = !succeeded(executed.build.outcome);
  const observed = buildFailed ? executed.build : executed.run;
  if (observed === null) return fail({ tag: 'no-error-thrown' });
  if (!buildFailed) {
    const ran = terminal(observed.outcome, 'run');
    if (ran !== null) return ran;
    if (succeeded(observed.outcome)) return fail({ tag: 'no-error-thrown' });
  }
  const actual = observed.report;
  if (actual === null) return fail({ tag: 'no-error-report', output: textOf(observed.outcome) });
  return actual.phase === expected.phase && actual.type === expected.type
    ? { tag: 'pass' }
    : fail({ tag: 'wrong-error', expected, actual });
};

export const judge = (negative: Negative, isAsync: boolean, executed: Executed): Verdict =>
  negative.tag === 'none'
    ? positive(executed, isAsync)
    : negativeVerdict({ phase: negative.phase, type: negative.type }, executed);

export const describeFail = (reason: FailReason): string => {
  switch (reason.tag) {
    case 'build-failed': return `build failed: ${reason.output}`;
    case 'nonzero-exit': return `exit ${reason.status}: ${reason.output}`;
    case 'signaled': return `killed by ${reason.signal}`;
    case 'spawn-failed': return `could not start: ${reason.message}`;
    case 'output-overflow': return 'output limit exceeded';
    case 'no-error-thrown': return 'expected an error, program completed';
    case 'no-error-report': return `no error report: ${reason.output}`;
    case 'wrong-error':
      return `expected ${reason.expected.phase}/${reason.expected.type}, got ${reason.actual.phase}/${reason.actual.type}`;
    case 'async-failure': return reason.message;
    case 'async-incomplete': return `async test never signalled completion: ${reason.output}`;
    case 'invalid-metadata': return `invalid metadata: ${reason.message}`;
    case 'missing-include': return `harness file ${reason.name} does not exist`;
    case 'harness-io-error': return `harness I/O error: ${reason.message}`;
  }
};
