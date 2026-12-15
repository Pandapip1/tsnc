import type { Arg, BinOp, HOp0, Key, StringId, UnaryOp, ValueId } from "../ir/index.js";

export type RtArg =
  | { readonly k: "operand"; readonly v: ValueId }
  | { readonly k: "undefined" }
  | { readonly k: "number"; readonly n: number }
  | { readonly k: "i32"; readonly n: number }
  | { readonly k: "i1"; readonly b: boolean }
  | { readonly k: "string"; readonly s: StringId };

export type GenericLowering =
  | { readonly k: "runtime"; readonly name: string; readonly args: readonly RtArg[] }
  | { readonly k: "notYet"; readonly construct: string };

export const GENERIC_ARG_REGISTERS = 4;

const BINARY_NAMES: Readonly<Record<BinOp, string>> = {
  "+": "add",
  "-": "sub",
  "*": "mul",
  "/": "div",
  "%": "mod",
  "**": "pow",
  "<<": "shl",
  ">>": "sar",
  ">>>": "shr",
  "&": "and",
  "|": "or",
  "^": "xor",
  "==": "looseEq",
  "!=": "looseNe",
  "===": "strictEq",
  "!==": "strictNe",
  "<": "lt",
  "<=": "le",
  ">": "gt",
  ">=": "ge",
  instanceof: "instanceof",
};

const UNARY_NAMES: Readonly<Record<UnaryOp, string>> = {
  neg: "neg",
  plus: "plus",
  bitnot: "bitnot",
  not: "not",
  typeof: "typeof",
};

const rt = (name: string, args: readonly RtArg[]): GenericLowering => ({ k: "runtime", name: `rt_${name}`, args });
const notYet = (construct: string): GenericLowering => ({ k: "notYet", construct });
const operand = (v: ValueId): RtArg => ({ k: "operand", v });
const i1 = (b: boolean): RtArg => ({ k: "i1", b });
const string = (s: StringId): RtArg => ({ k: "string", s });

const keyArg = (key: Key): RtArg | string => {
  switch (key.k) {
    case "value":
      return operand(key.v);
    case "index":
      return { k: "number", n: key.i };
    case "name":
      return string(key.s);
    case "symbol":
      return "well-known symbol key";
  }
};

const withKey = (name: string, before: readonly RtArg[], key: Key, after: readonly RtArg[]): GenericLowering => {
  const k = keyArg(key);
  return typeof k === "string" ? notYet(k) : rt(name, [...before, k, ...after]);
};

const callArgs = (args: readonly Arg[]): readonly RtArg[] | string => {
  if (args.some((a) => a.spread)) return "spread arguments";
  if (args.length > GENERIC_ARG_REGISTERS) return "more than 4 call arguments";
  const regs = Array.from({ length: GENERIC_ARG_REGISTERS }, (_, i): RtArg => {
    const a = args[i];
    return a === undefined ? { k: "undefined" } : operand(a.v);
  });
  return [{ k: "i32", n: args.length }, ...regs, { k: "undefined" }];
};

export const genericLowering = (op: HOp0): GenericLowering | null => {
  switch (op.op) {
    case "unary":
      return rt(UNARY_NAMES[op.o], [operand(op.a)]);
    case "binary":
      return rt(BINARY_NAMES[op.o], [operand(op.a), operand(op.b)]);
    case "toNumeric":
    case "toNumber":
    case "toString":
    case "toPropertyKey":
    case "toObject":
    case "toBoolean":
    case "inc":
    case "dec":
      return rt(op.op, [operand(op.a)]);
    case "getProp":
    case "hasProp":
      return withKey(op.op, [operand(op.obj)], op.key, []);
    case "setProp":
      return withKey(op.op, [operand(op.obj)], op.key, [operand(op.val), i1(op.strict)]);
    case "deleteProp":
      return withKey(op.op, [operand(op.obj)], op.key, [i1(op.strict)]);
    case "globalLoad":
      return rt(op.op, [string(op.name), i1(op.typeofContext)]);
    case "globalStore":
      return rt(op.op, [string(op.name), operand(op.val), i1(op.strict)]);
    case "call": {
      const packed = callArgs(op.args);
      return typeof packed === "string" ? notYet(packed) : rt(op.op, [operand(op.callee), operand(op.thisArg), ...packed]);
    }
    default:
      return null;
  }
};
