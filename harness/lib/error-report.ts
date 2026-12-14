export type Phase = 'parse' | 'resolution' | 'runtime';

export interface ErrorReport {
  readonly phase: Phase;
  readonly type: string;
}
