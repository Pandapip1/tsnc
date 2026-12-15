export const MACHINE_TYPES = ["i1", "i8", "i16", "i32", "i64", "f32", "f64", "ptr"] as const;
export type MachineType = (typeof MACHINE_TYPES)[number];

export const CELL_KINDS = [
  "object",
  "array",
  "function",
  "boundFunction",
  "proxy",
  "arguments",
  "stringFlat8",
  "stringFlat16",
  "stringRope",
  "symbol",
  "bigint",
  "box",
  "env",
  "dynEnv",
  "generator",
  "asyncFunction",
  "promise",
  "iterRecord",
  "forInIter",
  "arrayBuffer",
  "typedArray",
  "regexp",
  "code",
  "shape",
] as const;
export type CellKind = (typeof CELL_KINDS)[number];

export const INT_BITS = [1, 8, 16, 32, 64] as const;
export type IntBits = (typeof INT_BITS)[number];
export const FLOAT_BITS = [32, 64] as const;
export type FloatBits = (typeof FLOAT_BITS)[number];

export const IARITH_OPS = ["add", "sub", "mul", "sdiv", "udiv", "srem", "urem", "and", "or", "xor", "shl", "ashr", "lshr"] as const;
export type IArithOp = (typeof IARITH_OPS)[number];
export const ICMP_OPS = ["eq", "ne", "slt", "sle", "sgt", "sge", "ult", "ule", "ugt", "uge"] as const;
export type ICmpOp = (typeof ICMP_OPS)[number];
export const FARITH_BINARY_OPS = ["add", "sub", "mul", "div", "rem"] as const;
export type FArithOp = (typeof FARITH_BINARY_OPS)[number] | "neg";
export const FCMP_OPS = ["oeq", "one", "olt", "ole", "ogt", "oge", "ueq", "une", "uno"] as const;
export type FCmpOp = (typeof FCMP_OPS)[number];
export type ConvOp = "zext" | "sext" | "trunc" | "sitofp" | "uitofp" | "fptosi" | "fpext" | "fptrunc" | "bitcast" | "toInt32" | "ptrToInt" | "intToPtr";
export const TAG_TESTS = ["int32", "double", "number", "cell", "undefined", "null", "undefinedOrNull", "bool"] as const;
export type TagTest = (typeof TAG_TESTS)[number];

export type IntrinsicId = number & { readonly __brand: "IntrinsicId" };
export type ArgIndex = number & { readonly __brand: "ArgIndex" };

export type MachineOrJs =
  | { readonly k: "machine"; readonly m: MachineType }
  | { readonly k: "js" }
  | { readonly k: "ref"; readonly kinds: readonly CellKind[] };

export type RcType = Extract<MachineOrJs, { readonly k: "js" } | { readonly k: "ref" }>;

export type ParamType = MachineOrJs | { readonly k: "owned"; readonly of: RcType };

export const paramType = (p: ParamType): MachineOrJs => (p.k === "owned" ? p.of : p);

export const paramConv = (p: ParamType): "owned" | "borrowed" => (p.k === "owned" ? "owned" : "borrowed");

export type LTypeTemplate =
  | { readonly k: "int"; readonly bits: IntBits }
  | { readonly k: "float"; readonly bits: FloatBits }
  | { readonly k: "raw" }
  | { readonly k: "ref"; readonly kinds: readonly CellKind[] };

export type LopTemplate =
  | { readonly op: "iarith"; readonly o: IArithOp; readonly a: ArgIndex; readonly b: ArgIndex }
  | { readonly op: "icmp"; readonly o: ICmpOp; readonly a: ArgIndex; readonly b: ArgIndex }
  | { readonly op: "farith"; readonly o: FArithOp; readonly a: ArgIndex; readonly b: ArgIndex | null }
  | { readonly op: "fcmp"; readonly o: FCmpOp; readonly a: ArgIndex; readonly b: ArgIndex }
  | { readonly op: "conv"; readonly o: ConvOp; readonly a: ArgIndex; readonly to: LTypeTemplate }
  | { readonly op: "loadRaw"; readonly ptr: ArgIndex; readonly offset: number; readonly ty: LTypeTemplate }
  | { readonly op: "storeRaw"; readonly ptr: ArgIndex; readonly offset: number; readonly val: ArgIndex }
  | { readonly op: "loadRawOwned"; readonly ptr: ArgIndex; readonly offset: number; readonly ty: LTypeTemplate }
  | { readonly op: "storeRawOwned"; readonly ptr: ArgIndex; readonly offset: number; readonly val: ArgIndex }
  | { readonly op: "boxInt32" | "boxF64" | "boxBool" | "boxRef" | "unboxInt32" | "unboxF64" | "unboxBool" | "loadShape"; readonly a: ArgIndex }
  | { readonly op: "unboxRef"; readonly a: ArgIndex; readonly kinds: readonly CellKind[] }
  | { readonly op: "tagTest"; readonly a: ArgIndex; readonly test: TagTest }
  | { readonly op: "kindTest"; readonly a: ArgIndex; readonly kinds: readonly CellKind[] };

export type IntrinsicLowering =
  | { readonly k: "lop"; readonly template: LopTemplate }
  | { readonly k: "llvm"; readonly name: string }
  | { readonly k: "runtime"; readonly name: string }
  | { readonly k: "c"; readonly symbol: string };

export type IntrinsicResult = MachineOrJs | { readonly k: "never" } | null;

export type Effects = {
  readonly throws: boolean;
  readonly callsJs: boolean;
  readonly allocates: boolean;
  readonly reads: boolean;
  readonly writes: boolean;
};

export type IntrinsicDef = {
  readonly id: IntrinsicId;
  readonly name: string;
  readonly params: readonly ParamType[];
  readonly result: IntrinsicResult;
  readonly effects: Effects;
  readonly lower: IntrinsicLowering;
};

export const argIndex = (n: number): ArgIndex => n as ArgIndex;
export const intrinsicId = (n: number): IntrinsicId => n as IntrinsicId;

export const NUMBER_TAG = 0xfffe_0000_0000_0000n;
export const DOUBLE_OFFSET = 1n << 49n;
export const OTHER_TAG = 0x2n;
export const BOOL_TAG = 0x4n;
export const UNDEFINED_TAG = 0x8n;
export const EMPTY_BITS = 0x0n;
export const NULL_BITS = OTHER_TAG;
export const FALSE_BITS = OTHER_TAG | BOOL_TAG;
export const TRUE_BITS = FALSE_BITS | 1n;
export const UNDEFINED_BITS = OTHER_TAG | UNDEFINED_TAG;
export const CANONICAL_NAN_BITS = 0x7ff8_0000_0000_0000n;
export const CANONICAL_NAN32_BITS = 0x7fc0_0000n;
export const SHAPE_KIND_OFFSET = 16n;
