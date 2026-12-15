import type { BlockId, Callee, LBlock, LEdge, LOp, LTerm, ValueId } from "../ir/index.js";

export type Renaming = { readonly v: (v: ValueId) => ValueId; readonly b: (b: BlockId) => BlockId };

const opValues = (op: LOp, v: (x: ValueId) => ValueId): LOp => {
  switch (op.op) {
    case "int":
    case "float":
    case "valueConst":
    case "staticCell":
    case "icRead":
    case "allocStack":
      return op;
    case "iarith":
    case "iarithOvf":
    case "icmp":
    case "fcmp":
      return { ...op, a: v(op.a), b: v(op.b) };
    case "farith":
      return { ...op, a: v(op.a), b: op.b === null ? null : v(op.b) };
    case "extract":
      return { ...op, t: v(op.t) };
    case "conv":
    case "boxInt32":
    case "boxF64":
    case "boxBool":
    case "boxRef":
    case "unboxInt32":
    case "unboxF64":
    case "unboxBool":
    case "unboxRef":
    case "tagTest":
    case "kindTest":
    case "loadShape":
    case "loadRcword":
    case "cellPage":
    case "cellKey":
    case "retireCell":
    case "retain":
    case "release":
    case "releaseReuse":
      return { ...op, a: v(op.a) };
    case "select":
      return { ...op, c: v(op.c), a: v(op.a), b: v(op.b) };
    case "loadField":
    case "clearField":
      return { ...op, base: v(op.base) };
    case "storeField":
    case "initField":
      return { ...op, base: v(op.base), val: v(op.val) };
    case "loadElem":
      return { ...op, base: v(op.base), index: v(op.index) };
    case "storeElem":
      return { ...op, base: v(op.base), index: v(op.index), val: v(op.val) };
    case "loadSlot":
    case "clearSlot":
      return { ...op, obj: v(op.obj), slot: v(op.slot) };
    case "storeSlot":
      return { ...op, obj: v(op.obj), slot: v(op.slot), val: v(op.val) };
    case "loadRaw":
    case "loadRawOwned":
      return { ...op, ptr: v(op.ptr) };
    case "storeRaw":
    case "storeRawOwned":
      return { ...op, ptr: v(op.ptr), val: v(op.val) };
    case "storeRcword":
      return { ...op, a: v(op.a), val: v(op.val) };
    case "alloc":
      return { ...op, shape: v(op.shape) };
    case "allocVar":
      return { ...op, shape: v(op.shape), extra: v(op.extra) };
    case "allocReuse":
      return { ...op, mem: v(op.mem), shape: v(op.shape) };
    case "callRuntimeNT":
    case "intrinsic":
      return { ...op, args: op.args.map(v) };
    case "coroResume":
    case "coroDone":
    case "coroPromise":
      return { ...op, h: v(op.h) };
    case "exnValue":
      return { ...op, e: v(op.e) };
  }
};

const edge = (e: LEdge, r: Renaming): LEdge => ({ to: r.b(e.to), args: e.args.map(r.v) });

const callee = (c: Callee, r: Renaming): Callee => (c.k === "jsGeneric" ? { k: "jsGeneric", closure: r.v(c.closure) } : c);

const term = (t: LTerm, r: Renaming): LTerm => {
  switch (t.t) {
    case "jump":
      return { t: "jump", edge: edge(t.edge, r) };
    case "branch":
      return { ...t, cond: r.v(t.cond), then: edge(t.then, r), else: edge(t.else, r) };
    case "switchInt":
      return { ...t, on: r.v(t.on), cases: t.cases.map((c) => ({ v: c.v, edge: edge(c.edge, r) })), dflt: edge(t.dflt, r) };
    case "invoke":
      return {
        t: "invoke",
        callee: callee(t.callee, r),
        args: t.args.map(r.v),
        normal: edge(t.normal, r),
        unwind: t.unwind === null ? null : r.b(t.unwind),
      };
    case "tailCall":
      return { t: "tailCall", callee: callee(t.callee, r), args: t.args.map(r.v) };
    case "return":
      return { t: "return", v: t.v === null ? null : r.v(t.v) };
    case "throw":
      return { t: "throw", v: r.v(t.v), unwind: t.unwind === null ? null : r.b(t.unwind) };
    case "resume":
      return { t: "resume", e: r.v(t.e) };
    case "catchRet":
      return { t: "catchRet", edge: edge(t.edge, r) };
    case "suspend":
      return { ...t, resume: r.b(t.resume), destroy: r.b(t.destroy) };
    case "trap":
      return t;
  }
};

export const renameBlock = (blk: LBlock, r: Renaming): LBlock => ({
  join: blk.join.map((p) => ({ id: r.v(p.id), ty: p.ty })),
  insts: blk.insts.map((inst) => ({ result: inst.result === null ? null : r.v(inst.result), span: inst.span, op: opValues(inst.op, r.v) })),
  term: term(blk.term, r),
  extra: blk.extra,
});
