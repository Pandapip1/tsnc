import ts from "typescript";
import { clause, error, type Context, type EarlyError } from "./types.js";

const identifierNames = clause("sec-identifier-names-static-semantics-early-errors", "Identifier Names: Early Errors");
const numericLiterals = clause("sec-numeric-literals-early-errors", "Numeric Literals: Early Errors");
const numericGrammar = clause("sec-literals-numeric-literals", "Numeric Literals");
const stringLiterals = clause("sec-string-literals-early-errors", "String Literals: Early Errors");
const regularExpressionLiterals = clause(
  "sec-primary-expression-regular-expression-literals-static-semantics-early-errors",
  "Regular Expression Literals: Early Errors",
);
const templateLiterals = clause("sec-static-semantics-template-early-errors", "Template Literals: Early Errors");

const identifierPattern = /^[\p{ID_Start}$_][\p{ID_Continue}$‌‍]*$/u;

const rawText = (file: ts.SourceFile, node: ts.Node): string => file.text.slice(node.getStart(file), node.getEnd());

const checkIdentifierName = (node: ts.Identifier | ts.PrivateIdentifier, ctx: Context): readonly EarlyError[] => {
  const raw = rawText(ctx.file, node);
  if (!raw.includes("\\")) return [];
  const name = ts.isPrivateIdentifier(node) ? node.text.slice(1) : node.text;
  return identifierPattern.test(name)
    ? []
    : [error(identifierNames, ctx.file, node, "a Unicode escape sequence in an identifier names a code point that cannot appear there")];
};

const checkNumericLiteral = (node: ts.NumericLiteral | ts.BigIntLiteral, ctx: Context): readonly EarlyError[] => {
  const legacy = /^0[0-9]/.test(rawText(ctx.file, node));
  if (!legacy) return [];
  if (ts.isBigIntLiteral(node)) return [error(numericGrammar, ctx.file, node, "a BigInt literal cannot have a leading zero")];
  return ctx.strict ? [error(numericLiterals, ctx.file, node, "legacy octal and leading-zero decimal literals are not allowed in strict mode code")] : [];
};

type Escape = "legacy-octal" | "non-octal-decimal" | "not-escape" | "valid";

const hex = /^[0-9a-fA-F]$/;

const escapeAt = (text: string, index: number): { readonly kind: Escape; readonly length: number } => {
  const next = text[index + 1] ?? "";
  const after = text[index + 2] ?? "";
  if (next === "0") return /[0-9]/.test(after) ? { kind: "legacy-octal", length: 2 } : { kind: "valid", length: 2 };
  if (/[1-7]/.test(next)) return { kind: "legacy-octal", length: 2 };
  if (next === "8" || next === "9") return { kind: "non-octal-decimal", length: 2 };
  if (next === "x") return hex.test(after) && hex.test(text[index + 3] ?? "") ? { kind: "valid", length: 4 } : { kind: "not-escape", length: 2 };
  if (next === "u") {
    if (after === "{") {
      const close = text.indexOf("}", index + 3);
      const digits = close < 0 ? "" : text.slice(index + 3, close);
      const valid = digits.length > 0 && [...digits].every((digit) => hex.test(digit)) && Number.parseInt(digits, 16) <= 0x10ffff;
      return valid ? { kind: "valid", length: close - index + 1 } : { kind: "not-escape", length: 2 };
    }
    const four = text.slice(index + 2, index + 6);
    return four.length === 4 && [...four].every((digit) => hex.test(digit)) ? { kind: "valid", length: 6 } : { kind: "not-escape", length: 2 };
  }
  return { kind: "valid", length: 2 };
};

const escapesOf = (text: string): readonly Escape[] => {
  const found: Escape[] = [];
  let index = 0;
  while (index < text.length) {
    if (text[index] !== "\\") {
      index += 1;
      continue;
    }
    const escape = escapeAt(text, index);
    found.push(escape.kind);
    index += escape.length;
  }
  return found;
};

const checkStringLiteral = (node: ts.StringLiteral, ctx: Context): readonly EarlyError[] => {
  if (!ctx.strict) return [];
  const raw = rawText(ctx.file, node);
  const escapes = escapesOf(raw.slice(1, -1));
  return escapes.some((kind) => kind === "legacy-octal" || kind === "non-octal-decimal")
    ? [error(stringLiterals, ctx.file, node, "octal escape sequences and \\8 or \\9 are not allowed in strict mode code")]
    : [];
};

const templateText = (file: ts.SourceFile, node: ts.TemplateLiteralLikeNode): string => {
  const raw = rawText(file, node);
  const tail = ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateTail(node);
  return raw.slice(1, tail ? -1 : -2);
};

const templateParts = (node: ts.TemplateLiteral): readonly ts.TemplateLiteralLikeNode[] =>
  ts.isNoSubstitutionTemplateLiteral(node) ? [node] : [node.head, ...node.templateSpans.map((span) => span.literal)];

const checkTemplate = (node: ts.TemplateLiteral, ctx: Context): readonly EarlyError[] => {
  if (ts.isTaggedTemplateExpression(node.parent)) return [];
  const invalid = templateParts(node).some((part) => {
    const escapes = escapesOf(templateText(ctx.file, part));
    return escapes.some((kind) => kind !== "valid");
  });
  return invalid ? [error(templateLiterals, ctx.file, node, "an untagged template literal contains an invalid escape sequence")] : [];
};

const regularExpressionFlags = new Set(["d", "g", "i", "m", "s", "u", "v", "y"]);

export type PatternParser = (pattern: string, flags: string) => string | null;

export const hostPatternParser: PatternParser = (pattern, flags) => {
  try {
    new RegExp(pattern, flags);
    return null;
  } catch (failure) {
    return failure instanceof Error ? failure.message : String(failure);
  }
};

const checkRegularExpression = (node: ts.RegularExpressionLiteral, ctx: Context): readonly EarlyError[] => {
  const raw = rawText(ctx.file, node);
  const slash = raw.lastIndexOf("/");
  const body = raw.slice(1, slash);
  const flags = raw.slice(slash + 1);
  const letters = [...flags];
  const flagsValid =
    letters.every((letter) => regularExpressionFlags.has(letter)) &&
    new Set(letters).size === letters.length &&
    !(letters.includes("u") && letters.includes("v"));
  if (!flagsValid) return [error(regularExpressionLiterals, ctx.file, node, `invalid regular expression flags '${flags}'`)];
  const failure = hostPatternParser(body, flags);
  return failure === null ? [] : [error(regularExpressionLiterals, ctx.file, node, `invalid regular expression: ${failure}`)];
};

export const checkLexical = (node: ts.Node, ctx: Context): readonly EarlyError[] => {
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return checkIdentifierName(node, ctx);
  if (ts.isNumericLiteral(node) || ts.isBigIntLiteral(node)) return checkNumericLiteral(node, ctx);
  if (ts.isStringLiteral(node)) return checkStringLiteral(node, ctx);
  if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) return checkTemplate(node, ctx);
  if (ts.isRegularExpressionLiteral(node)) return checkRegularExpression(node, ctx);
  return [];
};
