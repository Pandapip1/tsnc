import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { check, pathsIn, programs, render, type Paths, type Report } from "./runner.js";

describe("e2e programs", () => {
  const all = programs();
  const reports: Report[] = [];
  let paths: Paths = { tsnc: "", nodeShim: "", work: "" };

  before(async () => {
    paths = pathsIn(await mkdtemp(join(tmpdir(), "tsnc-e2e-")));
  });
  after(async () => {
    const failed = reports.filter((report) => report.verdict.kind === "fail").length;
    console.log(`e2e: ${reports.length} programs, ${reports.length - failed} passed, ${failed} failed`);
    await rm(paths.work, { recursive: true, force: true });
  });

  test("there are e2e programs", () => {
    assert.ok(all.length > 0);
  });

  for (const program of all) {
    test(program.name, () => {
      const report = check(paths, program);
      reports.push(report);
      assert.equal(report.verdict.kind, "pass", render(report));
    });
  }
});
