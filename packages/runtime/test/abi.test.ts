import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { paramConv } from "tsnc-intrinsics/def";
import { INTRINSICS } from "tsnc-intrinsics/table";
import { RUNTIME_ABI, RUNTIME_ROWS } from "../src/abi.js";

describe("runtime ABI table (D122, D211)", () => {
  test("every intrinsic lowered to the runtime has a row with its own signature and effects (D169)", () => {
    const lowered = INTRINSICS.flatMap((d) => (d.lower.k === "runtime" ? [[d.lower.name, d] as const] : []));
    assert.ok(lowered.length > 0);
    for (const [name, d] of lowered) {
      const row = RUNTIME_ROWS.get(name);
      assert.ok(row !== undefined, name);
      assert.deepEqual(row.params, d.params, name);
      assert.deepEqual(row.result, d.result, name);
      assert.deepEqual(row.effects, d.effects, name);
    }
  });

  test("the rows emission calls exist, with the owned marks of RA2 only where the runtime consumes (13.2, AB2, AB3, AB5)", () => {
    const ownedParams = Object.entries(RUNTIME_ABI).flatMap(([name, row]) => row.params.flatMap((p, i) => (paramConv(p) === "owned" ? [`${name}:${i}`] : [])));
    assert.deepEqual(ownedParams.sort(), ["rt_free:0", "rt_releaseReuse:0"]);
    for (const name of ["rt_alloc", "rt_releaseReuse", "rt_free", "rt_orcBuffer", "rt_rcOverflowInc", "rt_rcOverflowDec", "rt_barrier"]) assert.ok(RUNTIME_ROWS.has(name), name);
    assert.deepEqual(RUNTIME_ABI.rt_alloc.params, [{ k: "machine", m: "i64" }, { k: "machine", m: "ptr" }, { k: "machine", m: "i32" }]);
    assert.deepEqual(RUNTIME_ABI.rt_rcOverflowDec.result, { k: "machine", m: "i1" });
  });

  test("no runtime row throws or calls JS: freeing queues FinalizationRegistry jobs and never runs them (5.3)", () => {
    for (const [name, row] of RUNTIME_ROWS) assert.deepEqual([row.effects.throws, row.effects.callsJs], [false, false], name);
  });
});
