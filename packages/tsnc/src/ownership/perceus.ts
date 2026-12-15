import { blockId, cfgOf, valueId } from "../ir/index.js";
import type { BlockId, IntrinsicDef, LayoutId, LBlock, LEdge, LFunc, LInst, LModule, LOp, LTerm, LType, Param, Span, ValueId } from "../ir/index.js";
import { calleeDecl, convOf, isRc, L_EXN, lSuccs, typeLOp } from "../ir/lirTypes.js";
import type { Callee } from "../ir/index.js";
import { renameBlock } from "../lir-build/renumber.js";
import { paramConv } from "tsnc-intrinsics/def";

type Mode = "consume" | "borrow" | "move";
type Visit = (v: ValueId, mode: Mode) => ValueId;

type MBlock = { join: Param<LType>[]; insts: LInst[]; term: LTerm; extra: LBlock["extra"] };

type Origin =
  | { readonly k: "owned" }
  | { readonly k: "borrowed"; readonly base: ValueId | null };

const LOADS: ReadonlySet<LOp["op"]> = new Set(["loadField", "loadSlot", "loadRaw"]);
const INVALIDATES_LOADS: ReadonlySet<LOp["op"]> = new Set([
  "alloc",
  "allocVar",
  "allocReuse",
  "storeField",
  "storeSlot",
  "clearField",
  "clearSlot",
  "storeRaw",
  "storeRawOwned",
]);

const ALWAYS: Origin = { k: "borrowed", base: null };
const OWNED: Origin = { k: "owned" };

const resultOrigin = (op: LOp, operand: (v: ValueId) => Origin | undefined, rc: (v: ValueId) => boolean): Origin | "notRc" => {
  switch (op.op) {
    case "alloc":
    case "allocVar":
    case "allocReuse":
    case "retain":
    case "loadRawOwned":
    case "callNT":
    case "exnValue":
      return OWNED;
    case "boxRef":
    case "unboxRef":
      return operand(op.a)?.k === "owned" ? OWNED : { k: "borrowed", base: op.a };
    case "loadField":
      return { k: "borrowed", base: rc(op.base) ? op.base : null };
    case "loadSlot":
      return { k: "borrowed", base: rc(op.obj) ? op.obj : null };
    case "loadRaw":
    case "staticCell":
    case "valueConst":
    case "boxInt32":
    case "boxF64":
    case "boxBool":
      return ALWAYS;
    case "int":
    case "float":
    case "iarith":
    case "iarithOvf":
    case "extract":
    case "icmp":
    case "farith":
    case "fcmp":
    case "conv":
    case "select":
    case "unboxInt32":
    case "unboxF64":
    case "unboxBool":
    case "tagTest":
    case "kindTest":
    case "storeField":
    case "initField":
    case "storeSlot":
    case "loadShape":
    case "storeRaw":
    case "storeRawOwned":
    case "icRead":
    case "clearField":
    case "clearSlot":
    case "allocStack":
    case "funcAddr":
    case "release":
    case "releaseReuse":
    case "intrinsic":
    case "coroResume":
    case "coroDone":
    case "coroPromise":
      return "notRc";
  }
};

