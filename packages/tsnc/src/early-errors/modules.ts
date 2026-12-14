import ts from "typescript";
import { isReservedWord, isStrictReservedWord } from "./expressions.js";
import {
  boundNames,
  hasModifier,
  importBoundNames,
  duplicates,
  isTypeScriptOnly,
  isUsingList,
  lexicallyDeclaredNames,
  typeScriptDeclaredNames,
  varDeclaredNames,
} from "./semantics.js";
import { scopeErrors } from "./statements.js";
import { clause, error, type Context, type EarlyError } from "./types.js";

const scripts = clause("sec-scripts-static-semantics-early-errors", "Scripts: Early Errors");
const modules = clause("sec-module-semantics-static-semantics-early-errors", "Module Semantics: Early Errors");
const moduleGrammar = clause("sec-modules", "Modules");
const imports = clause("sec-imports-static-semantics-early-errors", "Imports: Early Errors");
const importGrammar = clause("sec-imports", "Imports");
const functionDefinitions = clause("sec-function-definitions-static-semantics-early-errors", "Function Definitions: Early Errors");
const exports = clause("sec-exports-static-semantics-early-errors", "Exports: Early Errors");

type Exported = { readonly name: string; readonly node: ts.Node };

const moduleExportNameValue = (name: ts.ModuleExportName): string => name.text;

const exportedNames = (statement: ts.Statement): readonly Exported[] => {
  if (isTypeScriptOnly(statement)) return [];
  if (ts.isExportAssignment(statement)) return [{ name: "default", node: statement }];
  if (ts.isExportDeclaration(statement)) {
    const clause = statement.exportClause;
    if (clause === undefined) return [];
    if (ts.isNamespaceExport(clause)) return [{ name: moduleExportNameValue(clause.name), node: clause.name }];
    return clause.elements.filter((element) => !element.isTypeOnly).map((element) => ({ name: moduleExportNameValue(element.name), node: element.name }));
  }
  if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) return [];
  if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) return [{ name: "default", node: statement }];
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((declaration) => boundNames(declaration.name)).map((binding) => ({ name: binding.name, node: binding.node }));
  }
  if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name !== undefined) {
    return [{ name: statement.name.text, node: statement.name }];
  }
  return [];
};

const isWellFormed = (text: string): boolean => text.isWellFormed();

const moduleExportNameErrors = (name: ts.ModuleExportName | undefined, ctx: Context): readonly EarlyError[] =>
  name !== undefined && ts.isStringLiteral(name) && !isWellFormed(name.text)
    ? [error(modules, ctx.file, name, "a string export name must be well-formed Unicode")]
    : [];

const localExportErrors = (statement: ts.ExportDeclaration, declared: ReadonlySet<string>, ctx: Context): readonly EarlyError[] => {
  const clause = statement.exportClause;
  if (statement.moduleSpecifier !== undefined || clause === undefined || !ts.isNamedExports(clause)) return [];
  return clause.elements
    .filter((element) => !element.isTypeOnly)
    .flatMap((element): readonly EarlyError[] => {
      const local = element.propertyName ?? element.name;
      if (ts.isStringLiteral(local)) return [error(exports, ctx.file, local, "a local export must name a binding, not a string")];
      const name = local.text;
      if (isReservedWord(name) || isStrictReservedWord(name)) {
        return [error(exports, ctx.file, local, `'${name}' is a reserved word and cannot be exported as a local binding`)];
      }
      return declared.has(name) ? [] : [error(modules, ctx.file, local, `exported binding '${name}' is not declared in the module`)];
    });
};

const attributeKey = (attribute: ts.ImportAttribute): string => attribute.name.text;

const attributeErrors = (attributes: ts.ImportAttributes | undefined, ctx: Context): readonly EarlyError[] => {
  if (attributes === undefined) return [];
  const seen = new Set<string>();
  return attributes.elements.flatMap((attribute): readonly EarlyError[] => {
    const key = attributeKey(attribute);
    const repeated = seen.has(key);
    seen.add(key);
    return repeated ? [error(imports, ctx.file, attribute, `import attribute '${key}' is given more than once`)] : [];
  });
};

