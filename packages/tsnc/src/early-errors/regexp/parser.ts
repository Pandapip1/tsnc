import { isIdentifierPartChar, isIdentifierStartChar } from "./identifiers.js";
import type {
  Alternative,
  Atom,
  AtomEscape,
  CharacterClass,
  CharacterClassEscape,
  CharacterEscape,
  ClassAtom,
  ClassContents,
  ClassEscape,
  ClassRangesItem,
  ClassSetCharacter,
  ClassSetOperand,
  ClassSetRange,
  ClassString,
  Disjunction,
  GroupName,
  IdentifierCharacter,
  IdentifierPosition,
  Lookaround,
  Modifiers,
  NestedClass,
  Pattern,
  PropertyExpression,
  Quantifier,
  QuantifierPrefix,
  Span,
  Term,
} from "./syntax.js";

export type PatternText = { readonly units: readonly number[]; readonly offsets: readonly number[] };

export type Grammar =
  | { readonly kind: "legacy"; readonly namedCaptureGroups: boolean; readonly capturingGroups: number }
  | { readonly kind: "unicode" }
  | { readonly kind: "unicode-sets" };

export type GrammarFailure = { readonly offset: number; readonly message: string };

export type ParseResult = { readonly kind: "parsed"; readonly pattern: Pattern } | { readonly kind: "failed"; readonly failure: GrammarFailure };

type Parsed<T> = { readonly node: T; readonly end: number } | null;

class GrammarError extends Error {
  readonly failure: GrammarFailure;
  constructor(failure: GrammarFailure) {
    super(failure.message);
    this.failure = failure;
  }
}

const code = (character: string): number => {
  const value = character.codePointAt(0);
  if (value === undefined) throw new Error("code() needs one character");
  return value;
};

const syntaxCharacters = new Set([..."^$\\.*+?()[]{}|"].map(code));
const extendedPatternExclusions = new Set([..."^$\\.*+?()[|"].map(code));
const controlEscapes = new Map([..."fnrtv"].map((letter, index) => [code(letter), [12, 10, 13, 9, 11][index] ?? 0]));
const builtinClassEscapes = new Set([..."dDsSwW"].map(code));
const modifierLetters = new Set([..."ims"].map(code));
const classSetSyntaxCharacters = new Set([..."()[]{}/-\\|"].map(code));
const classSetReservedDoublePunctuators = new Set([..."&!#$%*+,.:;<=>?@^`~"].map(code));
const classSetReservedPunctuators = new Set([..."&-!#%,:;<=>@`~"].map(code));

const isDecimalDigit = (unit: number): boolean => unit >= 0x30 && unit <= 0x39;
const isOctalDigit = (unit: number): boolean => unit >= 0x30 && unit <= 0x37;
const isHexDigit = (unit: number): boolean => isDecimalDigit(unit) || (unit >= 0x41 && unit <= 0x46) || (unit >= 0x61 && unit <= 0x66);
const isAsciiLetter = (unit: number): boolean => (unit >= 0x41 && unit <= 0x5a) || (unit >= 0x61 && unit <= 0x7a);
const isPropertyNameCharacter = (unit: number): boolean => isAsciiLetter(unit) || unit === code("_");
const isPropertyValueCharacter = (unit: number): boolean => isPropertyNameCharacter(unit) || isDecimalDigit(unit);
const isLeadSurrogate = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff;
const isTrailSurrogate = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff;
const surrogatePair = (lead: number, trail: number): number => (lead - 0xd800) * 0x400 + (trail - 0xdc00) + 0x10000;

