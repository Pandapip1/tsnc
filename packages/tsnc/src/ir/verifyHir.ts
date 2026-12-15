import type { HirDiagnostic, HirFuncDiagnostic, HirModuleDiagnostic, HirRule, HirTable, HirWhy, Where } from "./diagnostic.js";
import type { FrameState, HBlock, HFunc, HFunc0, HFuncS, HInst, HModule, HOp, HTerm, HType, Key, PrimSet, ResumeLink, StateSlot } from "./hir.js";
import type { IntrinsicDef, SourceFile, StaticWord } from "./tables.js";
import type { ModulePath } from "tsnc-intrinsics/def";
import { assumptionStrings, contractStrings, heapLocStrings, MACHINE_TYPES, propKeyStrings, shapeStrings, staticWordInitFits } from "./tables.js";
import { effectsOf, hasEmpty, isSubtype, isValidType, operandUses, resultType, satisfies, T_BOOLEAN } from "./hirTypes.js";
import { PRIM_EMPTY } from "./hir.js";
import type { Use } from "./hirTypes.js";
import { blockId, cfgOf, dominates, intFits } from "./skeleton.js";
import type { BlockId, Cfg, FrameStateId, StringId, ValueId } from "./skeleton.js";

type Def =
  | { readonly k: "param" }
  | { readonly k: "phi"; readonly block: BlockId }
  | { readonly k: "inst"; readonly block: BlockId; readonly index: number; readonly op: HOp };

type Point = { readonly block: BlockId; readonly index: number };

const CONST_OPS: ReadonlySet<HOp["op"]> = new Set(["undefined", "null", "empty", "bool", "number", "string", "bigint", "machineInt"]);
const CANONICAL_NAN = 0x7ff8_0000_0000_0000n;
const nanSlot = (slot: StateSlot): boolean =>
  slot.k === "const" && slot.c.op === "number" && isNanBits(slot.c.bits) && slot.c.bits !== CANONICAL_NAN;
const isNanBits = (bits: bigint): boolean => (bits & 0x7ff0_0000_0000_0000n) === 0x7ff0_0000_0000_0000n && (bits & 0x000f_ffff_ffff_ffffn) !== 0n;
const CALL_OPS: ReadonlySet<HOp["op"]> = new Set(["call", "construct", "callKnown", "superCall", "maybeDirectEval"]);

export const normalEdges = (term: HTerm): readonly BlockId[] => {
  switch (term.t) {
    case "jump":
      return [term.edge.to];
    case "branch":
      return [term.then.to, term.else.to];
    case "switch":
      return [...term.cases.map((c) => c.edge.to), term.dflt.to];
    case "yield":
    case "await":
    case "return":
    case "throw":
    case "tailCall":
    case "deopt":
    case "unreachable":
      return [];
  }
};

export const suspendTargets = (term: HTerm): readonly BlockId[] =>
  term.t === "yield" ? [term.next, term.ret, term.thr] : term.t === "await" ? [term.next, term.thr] : [];

const termUses = (term: HTerm): readonly Use[] => {
  const J = { k: "js", emptyOk: false } as const;
  switch (term.t) {
    case "branch":
      return [{ v: term.cond, req: { k: "is", ty: T_BOOLEAN } }];
    case "switch":
      return [{ v: term.on, req: { k: "switchOn" } }, ...term.cases.map((c) => ({ v: c.lit, req: { k: "switchOn" } as const }))];
    case "return":
    case "throw":
    case "yield":
    case "await":
      return [{ v: term.v, req: J }];
    case "tailCall":
      return [{ v: term.callee, req: J }, { v: term.thisArg, req: J }, ...term.args.map((a) => ({ v: a.v, req: J }))];
    case "jump":
    case "deopt":
    case "unreachable":
      return [];
  }
};

const opState = (op: HOp): FrameStateId | null => {
  switch (op.op) {
    case "guardKind":
    case "guardShape":
    case "guardAssumption":
    case "elemLoad":
    case "elemStore":
      return op.state;
    case "i32":
      return op.state;
    default:
      return null;
  }
};

const slotValues = (slot: StateSlot, func: HFuncS, seen: readonly number[] = []): readonly ValueId[] => {
  switch (slot.k) {
    case "value":
      return [slot.v];
    case "virtual": {
      const vo = func.virtualObjects[slot.obj];
      if (vo === undefined || seen.includes(slot.obj)) return [];
      return vo.fields.flatMap((f) => slotValues(f, func, [...seen, slot.obj]));
    }
    case "const":
    case "callResult":
      return [];
  }
};

