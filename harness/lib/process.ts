import { spawn } from 'node:child_process';

export type ProcessOutcome =
  | { readonly tag: 'exited'; readonly status: number; readonly stdout: string; readonly stderr: string }
  | { readonly tag: 'signaled'; readonly signal: string; readonly stdout: string; readonly stderr: string }
  | { readonly tag: 'timeout'; readonly stdout: string; readonly stderr: string }
  | { readonly tag: 'overflow'; readonly stdout: string; readonly stderr: string }
  | { readonly tag: 'spawn-failed'; readonly message: string };

export interface Limits {
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly env?: Readonly<Record<string, string>>;
}

export const defaultMaxOutputBytes = 8 * 1024 * 1024;

export const execute = (argv: readonly string[], limits: Limits): Promise<ProcessOutcome> =>
  new Promise((resolve) => {
    const [command, ...args] = argv;
    if (command === undefined) {
      resolve({ tag: 'spawn-failed', message: 'empty command' });
      return;
    }
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...limits.env } });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let verdict: 'timeout' | 'overflow' | null = null;
    const stop = (why: 'timeout' | 'overflow') => {
      if (verdict === null) {
        verdict = why;
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(() => stop('timeout'), limits.timeoutMs);
    const collect = (sink: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      sink.push(chunk);
      if (size > limits.maxOutputBytes) stop('overflow');
    };
    child.stdout.on('data', collect(out));
    child.stderr.on('data', collect(err));
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ tag: 'spawn-failed', message: error.message });
    });
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      if (verdict !== null) resolve({ tag: verdict, stdout, stderr });
      else if (status !== null) resolve({ tag: 'exited', status, stdout, stderr });
      else if (signal !== null) resolve({ tag: 'signaled', signal, stdout, stderr });
      else resolve({ tag: 'spawn-failed', message: 'process ended with neither a status nor a signal' });
    });
  });
