import ts from "typescript";
import type { HType, ObjFact, PrimKind } from "../ir/hir.js";
import { primSet } from "../ir/hir.js";

type Part = { readonly prims: readonly PrimKind[]; readonly obj: ObjFact | null };

const isInt32 = (v: number): boolean => Number.isInteger(v) && v >= -(2 ** 31) && v < 2 ** 31 && !Object.is(v, -0);

const prim = (...prims: readonly PrimKind[]): Part => ({ prims, obj: null });
const object = (obj: ObjFact): Part => ({ prims: [], obj });

const joinObj = (a: ObjFact | null, b: ObjFact | null): ObjFact | null => (a === null ? b : b === null || a.k === b.k ? a : { k: "anyObject" });

const partOf = (checker: ts.TypeChecker, type: ts.Type): Part | null => {
  if (type.isUnion()) {
    const parts = type.types.map((t) => partOf(checker, t));
    return parts.every((p): p is Part => p !== null)
      ? parts.reduce((a: Part, b) => ({ prims: [...a.prims, ...b.prims], obj: joinObj(a.obj, b.obj) }), { prims: [], obj: null })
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
  if (f & ts.TypeFlags.NonPrimitive) return object({ k: "anyObject" });
  if (f & ts.TypeFlags.Object) {
    if (checker.isArrayType(type) || checker.isTupleType(type)) return object({ k: "array" });
    return object(type.getCallSignatures().length > 0 ? { k: "callable" } : { k: "anyObject" });
  }
  return null;
};

export const hintOf = (checker: ts.TypeChecker, node: ts.Node): HType | null => {
  const part = partOf(checker, checker.getTypeAtLocation(node));
  return part === null || (part.prims.length === 0 && part.obj === null) ? null : { k: "js", prims: primSet(part.prims), obj: part.obj };
};
