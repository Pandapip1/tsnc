import ts from "typescript";

export type Goal = "script" | "module" | "commonjs";

export type Strictness = "strict" | "spec";

export type SourceKind = { readonly goal: Goal; readonly strictness: Strictness };

export type PackageType = "module" | "commonjs" | "none";

const extensionOf = (fileName: string): string => {
  const match = /\.[^./\\]+$/.exec(fileName);
  return match === null ? "" : match[0].toLowerCase();
};

const typeScriptExtensions: ReadonlySet<string> = new Set([".ts", ".tsx", ".mts", ".cts"]);

const isTopLevelAwait = (node: ts.Node): boolean => {
  if (ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node)) return false;
  if (ts.isAwaitExpression(node)) return true;
  if (ts.isForOfStatement(node) && node.awaitModifier !== undefined) return true;
  if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing) return true;
  return ts.forEachChild(node, isTopLevelAwait) === true;
};

const isImportMeta = (node: ts.Node): boolean =>
  (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword && node.name.text === "meta") ||
  ts.forEachChild(node, isImportMeta) === true;

const isModuleDeclaration = (statement: ts.Statement): boolean =>
  ((ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly !== true) ||
    (ts.isExportDeclaration(statement) && !statement.isTypeOnly) ||
    (ts.isExportAssignment(statement) && statement.isExportEquals !== true) ||
    (ts.canHaveModifiers(statement) && (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)));

export const hasModuleSyntax = (file: ts.SourceFile): boolean =>
  file.statements.some(isModuleDeclaration) || file.statements.some(isImportMeta) || file.statements.some(isTopLevelAwait);

export const sourceKindOf = (file: ts.SourceFile, packageType: PackageType): SourceKind => {
  const extension = extensionOf(file.fileName);
  const strictness: Strictness = typeScriptExtensions.has(extension) ? "strict" : "spec";
  if (extension === ".mjs" || extension === ".mts") return { goal: "module", strictness };
  if (extension === ".cjs" || extension === ".cts") return { goal: "commonjs", strictness };
  if (packageType === "module") return { goal: "module", strictness };
  if (packageType === "commonjs") return { goal: "commonjs", strictness };
  return { goal: hasModuleSyntax(file) ? "module" : "commonjs", strictness };
};
