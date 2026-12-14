import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { IntrinsicDef, LTypeTemplate, MachineOrJs } from "../src/def.js";
import { SimHeap } from "../src/heap.js";
import { SimMemory } from "../src/memory.js";
import { NODE_TEST_RUNTIME, nodeIntrinsics, type NodeFn } from "../src/node.js";
import { GROUPS, INTRINSICS } from "../src/table.js";
import { compile } from "./compile.js";

const lTypeMatches = (l: LTypeTemplate, t: MachineOrJs | null | undefined): boolean =>
  t?.k === "machine" && (l.k === "raw" ? t.m === "ptr" : t.m === `${l.k === "int" ? "i" : "f"}${l.bits}`);

const indices = (def: IntrinsicDef): readonly number[] => {
  if (def.lower.k !== "lop") return [];
  const t = def.lower.template;
  switch (t.op) {
    case "iarith":
    case "icmp":
    case "fcmp":
      return [t.a, t.b];
    case "farith":
      return t.b === null ? [t.a] : [t.a, t.b];
    case "conv":
      return [t.a];
    case "loadRaw":
      return [t.ptr];
    case "storeRaw":
      return [t.ptr, t.val];
  }
};

describe("lop rows", () => {
  test("each group has one row per op and width (D165)", () => {
    assert.equal(GROUPS.intArith.length, 13 * 5);
    assert.equal(GROUPS.intCompare.length, 10 * 5);
    assert.equal(GROUPS.floatArith.length, 6 * 2);
    assert.equal(GROUPS.floatCompare.length, 9 * 2);
    assert.equal(GROUPS.memory.length, 4 * 2);
    assert.equal(GROUPS.pointers.length, 2);
  });

  test("names follow <op><bits>, <op><From>To<To> and the f prefix", () => {
    const names = new Set(INTRINSICS.map((d) => d.name));
    for (const n of ["add32", "sdiv64", "and1", "slt8", "uge16", "fadd64", "fneg32", "foeq64", "funo32", "zextI8ToI32", "sextI1ToI64", "truncI64ToI16", "sitofpI32ToF64", "fptosiF64ToI32", "fpextF32ToF64", "bitcastF64ToI64", "bitcastI64ToPtr", "bitcastPtrToI64", "toInt32F64ToI32", "load8", "store64"])
      assert.ok(names.has(n), n);
  });

  test("templates use every operand exactly once, in range", () => {
    INTRINSICS.filter((d) => d.lower.k === "lop").forEach((d) => assert.deepEqual([...indices(d)].sort(), d.params.map((_, i) => i), d.name));
  });

  test("template types agree with the row's result", () => {
    INTRINSICS.forEach((d) => {
      if (d.lower.k !== "lop") return;
      const t = d.lower.template;
      if (t.op === "conv") assert.ok(lTypeMatches(t.to, d.result), d.name);
      if (t.op === "loadRaw") assert.ok(lTypeMatches(t.ty, d.result), d.name);
      if (t.op === "storeRaw") assert.equal(d.result, null, d.name);
      if (t.op === "icmp" || t.op === "fcmp") assert.deepEqual(d.result, { k: "machine", m: "i1" }, d.name);
      if (t.op === "iarith" || t.op === "farith") d.params.forEach((p) => assert.deepEqual(p, d.result, d.name));
    });
  });

  test("only memory rows read or write, and none throws", () => {
    INTRINSICS.filter((d) => d.lower.k === "lop").forEach((d) => {
      const t = d.lower.k === "lop" ? d.lower.template.op : null;
      assert.equal(d.effects.reads, t === "loadRaw", d.name);
      assert.equal(d.effects.writes, t === "storeRaw", d.name);
      assert.equal(d.effects.throws || d.effects.allocates, false, d.name);
    });
  });

  test("the generated declarations type-check runtime code using them", async () => {
    const runtime = [
      'import { add32, bitcastI64ToPtr, load64, store64, slt32, fadd64, type i32, type i64, type f64, type ptr } from "tsnc:intrinsics";',
      "export const sum = (a: i32, b: i32): i32 => add32(a, b);",
      "export const less = (a: i32, b: i32) => (slt32(a, b) ? 1 : 0);",
      "export const at = (addr: i64): ptr => bitcastI64ToPtr(addr);",
      "export const copy = (from: ptr, to: ptr): void => store64(to, load64(from));",
      "export const half = (x: f64, y: f64): f64 => fadd64(x, y);",
      "",
    ].join("\n");
    assert.deepEqual(await compile(INTRINSICS, runtime), []);
  });
});

