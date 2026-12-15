/*
Failure modes of the text form this file covers:
- a field dropped, renamed or reordered by the printer, so parse(print(m)) differs from m;
- an op, terminator or type case the printer or parser does not know (every case is listed below,
  and the record types force one sample per case, so a new op fails to compile until it is added);
- doubles losing bits: -0, NaN, Infinity, subnormals, integers above 2^53;
- strings with quotes, backslashes, newlines, non-ASCII and lone surrogates;
- null printed as `none` confused with an enum member named "none" or "null";
- ValueId-or-enum fields parsed as the wrong alternative;
- recursive types (tuples of tuples, virtual objects inside materialize);
- empty tables and empty lists;
- negative and 64-bit integers;
- an invoke result confused with an instruction result;
- nondeterminism: printing twice, or print(parse(t)), giving different text;
- the parser silently accepting malformed text.
*/
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { swap } from "./ir-swap.js";
import {
  blockId as b,
  frameStateId,
  funcId,
  parseHir,
  parseLir,
  makeInstS,
  staticCellId,
  staticWordId,
  ParseError,
  primSet,
  printHir,
  printLir,
  shapeId,
  stringId as s,
  valueId as v,
  assumptionId,
  contractId,
  envLayoutId,
  intrinsicId,
  layoutId,
  privateNameId,
  resumeId,
  runtimeFnId,
  icSiteId,
  bindingId,
  fileId,
} from "../src/ir/index.js";
import type { HFunc0, HFuncS, HInstS, HModule, HOpS, HTerm, HType, LModule, LOp, LTerm, LType, Span, ValueId } from "../src/ir/index.js";

const sp: Span = { file: fileId(0), start: 3, end: 9 };
const VALUE: HType = { k: "js", prims: primSet(["undefined", "null", "boolean", "int32", "double", "string", "symbol", "bigint"]), obj: { k: "anyObject" } };
const fs0 = frameStateId(0);

const bitsOf = (d: number): bigint => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, d);
  return view.getBigUint64(0);
};

