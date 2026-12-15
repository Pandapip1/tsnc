import {
  CELL_KINDS,
  FARITH_BINARY_OPS,
  FCMP_OPS,
  FLOAT_BITS,
  IARITH_OPS,
  ICMP_OPS,
  INT_BITS,
  TAG_TESTS,
  argIndex,
  intrinsicId,
  type ConvOp,
  type Effects,
  type FloatBits,
  type IntBits,
  type IntrinsicDef,
  type CellKind,
  type IntrinsicLowering,
  type IntrinsicResult,
  type LTypeTemplate,
  type MachineOrJs,
  type MachineType,
  type ModulePath,
  type ModulePaths,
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

const rowOf = (name: string, params: readonly MachineOrJs[], result: IntrinsicResult, effects: Effects, lower: IntrinsicLowering): Row => ({
  name,
  params,
  result,
  effects,
  lower,
});

const row = (name: string, params: readonly MachineType[], result: MachineType | null, effects: Effects, lower: IntrinsicLowering): Row =>
  rowOf(name, params.map(m), result === null ? null : m(result), effects, lower);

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

const pointers: readonly Row[] = [conv("ptrToInt", "ptr", "i64"), conv("intToPtr", "i64", "ptr")];

const JS: MachineOrJs = { k: "js" };

const tagging: readonly Row[] = [
  ...TAG_TESTS.map((test) => rowOf(`is${test[0]!.toUpperCase()}${test.slice(1)}`, [JS], m("i1"), PURE, { k: "lop", template: { op: "tagTest", a: a0, test } })),
  rowOf("boxInt32", [m("i32")], JS, PURE, { k: "lop", template: { op: "boxInt32", a: a0 } }),
  rowOf("boxF64", [m("f64")], JS, PURE, { k: "lop", template: { op: "boxF64", a: a0 } }),
  rowOf("boxBool", [m("i1")], JS, PURE, { k: "lop", template: { op: "boxBool", a: a0 } }),
  rowOf("unboxInt32", [JS], m("i32"), PURE, { k: "lop", template: { op: "unboxInt32", a: a0 } }),
  rowOf("unboxF64", [JS], m("f64"), PURE, { k: "lop", template: { op: "unboxF64", a: a0 } }),
  rowOf("unboxBool", [JS], m("i1"), PURE, { k: "lop", template: { op: "unboxBool", a: a0 } }),
];

export const KIND_SETS = {
  String: ["stringFlat8", "stringFlat16", "stringRope"],
  StringFlat8: ["stringFlat8"],
  StringFlat16: ["stringFlat16"],
  StringRope: ["stringRope"],
  Object: ["object"],
  Shape: ["shape"],
  Cell: CELL_KINDS,
} as const satisfies Record<string, readonly CellKind[]>;

const refRows = ([set, kinds]: readonly [string, readonly CellKind[]]): readonly Row[] => {
  const ref: MachineOrJs = { k: "ref", kinds };
  return [
    rowOf(`boxRef${set}`, [ref], JS, PURE, { k: "lop", template: { op: "boxRef", a: a0 } }),
    rowOf(`unboxRef${set}`, [JS], ref, PURE, { k: "lop", template: { op: "unboxRef", a: a0, kinds } }),
    rowOf(`loadShape${set}`, [ref], m("ptr"), READS, { k: "lop", template: { op: "loadShape", a: a0 } }),
    rowOf(`loadRef${set}`, [m("ptr")], ref, READS, { k: "lop", template: { op: "loadRawOwned", ptr: a0, offset: 0, ty: { k: "ref", kinds } } }),
    rowOf(`storeRef${set}`, [m("ptr"), ref], null, WRITES, { k: "lop", template: { op: "storeRawOwned", ptr: a0, offset: 0, val: a1 } }),
    rowOf(`loadRcword${set}`, [ref], m("i64"), READS, { k: "lop", template: { op: "loadRcword", a: a0 } }),
    rowOf(`storeRcword${set}`, [ref, m("i64")], null, WRITES, { k: "lop", template: { op: "storeRcword", a: a0, val: a1 } }),
    rowOf(`cellPage${set}`, [ref], m("ptr"), PURE, { k: "lop", template: { op: "cellPage", a: a0 } }),
    rowOf(`cellKey${set}`, [ref], m("i64"), PURE, { k: "lop", template: { op: "cellKey", a: a0 } }),
    rowOf(`retireCell${set}`, [ref], m("ptr"), WRITES, { k: "lop", template: { op: "retireCell", a: a0 } }),
  ];
};

const references: readonly Row[] = Object.entries(KIND_SETS).flatMap(refRows);

const C_CALL: Effects = { ...PURE, reads: true, writes: true };

export const PAGE_TABLE_MODULE: ModulePath = { package: "tsnc-runtime", path: "src/pages.ts" };
const PAGE_TABLE_ONLY: ModulePaths = [PAGE_TABLE_MODULE];

const cRow = (symbol: string, params: readonly MachineType[], result: IntrinsicResult, restrictedTo?: ModulePaths): Row =>
  rowOf(symbol, params.map(m), result, C_CALL, restrictedTo === undefined ? { k: "c", symbol } : { k: "c", symbol, restrictedTo });

const cCalls: readonly Row[] = [
  cRow("tsm_pages_map", ["i64"], m("ptr"), PAGE_TABLE_ONLY),
  cRow("tsm_pages_unmap", ["ptr", "i64"], m("i32"), PAGE_TABLE_ONLY),
  cRow("tsm_init", ["i32", "ptr"], m("ptr")),
  cRow("tsm_loop_run", [], m("i32")),
  cRow("tsm_loop_close", [], m("i32")),
  cRow("tsm_write", ["i32", "ptr", "i64", "ptr"], m("i32")),
  cRow("tsm_exit", ["i32"], { k: "never" }),
];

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
  tagging,
  references,
  cCalls,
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
