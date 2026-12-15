#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import ts from "typescript";
import { parseArgs } from "./args.js";
import { compile, type CompilerHost } from "./compile.js";
import { err, ok } from "./result.js";
import { EXIT_COMPILE_FAILED, EXIT_UNKNOWN_EMIT, EXIT_USAGE } from "./exit.js";
import { argsErrorDiagnostic, formatDiagnostics, usage } from "./report.js";

const host: CompilerHost = {
  findConfig: (input) => ts.findConfigFile(resolve(dirname(input)), (path) => ts.sys.fileExists(path)) ?? null,
  readConfig: (path) => {
    const read = ts.readConfigFile(path, (file) => ts.sys.readFile(file));
    return read.error === undefined
      ? ok(ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(path), undefined, path))
      : err(read.error);
  },
};

const command = parseArgs(process.argv.slice(2));
if (command.kind === "err") {
  process.stderr.write(formatDiagnostics("human", [argsErrorDiagnostic(command.error)]));
  process.exitCode = command.error.kind === "invalid-emit" ? EXIT_UNKNOWN_EMIT : EXIT_USAGE;
} else if (command.value.kind === "help") {
  process.stdout.write(usage);
} else {
  const { invocation } = command.value;
  process.stderr.write(formatDiagnostics(invocation.errorFormat, compile(invocation, host)));
  process.exitCode = EXIT_COMPILE_FAILED;
}
