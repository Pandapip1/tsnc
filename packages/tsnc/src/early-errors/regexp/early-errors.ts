import { clause, type Clause } from "../types.js";
import { isUnicodeIDContinue, isUnicodeIDStart, isIdentifierPartChar, isIdentifierStartChar } from "./identifiers.js";
import { isPropertyValue, loneProperty, nonBinaryPropertyNamed } from "./properties.js";
import {
  atomsWithin,
  capturingGroupName,
  characterValue,
  classContentsMayContainStrings,
  countLeftCapturingParensWithin,
  groupSpecifiersThatMatch,
  groupSpecifiersWithin,
  isCharacterClass,
  mightBothParticipate,
  propertyMayContainStrings,
  termsWithin,
} from "./static-semantics.js";
import type {
  Atom,
  CharacterClass,
  CharacterClassEscape,
  ClassAtom,
  ClassContents,
  ClassSetOperand,
  ClassSetRange,
  ClassRangesItem,
  GroupName,
  IdentifierCharacter,
  Mode,
  Modifiers,
  NestedClass,
  Pattern,
  PropertyExpression,
  Quantifier,
  Span,
} from "./syntax.js";

export const patternEarlyErrors = clause("sec-patterns-static-semantics-early-errors", "Patterns: Early Errors");
export const annexBEarlyErrors = clause("sec-patterns-static-semantics-early-errors-annexb", "Regular Expressions Patterns: Early Errors (Annex B)");

export type PatternError = { readonly clause: Clause; readonly message: string; readonly span: Span };

const report = (rule: Clause, span: Span, message: string): PatternError => ({ clause: rule, message, span });

const maximumCapturingGroups = 2 ** 32 - 1;

const patternRules = (pattern: Pattern): readonly PatternError[] => {
  const tooMany =
    countLeftCapturingParensWithin(pattern) >= maximumCapturingGroups
      ? [report(patternEarlyErrors, pattern.span, "a pattern cannot have 2^32 - 1 or more capturing groups")]
      : [];
  const specifiers = groupSpecifiersWithin(pattern);
  const duplicates = specifiers.flatMap((y, index) =>
    specifiers
      .slice(0, index)
      .some((x) => capturingGroupName(x.name) === capturingGroupName(y.name) && mightBothParticipate(x, y))
      ? [report(patternEarlyErrors, y.name.span, `the capture group name '${capturingGroupName(y.name)}' is already used by a group that can participate in the same match`)]
      : [],
  );
  return [...tooMany, ...duplicates];
};

const quantifierPrefixRules = (quantifier: Quantifier): readonly PatternError[] =>
  quantifier.prefix.kind === "between" && quantifier.prefix.min > quantifier.prefix.max
    ? [report(patternEarlyErrors, quantifier.span, "the minimum of a braced quantifier is greater than its maximum")]
    : [];

const repeatedModifiers = (modifiers: Modifiers): readonly PatternError[] =>
  new Set(modifiers.letters).size === modifiers.letters.length
    ? []
    : [report(patternEarlyErrors, modifiers.span, "a regular expression modifier appears more than once")];

const modifierRules = (atom: Atom): readonly PatternError[] => {
  if (atom.kind === "modified-group") return repeatedModifiers(atom.add);
  if (atom.kind !== "modified-group-with-removal") return [];
  const bothEmpty =
    atom.add.letters.length === 0 && atom.remove.letters.length === 0
      ? [report(patternEarlyErrors, atom.span, "a modifier group must add or remove at least one modifier")]
      : [];
  const overlap = atom.add.letters.some((letter) => atom.remove.letters.includes(letter))
    ? [report(patternEarlyErrors, atom.remove.span, "a regular expression modifier is both added and removed")]
    : [];
  return [...bothEmpty, ...repeatedModifiers(atom.add), ...repeatedModifiers(atom.remove), ...overlap];
};

const identifierCharacterRules = (character: IdentifierCharacter): readonly PatternError[] => {
  if (character.kind === "character") return [];
  const valid =
    character.kind === "escape"
      ? character.position === "start"
        ? isIdentifierStartChar(character.codePoint)
        : isIdentifierPartChar(character.codePoint)
      : character.position === "start"
        ? isUnicodeIDStart(character.codePoint)
        : isUnicodeIDContinue(character.codePoint);
  return valid ? [] : [report(patternEarlyErrors, character.span, `U+${character.codePoint.toString(16).toUpperCase().padStart(4, "0")} cannot appear at this position in a capture group name`)];
};

const groupNameRules = (name: GroupName): readonly PatternError[] => name.characters.flatMap(identifierCharacterRules);

const propertyExpressionRules = (expression: PropertyExpression, mode: Mode): readonly PatternError[] => {
  if (expression.kind === "name-and-value") {
    const property = nonBinaryPropertyNamed(expression.name);
    if (property === null) return [report(patternEarlyErrors, expression.nameSpan, `'${expression.name}' is not a Unicode property name that takes a value`)];
    return isPropertyValue(property, expression.value)
      ? []
      : [report(patternEarlyErrors, expression.valueSpan, `'${expression.value}' is not a value of the Unicode property ${property}`)];
  }
  const lone = loneProperty(expression.text);
  if (lone === "unknown") {
    return [report(patternEarlyErrors, expression.span, `'${expression.text}' is not a General_Category value, a binary Unicode property or a binary property of strings`)];
  }
  return lone === "binary-property-of-strings" && mode !== "unicode-sets"
    ? [report(patternEarlyErrors, expression.span, `the property of strings '${expression.text}' needs the v flag`)]
    : [];
};

