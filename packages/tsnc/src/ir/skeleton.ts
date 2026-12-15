export type Brand<T, B extends string> = T & { readonly __brand: B };

export type FuncId = Brand<number, "FuncId">;
export type BlockId = Brand<number, "BlockId">;
export type ValueId = Brand<number, "ValueId">;
export type StringId = Brand<number, "StringId">;
export type ShapeId = Brand<number, "ShapeId">;
export type IcSiteId = Brand<number, "IcSiteId">;
export type FrameStateId = Brand<number, "FrameStateId">;
export type ResumeId = Brand<number, "ResumeId">;
export type ContractId = Brand<number, "ContractId">;
export type EnvLayoutId = Brand<number, "EnvLayoutId">;
export type PrivateNameId = Brand<number, "PrivateNameId">;
export type { IntrinsicId } from "tsnc-intrinsics/def";
export { intrinsicId } from "tsnc-intrinsics/def";
export type RuntimeFnId = Brand<number, "RuntimeFnId">;
export type FileId = Brand<number, "FileId">;
export type AssumptionId = Brand<number, "AssumptionId">;
export type HeapLocId = Brand<number, "HeapLocId">;
export type BindingId = Brand<number, "BindingId">;
export type LayoutId = Brand<number, "LayoutId">;
export type StaticCellId = Brand<number, "StaticCellId">;
export type StaticWordId = Brand<number, "StaticWordId">;

export const funcId = (n: number): FuncId => n as FuncId;
export const blockId = (n: number): BlockId => n as BlockId;
export const valueId = (n: number): ValueId => n as ValueId;
export const stringId = (n: number): StringId => n as StringId;
export const shapeId = (n: number): ShapeId => n as ShapeId;
export const icSiteId = (n: number): IcSiteId => n as IcSiteId;
export const frameStateId = (n: number): FrameStateId => n as FrameStateId;
export const resumeId = (n: number): ResumeId => n as ResumeId;
export const contractId = (n: number): ContractId => n as ContractId;
export const envLayoutId = (n: number): EnvLayoutId => n as EnvLayoutId;
export const privateNameId = (n: number): PrivateNameId => n as PrivateNameId;
export const runtimeFnId = (n: number): RuntimeFnId => n as RuntimeFnId;
export const fileId = (n: number): FileId => n as FileId;
export const assumptionId = (n: number): AssumptionId => n as AssumptionId;
export const heapLocId = (n: number): HeapLocId => n as HeapLocId;
export const bindingId = (n: number): BindingId => n as BindingId;
export const layoutId = (n: number): LayoutId => n as LayoutId;
export const staticCellId = (n: number): StaticCellId => n as StaticCellId;
export const staticWordId = (n: number): StaticWordId => n as StaticWordId;

export const intFits = (bits: number, v: bigint): boolean =>
  bits === 1 ? v === 0n || v === 1n : v >= -(1n << BigInt(bits - 1)) && v < 1n << BigInt(bits - 1);

export const canonicalFloat = (bits: 32 | 64, raw: bigint): boolean => {
  if (bits === 64) {
    const nan = (raw & 0x7ff0_0000_0000_0000n) === 0x7ff0_0000_0000_0000n && (raw & 0x000f_ffff_ffff_ffffn) !== 0n;
    return !nan || raw === 0x7ff8_0000_0000_0000n;
  }
  const nan = (raw & 0x7f80_0000n) === 0x7f80_0000n && (raw & 0x007f_ffffn) !== 0n;
  return !nan || raw === 0x7fc0_0000n;
};

export type Span = { readonly file: FileId; readonly start: number; readonly end: number };

export type Join = { readonly atBlock: unknown; readonly edge: unknown };

export type Graph<J extends Join, Inst, Term, BlockExtra> = {
  readonly blocks: readonly Block<J, Inst, Term, BlockExtra>[];
};

export type Block<J extends Join, Inst, Term, BlockExtra> = {
  readonly join: J["atBlock"];
  readonly insts: readonly Inst[];
  readonly term: Term;
  readonly extra: BlockExtra;
};

export type Phi<Ty> = {
  readonly id: ValueId;
  readonly ty: Ty;
  readonly incoming: readonly { readonly from: BlockId; readonly v: ValueId }[];
};

export type PhiJoin<Ty> = {
  readonly atBlock: readonly Phi<Ty>[];
  readonly edge: { readonly to: BlockId };
};

export type Param<Ty> = { readonly id: ValueId; readonly ty: Ty };

export type ArgJoin<Ty> = {
  readonly atBlock: readonly Param<Ty>[];
  readonly edge: { readonly to: BlockId; readonly args: readonly ValueId[] };
};

export type Cfg = {
  readonly succs: readonly (readonly BlockId[])[];
  readonly preds: readonly (readonly BlockId[])[];
  readonly rpo: readonly BlockId[];
  readonly reachable: readonly boolean[];
  readonly idom: readonly (BlockId | null)[];
  readonly rpoIndex: readonly number[];
};

export const cfgOf = (count: number, succsOf: (b: BlockId) => readonly BlockId[]): Cfg => {
  const succs = Array.from({ length: count }, (_, i) => succsOf(blockId(i)).filter((s) => s >= 0 && s < count));
  const preds = Array.from({ length: count }, (): BlockId[] => []);
  succs.forEach((ss, b) => ss.forEach((s) => preds[s]?.push(blockId(b))));
  const reachable = Array.from({ length: count }, () => false);
  const post: BlockId[] = [];
  if (count > 0) {
    const stack: { b: BlockId; next: number }[] = [{ b: blockId(0), next: 0 }];
    reachable[0] = true;
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const ss = succs[top.b]!;
      if (top.next < ss.length) {
        const s = ss[top.next]!;
        top.next += 1;
        if (!reachable[s]) {
          reachable[s] = true;
          stack.push({ b: s, next: 0 });
        }
      } else {
        post.push(top.b);
        stack.pop();
      }
    }
  }
  const rpo = post.reverse();
  const rpoIndex = Array.from({ length: count }, () => -1);
  rpo.forEach((b, i) => (rpoIndex[b] = i));
  const idom: (BlockId | null)[] = Array.from({ length: count }, () => null);
  if (count > 0) idom[0] = blockId(0);
  const intersect = (a: BlockId, b: BlockId): BlockId => {
    let x = a;
    let y = b;
    while (x !== y) {
      while (rpoIndex[x]! > rpoIndex[y]!) x = idom[x]!;
      while (rpoIndex[y]! > rpoIndex[x]!) y = idom[y]!;
    }
    return x;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const b of rpo) {
      if (b === 0) continue;
      const done = preds[b]!.filter((p) => reachable[p] && idom[p] !== null);
      const first = done[0];
      if (first === undefined) continue;
      const next = done.slice(1).reduce(intersect, first);
      if (idom[b] !== next) {
        idom[b] = next;
        changed = true;
      }
    }
  }
  return { succs, preds, rpo, reachable, idom: idom.map((d, i) => (i === 0 ? null : d)), rpoIndex };
};

export const dominates = (cfg: Cfg, a: BlockId, b: BlockId): boolean => {
  if (!cfg.reachable[a] || !cfg.reachable[b]) return false;
  let x: BlockId | null = b;
  while (x !== null) {
    if (x === a) return true;
    x = cfg.idom[x] ?? null;
  }
  return false;
};