const visitOp = (op: LOp, module: LModule, intrinsics: readonly IntrinsicDef[], f: Visit): LOp => {
  const b = (v: ValueId): ValueId => f(v, "borrow");
  switch (op.op) {
    case "int":
    case "float":
    case "valueConst":
    case "staticCell":
    case "icRead":
    case "allocStack":
    case "funcAddr":
      return op;
    case "iarith":
    case "iarithOvf":
    case "icmp":
    case "fcmp":
      return { ...op, a: b(op.a), b: b(op.b) };
    case "farith":
      return { ...op, a: b(op.a), b: op.b === null ? null : b(op.b) };
    case "extract":
      return { ...op, t: b(op.t) };
    case "boxRef":
    case "unboxRef":
      return { ...op, a: f(op.a, "move") };
    case "release":
    case "releaseReuse":
      return { ...op, a: f(op.a, "consume") };
    case "conv":
    case "boxInt32":
    case "boxF64":
    case "boxBool":
    case "unboxInt32":
    case "unboxF64":
    case "unboxBool":
    case "tagTest":
    case "kindTest":
    case "loadShape":
    case "retain":
      return { ...op, a: b(op.a) };
    case "select":
      return { ...op, c: b(op.c), a: b(op.a), b: b(op.b) };
    case "loadField":
    case "clearField":
      return { ...op, base: b(op.base) };
    case "storeField":
    case "initField":
      return { ...op, base: b(op.base), val: f(op.val, "consume") };
    case "loadSlot":
    case "clearSlot":
      return { ...op, obj: b(op.obj), slot: b(op.slot) };
    case "storeSlot":
      return { ...op, obj: b(op.obj), slot: b(op.slot), val: f(op.val, "consume") };
    case "loadRaw":
    case "loadRawOwned":
      return { ...op, ptr: b(op.ptr) };
    case "storeRaw":
      return { ...op, ptr: b(op.ptr), val: b(op.val) };
    case "storeRawOwned":
      return { ...op, ptr: b(op.ptr), val: f(op.val, "consume") };
    case "alloc":
      return { ...op, shape: b(op.shape) };
    case "allocVar":
      return { ...op, shape: b(op.shape), extra: b(op.extra) };
    case "allocReuse":
      return { ...op, mem: b(op.mem), shape: b(op.shape) };
    case "callNT": {
      const decl = calleeDecl(op.callee, module);
      return { ...op, args: op.args.map((v, i) => f(v, decl !== undefined && convOf(decl.sig, i) === "owned" ? "consume" : "borrow")) };
    }
    case "intrinsic": {
      const def = intrinsics[op.id];
      return { ...op, args: op.args.map((v, i) => f(v, def?.params[i] !== undefined && paramConv(def.params[i]) === "owned" ? "consume" : "borrow")) };
    }
    case "coroResume":
    case "coroDone":
    case "coroPromise":
      return { ...op, h: b(op.h) };
    case "exnValue":
      return { ...op, e: b(op.e) };
  }
};

const visitCall = (callee: Callee, args: readonly ValueId[], module: LModule, f: Visit): { callee: Callee; args: ValueId[] } => {
  const decl = calleeDecl(callee, module);
  const c: Callee = callee.k === "jsGeneric" ? { k: "jsGeneric", closure: f(callee.closure, "consume") } : callee;
  return { callee: c, args: args.map((v, i) => f(v, decl !== undefined && convOf(decl.sig, i) === "owned" ? "consume" : "borrow")) };
};

const visitTerm = (term: LTerm, module: LModule, f: Visit): LTerm => {
  switch (term.t) {
    case "branch":
      return { ...term, cond: f(term.cond, "borrow") };
    case "switchInt":
      return { ...term, on: f(term.on, "borrow") };
    case "invoke":
      return { ...term, ...visitCall(term.callee, term.args, module, f) };
    case "tailCall":
      return { ...term, ...visitCall(term.callee, term.args, module, f) };
    case "return":
      return { ...term, v: term.v === null ? null : f(term.v, "consume") };
    case "throw":
      return { ...term, v: f(term.v, "consume") };
    case "resume":
      return { ...term, e: f(term.e, "borrow") };
    case "jump":
    case "catchRet":
    case "suspend":
    case "trap":
      return term;
  }
};

type EdgeRef = { readonly to: BlockId; readonly args: readonly ValueId[]; readonly via: "edge" | "normal" | "unwind" | "suspend" | "catchRet" };

const edgesOf = (term: LTerm): readonly EdgeRef[] =>
  lSuccs(term).map((s) => ({ to: s.to, args: s.args === "exn" || s.args === "none" ? [] : s.args, via: s.via }));

