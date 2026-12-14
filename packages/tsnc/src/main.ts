#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import ts from "typescript";
import { parseArgs } from "./args.js";
import { compile, type CompilerHost } from "./compile.js";
import { hostOs, outputFileNames, targetOsOfTriple } from "./output-names.js";
import { err, ok } from "./result.js";
import { plain } from "./diagnostic.js";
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
  process.exitCode = 2;
} else if (command.value.kind === "help") {
  process.stdout.write(usage);
} else {
  const { invocation } = command.value;
  const os = invocation.target === null ? hostOs(process.platform) : targetOsOfTriple(invocation.target);
  if (invocation.print === "file-names") {
    if (os === null) {
      process.stderr.write(formatDiagnostics("human", [plain("error", `unsupported host platform ${process.platform}`)]));
      process.exitCode = 1;
    } else {
      process.stdout.write(`${outputFileNames(invocation.crateType, invocation.crateName, os).join("\n")}\n`);
    }
  } else {
    process.stderr.write(formatDiagnostics(invocation.errorFormat, compile(invocation, host)));
    process.exitCode = 1;
  }
}
