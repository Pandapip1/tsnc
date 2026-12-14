import { intrinsicId, type Effects, type IntrinsicDef, type IntrinsicLowering, type MachineOrJs } from "./def.js";

type Row = Omit<IntrinsicDef, "id">;

const PURE: Effects = { throws: false, allocates: false, reads: false, writes: false };
const READS: Effects = { ...PURE, reads: true };
const COLLECTS: Effects = { ...PURE, reads: true, writes: true };

const I64: MachineOrJs = { k: "machine", m: "i64" };

const row = (name: string, params: readonly MachineOrJs[], result: MachineOrJs | null, effects: Effects, lower: IntrinsicLowering): Row => ({
  name,
  params,
  result,
  effects,
  lower,
});

const testIntrinsics: readonly Row[] = [
  row("liveCells", [], I64, READS, { k: "runtime", name: "liveCells" }),
  row("liveCellsAfterCollection", [], I64, COLLECTS, { k: "runtime", name: "liveCellsAfterCollection" }),
];

export const GROUPS = { testIntrinsics } as const;

export const withIds = (rows: readonly Row[]): readonly IntrinsicDef[] => rows.map((r, i) => ({ id: intrinsicId(i), ...r }));

export const INTRINSICS: readonly IntrinsicDef[] = withIds(Object.values(GROUPS).flat());

export type NameIndex = ReadonlyMap<string, IntrinsicDef>;

export const indexByName = (table: readonly IntrinsicDef[]): NameIndex =>
  table.reduce((index, def) => {
    if (index.has(def.name)) throw new Error(`duplicate intrinsic name ${def.name}`);
    return new Map([...index, [def.name, def]]);
  }, new Map<string, IntrinsicDef>());

export const INTRINSICS_BY_NAME: NameIndex = indexByName(INTRINSICS);
