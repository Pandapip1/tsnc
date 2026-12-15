import { paramConv } from "tsnc-intrinsics/def";
import type { LirFuncDiagnostic, LirRule, LirWhy, Where } from "./diagnostic.js";
import type { LFunc, LModule, LOp, LTerm, LType } from "./lir.js";
import type { IntrinsicDef } from "./tables.js";
import { calleeDecl, convOf, isRc, lSuccs, typeLOp } from "./lirTypes.js";
import { blockId, cfgOf, dominates } from "./skeleton.js";
import { opOperands, termOperands } from "./verifyLir.js";
import type { BlockId, ValueId } from "./skeleton.js";

type Borrow =
  | { readonly k: "always" }
  | { readonly k: "load"; readonly base: ValueId | null }
  | { readonly k: "alias"; readonly of: ValueId };

type Own = readonly ValueId[];
type State = { readonly own: Own; readonly loads: readonly ValueId[] };
type Edge = { readonly from: BlockId; readonly to: BlockId; readonly state: State };
type Diag = LirFuncDiagnostic;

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
  op.op === "storeField" ||
  op.op === "storeSlot" ||
  op.op === "clearField" ||
  op.op === "clearSlot" ||
  op.op === "storeRaw" ||
  op.op === "storeRawOwned";

type InstOwnership = {
  readonly consumes: readonly ValueId[];
  readonly borrows: readonly ValueId[];
  readonly result: "owned" | "borrow" | "move" | "none";
};

const ownershipOf = (op: LOp, rc: (v: ValueId) => boolean, module: LModule, intrinsics: readonly IntrinsicDef[]): InstOwnership => {
  const rcOnly = (vs: readonly ValueId[]): ValueId[] => vs.filter(rc);
  switch (op.op) {
    case "release":
    case "releaseReuse":
      return { consumes: [op.a], borrows: [], result: "none" };
    case "storeField":
    case "initField":
      return { consumes: rcOnly([op.val]), borrows: rcOnly([op.base]), result: "none" };
    case "storeSlot":
      return { consumes: rcOnly([op.val]), borrows: rcOnly([op.obj]), result: "none" };
    case "retain":
      return { consumes: [], borrows: [op.a], result: "owned" };
    case "boxRef":
    case "unboxRef":
      return { consumes: [], borrows: [], result: "move" };
    case "alloc":
    case "allocVar":
    case "allocReuse":
    case "exnValue":
      return { consumes: [], borrows: rcOnly(opOperands(op)), result: "owned" };
    case "loadRawOwned":
      return { consumes: [], borrows: [], result: "owned" };
    case "storeRawOwned":
      return { consumes: rcOnly([op.val]), borrows: [], result: "none" };
    case "loadField":
      return { consumes: [], borrows: rcOnly([op.base]), result: "borrow" };
    case "loadSlot":
      return { consumes: [], borrows: rcOnly([op.obj]), result: "borrow" };
    case "loadRaw":
    case "staticCell":
    case "valueConst":
    case "boxInt32":
    case "boxF64":
    case "boxBool":
      return { consumes: [], borrows: [], result: "borrow" };
    case "intrinsic": {
      const def = intrinsics[op.id];
      const consumes = def === undefined ? [] : op.args.filter((v, i) => rc(v) && def.params[i] !== undefined && paramConv(def.params[i]!) === "owned");
      return { consumes, borrows: op.args.filter((v) => rc(v) && !consumes.includes(v)), result: "none" };
    }
    case "callNT": {
      const d = calleeDecl(op.callee, module);
      const consumes = d === undefined ? [] : op.args.filter((v, i) => rc(v) && convOf(d.sig, i) === "owned");
      return { consumes, borrows: op.args.filter((v) => rc(v) && !consumes.includes(v)), result: "owned" };
    }
    default:
      return { consumes: [], borrows: rcOnly(opOperands(op)), result: "none" };
  }
};

const borrowOfOp = (op: LOp): Borrow | null => {
  switch (op.op) {
    case "staticCell":
    case "valueConst":
    case "boxInt32":
    case "boxF64":
    case "boxBool":
      return { k: "always" };
    case "loadField":
      return { k: "load", base: op.base };
    case "loadSlot":
      return { k: "load", base: op.obj };
    case "loadRaw":
      return { k: "load", base: null };
    case "boxRef":
    case "unboxRef":
      return { k: "alias", of: op.a };
    default:
      return null;
  }
};