type HOpSamples = { readonly [K in HOpS["op"]]: Extract<HOpS, { op: K }> };
const hOps: HOpSamples = {
  undefined: { op: "undefined" },
  null: { op: "null" },
  empty: { op: "empty" },
  bool: { op: "bool", b: true },
  number: { op: "number", bits: bitsOf(-0) },
  string: { op: "string", s: s(1) },
  bigint: { op: "bigint", s: s(2) },
  regexp: { op: "regexp", pattern: s(1), flags: s(2) },
  templateObject: { op: "templateObject", site: 0, cooked: [s(1), null], raw: [s(1), s(2)] },
  unary: { op: "unary", o: "typeof", a: v(0) },
  binary: { op: "binary", o: "!==", a: v(0), b: v(1) },
  toNumeric: { op: "toNumeric", a: v(0) },
  toNumber: { op: "toNumber", a: v(0) },
  toString: { op: "toString", a: v(0) },
  toPropertyKey: { op: "toPropertyKey", a: v(0) },
  toObject: { op: "toObject", a: v(0) },
  toBoolean: { op: "toBoolean", a: v(0) },
  inc: { op: "inc", a: v(0) },
  dec: { op: "dec", a: v(0) },
  getProp: { op: "getProp", obj: v(0), key: { k: "name", s: s(1) } },
  setProp: { op: "setProp", obj: v(0), key: { k: "index", i: 4294967294 }, val: v(1), strict: true },
  deleteProp: { op: "deleteProp", obj: v(0), key: { k: "symbol", wk: "iterator" }, strict: false },
  hasProp: { op: "hasProp", obj: v(0), key: { k: "value", v: v(1) } },
  defineProp: { op: "defineProp", obj: v(0), key: { k: "name", s: s(1) }, def: { k: "data", val: v(1), writable: true, enumerable: false, configurable: true } },
  getSuper: { op: "getSuper", home: v(0), receiver: v(1), key: { k: "name", s: s(1) } },
  setSuper: { op: "setSuper", home: v(0), receiver: v(1), key: { k: "name", s: s(1) }, val: v(2), strict: true },
  privateGet: { op: "privateGet", obj: v(0), name: privateNameId(3) },
  privateSet: { op: "privateSet", obj: v(0), name: privateNameId(3), val: v(1) },
  privateHas: { op: "privateHas", obj: v(0), name: privateNameId(3) },
  privateDefine: { op: "privateDefine", obj: v(0), name: privateNameId(3), def: { k: "accessor", get: v(1), set: null, enumerable: false, configurable: false } },
  setPrototype: { op: "setPrototype", obj: v(0), proto: v(1) },
  copyDataProperties: { op: "copyDataProperties", target: v(0), src: v(1), excluded: [{ k: "name", s: s(1) }, { k: "value", v: v(2) }] },
  newObject: { op: "newObject", proto: "null", predicted: shapeId(0) },
  newArray: { op: "newArray", elems: [v(0), "hole", v(1)] },
  newArraySpread: { op: "newArraySpread", before: [v(0), "hole"], spread: v(1), after: [{ v: v(2), spread: true }, "hole", { v: v(0), spread: false }] },
  restArray: { op: "restArray", from: 2 },
  argumentsObject: { op: "argumentsObject", mapped: [bindingId(0)] },
  call: { op: "call", callee: v(0), thisArg: v(1), args: [{ v: v(2), spread: false }] },
  construct: { op: "construct", callee: v(0), newTarget: v(0), args: [] },
  superCall: { op: "superCall", args: [{ v: v(2), spread: true }] },
  maybeDirectEval: { op: "maybeDirectEval", callee: v(0), args: [{ v: v(1), spread: false }], contract: contractId(0) },
  intrinsic: { op: "intrinsic", id: intrinsicId(0), args: [v(0), v(1)] },
  closure: { op: "closure", func: funcId(0), captures: [v(0)], home: null },
  classCreate: { op: "classCreate", ctor: v(0), parent: "none" },
  functionSelf: { op: "functionSelf" },
  newTargetValue: { op: "newTargetValue" },
  homeObject: { op: "homeObject" },
  importMeta: { op: "importMeta" },
  machineInt: { op: "machineInt", m: "i64", v: -(2n ** 63n) },
  staticLoad: { op: "staticLoad", word: staticWordId(1) },
  staticStore: { op: "staticStore", word: staticWordId(0), val: v(1) },
  boxNew: { op: "boxNew", init: v(0), binding: bindingId(0) },
  boxLoad: { op: "boxLoad", box: v(0) },
  boxStore: { op: "boxStore", box: v(0), val: v(1) },
  envNew: { op: "envNew", layout: envLayoutId(2), parent: v(0) },
  envLoad: { op: "envLoad", env: v(0), slot: 3 },
  envStore: { op: "envStore", env: v(0), slot: 3, val: v(1) },
  checkInit: { op: "checkInit", v: v(0), name: s(1) },
  dynEnvNew: { op: "dynEnvNew", kind: "with", obj: v(0), outer: v(1) },
  dynLookup: { op: "dynLookup", scope: v(0), name: s(1), fallback: { k: "env", env: v(1), slot: 0 } },
  dynStore: { op: "dynStore", scope: v(0), name: s(1), val: v(1), strict: false, fallback: { k: "global" } },
  dynThis: { op: "dynThis", scope: v(0), name: s(1), fallback: { k: "box", box: v(1) } },
  dynTypeof: { op: "dynTypeof", scope: v(0), name: s(1), fallback: { k: "global" } },
  dynDelete: { op: "dynDelete", scope: v(0), name: s(1), fallback: { k: "global" } },
  globalLoad: { op: "globalLoad", name: s(1), typeofContext: true },
  globalStore: { op: "globalStore", name: s(1), val: v(0), strict: true },
  globalDeclare: { op: "globalDeclare", decls: [{ name: s(1), kind: "function", fn: v(0) }, { name: s(2), kind: "let", fn: null }] },
  getIterator: { op: "getIterator", obj: v(0), async: true },
  iterNext: { op: "iterNext", rec: v(0), arg: null },
  iterResultDone: { op: "iterResultDone", res: v(0) },
  iterResultValue: { op: "iterResultValue", res: v(0) },
  iterClose: { op: "iterClose", rec: v(0) },
  iterCloseOnThrow: { op: "iterCloseOnThrow", rec: v(0) },
  forInStart: { op: "forInStart", obj: v(0) },
  forInNext: { op: "forInNext", it: v(0) },
  isEmpty: { op: "isEmpty", v: v(0) },
  dynamicImport: { op: "dynamicImport", spec: v(0), options: v(1) },
  guardKind: { op: "guardKind", v: v(0), prims: primSet(["int32", "empty"]), obj: { k: "typedArray", elem: "u8c" }, state: fs0 },
  guardShape: { op: "guardShape", v: v(0), shapes: [shapeId(0), shapeId(1)], state: fs0 },
  guardAssumption: { op: "guardAssumption", a: assumptionId(0), state: fs0 },
  i32: { op: "i32", o: "shr", a: v(0), b: v(1), state: null },
  f64: { op: "f64", o: "pow", a: v(0), b: v(1) },
  cmpNum: { op: "cmpNum", o: "ge", a: v(0), b: v(1) },
  slotLoad: { op: "slotLoad", obj: v(0), shape: shapeId(0), slot: 1, assumes: [assumptionId(0)] },
  slotStore: { op: "slotStore", obj: v(0), shape: shapeId(0), slot: 1, val: v(1) },
  shapeTransition: { op: "shapeTransition", obj: v(0), from: shapeId(0), to: shapeId(1), val: v(1) },
  elemLoad: { op: "elemLoad", arr: v(0), index: v(1), kind: "holeyValue", state: fs0 },
  elemStore: { op: "elemStore", arr: v(0), index: v(1), val: v(2), kind: "bi64", state: fs0 },
  arrayLength: { op: "arrayLength", arr: v(0) },
  stringLength: { op: "stringLength", s: v(0) },
  stringConcat: { op: "stringConcat", a: v(0), b: v(1) },
  callKnown: { op: "callKnown", func: funcId(0), closure: v(0), thisArg: v(1), args: [v(2)], assumes: [] },
  kill: { op: "kill", target: { k: "capture", closure: v(0), index: 2 } },
  materialize: {
    op: "materialize",
    obj: { shape: shapeId(0), fields: [{ k: "value", v: v(0) }, { k: "virtual", obj: 0 }, { k: "const", c: { op: "number", bits: bitsOf(Number.NaN) } }, { k: "callResult" }] },
  },
  caught: { op: "caught" },
  resumed: { op: "resumed" },
};

