import ts from "typescript";
import type { HType, ObjFact, PrimKind } from "../ir/hir.js";
import { PRIM_KINDS, primSet } from "../ir/hir.js";

type Part = { readonly prims: readonly PrimKind[]; readonly obj: ObjFact | null };

const isInt32 = (v: number): boolean => Number.isInteger(v) && v >= -(2 ** 31) && v < 2 ** 31 && !Object.is(v, -0);

const prim = (...prims: readonly PrimKind[]): Part => ({ prims, obj: null });
const object = (obj: ObjFact): Part => ({ prims: [], obj });

const ANY_OBJECT: ObjFact = { k: "anyObject" };

const PRIMITIVE_OR_OBJECT: Part = { prims: PRIM_KINDS.filter((k) => k !== "empty"), obj: ANY_OBJECT };

const primitiveTypes = (checker: ts.TypeChecker): readonly ts.Type[] => [
  checker.getNumberType(),
  checker.getStringType(),
  checker.getBooleanType(),
  checker.getBigIntType(),
  checker.getESSymbolType(),
  checker.getUndefinedType(),
  checker.getNullType(),
];

const holdsPrimitives = (checker: ts.TypeChecker, type: ts.Type): boolean => primitiveTypes(checker).some((p) => checker.isTypeAssignableTo(p, type));

export const joinObj = (a: ObjFact | null, b: ObjFact | null): ObjFact | null => {
  if (a === null) return b;
  if (b === null) return a;
  if (a.k === "shapes" && b.k === "shapes") return { k: "shapes", shapes: [...new Set([...a.shapes, ...b.shapes])].sort((x, y) => x - y) };
  if (a.k === "typedArray" && b.k === "typedArray") return a.elem === b.elem ? a : ANY_OBJECT;
  return a.k === b.k ? a : ANY_OBJECT;
};

const partOf = (checker: ts.TypeChecker, type: ts.Type): Part | null => {
  if (type.isUnion()) {
    const parts = type.types.map((t) => partOf(checker, t));
    return parts.every((p): p is Part => p !== null)
      ? { prims: parts.flatMap((p) => p.prims), obj: parts.reduce((o: ObjFact | null, p) => joinObj(o, p.obj), null) }
      : null;
  }
  const f = type.flags;
  if (type.isNumberLiteral()) return isInt32(type.value) ? prim("int32") : prim("int32", "double");
  if (f & ts.TypeFlags.Number) return prim("int32", "double");
  if (f & (ts.TypeFlags.String | ts.TypeFlags.StringLiteral | ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping)) return prim("string");
  if (f & (ts.TypeFlags.Boolean | ts.TypeFlags.BooleanLiteral)) return prim("boolean");
  if (f & ts.TypeFlags.Undefined) return prim("undefined");
  if (f & ts.TypeFlags.Null) return prim("null");
  if (f & (ts.TypeFlags.BigInt | ts.TypeFlags.BigIntLiteral)) return prim("bigint");
  if (f & (ts.TypeFlags.ESSymbol | ts.TypeFlags.UniqueESSymbol)) return prim("symbol");
  if (f & ts.TypeFlags.NonPrimitive) return object(ANY_OBJECT);
  if (f & ts.TypeFlags.Object) {
    if (checker.isArrayType(type) || checker.isTupleType(type)) return object({ k: "array" });
    if (type.getCallSignatures().length > 0) return object({ k: "callable" });
    return holdsPrimitives(checker, type) ? PRIMITIVE_OR_OBJECT : object(ANY_OBJECT);
  }
  return null;
};

export const hintOf = (checker: ts.TypeChecker, node: ts.Node): HType | null => {
  const part = partOf(checker, checker.getTypeAtLocation(node));
  return part === null || (part.prims.length === 0 && part.obj === null) ? null : { k: "js", prims: primSet(part.prims), obj: part.obj };
};