const withEdges = (term: LTerm, edges: readonly LEdge[]): LTerm => {
  const e = (i: number): LEdge => edges[i]!;
  switch (term.t) {
    case "jump":
      return { t: "jump", edge: e(0) };
    case "catchRet":
      return { t: "catchRet", edge: e(0) };
    case "branch":
      return { ...term, then: e(0), else: e(1) };
    case "switchInt":
      return { ...term, cases: term.cases.map((c, i) => ({ v: c.v, edge: e(i) })), dflt: e(term.cases.length) };
    case "invoke":
      return { ...term, normal: e(0), unwind: term.unwind === null ? null : e(1).to };
    case "throw":
      return { ...term, unwind: term.unwind === null ? null : e(0).to };
    case "suspend":
      return { ...term, resume: e(0).to, destroy: e(1).to };
    case "tailCall":
    case "return":
    case "resume":
    case "trap":
      return term;
  }
};

const collect = (visit: (f: Visit) => unknown): { v: ValueId; mode: Mode }[] => {
  const out: { v: ValueId; mode: Mode }[] = [];
  visit((v, mode) => {
    out.push({ v, mode });
    return v;
  });
  return out;
};

const replay = <T>(visit: (f: Visit) => T, repl: readonly ValueId[]): T => {
  let i = 0;
  return visit(() => repl[i++]!);
};

