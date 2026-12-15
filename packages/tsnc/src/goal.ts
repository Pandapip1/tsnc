import ts from "typescript";

export type Goal = ts.SourceFileGoal;

export type Strictness = "strict" | "spec";

export type SourceKind =
  | { readonly goal: "module" }
  | { readonly goal: "script" | "commonjs"; readonly strictness: Strictness };

export const sourceKind = (goal: Goal, strictness: Strictness): SourceKind =>
  goal === "module" ? { goal } : { goal, strictness };

const typeScriptExtension = /\.(ts|tsx|mts|cts)$/i;

export const commonjsWrapperNames: readonly string[] = ["exports", "require", "module", "__filename", "__dirname"];

export const strictnessOf = (fileName: string): Strictness => (typeScriptExtension.test(fileName) ? "strict" : "spec");

export const sourceKindOf = (file: ts.SourceFile): SourceKind => sourceKind(file.goal, strictnessOf(file.fileName));
