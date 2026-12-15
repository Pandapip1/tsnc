export type Span = { readonly start: number; readonly end: number };

export type Mode = "legacy" | "unicode" | "unicode-sets";

export type Pattern = { readonly disjunction: Disjunction; readonly span: Span };

export type Disjunction = { readonly alternatives: readonly Alternative[]; readonly span: Span };

export type Alternative = { readonly terms: readonly Term[]; readonly span: Span };

export type Term =
  | { readonly kind: "assertion"; readonly assertion: Assertion }
  | { readonly kind: "quantifiable-assertion"; readonly assertion: Lookaround; readonly quantifier: Quantifier }
  | { readonly kind: "atom"; readonly atom: Atom; readonly quantifier: Quantifier | null };

export type Lookaround = {
  readonly kind: "lookaround";
  readonly direction: "ahead" | "behind";
  readonly negated: boolean;
  readonly disjunction: Disjunction;
  readonly span: Span;
};

export type Assertion =
  | { readonly kind: "line-start"; readonly span: Span }
  | { readonly kind: "line-end"; readonly span: Span }
  | { readonly kind: "word-boundary"; readonly negated: boolean; readonly span: Span }
  | Lookaround;

export type QuantifierPrefix =
  | { readonly kind: "star" }
  | { readonly kind: "plus" }
  | { readonly kind: "question" }
  | { readonly kind: "exactly"; readonly count: bigint }
  | { readonly kind: "at-least"; readonly min: bigint }
  | { readonly kind: "between"; readonly min: bigint; readonly max: bigint };

export type Quantifier = { readonly prefix: QuantifierPrefix; readonly greedy: boolean; readonly span: Span };

export type Modifiers = { readonly letters: readonly string[]; readonly span: Span };

export type Atom =
  | { readonly kind: "pattern-character"; readonly value: number; readonly span: Span }
  | { readonly kind: "dot"; readonly span: Span }
  | { readonly kind: "escape"; readonly escape: AtomEscape; readonly span: Span }
  | { readonly kind: "lone-backslash-before-c"; readonly span: Span }
  | { readonly kind: "class"; readonly characterClass: CharacterClass }
  | { readonly kind: "capturing-group"; readonly name: GroupName | null; readonly disjunction: Disjunction; readonly span: Span }
  | { readonly kind: "modified-group"; readonly add: Modifiers; readonly disjunction: Disjunction; readonly span: Span }
  | {
      readonly kind: "modified-group-with-removal";
      readonly add: Modifiers;
      readonly remove: Modifiers;
      readonly disjunction: Disjunction;
      readonly span: Span;
    }
  | { readonly kind: "invalid-braced-quantifier"; readonly span: Span };

export type AtomEscape =
  | { readonly kind: "decimal"; readonly groupNumber: bigint; readonly span: Span }
  | { readonly kind: "character-class-escape"; readonly escape: CharacterClassEscape }
  | { readonly kind: "character-escape"; readonly escape: CharacterEscape }
  | { readonly kind: "named-backreference"; readonly name: GroupName; readonly span: Span };

export type CharacterEscapeForm = "control" | "control-letter" | "null" | "hex" | "unicode" | "legacy-octal" | "identity";

export type CharacterEscape = { readonly form: CharacterEscapeForm; readonly value: number; readonly span: Span };

export type PropertyExpression =
  | { readonly kind: "name-and-value"; readonly name: string; readonly value: string; readonly nameSpan: Span; readonly valueSpan: Span }
  | { readonly kind: "lone"; readonly text: string; readonly span: Span };

export type CharacterClassEscape =
  | { readonly kind: "builtin"; readonly letter: "d" | "D" | "s" | "S" | "w" | "W"; readonly span: Span }
  | { readonly kind: "property"; readonly negated: boolean; readonly expression: PropertyExpression; readonly span: Span };

export type IdentifierPosition = "start" | "part";

export type IdentifierCharacter =
  | { readonly kind: "character"; readonly position: IdentifierPosition; readonly codePoint: number; readonly span: Span }
  | { readonly kind: "escape"; readonly position: IdentifierPosition; readonly codePoint: number; readonly span: Span }
  | { readonly kind: "surrogate-pair"; readonly position: IdentifierPosition; readonly codePoint: number; readonly span: Span };

export type GroupName = { readonly characters: readonly IdentifierCharacter[]; readonly span: Span };

export type ClassEscape =
  | { readonly kind: "backspace"; readonly span: Span }
  | { readonly kind: "dash"; readonly span: Span }
  | { readonly kind: "control-letter"; readonly letter: number; readonly span: Span }
  | { readonly kind: "character-class-escape"; readonly escape: CharacterClassEscape }
  | { readonly kind: "character-escape"; readonly escape: CharacterEscape };

export type ClassAtom =
  | { readonly kind: "dash"; readonly span: Span }
  | { readonly kind: "character"; readonly value: number; readonly span: Span }
  | { readonly kind: "escape"; readonly escape: ClassEscape; readonly span: Span }
  | { readonly kind: "lone-backslash-before-c"; readonly span: Span };

export type ClassRangesItem =
  | { readonly kind: "atom"; readonly atom: ClassAtom }
  | { readonly kind: "range"; readonly from: ClassAtom; readonly to: ClassAtom; readonly span: Span };

export type ClassSetCharacter = { readonly value: number; readonly span: Span };

export type ClassString = { readonly characters: readonly ClassSetCharacter[]; readonly span: Span };

export type NestedClass =
  | { readonly kind: "class"; readonly negated: boolean; readonly contents: ClassContents; readonly span: Span }
  | { readonly kind: "escape"; readonly escape: CharacterClassEscape };

export type ClassSetOperand =
  | { readonly kind: "nested"; readonly nested: NestedClass }
  | { readonly kind: "string-disjunction"; readonly strings: readonly ClassString[]; readonly span: Span }
  | { readonly kind: "character"; readonly character: ClassSetCharacter };

export type ClassSetRange = { readonly kind: "range"; readonly from: ClassSetCharacter; readonly to: ClassSetCharacter; readonly span: Span };

export type ClassContents =
  | { readonly kind: "empty" }
  | { readonly kind: "ranges"; readonly items: readonly ClassRangesItem[] }
  | { readonly kind: "union"; readonly items: readonly (ClassSetRange | ClassSetOperand)[] }
  | { readonly kind: "intersection"; readonly operands: readonly ClassSetOperand[] }
  | { readonly kind: "subtraction"; readonly operands: readonly ClassSetOperand[] };

export type CharacterClass = { readonly negated: boolean; readonly contents: ClassContents; readonly span: Span };