describe("Node build of lop rows", () => {
  const heap = new SimHeap(new SimMemory());
  const fns = nodeIntrinsics(INTRINSICS, { heap, runtime: NODE_TEST_RUNTIME, c: new Map(), llvm: new Map() });
  const f = (name: string): NodeFn => {
    const fn = fns.get(name);
    if (fn === undefined) throw new Error(`missing ${name}`);
    return fn;
  };
  const MIN32 = -(2 ** 31);

  test("integer arithmetic wraps at its width", () => {
    assert.equal(f("add32")(2 ** 31 - 1, 1), MIN32);
    assert.equal(f("mul32")(0x10000, 0x10000), 0);
    assert.equal(f("add8")(127, 1), -128);
    assert.equal(f("sub64")(-(2n ** 63n), 1n), 2n ** 63n - 1n);
    assert.equal(f("xor1")(-1, -1), 0);
  });

  test("division and shifts follow LLVM, and undefined cases are errors", () => {
    assert.equal(f("sdiv32")(-7, 2), -3);
    assert.equal(f("srem32")(-7, 2), -1);
    assert.equal(f("udiv32")(-1, 2), 0x7fff_ffff);
    assert.equal(f("urem8")(-1, 10), 5);
    assert.equal(f("lshr32")(-1, 28), 15);
    assert.equal(f("ashr32")(-16, 2), -4);
    assert.equal(f("shl32")(1, 31), MIN32);
    assert.throws(() => f("sdiv32")(1, 0), RangeError);
    assert.throws(() => f("sdiv32")(MIN32, -1), RangeError);
    assert.throws(() => f("shl32")(1, 32), RangeError);
  });

  test("comparisons give a signed i1", () => {
    assert.equal(f("slt32")(-1, 1), -1);
    assert.equal(f("ult32")(-1, 1), 0);
    assert.equal(f("eq64")(5n, 5n), -1);
  });

  test("float arithmetic rounds at its width and compares with NaN by ordering", () => {
    assert.equal(f("fadd32")(0.1, 0.2), Math.fround(0.1 + 0.2));
    assert.equal(f("fadd64")(0.1, 0.2), 0.1 + 0.2);
    assert.equal(f("fneg64")(1), -1);
    assert.equal(f("frem64")(7.5, 2), 1.5);
    assert.equal(f("foeq64")(NaN, NaN), 0);
    assert.equal(f("fune64")(NaN, 1), -1);
    assert.equal(f("funo64")(1, NaN), -1);
    assert.equal(f("folt64")(1, 2), -1);
  });

  test("conversions", () => {
    assert.equal(f("zextI8ToI32")(-1), 255);
    assert.equal(f("sextI8ToI64")(-1), -1n);
    assert.equal(f("truncI32ToI8")(0x1ff), -1);
    assert.equal(f("sitofpI64ToF64")(-3n), -3);
    assert.equal(f("uitofpI32ToF64")(-1), 4294967295);
    assert.equal(f("fptosiF64ToI32")(-1.9), -1);
    assert.throws(() => f("fptosiF64ToI32")(NaN), RangeError);
    assert.throws(() => f("fptosiF64ToI8")(300), RangeError);
    assert.equal(f("fptruncF64ToF32")(0.1), Math.fround(0.1));
    assert.equal(f("bitcastF64ToI64")(1), 0x3ff0_0000_0000_0000n);
    assert.equal(f("bitcastI64ToF64")(0x3ff0_0000_0000_0000n), 1);
    assert.equal(f("bitcastI32ToF32")(0x3f80_0000), 1);
    assert.equal(f("bitcastI64ToPtr")(-1n), 2n ** 64n - 1n);
    assert.equal(f("bitcastPtrToI64")(2n ** 64n - 1n), -1n);
    assert.equal(f("toInt32F64ToI32")(2 ** 32 + 5), 5);
    assert.equal(f("toInt32F64ToI32")(NaN), 0);
  });

  test("loads and stores go through the simulated heap", () => {
    const p = heap.memory.map(64);
    f("store32")(p, -2);
    assert.equal(f("load32")(p), -2);
    assert.equal(f("load8")(p), -2);
    assert.equal(f("load16")(p + 2n), -1);
    f("store64")(p + 8n, 0x0102_0304_0506_0708n);
    assert.equal(f("load8")(p + 8n), 8);
    assert.equal(heap.memory.load(p + 8n, 8), 0x0102_0304_0506_0708n);
    assert.throws(() => f("load64")(p + 64n), RangeError);
  });

  test("operands of the wrong representation are rejected", () => {
    assert.throws(() => f("add64")(1, 2), RangeError);
    assert.throws(() => f("add32")(1n, 2n), RangeError);
    assert.throws(() => f("add8")(200, 1), RangeError);
    assert.throws(() => f("load8")(-1n), RangeError);
  });
});