export const checkBalance = (module: LModule, func: LFunc, intrinsics: readonly IntrinsicDef[]): readonly LirFuncDiagnostic[] => {
  const blocks = func.graph.blocks;
  const n = blocks.length;
  const inRange = (b: BlockId): boolean => b >= 0 && b < n;
  const cfg = cfgOf(n, (b) => lSuccs(blocks[b]!.term).map((s) => s.to).filter(inRange));
  const diag = <R extends LirRule>(rule: R, why: LirWhy[R], where: Where, values: readonly ValueId[]): Diag =>
    ({ rule, why, at: { k: "func", func: func.id, where }, values }) as Diag;

  const types = new Map<ValueId, LType>(blocks.flatMap((blk) => blk.join.map((p) => [p.id, p.ty] as const)));
  for (const b of cfg.rpo)
    for (const inst of blocks[b]!.insts) {
      const t = typeLOp(inst.op, (v) => types.get(v), module, intrinsics).result;
      if (inst.result !== null && t !== null && t !== "bad") types.set(inst.result, t);
    }
  const rc = (v: ValueId): boolean => {
    const t = types.get(v);
    return t !== undefined && isRc(t);
  };

  const entryParams = blocks[0]?.join ?? [];
  const borrows: ReadonlyMap<ValueId, Borrow> = new Map<ValueId, Borrow>([
    ...func.sig.params.flatMap((p, i): [ValueId, Borrow][] => {
      const id = entryParams[i]?.id;
      return id !== undefined && p.conv === "borrowed" && isRc(p.ty) ? [[id, { k: "always" }]] : [];
    }),
    ...blocks.flatMap((blk) =>
      blk.insts.flatMap((inst): [ValueId, Borrow][] => {
        const b = inst.result === null ? null : borrowOfOp(inst.op);
        return inst.result === null || b === null ? [] : [[inst.result, b]];
      }),
    ),
  ]);

  const baseChain = (v: ValueId): readonly ValueId[] => {
    const chain: ValueId[] = [];
    let cur: ValueId | null = v;
    while (cur !== null && !chain.includes(cur)) {
      chain.push(cur);
      const b: Borrow | undefined = borrows.get(cur);
      cur = b?.k === "load" ? b.base : b?.k === "alias" ? b.of : null;
    }
    return chain;
  };

  const ownParams = (b: BlockId): ValueId[] =>
    b === 0
      ? func.sig.params.flatMap((p, i) => {
          const id = entryParams[i]?.id;
          return id !== undefined && p.conv === "owned" && isRc(p.ty) ? [id] : [];
        })
      : blocks[b]!.join.filter((p) => isRc(p.ty)).map((p) => p.id);

  const declOf = (term: LTerm) => (term.t === "invoke" || term.t === "tailCall" ? calleeDecl(term.callee, module) : undefined);

  const walk = (b: BlockId, start: State): { readonly edges: readonly Edge[]; readonly diags: readonly Diag[] } => {
    const blk = blocks[b]!;
    const diags: Diag[] = [];
    let own = start.own;
    let loads = start.loads;
    const valid = (v: ValueId, seen: readonly ValueId[] = []): boolean => {
      if (own.includes(v)) return true;
      if (seen.includes(v)) return false;
      const br = borrows.get(v);
      if (br === undefined) return false;
      switch (br.k) {
        case "always":
          return true;
        case "load":
          return loads.includes(v) && (br.base === null || valid(br.base, [...seen, v]));
        case "alias":
          return valid(br.of, [...seen, v]);
      }
    };
    const consume = (v: ValueId, where: Where, rule: "L13" | "L10" = "L13"): void => {
      const next = remove(own, v);
      if (next !== null) own = next;
      else diags.push(rule === "L10" ? diag("L10", "ownedArgs", where, [v]) : diag("L13", "consumedNotOwned", where, [v]));
    };
    const borrow = (v: ValueId, where: Where): void => {
      if (!valid(v)) diags.push(diag("L13", "borrowInvalid", where, [v]));
    };

    blk.insts.forEach((inst, i) => {
      const where: Where = { k: "inst", block: b, index: i };
      const o = ownershipOf(inst.op, rc, module, intrinsics);
      o.borrows.forEach((v) => borrow(v, where));
      if (inst.op.op === "retain" && !valid(inst.op.a)) diags.push(diag("L13", "retainInvalid", where, [inst.op.a]));
      o.consumes.forEach((v) => consume(v, where));
      if (invalidatesLoads(inst.op)) loads = [];
      if (inst.op.op === "release" || inst.op.op === "releaseReuse") {
        const released = inst.op.a;
        loads = loads.filter((l) => !baseChain(l).slice(1).includes(released));
      }
      const r = inst.result;
      if (r === null || !rc(r)) return;
      if (o.result === "owned") own = [...own, r];
      if (o.result === "borrow" && borrows.get(r)?.k === "load") loads = [...loads, r];
      if (o.result === "move") {
        const a = (inst.op as { readonly a: ValueId }).a;
        const next = remove(own, a);
        if (next !== null) own = [...next, r];
        else if (!valid(a)) diags.push(diag("L13", "consumedNotOwned", where, [a]));
      }
    });

    const term = blk.term;
    const tw: Where = { k: "term", block: b };
    const edges: Edge[] = [];
    const leaveEmpty = (): void => {
      if (own.length > 0) diags.push(diag("L13", "leakAtExit", tw, sorted(own)));
    };
    const edgeTo = (to: BlockId, args: readonly ValueId[], offset: number): void => {
      if (!inRange(to)) return;
      const saved = own;
      const params = blocks[to]!.join;
      args.forEach((v, i) => {
        const p = params[i + offset];
        if (p !== undefined && isRc(p.ty)) consume(v, tw);
      });
      edges.push({ from: b, to, state: { own, loads } });
      own = saved;
    };
    switch (term.t) {
      case "jump":
      case "branch":
      case "switchInt":
      case "catchRet":
        for (const s of lSuccs(term)) if (s.args !== "exn" && s.args !== "none") edgeTo(s.to, s.args, 0);
        break;
      case "invoke": {
        const decl = declOf(term);
        if (term.callee.k === "jsGeneric") consume(term.callee.closure, tw);
        const consumed = term.args.filter((v, i) => rc(v) && decl !== undefined && convOf(decl.sig, i) === "owned");
        term.args.filter((v) => rc(v) && !consumed.includes(v)).forEach((v) => borrow(v, tw));
        consumed.forEach((v) => consume(v, tw));
        loads = [];
        if (term.unwind !== null) edges.push({ from: b, to: term.unwind, state: { own, loads } });
        else leaveEmpty();
        edgeTo(term.normal.to, term.normal.args, decl === undefined || decl.sig.ret === null ? 0 : 1);
        break;
      }
      case "tailCall": {
        const decl = declOf(term);
        if (term.callee.k === "jsGeneric") consume(term.callee.closure, tw, "L10");
        const toBorrowed = (i: number): boolean => decl !== undefined && decl.sig.params[i] !== undefined && convOf(decl.sig, i) === "borrowed";
        term.args.forEach((v, i) => {
          if (!rc(v)) return;
          if (toBorrowed(i)) borrow(v, tw);
          else consume(v, tw, "L10");
        });
        if (own.length > 0) diags.push(diag("L10", "ownedArgs", tw, sorted(own)));
        break;
      }
      case "return":
        if (term.v !== null && rc(term.v)) consume(term.v, tw);
        leaveEmpty();
        break;
      case "throw":
        consume(term.v, tw);
        if (term.unwind !== null) edges.push({ from: b, to: term.unwind, state: { own, loads } });
        else leaveEmpty();
        break;
      case "resume":
        leaveEmpty();
        break;
      case "suspend":
        edges.push({ from: b, to: term.resume, state: { own, loads } }, { from: b, to: term.destroy, state: { own, loads } });
        break;
      case "trap":
        break;
    }
    return { edges, diags };
  };

  const out: Diag[] = [];
  const incoming: Edge[][] = blocks.map(() => []);
  const entry: (State | null)[] = blocks.map(() => null);
  const lost: ValueId[][] = blocks.map(() => []);
  const entryOwn = (e: Edge): Own => [...e.state.own, ...ownParams(e.to)];
  const mismatch = (to: BlockId, a: Own, e: Edge): void => {
    if (!sameMultiset(a, entryOwn(e))) out.push(diag("L13", "joinMismatch", { k: "block", block: to }, symmetricDiff(a, entryOwn(e))));
  };

  for (const b of cfg.rpo) {
    const ins = incoming[b]!;
    const first = ins[0];
    const state: State | null =
      b === 0
        ? { own: ownParams(blockId(0)), loads: [] }
        : first === undefined
          ? null
          : {
              own: entryOwn(first),
              loads: ins.slice(1).reduce<readonly ValueId[]>((acc, e) => acc.filter((l) => e.state.loads.includes(l)), first.state.loads),
            };
    if (state === null) continue;
    ins.slice(1).forEach((e) => mismatch(b, state.own, e));
    entry[b] = state;
    const { edges, diags } = walk(b, state);
    out.push(...diags);
    for (const e of edges) {
      const target = entry[e.to];
      if (target === null || target === undefined) incoming[e.to]!.push(e);
      else {
        mismatch(e.to, target.own, e);
        lost[e.to]!.push(...target.loads.filter((l) => !e.state.loads.includes(l) && !lost[e.to]!.includes(l)));
      }
    }
  }

  const dependsOnLost = (v: ValueId, ls: readonly ValueId[]): boolean => baseChain(v).some((x) => ls.includes(x));
  lost.forEach((ls, h) => {
    if (ls.length === 0) return;
    blocks.forEach((blk, bi) => {
      if (!dominates(cfg, blockId(h), blockId(bi))) return;
      blk.insts.forEach((inst, i) =>
        opOperands(inst.op)
          .filter((v) => dependsOnLost(v, ls))
          .forEach((v) => out.push(diag("L13", "borrowInvalid", { k: "inst", block: blockId(bi), index: i }, [v]))),
      );
      termOperands(blk.term)
        .filter((v) => dependsOnLost(v, ls))
        .forEach((v) => out.push(diag("L13", "borrowInvalid", { k: "term", block: blockId(bi) }, [v])));
    });
  });
  return out;
};
