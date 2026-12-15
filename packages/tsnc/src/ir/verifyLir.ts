import { CANONICAL_NAN32_BITS, CANONICAL_NAN_BITS, EMPTY_BITS, FALSE_BITS, NULL_BITS, TRUE_BITS, UNDEFINED_BITS } from "tsnc-intrinsics/def";
import type { LirDiagnostic, LirFuncDiagnostic, LirModuleDiagnostic, LirRule, LirWhy, Where } from "./diagnostic.js";
import type { VerifyContext } from "./verifyHir.js";
import type { LBlock, LFunc, LModule, LOp, LSig, LTerm, LType, StaticSlot, TagTest } from "./lir.js";
import type { CellKind, IntrinsicDef } from "./tables.js";
import { propKeyStrings, shapeStrings } from "./tables.js";
import { CELL_KINDS } from "./tables.js";
import { calleeArgChecks, calleeDecl, convOf, GENERIC_CLOSURE, isRc, lEqual, lSubtype, lSuccs, typeLOp } from "./lirTypes.js";
import type { Check } from "./lirTypes.js";
import { checkBalance } from "./balance.js";
import { blockId, cfgOf, dominates, intFits } from "./skeleton.js";
import type { BlockId, Cfg, StringId, ValueId } from "./skeleton.js";

type Def =
  | { readonly k: "param"; readonly block: BlockId }
  | { readonly k: "inst"; readonly block: BlockId; readonly index: number; readonly op: LOp };

type Point = { readonly block: BlockId; readonly index: number };

export const opOperands = (op: LOp): readonly ValueId[] => {
  switch (op.op) {
    case "int":
    case "float":
    case "valueConst":
    case "staticCell":
    case "icRead":
    case "allocStack":
    case "funcAddr":
      return [];
    case "iarith":
    case "iarithOvf":
    case "icmp":
    case "fcmp":
      return [op.a, op.b];
    case "farith":
      return op.b === null ? [op.a] : [op.a, op.b];
    case "extract":
      return [op.t];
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
    case "retain":
    case "release":
    case "releaseReuse":
      return [op.a];
    case "select":
      return [op.c, op.a, op.b];
    case "loadField":
    case "clearField":
      return [op.base];
    case "storeField":
    case "initField":
      return [op.base, op.val];
    case "loadSlot":
    case "clearSlot":
      return [op.obj, op.slot];
    case "storeSlot":
      return [op.obj, op.slot, op.val];
    case "loadRaw":
    case "loadRawOwned":
      return [op.ptr];
    case "storeRaw":
    case "storeRawOwned":
      return [op.ptr, op.val];
    case "alloc":
      return [op.shape];
    case "allocVar":
      return [op.shape, op.extra];
    case "allocReuse":
      return [op.mem, op.shape];
    case "callNT":
    case "intrinsic":
      return op.args;
    case "coroResume":
    case "coroDone":
    case "coroPromise":
      return [op.h];
    case "exnValue":
      return [op.e];
  }
};

export const termOperands = (term: LTerm): readonly ValueId[] => {
  switch (term.t) {
    case "jump":
      return term.edge.args;
    case "branch":
      return [term.cond, ...term.then.args, ...term.else.args];
    case "switchInt":
      return [term.on, ...term.cases.flatMap((c) => c.edge.args), ...term.dflt.args];
    case "invoke":
      return [...(term.callee.k === "jsGeneric" ? [term.callee.closure] : []), ...term.args, ...term.normal.args];
    case "tailCall":
      return [...(term.callee.k === "jsGeneric" ? [term.callee.closure] : []), ...term.args];
    case "return":
      return term.v === null ? [] : [term.v];
    case "throw":
      return [term.v];
    case "resume":
      return [term.e];
    case "catchRet":
      return term.edge.args;
    case "suspend":
    case "trap":
      return [];
  }
};

const UNBOX_NEEDS: Partial<Record<LOp["op"], readonly TagTest[]>> = {
  unboxInt32: ["int32"],
  unboxF64: ["number", "double", "int32"],
  unboxBool: ["bool"],
  unboxRef: ["cell"],
  loadField: ["cell"],
};

const implied = (t: TagTest): readonly TagTest[] =>
  t === "int32" || t === "double"
    ? [t, "number"]
    : t === "undefined" || t === "null"
      ? [t, "undefinedOrNull"]
      : t === "true"
        ? [t, "bool"]
        : [t];


