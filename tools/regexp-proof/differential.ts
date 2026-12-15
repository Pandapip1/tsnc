import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { parsePatternErrors } from "../../packages/tsnc/dist/src/early-errors/regexp/index.js";
import { hostVerdict, suiteRevision, walk } from "./corpus.ts";

const [suiteArgument] = process.argv.slice(2);
if (suiteArgument === undefined) throw new Error("usage: node tools/regexp-proof/differential.ts <test262 checkout>");
const suite = resolve(suiteArgument);

type Pattern = { readonly body: string; readonly flags: string; readonly where: string };

const patternsIn = (path: string): readonly Pattern[] => {
  const file = ts.createSourceFile("t.js", readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const where = relative(suite, path);
  const visit = (node: ts.Node): readonly Pattern[] => {
    const here: readonly Pattern[] = (() => {
      if (ts.isRegularExpressionLiteral(node)) {
        const raw = node.getText(file);
        const slash = raw.lastIndexOf("/");
        return [{ body: raw.slice(1, slash), flags: raw.slice(slash + 1), where }];
      }
      if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression) && node.expression.text === "RegExp") {
        const [pattern, flags] = node.arguments ?? [];
        if (pattern !== undefined && ts.isStringLiteralLike(pattern) && (flags === undefined || ts.isStringLiteralLike(flags))) {
          return [{ body: pattern.text, flags: flags?.text ?? "", where }];
        }
      }
      return [];
    })();
    const children: ts.Node[] = [];
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    return [...here, ...children.flatMap(visit)];
  };
  return visit(file);
};

const wellFormedFlags = (flags: string): boolean => /^[dgimsuvy]*$/.test(flags) && new Set(flags).size === flags.length;

const unique = [
  ...new Map(
    walk(join(suite, "test"), (name) => name.endsWith(".js"))
      .flatMap(patternsIn)
      .filter((pattern) => wellFormedFlags(pattern.flags))
      .map((pattern) => [`${pattern.body}\u0000${pattern.flags}`, pattern] as const),
  ).values(),
];

const disagreements = unique.flatMap((pattern) => {
  const host = hostVerdict(pattern.body, pattern.flags);
  const ours = parsePatternErrors(pattern.body, pattern.flags.includes("u"), pattern.flags.includes("v"));
  if (host.valid === (ours.length === 0)) return [];
  const detail = ours.map((error) => `${error.clause.id}: ${error.message}`).join("; ") || "ok";
  return [{ hostValid: host.valid, line: `${JSON.stringify(pattern.body)} /${pattern.flags}  host=${host.detail}  tsnc=${detail}  (${pattern.where})` }];
});

process.stdout.write(
  `${JSON.stringify({
    suite: suiteRevision(suite),
    node: process.version,
    unicode: process.versions.unicode,
    total: unique.length,
    agree: unique.length - disagreements.length,
    hostOnlyError: disagreements.filter((each) => !each.hostValid).length,
    tsncOnlyError: disagreements.filter((each) => each.hostValid).length,
  })}\n`,
);
process.stdout.write(disagreements.map((each) => `  ${each.line}`).join("\n") + (disagreements.length > 0 ? "\n" : ""));
process.exitCode = disagreements.length > 0 ? 1 : 0;
