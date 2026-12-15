import type { Callee, Conv, LModule, LOp, LSig, LTerm, LType } from "./lir.js";
import type { BlockId, ValueId } from "./skeleton.js";
import type { IntrinsicDef, MachineOrJs } from "./tables.js";
import { CELL_KINDS } from "./tables.js";

export const L_VALUE: LType = { k: "value" };
export const L_RAW: LType = { k: "raw" };
export const L_I1: LType = { k: "int", bits: 1 };
export const L_I32: LType = { k: "int", bits: 32 };
export const L_F64: LType = { k: "float", bits: 64 };
export const L_EXN: LType = { k: "exn" };
export const L_ANY_REF: LType = { k: "ref", kinds: CELL_KINDS };

export const isRc = (t: LType): boolean => t.k === "value" || t.k === "ref";

export const lEqual = (a: LType, b: LType): boolean => {
  switch (a.k) {
    case "int":
    case "float":
      return b.k === a.k && b.bits === a.bits;
    case "ref":
      return b.k === "ref" && a.kinds.length === b.kinds.length && a.kinds.every((k, i) => b.kinds[i] === k);
    case "stack":
      return b.k === "stack" && b.layout === a.layout;
    case "tuple":
      return b.k === "tuple" && a.elems.length === b.elems.length && a.elems.every((e, i) => lEqual(e, b.elems[i]!));
    case "value":
    case "raw":
    case "exn":
      return b.k === a.k;
  }
};

export const lSubtype = (a: LType, b: LType): boolean =>
  a.k === "ref" && b.k === "ref" ? a.kinds.every((k) => b.kinds.includes(k)) : lEqual(a, b);


export const fromMachineOrJsL = (t: MachineOrJs): LType => {
  switch (t.k) {
    case "js":
      return L_VALUE;
    case "ref":
      return { k: "ref", kinds: t.kinds };
    case "machine":
      switch (t.m) {
        case "i1":
          return L_I1;
        case "i8":
          return { k: "int", bits: 8 };
        case "i16":
          return { k: "int", bits: 16 };
        case "i32":
          return L_I32;
        case "i64":
          return { k: "int", bits: 64 };
        case "f32":
          return { k: "float", bits: 32 };
        case "f64":
          return L_F64;
        case "ptr":
          return L_RAW;
      }
  }
};

export type Check = { readonly v: ValueId; readonly ok: (t: LType) => boolean };
export type Typing = {
  readonly checks: readonly Check[];
  readonly result: LType | null | "bad";
};

const is = (pred: (t: LType) => boolean) => pred;
const isInt = is((t) => t.k === "int");
const isFloat = is((t) => t.k === "float");
const isValue = is((t) => t.k === "value");
const isRaw = is((t) => t.k === "raw");
const isCellLike = is((t) => t.k === "ref" || t.k === "value" || t.k === "stack");
const isRef = is((t) => t.k === "ref");
const isI64 = is((t) => t.k === "int" && t.bits === 64);

