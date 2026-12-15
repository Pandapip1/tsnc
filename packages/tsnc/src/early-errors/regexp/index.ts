import { clause, type Clause } from "../types.js";
import { patternErrors, type PatternError } from "./early-errors.js";
import { parse, type Grammar, type ParseResult, type PatternText } from "./parser.js";
import { containsGroupName, countLeftCapturingParensWithin } from "./static-semantics.js";
import type { Mode } from "./syntax.js";

export type { PatternError } from "./early-errors.js";

const patterns = clause("sec-patterns", "Patterns");
const annexBPatterns = clause("sec-regular-expressions-patterns", "Regular Expressions Patterns (Annex B)");
const parsePatternClause = clause("sec-parsepattern", "ParsePattern");
const regularExpressionLiterals = clause(
  "sec-primary-expression-regular-expression-literals-static-semantics-early-errors",
  "Regular Expression Literals: Early Errors",
);

const codePointText = (body: string): PatternText => {
  const units: number[] = [];
  const offsets: number[] = [];
  let index = 0;
  for (const character of body) {
    units.push(character.codePointAt(0) ?? 0);
    offsets.push(index);
    index += character.length;
  }
  return { units, offsets: [...offsets, body.length] };
};

const codeUnitText = (body: string): PatternText => ({
  units: Array.from({ length: body.length }, (_, index) => body.charCodeAt(index)),
  offsets: Array.from({ length: body.length + 1 }, (_, index) => index),
});

type Parsed = { readonly result: ParseResult; readonly mode: Mode; readonly grammarClause: Clause };

const parseLegacy = (text: PatternText, namedCaptureGroups: boolean): ParseResult => {
  const grammar = (capturingGroups: number): Grammar => ({ kind: "legacy", namedCaptureGroups, capturingGroups });
  const first = parse(text, grammar(0));
  return first.kind === "failed" ? first : parse(text, grammar(countLeftCapturingParensWithin(first.pattern)));
};

const parseAnnexB = (body: string): Parsed => {
  const text = codeUnitText(body);
  const plain = parseLegacy(text, false);
  const named = plain.kind === "parsed" && containsGroupName(plain.pattern);
  return {
    result: named ? parseLegacy(text, true) : plain,
    mode: "legacy",
    grammarClause: annexBPatterns,
  };
};

export const parsePatternErrors = (body: string, u: boolean, v: boolean): readonly PatternError[] => {
  if (u && v) return [{ clause: parsePatternClause, message: "the u and v flags cannot be used together", span: { start: 0, end: body.length } }];
  const parsed: Parsed = v
    ? { result: parse(codePointText(body), { kind: "unicode-sets" }), mode: "unicode-sets", grammarClause: patterns }
    : u
      ? { result: parse(codePointText(body), { kind: "unicode" }), mode: "unicode", grammarClause: patterns }
      : parseAnnexB(body);
  if (parsed.result.kind === "parsed") return patternErrors(parsed.result.pattern, parsed.mode);
  const { offset, message } = parsed.result.failure;
  return [{ clause: parsed.grammarClause, message: `invalid regular expression: ${message}`, span: { start: offset, end: Math.min(offset + 1, body.length) } }];
};

const regularExpressionFlags = new Set([..."dgimsuvy"]);

export const regularExpressionLiteralErrors = (raw: string): readonly PatternError[] => {
  const slash = raw.lastIndexOf("/");
  const body = raw.slice(1, slash);
  const flags = raw.slice(slash + 1);
  const letters = [...flags];
  const flagsValid = letters.every((letter) => regularExpressionFlags.has(letter)) && new Set(letters).size === letters.length;
  if (!flagsValid) {
    return [{ clause: regularExpressionLiterals, message: `invalid regular expression flags '${flags}'`, span: { start: slash + 1, end: raw.length } }];
  }
  return parsePatternErrors(body, letters.includes("u"), letters.includes("v")).map((error) => ({
    ...error,
    span: { start: error.span.start + 1, end: error.span.end + 1 },
  }));
};