type HTermSamples = { readonly [K in HTerm["t"]]: Extract<HTerm, { t: K }> };
const hTerms: HTermSamples = {
  jump: { t: "jump", edge: { to: b(0) } },
  branch: { t: "branch", cond: v(0), then: { to: b(0) }, else: { to: b(0) } },
  switch: { t: "switch", on: v(0), cases: [{ lit: v(1), edge: { to: b(0) } }], dflt: { to: b(0) } },
  return: { t: "return", v: v(0) },
  throw: { t: "throw", v: v(0) },
  tailCall: { t: "tailCall", callee: v(0), thisArg: v(1), args: [] },
  yield: { t: "yield", v: v(0), next: b(0), ret: b(0), thr: b(0) },
  await: { t: "await", v: v(0), next: b(0), thr: b(0) },
  deopt: { t: "deopt", state: fs0 },
  unreachable: { t: "unreachable" },
};

const hTypes: readonly HType[] = [
  VALUE,
  { ...VALUE, prims: primSet(["undefined", "null", "boolean", "int32", "double", "string", "symbol", "bigint", "empty"]) },
  { k: "js", prims: primSet([]), obj: { k: "shapes", shapes: [shapeId(0)] } },
  { k: "js", prims: primSet(["int32"]), obj: null },
  { k: "machine", m: "i32" },
  { k: "box" },
  { k: "env", layout: envLayoutId(1) },
  { k: "dynEnv" },
  { k: "iterRecord", async: false },
  { k: "forInIter" },
  { k: "cell", kinds: ["box", "env"] },
];