const constKey = (op: HOp): string | null => {
  switch (op.op) {
    case "undefined":
    case "null":
    case "empty":
      return op.op;
    case "bool":
      return `b${op.b}`;
    case "number":
      return `n${op.bits}`;
    case "string":
      return `s${op.s}`;
    case "bigint":
      return `B${op.s}`;
    case "machineInt":
      return `m${op.m}:${op.v}`;
    default:
      return null;
  }
};

const isStrict = (f: HFunc): boolean => {
  switch (f.kind.k) {
    case "normal":
    case "generator":
    case "async":
    case "evalCode":
      return f.kind.strict;
    case "module":
    case "classFieldInit":
      return true;
    case "script":
      return false;
  }
};

export type VerifyContext = { readonly strings: readonly string[]; readonly intrinsics: readonly IntrinsicDef[] };

export const verifyHir = (module: HModule, func: HFunc, ctx: VerifyContext): readonly HirFuncDiagnostic[] => {
  const { strings, intrinsics } = ctx;
  const out: HirFuncDiagnostic[] = [];
  const report = <R extends HirRule>(rule: R, why: HirWhy[R], where: Where, values: readonly ValueId[] = []): void => {
    out.push({ rule, why, at: { k: "func", func: func.id, where }, values } as HirFuncDiagnostic);
  };
  const blocks: readonly HBlock[] = func.graph.blocks;
  const n = blocks.length;
  const inRange = (b: BlockId): boolean => Number.isInteger(b) && b >= 0 && b < n;
  const block = (b: BlockId): HBlock => blocks[b]!;

  blocks.forEach((blk, i) => {
    const bad = [...normalEdges(blk.term), ...suspendTargets(blk.term), ...(blk.extra.handler === null ? [] : [blk.extra.handler])].filter(
      (b) => !inRange(b),
    );
    if (bad.length > 0) report("H16", "badBlock", { k: "term", block: blockId(i) });
  });

  const cfg = cfgOf(n, (b) => {
    const blk = block(b);
    return [...normalEdges(blk.term), ...suspendTargets(blk.term), ...(blk.extra.handler === null ? [] : [blk.extra.handler])];
  });
  const phiPreds: BlockId[][] = Array.from({ length: n }, () => []);
  blocks.forEach((blk, i) => normalEdges(blk.term).filter(inRange).forEach((t) => phiPreds[t]!.push(blockId(i))));

  const defs = new Map<ValueId, Def>();
  const types = new Map<ValueId, HType>();
  let expected = 0;
  const define = (v: ValueId, def: Def, where: Where): void => {
    if (v !== expected || defs.has(v)) report("H1", "order", where, [v]);
    expected = Math.max(expected, v) + 1;
    if (!defs.has(v)) defs.set(v, def);
  };
  func.params.forEach((p) => {
    define(p.id, { k: "param" }, { k: "func" });
    types.set(p.id, p.ty);
  });
  blocks.forEach((blk, bi) => {
    const b = blockId(bi);
    blk.join.forEach((phi, i) => {
      define(phi.id, { k: "phi", block: b }, { k: "join", block: b, index: i });
      types.set(phi.id, phi.ty);
    });
    blk.insts.forEach((inst, i) => {
      if (inst.result !== null) define(inst.result, { k: "inst", block: b, index: i, op: inst.op }, { k: "inst", block: b, index: i });
    });
  });

  const typeOf = (v: ValueId): HType | undefined => types.get(v);
  const order = [...cfg.rpo, ...blocks.map((_, i) => blockId(i)).filter((b) => !cfg.reachable[b])];
  for (const b of order) {
    block(b).insts.forEach((inst) => {
      if (inst.result === null) return;
      const t = resultType(inst.op, typeOf, intrinsics, module.staticWords);
      if (t !== null) types.set(inst.result, t);
    });
  }

  const available = (v: ValueId, at: Point): boolean => {
    const d = defs.get(v);
    if (d === undefined) return false;
    switch (d.k) {
      case "param":
        return cfg.reachable[at.block] === true;
      case "phi":
        return dominates(cfg, d.block, at.block);
      case "inst":
        return d.block === at.block ? d.index < at.index && cfg.reachable[at.block] === true : dominates(cfg, d.block, at.block);
    }
  };

  const checkUse = (v: ValueId, at: Point, where: Where): boolean => {
    if (!defs.has(v)) {
      report("H2", "undefined", where, [v]);
      return false;
    }
    if (cfg.reachable[at.block] && !available(v, at)) report("H2", "notDominated", where, [v]);
    return true;
  };

  const fromForInNext = (v: ValueId): boolean => {
    const d = defs.get(v);
    return d?.k === "inst" && d.op.op === "forInNext";
  };

  const checkUses = (uses: readonly Use[], at: Point, where: Where): void => {
    for (const u of uses) {
      if (!checkUse(u.v, at, where)) continue;
      const t = typeOf(u.v);
      if (t === undefined) continue;
      const jsReq = u.req.k === "js" || u.req.k === "is" || u.req.k === "elems";
      if (t.k === "machine" && jsReq) {
        report("H13", "machineIntoJs", where, [u.v]);
        continue;
      }
      if (t.k === "cell" && !(u.req.k === "is" && u.req.ty.k === "cell")) {
        report("H13", "cellIntoJs", where, [u.v]);
        continue;
      }
      const tNoEmpty: HType = t.k === "js" ? { ...t, prims: (t.prims & ~PRIM_EMPTY) as PrimSet } : t;
      if (!satisfies(tNoEmpty, u.req)) report("H4", "operandType", where, [u.v]);
      if (!(u.req.k === "js" && u.req.emptyOk) && !fromForInNext(u.v) && hasEmpty(t))
        report("H17", "emptyOperand", where, [u.v]);
    }
  };

  const handlers = new Set<BlockId>();
  blocks.forEach((blk) => {
    if (blk.extra.handler !== null && inRange(blk.extra.handler)) handlers.add(blk.extra.handler);
  });
  const suspendTargetSet = new Set<BlockId>();
  blocks.forEach((blk) => suspendTargets(blk.term).filter(inRange).forEach((t) => suspendTargetSet.add(t)));
  const normalTargets = new Set<BlockId>();
  blocks.forEach((blk) => normalEdges(blk.term).filter(inRange).forEach((t) => normalTargets.add(t)));

  const states: readonly FrameState[] = func.stage === "speculated" ? func.frameStates : [];
  const stateOk = (st: FrameStateId): boolean => st >= 0 && st < states.length;
  const stateUses: { state: FrameStateId; at: Point; where: Where }[] = [];
  const strOk = (s: StringId): boolean => s >= 0 && s < strings.length;
  const inModule = (file: SourceFile | undefined, m: ModulePath): boolean => file !== undefined && strings[file.package] === m.package && strings[file.path] === m.path;
  if (!strOk(func.name)) report("H21", "badString", { k: "func" });
  if (func.stage === "speculated") {
    func.frameStates.forEach((fs, i) => {
      if (!fs.slots.flatMap(slotStrings).every(strOk)) report("H21", "badString", { k: "frameState", state: i as FrameStateId });
    });
    func.virtualObjects.forEach((vo) => {
      if (!vo.fields.flatMap(slotStrings).every(strOk)) report("H21", "badString", { k: "func" });
    });
  }
  const exits: (ResumeLink | null)[] = blocks.map(() => null);
  const linkOk = (link: ResumeLink): boolean => module.generic[link.func]?.resumePoints[link.resume] !== undefined;

  const checkRefs = (op: HOp, where: Where): void => {
    const shapeOk = (s: number): boolean => s >= 0 && s < module.shapes.length;
    const bad = (() => {
      switch (op.op) {
        case "guardShape":
          return !op.shapes.every(shapeOk);
        case "slotLoad":
        case "slotStore":
          return !shapeOk(op.shape);
        case "shapeTransition":
          return !shapeOk(op.from) || !shapeOk(op.to);
        case "newObject":
          return op.predicted !== null && !shapeOk(op.predicted);
        case "intrinsic":
          return op.id < 0 || op.id >= intrinsics.length;
        case "maybeDirectEval":
          return op.contract < 0 || op.contract >= module.evalContracts.length;
        case "guardAssumption":
          return op.a < 0 || op.a >= module.assumptions.length;
        case "argumentsObject":
          return op.mapped !== null && !op.mapped.every((b) => b >= 0 && b < module.bindings.length);
        case "guardKind":
          return !isValidType({ k: "js", prims: op.prims, obj: op.obj });
        case "envNew":
          return op.layout < 0 || op.layout >= module.envLayouts.length;
        case "boxNew":
          return op.binding < 0 || op.binding >= module.bindings.length;
        default:
          return false;
      }
    })();
    if (bad) report("H4", op.op === "guardKind" ? "badType" : "badRef", where);
  };

  blocks.forEach((blk, bi) => {
    const b = blockId(bi);
    const preds = phiPreds[bi]!;
    if (blk.join.length > 0 && preds.length === 1) report("H3", "singlePred", { k: "block", block: b });
    blk.join.forEach((phi, pi) => {
      const where: Where = { k: "join", block: b, index: pi };
      if (!isValidType(phi.ty)) report("H4", "badType", where, [phi.id]);
      if (phi.incoming.length !== preds.length) {
        report("H3", "incomingCount", where, [phi.id]);
        return;
      }
      phi.incoming.forEach((inc, k) => {
        if (inc.from !== preds[k]) {
          report("H3", "incomingFrom", where, [phi.id]);
          return;
        }
        if (!defs.has(inc.v)) {
          report("H2", "undefined", where, [inc.v]);
          return;
        }
        if (cfg.reachable[inc.from] && !available(inc.v, { block: inc.from, index: Number.MAX_SAFE_INTEGER }))
          report("H2", "notDominated", where, [inc.v]);
        const t = typeOf(inc.v);
        if (t !== undefined && !isSubtype(t, phi.ty)) report("H3", "incomingType", where, [inc.v]);
      });
    });

    const cursor: { current: ResumeLink | null } = { current: "entry" in blk.extra ? blk.extra.entry : null };
    blk.insts.forEach((inst: HInst, i) => {
      const where: Where = { k: "inst", block: b, index: i };
      const at = { block: b, index: i };
      checkRefs(inst.op, where);
      if (!hOpStrings(inst.op).every(strOk)) report("H21", "badString", where);
      if ((resultType(inst.op, typeOf, intrinsics, module.staticWords) === null) !== (inst.result === null)) report("H4", "resultPresence", where);
      if (inst.hint !== null && !isValidType(inst.hint)) report("H4", "badType", where);
      checkUses(operandUses(inst.op, intrinsics, module.staticWords), at, where);
      if (inst.op.op === "caught" && !(i === 0 && handlers.has(b))) report("H6", "caughtElsewhere", where);
      if (inst.op.op === "resumed" && !(i === 0 && suspendTargetSet.has(b))) report("H8", "resumedElsewhere", where);
      const st = opState(inst.op);
      if (st !== null) stateUses.push({ state: st, at, where });
      if (inst.op.op === "closure") {
        const target = module.funcs[inst.op.func];
        if (target === undefined) report("H15", "badFunc", where);
        else if (target.captures.length !== inst.op.captures.length) report("H15", "captureCount", where);
      }
      if (inst.op.op === "materialize" && func.stage === "speculated") {
        const vo = inst.op.obj;
        vo.fields.forEach((f) => slotValues(f, func).forEach((v) => checkUse(v, at, where)));
      }
      if (inst.op.op === "number" && isNanBits(inst.op.bits) && inst.op.bits !== CANONICAL_NAN) report("H20", "nanNotCanonical", where);
      if (inst.op.op === "materialize" && inst.op.obj.fields.some(nanSlot)) report("H20", "nanNotCanonical", where);
      if (inst.op.op === "intrinsic" && intrinsics[inst.op.id]?.result?.k === "never" && !(i === blk.insts.length - 1 && blk.term.t === "unreachable"))
        report("H4", "neverFollow", where);
      if (inst.op.op === "intrinsic") {
        const lower = intrinsics[inst.op.id]?.lower;
        const from = module.files[inst.span.file];
        if (lower?.k === "c" && lower.restrictedTo !== undefined && !lower.restrictedTo.some((m) => inModule(from, m))) report("H24", "restrictedRow", where);
      }
      if (inst.op.op === "staticLoad" || inst.op.op === "staticStore") {
        if (module.staticWords[inst.op.word] === undefined) report("H25", "badWord", where);
        if (!(module.files[func.span.file]?.importsIntrinsics ?? false)) report("H25", "notIntrinsicModule", where);
      }
      if (inst.op.op === "machineInt" && !intFits(Number(inst.op.m.slice(1)), inst.op.v)) report("H4", "constRange", where);
      if (inst.op.op === "envLoad" || inst.op.op === "envStore") {
        const t = typeOf(inst.op.env);
        const layout = t?.k === "env" ? module.envLayouts[t.layout] : undefined;
        if (t?.k === "env" && (layout === undefined || inst.op.slot < 0 || inst.op.slot >= layout.slots.length))
          report("H4", "operandType", where, [inst.op.env]);
      }
      if (inst.op.op === "boxNew" && module.bindings[inst.op.binding]?.home.k === "ssa") report("H14", "ssaBoxed", where);
      if (inst.op.op === "maybeDirectEval") {
        const contract = module.evalContracts[inst.op.contract];
        contract?.scopes.forEach((scope) =>
          scope.bindings.forEach((cb) => {
            const home = module.bindings[cb.binding]?.home.k;
            if (home !== "box" && home !== "env" && home !== "global") report("H14", "contractHome", where);
          }),
        );
      }
      const effects = effectsOf(inst.op, intrinsics);
      const writesOrCalls = effects.callsJs || effects.writes !== null;
      const link = "after" in inst ? inst.after : null;
      if (func.stage === "speculated" && writesOrCalls) {
        if (link === null || !linkOk(link)) report("H11", "afterLink", where);
        else cursor.current = link;
      } else if (link !== null) report("H11", "afterLink", where);
      const current = cursor.current;
      if (func.stage === "speculated" && st !== null && current !== null && stateOk(st)) {
        const fs = func.frameStates[st]!;
        if (fs.func !== current.func || fs.resume !== current.resume) report("H11", "notCurrent", where);
      }
    });

    const tw: Where = { k: "term", block: b };
    const tat = { block: b, index: blk.insts.length };
    checkUses(termUses(blk.term), tat, tw);
    const term = blk.term;
    if (term.t === "branch") {
      const t = typeOf(term.cond);
      if (t !== undefined && !isSubtype(t, T_BOOLEAN)) report("H5", "condType", tw, [term.cond]);
    }
    if (term.t === "switch") {
      const keys: string[] = [];
      term.cases.forEach((c) => {
        const d = defs.get(c.lit);
        const key = d?.k === "inst" && CONST_OPS.has(d.op.op) ? constKey(d.op) : null;
        if (key === null) report("H5", "caseNotConst", tw, [c.lit]);
        else if (keys.includes(key)) report("H5", "caseDuplicate", tw, [c.lit]);
        else keys.push(key);
      });
    }
    if (term.t === "yield" && func.kind.k !== "generator") report("H8", "yieldKind", tw);
    if (term.t === "await") {
      const k = func.kind;
      const ok = (k.k === "generator" && k.async) || k.k === "async" || (k.k === "module" && k.topLevelAwait);
      if (!ok) report("H8", "awaitKind", tw);
    }
    if (term.t === "tailCall") {
      const k = func.kind.k;
      if (!isStrict(func) || k === "generator" || k === "async") report("H9", "tailCallKind", tw);
      if (blk.extra.handler !== null) report("H9", "tailCallHandler", tw);
    }
    if (term.t === "deopt") {
      const current = cursor.current;
      if (func.stage === "speculated" && current !== null && stateOk(term.state)) {
        const fs = func.frameStates[term.state]!;
        if (fs.func !== current.func || fs.resume !== current.resume) report("H11", "notCurrent", tw);
      }
      stateUses.push({ state: term.state, at: tat, where: tw });
    }
    exits[bi] = cursor.current;
  });

  if (func.stage === "speculated") {
    func.graph.blocks.forEach((blk, bi) => {
      const b = blockId(bi);
      const where: Where = { k: "block", block: b };
      const entry = blk.extra.entry;
      if (!linkOk(entry)) {
        report("H11", "afterLink", where);
        return;
      }
      const owner = module.generic[entry.func]!;
      const point = owner.resumePoints[entry.resume]!;
      const origin = blk.extra.origin;
      if (origin !== null && module.generic[origin.func]?.graph.blocks[origin.block] === undefined) report("H11", "badOrigin", where);
      const fresh =
        point.after === 0 &&
        origin !== null &&
        origin.func === entry.func &&
        origin.block === point.block &&
        blockStartPoints(owner).includes(point.block);
      if (bi === 0) {
        if (entry.func !== func.id || point.block !== 0 || point.after !== 0) report("H11", "entryPoint", where);
        return;
      }
      if ((handlers.has(b) || suspendTargetSet.has(b)) && !fresh) report("H11", "entryPoint", where);
      if (fresh) return;
      cfg.preds[bi]!.forEach((p) => {
        const out = exits[p];
        if (!cfg.reachable[p] || out === null || out === undefined) return;
        if (out.func !== entry.func || out.resume !== entry.resume) report("H11", "joinDisagree", where);
      });
    });
  }

  for (const h of handlers) {
    const blk = block(h);
    const where: Where = { k: "block", block: h };
    if (h === 0) report("H6", "handlerIsEntry", where);
    if (blk.join.length > 0) report("H6", "handlerPhis", where);
    if (blk.insts[0]?.op.op !== "caught") report("H6", "handlerStart", where);
    if (normalTargets.has(h) || suspendTargetSet.has(h)) report("H6", "handlerNormalEdge", where);
    const protectedBlocks = blocks.map((_, i) => blockId(i)).filter((p) => block(p).extra.handler === h && cfg.reachable[p]);
    const atStartOfAll = (v: ValueId): boolean => {
      const d = defs.get(v);
      if (d === undefined) return true;
      if (d.k === "param") return true;
      if (dominates(cfg, h, d.block)) return true;
      return protectedBlocks.every((p) => (d.block === p ? d.k === "phi" : dominates(cfg, d.block, p)));
    };
    blocks.forEach((ub, ui) => {
      const u = blockId(ui);
      if (!dominates(cfg, h, u)) return;
      ub.join.forEach((phi, pi) =>
        phi.incoming.forEach((inc) => {
          if (!atStartOfAll(inc.v)) report("H7", "handlerSees", { k: "join", block: u, index: pi }, [inc.v]);
        }),
      );
      ub.insts.forEach((inst, i) =>
        operandUses(inst.op, intrinsics, module.staticWords).forEach((x) => {
          if (!atStartOfAll(x.v)) report("H7", "handlerSees", { k: "inst", block: u, index: i }, [x.v]);
        }),
      );
      termUses(ub.term).forEach((x) => {
        if (!atStartOfAll(x.v)) report("H7", "handlerSees", { k: "term", block: u }, [x.v]);
      });
    });
  }

  for (const t of suspendTargetSet) {
    const blk = block(t);
    const where: Where = { k: "block", block: t };
    if (blk.join.length > 0) report("H8", "targetPhis", where);
    if (blk.insts[0]?.op.op !== "resumed") report("H8", "targetStart", where);
    if (handlers.has(t)) report("H8", "targetIsHandler", where);
  }

  blocks.forEach((_, i) => {
    if (!cfg.reachable[i]) report("H16", "unreachable", { k: "block", block: blockId(i) });
  });

  if (!(module.files[func.span.file]?.importsIntrinsics ?? false)) {
    const machineUseOk = new Map<ValueId, boolean>();
    for (const [v, t] of types) {
      if (t.k === "machine") machineUseOk.set(v, t.m === "i32");
      if (t.k === "cell") machineUseOk.set(v, false);
    }
    blocks.forEach((blk) => {
      blk.insts.forEach((inst) => operandUses(inst.op, intrinsics, module.staticWords).forEach((u) => machineUseOk.has(u.v) && machineUseOk.set(u.v, false)));
      const t = blk.term;
      if (t.t !== "switch") termUses(t).forEach((u) => machineUseOk.has(u.v) && machineUseOk.set(u.v, false));
    });
    const bad = [...machineUseOk].filter(([, ok]) => !ok).map(([v]) => v).sort((a, b) => a - b);
    if (bad.length > 0) report("H13", "notIntrinsicModule", { k: "func" }, bad);
  }
  if (func.stage === "generic") verifyResumePoints(func, report, inRange);
  else verifyFrameStates(module, func, report, stateUses, defs, available, cfg);
  return out;
};

