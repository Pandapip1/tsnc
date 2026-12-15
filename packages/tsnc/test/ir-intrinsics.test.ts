/*
How the IR and the intrinsics table can disagree, and what this file checks (D163):
- a row's params or result have a shape the IR cannot type (a MachineOrJs case it does not map);
- a call to a row is rejected by the HIR verifier in an intrinsic-using module (operand types, result presence, never rows);
- a row that is not lowered to a LIR op (llvm, runtime, c) is rejected as a LIR intrinsic call;
- the IR and the table disagree on a shared definition (CellKind, MachineType) because one kept its own copy.
*/
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CELL_KINDS as DEF_CELL_KINDS, MACHINE_TYPES as DEF_MACHINE_TYPES } from "tsnc-intrinsics/def";
import { INTRINSICS } from "tsnc-intrinsics/table";
import {
  CELL_KINDS,
  fileId,
  fromMachineOrJs,
  fromMachineOrJsL,
  funcId,
  MACHINE_TYPES,
  stringId,
  valueId,
  verifyHirModule,
  verifyLirModule,
} from "../src/ir/index.js";
import type { HFunc0, HInst0, HModule, HTerm0, IntrinsicDef, LFunc, LInst, LModule, LTerm, Span } from "../src/ir/index.js";

const span: Span = { file: fileId(0), start: 0, end: 1 };
const strings = ["intrinsics", "pkg", "0.0.0"];
const file = { id: fileId(0), path: stringId(0), importsIntrinsics: true, package: stringId(1), version: stringId(2) };
const ctx = { strings, intrinsics: INTRINSICS };

const returnsValue = (def: IntrinsicDef): boolean => def.result !== null && def.result.k !== "never";

const hirFunc = (def: IntrinsicDef): HFunc0 => {
  const params = [
    { id: valueId(0), ty: fromMachineOrJs({ k: "js" }) },
    ...def.params.map((p, i) => ({ id: valueId(i + 1), ty: fromMachineOrJs(p) })),
  ];
  const call: HInst0 = {
    result: returnsValue(def) ? valueId(params.length) : null,
    span,
    hint: null,
    op: { op: "intrinsic", id: def.id, args: def.params.map((_, i) => valueId(i + 1)) },
  };
  const term: HTerm0 = def.result?.k === "never" ? { t: "unreachable" } : { t: "return", v: valueId(0) };
  return {
    stage: "generic",
    id: funcId(def.id),
    name: stringId(0),
    kind: { k: "normal", strict: true, thisMode: "strict", constructorKind: "none" },
    params,
    restParam: false,
    captures: [],
    span,
    graph: { blocks: [{ join: [], insts: [call], term, extra: { handler: null } }] },
    resumePoints: [],
  };
};

const lirFunc = (def: IntrinsicDef, index: number): LFunc => {
  const params = def.params.map((p, i) => ({ id: valueId(i), ty: fromMachineOrJsL(p) }));
  const call: LInst = {
    result: returnsValue(def) ? valueId(params.length) : null,
    span,
    op: { op: "intrinsic", id: def.id, args: params.map((p) => p.id) },
  };
  const term: LTerm = def.result?.k === "never" ? { t: "trap", reason: "unreachable" } : { t: "return", v: null };
  return {
    id: funcId(index),
    name: { mangled: `t${def.id}` },
    linkage: "internal",
    sig: { params: params.map((p) => ({ ty: p.ty, conv: "borrowed" as const })), ret: null },
    kind: { k: "plain" },
    graph: { blocks: [{ join: params, insts: [call], term, extra: { k: "normal" } }] },
    span,
  };
};

describe("the IR accepts the intrinsics table (D163)", () => {
  test("CellKind and MachineType come from tsnc-intrinsics/def", () => {
    assert.equal(CELL_KINDS, DEF_CELL_KINDS);
    assert.equal(MACHINE_TYPES, DEF_MACHINE_TYPES);
  });
  test("every row's call verifies in HIR", () => {
    assert.ok(INTRINSICS.length > 0);
    const funcs = INTRINSICS.map(hirFunc);
    const module: HModule = {
      files: [file],
      bindings: [],
      shapes: [],
      icSites: [],
      envLayouts: [],
      evalContracts: [],
      assumptions: [],
      heapLocs: [],
      generic: funcs,
      funcs,
    };
    const bad = verifyHirModule(module, ctx).map((d) => `${d.rule} ${d.why} ${d.at.k === "func" ? INTRINSICS[d.at.func]?.name : ""}`);
    assert.deepStrictEqual(bad, []);
  });
  test("every row not lowered to a LIR op verifies as a LIR intrinsic call", () => {
    const rows = INTRINSICS.filter((d) => d.lower.k !== "lop");
    assert.ok(rows.length > 0);
    const module: LModule = {
      files: [file],
      shapes: [],
      icSites: [],
      layouts: [],
      staticCells: [],
      runtimeFns: [],
      externals: [],
      resumePoints: [],
      funcs: rows.map(lirFunc),
    };
    const bad = verifyLirModule(module, ctx).map((d) => `${d.rule} ${d.why} ${d.at.k === "func" ? rows[d.at.func]?.name : ""}`);
    assert.deepStrictEqual(bad, []);
  });
});