const doubles = [0, -0, 1, -1.5, Number.NaN, Infinity, -Infinity, 5e-324, 2 ** 53 + 2, 1e21, 0.1, -2147483648];

const H_STRINGS = ["f", 'quote " back \\ nl \n tab \t', "é中\ud800 lone", ""];

const instS = (op: HOpS, result: ValueId | null, hint: HType | null, i: number): HInstS => {
  const base = { result, span: sp, hint };
  const link = { func: funcId(0), resume: resumeId(i) };
  const built = op.op === "intrinsic" ? makeInstS(base, op, i % 2 === 0 ? null : link) : (makeInstS(base, op, link) ?? makeInstS(base, op, null));
  if (built === null) throw new Error(`no instruction form for ${op.op}`);
  return built;
};

const hModule = (): HModule => {
  const ops = Object.values(hOps);
  const insts = [
    ...ops.map((op, i) => instS(op, v(100 + i), hTypes[i % hTypes.length]!, i)),
    ...doubles.map((d) => instS({ op: "number", bits: bitsOf(d) }, null, null, 0)),
  ];
  const terms = Object.values(hTerms);
  const speculated: HFuncS = {
    stage: "speculated",
    id: funcId(0),
    name: s(0),
    kind: { k: "normal", strict: true, thisMode: "lexical", constructorKind: "none" },
    params: hTypes.map((ty, i) => ({ id: v(i), ty })),
    restParam: true,
    graph: {
      blocks: [
        {
          join: [{ id: v(50), ty: VALUE, incoming: [{ from: b(1), v: v(0) }, { from: b(2), v: v(1) }] }],
          insts,
          term: terms[0]!,
          extra: { handler: null, entry: { func: funcId(1), resume: resumeId(0) }, origin: { func: funcId(1), block: b(0) } },
        },
        ...terms.slice(1).map((term, i) => ({
          join: [],
          insts: [],
          term,
          extra: { handler: i % 2 === 0 ? b(0) : null, entry: { func: funcId(0), resume: resumeId(i) }, origin: null },
        })),
      ],
    },
    frameStates: [{ id: fs0, func: funcId(0), resume: resumeId(0), slots: [{ k: "const", c: { op: "string", s: s(1) } }], outer: null }],
    virtualObjects: [{ shape: shapeId(0), fields: [{ k: "virtual", obj: 0 }] }],
    captures: [bindingId(0)],
    span: sp,
  };
  const generic: HFunc0 = {
    stage: "generic",
    id: funcId(1),
    name: s(3),
    kind: { k: "evalCode", contract: null, strict: false },
    params: [],
    restParam: false,
    graph: { blocks: [{ join: [], insts: [], term: { t: "unreachable" }, extra: { handler: null } }] },
    resumePoints: [{ id: resumeId(0), block: b(0), after: 0, live: [v(0), v(3)] }],
    captures: [],
    span: sp,
  };
  return {
    files: [{ id: fileId(0), path: s(0), importsIntrinsics: true, package: s(1), version: s(2) }],
    envLayouts: [{ id: envLayoutId(0), slots: [{ binding: bindingId(0), name: s(1) }] }],
    generic: [generic],
    funcs: [speculated, generic],
    bindings: [
      { id: bindingId(0), name: s(0), kind: "catchParam", home: { k: "env", layout: envLayoutId(0), slot: 2 } },
      { id: bindingId(1), name: s(0), kind: "let", home: { k: "static", word: staticWordId(1) } },
    ],
    shapes: [
      {
        id: shapeId(0),
        kind: "object",
        proto: { k: "staticObject", sym: { mangled: "_ZN3app5ProtoE" } },
        props: [{ key: { k: "string", s: s(0) }, slot: 0, attrs: { writable: true, enumerable: true, configurable: false, accessor: false } }],
        inlineSlots: 4,
        extensible: true,
        dictionary: false,
        acyclic: false,
        trace: { words: ["value", "ref", "raw"], tail: "values" },
        origin: { k: "tsType", typeName: s(0), span: sp },
      },
    ],
    icSites: [{ id: icSiteId(0), access: "instanceof", key: null, capacity: 4, span: sp }],
    evalContracts: [
      {
        id: contractId(0),
        span: sp,
        strict: false,
        scopes: [{ kind: "with", bindings: [{ name: s(0), binding: bindingId(0), kind: "let", writable: true, mayBeUninitialised: true, slot: 0, envSlot: null }], dynSlot: 1 }],
        thisSlot: "global",
        newTargetSlot: 2,
        homeObjectSlot: "unavailable",
        superCallAllowed: false,
        argumentsAllowed: true,
        privateNames: [{ name: s(0), id: privateNameId(0), brandSlot: 3 }],
        varTarget: { k: "varExtension", slot: 1 },
      },
    ],
    assumptions: [
      { id: assumptionId(0), fact: { k: "holderShape", holder: { k: "builtin", name: s(0) }, shape: shapeId(0) } },
      { id: assumptionId(1), fact: { k: "varExtensionEmpty", site: contractId(0) } },
    ],
    heapLocs: [{ k: "prop", site: { k: "inst", func: funcId(0), v: v(4) }, key: { k: "symbol", wk: "toStringTag" } }, { k: "globalAny" }],
    staticWords: [
      { id: staticWordId(0), ty: "i8", init: -128n },
      { id: staticWordId(1), ty: "f64", init: 0x7ff8_0000_0000_0000n },
      { id: staticWordId(2), ty: "ptr", init: 2n ** 64n - 1n },
    ],
  };
};