const blockStartPoints = (f: HFunc0): readonly BlockId[] => {
  const blocks = f.graph.blocks;
  const cfg = cfgOf(blocks.length, (b) => {
    const blk = blocks[b]!;
    return [...normalEdges(blk.term), ...suspendTargets(blk.term), ...(blk.extra.handler === null ? [] : [blk.extra.handler])].filter(
      (t) => t >= 0 && t < blocks.length,
    );
  });
  return blocks
    .map((_, i) => blockId(i))
    .filter(
      (b) =>
        blocks.some((blk) => blk.extra.handler === b) ||
        blocks.some((blk) => suspendTargets(blk.term).includes(b)) ||
        cfg.preds[b]!.some((p) => dominates(cfg, b, p)),
    );
};

type Report = <R extends HirRule>(rule: R, why: HirWhy[R], where: Where, values?: readonly ValueId[]) => void;

const verifyResumePoints = (func: HFunc0, report: Report, inRange: (b: BlockId) => boolean): void => {
  const block = (b: BlockId) => func.graph.blocks[b]!;
  func.resumePoints.forEach((rp, i) => {
    if (rp.id !== i) report("H1", "tableId", { k: "func" });
    const ok =
      inRange(rp.block) &&
      rp.after >= 0 &&
      rp.after <= block(rp.block).insts.length &&
      rp.live.every((v, k) => k === 0 || v > rp.live[k - 1]!);
    if (!ok) report("H11", "badResume", { k: "func" }, rp.live);
  });
};