const RC_PRODUCERS: ReadonlySet<LOp["op"]> = new Set([
  "alloc", "allocVar", "allocReuse", "staticCell", "valueConst", "retain", "boxInt32", "boxF64", "boxBool", "boxRef",
  "unboxRef", "loadField", "loadSlot", "loadRaw", "loadRawOwned", "callNT", "exnValue",
]);
const isRcType = (t: LType | undefined): boolean => t !== undefined && isRc(t);
const canonicalFloat = (bits: 32 | 64, raw: bigint): boolean => {
  if (bits === 64) {
    const nan = (raw & 0x7ff0_0000_0000_0000n) === 0x7ff0_0000_0000_0000n && (raw & 0x000f_ffff_ffff_ffffn) !== 0n;
    return !nan || raw === CANONICAL_NAN_BITS;
  }
  const nan = (raw & 0x7f80_0000n) === 0x7f80_0000n && (raw & 0x007f_ffffn) !== 0n;
  return !nan || raw === CANONICAL_NAN32_BITS;
};


const twinUnion = (module: LModule, of: LFunc["id"]): readonly { readonly v: ValueId; readonly ty: LType }[] | null => {
  const slots: { v: ValueId; ty: LType }[] = [];
  for (const sig of module.resumePoints.filter((r) => r.func === of))
    for (const l of sig.live) {
      const seen = slots.find((x) => x.v === l.v);
      if (seen === undefined) slots.push({ v: l.v, ty: l.ty });
      else if (!lEqual(seen.ty, l.ty)) return null;
    }
  return slots.sort((a, b) => a.v - b.v);
};

