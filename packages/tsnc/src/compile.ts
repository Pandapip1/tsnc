import ts from "typescript";
import type { Invocation } from "./args.js";
import { diagnostic, fromTypeScript, type Diagnostic } from "./diagnostic.js";
import { createFrontend } from "./frontend.js";
import type { Result } from "./result.js";

export type CompilerHost = {
  readonly findConfig: (input: string) => string | null;
  readonly readConfig: (path: string) => Result<ts.ParsedCommandLine, ts.Diagnostic>;
};

export const compile = (invocation: Invocation, host: CompilerHost): readonly Diagnostic[] => {
  const configPath = host.findConfig(invocation.input);
  if (configPath === null) {
    return [diagnostic("error", `no tsconfig.json found for ${invocation.input}`, null)];
  }
  const read = host.readConfig(configPath);
  if (read.kind === "err") return [fromTypeScript({ phase: "config", diagnostic: read.error })];
  const config = read.value;
  const result = createFrontend({
    rootNames: [invocation.input],
    options: { ...config.options, noEmit: true },
    configDiagnostics: config.errors,
  });
  return result.kind === "diagnostics"
    ? result.diagnostics.map(fromTypeScript)
    : [diagnostic("error", "code generation is not implemented", null)];
};
