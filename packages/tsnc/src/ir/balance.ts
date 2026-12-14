import type { LirDiagnostic, LirRule, LirWhy, Where } from "./diagnostic.js";
import type { LFunc, LModule, LOp, LTerm, LType } from "./lir.js";
import type { IntrinsicDef } from "./tables.js";
import type { CalleeDecl } from "./lirTypes.js";
import { calleeDecl, convOf, isRc, lSuccs, typeLOp } from "./lirTypes.js";
import { blockId, cfgOf } from "./skeleton.js";
import { opOperands } from "./verifyLir.js";
import type { BlockId, ValueId } from "./skeleton.js";

type Borrow =
  | { readonly k: "always" }
  | { readonly k: "load"; readonly base: ValueId }
  | { readonly k: "alias"; readonly of: readonly ValueId[] };

type Own = readonly ValueId[];

const sorted = (xs: readonly ValueId[]): ValueId[] => [...xs].sort((a, b) => a - b);
const remove = (own: Own, v: ValueId): Own | null => {
  const i = own.indexOf(v);
  return i < 0 ? null : [...own.slice(0, i), ...own.slice(i + 1)];
};
const sameMultiset = (a: Own, b: Own): boolean => {
  const x = sorted(a);
  const y = sorted(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
};
const symmetricDiff = (a: Own, b: Own): ValueId[] => {
  const left = [...a];
  const extra: ValueId[] = [];
  for (const v of b) {
    const i = left.indexOf(v);
    if (i < 0) extra.push(v);
    else left.splice(i, 1);
  }
  return sorted([...left, ...extra]);
};

const invalidatesLoads = (op: LOp): boolean =>
  op.op === "alloc" ||
  op.op === "allocVar" ||
  op.op === "allocReuse" ||
  op.op === "storeField" || op.op === "storeSlot" || op.op === "clearField" || op.op === "clearSlot" || op.op === "storeRaw";

type InstOwnership = {
  readonly consumes: readonly ValueId[];
  readonly borrows: readonly ValueId[];
  readonly result: "owned" | "load" | "static" | "alias" | "move" | "none";
};

const ownershipOf = (op: LOp, rc: (v: ValueId) => boolean, module: LModule): InstOwnership => {
  const rcOnly = (vs: readonly ValueId[]): ValueId[] => vs.filter(rc);
  switch (op.op) {
    case "release":
    case "releaseReuse":
      return { consumes: [op.a], borrows: [], result: "none" };
    case "storeField":
    case "storeSlot":
    case "initField":
      return {
        consumes: rcOnly([op.val]),
        borrows: rcOnly(op.op === "storeSlot" ? [op.obj] : [op.base]),
        result: "none",
      };
    case "retain":
      return { consumes: [], borrows: [op.a], result: "owned" };
    case "boxRef":
    case "unboxRef":
      return { consumes: [], borrows: [], result: "move" };
    case "alloc":
    case "allocVar":
    case "allocReuse":
    case "exnValue":
      return { consumes: [], borrows: [], result: "owned" };
    case "loadField":
    case "loadSlot":
      return { consumes: [], borrows: rcOnly([op.op === "loadField" ? op.base : op.obj]), result: "load" };
    case "loadRaw":
      return { consumes: [], borrows: [], result: "load" };
    case "staticCell":
      return { consumes: [], borrows: [], result: "static" };
    case "valueConst":
    case "boxInt32":
    case "boxF64":
    case "boxBool":
      return { consumes: [], borrows: [], result: "static" };
    case "select":
      return { consumes: [], borrows: rcOnly([op.a, op.b]), result: "alias" };
    case "callRuntimeNT": {
      const d = module.runtimeFns[op.fn];
      const consumes = d === undefined ? [] : op.args.filter((v, i) => rc(v) && convOf(d.sig, i) === "owned");
      return { consumes, borrows: op.args.filter((v) => rc(v) && !consumes.includes(v)), result: "owned" };
    }
    default:
      return { consumes: [], borrows: rcOnly(opOperands(op)), result: op.op === "intrinsic" ? "owned" : "none" };
  }
};

export const checkBalance = (module: LModule, func: LFunc, intrinsics: readonly IntrinsicDef[]): readonly LirDiagnostic[] => {
  const out: LirDiagnostic[] = [];
  const report = <R extends LirRule>(rule: R, why: LirWhy[R], where: Where, values: readonly ValueId[] = []): void => {
    out.push({ rule, why, func: func.id, where, values } as LirDiagnostic);
  };
  const blocks = func.graph.blocks;
  const n = blocks.length;
  const inRange = (b: BlockId): boolean => b >= 0 && b < n;
  const cfg = cfgOf(n, (b) => lSuccs(blocks[b]!.term).map((s) => s.to).filter(inRange));

  const types = new Map<ValueId, LType>();
  blocks.forEach((blk) => blk.join.forEach((p) => types.set(p.id, p.ty)));
  for (const b of cfg.rpo) {
    const blk = blocks[b]!;
    for (const inst of blk.insts) {
      const t = typeLOp(inst.op, (v) => types.get(v), module, intrinsics).result;
      if (inst.result !== null && t !== null && t !== "bad") types.set(inst.result, t);
    }
  }
  const rc = (v: ValueId): boolean => {
    const t = types.get(v);
    return t !== undefined && isRc(t);
  };

  const borrows = new Map<ValueId, Borrow>();
  func.sig.params.forEach((p, i) => {
    const id = blocks[0]?.join[i]?.id;
    if (id !== undefined && p.conv === "borrowed" && isRc(p.ty)) borrows.set(id, { k: "always" });
  });

  const baseChain = (v: ValueId): ValueId[] => {
    const chain: ValueId[] = [];
    let cur: ValueId | undefined = v;
    while (cur !== undefined && !chain.includes(cur)) {
      chain.push(cur);
      const b = borrows.get(cur);
      cur = b?.k === "load" ? b.base : undefined;
    }
    return chain;
  };

  type State = { own: Own; loads: readonly ValueId[] };
  const entryState: (State | null)[] = blocks.map(() => null);
  const ownParams = (b: BlockId): ValueId[] =>
    b === 0
      ? func.sig.params.flatMap((p, i) => {
          const id = blocks[0]!.join[i]?.id;
          return id !== undefined && p.conv === "owned" && isRc(p.ty) ? [id] : [];
        })
      : blocks[b]!.join.filter((p) => isRc(p.ty)).map((p) => p.id);

  const declOf = (term: LTerm): CalleeDecl | undefined =>
    term.t === "invoke" || term.t === "tailCall" ? calleeDecl(term.callee, module) : undefined;

  const walk = (b: BlockId, start: State, emit: boolean): { out: State; edges: { to: BlockId; state: State }[] } => {
    const blk = blocks[b]!;
    let own = start.own;
    let loads = start.loads;
    const fail = <R extends LirRule>(rule: R, why: LirWhy[R], where: Where, values: readonly ValueId[]): void => {
      if (emit) report(rule, why, where, values);
    };
    const valid = (v: ValueId, seen: readonly ValueId[] = []): boolean => {
      if (own.includes(v)) return true;
      if (seen.includes(v)) return false;
      const br = borrows.get(v);
      if (br === undefined) return false;
      switch (br.k) {
        case "always":
          return true;
        case "load":
          return loads.includes(v) && valid(br.base, [...seen, v]);
        case "alias":
          return br.of.every((x) => valid(x, [...seen, v]));
      }
    };
    const consume = (v: ValueId, where: Where, rule: "L13" | "L10" = "L13"): void => {
      const next = remove(own, v);
      if (next === null) {
        if (rule === "L10") fail("L10", "ownedArgs", where, [v]);
        else fail("L13", "consumedNotOwned", where, [v]);
      } else own = next;
    };
    const borrow = (v: ValueId, where: Where): void => {
      if (!valid(v)) fail("L13", "borrowInvalid", where, [v]);
    };
    const killLoads = (): void => {
      loads = [];
    };
    const killDerived = (released: ValueId): void => {
      loads = loads.filter((l) => !baseChain(l).slice(1).includes(released));
    };

    blk.insts.forEach((inst, i) => {
      const where: Where = { k: "inst", block: b, index: i };
      const o = ownershipOf(inst.op, rc, module);
      o.borrows.forEach((v) => borrow(v, where));
      if (inst.op.op === "retain" && !valid(inst.op.a)) fail("L13", "retainInvalid", where, [inst.op.a]);
      o.consumes.forEach((v) => consume(v, where));
      if (invalidatesLoads(inst.op)) killLoads();
      if (inst.op.op === "release" || inst.op.op === "releaseReuse") killDerived(inst.op.a);
      const r = inst.result;
      if (r === null || !rc(r)) return;
      switch (o.result) {
        case "owned":
          own = [...own, r];
          break;
        case "load":
          borrows.set(r, { k: "load", base: "base" in inst.op ? inst.op.base : "obj" in inst.op ? inst.op.obj : r });
          loads = [...loads, r];
          break;
        case "static":
          borrows.set(r, { k: "always" });
          break;
        case "alias":
          borrows.set(r, { k: "alias", of: o.borrows });
          break;
        case "move": {
          const a = (inst.op as { readonly a: ValueId }).a;
          const next = remove(own, a);
          if (next !== null) own = [...next, r];
          else if (valid(a)) borrows.set(r, { k: "alias", of: [a] });
          else fail("L13", "consumedNotOwned", where, [a]);
          break;
        }
        case "none":
          break;
      }
    });

    const term = blk.term;
    const tw: Where = { k: "term", block: b };
    const edges: { to: BlockId; state: State }[] = [];
    const leaveEmpty = (): void => {
      if (own.length > 0) fail("L13", "leakAtExit", tw, sorted(own));
    };
    switch (term.t) {
      case "jump":
      case "branch":
      case "switchInt":
      case "catchRet": {
        for (const s of lSuccs(term)) {
          if (!inRange(s.to) || s.args === "exn" || s.args === "none") continue;
          const saved = own;
          const params = blocks[s.to]!.join;
          s.args.forEach((v, i) => {
            const p = params[i];
            if (p !== undefined && isRc(p.ty)) consume(v, tw);
          });
          edges.push({ to: s.to, state: { own, loads } });
          own = saved;
        }
        break;
      }
      case "invoke": {
        const decl = declOf(term);
        const consumed: ValueId[] = [];
        if (term.callee.k === "jsGeneric") borrow(term.callee.closure, tw);
        term.args.forEach((v, i) => {
          if (!rc(v)) return;
          if (decl !== undefined && convOf(decl.sig, i) === "owned") consumed.push(v);
          else borrow(v, tw);
        });
        consumed.forEach((v) => consume(v, tw));
        killLoads();
        if (term.unwind !== null) edges.push({ to: term.unwind, state: { own, loads } });
        else leaveEmpty();
        const offset = decl?.sig.ret === null || decl === undefined ? 0 : 1;
        const params = inRange(term.normal.to) ? blocks[term.normal.to]!.join : [];
        term.normal.args.forEach((v, i) => {
          const p = params[i + offset];
          if (p !== undefined && isRc(p.ty)) consume(v, tw);
        });
        edges.push({ to: term.normal.to, state: { own, loads } });
        break;
      }
      case "tailCall": {
        if (term.callee.k === "jsGeneric") borrow(term.callee.closure, tw);
        term.args.filter(rc).forEach((v) => consume(v, tw, "L10"));
        if (own.length > 0) fail("L10", "ownedArgs", tw, sorted(own));
        break;
      }
      case "return":
        if (term.v !== null && rc(term.v)) consume(term.v, tw);
        leaveEmpty();
        break;
      case "throw":
        consume(term.v, tw);
        if (term.unwind !== null) edges.push({ to: term.unwind, state: { own, loads } });
        else leaveEmpty();
        break;
      case "resume":
        leaveEmpty();
        break;
      case "suspend":
        edges.push({ to: term.resume, state: { own, loads } }, { to: term.destroy, state: { own, loads } });
        break;
      case "trap":
        break;
    }
    return { out: { own, loads }, edges };
  };

  const loadsIn: (readonly ValueId[] | null)[] = blocks.map((_, i) => (i === 0 ? [] : null));
  let changed = true;
  while (changed) {
    changed = false;
    for (const b of cfg.rpo) {
      const start = loadsIn[b];
      if (start === null || start === undefined) continue;
      const { edges } = walk(b, { own: [], loads: start }, false);
      for (const e of edges) {
        if (!inRange(e.to)) continue;
        const prev = loadsIn[e.to];
        const next = prev === null || prev === undefined ? [...e.state.loads] : prev.filter((x) => e.state.loads.includes(x));
        if (prev === null || prev === undefined || next.length !== prev.length) {
          loadsIn[e.to] = next;
          changed = true;
        }
      }
    }
  }

  entryState[0] = { own: ownParams(blockId(0)), loads: [] };
  for (const b of cfg.rpo) {
    const st = entryState[b];
    if (st === null || st === undefined) continue;
    const { edges } = walk(b, { own: st.own, loads: loadsIn[b] ?? [] }, true);
    for (const e of edges) {
      if (!inRange(e.to)) continue;
      const own = [...e.state.own, ...ownParams(e.to)];
      const prev = entryState[e.to];
      if (prev === null || prev === undefined) entryState[e.to] = { own, loads: [] };
      else if (!sameMultiset(prev.own, own)) report("L13", "joinMismatch", { k: "block", block: e.to }, symmetricDiff(prev.own, own));
    }
  }
  return out;
};
