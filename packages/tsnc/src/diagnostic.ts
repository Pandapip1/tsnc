import ts from "typescript";
import { negativeCodes, type Negative } from "./negative-codes.js";
import { isSpecDiagnostic, type DiagnosticPhase, type EarlyDiagnostic, type FrontendDiagnostic, type PhasedDiagnostic } from "./frontend.js";

export type { Negative };

export type Level = "error" | "warning" | "note" | "help";

export type LspPosition = { readonly line: number; readonly character: number };
export type LspRange = { readonly start: LspPosition; readonly end: LspPosition };

export type SpanLine = {
  readonly text: string;
  readonly highlight_start: number;
  readonly highlight_end: number;
};

export type Span = {
  readonly file_name: string;
  readonly byte_start: number;
  readonly byte_end: number;
  readonly line_start: number;
  readonly line_end: number;
  readonly column_start: number;
  readonly column_end: number;
  readonly is_primary: boolean;
  readonly text: readonly SpanLine[];
  readonly label: null;
  readonly suggested_replacement: null;
  readonly suggestion_applicability: null;
  readonly expansion: null;
  readonly range: LspRange;
};

export type DiagnosticCode = { readonly code: string; readonly explanation: null };

export type Child = {
  readonly message: string;
  readonly code: DiagnosticCode | null;
  readonly level: Level;
  readonly spans: readonly Span[];
  readonly children: readonly [];
  readonly rendered: null;
};

export type Diagnostic = {
  readonly $message_type: "diagnostic";
  readonly message: string;
  readonly code: DiagnosticCode | null;
  readonly level: Level;
  readonly spans: readonly Span[];
  readonly children: readonly Child[];
  readonly rendered: string;
  readonly negative: Negative | null;
};

const levelOf = (category: ts.DiagnosticCategory): Level => {
  switch (category) {
    case ts.DiagnosticCategory.Error:
      return "error";
    case ts.DiagnosticCategory.Warning:
      return "warning";
    case ts.DiagnosticCategory.Suggestion:
      return "help";
    case ts.DiagnosticCategory.Message:
      return "note";
  }
};

const encoder = new TextEncoder();

const byteLength = (text: string): number => encoder.encode(text).length;

const scalarLength = (text: string): number => Array.from(text).length;

const spanOf = (file: ts.SourceFile, start: number, length: number, isPrimary: boolean): Span => {
  const end = start + length;
  const from = file.getLineAndCharacterOfPosition(start);
  const to = file.getLineAndCharacterOfPosition(end);
  const lineStarts = file.getLineStarts();
  const lineText = (line: number): string =>
    file.text.slice(lineStarts[line] ?? 0, lineStarts[line + 1] ?? file.text.length).replace(/\r?\n$/, "");
  const startLine = lineText(from.line);
  const columnStart = scalarLength(startLine.slice(0, from.character)) + 1;
  const columnEnd =
    from.line === to.line
      ? scalarLength(startLine.slice(0, to.character)) + 1
      : scalarLength(startLine) + 1;
  return {
    file_name: file.fileName,
    byte_start: byteLength(file.text.slice(0, start)),
    byte_end: byteLength(file.text.slice(0, end)),
    line_start: from.line + 1,
    line_end: to.line + 1,
    column_start: columnStart,
    column_end: Math.max(columnEnd, columnStart),
    is_primary: isPrimary,
    text: [{ text: startLine, highlight_start: columnStart, highlight_end: Math.max(columnEnd, columnStart) }],
    label: null,
    suggested_replacement: null,
    suggestion_applicability: null,
    expansion: null,
    range: {
      start: { line: from.line, character: from.character },
      end: { line: to.line, character: to.character },
    },
  };
};

const spansOf = (
  file: ts.SourceFile | undefined,
  start: number | undefined,
  length: number | undefined,
  isPrimary: boolean,
): readonly Span[] =>
  file === undefined || start === undefined ? [] : [spanOf(file, start, length ?? 0, isPrimary)];

const chainMessages = (chain: ts.DiagnosticMessageChain): readonly string[] => [
  chain.messageText,
  ...(chain.next ?? []).flatMap(chainMessages),
];

const messageParts = (text: string | ts.DiagnosticMessageChain): { head: string; notes: readonly string[] } => {
  if (typeof text === "string") return { head: text, notes: [] };
  const [head = "", ...notes] = chainMessages(text);
  return { head, notes };
};

const codeOf = (diagnostic: ts.Diagnostic): DiagnosticCode => ({
  code: `TS${diagnostic.code}`,
  explanation: null,
});

const isInDynamicImport = (file: ts.SourceFile, position: number): boolean => {
  const visit = (node: ts.Node, inside: boolean): boolean => {
    const here =
      inside || (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword);
    const child = node.getChildren(file).find((candidate) => candidate.getStart(file) <= position && position < candidate.getEnd());
    return child === undefined ? here : visit(child, here);
  };
  return visit(file, false);
};

const negativeOf = (phase: DiagnosticPhase, diagnostic: ts.Diagnostic): Negative | null => {
  if (phase === "syntactic") return { phase: "parse", type: "SyntaxError" };
  const negative = negativeCodes.get(diagnostic.code) ?? null;
  const dynamic =
    negative?.phase === "resolution" &&
    diagnostic.file !== undefined &&
    diagnostic.start !== undefined &&
    isInDynamicImport(diagnostic.file, diagnostic.start);
  return dynamic ? null : negative;
};