export const typeLOp = (
  op: LOp,
  typeOf: (v: ValueId) => LType | undefined,
  module: LModule,
  intrinsics: readonly IntrinsicDef[],
): Typing => {
  const same = (a: ValueId, b: ValueId, pred: (t: LType) => boolean): Check[] => {
    const ta = typeOf(a);
    return [
      { v: a, ok: pred },
      { v: b, ok: (t) => pred(t) && (ta === undefined || lEqual(t, ta)) },
    ];
  };
  const field = (layout: number, index: number): LType | undefined => module.layouts[layout]?.fields[index]?.ty;
  const elem = (layout: number): LType | undefined => {
    const tail = module.layouts[layout]?.tail;
    return tail?.k === "array" ? tail.elem : undefined;
  };
  switch (op.op) {
    case "int":
      return { checks: [], result: { k: "int", bits: op.bits } };
    case "float":
      return { checks: [], result: { k: "float", bits: op.bits } };
    case "valueConst":
      return { checks: [], result: L_VALUE };
    case "staticCell":
      return { checks: [], result: module.staticCells[op.cell] === undefined ? "bad" : L_VALUE };
    case "iarith":
      return { checks: same(op.a, op.b, isInt), result: typeOf(op.a) ?? "bad" };
    case "iarithOvf": {
      const t = typeOf(op.a);
      return { checks: same(op.a, op.b, isInt), result: t === undefined ? "bad" : { k: "tuple", elems: [t, L_I1] } };
    }
    case "extract": {
      const t = typeOf(op.t);
      return {
        checks: [{ v: op.t, ok: (x) => x.k === "tuple" }],
        result: t?.k === "tuple" ? (t.elems[op.index] ?? "bad") : "bad",
      };
    }
    case "icmp":
      return { checks: same(op.a, op.b, isInt), result: L_I1 };
    case "farith":
      return {
        checks: op.b === null ? [{ v: op.a, ok: isFloat }] : same(op.a, op.b, isFloat),
        result: (op.o === "neg") === (op.b === null) ? (typeOf(op.a) ?? "bad") : "bad",
      };
    case "fcmp":
      return { checks: same(op.a, op.b, isFloat), result: L_I1 };
    case "conv": {
      const to = op.to;
      const from = (pred: (t: LType) => boolean): Typing => ({ checks: [{ v: op.a, ok: pred }], result: to });
      const bits = (t: LType): number => (t.k === "int" || t.k === "float" ? t.bits : 64);
      switch (op.o) {
        case "zext":
        case "sext":
          return to.k === "int" ? from((t) => t.k === "int" && t.bits < to.bits) : { checks: [], result: "bad" };
        case "trunc":
          return to.k === "int" ? from((t) => t.k === "int" && t.bits > to.bits) : { checks: [], result: "bad" };
        case "sitofp":
        case "uitofp":
          return to.k === "float" ? from(isInt) : { checks: [], result: "bad" };
        case "fptosi":
          return to.k === "int" ? from(isFloat) : { checks: [], result: "bad" };
        case "fpext":
          return to.k === "float" ? from((t) => t.k === "float" && t.bits < to.bits) : { checks: [], result: "bad" };
        case "fptrunc":
          return to.k === "float" ? from((t) => t.k === "float" && t.bits > to.bits) : { checks: [], result: "bad" };
        case "bitcast":
          return to.k === "int" || to.k === "float"
            ? from((t) => (t.k === "int" || t.k === "float") && bits(t) === bits(to))
            : { checks: [], result: "bad" };
        case "ptrToInt":
          return to.k === "int" && to.bits === 64 ? from(isRaw) : { checks: [], result: "bad" };
        case "intToPtr":
          return to.k === "raw" ? from((t) => t.k === "int" && t.bits === 64) : { checks: [], result: "bad" };
        case "toInt32":
          return to.k === "int" && to.bits === 32 ? from(isFloat) : { checks: [], result: "bad" };
      }
      break;
    }
    case "select": {
      const ta = typeOf(op.a);
      return { checks: [{ v: op.c, ok: (t) => lEqual(t, L_I1) }, ...same(op.a, op.b, (t) => !isRc(t))], result: ta ?? "bad" };
    }
    case "boxInt32":
      return { checks: [{ v: op.a, ok: (t) => lEqual(t, L_I32) }], result: L_VALUE };
    case "boxF64":
      return { checks: [{ v: op.a, ok: (t) => lEqual(t, L_F64) }], result: L_VALUE };
    case "boxBool":
      return { checks: [{ v: op.a, ok: (t) => lEqual(t, L_I1) }], result: L_VALUE };
    case "boxRef":
      return { checks: [{ v: op.a, ok: (t) => t.k === "ref" }], result: L_VALUE };
    case "unboxInt32":
      return { checks: [{ v: op.a, ok: isValue }], result: L_I32 };
    case "unboxF64":
      return { checks: [{ v: op.a, ok: isValue }], result: L_F64 };
    case "unboxBool":
      return { checks: [{ v: op.a, ok: isValue }], result: L_I1 };
    case "unboxRef":
      return { checks: [{ v: op.a, ok: isValue }], result: op.kinds.length > 0 ? { k: "ref", kinds: op.kinds } : "bad" };
    case "tagTest":
      return { checks: [{ v: op.a, ok: isValue }], result: L_I1 };
    case "kindTest":
      return { checks: [{ v: op.a, ok: (t) => t.k === "ref" }], result: L_I1 };
    case "loadField":
      return { checks: [{ v: op.base, ok: isCellLike }], result: field(op.layout, op.field) ?? "bad" };
    case "storeField":
    case "initField": {
      const f = field(op.layout, op.field);
      return {
        checks: [
          { v: op.base, ok: isCellLike },
          { v: op.val, ok: (t) => f !== undefined && lSubtype(t, f) },
        ],
        result: f === undefined ? "bad" : null,
      };
    }
    case "loadElem": {
      const e = elem(op.layout);
      return { checks: [{ v: op.base, ok: isCellLike }, { v: op.index, ok: isI64 }], result: e ?? "bad" };
    }
    case "storeElem": {
      const e = elem(op.layout);
      return {
        checks: [
          { v: op.base, ok: isCellLike },
          { v: op.index, ok: isI64 },
          { v: op.val, ok: (t) => e !== undefined && lSubtype(t, e) },
        ],
        result: e === undefined ? "bad" : null,
      };
    }
    case "clearField": {
      const f = field(op.layout, op.field);
      return { checks: [{ v: op.base, ok: isCellLike }], result: f !== undefined && isRc(f) ? null : "bad" };
    }
    case "loadSlot":
      return { checks: [{ v: op.obj, ok: isCellLike }, { v: op.slot, ok: isInt }], result: L_VALUE };
    case "storeSlot":
      return { checks: [{ v: op.obj, ok: isCellLike }, { v: op.slot, ok: isInt }, { v: op.val, ok: isValue }], result: null };
    case "clearSlot":
      return { checks: [{ v: op.obj, ok: isCellLike }, { v: op.slot, ok: isInt }], result: null };
    case "loadShape":
      return { checks: [{ v: op.a, ok: isCellLike }], result: L_RAW };
    case "loadRcword":
      return { checks: [{ v: op.a, ok: isRef }], result: { k: "int", bits: 64 } };
    case "storeRcword":
      return { checks: [{ v: op.a, ok: isRef }, { v: op.val, ok: (t) => t.k === "int" && t.bits === 64 }], result: null };
    case "cellPage":
    case "retireCell":
      return { checks: [{ v: op.a, ok: isRef }], result: L_RAW };
    case "cellKey":
      return { checks: [{ v: op.a, ok: isRef }], result: { k: "int", bits: 64 } };
    case "loadRaw":
      return { checks: [{ v: op.ptr, ok: isRaw }], result: op.ty.k === "tuple" ? "bad" : op.ty };
    case "storeRaw":
      return { checks: [{ v: op.ptr, ok: isRaw }, { v: op.val, ok: (t) => t.k !== "tuple" }], result: null };
    case "loadRawOwned":
      return { checks: [{ v: op.ptr, ok: isRaw }], result: isRc(op.ty) ? op.ty : "bad" };
    case "storeRawOwned":
      return { checks: [{ v: op.ptr, ok: isRaw }, { v: op.val, ok: isRc }], result: null };
    case "icRead":
      return {
        checks: [],
        result: op.site < 0 || op.site >= module.icSites.length || op.entry < 0 || op.entry >= 4 ? "bad" : op.field === "slot" ? L_I32 : L_RAW,
      };
    case "alloc":
    case "allocVar":
    case "allocReuse": {
      const layout = module.layouts[op.layout];
      const checks: Check[] = [{ v: op.shape, ok: isRaw }];
      if (op.op === "allocVar") checks.push({ v: op.extra, ok: isInt });
      if (op.op === "allocReuse") checks.push({ v: op.mem, ok: isRaw });
      const kind = layout?.kind;
      const ok = kind !== undefined && kind !== "stackObject" && (op.op !== "allocVar" || layout?.tail.k === "array");
      return { checks, result: ok ? { k: "ref", kinds: [kind] } : "bad" };
    }
    case "allocStack":
      return { checks: [], result: module.layouts[op.layout]?.kind === "stackObject" ? { k: "stack", layout: op.layout } : "bad" };
    case "retain":
      return { checks: [{ v: op.a, ok: isRc }], result: typeOf(op.a) ?? "bad" };
    case "release":
      return { checks: [{ v: op.a, ok: isRc }], result: null };
    case "releaseReuse":
      return { checks: [{ v: op.a, ok: isRc }], result: module.layouts[op.layout] === undefined ? "bad" : L_RAW };
    case "callRuntimeNT": {
      const d = module.runtimeFns[op.fn];
      if (d === undefined || d.mayThrow || d.mayCallJs) return { checks: [], result: "bad" };
      return { checks: argChecks(op.args, d.sig), result: d.sig.params.length === op.args.length ? (d.sig.ret?.ty ?? null) : "bad" };
    }
    case "intrinsic": {
      const def = intrinsics[op.id];
      if (def === undefined || def.effects.throws || def.params.length !== op.args.length) return { checks: [], result: "bad" };
      return {
        checks: op.args.map((v, i) => ({ v, ok: (t: LType) => lSubtype(t, fromMachineOrJsL(def.params[i]!)) })),
        result: def.result === null || def.result.k === "never" ? null : fromMachineOrJsL(def.result),
      };
    }
    case "coroResume":
      return { checks: [{ v: op.h, ok: isRaw }], result: null };
    case "coroDone":
      return { checks: [{ v: op.h, ok: isRaw }], result: L_I1 };
    case "coroPromise":
      return { checks: [{ v: op.h, ok: isRaw }], result: L_RAW };
    case "exnValue":
      return { checks: [{ v: op.e, ok: (t) => t.k === "exn" }], result: L_VALUE };
  }
};

