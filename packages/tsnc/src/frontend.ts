import ts from "typescript";

export type FrontendResult =
  | {
      readonly kind: "program";
      readonly program: ts.Program;
      readonly checker: ts.TypeChecker;
    }
  | { readonly kind: "diagnostics"; readonly diagnostics: readonly ts.Diagnostic[] };

export const createFrontend = (
  rootNames: readonly string[],
  options: ts.CompilerOptions,
): FrontendResult => {
  const program = ts.createProgram({ rootNames, options });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  return diagnostics.length > 0
    ? { kind: "diagnostics", diagnostics }
    : { kind: "program", program, checker: program.getTypeChecker() };
};
