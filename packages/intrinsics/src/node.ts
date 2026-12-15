import type { ConvOp, FCmpOp, IArithOp, ICmpOp, IntrinsicDef, LTypeTemplate, LopTemplate, MachineOrJs, MachineType, TagTest } from "./def.js";
import { RCWORD_OFFSET, type SimHeap } from "./heap.js";
import { CELL_ALIGN, MIN_CELL, PAGE_BYTES, bitsF32, bitsF64, f32Bits, f64Bits, type Bytes } from "./memory.js";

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

type Scalar =
  | { readonly k: "int"; readonly bits: number }
  | { readonly k: "float"; readonly bits: 32 | 64 }
  | { readonly k: "ptr" }
  | { readonly k: "js" }
  | { readonly k: "cell" };

const NUMBER_TAG = 0xfffe_0000_0000_0000n;
const DOUBLE_OFFSET = 1n << 49n;
const OTHER_TAG = 0x2n;
const BOOL_TAG = 0x4n;
const UNDEFINED_TAG = 0x8n;
const NOT_CELL_MASK = NUMBER_TAG | OTHER_TAG;
const CANONICAL_NAN = 0x7ff8_0000_0000_0000n;
const ADDRESS_LIMIT = 1n << 48n;
const WORD_LIMIT = 1n << 64n;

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

const scalarOfL = (t: LTypeTemplate): Scalar => {
  switch (t.k) {
    case "raw":
      return { k: "ptr" };
    case "ref":
      return { k: "cell" };
    case "int":
    case "float":
      return t;
  }
};

const repOf = (t: MachineOrJs): Scalar => {
  switch (t.k) {
    case "machine":
      return scalarOf(t.m);
    case "js":
      return { k: "js" };
    case "ref":
      return { k: "cell" };
  }
};

const repOfParam = (t: MachineOrJs | undefined): Scalar => {
  if (t === undefined) throw new TypeError("template names a missing operand");
  return repOf(t);
};

const fail = (what: string): never => {
  throw new RangeError(what);
};

const toBits = (s: Scalar, v: unknown): bigint => {
  switch (s.k) {
    case "int": {
      if (s.bits === 1) return v === 0 ? 0n : v === 1 ? -1n : fail(`i1 operand ${String(v)} is not 0 or 1`);
      const x = s.bits === 64 ? (typeof v === "bigint" ? v : fail(`i64 operand ${String(v)} is not a bigint`)) : typeof v === "number" && Number.isInteger(v) ? BigInt(v) : fail(`i${s.bits} operand ${String(v)} is not an integer number`);
      return BigInt.asIntN(s.bits, x) === x ? x : fail(`${x} is not a signed i${s.bits}`);
    }
    case "float":
      if (typeof v !== "number") return fail(`f${s.bits} operand ${String(v)} is not a number`);
      if (s.bits === 64) return f64Bits(v);
      return Object.is(Math.fround(v), v) ? f32Bits(v) : fail(`f32 operand ${v} is not a single-precision value`);
    case "ptr":
      return typeof v === "bigint" && BigInt.asUintN(64, v) === v ? v : fail(`ptr operand ${String(v)} is not an address`);
    case "js":
      return typeof v === "bigint" && v >= 0n && v < WORD_LIMIT ? v : fail(`js operand ${String(v)} is not a 64-bit word`);
    case "cell":
      return typeof v === "bigint" && v >= MIN_CELL && v < ADDRESS_LIMIT && v % CELL_ALIGN === 0n ? v : fail(`cell operand ${String(v)} is not a cell address`);
  }
};

const intIn = (bits: number, v: unknown): bigint => toBits({ k: "int", bits }, v);

const F32_SIGNIFICAND = 24n;

const integerToF32 = (x: bigint): number => {
  const a = x < 0n ? -x : x;
  const shift = BigInt(a.toString(2).length) - F32_SIGNIFICAND;
  if (shift <= 0n) return Math.fround(Number(x));
  const q = a >> shift;
  const rem = a - (q << shift);
  const half = 1n << (shift - 1n);
  const rounded = rem > half || (rem === half && (q & 1n) === 1n) ? q + 1n : q;
  const magnitude = Number(rounded) * 2 ** Number(shift);
  return x < 0n ? -magnitude : magnitude;
};

const integerToFloat = (bits: 32 | 64, x: bigint): number => (bits === 32 ? integerToF32(x) : Number(x));

const floatIn = (v: unknown): number => (typeof v === "number" ? v : fail(`float operand ${String(v)} is not a number`));

const intOut = (bits: number, x: bigint): number | bigint => {
  if (bits === 1) return Number(BigInt.asUintN(1, x));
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
    case "js":
    case "cell":
      return toBits(s, bits);
  }
};

const toUnsignedBits = (s: Scalar, v: unknown): bigint => (s.k === "int" ? BigInt.asUintN(s.bits, toBits(s, v)) : toBits(s, v));

