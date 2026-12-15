import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { CELL_KINDS, MACHINE_TYPES, paramType } from "../src/def.js";
import { INTRINSICS, INTRINSICS_BY_NAME, indexByName, withIds } from "../src/table.js";

describe("intrinsics table", () => {
  test("ids are the row indices", () => {
    INTRINSICS.forEach((def, i) => assert.equal(def.id, i));
  });

  test("names are unique and resolve to their rows", () => {
    assert.equal(INTRINSICS_BY_NAME.size, INTRINSICS.length);
    INTRINSICS.forEach((def) => assert.equal(INTRINSICS_BY_NAME.get(def.name), def));
  });

  test("a duplicate name is rejected", () => {
    const row = INTRINSICS[0]!;
    assert.throws(() => indexByName(withIds([row, row])), /duplicate intrinsic name/);
  });

  test("operand and result types name known machine types and cell kinds", () => {
    const known = (t: (typeof INTRINSICS)[number]["result"]) =>
      t === null || t.k === "js" || t.k === "never" || (t.k === "machine" ? MACHINE_TYPES.includes(t.m) : t.kinds.length > 0 && t.kinds.every((k) => CELL_KINDS.includes(k)));
    INTRINSICS.forEach((def) => assert.ok([...def.params.map(paramType), def.result].every(known), def.name));
  });

  test("a refcounted result comes only from the LIR op a row lowers to (D155, D199)", () => {
    INTRINSICS.forEach((def) => assert.ok(def.result === null || def.result.k === "machine" || def.result.k === "never" || def.lower.k === "lop", def.name));
  });

  test("the test intrinsics take nothing, return i64 and lower to the runtime by name (D92, D169)", () => {
    for (const name of ["liveCells", "liveCellsAfterCollection"]) {
      const def = INTRINSICS_BY_NAME.get(name);
      assert.deepEqual(def?.params, []);
      assert.deepEqual(def?.result, { k: "machine", m: "i64" });
      assert.deepEqual(def?.lower, { k: "runtime", name });
      assert.equal(def?.effects.throws, false);
    }
    assert.equal(INTRINSICS_BY_NAME.get("liveCells")?.effects.writes, false);
    assert.equal(INTRINSICS_BY_NAME.get("liveCellsAfterCollection")?.effects.writes, true);
  });
});