type LOpSamples = { readonly [K in LOp["op"]]: Extract<LOp, { op: K }> };
const L = layoutId(0);
const lOps: LOpSamples = {
  int: { op: "int", bits: 64, v: -(2n ** 63n) },
  float: { op: "float", bits: 32, raw: 0x3fc0_0000n },
  valueConst: { op: "valueConst", raw: 0xfffe_0000_ffff_ffffn },
  staticCell: { op: "staticCell", cell: staticCellId(3) },
  iarith: { op: "iarith", o: "lshr", a: v(0), b: v(1) },
  iarithOvf: { op: "iarithOvf", o: "smul", a: v(0), b: v(1) },
  extract: { op: "extract", t: v(0), index: 1 },
  icmp: { op: "icmp", o: "uge", a: v(0), b: v(1) },
  farith: { op: "farith", o: "neg", a: v(0), b: null },
  fcmp: { op: "fcmp", o: "uno", a: v(0), b: v(1) },
  conv: { op: "conv", o: "bitcast", a: v(0), to: { k: "tuple", elems: [{ k: "tuple", elems: [{ k: "int", bits: 1 }] }, { k: "stack", layout: L }] } },
  select: { op: "select", c: v(0), a: v(1), b: v(2) },
  boxInt32: { op: "boxInt32", a: v(0) },
  boxF64: { op: "boxF64", a: v(0) },
  boxBool: { op: "boxBool", a: v(0) },
  boxRef: { op: "boxRef", a: v(0) },
  unboxInt32: { op: "unboxInt32", a: v(0) },
  unboxF64: { op: "unboxF64", a: v(0) },
  unboxBool: { op: "unboxBool", a: v(0) },
  unboxRef: { op: "unboxRef", a: v(0), kinds: ["object", "array"] },
  tagTest: { op: "tagTest", a: v(0), test: "undefinedOrNull" },
  kindTest: { op: "kindTest", a: v(0), kinds: ["shape"] },
  loadField: { op: "loadField", base: v(0), layout: L, field: 1 },
  storeField: { op: "storeField", base: v(0), layout: L, field: 1, val: v(1) },
  initField: { op: "initField", base: v(0), layout: L, field: 1, val: v(1) },
  loadElem: { op: "loadElem", base: v(0), layout: L, index: v(1) },
  storeElem: { op: "storeElem", base: v(0), layout: L, index: v(1), val: v(2) },
  loadSlot: { op: "loadSlot", obj: v(0), slot: v(1) },
  storeSlot: { op: "storeSlot", obj: v(0), slot: v(1), val: v(2) },
  loadShape: { op: "loadShape", a: v(0) },
  loadRcword: { op: "loadRcword", a: v(0) },
  storeRcword: { op: "storeRcword", a: v(0), val: v(1) },
  cellPage: { op: "cellPage", a: v(0) },
  cellKey: { op: "cellKey", a: v(0) },
  retireCell: { op: "retireCell", a: v(0) },
  loadRaw: { op: "loadRaw", ptr: v(0), offset: -8, ty: { k: "ref", kinds: ["code"] } },
  storeRaw: { op: "storeRaw", ptr: v(0), offset: 16, val: v(1) },
  loadRawOwned: { op: "loadRawOwned", ptr: v(0), offset: 24, ty: { k: "value" } },
  storeRawOwned: { op: "storeRawOwned", ptr: v(0), offset: 24, val: v(1) },
  icRead: { op: "icRead", site: icSiteId(0), entry: 3, field: "holder" },
  clearField: { op: "clearField", base: v(0), layout: L, field: 0 },
  clearSlot: { op: "clearSlot", obj: v(0), slot: v(1) },
  alloc: { op: "alloc", layout: L, shape: v(0) },
  allocVar: { op: "allocVar", layout: L, shape: v(0), extra: v(1) },
  allocStack: { op: "allocStack", layout: L },
  retain: { op: "retain", a: v(0) },
  release: { op: "release", a: v(0) },
  releaseReuse: { op: "releaseReuse", a: v(0), layout: L },
  allocReuse: { op: "allocReuse", mem: v(0), layout: L, shape: v(1) },
  callRuntimeNT: { op: "callRuntimeNT", fn: runtimeFnId(0), args: [] },
  intrinsic: { op: "intrinsic", id: intrinsicId(0), args: [v(0)] },
  coroResume: { op: "coroResume", h: v(0) },
  coroDone: { op: "coroDone", h: v(0) },
  coroPromise: { op: "coroPromise", h: v(0) },
  exnValue: { op: "exnValue", e: v(0) },
};