const argChecks = (args: readonly ValueId[], sig: LSig): Check[] =>
  args.map((v, i) => ({ v, ok: (t: LType) => sig.params[i] !== undefined && lSubtype(t, sig.params[i].ty) }));

export const GENERIC_CLOSURE: LType = { k: "ref", kinds: CELL_KINDS };

export const GENERIC_SIG: LSig = {
  params: [
    { ty: GENERIC_CLOSURE, conv: "borrowed" },
    { ty: L_VALUE, conv: "borrowed" },
    { ty: L_VALUE, conv: "borrowed" },
    { ty: L_I32, conv: "borrowed" },
    { ty: L_VALUE, conv: "borrowed" },
    { ty: L_VALUE, conv: "borrowed" },
    { ty: L_VALUE, conv: "borrowed" },
    { ty: L_VALUE, conv: "borrowed" },
    { ty: L_VALUE, conv: "owned" },
  ],
  ret: { ty: L_VALUE, conv: "owned" },
};

export type CalleeDecl = { readonly sig: LSig; readonly needsInvoke: boolean; readonly genericEntry: boolean };

export const calleeDecl = (callee: Callee, module: LModule): CalleeDecl | undefined => {
  switch (callee.k) {
    case "func": {
      const f = module.funcs[callee.func];
      return f === undefined ? undefined : { sig: f.sig, needsInvoke: true, genericEntry: f.kind.k === "jsEntry" && f.kind.generic };
    }
    case "runtime": {
      const r = module.runtimeFns[callee.fn];
      return r === undefined ? undefined : { sig: r.sig, needsInvoke: r.mayThrow || r.mayCallJs, genericEntry: false };
    }
    case "jsGeneric":
      return { sig: { params: GENERIC_SIG.params.slice(1), ret: GENERIC_SIG.ret }, needsInvoke: true, genericEntry: true };
    case "external": {
      const e = module.externals.find((x) => x.sym.mangled === callee.sym.mangled);
      return e === undefined ? undefined : { sig: e.sig, needsInvoke: true, genericEntry: false };
    }
  }
};