const verifyFrameStates = (
  module: HModule,
  func: HFuncS,
  report: Report,
  stateUses: readonly { state: FrameStateId; at: Point; where: Where }[],
  defs: ReadonlyMap<ValueId, Def>,
  available: (v: ValueId, at: Point) => boolean,
  cfg: Cfg,
): void => {
  const states = func.frameStates;
  const stateOk = (st: FrameStateId): boolean => st >= 0 && st < states.length;
  const constBad = (slot: StateSlot): boolean =>
    slot.k === "const" && slot.c.op === "number" && isNanBits(slot.c.bits) && slot.c.bits !== CANONICAL_NAN;
  states.forEach((fs, i) => {
    if (fs.slots.some(constBad)) report("H20", "nanNotCanonical", { k: "frameState", state: i as FrameStateId });
  });
  func.virtualObjects.forEach((vo) => {
    if (vo.fields.some(constBad)) report("H20", "nanNotCanonical", { k: "func" });
  });
  const outerOf = new Set<FrameStateId>();
  states.forEach((fs, i) => {
    if (fs.id !== i) report("H1", "tableId", { k: "frameState", state: fs.id });
    if (fs.outer !== null) outerOf.add(fs.outer);
  });

  states.forEach((fs: FrameState, index) => {
    const self = index as FrameStateId;
    const where: Where = { k: "frameState", state: self };
    if (fs.outer !== null && !stateOk(fs.outer)) report("H11", "badState", where);
    const target = module.generic[fs.func];
    const rp = target?.resumePoints[fs.resume];
    if (rp === undefined) report("H11", "badResume", where);
    else if (rp.live.length !== fs.slots.length) report("H11", "slotCount", where);
    const virtualBad = (slot: StateSlot, seen: readonly number[]): boolean => {
      if (slot.k !== "virtual") return false;
      const vo = func.virtualObjects[slot.obj];
      if (vo === undefined || seen.includes(slot.obj)) return true;
      return vo.fields.some((f) => virtualBad(f, [...seen, slot.obj]));
    };
    if (fs.slots.some((s) => virtualBad(s, []))) report("H11", "badVirtual", where);
    const chain: FrameStateId[] = [self];
    let cur = fs.outer;
    let cyclic = false;
    while (cur !== null && stateOk(cur)) {
      if (chain.includes(cur)) {
        cyclic = true;
        break;
      }
      chain.push(cur);
      cur = states[cur]!.outer;
    }
    if (cyclic) report("H12", "outerCycle", where);
    else if (cur === null && states[chain[chain.length - 1]!]!.func !== func.id) report("H12", "outerFunc", where);
    const callResults = fs.slots.filter((s) => s.k === "callResult").length;
    if (outerOf.has(self) ? callResults !== 1 : callResults !== 0) report("H12", "callResultCount", where);
    if (outerOf.has(self) && rp !== undefined && target !== undefined) {
      const callInst = target.graph.blocks[rp.block]?.insts[rp.after - 1];
      if (callInst === undefined || !CALL_OPS.has(callInst.op.op)) report("H12", "outerResume", where);
    }
  });

  for (const use of stateUses) {
    if (!stateOk(use.state)) {
      report("H11", "badState", use.where);
      continue;
    }
    if (outerOf.has(use.state)) report("H12", "callResultCount", use.where);
    let cur: FrameStateId | null = use.state;
    const seen: FrameStateId[] = [];
    while (cur !== null && stateOk(cur) && !seen.includes(cur)) {
      seen.push(cur);
      const fs: FrameState = states[cur]!;
      for (const slot of fs.slots)
        for (const v of slotValues(slot, func)) {
          if (!defs.has(v)) report("H11", "slotUnavailable", use.where, [v]);
          else if (cfg.reachable[use.at.block] && !available(v, use.at)) report("H11", "slotUnavailable", use.where, [v]);
        }
      cur = fs.outer;
    }
  }

};

