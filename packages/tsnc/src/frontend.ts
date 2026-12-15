import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { earlyErrors, type EarlyError } from "./early-errors/index.js";
import { sourceKind, sourceKindOf, strictnessOf, type Goal, type PackageType, type SourceKind } from "./goal.js";
import { linkingErrors, sourceTextRecord, type Loader, type ModuleRecord } from "./linking.js";
import { negativeCodes, ownedByEarlyErrors } from "./negative-codes.js";

export type DiagnosticPhase = "config" | "syntactic" | "options" | "global" | "semantic" | "declaration";

export type PhasedDiagnostic = {
  readonly phase: DiagnosticPhase;
  readonly diagnostic: ts.Diagnostic;
};

export type EarlyDiagnostic = {
  readonly phase: "early" | "linking";
  readonly file: ts.SourceFile;
  readonly error: EarlyError;
  readonly reach: Reach;
  readonly typescript: readonly ts.Diagnostic[];
};

export type Reach = "static" | "import-call-only";

export type FrontendDiagnostic = PhasedDiagnostic | EarlyDiagnostic;

export const isSpecDiagnostic = (diagnostic: FrontendDiagnostic): diagnostic is EarlyDiagnostic =>
  diagnostic.phase === "early" || diagnostic.phase === "linking";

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
  readonly goal: Goal | null;
};

const contains = (file: ts.SourceFile, error: EarlyError, diagnostic: ts.Diagnostic): boolean =>
  diagnostic.file === file &&
  diagnostic.start !== undefined &&
  error.start <= diagnostic.start &&
  diagnostic.start + (diagnostic.length ?? 0) <= error.end;

const owner = (spec: readonly Found[], diagnostic: ts.Diagnostic): number =>
  spec.reduce(
    (best, { phase, file, error }, index) => {
      if (!owns(phase, diagnostic.code) || !contains(file, error, diagnostic)) return best;
      const current = spec[best]?.error;
      return current === undefined || error.end - error.start < current.end - current.start ? index : best;
    },
    -1,
  );

type Found = { readonly phase: "early" | "linking"; readonly file: ts.SourceFile; readonly error: EarlyError; readonly reach: Reach };

const owns = (phase: Found["phase"], code: number): boolean =>
  phase === "early" ? ownedByEarlyErrors(code) : negativeCodes.get(code)?.phase === "resolution";

export const nestUnderEarlyErrors = (
  spec: readonly Found[],
  typescript: readonly PhasedDiagnostic[],
): readonly FrontendDiagnostic[] => {
  const owners = typescript.map(({ diagnostic }) => owner(spec, diagnostic));
  const nested: readonly EarlyDiagnostic[] = spec.map(({ phase, file, error, reach }, index) => ({
    phase,
    file,
    error,
    reach,
    typescript: typescript.filter((_, at) => owners[at] === index).map(({ diagnostic }) => diagnostic),
  }));
  return [...nested, ...typescript.filter((_, at) => owners[at] === -1)];
};

const packageTypeIn = (directory: string, host: ts.CompilerHost): PackageType => {
  const manifest = join(directory, "package.json");
  if (host.fileExists(manifest)) {
    const parsed: unknown = JSON.parse(host.readFile(manifest) ?? "{}");
    const type = typeof parsed === "object" && parsed !== null && "type" in parsed ? parsed.type : undefined;
    return type === "module" ? "module" : type === "commonjs" ? "commonjs" : "none";
  }
  const parent = dirname(directory);
  return parent === directory ? "none" : packageTypeIn(parent, host);
};

const absolute = (fileName: string, host: ts.CompilerHost): string => resolve(host.getCurrentDirectory(), fileName);

const packageTypeOf = (fileName: string, host: ts.CompilerHost): PackageType => packageTypeIn(dirname(absolute(fileName, host)), host);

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
            const resolved = ts.resolveModuleName(specifier, absolute(file.fileName, host), options, host).resolvedModule;
            return resolved === undefined ? [] : [resolved.resolvedFileName];
          });
    return step(new Set([...seen, next]), [...rest, ...targets]);
  };
  return step(new Set(), roots.map((root) => program.getSourceFile(root)?.fileName ?? root));
};