type LTermSamples = { readonly [K in LTerm["t"]]: Extract<LTerm, { t: K }> };
const lTerms: LTermSamples = {
  jump: { t: "jump", edge: { to: b(0), args: [] } },
  branch: { t: "branch", cond: v(0), then: { to: b(0), args: [v(1)] }, else: { to: b(1), args: [] }, weight: "elseCold" },
  switchInt: { t: "switchInt", on: v(0), cases: [{ v: -1n, edge: { to: b(0), args: [] } }], dflt: { to: b(0), args: [v(2), v(3)] } },
  invoke: { t: "invoke", callee: { k: "external", sym: { mangled: "napi_get_undefined" } }, args: [v(0)], normal: { to: b(0), args: [v(1)] }, unwind: null },
  tailCall: { t: "tailCall", callee: { k: "jsGeneric", closure: v(0) }, args: [] },
  return: { t: "return", v: null },
  throw: { t: "throw", v: v(0), unwind: b(1) },
  resume: { t: "resume", e: v(0) },
  catchRet: { t: "catchRet", edge: { to: b(0), args: [] } },
  suspend: { t: "suspend", final: true, resume: b(0), destroy: b(1) },
  trap: { t: "trap", reason: "internal" },
};

const lTypes: readonly LType[] = [
  { k: "int", bits: 8 },
  { k: "float", bits: 32 },
  { k: "value" },
  { k: "ref", kinds: ["box"] },
  { k: "stack", layout: L },
  { k: "raw" },
  { k: "exn" },
  { k: "tuple", elems: [] },
];

