import type { HBlock0, HTerm0, ResumePoint } from "../ir/hir.js";
import { effectsOf, operandUses } from "../ir/hirTypes.js";
import type { BlockId, ValueId } from "../ir/skeleton.js";
import { blockId, cfgOf, dominates, resumeId } from "../ir/skeleton.js";
import type { IntrinsicDef } from "../ir/tables.js";

const termOperands = (term: HTerm0): readonly ValueId[] => {
  switch (term.t) {
    case "jump":
    case "unreachable":
      return [];
    case "branch":
      return [term.cond];
    case "switch":
      return [term.on, ...term.cases.map((c) => c.lit)];
    case "return":
    case "throw":
    case "yield":
    case "await":
      return [term.v];
    case "tailCall":
      return [term.callee, term.thisArg, ...term.args.map((a) => a.v)];
  }
};

const normalTargets = (term: HTerm0): readonly BlockId[] => {
  switch (term.t) {
    case "jump":
      return [term.edge.to];
    case "branch":
      return [term.then.to, term.else.to];
    case "switch":
      return [...term.cases.map((c) => c.edge.to), term.dflt.to];
    case "return":
    case "throw":
    case "tailCall":
    case "unreachable":
    case "yield":
    case "await":
      return [];
  }
};

const suspendTargets = (term: HTerm0): readonly BlockId[] =>
  term.t === "yield" ? [term.next, term.ret, term.thr] : term.t === "await" ? [term.next, term.thr] : [];

const union = (a: ReadonlySet<ValueId>, b: Iterable<ValueId>): ReadonlySet<ValueId> => new Set([...a, ...b]);

const sameSet = (a: ReadonlySet<ValueId>, b: ReadonlySet<ValueId>): boolean => a.size === b.size && [...a].every((v) => b.has(v));

export const resumePoints = (blocks: readonly HBlock0[], intrinsics: readonly IntrinsicDef[]): readonly ResumePoint[] => {
  const succs = (b: BlockId): readonly BlockId[] => {
    const blk = blocks[b]!;
    return [...normalTargets(blk.term), ...suspendTargets(blk.term), ...(blk.extra.handler === null ? [] : [blk.extra.handler])];
  };
  const cfg = cfgOf(blocks.length, succs);
  const instUses = (b: number, i: number): readonly ValueId[] => operandUses(blocks[b]!.insts[i]!.op, intrinsics).map((u) => u.v);
  const phiUsesFrom = (b: number): readonly ValueId[] =>
    succs(blockId(b)).flatMap((s) => blocks[s]!.join.flatMap((phi) => phi.incoming.filter((x) => x.from === b).map((x) => x.v)));
  const liveBefore = (b: number, out: ReadonlySet<ValueId>, after: number): ReadonlySet<ValueId> => {
    const blk = blocks[b]!;
    const atEnd = union(out, termOperands(blk.term));
    return blk.insts.reduceRight((live: ReadonlySet<ValueId>, inst, i) => {
      if (i < after) return live;
      const killed = inst.result === null ? live : new Set([...live].filter((v) => v !== inst.result));
      return union(killed, instUses(b, i));
    }, atEnd);
  };
  const liveIn = (b: number, out: ReadonlySet<ValueId>): ReadonlySet<ValueId> => {
    const phis = new Set(blocks[b]!.join.map((p) => p.id));
    return new Set([...liveBefore(b, out, 0)].filter((v) => !phis.has(v)));
  };
  const liveOutOf = (ins: readonly ReadonlySet<ValueId>[]) => (b: number): ReadonlySet<ValueId> =>
    succs(blockId(b)).reduce((acc: ReadonlySet<ValueId>, s) => union(acc, ins[s]!), new Set(phiUsesFrom(b)));
  const solve = (ins: readonly ReadonlySet<ValueId>[]): readonly ReadonlySet<ValueId>[] => {
    const outOf = liveOutOf(ins);
    const next = blocks.map((_, b) => liveIn(b, outOf(b)));
    return next.every((s, b) => sameSet(s, ins[b]!)) ? ins : solve(next);
  };
  const ins = solve(blocks.map(() => new Set<ValueId>()));
  const outOf = liveOutOf(ins);
  const isStart = (b: number): boolean =>
    b === 0 ||
    blocks.some((blk) => blk.extra.handler === b || suspendTargets(blk.term).includes(blockId(b))) ||
    cfg.preds[b]!.some((p) => dominates(cfg, blockId(b), p));
  const sites = blocks.flatMap((blk, b) => [
    ...(isStart(b) ? [{ block: b, after: 0 }] : []),
    ...blk.insts.flatMap((inst, i) => {
      const e = effectsOf(inst.op, intrinsics);
      return e.callsJs || e.writes !== null ? [{ block: b, after: i + 1 }] : [];
    }),
  ]);
  return sites.map(({ block, after }, i): ResumePoint => ({
    id: resumeId(i),
    block: blockId(block),
    after,
    live: [...liveBefore(block, outOf(block), after)].sort((a, b) => a - b),
  }));
};