export const calleeArgChecks = (args: readonly ValueId[], sig: LSig): readonly Check[] => argChecks(args, sig);

export const convOf = (sig: LSig, i: number): Conv => sig.params[i]?.conv ?? "borrowed";

export type Succ = {
  readonly to: BlockId;
  readonly args: readonly ValueId[] | "exn" | "none";
  readonly via: "edge" | "unwind" | "normal" | "suspend" | "catchRet";
};

export const lSuccs = (term: LTerm): readonly Succ[] => {
  switch (term.t) {
    case "jump":
      return [{ to: term.edge.to, args: term.edge.args, via: "edge" }];
    case "branch":
      return [
        { to: term.then.to, args: term.then.args, via: "edge" },
        { to: term.else.to, args: term.else.args, via: "edge" },
      ];
    case "switchInt":
      return [...term.cases.map((c) => ({ to: c.edge.to, args: c.edge.args, via: "edge" as const })), { to: term.dflt.to, args: term.dflt.args, via: "edge" }];
    case "invoke":
      return [
        { to: term.normal.to, args: term.normal.args, via: "normal" },
        ...(term.unwind === null ? [] : [{ to: term.unwind, args: "exn" as const, via: "unwind" as const }]),
      ];
    case "throw":
      return term.unwind === null ? [] : [{ to: term.unwind, args: "exn", via: "unwind" }];
    case "catchRet":
      return [{ to: term.edge.to, args: term.edge.args, via: "catchRet" }];
    case "suspend":
      return [
        { to: term.resume, args: "none", via: "suspend" },
        { to: term.destroy, args: "none", via: "suspend" },
      ];
    case "tailCall":
    case "return":
    case "resume":
    case "trap":
      return [];
  }
};
