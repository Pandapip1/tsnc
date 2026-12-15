import type ts from "typescript";
import type { Diagnostic } from "../diagnostic.js";
import type { HModule } from "../ir/hir.js";
import type { IntrinsicDef } from "../ir/tables.js";
import type { WithStrings } from "../ir/text.js";
import { ok, type Result } from "../result.js";
import { convertModule, type HirSource } from "./convert.js";
import { lowerModule } from "./lower.js";

export type { Goal, HirSource, SourceKind, Strictness } from "./convert.js";
export { INTRINSICS_MODULE } from "./convert.js";

export const buildHir = (
  sources: readonly HirSource[],
  checker: ts.TypeChecker,
  intrinsics: readonly IntrinsicDef[],
): Result<WithStrings<HModule>, readonly Diagnostic[]> => {
  const syntax = convertModule(sources, checker, intrinsics);
  return syntax.kind === "ok" ? ok(lowerModule(syntax.value, intrinsics)) : syntax;
};
