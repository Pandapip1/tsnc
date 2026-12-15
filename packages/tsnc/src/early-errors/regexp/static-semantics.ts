import { loneProperty } from "./properties.js";
import type {
  Atom,
  CharacterClassEscape,
  ClassAtom,
  ClassContents,
  ClassSetOperand,
  Disjunction,
  GroupName,
  NestedClass,
  Pattern,
  PropertyExpression,
  Term,
} from "./syntax.js";

export type Step = { readonly disjunction: Disjunction; readonly alternative: number };

export type Path = readonly Step[];

export type PlacedTerm = { readonly term: Term; readonly path: Path };

const innerDisjunction = (term: Term): Disjunction | null => {
  if (term.kind === "assertion") return term.assertion.kind === "lookaround" ? term.assertion.disjunction : null;
  if (term.kind === "quantifiable-assertion") return term.assertion.disjunction;
  const atom = term.atom;
  return atom.kind === "capturing-group" || atom.kind === "modified-group" || atom.kind === "modified-group-with-removal" ? atom.disjunction : null;
};

const termsWithinDisjunction = (disjunction: Disjunction, path: Path): readonly PlacedTerm[] =>
  disjunction.alternatives.flatMap((alternative, index) => {
    const inner: Path = [...path, { disjunction, alternative: index }];
    return alternative.terms.flatMap((term) => {
      const nested = innerDisjunction(term);
      return [{ term, path: inner }, ...(nested === null ? [] : termsWithinDisjunction(nested, inner))];
    });
  });

export const termsWithin = (pattern: Pattern): readonly PlacedTerm[] => termsWithinDisjunction(pattern.disjunction, []);

export const atomsWithin = (pattern: Pattern): readonly { readonly atom: Atom; readonly path: Path }[] =>
  termsWithin(pattern).flatMap(({ term, path }) => (term.kind === "atom" ? [{ atom: term.atom, path }] : []));

export const countLeftCapturingParensWithin = (pattern: Pattern): number =>
  atomsWithin(pattern).filter(({ atom }) => atom.kind === "capturing-group").length;

export type GroupSpecifier = { readonly name: GroupName; readonly path: Path };

export const groupSpecifiersWithin = (pattern: Pattern): readonly GroupSpecifier[] =>
  atomsWithin(pattern).flatMap(({ atom, path }) => (atom.kind === "capturing-group" && atom.name !== null ? [{ name: atom.name, path }] : []));

export const containsGroupName = (pattern: Pattern): boolean =>
  groupSpecifiersWithin(pattern).length > 0 ||
  atomsWithin(pattern).some(({ atom }) => atom.kind === "escape" && atom.escape.kind === "named-backreference");

export const capturingGroupName = (name: GroupName): string => String.fromCodePoint(...name.characters.map((character) => character.codePoint));

export const mightBothParticipate = (x: GroupSpecifier, y: GroupSpecifier): boolean =>
  !x.path.some((step) => y.path.some((other) => other.disjunction === step.disjunction && other.alternative !== step.alternative));

export const groupSpecifiersThatMatch = (pattern: Pattern, name: GroupName): readonly GroupSpecifier[] =>
  groupSpecifiersWithin(pattern).filter((specifier) => capturingGroupName(specifier.name) === capturingGroupName(name));

export const isCharacterClass = (atom: ClassAtom): boolean =>
  atom.kind === "escape" && atom.escape.kind === "character-class-escape";

export const characterValue = (atom: ClassAtom): number | null => {
  switch (atom.kind) {
    case "dash":
      return 0x2d;
    case "character":
      return atom.value;
    case "lone-backslash-before-c":
      return 0x5c;
    case "escape": {
      const escape = atom.escape;
      switch (escape.kind) {
        case "backspace":
          return 0x08;
        case "dash":
          return 0x2d;
        case "control-letter":
          return escape.letter % 32;
        case "character-escape":
          return escape.escape.value;
        case "character-class-escape":
          return null;
      }
    }
  }
};

export const propertyMayContainStrings = (expression: PropertyExpression): boolean =>
  expression.kind === "lone" && loneProperty(expression.text) === "binary-property-of-strings";

export const classEscapeMayContainStrings = (escape: CharacterClassEscape): boolean =>
  escape.kind === "property" && !escape.negated && propertyMayContainStrings(escape.expression);

const nestedMayContainStrings = (nested: NestedClass): boolean =>
  nested.kind === "escape" ? classEscapeMayContainStrings(nested.escape) : !nested.negated && classContentsMayContainStrings(nested.contents);

const operandMayContainStrings = (operand: ClassSetOperand): boolean => {
  switch (operand.kind) {
    case "nested":
      return nestedMayContainStrings(operand.nested);
    case "string-disjunction":
      return operand.strings.some((string) => string.characters.length !== 1);
    case "character":
      return false;
  }
};

export const classContentsMayContainStrings = (contents: ClassContents): boolean => {
  switch (contents.kind) {
    case "empty":
    case "ranges":
      return false;
    case "union":
      return contents.items.some((item) => item.kind !== "range" && operandMayContainStrings(item));
    case "intersection":
      return contents.operands.every(operandMayContainStrings);
    case "subtraction":
      return contents.operands[0] !== undefined && operandMayContainStrings(contents.operands[0]);
  }
};