const characterClassEscapeRules = (escape: CharacterClassEscape, mode: Mode): readonly PatternError[] => {
  if (escape.kind === "builtin") return [];
  const strings =
    escape.negated && propertyMayContainStrings(escape.expression)
      ? [report(patternEarlyErrors, escape.span, "\\P{...} cannot name a property of strings")]
      : [];
  return [...propertyExpressionRules(escape.expression, mode), ...strings];
};

const classAtomRules = (atom: ClassAtom, mode: Mode): readonly PatternError[] =>
  atom.kind === "escape" && atom.escape.kind === "character-class-escape" ? characterClassEscapeRules(atom.escape.escape, mode) : [];

const classRangesItemRules = (item: ClassRangesItem, mode: Mode): readonly PatternError[] => {
  if (item.kind === "atom") return classAtomRules(item.atom, mode);
  const atoms = [...classAtomRules(item.from, mode), ...classAtomRules(item.to, mode)];
  const classes = isCharacterClass(item.from) || isCharacterClass(item.to);
  if (classes) {
    return mode === "legacy" ? atoms : [...atoms, report(patternEarlyErrors, item.span, "a class escape cannot be the end of a range")];
  }
  const from = characterValue(item.from);
  const to = characterValue(item.to);
  return from !== null && to !== null && from > to ? [...atoms, report(patternEarlyErrors, item.span, "range out of order in character class")] : atoms;
};

const classSetRangeRules = (range: ClassSetRange): readonly PatternError[] =>
  range.from.value > range.to.value ? [report(patternEarlyErrors, range.span, "range out of order in character class")] : [];

const nestedClassRules = (nested: NestedClass, mode: Mode): readonly PatternError[] => {
  if (nested.kind === "escape") return characterClassEscapeRules(nested.escape, mode);
  const strings =
    nested.negated && classContentsMayContainStrings(nested.contents)
      ? [report(patternEarlyErrors, nested.span, "a negated class cannot contain strings")]
      : [];
  return [...classContentsRules(nested.contents, mode), ...strings];
};

const classSetOperandRules = (operand: ClassSetOperand, mode: Mode): readonly PatternError[] =>
  operand.kind === "nested" ? nestedClassRules(operand.nested, mode) : [];

const classContentsRules = (contents: ClassContents, mode: Mode): readonly PatternError[] => {
  switch (contents.kind) {
    case "empty":
      return [];
    case "ranges":
      return contents.items.flatMap((item) => classRangesItemRules(item, mode));
    case "union":
      return contents.items.flatMap((item) => (item.kind === "range" ? classSetRangeRules(item) : classSetOperandRules(item, mode)));
    case "intersection":
    case "subtraction":
      return contents.operands.flatMap((operand) => classSetOperandRules(operand, mode));
  }
};

const characterClassRules = (characterClass: CharacterClass, mode: Mode): readonly PatternError[] => {
  const strings =
    characterClass.negated && classContentsMayContainStrings(characterClass.contents)
      ? [report(patternEarlyErrors, characterClass.span, "a negated class cannot contain strings")]
      : [];
  return [...classContentsRules(characterClass.contents, mode), ...strings];
};

const atomRules = (atom: Atom, pattern: Pattern, mode: Mode): readonly PatternError[] => {
  switch (atom.kind) {
    case "pattern-character":
    case "dot":
    case "lone-backslash-before-c":
      return [];
    case "invalid-braced-quantifier":
      return [report(annexBEarlyErrors, atom.span, "a braced quantifier needs something to repeat")];
    case "class":
      return characterClassRules(atom.characterClass, mode);
    case "capturing-group":
      return atom.name === null ? [] : groupNameRules(atom.name);
    case "modified-group":
    case "modified-group-with-removal":
      return modifierRules(atom);
    case "escape": {
      const escape = atom.escape;
      switch (escape.kind) {
        case "decimal":
          return escape.groupNumber > BigInt(countLeftCapturingParensWithin(pattern))
            ? [report(patternEarlyErrors, escape.span, `there is no capturing group number ${escape.groupNumber}`)]
            : [];
        case "named-backreference": {
          const unmatched =
            groupSpecifiersThatMatch(pattern, escape.name).length === 0
              ? [report(patternEarlyErrors, escape.name.span, `there is no capture group named '${capturingGroupName(escape.name)}'`)]
              : [];
          return [...groupNameRules(escape.name), ...unmatched];
        }
        case "character-class-escape":
          return characterClassEscapeRules(escape.escape, mode);
        case "character-escape":
          return [];
      }
    }
  }
};

export const patternErrors = (pattern: Pattern, mode: Mode): readonly PatternError[] => [
  ...patternRules(pattern),
  ...termsWithin(pattern).flatMap(({ term }) => (term.kind === "assertion" || term.quantifier === null ? [] : quantifierPrefixRules(term.quantifier))),
  ...atomsWithin(pattern).flatMap(({ atom }) => atomRules(atom, pattern, mode)),
];
