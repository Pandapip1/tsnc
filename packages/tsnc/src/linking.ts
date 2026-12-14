import ts from "typescript";
import { clause, type Clause, type EarlyError } from "./early-errors/types.js";

const loading = clause("sec-InnerModuleLoading", "InnerModuleLoading");
const initializeEnvironment = clause(
  "sec-source-text-module-record-initialize-environment",
  "InitializeEnvironment",
);

export const supportedImportAttributes: readonly string[] = ["type"];

type Span = { readonly start: number; readonly end: number };

type Request = { readonly specifier: string; readonly json: boolean; readonly span: Span };

type ImportName = { readonly kind: "name"; readonly name: string } | { readonly kind: "namespace" };

type ImportEntry = { readonly request: Request; readonly importName: ImportName; readonly localName: string; readonly span: Span };

type LocalExport = { readonly exportName: string; readonly localName: string };

type IndirectExport = { readonly request: Request; readonly importName: ImportName; readonly exportName: string; readonly span: Span };

type StarExport = { readonly request: Request };

export type SourceTextRecord = {
  readonly kind: "source";
  readonly fileName: string;
  readonly requests: readonly { readonly request: Request; readonly attributes: readonly { readonly key: string; readonly span: Span }[] }[];
  readonly imports: readonly ImportEntry[];
  readonly local: readonly LocalExport[];
  readonly indirect: readonly IndirectExport[];
  readonly star: readonly StarExport[];
};

export type ModuleRecord = SourceTextRecord | { readonly kind: "json"; readonly fileName: string };

type Binding = { readonly module: ModuleRecord; readonly bindingName: ImportName };

type Resolution = Binding | "null" | "ambiguous" | "unloaded";

export type Loader = (from: SourceTextRecord, request: Request) => ModuleRecord | null;

const spanOf = (file: ts.SourceFile, node: ts.Node): Span => ({ start: node.getStart(file), end: node.getEnd() });

const nameOf = (name: ts.ModuleExportName): string => name.text;

const attributesOf = (file: ts.SourceFile, node: ts.ImportDeclaration | ts.ExportDeclaration) =>
  (node.attributes?.elements ?? []).map((attribute) => ({
    key: attribute.name.text,
    value: ts.isStringLiteral(attribute.value) ? attribute.value.text : null,
    span: spanOf(file, attribute),
  }));

const requestOf = (file: ts.SourceFile, node: ts.ImportDeclaration | ts.ExportDeclaration): Request | null => {
  const specifier = node.moduleSpecifier;
  if (specifier === undefined || !ts.isStringLiteral(specifier)) return null;
  const json = attributesOf(file, node).some((attribute) => attribute.key === "type" && attribute.value === "json");
  return { specifier: specifier.text, json, span: spanOf(file, specifier) };
};

const exported = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);

const defaulted = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);

const declaredNames = (statement: ts.Statement): readonly string[] => {
  if (ts.isVariableStatement(statement)) {
    const names = (name: ts.BindingName): readonly string[] =>
      ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : names(element.name)));
    return statement.declarationList.declarations.flatMap((declaration) => names(declaration.name));
  }
  if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name !== undefined) return [statement.name.text];
  return [];
};

export const sourceTextRecord = (file: ts.SourceFile): SourceTextRecord => {
  const statements = file.statements.filter((statement) => {
    if (ts.isImportDeclaration(statement)) return statement.importClause?.isTypeOnly !== true;
    if (ts.isExportDeclaration(statement)) return !statement.isTypeOnly;
    return true;
  });
  const imports: readonly ImportEntry[] = statements.flatMap((statement): readonly ImportEntry[] => {
    if (!ts.isImportDeclaration(statement)) return [];
    const request = requestOf(file, statement);
    const clause = statement.importClause;
    if (request === null || clause === undefined) return [];
    const defaultEntry: readonly ImportEntry[] =
      clause.name === undefined
        ? []
        : [{ request, importName: { kind: "name", name: "default" }, localName: clause.name.text, span: spanOf(file, clause.name) }];
    const named = clause.namedBindings;
    if (named === undefined) return defaultEntry;
    if (ts.isNamespaceImport(named)) {
      return [...defaultEntry, { request, importName: { kind: "namespace" }, localName: named.name.text, span: spanOf(file, named.name) }];
    }
    return [
      ...defaultEntry,
      ...named.elements
        .filter((element) => !element.isTypeOnly)
        .map((element): ImportEntry => ({
          request,
          importName: { kind: "name", name: nameOf(element.propertyName ?? element.name) },
          localName: element.name.text,
          span: spanOf(file, element),
        })),
    ];
  });
  const importsByLocal = new Map(imports.map((entry) => [entry.localName, entry]));
  const exportEntries = statements.flatMap((statement): readonly (
    | { readonly tag: "local"; readonly entry: LocalExport }
    | { readonly tag: "indirect"; readonly entry: IndirectExport }
    | { readonly tag: "star"; readonly entry: StarExport }
  )[] => {
    if (ts.isExportAssignment(statement)) return statement.isExportEquals === true ? [] : [{ tag: "local", entry: { exportName: "default", localName: "*default*" } }];
    if (ts.isExportDeclaration(statement)) {
      const request = requestOf(file, statement);
      const clause = statement.exportClause;
      if (clause === undefined) return request === null ? [] : [{ tag: "star", entry: { request } }];
      if (ts.isNamespaceExport(clause)) {
        return request === null
          ? []
          : [{ tag: "indirect", entry: { request, importName: { kind: "namespace" }, exportName: nameOf(clause.name), span: spanOf(file, clause) } }];
      }
      return clause.elements
        .filter((element) => !element.isTypeOnly)
        .map((element) => {
          const local = nameOf(element.propertyName ?? element.name);
          const exportName = nameOf(element.name);
          if (request !== null) {
            return { tag: "indirect", entry: { request, importName: { kind: "name", name: local }, exportName, span: spanOf(file, element) } } as const;
          }
          const imported = importsByLocal.get(local);
          if (imported === undefined || imported.importName.kind === "namespace") return { tag: "local", entry: { exportName, localName: local } } as const;
          return { tag: "indirect", entry: { request: imported.request, importName: imported.importName, exportName, span: spanOf(file, element) } } as const;
        });
    }
    if (!exported(statement)) return [];
    if (defaulted(statement)) {
      const [name] = declaredNames(statement);
      return [{ tag: "local", entry: { exportName: "default", localName: name ?? "*default*" } }];
    }
    return declaredNames(statement).map((name) => ({ tag: "local", entry: { exportName: name, localName: name } }) as const);
  });
  const requests = statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const request = requestOf(file, statement);
    return request === null ? [] : [{ request, attributes: attributesOf(file, statement).map(({ key, span }) => ({ key, span })) }];
  });
  return {
    kind: "source",
    fileName: file.fileName,
    requests,
    imports,
    local: exportEntries.flatMap((each) => (each.tag === "local" ? [each.entry] : [])),
    indirect: exportEntries.flatMap((each) => (each.tag === "indirect" ? [each.entry] : [])),
    star: exportEntries.flatMap((each) => (each.tag === "star" ? [each.entry] : [])),
  };
};