const keyStrings = (k: Key): readonly StringId[] => (k.k === "name" ? [k.s] : []);

export const hOpStrings = (op: HOp): readonly StringId[] => {
  switch (op.op) {
    case "string":
    case "bigint":
      return [op.s];
    case "regexp":
      return [op.pattern, op.flags];
    case "templateObject":
      return [...op.cooked.flatMap((c) => (c === null ? [] : [c])), ...op.raw];
    case "getProp":
    case "setProp":
    case "deleteProp":
    case "hasProp":
    case "defineProp":
    case "getSuper":
    case "setSuper":
      return keyStrings(op.key);
    case "copyDataProperties":
      return op.excluded.flatMap(keyStrings);
    case "checkInit":
    case "dynLookup":
    case "dynStore":
    case "dynThis":
    case "dynTypeof":
    case "dynDelete":
    case "globalLoad":
    case "globalStore":
      return [op.name];
    case "globalDeclare":
      return op.decls.map((d) => d.name);
    case "kill":
      return op.target.k === "prop" ? keyStrings(op.target.key) : op.target.k === "global" ? [op.target.name] : [];
    case "materialize":
      return op.obj.fields.flatMap(slotStrings);
    default:
      return [];
  }
};

const slotStrings = (s: StateSlot): readonly StringId[] => (s.k === "const" && s.c.op === "string" ? [s.c.s] : []);