export type Fatality = { readonly noEmitOnError: boolean };

const fatalPhases: readonly DiagnosticPhase[] = ["config", "syntactic", "options"];

const levelFor = (
  phase: DiagnosticPhase,
  diagnostic: ts.Diagnostic,
  negative: Negative | null,
  fatality: Fatality,
): Level => {
  const level = levelOf(diagnostic.category);
  if (level !== "error") return level;
  return fatalPhases.includes(phase) || negative !== null || fatality.noEmitOnError ? "error" : "warning";
};

export const renderHuman = (diagnostic: Omit<Diagnostic, "rendered">): string => {
  const header = `${diagnostic.level}${diagnostic.code === null ? "" : `[${diagnostic.code.code}]`}: ${diagnostic.message}`;
  const primary = diagnostic.spans.find((span) => span.is_primary);
  const notes = diagnostic.children.map(
    (child) => `  = ${child.level}${child.code === null ? "" : `[${child.code.code}]`}: ${child.message}`,
  );
  if (primary === undefined) return [header, ...notes].join("\n") + "\n";
  const lineNumber = String(primary.line_start);
  const gutter = " ".repeat(lineNumber.length);
  const sourceLine = primary.text[0];
  const underline =
    sourceLine === undefined
      ? []
      : [
          `${gutter} |`,
          `${lineNumber} | ${sourceLine.text}`,
          `${gutter} | ${" ".repeat(sourceLine.highlight_start - 1)}${"^".repeat(
            Math.max(1, sourceLine.highlight_end - sourceLine.highlight_start),
          )}`,
        ];
  return [
    header,
    `${gutter}--> ${primary.file_name}:${primary.line_start}:${primary.column_start}`,
    ...underline,
    ...notes,
  ].join("\n") + "\n";
};

export const fromTypeScript = ({ phase, diagnostic }: PhasedDiagnostic, fatality: Fatality): Diagnostic => {
  const negative = negativeOf(phase, diagnostic);
  const { head, notes } = messageParts(diagnostic.messageText);
  const related: readonly Child[] = (diagnostic.relatedInformation ?? []).map((info) => ({
    message: messageParts(info.messageText).head,
    code: null,
    level: levelOf(info.category),
    spans: spansOf(info.file, info.start, info.length, false),
    children: [],
    rendered: null,
  }));
  const chained: readonly Child[] = notes.map((message) => ({
    message,
    code: null,
    level: "note",
    spans: [],
    children: [],
    rendered: null,
  }));
  const partial = {
    $message_type: "diagnostic",
    message: head,
    code: codeOf(diagnostic),
    level: levelFor(phase, diagnostic, negative, fatality),
    spans: spansOf(diagnostic.file, diagnostic.start, diagnostic.length, true),
    children: [...chained, ...related],
    negative,
  } as const;
  return { ...partial, rendered: renderHuman(partial) };
};

export const plain = (level: Level, message: string): Diagnostic => {
  const partial = {
    $message_type: "diagnostic",
    message,
    code: null,
    level,
    spans: [],
    children: [],
    negative: null,
  } as const;
  return { ...partial, rendered: renderHuman(partial) };
};

export const summaryDiagnostic = (errors: number, warnings: number): Diagnostic | null => {
  const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;
  if (errors > 0) {
    const emitted = warnings > 0 ? `; ${plural(warnings, "warning")} emitted` : "";
    return plain("error", `aborting due to ${plural(errors, "previous error")}${emitted}`);
  }
  return warnings > 0 ? plain("warning", `${plural(warnings, "warning")} emitted`) : null;
};

const parseError: Negative = { phase: "parse", type: "SyntaxError" };
const resolutionError: Negative = { phase: "resolution", type: "SyntaxError" };

export const fromEarlyError = ({ phase, file, error, reach, typescript }: EarlyDiagnostic): Diagnostic => {
  const clauseNote: Child = {
    message: `ECMA-262 ${error.clause.title}: https://tc39.es/ecma262/#${error.clause.id}`,
    code: null,
    level: "note",
    spans: [],
    children: [],
    rendered: null,
  };
  const typescriptNotes: readonly Child[] = typescript.map((diagnostic) => ({
    message: messageParts(diagnostic.messageText).head,
    code: codeOf(diagnostic),
    level: "note",
    spans: spansOf(diagnostic.file, diagnostic.start, diagnostic.length, false),
    children: [],
    rendered: null,
  }));
  const stubNote: readonly Child[] =
    reach === "static"
      ? []
      : [
          {
            message: "this module is only reached through import(); it compiles to a stub whose import rejects with this SyntaxError",
            code: null,
            level: "note",
            spans: [],
            children: [],
            rendered: null,
          },
        ];
  const partial = {
    $message_type: "diagnostic",
    message: error.message,
    code: null,
    level: reach === "static" ? "error" : "warning",
    spans: [spanOf(file, error.start, error.end - error.start, true)],
    children: [clauseNote, ...stubNote, ...typescriptNotes],
    negative: reach === "static" ? (phase === "early" ? parseError : resolutionError) : null,
  } as const;
  return { ...partial, rendered: renderHuman(partial) };
};

export const fromFrontend = (diagnostic: FrontendDiagnostic, fatality: Fatality): Diagnostic =>
  isSpecDiagnostic(diagnostic) ? fromEarlyError(diagnostic) : fromTypeScript(diagnostic, fatality);
