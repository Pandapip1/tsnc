import { readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { check, render, type Paths, type Report } from "./runner.js";

const programsDir = join(import.meta.dirname, "..", "..", "..", "test", "e2e", "programs");

describe("e2e programs", () => {
  const names = readdirSync(programsDir).filter((file) => file.endsWith(".ts")).sort();
  const reports: Report[] = [];
  let paths: Paths = { tsnc: "", nodeShim: "", work: "" };

  before(async () => {
    paths = {
      tsnc: join(import.meta.dirname, "..", "..", "src", "main.js"),
      nodeShim: join(import.meta.dirname, "node-shim.js"),
      work: await mkdtemp(join(tmpdir(), "tsnc-e2e-")),
    };
  });
  after(async () => {
    const failed = reports.filter((report) => report.verdict.kind === "fail").length;
    console.log(`e2e: ${reports.length} programs, ${reports.length - failed} passed, ${failed} failed`);
    await rm(paths.work, { recursive: true, force: true });
  });

  test("there are e2e programs", () => {
    assert.ok(names.length > 0);
  });

  for (const file of names) {
    test(file, () => {
      const program = join(programsDir, file);
      const report = check(paths, program, file.replace(/\.ts$/, ""));
      reports.push(report);
      assert.equal(report.verdict.kind, "pass", render(report));
    });
  }
});
