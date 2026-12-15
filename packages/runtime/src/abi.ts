import { CELL_KINDS, type Effects, type MachineOrJs, type MachineType, type ParamType, type RcType } from "tsnc-intrinsics/def";

export type AbiRow = {
  readonly params: readonly ParamType[];
  readonly result: MachineOrJs | null;
  readonly effects: Effects;
};

const NONE: Effects = { throws: false, callsJs: false, allocates: false, reads: false, writes: false };
const READS: Effects = { ...NONE, reads: true };
const WRITES: Effects = { ...NONE, reads: true, writes: true };
const ALLOCATES: Effects = { ...NONE, allocates: true };

const m = (t: MachineType): MachineOrJs => ({ k: "machine", m: t });
const CELL: RcType = { k: "ref", kinds: CELL_KINDS };
const JS: RcType = { k: "js" };
const owned = (of: RcType): ParamType => ({ k: "owned", of });

export const RUNTIME_ABI = {
  rt_alloc: { params: [m("i64"), m("ptr"), m("i32")], result: CELL, effects: ALLOCATES },
  rt_releaseReuse: { params: [owned(CELL), m("i64")], result: m("ptr"), effects: WRITES },
  rt_free: { params: [owned(CELL)], result: null, effects: WRITES },
  rt_orcBuffer: { params: [CELL], result: null, effects: WRITES },
  rt_rcOverflowInc: { params: [CELL], result: null, effects: WRITES },
  rt_rcOverflowDec: { params: [CELL], result: m("i1"), effects: WRITES },
  rt_barrier: { params: [JS, JS], result: null, effects: WRITES },
  liveCells: { params: [], result: m("i64"), effects: READS },
  liveCellsAfterCollection: { params: [], result: m("i64"), effects: WRITES },
} as const satisfies Readonly<Record<string, AbiRow>>;

export type RuntimeFnName = keyof typeof RUNTIME_ABI;

export const RUNTIME_ROWS: ReadonlyMap<string, AbiRow> = new Map(Object.entries(RUNTIME_ABI));
