import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";
import { EXIT_CENSUS, EXIT_UNKNOWN_EMIT } from "../../src/exit.js";
import { createFrontend } from "../../src/frontend.js";

export const stages = ["parse", "hir", "lir", "perceus", "llvm-ir", "link", "run", "census"] as const;

export type Stage = (typeof stages)[number];

export type Outcome =
  | { readonly kind: "ok" }
  | { readonly kind: "failed"; readonly detail: string }
  | { readonly kind: "not-built"; readonly detail: string }
  | { readonly kind: "not-reached"; readonly detail: string };

export type Verdict =
  | { readonly kind: "pass" }
  | { readonly kind: "fail"; readonly stage: Stage; readonly outcome: Exclude<Outcome, { readonly kind: "ok" }> };

export type Report = {
  readonly program: string;
  readonly expected: Process;
  readonly stages: readonly (readonly [Stage, Outcome])[];
  readonly verdict: Verdict;
};

export type Process = {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

const emitStages = ["hir", "lir", "perceus", "llvm-ir", "link"] as const satisfies readonly Stage[];

const TIMEOUT_MS = 60_000;

const spawn = (command: string, args: readonly string[]): Process => {
  const result = spawnSync(command, [...args], { encoding: "utf8", timeout: TIMEOUT_MS });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.error === undefined ? result.stderr : `${result.stderr}${result.error.message}\n`,
  };
};

const firstLine = (text: string): string => text.split("\n")[0] ?? "";

const summary = (process: Process): string =>
  `status ${process.status === null ? "none" : process.status}, stderr: ${firstLine(process.stderr)}`;

export type Paths = {
  readonly tsnc: string;
  readonly nodeShim: string;
  readonly work: string;
};

export type Program = { readonly name: string; readonly path: string };

const programsDir = join(import.meta.dirname, "..", "..", "..", "test", "e2e", "programs");

export const programs = (): readonly Program[] =>
  readdirSync(programsDir)
    .filter((file) => file.endsWith(".ts"))
    .sort()
    .map((file) => ({ name: file.replace(/\.ts$/, ""), path: join(programsDir, file) }));

export const pathsIn = (work: string): Paths => ({
  tsnc: join(import.meta.dirname, "..", "..", "src", "main.js"),
  nodeShim: join(import.meta.dirname, "node-shim.js"),
  work,
});

export const runNode = (paths: Paths, program: string): Process =>
  spawn(process.execPath, ["--import", paths.nodeShim, program]);

export const parseStage = (program: string): Outcome => {
  const configPath = ts.findConfigFile(dirname(program), (path) => ts.sys.fileExists(path));
  if (configPath === undefined) return { kind: "failed", detail: `no tsconfig.json for ${program}` };
  const read = ts.readConfigFile(configPath, (file) => ts.sys.readFile(file));
  if (read.error !== undefined) return { kind: "failed", detail: ts.flattenDiagnosticMessageText(read.error.messageText, "\n") };
  const config = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(configPath), undefined, configPath);
  const result = createFrontend({
    rootNames: [program],
    options: { ...config.options, noEmit: true },
    configDiagnostics: config.errors,
  });
  return result.kind === "program"
    ? { kind: "ok" }
    : {
        kind: "failed",
        detail: result.diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.diagnostic.messageText, "\n")).join("; "),
      };
};

const emitStage = (paths: Paths, program: string, emit: string, output: string): Outcome => {
  const result = spawn(process.execPath, [paths.tsnc, `--emit=${emit}`, "-o", output, program]);
  if (result.status === 0) {
    return existsSync(output) ? { kind: "ok" } : { kind: "failed", detail: `tsnc wrote no ${output}` };
  }
  return result.status === EXIT_UNKNOWN_EMIT
    ? { kind: "not-built", detail: firstLine(result.stderr) }
    : { kind: "failed", detail: summary(result) };
};

export const sameRun = (expected: Process, actual: Process): string | null => {
  if (expected.status !== actual.status) return `exit status ${actual.status} where Node gave ${expected.status}`;
  if (expected.stdout !== actual.stdout) return `stdout ${JSON.stringify(actual.stdout)} where Node gave ${JSON.stringify(expected.stdout)}`;
  const [want, got] = [firstLine(expected.stderr), firstLine(actual.stderr)];
  return want === got ? null : `first stderr line ${JSON.stringify(got)} where Node gave ${JSON.stringify(want)}`;
};

const runStages = (expected: Process, link: Outcome, executable: string): readonly (readonly [Stage, Outcome])[] => {
  if (link.kind !== "ok") {
    const blocked: Outcome = { kind: "not-reached", detail: "no executable: the link stage did not succeed" };
    return [["run", blocked], ["census", blocked]];
  }
  const native = spawn(executable, []);
  if (native.status === EXIT_CENSUS) {
    return [
      ["run", { kind: "ok" }],
      ["census", { kind: "failed", detail: `exit status ${EXIT_CENSUS}: ${firstLine(native.stderr)}` }],
    ];
  }
  const mismatch = sameRun(expected, native);
  return [
    ["run", mismatch === null ? { kind: "ok" } : { kind: "failed", detail: mismatch }],
    ["census", { kind: "ok" }],
  ];
};

const verdictOf = (outcomes: readonly (readonly [Stage, Outcome])[]): Verdict => {
  for (const [stage, outcome] of outcomes) {
    if (outcome.kind !== "ok") return { kind: "fail", stage, outcome };
  }
  return { kind: "pass" };
};

export const check = (paths: Paths, { name, path: program }: Program): Report => {
  const expected = runNode(paths, program);
  const executable = join(paths.work, `${name}.exe`);
  const emitted = emitStages.map((stage): readonly [Stage, Outcome] => [
    stage,
    emitStage(paths, program, stage, stage === "link" ? executable : join(paths.work, `${name}.${stage}`)),
  ]);
  const link = emitted.find(([stage]) => stage === "link")?.[1] ?? { kind: "not-built", detail: "no link stage" };
  const outcomes: readonly (readonly [Stage, Outcome])[] = [
    ["parse", parseStage(program)],
    ...emitted,
    ...runStages(expected, link, executable),
  ];
  return { program: name, expected, stages: outcomes, verdict: verdictOf(outcomes) };
};

const nodeLine = (expected: Process): string =>
  `  node: status ${expected.status === null ? "none" : expected.status}, stdout ${JSON.stringify(expected.stdout)}`;

export const render = (report: Report): string =>
  report.verdict.kind === "pass"
    ? `${report.program}: pass`
    : [
        `${report.program}: ${report.verdict.stage} ${report.verdict.outcome.kind === "not-built" ? "stage not built" : report.verdict.outcome.kind}: ${report.verdict.outcome.detail}`,
        nodeLine(report.expected),
        ...report.stages.map(([stage, outcome]) => `  ${stage}: ${outcome.kind}${outcome.kind === "ok" ? "" : ` (${outcome.detail})`}`),
      ].join("\n");