type Visited = readonly { readonly module: ModuleRecord; readonly exportName: string }[];

const sameBinding = (a: Binding, b: Binding): boolean =>
  a.module.fileName === b.module.fileName &&
  a.bindingName.kind === b.bindingName.kind &&
  (a.bindingName.kind === "namespace" || (b.bindingName.kind === "name" && a.bindingName.name === b.bindingName.name));

export const resolveExport = (module: ModuleRecord, exportName: string, load: Loader, visited: Visited = []): Resolution => {
  if (module.kind === "json") return exportName === "default" ? { module, bindingName: { kind: "name", name: "default" } } : "null";
  if (visited.some((entry) => entry.module.fileName === module.fileName && entry.exportName === exportName)) return "null";
  const resolveSet: Visited = [...visited, { module, exportName }];
  const local = module.local.find((entry) => entry.exportName === exportName);
  if (local !== undefined) return { module, bindingName: { kind: "name", name: local.localName } };
  const indirect = module.indirect.find((entry) => entry.exportName === exportName);
  if (indirect !== undefined) {
    const imported = load(module, indirect.request);
    if (imported === null) return "unloaded";
    return indirect.importName.kind === "namespace"
      ? { module: imported, bindingName: { kind: "namespace" } }
      : resolveExport(imported, indirect.importName.name, load, resolveSet);
  }
  if (exportName === "default") return "null";
  return module.star.reduce<Resolution>((star, entry) => {
    if (star === "ambiguous" || star === "unloaded") return star;
    const imported = load(module, entry.request);
    if (imported === null) return "unloaded";
    const resolution = resolveExport(imported, exportName, load, resolveSet);
    if (resolution === "ambiguous" || resolution === "unloaded") return resolution;
    if (resolution === "null") return star;
    if (star === "null") return resolution;
    return sameBinding(star, resolution) ? star : "ambiguous";
  }, "null");
};

const linkError = (rule: Clause, span: Span, message: string): EarlyError => ({ clause: rule, message, start: span.start, end: span.end });

export const linkingErrors = (module: SourceTextRecord, load: Loader): readonly EarlyError[] => [
  ...module.requests.flatMap(({ attributes }) =>
    attributes
      .filter((attribute) => !supportedImportAttributes.includes(attribute.key))
      .map((attribute) => linkError(loading, attribute.span, `import attribute '${attribute.key}' is not supported`)),
  ),
  ...module.indirect.flatMap((entry) => {
    const resolution = resolveExport(module, entry.exportName, load);
    return resolution === "null" || resolution === "ambiguous"
      ? [linkError(initializeEnvironment, entry.span, `export '${entry.exportName}' ${resolution === "null" ? "cannot be resolved" : "is ambiguous"}`)]
      : [];
  }),
  ...module.imports.flatMap((entry) => {
    if (entry.importName.kind === "namespace") return [];
    const imported = load(module, entry.request);
    if (imported === null) return [];
    const resolution = resolveExport(imported, entry.importName.name, load);
    return resolution === "null" || resolution === "ambiguous"
      ? [linkError(initializeEnvironment, entry.span, `import '${entry.importName.name}' ${resolution === "null" ? "is not exported by" : "is ambiguous in"} '${entry.request.specifier}'`)]
      : [];
  }),
];
