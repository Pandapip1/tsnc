import { stages, type Report, type Stage } from "./runner.js";

export const statusLine = (reports: readonly Report[]): string => {
  const ok = (stage: Stage): number =>
    reports.filter((report) => report.stages.some(([name, outcome]) => name === stage && outcome.kind === "ok")).length;
  const node = reports.filter((report) => report.expected.status === 0).length;
  const passed = reports.filter((report) => report.verdict.kind === "pass").length;
  return `e2e: ${reports.length} programs, pass ${passed}, node ${node}/${reports.length}; stages ok: ${stages.map((stage) => `${stage} ${ok(stage)}`).join(", ")}`;
};
