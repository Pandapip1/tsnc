import type { HBlock0, HTerm0, ResumePoint } from "../ir/hir.js";
import { internal } from "./internal.js";
import { effectsOf, operandUses } from "../ir/hirTypes.js";
import type { SigOf } from "../ir/hirTypes.js";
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

const sameSet = (a: ReadonlySet<ValueId>, b: ReadonlySet<ValueId>): boolean => a.size === b.size && [...a].every((v) => b.has(v));

export const resumePoints = (blocks: readonly HBlock0[], intrinsics: readonly IntrinsicDef[], sigOf: SigOf): readonly ResumePoint[] => {
  const succs = (b: BlockId): readonly BlockId[] => {
    const blk = blocks[b]!;
    return [...normalTargets(blk.term), ...suspendTargets(blk.term), ...(blk.extra.handler === null ? [] : [blk.extra.handler])];
  };
  const cfg = cfgOf(blocks.length, succs);
  const instUses = (b: number, i: number): readonly ValueId[] => operandUses(blocks[b]!.insts[i]!.op, intrinsics, sigOf).map((u) => u.v);
  const phiUsesFrom = (b: number): readonly ValueId[] =>
    succs(blockId(b)).flatMap((s) => blocks[s]!.join.flatMap((phi) => phi.incoming.filter((x) => x.from === b).map((x) => x.v)));
  const walk = (b: number, out: ReadonlySet<ValueId>, record: (after: number, live: ReadonlySet<ValueId>) => void): ReadonlySet<ValueId> => {
    const blk = blocks[b]!;
    const live = new Set([...out, ...termOperands(blk.term)]);
    record(blk.insts.length, live);
    for (let i = blk.insts.length - 1; i >= 0; i--) {
      const result = blk.insts[i]!.result;
      if (result !== null) live.delete(result);
      instUses(b, i).forEach((v) => live.add(v));
      record(i, live);
    }
    return live;
  };
  const liveIn = (b: number, out: ReadonlySet<ValueId>): ReadonlySet<ValueId> => {
    const phis = new Set(blocks[b]!.join.map((p) => p.id));
    return new Set([...walk(b, out, () => {})].filter((v) => !phis.has(v)));
  };
  const liveOutOf = (ins: readonly ReadonlySet<ValueId>[]) => (b: number): ReadonlySet<ValueId> =>
    new Set([...phiUsesFrom(b), ...succs(blockId(b)).flatMap((s) => [...ins[s]!])]);
  const solve = (ins: readonly ReadonlySet<ValueId>[]): readonly ReadonlySet<ValueId>[] => {
    const outOf = liveOutOf(ins);
    const next = blocks.map((_, b) => liveIn(b, outOf(b)));
    return next.every((set, b) => sameSet(set, ins[b]!)) ? ins : solve(next);
  };
  const ins = solve(blocks.map(() => new Set<ValueId>()));
  const outOf = liveOutOf(ins);
  const entered = new Set<number>(blocks.flatMap((blk) => [...suspendTargets(blk.term), ...(blk.extra.handler === null ? [] : [blk.extra.handler])]));
  const isStart = (b: number): boolean => b === 0 || entered.has(b) || cfg.preds[b]!.some((p) => dominates(cfg, blockId(b), p));
  const perBlock = blocks.map((blk, b) => [
    ...(isStart(b) ? [{ block: b, after: 0 }] : []),
    ...blk.insts.flatMap((inst, i) => {
      const e = effectsOf(inst.op, intrinsics);
      return e.callsJs || e.writes !== null ? [{ block: b, after: i + 1 }] : [];
    }),
  ]);
  const sites = perBlock.flat();
  const liveAt = perBlock.map((own, b) => {
    const wanted = new Set(own.map((x) => x.after));
    const found = new Map<number, readonly ValueId[]>();
    walk(b, outOf(b), (after, live) => {
      if (wanted.has(after)) found.set(after, [...live].sort((x, y) => x - y));
    });
    return found;
  });
  return sites.map(({ block, after }, i): ResumePoint => ({
    id: resumeId(i),
    block: blockId(block),
    after,
    live: liveAt[block]?.get(after) ?? internal(`no live set recorded at b${block}:${after}`),
  }));
};
