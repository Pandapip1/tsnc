import type { ArgsError, ErrorFormat } from "./args.js";
import { plain, summaryDiagnostic, type Diagnostic } from "./diagnostic.js";

export const usage = `tsnc: TypeScript native compiler

Usage: tsnc [options] <input>

Options:
  -o <file>                  output file
  --target <triple>          target triple
  --emit=<list>              comma-separated: llvm-ir, llvm-bc, asm, obj, link (default link)
  --crate-type=<type>        bin (default), dylib, staticlib
  --crate-name <name>        name of the output (default: the input file name)
  --out-dir <dir>            directory for the output, named as rustc does (not with -o)
  --print=file-names         print the output file names for the crate type and target, and stop
  -C opt-level=<level>       0, 1, 2, 3, s or z (default 0)
  -C debuginfo=<level>       0, 1 or 2 (default 0)
  -C intl=<on|off>           link the system ICU for Intl (default on)
  --error-format=<format>    human (default) or json
  --goal=<goal>              script, module or commonjs for every file (default: Node's rules per file)
  -h, --help                 print this text
`;

export const renderArgsError = (error: ArgsError): string => {
  switch (error.kind) {
    case "no-input":
      return "no input file";
    case "multiple-inputs":
      return `more than one input file: ${error.first} and ${error.second}`;
    case "conflicting-output":
      return "-o and --out-dir cannot be combined";
    case "invalid-print":
      return `unknown --print value ${JSON.stringify(error.value)}`;
    case "unsupported-target":
      return `unsupported target ${JSON.stringify(error.triple)}: tsnc names outputs for windows, apple and linux targets`;
    case "repeated-flag":
      return `${error.flag} given more than once`;
    case "usage":
      return error.message;
    case "invalid-emit":
      return `unknown --emit value ${JSON.stringify(error.value)}`;
    case "invalid-crate-type":
      return `unknown --crate-type ${JSON.stringify(error.value)}`;
    case "invalid-error-format":
      return `unknown --error-format ${JSON.stringify(error.value)}`;
    case "invalid-goal":
      return `unknown --goal ${JSON.stringify(error.value)}`;
    case "invalid-codegen-option":
      return `unknown -C option ${JSON.stringify(error.option)}`;
    case "invalid-codegen-value":
      return `invalid value ${JSON.stringify(error.value)} for -C ${error.option}`;
  }
};

export const argsErrorDiagnostic = (error: ArgsError): Diagnostic => plain("error", renderArgsError(error));

export const formatDiagnostics = (format: ErrorFormat, diagnostics: readonly Diagnostic[]): string => {
  const count = (level: Diagnostic["level"]): number => diagnostics.filter((diagnostic) => diagnostic.level === level).length;
  const summary = summaryDiagnostic(count("error"), count("warning"));
  const all = summary === null ? diagnostics : [...diagnostics, summary];
  switch (format) {
    case "human":
      return all.map((diagnostic) => diagnostic.rendered).join("\n");
    case "json":
      return all.map((diagnostic) => `${JSON.stringify(diagnostic)}\n`).join("");
  }
};
