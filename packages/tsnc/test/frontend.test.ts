import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { createFrontend } from "../src/frontend.js";

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2025,
  strict: true,
  noEmit: true,
  types: [],
};

describe("createFrontend", () => {
  let scratch = "";
  before(async () => {
    scratch = await mkdtemp(join(tmpdir(), "tsnc-test-"));
  });
  after(async () => {
    await rm(scratch, { recursive: true, force: true });
  });

  test("returns a program and checker for valid sources", async () => {
    const file = join(scratch, "ok.ts");
    await writeFile(file, "export const answer: number = 42;\n");
    const result = createFrontend([file], options);
    assert.equal(result.kind, "program");
    if (result.kind !== "program") return;
    const source = result.program.getSourceFile(file);
    assert.ok(source);
    const symbol = result.checker.getSymbolAtLocation(source);
    assert.ok(symbol);
    assert.equal(result.checker.getExportsOfModule(symbol).map((s) => s.name).join(), "answer");
  });

  test("returns the TypeScript diagnostics for invalid sources", async () => {
    const file = join(scratch, "bad.ts");
    await writeFile(file, 'export const answer: number = "no";\n');
    const result = createFrontend([file], options);
    assert.equal(result.kind, "diagnostics");
    if (result.kind !== "diagnostics") return;
    assert.deepEqual(result.diagnostics.map((d) => d.code), [2322]);
  });

  test("returns diagnostics for a missing root file", () => {
    const result = createFrontend([join(scratch, "missing.ts")], options);
    assert.equal(result.kind, "diagnostics");
  });
});
