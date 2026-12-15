import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { earlyErrors } from "../../packages/tsnc/dist/src/early-errors/index.js";
import type { SourceKind } from "../../packages/tsnc/dist/src/goal.js";
import { suiteRevision, walk } from "./corpus.ts";

const [suiteArgument, ...rest] = process.argv.slice(2);
if (suiteArgument === undefined) throw new Error("usage: node tools/regexp-proof/scan.ts <test262 checkout> [-v] [directories...]");
const suite = resolve(suiteArgument);
const verbose = rest.includes("-v");
const requested = rest.filter((argument) => argument !== "-v");
const directories =
  requested.length > 0
    ? requested
    : ["test/built-ins/RegExp", "test/language/literals/regexp", "test/annexB/built-ins/RegExp", "test/annexB/language/literals/regexp"];
const files = directories.flatMap((directory) => walk(join(suite, directory), (name) => name.endsWith(".js") && !name.includes("_FIXTURE")));

type Result = { readonly path: string; readonly negative: boolean; readonly parser: readonly string[]; readonly errors: readonly string[] };

const results: readonly Result[] = files.map((path) => {
  const source = readFileSync(path, "utf8");
  const meta = /\/\*---([\s\S]*?)---\*\//.exec(source)?.[1] ?? "";
  const negative = /negative:\s*\n(\s*\w+:.*\n)*?\s*phase:\s*parse/.test(meta);
  const flags = /flags:\s*\[([^\]]*)\]/.exec(meta)?.[1] ?? "";
  const module = flags.includes("module");
  const text = flags.includes("onlyStrict") ? `"use strict";\n${source}` : source;
  const kind: SourceKind = module ? { goal: "module" } : { goal: "script", strictness: "spec" };
  const file = ts.createSourceFile(module ? "t.mjs" : "t.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const parser = (ts.transpileModule(text, { fileName: file.fileName, reportDiagnostics: true, compilerOptions: { allowJs: true } }).diagnostics ?? []).map(
    (diagnostic) => `TS${diagnostic.code}`,
  );
  const errors = parser.length > 0 ? [] : earlyErrors(file, kind).map((error) => `${error.clause.id}: ${error.message} @${error.start}`);
  return { path: relative(suite, path), negative, parser, errors };
});

const parsed = results.filter((result) => result.parser.length === 0);
const rejectedByParser = results.filter((result) => result.parser.length > 0);
const missed = parsed.filter((result) => result.negative && result.errors.length === 0);
const falsePositives = parsed.filter((result) => !result.negative && result.errors.length > 0);
process.stdout.write(
  `${JSON.stringify({
    suite: suiteRevision(suite),
    files: results.length,
    negative: results.filter((result) => result.negative).length,
    negativeRejectedByParser: rejectedByParser.filter((result) => result.negative).length,
    missed: missed.length,
    positive: results.filter((result) => !result.negative).length,
    positiveRejectedByParser: rejectedByParser.filter((result) => !result.negative).length,
    falsePositive: falsePositives.length,
  })}\n`,
);
if (verbose) {
  process.stdout.write(
    [
      "REJECTED BY THE TYPESCRIPT PARSER",
      ...rejectedByParser.map((result) => `  ${result.negative ? "negative" : "POSITIVE"} ${result.path}: ${result.parser.join(" ")}`),
      "MISSED",
      ...missed.map((result) => `  ${result.path}`),
      "FALSE",
      ...falsePositives.map((result) => `  ${result.path}: ${result.errors.join(" | ")}`),
    ].join("\n") + "\n",
  );
}
process.exitCode = missed.length > 0 || falsePositives.length > 0 || rejectedByParser.some((result) => !result.negative) ? 1 : 0;
