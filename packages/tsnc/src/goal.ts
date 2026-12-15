import ts from "typescript";

export type Goal = "script" | "module" | "commonjs";

export type Strictness = "strict" | "spec";

export type SourceKind =
  | { readonly goal: "module" }
  | { readonly goal: "script" | "commonjs"; readonly strictness: Strictness };

export const sourceKind = (goal: Goal, strictness: Strictness): SourceKind =>
  goal === "module" ? { goal } : { goal, strictness };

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

export const commonjsWrapperNames: readonly string[] = ["exports", "require", "module", "__filename", "__dirname"];

const lexicalNames = (statement: ts.Statement): readonly string[] => {
  if (ts.isClassDeclaration(statement)) return statement.name === undefined ? [] : [statement.name.text];
  if (!ts.isVariableStatement(statement) || (statement.declarationList.flags & ts.NodeFlags.BlockScoped) === 0) return [];
  const names = (name: ts.BindingName): readonly string[] =>
    ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : names(element.name)));
  return statement.declarationList.declarations.flatMap((declaration) => names(declaration.name));
};

const redeclaresWrapperName = (statement: ts.Statement): boolean =>
  lexicalNames(statement).some((name) => commonjsWrapperNames.includes(name));

export const hasModuleSyntax = (file: ts.SourceFile): boolean =>
  file.statements.some(isModuleDeclaration) ||
  file.statements.some(isImportMeta) ||
  file.statements.some(isTopLevelAwait) ||
  file.statements.some(redeclaresWrapperName);

export const strictnessOf = (fileName: string): Strictness => (typeScriptExtensions.has(extensionOf(fileName)) ? "strict" : "spec");

export const sourceKindOf = (file: ts.SourceFile, packageType: PackageType): SourceKind => {
  const extension = extensionOf(file.fileName);
  const strictness = strictnessOf(file.fileName);
  if (extension === ".mjs" || extension === ".mts") return { goal: "module" };
  if (extension === ".cjs" || extension === ".cts") return { goal: "commonjs", strictness };
  if (packageType === "module") return { goal: "module" };
  if (packageType === "commonjs") return { goal: "commonjs", strictness };
  return hasModuleSyntax(file) ? { goal: "module" } : { goal: "commonjs", strictness };
};
