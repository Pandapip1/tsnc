import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { intrinsicId, type IntrinsicDef } from "../src/def.js";
import { NODE_TEST_RUNTIME, nodeFunction, nodeIntrinsics, type NodeEnv, type NodeFn } from "../src/node.js";
import { SimHeap } from "../src/heap.js";
import { SimMemory } from "../src/memory.js";
import { INTRINSICS } from "../src/table.js";

const stubResult = (def: IntrinsicDef): unknown => {
  const r = def.result;
  if (r === null) return undefined;
  if (r.k === "never") throw new Error(`${def.name} stub exits`);
  if (r.k !== "machine") throw new Error(`no stub value for ${def.name}`);
  return r.m === "i64" || r.m === "ptr" ? 0n : 0;
};

const C_STUBS: ReadonlyMap<string, NodeFn> = new Map(INTRINSICS.flatMap((d) => (d.lower.k === "c" ? [[d.lower.symbol, () => stubResult(d)] as const] : [])));

const env = (c: ReadonlyMap<string, NodeFn> = C_STUBS): NodeEnv => ({ heap: new SimHeap(new SimMemory()), runtime: NODE_TEST_RUNTIME, c, llvm: new Map() });

const cRow: IntrinsicDef = {
  id: intrinsicId(0),
  name: "sampleC",
  params: [{ k: "machine", m: "i32" }, { k: "machine", m: "ptr" }, { k: "js" }],
  result: { k: "machine", m: "i64" },
  effects: { throws: false, callsJs: false, allocates: false, reads: true, writes: false },
  lower: { k: "c", symbol: "sample_c" },
};

describe("Node build", () => {
  test("both test intrinsics return the constant 0 (D170)", () => {
    const fns = nodeIntrinsics(INTRINSICS, env());
    assert.equal(fns.get("liveCells")?.(), 0n);
    assert.equal(fns.get("liveCellsAfterCollection")?.(), 0n);
  });

  test("every row of the table has a Node implementation", () => {
    assert.equal(nodeIntrinsics(INTRINSICS, env()).size, INTRINSICS.length);
  });

  test("C lowerings resolve by symbol", () => {
    const fn = nodeFunction(cRow, env(new Map([["sample_c", (a: unknown) => BigInt(a as number) * 2n]])));
    assert.equal(fn(21, 0x10000n, 0xan), 42n);
  });

  test("a lowering with no implementation fails when the build is made", () => {
    assert.throws(() => nodeFunction(cRow, env(new Map())), /no Node implementation for C function sample_c/);
  });

  test("machine operands are checked against their representation", () => {
    const fn = nodeFunction(cRow, env(new Map([["sample_c", () => 0n]])));
    assert.throws(() => fn(1, 0x10000n), TypeError);
    assert.throws(() => fn(2 ** 31, 0x10000n, 0xan), RangeError);
    assert.throws(() => fn(1.5, 0x10000n, 0xan), RangeError);
    assert.throws(() => fn(1, -1n, 0xan), RangeError);
    assert.throws(() => fn(1, 16, 0xan), RangeError);
    assert.throws(() => fn(1, 0x10000n, 1), RangeError);
    assert.throws(() => fn(1, 0x10000n, 2n ** 64n), RangeError);
  });

  test("results are checked against the row's result type", () => {
    assert.throws(() => nodeFunction(cRow, env(new Map([["sample_c", () => 0]])))(1, 0x10000n, 0xan), RangeError);
    assert.throws(() => nodeFunction(cRow, env(new Map([["sample_c", () => 2n ** 63n]])))(1, 0x10000n, 0xan), RangeError);
    const voidRow: IntrinsicDef = { ...cRow, result: null };
    assert.throws(() => nodeFunction(voidRow, env(new Map([["sample_c", () => 0n]])))(1, 0x10000n, 0xan), RangeError);
    assert.equal(nodeFunction(voidRow, env(new Map([["sample_c", () => undefined]])))(1, 0x10000n, 0xan), undefined);
  });

  test("a never row that returns is an error, and one that exits propagates (D201)", () => {
    const neverRow: IntrinsicDef = { ...cRow, result: { k: "never" } };
    assert.throws(() => nodeFunction(neverRow, env(new Map([["sample_c", () => undefined]])))(1, 0x10000n, 0xan), /never returns/);
    assert.throws(() => nodeFunction(neverRow, env(new Map([["sample_c", () => { throw new Error("exited"); }]])))(1, 0x10000n, 0xan), /exited/);
  });
});
