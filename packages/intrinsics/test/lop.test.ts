import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { IntrinsicDef, IntrinsicResult, LTypeTemplate } from "../src/def.js";
import { SimHeap } from "../src/heap.js";
import { SimMemory } from "../src/memory.js";
import { count, siteId } from "../src/rcword.js";
import { NODE_TEST_RUNTIME, nodeIntrinsics, type NodeFn } from "../src/node.js";
import { GROUPS, INTRINSICS, KIND_SETS } from "../src/table.js";
import { compile } from "./compile.js";

const lTypeMatches = (l: LTypeTemplate, t: IntrinsicResult | undefined): boolean => {
  if (t === undefined || t === null || t.k !== "machine") return false;
  switch (l.k) {
    case "raw":
      return t.m === "ptr";
    case "int":
      return t.m === `i${l.bits}`;
    case "float":
      return t.m === `f${l.bits}`;
    case "ref":
      return false;
  }
};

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
    case "loadRawOwned":
      return [t.ptr];
    case "storeRaw":
    case "storeRawOwned":
      return [t.ptr, t.val];
    case "storeRcword":
      return [t.a, t.val];
    case "boxInt32":
    case "boxF64":
    case "boxBool":
    case "boxRef":
    case "unboxInt32":
    case "unboxF64":
    case "unboxBool":
    case "unboxRef":
    case "loadShape":
    case "loadRcword":
    case "cellPage":
    case "cellKey":
    case "retireCell":
    case "tagTest":
      return [t.a];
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
    assert.equal(GROUPS.tagging.length, 8 + 6);
    assert.equal(GROUPS.references.length, Object.keys(KIND_SETS).length * 10);
  });

  test("names follow <op><bits>, <op><From>To<To> and the f prefix", () => {
    const names = new Set(INTRINSICS.map((d) => d.name));
    for (const n of ["add32", "sdiv64", "and1", "slt8", "uge16", "fadd64", "fneg32", "foeq64", "funo32", "zextI8ToI32", "sextI1ToI64", "truncI64ToI16", "sitofpI32ToF64", "fptosiF64ToI32", "fpextF32ToF64", "bitcastF64ToI64", "intToPtrI64ToPtr", "ptrToIntPtrToI64", "isInt32", "isUndefinedOrNull", "boxF64", "unboxBool", "boxRefString", "unboxRefStringFlat8", "loadShapeObject", "loadRcwordCell", "storeRcwordString", "cellPageCell", "cellKeyObject", "retireCellString", "loadRefShape", "storeRefObject", "tsm_exit", "tsm_write", "toInt32F64ToI32", "load8", "store64"])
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
      if (t.op === "loadRawOwned") assert.deepEqual(t.ty, d.result, d.name);
      if (t.op === "unboxRef") assert.deepEqual({ k: "ref", kinds: t.kinds }, d.result, d.name);
      if (t.op === "storeRawOwned") assert.equal(d.params[t.val]?.k, "ref", d.name);
      if (t.op === "storeRaw" || t.op === "storeRcword") assert.equal(d.result, null, d.name);
      if (t.op === "loadRcword") assert.deepEqual(d.result, { k: "machine", m: "i64" }, d.name);
      if (t.op === "loadRcword" || t.op === "storeRcword" || t.op === "cellPage" || t.op === "cellKey" || t.op === "retireCell") assert.equal(d.params[t.a]?.k, "ref", d.name);
      if (t.op === "cellPage" || t.op === "retireCell") assert.deepEqual(d.result, { k: "machine", m: "ptr" }, d.name);
      if (t.op === "cellKey") assert.deepEqual(d.result, { k: "machine", m: "i64" }, d.name);
      if (t.op === "icmp" || t.op === "fcmp" || t.op === "tagTest") assert.deepEqual(d.result, { k: "machine", m: "i1" }, d.name);
      if (t.op === "iarith" || t.op === "farith") d.params.forEach((p) => assert.deepEqual(p, d.result, d.name));
    });
  });

  test("only memory and header rows read or write, and none throws", () => {
    INTRINSICS.filter((d) => d.lower.k === "lop").forEach((d) => {
      const t = d.lower.k === "lop" ? d.lower.template.op : null;
      assert.equal(d.effects.reads, t === "loadRaw" || t === "loadRawOwned" || t === "loadShape" || t === "loadRcword", d.name);
      assert.equal(d.effects.writes, t === "storeRaw" || t === "storeRawOwned" || t === "storeRcword" || t === "retireCell", d.name);
      assert.equal(d.effects.throws || d.effects.allocates, false, d.name);
    });
  });

  test("the generated declarations type-check runtime code using them", async () => {
    const runtime = [
      'import { add32, intToPtrI64ToPtr, load64, store64, slt32, fadd64, type i32, type i64, type f64, type ptr } from "tsnc:intrinsics";',
      "export const sum = (a: i32, b: i32): i32 => add32(a, b);",
      "export const less = (a: i32, b: i32) => (slt32(a, b) ? 1 : 0);",
      "export const at = (addr: i64): ptr => intToPtrI64ToPtr(addr);",
      "export const copy = (from: ptr, to: ptr): void => store64(to, load64(from));",
      "export const half = (x: f64, y: f64): f64 => fadd64(x, y);",
      "",
    ].join("\n");
    assert.deepEqual(await compile(INTRINSICS, runtime), []);
  });
});