export const parse = (text: PatternText, grammar: Grammar): ParseResult => {
  const { units, offsets } = text;
  const unicodeMode = grammar.kind !== "legacy";
  const namedCaptureGroups = grammar.kind === "legacy" ? grammar.namedCaptureGroups : true;
  let position = 0;

  const at = (index: number): number | null => units[index] ?? null;
  const matches = (index: number, predicate: (unit: number) => boolean): boolean => {
    const unit = at(index);
    return unit !== null && predicate(unit);
  };
  const is = (index: number, character: string): boolean => at(index) === code(character);
  const offset = (index: number): number => offsets[index] ?? offsets[offsets.length - 1] ?? 0;
  const spanOf = (start: number, end: number): Span => ({ start: offset(start), end: offset(end) });
  const fail = (index: number, message: string): never => {
    throw new GrammarError({ offset: offset(index), message });
  };
  const expect = (character: string, message: string): void => {
    if (!is(position, character)) fail(position, message);
    position += 1;
  };

  const digitsAt = (index: number): Parsed<bigint> => {
    let end = index;
    while (matches(end, isDecimalDigit)) end += 1;
    return end === index ? null : { node: BigInt(String.fromCodePoint(...units.slice(index, end))), end };
  };

  const hexValueAt = (index: number, count: number): Parsed<number> => {
    const digits = units.slice(index, index + count);
    return digits.length === count && digits.every(isHexDigit)
      ? { node: Number.parseInt(String.fromCodePoint(...digits), 16), end: index + count }
      : null;
  };

  const bracedQuantifierAt = (index: number): Parsed<QuantifierPrefix> => {
    if (!is(index, "{")) return null;
    const min = digitsAt(index + 1);
    if (min === null) return null;
    if (is(min.end, "}")) return { node: { kind: "exactly", count: min.node }, end: min.end + 1 };
    if (!is(min.end, ",")) return null;
    if (is(min.end + 1, "}")) return { node: { kind: "at-least", min: min.node }, end: min.end + 2 };
    const max = digitsAt(min.end + 1);
    if (max === null || !is(max.end, "}")) return null;
    return { node: { kind: "between", min: min.node, max: max.node }, end: max.end + 1 };
  };

  const quantifierAt = (index: number): Parsed<Quantifier> => {
    const simple: QuantifierPrefix | null = is(index, "*")
      ? { kind: "star" }
      : is(index, "+")
        ? { kind: "plus" }
        : is(index, "?")
          ? { kind: "question" }
          : null;
    const prefix: Parsed<QuantifierPrefix> = simple === null ? bracedQuantifierAt(index) : { node: simple, end: index + 1 };
    if (prefix === null) return null;
    const lazy = is(prefix.end, "?");
    const end = lazy ? prefix.end + 1 : prefix.end;
    return { node: { prefix: prefix.node, greedy: !lazy, span: spanOf(index, end) }, end };
  };

  const unicodeEscapeAt = (index: number, unicode: boolean): Parsed<number> => {
    if (!is(index, "u")) return null;
    if (unicode && is(index + 1, "{")) {
      const digits: number[] = [];
      let end = index + 2;
      for (let unit = at(end); unit !== null && isHexDigit(unit); unit = at(end)) {
        digits.push(unit);
        end += 1;
      }
      if (digits.length === 0 || !is(end, "}")) return null;
      const value = BigInt(`0x${String.fromCodePoint(...digits)}`);
      return value <= 0x10ffffn ? { node: Number(value), end: end + 1 } : null;
    }
    const first = hexValueAt(index + 1, 4);
    if (first === null) return null;
    if (unicode && isLeadSurrogate(first.node) && is(first.end, "\\") && is(first.end + 1, "u")) {
      const trail = hexValueAt(first.end + 2, 4);
      if (trail !== null && isTrailSurrogate(trail.node)) return { node: surrogatePair(first.node, trail.node), end: trail.end };
    }
    return first;
  };

  const legacyOctalAt = (index: number): Parsed<number> => {
    const first = at(index);
    if (first === null || !isOctalDigit(first)) return null;
    const limit = first <= code("3") ? 3 : 2;
    let end = index + 1;
    while (end - index < limit && matches(end, isOctalDigit)) end += 1;
    return { node: Number.parseInt(String.fromCodePoint(...units.slice(index, end)), 8), end };
  };

  const characterEscapeAt = (index: number): Parsed<CharacterEscape> => {
    const unit = at(index);
    if (unit === null) return null;
    const made = (form: CharacterEscape["form"], value: number, end: number): Parsed<CharacterEscape> => ({
      node: { form, value, span: spanOf(index - 1, end) },
      end,
    });
    const control = controlEscapes.get(unit);
    if (control !== undefined) return made("control", control, index + 1);
    const next = at(index + 1);
    if (unit === code("c") && next !== null && isAsciiLetter(next)) return made("control-letter", next % 32, index + 2);
    if (unit === code("0") && !matches(index + 1, isDecimalDigit)) return made("null", 0, index + 1);
    if (unit === code("x")) {
      const hex = hexValueAt(index + 1, 2);
      if (hex !== null) return made("hex", hex.node, hex.end);
    }
    const unicode = unicodeEscapeAt(index, unicodeMode);
    if (unicode !== null) return made("unicode", unicode.node, unicode.end);
    if (!unicodeMode) {
      const octal = legacyOctalAt(index);
      if (octal !== null) return made("legacy-octal", octal.node, octal.end);
    }
    const identity = unicodeMode
      ? syntaxCharacters.has(unit) || unit === code("/")
      : unit !== code("c") && !(namedCaptureGroups && unit === code("k"));
    return identity ? made("identity", unit, index + 1) : null;
  };

  const propertyExpressionAt = (index: number): Parsed<PropertyExpression> => {
    let end = index;
    while (matches(end, isPropertyValueCharacter)) end += 1;
    if (end === index) return null;
    const first = String.fromCodePoint(...units.slice(index, end));
    if (is(end, "}")) return { node: { kind: "lone", text: first, span: spanOf(index, end) }, end };
    if (!is(end, "=") || !units.slice(index, end).every(isPropertyNameCharacter)) return null;
    const valueStart = end + 1;
    let valueEnd = valueStart;
    while (matches(valueEnd, isPropertyValueCharacter)) valueEnd += 1;
    if (valueEnd === valueStart || !is(valueEnd, "}")) return null;
    return {
      node: {
        kind: "name-and-value",
        name: first,
        value: String.fromCodePoint(...units.slice(valueStart, valueEnd)),
        nameSpan: spanOf(index, end),
        valueSpan: spanOf(valueStart, valueEnd),
      },
      end: valueEnd,
    };
  };

  const characterClassEscapeAt = (index: number): Parsed<CharacterClassEscape> => {
    const unit = at(index);
    if (unit !== null && builtinClassEscapes.has(unit)) {
      const letter = String.fromCodePoint(unit) as "d" | "D" | "s" | "S" | "w" | "W";
      return { node: { kind: "builtin", letter, span: spanOf(index - 1, index + 1) }, end: index + 1 };
    }
    if (!unicodeMode || !(is(index, "p") || is(index, "P")) || !is(index + 1, "{")) return null;
    const expression = propertyExpressionAt(index + 2);
    if (expression === null) return null;
    return {
      node: { kind: "property", negated: is(index, "P"), expression: expression.node, span: spanOf(index - 1, expression.end + 1) },
      end: expression.end + 1,
    };
  };

  const identifierCharacterAt = (index: number, position: IdentifierPosition): Parsed<IdentifierCharacter> => {
    const unit = at(index);
    if (unit === null) return null;
    if (unit === code("\\")) {
      const escape = unicodeEscapeAt(index + 1, true);
      return escape === null ? null : { node: { kind: "escape", position, codePoint: escape.node, span: spanOf(index, escape.end) }, end: escape.end };
    }
    const trail = at(index + 1);
    if (!unicodeMode && isLeadSurrogate(unit) && trail !== null && isTrailSurrogate(trail)) {
      return {
        node: { kind: "surrogate-pair", position, codePoint: surrogatePair(unit, trail), span: spanOf(index, index + 2) },
        end: index + 2,
      };
    }
    const allowed = position === "start" ? isIdentifierStartChar(unit) : isIdentifierPartChar(unit);
    return allowed ? { node: { kind: "character", position, codePoint: unit, span: spanOf(index, index + 1) }, end: index + 1 } : null;
  };

  const groupNameAt = (index: number): Parsed<GroupName> => {
    if (!is(index, "<")) return null;
    const first = identifierCharacterAt(index + 1, "start");
    if (first === null) return null;
    const characters: IdentifierCharacter[] = [first.node];
    let end = first.end;
    while (!is(end, ">")) {
      const part = identifierCharacterAt(end, "part");
      if (part === null) return null;
      characters.push(part.node);
      end = part.end;
    }
    return { node: { characters, span: spanOf(index, end + 1) }, end: end + 1 };
  };

  const atomEscapeAt = (index: number): Parsed<AtomEscape> => {
    if (matches(index, (unit) => unit >= code("1") && unit <= code("9"))) {
      const digits = digitsAt(index);
      if (digits !== null && (unicodeMode || (grammar.kind === "legacy" && digits.node <= BigInt(grammar.capturingGroups)))) {
        return { node: { kind: "decimal", groupNumber: digits.node, span: spanOf(index - 1, digits.end) }, end: digits.end };
      }
    }
    const classEscape = characterClassEscapeAt(index);
    if (classEscape !== null) return { node: { kind: "character-class-escape", escape: classEscape.node }, end: classEscape.end };
    const characterEscape = characterEscapeAt(index);
    if (characterEscape !== null) return { node: { kind: "character-escape", escape: characterEscape.node }, end: characterEscape.end };
    if (namedCaptureGroups && is(index, "k")) {
      const name = groupNameAt(index + 1);
      if (name !== null) return { node: { kind: "named-backreference", name: name.node, span: spanOf(index - 1, name.end) }, end: name.end };
    }
    return null;
  };

  const classEscapeAt = (index: number): Parsed<ClassEscape> => {
    if (is(index, "b")) return { node: { kind: "backspace", span: spanOf(index - 1, index + 1) }, end: index + 1 };
    if (unicodeMode && is(index, "-")) return { node: { kind: "dash", span: spanOf(index - 1, index + 1) }, end: index + 1 };
    const letter = at(index + 1);
    if (!unicodeMode && is(index, "c") && letter !== null && (isDecimalDigit(letter) || letter === code("_"))) {
      return { node: { kind: "control-letter", letter, span: spanOf(index - 1, index + 2) }, end: index + 2 };
    }
    const classEscape = characterClassEscapeAt(index);
    if (classEscape !== null) return { node: { kind: "character-class-escape", escape: classEscape.node }, end: classEscape.end };
    const characterEscape = characterEscapeAt(index);
    if (characterEscape !== null) return { node: { kind: "character-escape", escape: characterEscape.node }, end: characterEscape.end };
    return null;
  };

  const classAtom = (): ClassAtom => {
    const start = position;
    const unit = at(position);
    if (unit === null) return fail(position, "unterminated character class");
    if (unit === code("-")) {
      position += 1;
      return { kind: "dash", span: spanOf(start, position) };
    }
    if (unit !== code("\\")) {
      position += 1;
      return { kind: "character", value: unit, span: spanOf(start, position) };
    }
    const escape = classEscapeAt(position + 1);
    if (escape !== null) {
      position = escape.end;
      return { kind: "escape", escape: escape.node, span: spanOf(start, position) };
    }
    if (!unicodeMode && is(position + 1, "c")) {
      position += 1;
      return { kind: "lone-backslash-before-c", span: spanOf(start, position) };
    }
    return fail(position, "invalid escape in character class");
  };

  const classRanges = (): ClassContents => {
    const items: ClassRangesItem[] = [];
    while (!is(position, "]")) {
      const start = position;
      const from = classAtom();
      if (is(position, "-") && at(position + 1) !== null && !is(position + 1, "]")) {
        position += 1;
        const to = classAtom();
        items.push({ kind: "range", from, to, span: spanOf(start, position) });
      } else {
        items.push({ kind: "atom", atom: from });
      }
    }
    return items.length === 0 ? { kind: "empty" } : { kind: "ranges", items };
  };

  const classSetCharacterAt = (index: number): Parsed<ClassSetCharacter> => {
    const unit = at(index);
    if (unit === null) return null;
    if (unit === code("\\")) {
      const escape = characterEscapeAt(index + 1);
      if (escape !== null) return { node: { value: escape.node.value, span: spanOf(index, escape.end) }, end: escape.end };
      const punctuator = at(index + 1);
      if (punctuator !== null && classSetReservedPunctuators.has(punctuator)) return { node: { value: punctuator, span: spanOf(index, index + 2) }, end: index + 2 };
      if (is(index + 1, "b")) return { node: { value: 8, span: spanOf(index, index + 2) }, end: index + 2 };
      return null;
    }
    if (classSetReservedDoublePunctuators.has(unit) && at(index + 1) === unit) return null;
    if (classSetSyntaxCharacters.has(unit)) return null;
    return { node: { value: unit, span: spanOf(index, index + 1) }, end: index + 1 };
  };

  const classSetCharacter = (): ClassSetCharacter => {
    const character = classSetCharacterAt(position);
    if (character === null) {
      return at(position) === null ? fail(position, "unterminated character class") : fail(position, "invalid character in a class set");
    }
    position = character.end;
    return character.node;
  };

  const classStringDisjunction = (start: number): ClassSetOperand => {
    const strings: ClassString[] = [];
    let stringStart = position;
    const characters: ClassSetCharacter[] = [];
    for (;;) {
      if (is(position, "|") || is(position, "}")) {
        strings.push({ characters: [...characters], span: spanOf(stringStart, position) });
        characters.length = 0;
        if (is(position, "}")) break;
        position += 1;
        stringStart = position;
      } else {
        characters.push(classSetCharacter());
      }
    }
    position += 1;
    return { kind: "string-disjunction", strings, span: spanOf(start, position) };
  };

  const classSetOperand = (): ClassSetOperand => {
    const start = position;
    if (is(position, "[")) return { kind: "nested", nested: nestedClass() };
    if (is(position, "\\")) {
      const escape = characterClassEscapeAt(position + 1);
      if (escape !== null) {
        position = escape.end;
        return { kind: "nested", nested: { kind: "escape", escape: escape.node } };
      }
      if (is(position + 1, "q") && is(position + 2, "{")) {
        position += 3;
        return classStringDisjunction(start);
      }
    }
    return { kind: "character", character: classSetCharacter() };
  };

  const isDoubled = (character: string): boolean => is(position, character) && is(position + 1, character);

  const classSetOperands = (first: ClassSetOperand, operator: string): readonly ClassSetOperand[] => {
    const operands = [first];
    while (isDoubled(operator)) {
      position += 2;
      if (operator === "&" && is(position, "&")) fail(position, "'&&&' is not a class set operator");
      operands.push(classSetOperand());
    }
    if (!is(position, "]")) fail(position, "class set operators cannot be mixed without nesting");
    return operands;
  };

  const classSetExpression = (): ClassContents => {
    if (is(position, "]")) return { kind: "empty" };
    const unionItem = (): ClassSetRange | ClassSetOperand => {
      const start = position;
      const operand = classSetOperand();
      if (operand.kind !== "character" || !is(position, "-") || is(position + 1, "-")) return operand;
      position += 1;
      const to = classSetCharacter();
      return { kind: "range", from: operand.character, to, span: spanOf(start, position) };
    };
    const first = unionItem();
    if (first.kind !== "range" && isDoubled("&")) return { kind: "intersection", operands: classSetOperands(first, "&") };
    if (first.kind !== "range" && isDoubled("-")) return { kind: "subtraction", operands: classSetOperands(first, "-") };
    const items = [first];
    while (!is(position, "]")) {
      if (at(position) === null) fail(position, "unterminated character class");
      if (isDoubled("&") || isDoubled("-")) fail(position, "class set operators cannot be mixed without nesting");
      items.push(unionItem());
    }
    return { kind: "union", items };
  };

  const classBody = (): { readonly negated: boolean; readonly contents: ClassContents } => {
    position += 1;
    const negated = is(position, "^");
    if (negated) position += 1;
    const contents = grammar.kind === "unicode-sets" ? classSetExpression() : classRanges();
    expect("]", "unterminated character class");
    return { negated, contents };
  };

  const nestedClass = (): NestedClass => {
    const start = position;
    const body = classBody();
    return { kind: "class", negated: body.negated, contents: body.contents, span: spanOf(start, position) };
  };

  const characterClass = (): CharacterClass => {
    const start = position;
    const body = classBody();
    return { negated: body.negated, contents: body.contents, span: spanOf(start, position) };
  };

  const modifiers = (): Modifiers => {
    const start = position;
    while (matches(position, (unit) => modifierLetters.has(unit))) position += 1;
    return { letters: units.slice(start, position).map((unit) => String.fromCodePoint(unit)), span: spanOf(start, position) };
  };

  const lookaroundAt = (index: number): { readonly direction: "ahead" | "behind"; readonly negated: boolean; readonly length: number } | null => {
    if (!is(index, "(") || !is(index + 1, "?")) return null;
    if (is(index + 2, "=") || is(index + 2, "!")) return { direction: "ahead", negated: is(index + 2, "!"), length: 3 };
    if (is(index + 2, "<") && (is(index + 3, "=") || is(index + 3, "!"))) return { direction: "behind", negated: is(index + 3, "!"), length: 4 };
    return null;
  };

  const lookaround = (): Lookaround | null => {
    const found = lookaroundAt(position);
    if (found === null) return null;
    const start = position;
    position += found.length;
    const body = disjunction();
    expect(")", "unterminated group");
    return { kind: "lookaround", direction: found.direction, negated: found.negated, disjunction: body, span: spanOf(start, position) };
  };

  const group = (): Atom => {
    const start = position;
    position += 1;
    if (!is(position, "?")) {
      const body = disjunction();
      expect(")", "unterminated group");
      return { kind: "capturing-group", name: null, disjunction: body, span: spanOf(start, position) };
    }
    position += 1;
    if (is(position, "<")) {
      const name = groupNameAt(position);
      if (name === null) return fail(position, "invalid capture group name");
      position = name.end;
      const body = disjunction();
      expect(")", "unterminated group");
      return { kind: "capturing-group", name: name.node, disjunction: body, span: spanOf(start, position) };
    }
    const add = modifiers();
    if (is(position, ":")) {
      position += 1;
      const body = disjunction();
      expect(")", "unterminated group");
      return { kind: "modified-group", add, disjunction: body, span: spanOf(start, position) };
    }
    if (!is(position, "-")) return fail(position, "invalid group");
    position += 1;
    const remove = modifiers();
    expect(":", "invalid group");
    const body = disjunction();
    expect(")", "unterminated group");
    return { kind: "modified-group-with-removal", add, remove, disjunction: body, span: spanOf(start, position) };
  };

  const escapeAtom = (): Atom | null => {
    const start = position;
    const escape = atomEscapeAt(position + 1);
    if (escape === null) return null;
    position = escape.end;
    return { kind: "escape", escape: escape.node, span: spanOf(start, position) };
  };

  const unexpected = (index: number): never => {
    const unit = at(index);
    if (unit === null) return fail(index, "unexpected end of pattern");
    if (unit === code(")")) return fail(index, "unmatched ')'");
    if (unit === code("*") || unit === code("+") || unit === code("?") || unit === code("{")) return fail(index, "nothing to repeat");
    if (unit === code("]") || unit === code("}")) return fail(index, "lone bracket");
    return fail(index, "invalid pattern character");
  };

  const atom = (): Atom => {
    const start = position;
    const unit = at(position);
    if (unit === null) return fail(position, "unexpected end of pattern");
    if (unit === code(".")) {
      position += 1;
      return { kind: "dot", span: spanOf(start, position) };
    }
    if (unit === code("\\")) return escapeAtom() ?? fail(position, at(position + 1) === null ? "'\\' at end of pattern" : "invalid escape");
    if (unit === code("[")) return { kind: "class", characterClass: characterClass() };
    if (unit === code("(")) return group();
    if (syntaxCharacters.has(unit)) return unexpected(position);
    position += 1;
    return { kind: "pattern-character", value: unit, span: spanOf(start, position) };
  };

  const extendedAtom = (): Atom => {
    const start = position;
    const unit = at(position);
    if (unit === null) return fail(position, "unexpected end of pattern");
    if (unit === code("\\")) {
      const escape = escapeAtom();
      if (escape !== null) return escape;
      if (is(position + 1, "c")) {
        position += 1;
        return { kind: "lone-backslash-before-c", span: spanOf(start, position) };
      }
      return fail(position, at(position + 1) === null ? "'\\' at end of pattern" : "invalid escape");
    }
    if (unit === code("{")) {
      const braced = bracedQuantifierAt(position);
      if (braced !== null) {
        position = braced.end;
        return { kind: "invalid-braced-quantifier", span: spanOf(start, position) };
      }
    }
    if (unit === code(".") || unit === code("[") || unit === code("(")) return atom();
    if (extendedPatternExclusions.has(unit)) return unexpected(position);
    position += 1;
    return { kind: "pattern-character", value: unit, span: spanOf(start, position) };
  };

  const simpleAssertion = (): Term | null => {
    const start = position;
    if (is(position, "^") || is(position, "$")) {
      position += 1;
      return { kind: "assertion", assertion: { kind: is(start, "^") ? "line-start" : "line-end", span: spanOf(start, position) } };
    }
    if (is(position, "\\") && (is(position + 1, "b") || is(position + 1, "B"))) {
      position += 2;
      return { kind: "assertion", assertion: { kind: "word-boundary", negated: is(start + 1, "B"), span: spanOf(start, position) } };
    }
    return null;
  };

  const quantifier = (): Quantifier | null => {
    const found = quantifierAt(position);
    if (found === null) return null;
    position = found.end;
    return found.node;
  };

  const term = (): Term => {
    const simple = simpleAssertion();
    if (simple !== null) return simple;
    const assertion = lookaround();
    if (assertion !== null) {
      if (unicodeMode || assertion.direction === "behind") return { kind: "assertion", assertion };
      const repeat = quantifier();
      return repeat === null ? { kind: "assertion", assertion } : { kind: "quantifiable-assertion", assertion, quantifier: repeat };
    }
    const parsed = unicodeMode ? atom() : extendedAtom();
    return { kind: "atom", atom: parsed, quantifier: quantifier() };
  };

  const alternative = (): Alternative => {
    const start = position;
    const terms: Term[] = [];
    while (at(position) !== null && !is(position, "|") && !is(position, ")")) terms.push(term());
    return { terms, span: spanOf(start, position) };
  };

  const disjunction = (): Disjunction => {
    const start = position;
    const alternatives = [alternative()];
    while (is(position, "|")) {
      position += 1;
      alternatives.push(alternative());
    }
    return { alternatives, span: spanOf(start, position) };
  };

  try {
    const body = disjunction();
    if (at(position) !== null) unexpected(position);
    return { kind: "parsed", pattern: { disjunction: body, span: spanOf(0, units.length) } };
  } catch (failure) {
    if (failure instanceof GrammarError) return { kind: "failed", failure: failure.failure };
    throw failure;
  }
};
