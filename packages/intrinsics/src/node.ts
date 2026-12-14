import type { ConvOp, FCmpOp, IArithOp, ICmpOp, IntrinsicDef, LTypeTemplate, LopTemplate, MachineOrJs, MachineType } from "./def.js";
import type { SimHeap } from "./heap.js";
import { bitsF32, bitsF64, f32Bits, f64Bits, type Bytes } from "./memory.js";

export type NodeFn = (...args: readonly unknown[]) => unknown;

export type NodeEnv = {
  readonly heap: SimHeap;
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

const scalarOfL = (t: LTypeTemplate): Scalar => (t.k === "raw" ? { k: "ptr" } : t);

const machineOf = (t: MachineOrJs | undefined): Scalar => {
  if (t === undefined || t.k !== "machine") throw new TypeError("operand is not a machine value");
  return scalarOf(t.m);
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

const intIn = (bits: number, v: unknown): bigint => toBits({ k: "int", bits }, v);

const floatIn = (v: unknown): number => (typeof v === "number" ? v : fail(`float operand ${String(v)} is not a number`));

const intOut = (bits: number, x: bigint): number | bigint => {
  const w = BigInt.asIntN(bits, x);
  return bits === 64 ? w : Number(w);
};

const floatOut = (bits: 32 | 64, x: number): number => (bits === 32 ? Math.fround(x) : x);

const fromUnsignedBits = (s: Scalar, bits: bigint): unknown => {
  switch (s.k) {
    case "int":
      return intOut(s.bits, bits);
    case "float":
      return s.bits === 32 ? bitsF32(bits) : bitsF64(bits);
    case "ptr":
      return bits;
  }
};

const toUnsignedBits = (s: Scalar, v: unknown): bigint => (s.k === "int" ? BigInt.asUintN(s.bits, toBits(s, v)) : toBits(s, v));

const width = (s: Scalar): Bytes => {
  const bits = s.k === "ptr" ? 64 : s.bits;
  switch (bits) {
    case 8:
      return 1;
    case 16:
      return 2;
    case 32:
      return 4;
    case 64:
      return 8;
    default:
      return fail(`no memory access of ${bits} bits`);
  }
};

const iarith = (o: IArithOp, bits: number, a: bigint, b: bigint): bigint => {
  const u = (x: bigint): bigint => BigInt.asUintN(bits, x);
  const amount = (): bigint => (u(b) < BigInt(bits) ? u(b) : fail(`shift by ${u(b)} of an i${bits}`));
  const divisor = (x: bigint): bigint => (x === 0n ? fail("division by zero") : x);
  switch (o) {
    case "add":
      return a + b;
    case "sub":
      return a - b;
    case "mul":
      return a * b;
    case "sdiv":
      return a === -(1n << BigInt(bits - 1)) && b === -1n ? fail("signed division overflow") : a / divisor(b);
    case "udiv":
      return u(a) / divisor(u(b));
    case "srem":
      return a === -(1n << BigInt(bits - 1)) && b === -1n ? fail("signed remainder overflow") : a % divisor(b);
    case "urem":
      return u(a) % divisor(u(b));
    case "and":
      return a & b;
    case "or":
      return a | b;
    case "xor":
      return a ^ b;
    case "shl":
      return a << amount();
    case "ashr":
      return a >> amount();
    case "lshr":
      return u(a) >> amount();
  }
};

const icmp = (o: ICmpOp, bits: number, a: bigint, b: bigint): boolean => {
  const ua = BigInt.asUintN(bits, a);
  const ub = BigInt.asUintN(bits, b);
  switch (o) {
    case "eq":
      return a === b;
    case "ne":
      return a !== b;
    case "slt":
      return a < b;
    case "sle":
      return a <= b;
    case "sgt":
      return a > b;
    case "sge":
      return a >= b;
    case "ult":
      return ua < ub;
    case "ule":
      return ua <= ub;
    case "ugt":
      return ua > ub;
    case "uge":
      return ua >= ub;
  }
};

const fcmp = (o: FCmpOp, a: number, b: number): boolean => {
  const unordered = Number.isNaN(a) || Number.isNaN(b);
  switch (o) {
    case "oeq":
      return !unordered && a === b;
    case "one":
      return !unordered && a !== b;
    case "olt":
      return !unordered && a < b;
    case "ole":
      return !unordered && a <= b;
    case "ogt":
      return !unordered && a > b;
    case "oge":
      return !unordered && a >= b;
    case "ueq":
      return unordered || a === b;
    case "une":
      return unordered || a !== b;
    case "uno":
      return unordered;
  }
};

const i1 = (b: boolean): number => (b ? -1 : 0);

const toInteger = (x: number, bits: number): bigint => {
  if (!Number.isFinite(x)) return fail(`fptosi of ${x}`);
  const t = BigInt(Math.trunc(x));
  return BigInt.asIntN(bits, t) === t ? t : fail(`fptosi of ${x} overflows i${bits}`);
};

const conv = (o: ConvOp, from: Scalar, to: Scalar, v: unknown): unknown => {
  switch (o) {
    case "zext":
      return from.k === "int" && to.k === "int" ? intOut(to.bits, BigInt.asUintN(from.bits, toBits(from, v))) : fail("zext of a non-integer");
    case "sext":
    case "trunc":
      return to.k === "int" ? intOut(to.bits, toBits(from, v)) : fail(`${o} to a non-integer`);
    case "sitofp":
      return to.k === "float" ? floatOut(to.bits, Number(toBits(from, v))) : fail("sitofp to a non-float");
    case "uitofp":
      return from.k === "int" && to.k === "float" ? floatOut(to.bits, Number(BigInt.asUintN(from.bits, toBits(from, v)))) : fail("uitofp of a non-integer");
    case "fptosi":
      return to.k === "int" ? intOut(to.bits, toInteger(floatIn(v), to.bits)) : fail("fptosi to a non-integer");
    case "fpext":
      return floatIn(v);
    case "fptrunc":
      return Math.fround(floatIn(v));
    case "bitcast":
      return fromUnsignedBits(to, toUnsignedBits(from, v));
    case "toInt32":
      return floatIn(v) | 0;
  }
};

const lop = (def: IntrinsicDef, t: LopTemplate, heap: SimHeap): NodeFn => {
  const param = (i: number): Scalar => machineOf(def.params[i]);
  const result = (): Scalar => machineOf(def.result ?? undefined);
  switch (t.op) {
    case "iarith": {
      const r = result();
      const bits = r.k === "int" ? r.bits : fail("iarith result is not an integer");
      return (a, b) => intOut(bits, iarith(t.o, bits, intIn(bits, a), intIn(bits, b)));
    }
    case "icmp": {
      const s = param(t.a);
      const bits = s.k === "int" ? s.bits : fail("icmp operand is not an integer");
      return (a, b) => i1(icmp(t.o, bits, intIn(bits, a), intIn(bits, b)));
    }
    case "farith": {
      const r = result();
      const bits = r.k === "float" ? r.bits : fail("farith result is not a float");
      const o = t.o;
      return (a, b) => {
        const x = floatIn(a);
        if (o === "neg") return floatOut(bits, -x);
        const y = floatIn(b);
        switch (o) {
          case "add":
            return floatOut(bits, x + y);
          case "sub":
            return floatOut(bits, x - y);
          case "mul":
            return floatOut(bits, x * y);
          case "div":
            return floatOut(bits, x / y);
          case "rem":
            return floatOut(bits, x % y);
        }
      };
    }
    case "fcmp":
      return (a, b) => i1(fcmp(t.o, floatIn(a), floatIn(b)));
    case "conv": {
      const from = param(t.a);
      const to = scalarOfL(t.to);
      return (a) => conv(t.o, from, to, a);
    }
    case "loadRaw": {
      const ty = scalarOfL(t.ty);
      const ptr = param(t.ptr);
      return (p) => fromUnsignedBits(ty, heap.memory.load(toBits(ptr, p) + BigInt(t.offset), width(ty)));
    }
    case "storeRaw": {
      const ptr = param(t.ptr);
      const val = param(t.val);
      return (...args) => {
        heap.memory.store(toBits(ptr, args[t.ptr]) + BigInt(t.offset), width(val), toUnsignedBits(val, args[t.val]));
      };
    }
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
    case "lop":
      return checked(def, lop(def, def.lower.template, env.heap));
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