export const verifyHirStrings = (module: HModule, strings: readonly string[]): readonly HirModuleDiagnostic[] => {
  const ok = (s: StringId): boolean => s >= 0 && s < strings.length;
  const check = (table: HirTable, rows: readonly (readonly StringId[])[]): HirModuleDiagnostic[] =>
    rows.flatMap((ids, index): HirModuleDiagnostic[] =>
      ids.every(ok) ? [] : [{ rule: "H21", why: "badString", at: { k: "module", table, index }, values: [] }],
    );
  return [
    ...check("files", module.files.map((f) => [f.path, f.package, f.version])),
    ...check("bindings", module.bindings.map((b) => [b.name])),
    ...check("shapes", module.shapes.map(shapeStrings)),
    ...check("icSites", module.icSites.map((ic) => (ic.key === null ? [] : propKeyStrings(ic.key)))),
    ...check("envLayouts", module.envLayouts.map((e) => e.slots.map((sl) => sl.name))),
    ...check("evalContracts", module.evalContracts.map(contractStrings)),
    ...check("assumptions", module.assumptions.map(assumptionStrings)),
    ...check("heapLocs", module.heapLocs.map(heapLocStrings)),
  ];
};

const STATIC_KINDS: ReadonlySet<string> = new Set(["let", "import"]);