export const verifyLir = (module: LModule, func: LFunc, intrinsics: readonly IntrinsicDef[]): readonly LirFuncDiagnostic[] => {
  const out: LirFuncDiagnostic[] = [];
  const report = <R extends LirRule>(rule: R, why: LirWhy[R], where: Where, values: readonly ValueId[] = []): void => {
    out.push({ rule, why, at: { k: "func", func: func.id, where }, values } as LirFuncDiagnostic);
  };
  const blocks = func.graph.blocks;
  const n = blocks.length;
  const inRange = (b: BlockId): boolean => Number.isInteger(b) && b >= 0 && b < n;
  const block = (b: BlockId): LBlock => blocks[b]!;
  const intrinsicModule = module.files[func.span.file]?.importsIntrinsics ?? false;
  const cfg: Cfg = cfgOf(n, (b) => lSuccs(block(b).term).map((s) => s.to).filter(inRange));

  const defs = new Map<ValueId, Def>();
  const types = new Map<ValueId, LType>();
  let expected = 0;
  const define = (v: ValueId, def: Def, where: Where): void => {
    if (v !== expected || defs.has(v)) report("L1", "order", where, [v]);
    expected = Math.max(expected, v) + 1;
    if (!defs.has(v)) defs.set(v, def);
  };
  const entry = blocks[0];
  if (entry !== undefined) {
    const ok = entry.join.length === func.sig.params.length && entry.join.every((p, i) => lEqual(p.ty, func.sig.params[i]!.ty));
    if (!ok) report("L1", "entryParams", { k: "block", block: blockId(0) });
  }
  blocks.forEach((blk, bi) => {
    const b = blockId(bi);
    blk.join.forEach((p, i) => {
      define(p.id, { k: "param", block: b }, { k: "join", block: b, index: i });
      types.set(p.id, p.ty);
      if (badTuple(p.ty)) report("L3a", "tupleElem", { k: "join", block: b, index: i }, [p.id]);
    });
    blk.insts.forEach((inst, i) => {
      if (inst.result !== null) define(inst.result, { k: "inst", block: b, index: i, op: inst.op }, { k: "inst", block: b, index: i });
    });
  });
  const typeOf = (v: ValueId): LType | undefined => types.get(v);
  const defOpOf = (v: ValueId): LOp | undefined => {
    const d = defs.get(v);
    return d?.k === "inst" ? d.op : undefined;
  };
  const order = [...cfg.rpo, ...blocks.map((_, i) => blockId(i)).filter((b) => !cfg.reachable[b])];
  const typings = new Map<string, ReturnType<typeof typeLOp>>();
  for (const b of order) {
    block(b).insts.forEach((inst, i) => {
      const ty = typeLOp(inst.op, typeOf, module, intrinsics);
      typings.set(`${b}:${i}`, ty);
      if (inst.result !== null && ty.result !== null && ty.result !== "bad") types.set(inst.result, ty.result);
    });
  }

  const preds = cfg.preds;
  const available = (v: ValueId, at: Point): boolean => {
    const d = defs.get(v);
    if (d === undefined) return false;
    switch (d.k) {
      case "param":
        return dominates(cfg, d.block, at.block);
      case "inst":
        return d.block === at.block ? d.index < at.index : dominates(cfg, d.block, at.block);
    }
  };
  const checkUse = (v: ValueId, at: Point, where: Where): boolean => {
    if (!defs.has(v)) {
      report("L2", "undefined", where, [v]);
      return false;
    }
    if (cfg.reachable[at.block] && !available(v, at)) report("L2", "notDominated", where, [v]);
    return true;
  };


  const checkTwinCall = (args: readonly ValueId[], of: number, where: Where): void => {
    const union = twinUnion(module, of as LFunc["id"]);
    const idOp = args[0] === undefined ? undefined : defOpOf(args[0]);
    const sig = idOp?.op === "int" ? module.resumePoints.find((r) => r.func === of && BigInt(r.resume) === idOp.v) : undefined;
    if (sig === undefined) {
      report("L12", "twinResume", where);
      return;
    }
    if (union === null) return;
    union.forEach((slot, i) => {
      if (sig.live.some((l) => l.v === slot.v)) return;
      const arg = args[i + 1];
      const d = arg === undefined ? undefined : defOpOf(arg);
      const filler = isRc(slot.ty)
        ? d?.op === "valueConst" && d.raw === UNDEFINED_BITS
        : (d?.op === "int" && d.v === 0n) || (d?.op === "float" && d.raw === 0n);
      if (!filler) report("L12", "twinUnusedSlot", where, arg === undefined ? [] : [arg]);
    });
  };

  const runChecks = (checks: readonly Check[], where: Where): void => {
    for (const c of checks) {
      const t = typeOf(c.v);
      if (t !== undefined && !c.ok(t)) report("L4", "operandType", where, [c.v]);
    }
  };

  const tupleCheck = (vs: readonly ValueId[], where: Where): void => {
    for (const v of vs) if (typeOf(v)?.k === "tuple") report("L3a", "tupleUse", where, [v]);
  };

  blocks.forEach((blk, bi) => {
    const b = blockId(bi);
    blk.insts.forEach((inst, i) => {
      const where: Where = { k: "inst", block: b, index: i };
      const at = { block: b, index: i };
      const operands = opOperands(inst.op);
      const allDefined = operands.map((v) => checkUse(v, at, where)).every((x) => x);
      const ty = typings.get(`${b}:${i}`)!;
      if (inst.op.op === "extract") {
        const tt = typeOf(inst.op.t);
        if (tt?.k === "tuple" && (inst.op.index < 0 || inst.op.index >= tt.elems.length)) report("L3a", "extractIndex", where, [inst.op.t]);
      } else tupleCheck(operands, where);
      if (allDefined) runChecks(ty.checks, where);
      if (ty.result === "bad" && allDefined && inst.op.op !== "extract") report("L4", "badRef", where);
      if (ty.result !== "bad" && (ty.result === null) !== (inst.result === null)) report("L4", "resultPresence", where);
      if (inst.op.op === "exnValue" && blk.extra.k === "normal") report("L7", "exnValueInNormal", where);
      if (
        inst.op.op === "storeField" ||
        inst.op.op === "storeSlot" ||
        inst.op.op === "initField" ||
        inst.op.op === "storeRaw" ||
        inst.op.op === "storeRawOwned"
      ) {
        const val = inst.op.val;
        if (typeOf(val)?.k === "stack") report("L6", "stackEscapes", where, [val]);
      }
      if (inst.op.op === "storeRaw" && isRcType(typeOf(inst.op.val))) report("L16", "storeRawRc", where, [inst.op.val]);
      const rawConv = inst.op.op === "conv" && (inst.op.o === "ptrToInt" || inst.op.o === "intToPtr");
      const intrinsicOnly = ["loadRaw", "storeRaw", "loadRawOwned", "storeRawOwned", "intrinsic"].includes(inst.op.op);
      if ((intrinsicOnly || rawConv) && !intrinsicModule)
        report("L11", "notIntrinsicModule", where);
      if (inst.op.op === "float" && !canonicalFloat(inst.op.bits, inst.op.raw)) report("L14", "nanNotCanonical", where);
      if (inst.op.op === "intrinsic" && intrinsics[inst.op.id]?.result?.k === "never" && !(i === blk.insts.length - 1 && blk.term.t === "trap"))
        report("L4", "neverFollow", where);
      if (inst.op.op === "int" && !intFits(inst.op.bits, inst.op.v)) report("L4", "constRange", where);
      const resultType = inst.result === null ? undefined : types.get(inst.result);
      if (inst.result !== null && resultType !== undefined && badTuple(resultType)) report("L3a", "tupleElem", where, [inst.result]);
      if (inst.result !== null && isRcType(types.get(inst.result)) && !RC_PRODUCERS.has(inst.op.op))
        report("L15", "rcProducer", where, [inst.result]);
      if (inst.op.op === "intrinsic" && inst.result !== null && isRcType(types.get(inst.result))) report("L4", "rcResult", where);
      if (inst.op.op === "callNT" && calleeDecl(inst.op.callee, module)?.needsInvoke === true) report("L4", "callForm", where);
    });

    const term = blk.term;
    const tw: Where = { k: "term", block: b };
    const tat = { block: b, index: blk.insts.length };
    const operands = termOperands(term);
    operands.forEach((v) => checkUse(v, tat, tw));
    const callArgs = term.t === "invoke" || term.t === "tailCall" ? term.args : [];
    tupleCheck(operands, tw);
    if (term.t === "branch") runChecks([{ v: term.cond, ok: (t) => t.k === "int" && t.bits === 1 }], tw);
    if (term.t === "switchInt") {
      runChecks([{ v: term.on, ok: (t) => t.k === "int" }], tw);
      const on = typeOf(term.on);
      if (on?.k === "int" && term.cases.some((c) => !intFits(on.bits, c.v))) report("L4", "constRange", tw);
    }
    if (term.t === "throw") runChecks([{ v: term.v, ok: (t) => t.k === "value" }], tw);
    if (term.t === "resume") runChecks([{ v: term.e, ok: (t) => t.k === "exn" }], tw);
    if (term.t === "return") {
      const ret = func.sig.ret;
      if ((term.v === null) !== (ret === null)) report("L4", "operandCount", tw);
      else if (term.v !== null && ret !== null) runChecks([{ v: term.v, ok: (t) => lSubtype(t, ret.ty) }], tw);
      if (term.v !== null && typeOf(term.v)?.k === "stack") report("L6", "stackEscapes", tw, [term.v]);
    }
    if (term.t === "invoke" || term.t === "tailCall") {
      const decl = calleeDecl(term.callee, module);
      if (decl === undefined) report("L4", "badRef", tw);
      else {
        if (decl.sig.params.length !== callArgs.length) report("L4", "operandCount", tw);
        runChecks(calleeArgChecks(callArgs, decl.sig), tw);
        if (term.callee.k === "jsGeneric") runChecks([{ v: term.callee.closure, ok: (t) => lSubtype(t, GENERIC_CLOSURE) }], tw);
        callArgs.forEach((v, i) => {
          if (typeOf(v)?.k !== "stack") return;
          const k = term.callee.k;
          if (k === "jsGeneric" || k === "external" || convOf(decl.sig, i) === "owned") report("L6", "stackEscapes", tw, [v]);
        });
        if (term.t === "invoke" && !decl.needsInvoke) report("L4", "callForm", tw);
        if (term.t === "tailCall") {
          const ownDirect =
            func.kind.k === "jsEntry" && func.kind.entry.k === "generic" && term.callee.k === "func" && term.callee.func === func.kind.entry.direct;
          if (!decl.genericEntry && !ownDirect) report("L10", "notGenericCallee", tw);
          if (func.kind.k !== "jsEntry" && func.kind.k !== "twin") report("L10", "callerNotJsEntry", tw);
          const entryParams = blocks[0]?.join ?? [];
          const passable = func.sig.params.flatMap((p, i) => (p.conv === "borrowed" && isRc(p.ty) && entryParams[i] !== undefined ? [entryParams[i]!.id] : []));
          const toBorrowed = [
            ...callArgs.filter((v, i) => decl.sig.params[i] !== undefined && convOf(decl.sig, i) === "borrowed" && isRcType(typeOf(v))),
          ];
          toBorrowed.filter((v) => !passable.includes(v)).forEach((v) => report("L10", "borrowedNotPassedThrough", tw, [v]));
        }
      }
      if (term.callee.k === "func") {
        const callee = module.funcs[term.callee.func];
        if (callee?.kind.k === "twin") {
          const cold = blocks.some((pb, pi) => {
            const pt = pb.term;
            if (pt.t !== "branch" || pt.weight === "none") return false;
            const coldTo = pt.weight === "thenCold" ? pt.then.to : pt.else.to;
            return preds[coldTo]!.length === 1 && preds[coldTo]![0] === pi && dominates(cfg, coldTo, b);
          });
          if (!cold) report("L12", "twinCaller", tw);
          checkTwinCall(term.args, callee.kind.of, tw);
        }
      }
    }
    if (term.t === "suspend" && func.kind.k !== "coroutine") report("L9", "suspendOutsideCoroutine", tw);

    for (const s of lSuccs(term)) {
      if (!inRange(s.to)) {
        report("L3", "argCount", tw);
        continue;
      }
      const target = block(s.to);
      if (s.args === "exn") {
        if (target.join.length !== 1) report("L3", "argCount", tw);
        if (target.extra.k === "normal") report("L7", "unwindTarget", tw);
        continue;
      }
      if (s.args === "none") {
        if (target.join.length !== 0) report("L3", "argCount", tw);
      } else {
        const ret = term.t === "invoke" && s.via === "normal" ? (calleeDecl(term.callee, module)?.sig.ret?.ty ?? null) : null;
        const offset = ret === null ? 0 : 1;
        if (s.args.length + offset !== target.join.length) report("L3", "argCount", tw);
        else {
          if (ret !== null && !lSubtype(ret, target.join[0]!.ty)) report("L3", "argType", tw);
          s.args.forEach((v, i) => {
            const t = typeOf(v);
            if (t !== undefined && !lSubtype(t, target.join[i + offset]!.ty)) report("L3", "argType", tw, [v]);
          });
        }
      }
      if (target.extra.k !== "normal") {
        const fromCleanupJump = term.t === "jump" && blk.extra.k === "cleanup";
        if (!fromCleanupJump) report("L7", "unwindTarget", tw);
      }
    }

    const kind = blk.extra.k;
    if (kind !== "normal") {
      const first = blk.join[0];
      if (first === undefined || first.ty.k !== "exn") report("L7", "exnParam", { k: "block", block: b });
    }
    if (kind === "cleanup") {
      const ok = term.t === "resume" || (term.t === "jump" && inRange(term.edge.to) && block(term.edge.to).extra.k !== "normal");
      if (!ok) report("L7", "cleanupExit", tw);
    }
    if (kind === "catch" && term.t !== "catchRet") report("L7", "catchExit", tw);
    if (kind !== "catch" && term.t === "catchRet") report("L7", "catchRetOutside", tw);
    if (kind !== "cleanup" && term.t === "resume") report("L7", "resumeOutside", tw);
  });
  if (entry !== undefined && entry.extra.k !== "normal") report("L7", "entry", { k: "block", block: blockId(0) });

  blocks.forEach((blk, bi) => {
    if (blk.extra.k === "normal") return;
    const seen: BlockId[] = [];
    const stack: BlockId[] = [blockId(bi)];
    while (stack.length > 0) {
      const b = stack.pop()!;
      if (seen.includes(b) || !inRange(b)) continue;
      seen.push(b);
      const t = block(b).term;
      if (t.t === "suspend") report("L8", "suspendInHandler", { k: "term", block: b });
      if (t.t === "tailCall") report("L8", "tailCallInHandler", { k: "term", block: b });
      if (t.t === "catchRet") continue;
      lSuccs(t).forEach((s) => stack.push(s.to));
    }
  });

  if (badSig(func.sig)) report("L3a", "tupleElem", { k: "func" });
  if (func.kind.k === "jsEntry" && func.kind.entry.k === "generic") {
    const direct = module.funcs[func.kind.entry.direct];
    if (direct === undefined || direct.kind.k !== "jsEntry" || direct.kind.entry.k !== "direct") report("L10", "badDirect", { k: "func" });
  }
  if (func.kind.k === "twin") {
    const union = twinUnion(module, func.kind.of);
    const [first, ...rest] = func.sig.params;
    const headOk =
      first !== undefined && lEqual(first.ty, { k: "int", bits: 32 }) && rest.every((p) => !isRc(p.ty) || p.conv === "owned");
    const unionOk = union === null || (rest.length === union.length && rest.every((p, k) => lEqual(p.ty, union[k]!.ty)));
    const ok = headOk && unionOk;
    if (!ok) report("L12", "twinParams", { k: "func" });
  }

  checkProvenTags(module, func, cfg, typeOf, report);
  checkStackAcrossSuspend(func, cfg, typeOf, report);
  return out;
};