export const perceusFunc = (module: LModule, func: LFunc, intrinsics: readonly IntrinsicDef[]): LFunc => {
  const blocks: MBlock[] = func.graph.blocks.map((b) => ({ join: [...b.join], insts: [...b.insts], term: b.term, extra: b.extra }));
  const span: Span = func.span;
  let next =
    1 +
    Math.max(-1, ...blocks.flatMap((b) => [...b.join.map((p) => p.id), ...b.insts.flatMap((i) => (i.result === null ? [] : [i.result]))]));
  const fresh = (): ValueId => valueId(next++);
  const types = new Map<ValueId, LType>();
  const freshOf = (ty: LType): ValueId => {
    const v = fresh();
    types.set(v, ty);
    return v;
  };
  const addBlock = (b: MBlock): BlockId => {
    blocks.push(b);
    return blockId(blocks.length - 1);
  };
  const cfgNow = () => cfgOf(blocks.length, (b) => lSuccs(blocks[b]!.term).map((s) => s.to));

  const typeAll = (): void => {
    const cfg = cfgNow();
    const order = [...cfg.rpo, ...blocks.map((_, i) => blockId(i)).filter((b) => !cfg.reachable[b])];
    for (const b of blocks) for (const p of b.join) types.set(p.id, p.ty);
    for (const b of order)
      for (const inst of blocks[b]!.insts) {
        const t = typeLOp(inst.op, (v) => types.get(v), module, intrinsics).result;
        if (inst.result !== null && t !== null && t !== "bad") types.set(inst.result, t);
      }
  };
  typeAll();
  const rc = (v: ValueId): boolean => {
    const t = types.get(v);
    return t !== undefined && isRc(t);
  };

  const entryParams = blocks[0]?.join ?? [];

  const reachable0 = cfgNow().reachable;
  const aliasOf = new Map<ValueId, ValueId>();
  const loadDef = new Map<ValueId, { block: number; index: number }>();
  blocks.forEach((blk, bi) =>
    blk.insts.forEach((inst, i) => {
      if (inst.result === null) return;
      if (inst.op.op === "boxRef" || inst.op.op === "unboxRef") aliasOf.set(inst.result, inst.op.a);
      if (LOADS.has(inst.op.op) && rc(inst.result)) loadDef.set(inst.result, { block: bi, index: i });
    }),
  );
  const rootLoad = (u: ValueId): ValueId | null => {
    let w = u;
    const seen = new Set<ValueId>();
    while (aliasOf.has(w) && !seen.has(w)) {
      seen.add(w);
      w = aliasOf.get(w)!;
    }
    return loadDef.has(w) ? w : null;
  };
  const promoted = new Set<ValueId>();
  blocks.forEach((blk, bi) => {
    if (!reachable0[bi]) return;
    const useAt = (u: ValueId, index: number): void => {
      const l = rootLoad(u);
      if (l === null || promoted.has(l)) return;
      const d = loadDef.get(l)!;
      const ok = d.block === bi && d.index < index && blk.insts.slice(d.index + 1, index).every((x) => !INVALIDATES_LOADS.has(x.op.op));
      if (!ok) promoted.add(l);
    };
    blk.insts.forEach((inst, i) => collect((f) => visitOp(inst.op, module, intrinsics, f)).forEach((o) => useAt(o.v, i)));
    const n = blk.insts.length;
    collect((f) => visitTerm(blk.term, module, f)).forEach((o) => useAt(o.v, n));
    edgesOf(blk.term).forEach((e) => e.args.forEach((v) => useAt(v, n)));
  });
  if (promoted.size > 0) {
    const copy = new Map<ValueId, ValueId>([...promoted].map((l) => [l, freshOf(types.get(l)!)]));
    const sub = (v: ValueId): ValueId => copy.get(v) ?? v;
    blocks.forEach((blk, bi) => {
      const renamed = renameBlock(blk, { v: sub, b: (b) => b });
      const insts = blk.insts.flatMap((inst, i): LInst[] => {
        const r = renamed.insts[i]!;
        const c = inst.result === null ? undefined : copy.get(inst.result);
        return c === undefined ? [r] : [{ ...r, result: inst.result }, { result: c, span: inst.span, op: { op: "retain", a: inst.result! } }];
      });
      blocks[bi] = { join: [...blk.join], insts, term: renamed.term, extra: blk.extra };
    });
  }

  const origin = new Map<ValueId, Origin>();
  func.sig.params.forEach((p, i) => {
    const id = entryParams[i]?.id;
    if (id !== undefined && isRc(p.ty)) origin.set(id, p.conv === "owned" ? OWNED : ALWAYS);
  });
  blocks.forEach((blk, bi) => {
    if (bi !== 0) blk.join.forEach((p) => isRc(p.ty) && origin.set(p.id, OWNED));
  });
  {
    const cfg = cfgNow();
    for (const b of cfg.rpo)
      for (const inst of blocks[b]!.insts) {
        const r = inst.result;
        if (r === null || !rc(r)) continue;
        const o = resultOrigin(inst.op, (v) => origin.get(v), rc);
        if (o === "notRc") throw new Error(`perceus internal error: ${inst.op.op} has an RC result, which verified LIR-pre never has`);
        origin.set(r, o);
      }
  }
  const owned = (v: ValueId): boolean => origin.get(v)?.k === "owned";
  const chainOwned = (v: ValueId): ValueId[] => {
    const out: ValueId[] = [];
    const seen = new Set<ValueId>();
    let cur: ValueId | null = v;
    while (cur !== null && !seen.has(cur)) {
      seen.add(cur);
      const o = origin.get(cur);
      if (o === undefined) break;
      if (o.k === "owned") {
        out.push(cur);
        break;
      }
      cur = o.base;
    }
    return out;
  };
  const ownedParams = (b: number): ValueId[] =>
    b === 0 ? entryParams.filter((p) => owned(p.id)).map((p) => p.id) : blocks[b]!.join.filter((p) => isRc(p.ty)).map((p) => p.id);

  const cfg = cfgNow();
  const reachable = cfg.reachable;
  const nOrig = blocks.length;
  const usesOf = (occ: readonly { v: ValueId }[]): ValueId[] => occ.filter((o) => rc(o.v)).flatMap((o) => chainOwned(o.v));
  const termOcc = (b: number) => collect((f) => visitTerm(blocks[b]!.term, module, f));
  const instOcc = (inst: LInst) => collect((f) => visitOp(inst.op, module, intrinsics, f));
  const liveIn: Set<ValueId>[] = blocks.map(() => new Set());
  const liveOutOf = (b: number): Set<ValueId> => {
    const out = new Set<ValueId>();
    for (const e of edgesOf(blocks[b]!.term)) {
      liveIn[e.to]!.forEach((v) => out.add(v));
      e.args.filter(rc).forEach((v) => chainOwned(v).forEach((c) => out.add(c)));
    }
    return out;
  };
  const backward = (b: number, live: Set<ValueId>): Set<ValueId> => {
    const s = new Set(live);
    usesOf(termOcc(b)).forEach((v) => s.add(v));
    for (const inst of [...blocks[b]!.insts].reverse()) {
      if (inst.result !== null) s.delete(inst.result);
      usesOf(instOcc(inst)).forEach((v) => s.add(v));
    }
    blocks[b]!.join.forEach((p) => s.delete(p.id));
    return s;
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const b of [...cfg.rpo].reverse()) {
      const s = backward(b, liveOutOf(b));
      if (s.size !== liveIn[b]!.size || [...s].some((v) => !liveIn[b]!.has(v))) {
        liveIn[b] = s;
        changed = true;
      }
    }
  }

  const incoming = blocks.map(() => 0);
  for (const b of cfg.rpo) for (const e of edgesOf(blocks[b]!.term)) incoming[e.to]! += 1;

  const release = (v: ValueId): LInst => ({ result: null, span, op: { op: "release", a: v } });
  const prefix: ValueId[][] = blocks.map(() => []);

  type Transfer = { pre: LInst[]; repl: ValueId[]; moved: Set<ValueId>; used: Set<ValueId> };
  const transfer = (occ: readonly { v: ValueId; mode: Mode }[], keep: (v: ValueId) => boolean): Transfer => {
    const pre: LInst[] = [];
    const repl = occ.map((o) => o.v);
    const moved = new Set<ValueId>();
    const used = new Set<ValueId>();
    const mode = (o: { v: ValueId; mode: Mode }): "consume" | "borrow" => (o.mode === "move" ? (owned(o.v) ? "consume" : "borrow") : o.mode);
    const copy = (v: ValueId): ValueId => {
      const r = freshOf(types.get(v)!);
      pre.push({ result: r, span, op: { op: "retain", a: v } });
      return r;
    };
    const distinct = [...new Set(occ.filter((o) => rc(o.v)).map((o) => o.v))];
    for (const v of distinct) {
      const idx = occ.flatMap((o, i) => (o.v === v ? [i] : []));
      const cons = idx.filter((i) => mode(occ[i]!) === "consume");
      const bors = idx.filter((i) => mode(occ[i]!) === "borrow");
      chainOwned(v).forEach((c) => used.add(c));
      if (owned(v)) {
        const stays = keep(v) || bors.length > 0;
        cons.forEach((i, k) => {
          if (k === 0 && !stays) moved.add(v);
          else repl[i] = copy(v);
        });
      } else cons.forEach((i) => (repl[i] = copy(v)));
    }
    return { pre, repl, moved, used };
  };

  const rewriteBlock = (b: number): void => {
    const blk = blocks[b]!;
    const liveOut = liveOutOf(b);
    const tOcc = termOcc(b);
    const t = transfer(tOcc, (v) => liveOut.has(v));
    let term = replay((f) => visitTerm(blk.term, module, f), t.repl);
    const ownAtTerm = new Set<ValueId>([...liveOut, ...t.used].filter((v) => !t.moved.has(v)));
    const edges = edgesOf(blk.term);
    const edgePre: LInst[] = [];
    const copies: ValueId[] = [];
    const plans = edges.map((e) => {
      const target = blocks[e.to]!;
      const offset = target.join.length - e.args.length;
      const consumed = new Set<ValueId>();
      const args = e.args.map((v, i) => {
        const p = target.join[i + offset];
        if (p === undefined || !isRc(p.ty) || !rc(v)) return v;
        if (owned(v) && ownAtTerm.has(v) && !liveIn[e.to]!.has(v) && !consumed.has(v)) {
          consumed.add(v);
          return v;
        }
        const r = freshOf(types.get(v)!);
        edgePre.push({ result: r, span, op: { op: "retain", a: v } });
        copies.push(r);
        consumed.add(r);
        return r;
      });
      return { e, args, consumed, offset };
    });
    const ownAfter = [...ownAtTerm, ...copies];
    const exitDrops = term.t === "invoke" && term.unwind === null ? ownAfter : [];
    const newEdges = plans.map(({ e, args, consumed, offset }): LEdge => {
      const drops = ownAfter.filter((v) => !consumed.has(v) && !liveIn[e.to]!.has(v)).sort((x, y) => x - y);
      if (drops.length === 0) return { to: e.to, args };
      if (incoming[e.to] === 1 && e.to !== 0) {
        prefix[e.to]!.push(...drops);
        return { to: e.to, args };
      }
      const target = blocks[e.to]!;
      if (target.extra.k !== "normal") {
        const join = target.join.map((p) => ({ id: freshOf(p.ty), ty: p.ty }));
        const split = addBlock({ join, insts: drops.map(release), term: { t: "jump", edge: { to: e.to, args: join.map((p) => p.id) } }, extra: { k: "cleanup" } });
        return { to: split, args: e.via === "unwind" ? [] : args };
      }
      const join = target.join.slice(0, offset).map((p) => ({ id: freshOf(p.ty), ty: p.ty }));
      const split = addBlock({
        join,
        insts: drops.map(release),
        term: { t: "jump", edge: { to: e.to, args: [...join.map((p) => p.id), ...args] } },
        extra: { k: "normal" },
      });
      return { to: split, args: [] };
    });
    term = withEdges(term, newEdges);
    if (exitDrops.length > 0 && term.t === "invoke") {
      const x = freshOf(L_EXN);
      const cleanup = addBlock({
        join: [{ id: x, ty: L_EXN }],
        insts: [...exitDrops].sort((p, q) => p - q).map(release),
        term: { t: "resume", e: x },
        extra: { k: "cleanup" },
      });
      term = { ...term, unwind: cleanup };
    }

    let live = new Set<ValueId>([...liveOut, ...t.used]);
    const out: LInst[][] = [[...t.pre, ...edgePre]];
    for (const inst of [...blk.insts].reverse()) {
      const occ = instOcc(inst);
      const after = live;
      const tr = transfer(occ, (v) => after.has(v));
      const op = replay((f) => visitOp(inst.op, module, intrinsics, f), tr.repl);
      const post = [...tr.used].filter((u) => !tr.moved.has(u) && !after.has(u));
      if (inst.result !== null && owned(inst.result) && !after.has(inst.result)) post.push(inst.result);
      out.unshift([...tr.pre, { ...inst, op }, ...post.sort((x, y) => x - y).map(release)]);
      live = new Set(after);
      if (inst.result !== null) live.delete(inst.result);
      tr.used.forEach((u) => live.add(u));
    }
    const deadParams = ownedParams(b).filter((p) => !live.has(p));
    blocks[b] = { join: blk.join, insts: [...deadParams.map(release), ...out.flat()], term, extra: blk.extra };
  };

  for (let b = 0; b < nOrig; b++) if (reachable[b]) rewriteBlock(b);
  prefix.forEach((vs, b) => {
    if (vs.length > 0) blocks[b] = { ...blocks[b]!, insts: [...[...vs].sort((x, y) => x - y).map(release), ...blocks[b]!.insts] };
  });

  reuse(blocks, module);

  const valueMap = new Map<ValueId, ValueId>();
  blocks.forEach((blk) => {
    blk.join.forEach((p) => valueMap.set(p.id, valueId(valueMap.size)));
    blk.insts.forEach((inst) => inst.result !== null && valueMap.set(inst.result, valueId(valueMap.size)));
  });
  const v = (x: ValueId): ValueId => valueMap.get(x) ?? x;
  return { ...func, graph: { blocks: blocks.map((blk) => renameBlock(blk, { v, b: (b) => b })) } };
};