export const verifyStaticWords = (module: HModule): readonly HirModuleDiagnostic[] => {
  const at = (table: "staticWords" | "bindings", index: number) => ({ k: "module", table, index }) as const;
  const wordRows = module.staticWords.flatMap((w: StaticWord, i): HirModuleDiagnostic[] => {
    const why = w.id !== i ? "tableId" : !MACHINE_TYPES.includes(w.ty) ? "badType" : !staticWordInitFits(w) ? "initRange" : null;
    return why === null ? [] : [{ rule: "H25", why, at: at("staticWords", i), values: [] }];
  });
  const bindingRows = module.bindings.flatMap((b, i): HirModuleDiagnostic[] => {
    if (b.home.k !== "static") return [];
    const why = module.staticWords[b.home.word] === undefined ? "badWord" : !STATIC_KINDS.has(b.kind) ? "staticKind" : null;
    return why === null ? [] : [{ rule: "H25", why, at: at("bindings", i), values: [] }];
  });
  return [...wordRows, ...bindingRows];
};

export const verifyHirModule = (module: HModule, ctx: VerifyContext): readonly HirDiagnostic[] => [
  ...verifyHirStrings(module, ctx.strings),
  ...verifyStaticWords(module),
  ...module.generic.flatMap((f) => verifyHir(module, f, ctx)),
  ...module.funcs.flatMap((f) => (f.stage === "speculated" ? verifyHir(module, f, ctx) : [])),
];