type Report = <R extends LirRule>(rule: R, why: LirWhy[R], where: Where, values?: readonly ValueId[]) => void;

type ProofFact =
  | { readonly k: "tag"; readonly v: ValueId; readonly test: TagTest }
  | { readonly k: "kinds"; readonly v: ValueId; readonly kinds: readonly CellKind[] };

const sameFact = (x: ProofFact, y: ProofFact): boolean =>
  x.k === "tag" ? y.k === "tag" && y.v === x.v && y.test === x.test : y.k === "kinds" && y.v === x.v && lEqual({ k: "ref", kinds: x.kinds }, { k: "ref", kinds: y.kinds });
const meet = (a: readonly ProofFact[], b: readonly ProofFact[]): ProofFact[] => a.filter((x) => b.some((y) => sameFact(x, y)));
const sameFacts = (a: readonly ProofFact[], b: readonly ProofFact[]): boolean => a.length === b.length && meet(a, b).length === a.length;

const checkProvenTags = (module: LModule, func: LFunc, cfg: Cfg, typeOf: (v: ValueId) => LType | undefined, report: Report): void => {
  const blocks = func.graph.blocks;
  const defOp = new Map<ValueId, LOp>();
  blocks.forEach((blk) =>
    blk.insts.forEach((inst) => {
      if (inst.result !== null) defOp.set(inst.result, inst.op);
    }),
  );
  const root = (r: ValueId): ValueId => {
    const d = defOp.get(r);
    return d?.op === "unboxRef" ? d.a : r;
  };
  const edgeFacts = (from: BlockId, to: BlockId): readonly ProofFact[] => {
    const t = blocks[from]!.term;
    if (t.t !== "branch" || t.then.to === t.else.to || t.then.to !== to) return [];
    const d = defOp.get(t.cond);
    if (d?.op === "tagTest") return implied(d.test).map((test) => ({ k: "tag" as const, v: d.a, test }));
    if (d?.op === "kindTest") return [{ k: "kinds", v: root(d.a), kinds: d.kinds }];
    return [];
  };
  const factsIn: (readonly ProofFact[] | null)[] = blocks.map((_, i) => (i === 0 ? [] : null));
  let changed = true;
  while (changed) {
    changed = false;
    for (const b of cfg.rpo) {
      if (b === 0) continue;
      const incoming = cfg.preds[b]!.filter((p) => cfg.reachable[p] && factsIn[p] !== null).map((p) => [...factsIn[p]!, ...edgeFacts(p, b)]);
      const first = incoming[0];
      if (first === undefined) continue;
      const next = incoming.slice(1).reduce(meet, first);
      const prev = factsIn[b];
      if (prev === null || prev === undefined || !sameFacts(prev, next)) {
        factsIn[b] = next;
        changed = true;
      }
    }
  }
  const hasTag = (facts: readonly ProofFact[], v: ValueId, tests: readonly TagTest[]): boolean =>
    facts.some((f) => f.k === "tag" && f.v === v && tests.includes(f.test));
  const hasKinds = (facts: readonly ProofFact[], v: ValueId, allowed: readonly CellKind[]): boolean =>
    allowed.length === CELL_KINDS.length || facts.some((f) => f.k === "kinds" && f.v === v && f.kinds.every((k) => allowed.includes(k)));
  blocks.forEach((blk, bi) => {
    const facts = factsIn[bi];
    if (facts === null || facts === undefined) return;
    blk.insts.forEach((inst, i) => {
      const where: Where = { k: "inst", block: blockId(bi), index: i };
      const op = inst.op;
      const needs = UNBOX_NEEDS[op.op];
      if (needs === undefined) return;
      const operand = op.op === "loadField" ? op.base : "a" in op ? (op.a as ValueId) : null;
      if (operand === null || typeOf(operand)?.k !== "value") return;
      if (!hasTag(facts, operand, needs)) report("L5", "unproven", where, [operand]);
      const kinds: readonly CellKind[] | null =
        op.op === "unboxRef" ? op.kinds : op.op === "loadField" ? kindsOfLayout(module, op.layout) : null;
      if (kinds !== null && !hasKinds(facts, operand, kinds)) report("L5", "kindUnproven", where, [operand]);
    });
  });
};