const width = (s: Scalar): Bytes => {
  const bits = s.k === "int" || s.k === "float" ? s.bits : 64;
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

const i1 = (b: boolean): number => (b ? 1 : 0);

const tagTest = (test: TagTest, v: bigint): boolean => {
  switch (test) {
    case "int32":
      return v >= NUMBER_TAG;
    case "number":
      return (v & NUMBER_TAG) !== 0n;
    case "double":
      return (v & NUMBER_TAG) !== 0n && v < NUMBER_TAG;
    case "cell":
      return (v & NOT_CELL_MASK) === 0n && v !== 0n;
    case "undefined":
      return v === (OTHER_TAG | UNDEFINED_TAG);
    case "null":
      return v === OTHER_TAG;
    case "undefinedOrNull":
      return (v & ~UNDEFINED_TAG) === OTHER_TAG;
    case "bool":
      return (v & ~1n) === (OTHER_TAG | BOOL_TAG);
  }
};

const expect = (test: TagTest, v: bigint): bigint => (tagTest(test, v) ? v : fail(`0x${v.toString(16)} is not a boxed ${test}`));

const boxF64 = (d: number): bigint => (Number.isNaN(d) ? CANONICAL_NAN : f64Bits(d)) + DOUBLE_OFFSET;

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
      return to.k === "float" ? integerToFloat(to.bits, toBits(from, v)) : fail("sitofp to a non-float");
    case "uitofp":
      return from.k === "int" && to.k === "float" ? integerToFloat(to.bits, BigInt.asUintN(from.bits, toBits(from, v))) : fail("uitofp of a non-integer");
    case "fptosi":
      return to.k === "int" ? intOut(to.bits, toInteger(floatIn(v), to.bits)) : fail("fptosi to a non-integer");
    case "fpext":
      return floatIn(v);
    case "fptrunc":
      return Math.fround(floatIn(v));
    case "bitcast":
      return fromUnsignedBits(to, toUnsignedBits(from, v));
    case "ptrToInt":
      return from.k === "ptr" && to.k === "int" && to.bits === 64 ? intOut(64, toBits(from, v)) : fail("ptrToInt is from ptr to i64");
    case "intToPtr":
      return from.k === "int" && from.bits === 64 && to.k === "ptr" ? BigInt.asUintN(64, toBits(from, v)) : fail("intToPtr is from i64 to ptr");
    case "toInt32":
      return floatIn(v) | 0;
  }
};

const lop = (def: IntrinsicDef, t: LopTemplate, heap: SimHeap): NodeFn => {
  const param = (i: number): Scalar => repOfParam(def.params[i]);
  const result = (): Scalar => (def.result === null || def.result.k === "never" ? fail(`${def.name} has no value result`) : repOf(def.result));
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
    case "loadRawOwned": {
      const ty = scalarOfL(t.ty);
      const ptr = param(t.ptr);
      return (p) => {
        const cell = toBits(ty, heap.memory.load(toBits(ptr, p) + BigInt(t.offset), width(ty)));
        heap.retain(cell);
        return cell;
      };
    }
    case "storeRawOwned": {
      const ptr = param(t.ptr);
      const val = param(t.val);
      return (...args) => {
        heap.memory.store(toBits(ptr, args[t.ptr]) + BigInt(t.offset), width(val), toBits(val, args[t.val]));
      };
    }
    case "tagTest":
      return (v) => i1(tagTest(t.test, toBits({ k: "js" }, v)));
    case "boxInt32":
      return (i) => NUMBER_TAG | BigInt.asUintN(32, intIn(32, i));
    case "boxF64":
      return (d) => boxF64(floatIn(d));
    case "boxBool":
      return (b) => OTHER_TAG | BOOL_TAG | BigInt.asUintN(1, intIn(1, b));
    case "boxRef":
      return (c) => toBits({ k: "cell" }, c);
    case "unboxInt32":
      return (v) => Number(BigInt.asIntN(32, expect("int32", toBits({ k: "js" }, v))));
    case "unboxF64":
      return (v) => bitsF64(expect("double", toBits({ k: "js" }, v)) - DOUBLE_OFFSET);
    case "unboxBool":
      return (v) => Number(expect("bool", toBits({ k: "js" }, v)) & 1n);
    case "unboxRef":
      return (v) => expect("cell", toBits({ k: "js" }, v));
    case "loadShape":
      return (c) => heap.shape(toBits({ k: "cell" }, c));
    case "loadRcword":
      return (c) => intOut(64, heap.memory.load(toBits({ k: "cell" }, c) + RCWORD_OFFSET, 8));
    case "cellPage":
      return (c) => toBits({ k: "cell" }, c) & ~(PAGE_BYTES - 1n);
    case "cellKey":
      return (c) => intOut(64, toBits({ k: "cell" }, c));
    case "retireCell":
      return (c) => {
        const cell = toBits({ k: "cell" }, c);
        heap.retire(cell);
        return cell;
      };
    case "storeRcword":
      return (c, w) => {
        heap.memory.store(toBits({ k: "cell" }, c) + RCWORD_OFFSET, 8, BigInt.asUintN(64, intIn(64, w)));
      };
  }
};

const resolve = (table: ReadonlyMap<string, NodeFn>, kind: string, name: string): NodeFn => {
  const fn = table.get(name);
  if (fn === undefined) throw new Error(`no Node implementation for ${kind} ${name}`);
  return fn;
};

const checkResult = (def: IntrinsicDef, r: unknown): unknown => {
  const result = def.result;
  if (result === null) return r === undefined ? r : fail(`${def.name} returned ${String(r)} instead of nothing`);
  if (result.k === "never") return fail(`${def.name} returned, but it never returns`);
  toBits(repOf(result), r);
  return r;
};

const checked = (def: IntrinsicDef, fn: NodeFn): NodeFn => (...args) => {
  if (args.length !== def.params.length) throw new TypeError(`${def.name} takes ${def.params.length} arguments, got ${args.length}`);
  def.params.forEach((p, i) => toBits(repOf(p), args[i]));
  return checkResult(def, fn(...args));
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
