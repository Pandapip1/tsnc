/*
How the IR and the intrinsics table can disagree, and what this file checks (D163):
- a row's params or result have a shape the IR cannot type (a MachineOrJs case it does not map);
- a call to a row is rejected by the HIR verifier in an intrinsic-using module (operand types, result presence, never rows);
  an unbox row's call sits under a branch on its tag test row (D228), and unboxRef rows, whose kinds no row can test yet,
  are the only H22 findings;
- an llvm row, the only kind that stays a LIR intrinsic call (D155), is rejected by the LIR verifier: checked over the
  table's llvm rows (none exist today) and over two made-up llvm rows, one accepted and one with a js result that L4
  rejects as rcResult, so the path runs even while the table has none;
- the IR and the table disagree on a shared definition (CellKind, MachineType) because one kept its own copy.
*/
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CELL_KINDS as DEF_CELL_KINDS, MACHINE_TYPES as DEF_MACHINE_TYPES } from "tsnc-intrinsics/def";
import { INTRINSICS } from "tsnc-intrinsics/table";
import {
  blockId,
  CELL_KINDS,
  fileId,
  intrinsicId,
  fromMachineOrJs,
  fromMachineOrJsL,
  funcId,
  MACHINE_TYPES,
  stringId,
  valueId,
  verifyHirModule,
  verifyLirModule,
} from "../src/ir/index.js";
import type {
  HFunc0,
  HInst0,
  HModule,
  HTerm0,
  IArithOp,
  IntrinsicDef,
  IntrinsicListsAgree,
  LFunc,
  LInst,
  LModule,
  LTerm,
  SameKeys,
  Span,
  TagTest,
  Within,
} from "../src/ir/index.js";
import type { IArithOp as DefIArithOp, TagTest as DefTagTest } from "tsnc-intrinsics/def";

const span: Span = { file: fileId(0), start: 0, end: 1 };
const strings = ["intrinsics", "pkg", "0.0.0"];
const file = { id: fileId(0), path: stringId(0), importsIntrinsics: true, package: stringId(1), version: stringId(2) };
const ctx = { strings, intrinsics: INTRINSICS };

const returnsValue = (def: IntrinsicDef): boolean => def.result !== null && def.result.k !== "never";

const TAG_ROW: Partial<Record<string, string>> = { unboxInt32: "isInt32", unboxF64: "isNumber", unboxBool: "isBool", unboxRef: "isCell" };

const tagRowOf = (def: IntrinsicDef): IntrinsicDef | null => {
  const name = def.lower.k === "lop" ? TAG_ROW[def.lower.template.op] : undefined;
  if (name === undefined) return null;
  const row = INTRINSICS.find((d) => d.name === name);
  assert.ok(row !== undefined, `no ${name} row`);
  return row;
};

const hirFunc = (def: IntrinsicDef): HFunc0 => {
  const params = [
    { id: valueId(0), ty: fromMachineOrJs({ k: "js" }) },
    ...def.params.map((p, i) => ({ id: valueId(i + 1), ty: fromMachineOrJs(p) })),
  ];
  const tagRow = tagRowOf(def);
  const test: readonly HInst0[] =
    tagRow === null ? [] : [{ result: valueId(params.length), span, hint: null, op: { op: "intrinsic", id: tagRow.id, args: [valueId(1)] } }];
  const call: HInst0 = {
    result: returnsValue(def) ? valueId(params.length + test.length) : null,
    span,
    hint: null,
    op: { op: "intrinsic", id: def.id, args: def.params.map((_, i) => valueId(i + 1)) },
  };
  const term: HTerm0 = def.result?.k === "never" ? { t: "unreachable" } : { t: "return", v: valueId(0) };
  const blocks: HFunc0["graph"]["blocks"] =
    tagRow === null
      ? [{ join: [], insts: [call], term, extra: { handler: null } }]
      : [
          { join: [], insts: test, term: { t: "branch", cond: valueId(params.length), then: { to: blockId(1) }, else: { to: blockId(2) } }, extra: { handler: null } },
          { join: [], insts: [call], term, extra: { handler: null } },
          { join: [], insts: [], term: { t: "return", v: valueId(0) }, extra: { handler: null } },
        ];
  return {
    stage: "generic",
    id: funcId(def.id),
    name: stringId(0),
    kind: { k: "normal", strict: true, thisMode: "strict", constructorKind: "none" },
    params,
    restParam: false,
    captures: [],
    entries: "direct",
    result: fromMachineOrJs({ k: "js" }),
    span,
    graph: { blocks },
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
    const unboxRefs = INTRINSICS.filter((d) => d.lower.k === "lop" && d.lower.template.op === "unboxRef").map((d) => `H22 kindUnproven ${d.name}`);
    assert.ok(unboxRefs.length > 0);
    assert.deepStrictEqual(bad, unboxRefs);
  });
  const lirModule = (rows: readonly IntrinsicDef[]): LModule => ({
    files: [file],
    shapes: [],
    icSites: [],
    layouts: [],
    staticCells: [],
    runtimeFns: [],
    externals: [],
    resumePoints: [],
    funcs: rows.map(lirFunc),
  });
  test("every llvm row in the table verifies as a LIR intrinsic call", () => {
    const rows = INTRINSICS.filter((d) => d.lower.k === "llvm");
    const bad = verifyLirModule(lirModule(rows), ctx).map((d) => `${d.rule} ${d.why} ${d.at.k === "func" ? rows[d.at.func]?.name : ""}`);
    assert.deepStrictEqual(bad, []);
  });
  test("made-up llvm rows: a machine result is accepted, a js result is rcResult (D155)", () => {
    const row = (id: number, result: IntrinsicDef["result"]): IntrinsicDef => ({
      id: intrinsicId(id),
      name: `made${id}`,
      params: [{ k: "machine", m: "i32" }],
      result,
      effects: { throws: false, allocates: false, reads: false, writes: false },
      lower: { k: "llvm", name: "llvm.ctpop.i32" },
    });
    const rows = [row(0, { k: "machine", m: "i32" }), row(1, { k: "js" })];
    const found = verifyLirModule(lirModule(rows), { strings, intrinsics: rows }).map((d) => [
      d.rule,
      d.why,
      d.at.k === "func" ? d.at.func : -1,
    ]);
    assert.ok(found.some(([rule, why, f]) => rule === "L4" && why === "rcResult" && f === 1));
    assert.ok(!found.some(([, , f]) => f === 0));
  });
  test("the compile-time agreement checks hold, and would fail on a mismatch", () => {
    const agree: IntrinsicListsAgree["length"] = 11;
    const contained: Within<DefIArithOp, IArithOp> = true;
    const extraOp: Within<DefIArithOp | "pow", IArithOp> = false;
    const tagTests: Within<DefTagTest, TagTest> = true;
    const tagTestsBack: Within<TagTest, DefTagTest> = false;
    const sameKeys: SameKeys<"loadRaw"> = true;
    assert.deepStrictEqual([agree, contained, extraOp, tagTests, tagTestsBack, sameKeys], [11, true, false, true, false, true]);
  });
});