const lModule = (): LModule => ({
  files: [{ id: fileId(0), path: s(0), importsIntrinsics: false, package: s(0), version: s(0) }],
  staticCells: [
    { k: "string", s: s(0) },
    { k: "shape", shape: shapeId(0) },
    { k: "templateObject", cooked: [{ k: "string", cell: staticCellId(0) }, { k: "undefined" }], raw: [staticCellId(0)] },
    { k: "object", shape: shapeId(0), slots: [{ k: "immediate", raw: 0xan }, { k: "cell", cell: staticCellId(0) }] },
    { k: "function", shape: shapeId(0), runs: runtimeFnId(0), slots: [] },
    { k: "array", shape: shapeId(0), elems: [{ k: "immediate", raw: 0xfffe_0000_0000_0007n }] },
  ],
  resumePoints: [
    { func: funcId(0), resume: resumeId(0), live: [{ v: v(0), ty: { k: "value" } }, { v: v(3), ty: { k: "int", bits: 32 } }] },
    { func: funcId(0), resume: resumeId(2), live: [] },
  ],
  shapes: [],
  icSites: [{ id: icSiteId(0), access: "get", key: { k: "string", s: s(0) }, capacity: 4, span: sp }],
  layouts: [
    { id: L, kind: "box", fields: [{ ty: { k: "value" }, offset: 16 }], tail: { k: "none" } },
    { id: layoutId(1), kind: "stackObject", fields: [], tail: { k: "array", elem: { k: "value" }, lengthField: 0 } },
  ],
  runtimeFns: [
    {
      id: runtimeFnId(0),
      name: s(0),
      sig: { params: [{ ty: { k: "value" }, conv: "borrowed" }], ret: { ty: { k: "value" }, conv: "owned" } },
      mayThrow: true,
      mayCallJs: false,
      allocates: true,
      reads: true,
      writes: false,
    },
  ],
  externals: [{ sym: { mangled: "napi_get_undefined" }, sig: { params: [], ret: null }, mayThrow: false }],
  funcs: [
    {
      id: funcId(0),
      name: { mangled: "_ZN3app1fEv" },
      linkage: "exportCxx",
      sig: { params: lTypes.map((ty) => ({ ty, conv: "borrowed" as const })), ret: { ty: { k: "value" }, conv: "owned" } },
      kind: { k: "twin", of: funcId(0) },
      graph: {
        blocks: [
          {
            join: lTypes.map((ty, i) => ({ id: v(i), ty })),
            insts: Object.values(lOps).map((op, i) => ({ result: i % 3 === 0 ? null : v(20 + i), span: sp, op })),
            term: lTerms.invoke,
            extra: { k: "normal" },
          },
          ...Object.values(lTerms)
            .filter((t) => t.t !== "invoke")
            .map((term, i) => ({ join: [], insts: [], term, extra: i % 3 === 0 ? { k: "cleanup" as const } : { k: "catch" as const } })),
          { join: [], insts: [], term: { ...lTerms.invoke, unwind: b(2) }, extra: { k: "normal" } },
        ],
      },
      span: sp,
    },
  ],
});

