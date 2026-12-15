import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { declarationFile } from "../src/declarations.js";
import { intrinsicId, type IntrinsicDef } from "../src/def.js";
import { INTRINSICS } from "../src/table.js";
import { compile } from "./compile.js";

const SAMPLE_TABLE: readonly IntrinsicDef[] = [
  ...INTRINSICS,
  {
    id: intrinsicId(INTRINSICS.length),
    name: "sampleC",
    params: [{ k: "machine", m: "ptr" }, { k: "js" }, { k: "ref", kinds: ["stringFlat8", "stringRope"] }, { k: "machine", m: "f64" }],
    result: { k: "machine", m: "i32" },
    effects: { throws: false, callsJs: false, allocates: false, reads: true, writes: true },
    lower: { k: "c", symbol: "sample_c" },
  },
];

describe("generated tsnc:intrinsics declarations", () => {
  test("declare every row once", () => {
    const text = declarationFile(INTRINSICS);
    INTRINSICS.forEach((def) => assert.equal(text.split(`export function ${def.name}(`).length, 2, def.name));
  });

  test("a sample runtime file type-checks against them", async () => {
    const runtime = [
      'import { liveCells, liveCellsAfterCollection, sampleC, type i32, type i64, type Cell } from "tsnc:intrinsics";',
      "export const leaked = (): i64 => liveCellsAfterCollection();",
      "export const before: bigint = liveCells();",
      'export const call = (p: Parameters<typeof sampleC>[0], s: Cell<"stringRope">, d: Parameters<typeof sampleC>[3]): i32 => sampleC(p, undefined, s, d);',
      "",
    ].join("\n");
    assert.deepEqual(await compile(SAMPLE_TABLE, runtime), []);
  });

  test("brands keep machine types apart from plain numbers, from each other and from cells", async () => {
    const misuses = [
      "export const a: i64 = 5n;",
      "export const b: i32 = liveCells();",
      "export const c = (p: ptr, d: f64): i32 => sampleC(p, 1, null, d);",
      'export const d = (p: ptr, s: Cell<"symbol">, x: f64): i32 => sampleC(p, 1, s, x);',
      'export const e = (p: ptr, s: Cell<"stringRope">, x: i32): i32 => sampleC(p, 1, s, x);',
    ];
    for (const misuse of misuses) {
      const runtime = ['import { liveCells, sampleC, type Cell, type f64, type i32, type i64, type ptr } from "tsnc:intrinsics";', misuse, ""].join("\n");
      const errors = await compile(SAMPLE_TABLE, runtime);
      assert.ok(errors.some((e) => !e.includes("declared but")), `${misuse} compiled: ${errors.join("; ")}`);
    }
  });

  test("machine types use number or bigint carriers as D166 says", () => {
    const text = declarationFile([]);
    for (const t of ["i1", "i8", "i16", "i32", "f32", "f64"]) assert.match(text, new RegExp(`export type ${t} = number & `));
    for (const t of ["i64", "ptr"]) assert.match(text, new RegExp(`export type ${t} = bigint & `));
  });
});

describe("shipped declaration file", () => {
  test("the build writes the declarations generated from the table", async () => {
    const shipped = await readFile(join(import.meta.dirname, "..", "tsnc-intrinsics.d.ts"), "utf8");
    assert.equal(shipped, declarationFile(INTRINSICS));
  });
});