const kindsOfLayout = (module: LModule, layout: number): readonly CellKind[] => {
  const kind = module.layouts[layout]?.kind;
  return kind === undefined || kind === "stackObject" ? [] : [kind];
};

const checkStackAcrossSuspend = (func: LFunc, cfg: Cfg, typeOf: (v: ValueId) => LType | undefined, report: Report): void => {
  const blocks = func.graph.blocks;
  const n = blocks.length;
  const useDef = blocks.map((blk) => {
    const defined: ValueId[] = blk.join.map((p) => p.id);
    const used: ValueId[] = [];
    const use = (v: ValueId): void => {
      if (!defined.includes(v) && !used.includes(v)) used.push(v);
    };
    blk.insts.forEach((inst) => {
      opOperands(inst.op).forEach(use);
      if (inst.result !== null) defined.push(inst.result);
    });
    termOperands(blk.term).forEach(use);
    return { defined, used };
  });
  const liveIn: ValueId[][] = Array.from({ length: n }, () => []);
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = n - 1; i >= 0; i--) {
      const liveOut: ValueId[] = [];
      cfg.succs[i]!.forEach((s) =>
        liveIn[s]!.forEach((v) => {
          if (!liveOut.includes(v)) liveOut.push(v);
        }),
      );
      const { defined, used } = useDef[i]!;
      const next = [...used, ...liveOut.filter((v) => !defined.includes(v) && !used.includes(v))].sort((a, b) => a - b);
      if (next.length !== liveIn[i]!.length || next.some((v, k) => v !== liveIn[i]![k])) {
        liveIn[i] = next;
        changed = true;
      }
    }
  }
  blocks.forEach((blk, bi) => {
    const t = blk.term;
    if (t.t !== "suspend") return;
    const across = [t.resume, t.destroy]
      .filter((b) => b >= 0 && b < n)
      .flatMap((b) => liveIn[b]!)
      .filter((v) => typeOf(v)?.k === "stack");
    if (across.length > 0) report("L6", "stackAcrossSuspend", { k: "term", block: blockId(bi) }, [...new Set(across)].sort((a, b) => a - b));
  });
};