describe("IR text form", () => {
  test("HIR: every op, terminator and type round-trips", () => {
    const m = hModule();
    const text = printHir(H_STRINGS, m);
    assert.deepStrictEqual(parseHir(text), { strings: H_STRINGS, module: m });
    assert.equal(printHir(H_STRINGS, parseHir(text).module), text);
    assert.equal(printHir(H_STRINGS, m), text);
  });

  test("LIR: every op, terminator and type round-trips", () => {
    const m = lModule();
    const text = printLir(["s"], m);
    assert.deepStrictEqual(parseLir(text), { strings: ["s"], module: m });
    assert.equal(printLir(["s"], parseLir(text).module), text);
  });

  test("doubles keep their exact bits", () => {
    const m = hModule();
    const parsed = parseHir(printHir(H_STRINGS, m)).module;
    const bits = (mm: HModule) =>
      mm.funcs[0]!.graph.blocks[0]!.insts.flatMap((i) => (i.op.op === "number" ? [i.op.bits] : []));
    assert.deepStrictEqual(bits(parsed), bits(m));
    assert.ok(bits(parsed).includes(bitsOf(-0)));
    assert.ok(bits(parsed).includes(bitsOf(2 ** 53 + 2)));
  });

  test("hand-written text in the documented style parses and prints back unchanged", () => {
    const text = `hir
strings [
  s"f"
]
files [
  (id=file0 path=s"f" importsIntrinsics=false package=s"f" version=s"f")
]
bindings []
shapes []
icSites []
envLayouts []
evalContracts []
assumptions []
heapLocs []
staticWords []

generic

func fn0 stage=generic name=s"f" kind=normal(strict=true thisMode=strict constructorKind=none) restParam=false captures=[] span=@0:0..40 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value, %3: value)
  resumePoints []
b0: handler=none
  %4 = number 1 @0:3..4
  %5 = binary "<", %3, %4 hint=js(prims={boolean} obj=none) @0:3..10
  %6 = toBoolean %5 @0:3..10
  branch %6, b1, b2
b1: handler=none
  jump b2
b2: handler=none
  %7 = phi value [b0: %3, b1: %4]
  return %7
}

funcs
`;
    const parsed = parseHir(text);
    assert.equal(printHir(parsed.strings, parsed.module), text);
  });

  test("malformed text is rejected, not repaired", () => {
    const good = printHir(H_STRINGS, { ...hModule(), funcs: [hModule().funcs[1]!] });
    assert.throws(() => parseHir(swap(good, "b0:", "b1:")), ParseError);
    assert.throws(() => parseHir(swap(good, "unreachable", "unreachabl")), ParseError);
    assert.throws(() => parseHir(swap(good, "strings [", "strings (")), ParseError);
    assert.throws(() => parseHir(swap(good, 's"f"', 's"f')), ParseError);
    const lir = printLir(["s"], lModule());
    assert.throws(() => parseLir(swap(lir, "capacity=4", "capacity=5")), ParseError);
    assert.throws(() => parseLir(swap(lir, "kind=box", "kind=boxx")), ParseError);
  });

  test("a string id outside the table cannot be printed, and only s\"...\" parses", () => {
    const m = hModule();
    const f = m.funcs[1]!;
    assert.throws(() => printHir(H_STRINGS, { ...m, funcs: [{ ...f, name: s(99) }] }), RangeError);
    const text = printHir(H_STRINGS, m);
    assert.throws(() => parseHir(swap(text, 'name=s"" kind=evalCode', "name=str3 kind=evalCode")), ParseError);
  });
  test("the test helper refuses a substitution that matches nothing", () => {
    assert.throws(() => swap("abc", "x", "y"), /matches nothing/);
    assert.throws(() => swap("abc", /x/g, "y"), /matches nothing/);
    assert.equal(swap("abc", /b/g, "y"), "ayc");
  });
  test("LIR floats print as decimals and NaN, never as bits", () => {
    const text = printLir(["s"], lModule());
    assert.ok(text.includes("float f32, 1.5"));
    assert.ok(!text.includes("raw=1069547520"));
  });
  test("the text form has one spelling: named positional fields and long widths are rejected (D156)", () => {
    const text = printHir(H_STRINGS, hModule());
    assert.throws(() => parseHir(swap(text, /^(\s*%\d+ = )toNumeric (%\d+)/m, "$1toNumeric a=$2")), ParseError);
    assert.throws(() => parseHir(swap(text, /^(\s*%\d+ = )binary "!==", /m, "$1binary \"!==\" ")), ParseError);
    const lir = printLir(["s"], lModule());
    assert.ok(lir.includes("int i64, "));
    assert.throws(() => parseLir(swap(lir, "int i64, ", "int bits=64 v=")), ParseError);
    assert.throws(() => parseLir(swap(lir, "ty=i8", "ty=int(bits=8)")), ParseError);
  });
  test("the docs/ir.md examples are printer output (D156)", () => {
    const doc = readFileSync(join(import.meta.dirname, "..", "..", "..", "..", "docs", "ir.md"), "utf8");
    const blocks = (tag: string): string[] =>
      [...doc.matchAll(new RegExp("```" + tag + "\\n([\\s\\S]*?)```", "g"))].map((m) => m[1] ?? "");
    const hir = blocks("tsnc-hir");
    const lir = blocks("tsnc-lir");
    assert.equal(hir.length, 1);
    assert.equal(lir.length, 1);
    for (const t of hir) {
      const p = parseHir(t);
      assert.equal(printHir(p.strings, p.module), t);
    }
    for (const t of lir) {
      const p = parseLir(t);
      assert.equal(printLir(p.strings, p.module), t);
    }
  });
});
