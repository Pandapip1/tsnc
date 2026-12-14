import {
  FARITH_BINARY_OPS,
  FCMP_OPS,
  FLOAT_BITS,
  IARITH_OPS,
  ICMP_OPS,
  INT_BITS,
  argIndex,
  intrinsicId,
  type ConvOp,
  type Effects,
  type FloatBits,
  type IntBits,
  type IntrinsicDef,
  type IntrinsicLowering,
  type LTypeTemplate,
  type MachineOrJs,
  type MachineType,
} from "./def.js";

type Row = Omit<IntrinsicDef, "id">;

const PURE: Effects = { throws: false, allocates: false, reads: false, writes: false };
const READS: Effects = { ...PURE, reads: true };
const WRITES: Effects = { ...PURE, writes: true };
const COLLECTS: Effects = { ...PURE, reads: true, writes: true };

const MEMORY_BITS = [8, 16, 32, 64] as const;

const m = (t: MachineType): MachineOrJs => ({ k: "machine", m: t });
const intType = (bits: IntBits): MachineType => `i${bits}`;
const floatType = (bits: FloatBits): MachineType => `f${bits}`;

const lTypeOf = (t: MachineType): LTypeTemplate => {
  switch (t) {
    case "i1":
      return { k: "int", bits: 1 };
    case "i8":
      return { k: "int", bits: 8 };
    case "i16":
      return { k: "int", bits: 16 };
    case "i32":
      return { k: "int", bits: 32 };
    case "i64":
      return { k: "int", bits: 64 };
    case "f32":
      return { k: "float", bits: 32 };
    case "f64":
      return { k: "float", bits: 64 };
    case "ptr":
      return { k: "raw" };
  }
};

const a0 = argIndex(0);
const a1 = argIndex(1);

const row = (name: string, params: readonly MachineType[], result: MachineType | null, effects: Effects, lower: IntrinsicLowering): Row => ({
  name,
  params: params.map(m),
  result: result === null ? null : m(result),
  effects,
  lower,
});

const intArith: readonly Row[] = IARITH_OPS.flatMap((o) =>
  INT_BITS.map((bits) => row(`${o}${bits}`, [intType(bits), intType(bits)], intType(bits), PURE, { k: "lop", template: { op: "iarith", o, a: a0, b: a1 } })),
);

const intCompare: readonly Row[] = ICMP_OPS.flatMap((o) =>
  INT_BITS.map((bits) => row(`${o}${bits}`, [intType(bits), intType(bits)], "i1", PURE, { k: "lop", template: { op: "icmp", o, a: a0, b: a1 } })),
);

const floatArith: readonly Row[] = [
  ...FARITH_BINARY_OPS.flatMap((o) =>
    FLOAT_BITS.map((bits) =>
      row(`f${o}${bits}`, [floatType(bits), floatType(bits)], floatType(bits), PURE, { k: "lop", template: { op: "farith", o, a: a0, b: a1 } }),
    ),
  ),
  ...FLOAT_BITS.map((bits) => row(`fneg${bits}`, [floatType(bits)], floatType(bits), PURE, { k: "lop", template: { op: "farith", o: "neg", a: a0, b: null } })),
];

const floatCompare: readonly Row[] = FCMP_OPS.flatMap((o) =>
  FLOAT_BITS.map((bits) => row(`f${o}${bits}`, [floatType(bits), floatType(bits)], "i1", PURE, { k: "lop", template: { op: "fcmp", o, a: a0, b: a1 } })),
);

const capital = (t: MachineType): string => t[0]!.toUpperCase() + t.slice(1);

const conv = (o: ConvOp, from: MachineType, to: MachineType): Row =>
  row(`${o}${capital(from)}To${capital(to)}`, [from], to, PURE, { k: "lop", template: { op: "conv", o, a: a0, to: lTypeOf(to) } });

const intPairs = (keep: (from: IntBits, to: IntBits) => boolean): readonly (readonly [IntBits, IntBits])[] =>
  INT_BITS.flatMap((from) => INT_BITS.filter((to) => keep(from, to)).map((to) => [from, to] as const));

const conversions: readonly Row[] = [
  ...intPairs((f, t) => f < t).map(([f, t]) => conv("zext", intType(f), intType(t))),
  ...intPairs((f, t) => f < t).map(([f, t]) => conv("sext", intType(f), intType(t))),
  ...intPairs((f, t) => f > t).map(([f, t]) => conv("trunc", intType(f), intType(t))),
  ...INT_BITS.flatMap((i) => FLOAT_BITS.map((f) => conv("sitofp", intType(i), floatType(f)))),
  ...INT_BITS.flatMap((i) => FLOAT_BITS.map((f) => conv("uitofp", intType(i), floatType(f)))),
  ...FLOAT_BITS.flatMap((f) => INT_BITS.map((i) => conv("fptosi", floatType(f), intType(i)))),
  conv("fpext", "f32", "f64"),
  conv("fptrunc", "f64", "f32"),
  conv("bitcast", "i32", "f32"),
  conv("bitcast", "f32", "i32"),
  conv("bitcast", "i64", "f64"),
  conv("bitcast", "f64", "i64"),
  conv("toInt32", "f64", "i32"),
];

const pointers: readonly Row[] = [conv("bitcast", "i64", "ptr"), conv("bitcast", "ptr", "i64")];

const memory: readonly Row[] = MEMORY_BITS.flatMap((bits) => [
  row(`load${bits}`, ["ptr"], intType(bits), READS, { k: "lop", template: { op: "loadRaw", ptr: a0, offset: 0, ty: lTypeOf(intType(bits)) } }),
  row(`store${bits}`, ["ptr", intType(bits)], null, WRITES, { k: "lop", template: { op: "storeRaw", ptr: a0, offset: 0, val: a1 } }),
]);

const testIntrinsics: readonly Row[] = [
  row("liveCells", [], "i64", READS, { k: "runtime", name: "liveCells" }),
  row("liveCellsAfterCollection", [], "i64", COLLECTS, { k: "runtime", name: "liveCellsAfterCollection" }),
];

export const GROUPS = {
  intArith,
  intCompare,
  floatArith,
  floatCompare,
  conversions,
  pointers,
  memory,
  testIntrinsics,
} as const;

export const withIds = (rows: readonly Row[]): readonly IntrinsicDef[] => rows.map((r, i) => ({ id: intrinsicId(i), ...r }));

export const INTRINSICS: readonly IntrinsicDef[] = withIds(Object.values(GROUPS).flat());

export type NameIndex = ReadonlyMap<string, IntrinsicDef>;

export const indexByName = (table: readonly IntrinsicDef[]): NameIndex => {
  const index = new Map(table.map((def) => [def.name, def] as const));
  const duplicate = table.find((def) => index.get(def.name) !== def);
  if (duplicate !== undefined) throw new Error(`duplicate intrinsic name ${duplicate.name}`);
  return index;
};

export const INTRINSICS_BY_NAME: NameIndex = indexByName(INTRINSICS);