const badTuple = (t: LType): boolean => t.k === "tuple" && !t.elems.every((e) => e.k !== "tuple" && !isRc(e));
const badSig = (sig: LSig): boolean => sig.params.some((p) => badTuple(p.ty)) || (sig.ret !== null && badTuple(sig.ret.ty));

export const verifyTupleTypes = (module: LModule): readonly LirModuleDiagnostic[] => {
  const diag = (table: "layouts" | "runtimeFns" | "externals" | "resumePoints", index: number): LirModuleDiagnostic => ({
    rule: "L3a",
    why: "tupleElem",
    at: { k: "module", table, index },
    values: [],
  });
  return [
    ...module.layouts.flatMap((l, i) => (l.fields.some((f) => badTuple(f.ty)) || (l.tail.k === "array" && badTuple(l.tail.elem)) ? [diag("layouts", i)] : [])),
    ...module.runtimeFns.flatMap((r, i) => (badSig(r.sig) ? [diag("runtimeFns", i)] : [])),
    ...module.externals.flatMap((e, i) => (badSig(e.sig) ? [diag("externals", i)] : [])),
    ...module.resumePoints.flatMap((r, i) => (r.live.some((l) => badTuple(l.ty)) ? [diag("resumePoints", i)] : [])),
  ];
};

