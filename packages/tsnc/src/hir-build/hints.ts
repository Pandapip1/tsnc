import ts from "typescript";
import type { HType, PrimKind } from "../ir/hir.js";
import { primSet } from "../ir/hir.js";

const isInt32 = (v: number): boolean => Number.isInteger(v) && v >= -(2 ** 31) && v < 2 ** 31 && !Object.is(v, -0);

const NUMBER: readonly PrimKind[] = ["int32", "double"];

const primsOf = (type: ts.Type): readonly PrimKind[] | null => {
  if (type.isUnion()) {
    const parts = type.types.map(primsOf);
    return parts.every((p): p is readonly PrimKind[] => p !== null) ? parts.flat() : null;
  }
  const f = type.flags;
  if (type.isNumberLiteral()) return isInt32(type.value) ? ["int32"] : NUMBER;
  if (f & ts.TypeFlags.Number) return NUMBER;
  if (f & (ts.TypeFlags.String | ts.TypeFlags.StringLiteral | ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping)) return ["string"];
  if (f & (ts.TypeFlags.Boolean | ts.TypeFlags.BooleanLiteral)) return ["boolean"];
  if (f & ts.TypeFlags.Undefined) return ["undefined"];
  if (f & ts.TypeFlags.Null) return ["null"];
  if (f & (ts.TypeFlags.BigInt | ts.TypeFlags.BigIntLiteral)) return ["bigint"];
  if (f & (ts.TypeFlags.ESSymbol | ts.TypeFlags.UniqueESSymbol)) return ["symbol"];
  return null;
};

export const hintOf = (checker: ts.TypeChecker, node: ts.Node): HType | null => {
  const prims = primsOf(checker.getTypeAtLocation(node));
  return prims === null || prims.length === 0 ? null : { k: "js", prims: primSet(prims), obj: null };
};
