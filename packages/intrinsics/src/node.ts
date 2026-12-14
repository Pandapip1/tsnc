import type { IntrinsicDef, MachineType } from "./def.js";
import { f32Bits, f64Bits } from "./memory.js";

export type NodeFn = (...args: readonly unknown[]) => unknown;

export type NodeEnv = {
  readonly runtime: ReadonlyMap<string, NodeFn>;
  readonly c: ReadonlyMap<string, NodeFn>;
  readonly llvm: ReadonlyMap<string, NodeFn>;
};

export const NODE_TEST_RUNTIME: ReadonlyMap<string, NodeFn> = new Map<string, NodeFn>([
  ["liveCells", () => 0n],
  ["liveCellsAfterCollection", () => 0n],
]);

type Scalar = { readonly k: "int"; readonly bits: number } | { readonly k: "float"; readonly bits: 32 | 64 } | { readonly k: "ptr" };

const scalarOf = (t: MachineType): Scalar => {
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
      return { k: "ptr" };
  }
};

const fail = (what: string): never => {
  throw new RangeError(what);
};

const toBits = (s: Scalar, v: unknown): bigint => {
  switch (s.k) {
    case "int": {
      const x = s.bits === 64 ? (typeof v === "bigint" ? v : fail(`i64 operand ${String(v)} is not a bigint`)) : typeof v === "number" && Number.isInteger(v) ? BigInt(v) : fail(`i${s.bits} operand ${String(v)} is not an integer number`);
      return BigInt.asIntN(s.bits, x) === x ? x : fail(`${x} is not a signed i${s.bits}`);
    }
    case "float":
      return typeof v === "number" ? (s.bits === 32 ? f32Bits(v) : f64Bits(v)) : fail(`f${s.bits} operand ${String(v)} is not a number`);
    case "ptr":
      return typeof v === "bigint" && BigInt.asUintN(64, v) === v ? v : fail(`ptr operand ${String(v)} is not an address`);
  }
};

const resolve = (table: ReadonlyMap<string, NodeFn>, kind: string, name: string): NodeFn => {
  const fn = table.get(name);
  if (fn === undefined) throw new Error(`no Node implementation for ${kind} ${name}`);
  return fn;
};

const checked = (def: IntrinsicDef, fn: NodeFn): NodeFn => (...args) => {
  if (args.length !== def.params.length) throw new TypeError(`${def.name} takes ${def.params.length} arguments, got ${args.length}`);
  def.params.forEach((p, i) => p.k === "machine" && toBits(scalarOf(p.m), args[i]));
  return fn(...args);
};

export const nodeFunction = (def: IntrinsicDef, env: NodeEnv): NodeFn => {
  switch (def.lower.k) {
    case "llvm":
      return checked(def, resolve(env.llvm, "LLVM intrinsic", def.lower.name));
    case "runtime":
      return checked(def, resolve(env.runtime, "runtime function", def.lower.name));
    case "c":
      return checked(def, resolve(env.c, "C function", def.lower.symbol));
  }
};

export const nodeIntrinsics = (table: readonly IntrinsicDef[], env: NodeEnv): ReadonlyMap<string, NodeFn> =>
  new Map(table.map((def) => [def.name, nodeFunction(def, env)]));