const importDeclarationErrors = (statement: ts.ImportDeclaration, ctx: Context): readonly EarlyError[] => {
  const clause = statement.importClause;
  const phase = clause?.phaseModifier !== undefined
    ? [error(importGrammar, ctx.file, statement, "import phase modifiers are not part of ECMAScript")]
    : [];
  const named = clause?.namedBindings;
  const nameErrors = named !== undefined && ts.isNamedImports(named) ? named.elements.flatMap((element) => moduleExportNameErrors(element.propertyName, ctx)) : [];
  return [
    ...phase,
    ...duplicates(importBoundNames(statement)).map((binding) => error(imports, ctx.file, binding.node, `'${binding.name}' is imported more than once`)),
    ...attributeErrors(statement.attributes, ctx),
    ...nameErrors,
  ];
};

const exportDeclarationErrors = (statement: ts.ExportDeclaration, ctx: Context): readonly EarlyError[] => {
  const clause = statement.exportClause;
  const names = clause === undefined ? [] : ts.isNamespaceExport(clause) ? moduleExportNameErrors(clause.name, ctx) : clause.elements.flatMap((element) => [
    ...moduleExportNameErrors(element.name, ctx),
    ...moduleExportNameErrors(element.propertyName, ctx),
  ]);
  return [...names, ...attributeErrors(statement.attributes, ctx)];
};

const isModuleItem = (node: ts.Node): boolean =>
  !isTypeScriptOnly(node) &&
  (ts.isImportDeclaration(node) ||
    ts.isExportDeclaration(node) ||
    ts.isExportAssignment(node) ||
    (ts.isStatement(node) && hasModifier(node, ts.SyntaxKind.ExportKeyword)));

export const placementErrors = (node: ts.Node, ctx: Context): readonly EarlyError[] => {
  if (!isModuleItem(node)) return [];
  if (ts.isModuleBlock(node.parent)) return [];
  if (ts.isSourceFile(node.parent) && ctx.goal === "module") return [];
  return [error(moduleGrammar, ctx.file, node, "import and export declarations are only allowed at the top level of a module")];
};

const scriptErrors = (file: ts.SourceFile, ctx: Context): readonly EarlyError[] => [
  ...scopeErrors(file.statements, "top", scripts, ctx),
  ...file.statements
    .filter((statement) => ts.isVariableStatement(statement) && isUsingList(statement.declarationList))
    .map((statement) => error(scripts, ctx.file, statement, "a using declaration cannot appear at the top level of a script")),
];

const moduleErrors = (file: ts.SourceFile, ctx: Context): readonly EarlyError[] => {
  const statements = file.statements;
  const exported = statements.flatMap(exportedNames);
  const seen = new Set<string>();
  const exportDuplicates = exported.filter((entry) => {
    const repeated = seen.has(entry.name);
    seen.add(entry.name);
    return repeated;
  });
  const declared = new Set([
    ...varDeclaredNames(statements, "module").map((binding) => binding.name),
    ...lexicallyDeclaredNames(statements, "module").map((binding) => binding.name),
    ...typeScriptDeclaredNames(statements),
  ]);
  return [
    ...scopeErrors(statements, "module", modules, ctx),
    ...exportDuplicates.map((entry) => error(modules, ctx.file, entry.node, `'${entry.name}' is exported more than once`)),
    ...statements.flatMap((statement): readonly EarlyError[] => {
      if (isTypeScriptOnly(statement)) return [];
      if (ts.isImportDeclaration(statement)) return importDeclarationErrors(statement, ctx);
      if (ts.isExportDeclaration(statement)) return [...localExportErrors(statement, declared, ctx), ...exportDeclarationErrors(statement, ctx)];
      return [];
    }),
  ];
};

const commonjsParameters: readonly string[] = ["exports", "require", "module", "__filename", "__dirname"];

const commonjsErrors = (file: ts.SourceFile, ctx: Context): readonly EarlyError[] => [
  ...scopeErrors(file.statements, "top", functionDefinitions, ctx),
  ...lexicallyDeclaredNames(file.statements, "top")
    .filter((binding) => commonjsParameters.includes(binding.name))
    .map((binding) => error(functionDefinitions, ctx.file, binding.node, `'${binding.name}' is a parameter of the CommonJS module wrapper and cannot be declared lexically`)),
];

export const checkSourceFile = (file: ts.SourceFile, ctx: Context): readonly EarlyError[] => {
  switch (ctx.goal) {
    case "module":
      return moduleErrors(file, ctx);
    case "script":
      return scriptErrors(file, ctx);
    case "commonjs":
      return commonjsErrors(file, ctx);
  }
};
