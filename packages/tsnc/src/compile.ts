import ts from "typescript";
import type { Invocation } from "./args.js";
import { fromFrontend, fromTypeScript, plain, type Diagnostic } from "./diagnostic.js";
import { createFrontend } from "./frontend.js";
import type { Result } from "./result.js";

export type CompilerHost = {
  readonly findConfig: (input: string) => string | null;
  readonly readConfig: (path: string) => Result<ts.ParsedCommandLine, ts.Diagnostic>;
};

export const compile = (invocation: Invocation, host: CompilerHost): readonly Diagnostic[] => {
  const configPath = host.findConfig(invocation.input);
  if (configPath === null) {
    return [plain("error", `no tsconfig.json found for ${invocation.input}`)];
  }
  const read = host.readConfig(configPath);
  if (read.kind === "err") return [fromTypeScript({ phase: "config", diagnostic: read.error }, { noEmitOnError: false })];
  const config = read.value;
  const options = { ...config.options, noEmit: true };
  const result = createFrontend({
    rootNames: [invocation.input],
    options,
    configDiagnostics: config.errors,
    host: null,
    goal: invocation.goal,
  });
  if (result.kind === "program") return [plain("error", "code generation is not implemented")];
  const diagnostics = result.diagnostics.map((phased) =>
    fromFrontend(phased, { noEmitOnError: config.options.noEmitOnError === true }),
  );
  return diagnostics.some((diagnostic) => diagnostic.level === "error")
    ? diagnostics
    : [...diagnostics, plain("error", "code generation is not implemented")];
};
