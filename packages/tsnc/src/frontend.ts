import ts from "typescript";
import { earlyErrors, type EarlyError } from "./early-errors/index.js";

export type DiagnosticPhase = "config" | "syntactic" | "options" | "global" | "semantic" | "declaration";

export type PhasedDiagnostic = {
  readonly phase: DiagnosticPhase;
  readonly diagnostic: ts.Diagnostic;
};

export type EarlyDiagnostic = {
  readonly phase: "early";
  readonly file: ts.SourceFile;
  readonly error: EarlyError;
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

export const createFrontend = (input: FrontendInput): FrontendResult => {
  const program = ts.createProgram({
    rootNames: input.rootNames,
    options: input.options,
    configFileParsingDiagnostics: input.configDiagnostics,
    ...(input.host === null ? {} : { host: input.host }),
  });
  const early = [
    ...phased("config", program.getConfigFileParsingDiagnostics()),
    ...phased("syntactic", program.getSyntacticDiagnostics()),
  ];
  const checked = program.getSourceFiles().filter((file) => !file.isDeclarationFile);
  const spec: readonly EarlyDiagnostic[] =
    early.length > 0 ? [] : checked.flatMap((file) => earlyErrors(file, input.options).map((error) => ({ phase: "early", file, error }) as const));
  const diagnostics: readonly FrontendDiagnostic[] =
    early.length > 0
      ? early
      : [
          ...spec,
          ...phased("options", program.getOptionsDiagnostics()),
          ...phased("global", program.getGlobalDiagnostics()),
          ...phased("semantic", program.getSemanticDiagnostics()),
          ...phased("declaration", input.options.declaration === true ? program.getDeclarationDiagnostics() : []),
        ];
  return diagnostics.length > 0
    ? { kind: "diagnostics", diagnostics }
    : { kind: "program", program, checker: program.getTypeChecker() };
};
