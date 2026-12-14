import ts from "typescript";

export type DiagnosticPhase = "config" | "syntactic" | "options" | "global" | "semantic" | "declaration";

export type PhasedDiagnostic = {
  readonly phase: DiagnosticPhase;
  readonly diagnostic: ts.Diagnostic;
};

export type FrontendResult =
  | {
      readonly kind: "program";
      readonly program: ts.Program;
      readonly checker: ts.TypeChecker;
    }
  | { readonly kind: "diagnostics"; readonly diagnostics: readonly PhasedDiagnostic[] };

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
  const diagnostics =
    early.length > 0
      ? early
      : [
          ...phased("options", program.getOptionsDiagnostics()),
          ...phased("global", program.getGlobalDiagnostics()),
          ...phased("semantic", program.getSemanticDiagnostics()),
          ...phased("declaration", input.options.declaration === true ? program.getDeclarationDiagnostics() : []),
        ];
  return diagnostics.length > 0
    ? { kind: "diagnostics", diagnostics }
    : { kind: "program", program, checker: program.getTypeChecker() };
};
