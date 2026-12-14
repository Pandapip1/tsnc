import ts from "typescript";
import { earlyErrors, type EarlyError } from "./early-errors/index.js";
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
  readonly typescript: readonly ts.Diagnostic[];
};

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

const sameSpan = (file: ts.SourceFile, error: EarlyError, diagnostic: ts.Diagnostic): boolean =>
  diagnostic.file === file && diagnostic.start === error.start && (diagnostic.length ?? 0) === error.end - error.start;

const owner = (spec: readonly { readonly file: ts.SourceFile; readonly error: EarlyError }[], diagnostic: ts.Diagnostic): number =>
  ownedByEarlyErrors(diagnostic.code) ? spec.findIndex(({ file, error }) => sameSpan(file, error, diagnostic)) : -1;

export const nestUnderEarlyErrors = (
  spec: readonly { readonly file: ts.SourceFile; readonly error: EarlyError }[],
  typescript: readonly PhasedDiagnostic[],
): readonly FrontendDiagnostic[] => {
  const owners = typescript.map(({ diagnostic }) => owner(spec, diagnostic));
  const nested: readonly EarlyDiagnostic[] = spec.map(({ file, error }, index) => ({
    phase: "early",
    file,
    error,
    typescript: typescript.filter((_, at) => owners[at] === index).map(({ diagnostic }) => diagnostic),
  }));
  return [...nested, ...typescript.filter((_, at) => owners[at] === -1)];
};

const checkedDiagnostics = (program: ts.Program, options: ts.CompilerOptions): readonly FrontendDiagnostic[] => {
  const spec = program
    .getSourceFiles()
    .filter((file) => !file.isDeclarationFile)
    .flatMap((file) => earlyErrors(file, options).map((error) => ({ file, error })));
  return nestUnderEarlyErrors(spec, [
    ...phased("options", program.getOptionsDiagnostics()),
    ...phased("global", program.getGlobalDiagnostics()),
    ...phased("semantic", program.getSemanticDiagnostics()),
    ...phased("declaration", options.declaration === true ? program.getDeclarationDiagnostics() : []),
  ]);
};

export const createFrontend = (input: FrontendInput): FrontendResult => {
  const program = ts.createProgram({
    rootNames: input.rootNames,
    options: input.options,
    configFileParsingDiagnostics: input.configDiagnostics,
    host: input.host ?? ts.createCompilerHost(input.options, true),
  });
  const parsing = [
    ...phased("config", program.getConfigFileParsingDiagnostics()),
    ...phased("syntactic", program.getSyntacticDiagnostics()),
  ];
  const diagnostics = parsing.length > 0 ? parsing : checkedDiagnostics(program, input.options);
  return diagnostics.length > 0
    ? { kind: "diagnostics", diagnostics }
    : { kind: "program", program, checker: program.getTypeChecker() };
};