export const verifyResumeTable = (module: LModule): readonly LirModuleDiagnostic[] => {
  const sigs = module.resumePoints;
  const order: LirModuleDiagnostic[] = sigs.flatMap((r, i): LirModuleDiagnostic[] => {
    const prev = sigs[i - 1];
    const ok = prev === undefined || prev.func < r.func || (prev.func === r.func && prev.resume < r.resume);
    return ok ? [] : [{ rule: "L12", why: "resumeSigOrder", at: { k: "module", table: "resumePoints", index: i }, values: [] }];
  });
  const conflicts: LirModuleDiagnostic[] = sigs.flatMap((r, i): LirModuleDiagnostic[] =>
    r.live
      .filter((l) => sigs.slice(0, i).some((q) => q.func === r.func && q.live.some((m) => m.v === l.v && !lEqual(m.ty, l.ty))))
      .map((l) => ({ rule: "L12", why: "resumeSigConflict", at: { k: "module", table: "resumePoints", index: i }, values: [l.v] })),
  );
  return [...order, ...conflicts];
};

const isValidImmediate = (raw: bigint): boolean => {
  if (raw === NULL_BITS || raw === FALSE_BITS || raw === TRUE_BITS || raw === UNDEFINED_BITS) return true;
  if (raw >> 32n === 0xfffe_0000n) return true;
  if (raw < 0x0002_0000_0000_0000n || raw > 0xfff2_0000_0000_0000n) return false;
  const bits = raw - 0x0002_0000_0000_0000n;
  const nan = (bits & 0x7ff0_0000_0000_0000n) === 0x7ff0_0000_0000_0000n && (bits & 0x000f_ffff_ffff_ffffn) !== 0n;
  return !nan || bits === CANONICAL_NAN_BITS;
};