const reuse = (blocks: MBlock[], module: LModule): void => {
  const layoutOf = new Map<ValueId, LayoutId | null>();
  const fixed = (l: LayoutId): boolean => module.layouts[l]?.tail.k === "none";
  const meet = (v: ValueId, l: LayoutId | null): boolean => {
    const cur = layoutOf.get(v);
    const merged = cur === undefined ? l : cur === l ? cur : null;
    if (layoutOf.has(v) && merged === cur) return false;
    layoutOf.set(v, merged);
    return true;
  };
  const known = (v: ValueId): LayoutId | null => layoutOf.get(v) ?? null;
  const paramArgs = new Map<ValueId, ValueId[]>();
  const opaque = new Set<ValueId>(blocks[0]?.join.map((p) => p.id) ?? []);
  blocks.forEach((blk) => {
    if (blk.term.t === "invoke") {
      const target = blocks[blk.term.normal.to]!;
      target.join.slice(0, target.join.length - blk.term.normal.args.length).forEach((p) => opaque.add(p.id));
    }
    lSuccs(blk.term).forEach((e) => {
      if (e.args === "exn") blocks[e.to]!.join.forEach((p) => opaque.add(p.id));
      if (e.args === "exn" || e.args === "none") return;
      const target = blocks[e.to]!;
      const offset = target.join.length - e.args.length;
      e.args.forEach((a, i) => {
        const p = target.join[i + offset];
        if (p !== undefined) paramArgs.set(p.id, [...(paramArgs.get(p.id) ?? []), a]);
      });
    });
  });
  for (let changed = true; changed; ) {
    changed = false;
    for (const blk of blocks) {
      for (const p of blk.join) {
        if (opaque.has(p.id)) changed = meet(p.id, null) || changed;
        else for (const a of paramArgs.get(p.id) ?? []) if (layoutOf.has(a)) changed = meet(p.id, known(a)) || changed;
      }
      for (const inst of blk.insts) {
        const r = inst.result;
        if (r === null) continue;
        const op = inst.op;
        if ((op.op === "alloc" || op.op === "allocReuse") && fixed(op.layout)) changed = meet(r, op.layout) || changed;
        else if (op.op === "retain" || op.op === "boxRef" || op.op === "unboxRef") {
          if (layoutOf.has(op.a)) changed = meet(r, known(op.a)) || changed;
        } else changed = meet(r, null) || changed;
      }
    }
  }
  let next = 1 + Math.max(-1, ...blocks.flatMap((b) => [...b.join.map((p) => p.id), ...b.insts.flatMap((i) => (i.result === null ? [] : [i.result]))]));
  blocks.forEach((blk, bi) => {
    const insts = [...blk.insts];
    const pending = new Map<LayoutId, { readonly at: number; readonly a: ValueId }[]>();
    insts.forEach((inst, i) => {
      const op = inst.op;
      if (op.op === "release") {
        const l = known(op.a);
        if (l !== null) pending.set(l, [...(pending.get(l) ?? []), { at: i, a: op.a }]);
      } else if (op.op === "alloc") {
        const rel = pending.get(op.layout)?.pop();
        if (rel === undefined) return;
        const mem = valueId(next++);
        insts[rel.at] = { result: mem, span: insts[rel.at]!.span, op: { op: "releaseReuse", a: rel.a, layout: op.layout } };
        insts[i] = { ...inst, op: { op: "allocReuse", mem, layout: op.layout, shape: op.shape } };
      }
    });
    blocks[bi] = { ...blk, insts };
  });
};

export const perceusModule = (module: LModule, intrinsics: readonly IntrinsicDef[]): LModule => ({
  ...module,
  funcs: module.funcs.map((f) => perceusFunc(module, f, intrinsics)),
});
