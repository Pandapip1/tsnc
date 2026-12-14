import ts from "typescript";
import { earlyErrors, type EarlyError } from "./early-errors/index.js";
import { sourceKindOf, type PackageType } from "./goal.js";
import { ownedByEarlyErrors } from "./negative-codes.js";

export type DiagnosticPhase = "config" | "syntactic" | "options" | "global" | "semantic" | "declaration";

export type PhasedDiagnostic = {
  readonly phase: DiagnosticPhase;
  readonly diagnostic: ts.Diagnostic;
};

export type EarlyDiagnostic = {
  readonly phase: "early";
  readonly file: ts.SourceFile;
  readonly error: EarlyError;
  readonly reach: Reach;
  readonly typescript: readonly ts.Diagnostic[];
};

export type Reach = "static" | "import-call-only";

export type FrontendDiagnostic = PhasedDiagnostic | EarlyDiagnostic;

export type FrontendResult =
  | {
      readonly kind: "program";
      readonly program: ts.Program;
      readonly checker: ts.TypeChecker;
    }
  | { readonly kind: "diagnostics"; readonly diagnostics: readonly FrontendDiagnostic[] };

const phased = (phase: DiagnosticPhase, diagnostics: readonly ts.Diagnostic[]): readonly PhasedDiagnostic[] =>
  diagnostics.map((diagnostic) => ({ phase, diagnostic }));

export type FrontendInput = {
  readonly rootNames: readonly string[];
  readonly options: ts.CompilerOptions;
  readonly configDiagnostics: readonly ts.Diagnostic[];
  readonly host: ts.CompilerHost | null;
};

const contains = (file: ts.SourceFile, error: EarlyError, diagnostic: ts.Diagnostic): boolean =>
  diagnostic.file === file &&
  diagnostic.start !== undefined &&
  error.start <= diagnostic.start &&
  diagnostic.start + (diagnostic.length ?? 0) <= error.end;

const owner = (spec: readonly { readonly file: ts.SourceFile; readonly error: EarlyError }[], diagnostic: ts.Diagnostic): number => {
  if (!ownedByEarlyErrors(diagnostic.code)) return -1;
  return spec.reduce(
    (best, { file, error }, index) => {
      if (!contains(file, error, diagnostic)) return best;
      const current = spec[best]?.error;
      return current === undefined || error.end - error.start < current.end - current.start ? index : best;
    },
    -1,
  );
};

type Found = { readonly file: ts.SourceFile; readonly error: EarlyError; readonly reach: Reach };

export const nestUnderEarlyErrors = (
  spec: readonly Found[],
  typescript: readonly PhasedDiagnostic[],
): readonly FrontendDiagnostic[] => {
  const owners = typescript.map(({ diagnostic }) => owner(spec, diagnostic));
  const nested: readonly EarlyDiagnostic[] = spec.map(({ file, error, reach }, index) => ({
    phase: "early",
    file,
    error,
    reach,
    typescript: typescript.filter((_, at) => owners[at] === index).map(({ diagnostic }) => diagnostic),
  }));
  return [...nested, ...typescript.filter((_, at) => owners[at] === -1)];
};

const packageTypeOf = (fileName: string, host: ts.CompilerHost): PackageType => {
  const directory = fileName.slice(0, Math.max(fileName.lastIndexOf("/"), 0));
  const manifest = `${directory}/package.json`;
  if (host.fileExists(manifest)) {
    const parsed: unknown = JSON.parse(host.readFile(manifest) ?? "{}");
    const type = typeof parsed === "object" && parsed !== null && "type" in parsed ? parsed.type : undefined;
    return type === "module" ? "module" : type === "commonjs" ? "commonjs" : "none";
  }
  return directory === "" || directory === fileName ? "none" : packageTypeOf(directory, host);
};

const staticSpecifiers = (file: ts.SourceFile): readonly string[] =>
  file.statements.flatMap((statement) => {
    const specifier =
      ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) ? statement.moduleSpecifier : undefined;
    return specifier !== undefined && ts.isStringLiteral(specifier) ? [specifier.text] : [];
  });

const staticallyReached = (program: ts.Program, host: ts.CompilerHost, options: ts.CompilerOptions, roots: readonly string[]): ReadonlySet<string> => {
  const step = (seen: ReadonlySet<string>, pending: readonly string[]): ReadonlySet<string> => {
    const [next, ...rest] = pending;
    if (next === undefined) return seen;
    if (seen.has(next)) return step(seen, rest);
    const file = program.getSourceFile(next);
    const targets =
      file === undefined
        ? []
        : staticSpecifiers(file).flatMap((specifier) => {
            const resolved = ts.resolveModuleName(specifier, file.fileName, options, host).resolvedModule;
            return resolved === undefined ? [] : [resolved.resolvedFileName];
          });
    return step(new Set([...seen, next]), [...rest, ...targets]);
  };
  return step(new Set(), roots.map((root) => program.getSourceFile(root)?.fileName ?? root));
};

const typeScriptPhases = (program: ts.Program, options: ts.CompilerOptions): readonly PhasedDiagnostic[] => [
  ...phased("options", program.getOptionsDiagnostics()),
  ...phased("global", program.getGlobalDiagnostics()),
  ...phased("semantic", program.getSemanticDiagnostics()),
  ...phased("declaration", options.declaration === true ? program.getDeclarationDiagnostics() : []),
];

export const createFrontend = (input: FrontendInput): FrontendResult => {
  const host = input.host ?? ts.createCompilerHost(input.options, true);
  const program = ts.createProgram({
    rootNames: input.rootNames,
    options: input.options,
    configFileParsingDiagnostics: input.configDiagnostics,
    host,
  });
  const reached = staticallyReached(program, host, input.options, input.rootNames);
  const syntactic = program.getSourceFiles().map((file) => ({ file, diagnostics: program.getSyntacticDiagnostics(file) }));
  const parsing = [
    ...phased("config", program.getConfigFileParsingDiagnostics()),
    ...syntactic.flatMap(({ diagnostics }) => phased("syntactic", diagnostics)),
  ];
  const spec = syntactic
    .filter(({ file, diagnostics }) => !file.isDeclarationFile && diagnostics.length === 0)
    .flatMap(({ file }) =>
      earlyErrors(file, sourceKindOf(file, packageTypeOf(file.fileName, host))).map((error) => ({
        file,
        error,
        reach: reached.has(file.fileName) ? ("static" as const) : ("import-call-only" as const),
      })),
    );
  const diagnostics = nestUnderEarlyErrors(spec, parsing.length > 0 ? [] : typeScriptPhases(program, input.options));
  const all: readonly FrontendDiagnostic[] = [...parsing, ...diagnostics];
  return all.length > 0
    ? { kind: "diagnostics", diagnostics: all }
    : { kind: "program", program, checker: program.getTypeChecker() };
};