export const verifyStaticCells = (module: LModule): readonly LirModuleDiagnostic[] => {
  const cells = module.staticCells;
  type StaticWhy = "duplicateString" | "badRef" | "notString" | "notImmediate";
  const diag = (index: number, why: StaticWhy): LirModuleDiagnostic => ({
    rule: "L17",
    why,
    at: { k: "module", table: "staticCells", index },
    values: [],
  });
  const cellOk = (id: number): boolean => id >= 0 && id < cells.length;
  const isString = (id: number): boolean => cells[id]?.k === "string";
  const shapeOk = (s: number): boolean => s >= 0 && s < module.shapes.length;
  const slotsBad = (slots: readonly StaticSlot[], holes: boolean): StaticWhy | null => {
    for (const slot of slots) {
      if (slot.k === "cell" && !cellOk(slot.cell)) return "badRef";
      if (slot.k === "immediate" && !isValidImmediate(slot.raw) && !(holes && slot.raw === EMPTY_BITS)) return "notImmediate";
    }
    return null;
  };
  return cells.flatMap((cell, i): LirModuleDiagnostic[] => {
    switch (cell.k) {
      case "string":
        return cells.slice(0, i).some((c) => c.k === "string" && c.s === cell.s) ? [diag(i, "duplicateString")] : [];
      case "shape":
        return shapeOk(cell.shape) ? [] : [diag(i, "badRef")];
      case "templateObject": {
        const ids = [...cell.cooked.flatMap((c) => (c.k === "string" ? [c.cell] : [])), ...cell.raw];
        if (!ids.every(cellOk)) return [diag(i, "badRef")];
        return ids.every(isString) ? [] : [diag(i, "notString")];
      }
      case "object":
      case "array": {
        if (!shapeOk(cell.shape)) return [diag(i, "badRef")];
        const bad = cell.k === "object" ? slotsBad(cell.slots, false) : slotsBad(cell.elems, true);
        return bad === null ? [] : [diag(i, bad)];
      }
      case "function": {
        if (!shapeOk(cell.shape) || module.runtimeFns[cell.runs] === undefined) return [diag(i, "badRef")];
        const bad = slotsBad(cell.slots, false);
        return bad === null ? [] : [diag(i, bad)];
      }
    }
  });
};

export const verifyStringRefs = (module: LModule, strings: readonly string[]): readonly LirModuleDiagnostic[] => {
  type Table = "files" | "shapes" | "icSites" | "staticCells" | "runtimeFns";
  const ok = (s: StringId): boolean => s >= 0 && s < strings.length;
  const check = (table: Table, rows: readonly (readonly StringId[])[]): LirModuleDiagnostic[] =>
    rows.flatMap((ids, index): LirModuleDiagnostic[] =>
      ids.every(ok) ? [] : [{ rule: "L18", why: "badString", at: { k: "module", table, index }, values: [] }],
    );
  return [
    ...check("files", module.files.map((f) => [f.path, f.package, f.version])),
    ...check("shapes", module.shapes.map(shapeStrings)),
    ...check("icSites", module.icSites.map((ic) => (ic.key === null ? [] : propKeyStrings(ic.key)))),
    ...check("staticCells", module.staticCells.map((c) => (c.k === "string" ? [c.s] : []))),
    ...check("runtimeFns", module.runtimeFns.map((r) => [r.name])),
  ];
};

export const verifyLirModule = (module: LModule, ctx: VerifyContext): readonly LirDiagnostic[] => [
  ...verifyTupleTypes(module),
  ...verifyResumeTable(module),
  ...verifyStaticCells(module),
  ...verifyStringRefs(module, ctx.strings),
  ...module.funcs.flatMap((f) => verifyLir(module, f, ctx.intrinsics)),
];

export const verifyLirCounted = (module: LModule, func: LFunc, intrinsics: readonly IntrinsicDef[]): readonly LirFuncDiagnostic[] => [
  ...verifyLir(module, func, intrinsics),
  ...checkBalance(module, func, intrinsics),
];

export const verifyLirCountedModule = (module: LModule, ctx: VerifyContext): readonly LirDiagnostic[] => [
  ...verifyTupleTypes(module),
  ...verifyResumeTable(module),
  ...verifyStaticCells(module),
  ...verifyStringRefs(module, ctx.strings),
  ...module.funcs.flatMap((f) => verifyLirCounted(module, f, ctx.intrinsics)),
];

