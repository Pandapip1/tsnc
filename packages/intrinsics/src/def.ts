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

export type IntrinsicId = number & { readonly __brand: "IntrinsicId" };

export type MachineOrJs =
  | { readonly k: "machine"; readonly m: MachineType }
  | { readonly k: "js" }
  | { readonly k: "ref"; readonly kinds: readonly CellKind[] };

export type IntrinsicLowering =
  | { readonly k: "llvm"; readonly name: string }
  | { readonly k: "runtime"; readonly name: string }
  | { readonly k: "c"; readonly symbol: string };

export type Effects = {
  readonly throws: boolean;
  readonly allocates: boolean;
  readonly reads: boolean;
  readonly writes: boolean;
};

export type IntrinsicDef = {
  readonly id: IntrinsicId;
  readonly name: string;
  readonly params: readonly MachineOrJs[];
  readonly result: MachineOrJs | null;
  readonly effects: Effects;
  readonly lower: IntrinsicLowering;
};

export const intrinsicId = (n: number): IntrinsicId => n as IntrinsicId;