const loaderFor = (
  program: ts.Program,
  host: ts.CompilerHost,
  options: ts.CompilerOptions,
  parsed: readonly { readonly file: ts.SourceFile; readonly kind: SourceKind }[],
): Loader => {
  const modules = new Map(parsed.filter(({ kind }) => kind.goal === "module").map(({ file }) => [file.fileName, sourceTextRecord(file)]));
  const jsonPath = (from: string, specifier: string): string | null => {
    const resolved = ts.resolveModuleName(specifier, from, { ...options, resolveJsonModule: true }, host).resolvedModule?.resolvedFileName;
    return resolved !== undefined && resolved.endsWith(".json") ? resolved : null;
  };
  return (from, request): ModuleRecord | null => {
    if (request.json) {
      const path = jsonPath(absolute(from.fileName, host), request.specifier);
      return path === null ? null : { kind: "json", fileName: path };
    }
    const path = ts.resolveModuleName(request.specifier, absolute(from.fileName, host), options, host).resolvedModule?.resolvedFileName;
    return path === undefined ? null : (modules.get(program.getSourceFile(path)?.fileName ?? path) ?? null);
  };
};

const typeScriptPhases = (program: ts.Program, options: ts.CompilerOptions): readonly PhasedDiagnostic[] => [
  ...phased("options", program.getOptionsDiagnostics()),
  ...phased("global", program.getGlobalDiagnostics()),
  ...phased("semantic", program.getSemanticDiagnostics()),
  ...phased("declaration", options.declaration === true ? program.getDeclarationDiagnostics() : []),
];

const kindOf = (file: ts.SourceFile, goal: Goal | null, host: ts.CompilerHost): SourceKind =>
  goal === null ? sourceKindOf(file, packageTypeOf(file.fileName, host)) : sourceKind(goal, strictnessOf(file.fileName));

const withGoal = (base: ts.CompilerHost, goal: Goal | null): ts.CompilerHost => ({
  ...base,
  getSourceFile: (fileName, languageVersionOrOptions, onError, shouldCreate) =>
    base.getSourceFile(
      fileName,
      {
        ...(typeof languageVersionOrOptions === "object" ? languageVersionOrOptions : { languageVersion: languageVersionOrOptions }),
        setExternalModuleIndicator: (file) => {
          Object.assign(file, { externalModuleIndicator: kindOf(file, goal, base).goal === "module" ? file : undefined });
        },
      },
      onError,
      shouldCreate,
    ),
});

export const createFrontend = (input: FrontendInput): FrontendResult => {
  const host = withGoal(input.host ?? ts.createCompilerHost(input.options, true), input.goal);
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
  const parsed = syntactic
    .filter(({ file, diagnostics }) => !file.isDeclarationFile && diagnostics.length === 0)
    .map(({ file }) => ({ file, kind: kindOf(file, input.goal, host) }));
  const reachOf = (file: ts.SourceFile): Reach => (reached.has(file.fileName) ? "static" : "import-call-only");
  const early: readonly Found[] = parsed.flatMap(({ file, kind }) =>
    earlyErrors(file, kind).map((error) => ({ phase: "early" as const, file, error, reach: reachOf(file) })),
  );
  const load = loaderFor(program, host, input.options, parsed);
  const linking: readonly Found[] = parsed.flatMap(({ file, kind }) =>
    kind.goal === "module" && !early.some((found) => found.file === file)
      ? linkingErrors(sourceTextRecord(file), load).map((error) => ({ phase: "linking" as const, file, error, reach: "static" as const }))
      : [],
  );
  const spec = [...early, ...linking];
  const diagnostics = nestUnderEarlyErrors(spec, parsing.length > 0 ? [] : typeScriptPhases(program, input.options));
  const all: readonly FrontendDiagnostic[] = [...parsing, ...diagnostics];
  return all.length > 0
    ? { kind: "diagnostics", diagnostics: all }
    : { kind: "program", program, checker: program.getTypeChecker() };
};