describe("Node build of lop rows", () => {
  const heap = new SimHeap(new SimMemory());
  const fns = nodeIntrinsics(INTRINSICS.filter((d) => d.lower.k === "lop"), { heap, runtime: NODE_TEST_RUNTIME, c: new Map(), llvm: new Map() });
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
    assert.equal(f("xor1")(1, 1), 0);
    assert.equal(f("add1")(1, 1), 0);
    assert.equal(f("or1")(0, 1), 1);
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

  test("comparisons give an i1 of 0 or 1 (D197)", () => {
    assert.equal(f("slt32")(-1, 1), 1);
    assert.equal(f("ult32")(-1, 1), 0);
    assert.equal(f("eq64")(5n, 5n), 1);
    assert.throws(() => f("and1")(-1, 1), RangeError);
  });

  test("float arithmetic rounds at its width and compares with NaN by ordering", () => {
    assert.equal(f("fadd32")(Math.fround(0.1), Math.fround(0.2)), Math.fround(Math.fround(0.1) + Math.fround(0.2)));
    assert.equal(f("fmul32")(Math.fround(1.1), Math.fround(1.1)), Math.fround(Math.fround(1.1) * Math.fround(1.1)));
    assert.equal(f("fadd64")(0.1, 0.2), 0.1 + 0.2);
    assert.equal(f("fneg64")(1), -1);
    assert.equal(f("frem64")(7.5, 2), 1.5);
    assert.equal(f("foeq64")(NaN, NaN), 0);
    assert.equal(f("fune64")(NaN, 1), 1);
    assert.equal(f("funo64")(1, NaN), 1);
    assert.equal(f("folt64")(1, 2), 1);
  });

  test("f32 operands must be single-precision values", () => {
    assert.throws(() => f("fadd32")(0.1, 1), RangeError);
    assert.throws(() => f("fpextF32ToF64")(2 ** 24 + 1), RangeError);
    assert.ok(Number.isNaN(f("fadd32")(NaN, 1)));
    assert.ok(Object.is(f("fneg32")(0), -0));
    assert.equal(f("fpextF32ToF64")(Math.fround(0.1)), Math.fround(0.1));
  });

  test("integers round once to f32 and f64, to nearest with ties to even", () => {
    assert.equal(f("sitofpI64ToF32")(2n ** 60n + 2n ** 36n + 1n), 2 ** 60 + 2 ** 37);
    assert.equal(f("sitofpI64ToF32")(2n ** 60n + 2n ** 36n), 2 ** 60);
    assert.equal(f("sitofpI64ToF32")(2n ** 60n + 3n * 2n ** 36n), 2 ** 60 + 2 ** 38);
    assert.equal(f("sitofpI64ToF32")(-(2n ** 60n + 2n ** 36n + 1n)), -(2 ** 60 + 2 ** 37));
    assert.equal(f("sitofpI64ToF32")(2n ** 63n - 1n), 2 ** 63);
    assert.equal(f("sitofpI64ToF32")(-(2n ** 63n)), -(2 ** 63));
    assert.equal(f("uitofpI64ToF32")(-1n), 2 ** 64);
    assert.equal(f("uitofpI64ToF32")(BigInt.asIntN(64, 2n ** 63n + 2n ** 39n + 1n)), 2 ** 63 + 2 ** 40);
    assert.equal(f("sitofpI32ToF32")(2 ** 24 + 1), 2 ** 24);
    assert.equal(f("sitofpI32ToF32")(2 ** 24 + 3), 2 ** 24 + 4);
    assert.equal(f("sitofpI64ToF64")(2n ** 53n + 1n), 2 ** 53);
    assert.equal(f("sitofpI64ToF64")(2n ** 53n + 3n), 2 ** 53 + 4);
  });

  test("conversions", () => {
    assert.equal(f("zextI8ToI32")(-1), 255);
    assert.equal(f("sextI8ToI64")(-1), -1n);
    assert.equal(f("sextI1ToI64")(1), -1n);
    assert.equal(f("zextI1ToI32")(1), 1);
    assert.equal(f("truncI8ToI1")(3), 1);
    assert.equal(f("uitofpI1ToF64")(1), 1);
    assert.equal(f("sitofpI1ToF64")(1), -1);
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
    assert.equal(f("intToPtrI64ToPtr")(-1n), 2n ** 64n - 1n);
    assert.equal(f("ptrToIntPtrToI64")(2n ** 64n - 1n), -1n);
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

describe("Node build of tagging, references and C rows (D198, D199, D201)", () => {
  const heap = new SimHeap(new SimMemory());
  const exits: unknown[] = [];
  const c = new Map<string, NodeFn>([["tsm_exit", (status) => exits.push(status)]]);
  const fns = nodeIntrinsics(
    INTRINSICS.filter((d) => d.lower.k !== "c" || d.lower.symbol === "tsm_exit"),
    { heap, runtime: NODE_TEST_RUNTIME, c, llvm: new Map() },
  );
  const f = (name: string): NodeFn => {
    const fn = fns.get(name);
    if (fn === undefined) throw new Error(`missing ${name}`);
    return fn;
  };

  test("boxing follows the D30 encoding", () => {
    assert.equal(f("boxInt32")(-1), 0xfffe_0000_ffff_ffffn);
    assert.equal(f("boxInt32")(5), 0xfffe_0000_0000_0005n);
    assert.equal(f("boxF64")(1.5), 0x3ff8_0000_0000_0000n + 2n ** 49n);
    assert.equal(f("boxF64")(-0), 0x8000_0000_0000_0000n + 2n ** 49n);
    assert.equal(f("boxF64")(NaN), 0x7ff8_0000_0000_0000n + 2n ** 49n);
    assert.equal(f("boxF64")(-Infinity), 0xfff0_0000_0000_0000n + 2n ** 49n);
    assert.equal(f("boxBool")(0), 0x6n);
    assert.equal(f("boxBool")(1), 0x7n);
  });

  test("unboxing reverses boxing and rejects the wrong tag", () => {
    assert.equal(f("unboxInt32")(f("boxInt32")(-7)), -7);
    assert.equal(f("unboxF64")(f("boxF64")(-2.25)), -2.25);
    assert.ok(Object.is(f("unboxF64")(f("boxF64")(-0)), -0));
    assert.equal(f("unboxBool")(0x7n), 1);
    assert.throws(() => f("unboxInt32")(f("boxF64")(1)), RangeError);
    assert.throws(() => f("unboxF64")(f("boxInt32")(1)), RangeError);
    assert.throws(() => f("unboxBool")(0xan), RangeError);
    assert.throws(() => f("unboxRefString")(0x2n), RangeError);
  });

  test("tag tests match section 3.1", () => {
    const words = { int: 0xfffe_0000_0000_0001n, dbl: 0x3ff0_0000_0000_0000n + 2n ** 49n, nul: 0x2n, und: 0xan, fls: 0x6n, tru: 0x7n, cell: 0x1_0000n, empty: 0n };
    const truth = (name: string) => Object.fromEntries(Object.entries(words).map(([k, v]) => [k, f(name)(v)]));
    assert.deepEqual(truth("isInt32"), { int: 1, dbl: 0, nul: 0, und: 0, fls: 0, tru: 0, cell: 0, empty: 0 });
    assert.deepEqual(truth("isDouble"), { int: 0, dbl: 1, nul: 0, und: 0, fls: 0, tru: 0, cell: 0, empty: 0 });
    assert.deepEqual(truth("isNumber"), { int: 1, dbl: 1, nul: 0, und: 0, fls: 0, tru: 0, cell: 0, empty: 0 });
    assert.deepEqual(truth("isCell"), { int: 0, dbl: 0, nul: 0, und: 0, fls: 0, tru: 0, cell: 1, empty: 0 });
    assert.deepEqual(truth("isNull"), { int: 0, dbl: 0, nul: 1, und: 0, fls: 0, tru: 0, cell: 0, empty: 0 });
    assert.deepEqual(truth("isUndefined"), { int: 0, dbl: 0, nul: 0, und: 1, fls: 0, tru: 0, cell: 0, empty: 0 });
    assert.deepEqual(truth("isUndefinedOrNull"), { int: 0, dbl: 0, nul: 1, und: 1, fls: 0, tru: 0, cell: 0, empty: 0 });
    assert.deepEqual(truth("isBool"), { int: 0, dbl: 0, nul: 0, und: 0, fls: 1, tru: 1, cell: 0, empty: 0 });
  });

  const cellWith = (isStatic: boolean) => {
    const cell = heap.memory.map(32);
    heap.setRcWord(cell, { count: count(1n), site: siteId(7), colour: "black", buffered: false, static: isStatic });
    heap.setShape(cell, 0x5_0000n);
    return cell;
  };

  test("cells box as their address and the shape is the second header word", () => {
    const cell = cellWith(false);
    assert.equal(f("boxRefObject")(cell), cell);
    assert.equal(f("unboxRefObject")(cell), cell);
    assert.equal(f("loadShapeObject")(cell), 0x5_0000n);
    assert.throws(() => f("boxRefObject")(cell + 8n), RangeError);
  });

  test("storeRef moves the reference into raw memory and loadRef retains it (D167, D199)", () => {
    const cell = cellWith(false);
    const slot = heap.memory.map(8);
    f("storeRefString")(slot, cell);
    assert.equal(heap.memory.load(slot, 8), cell);
    assert.equal(heap.rcWord(cell).count, 1n);
    assert.equal(f("loadRefString")(slot), cell);
    assert.equal(heap.rcWord(cell).count, 2n);
  });

  test("rcword rows read and write the first header word of a ref as an i64 (D204)", () => {
    const cell = cellWith(false);
    const word = f("loadRcwordCell")(cell);
    assert.equal(typeof word, "bigint");
    assert.equal(BigInt.asUintN(64, word as bigint), heap.memory.load(cell, 8));
    const saturated = -1n;
    f("storeRcwordObject")(cell, saturated);
    assert.equal(heap.memory.load(cell, 8), 0xffff_ffff_ffff_ffffn);
    assert.equal(f("loadRcwordString")(cell), saturated);
    assert.equal(heap.shape(cell), 0x5_0000n);
    assert.throws(() => f("loadRcwordCell")(cell + 8n), RangeError);
    assert.throws(() => f("storeRcwordCell")(cell, 1), RangeError);
  });

  test("cellPage, cellKey and retireCell give a cell's page, identity and, once dead, its memory (D243)", () => {
    const cell = cellWith(false);
    assert.equal(f("cellPageObject")(cell), cell & ~0xffffn);
    assert.equal(f("cellKeyCell")(cell), cell);
    assert.throws(() => f("retireCellObject")(cell), /not a dead cell/);
    heap.release(cell);
    assert.equal(f("retireCellObject")(cell), cell);
    assert.throws(() => f("retireCellObject")(cell), /was retired/);
    assert.throws(() => heap.rcWord(cell), /was retired/);
    assert.throws(() => f("retireCellShape")(cellWith(true)), /not a dead cell/);
    assert.throws(() => f("cellPageCell")(cell + 8n), RangeError);
  });

  test("loadRef of a static cell leaves its count alone (D153)", () => {
    const cell = cellWith(true);
    const slot = heap.memory.map(8);
    f("storeRefShape")(slot, cell);
    f("loadRefShape")(slot);
    assert.equal(heap.rcWord(cell).count, 1n);
  });

  test("C rows resolve by symbol and check their operands; a never row may not return (D201)", () => {
    assert.throws(() => f("tsm_exit")(3), /never returns/);
    assert.deepEqual(exits, [3]);
    assert.throws(() => f("tsm_exit")(3n), RangeError);
  });

  test("the generated declarations type-check runtime code using these rows", async () => {
    const runtime = [
      'import { boxInt32, isInt32, unboxInt32, loadRefString, storeRefString, boxRefString, loadRcwordObject, storeRcwordObject, cellPageObject, cellKeyObject, retireCellObject, tsm_write, tsm_exit, type Cell, type i32, type i64, type ptr } from "tsnc:intrinsics";',
      "export const inc = (v: unknown): unknown => (isInt32(v) ? boxInt32(unboxInt32(v)) : v);",
      'export const swap = (a: ptr, b: ptr): void => { const s: Cell<"stringFlat8" | "stringFlat16" | "stringRope"> = loadRefString(a); storeRefString(b, s); };',
      "export const asValue = (a: ptr): unknown => boxRefString(loadRefString(a));",
      "export const write = (fd: i32, data: ptr, n: i64, out: ptr): i32 => tsm_write(fd, data, n, out);",
      "export const die = (status: i32): never => tsm_exit(status);",
      'export const page = (c: Cell<"object">): ptr => cellPageObject(c);',
      'export const key = (c: Cell<"object">): i64 => cellKeyObject(c);',
      'export const retire = (c: Cell<"object">): ptr => retireCellObject(c);',
      'export const touch = (c: Cell<"object">): i64 => { const w = loadRcwordObject(c); storeRcwordObject(c, w); return w; };',
      "",
    ].join("\n");
    assert.deepEqual(await compile(INTRINSICS, runtime), []);
  });
});
