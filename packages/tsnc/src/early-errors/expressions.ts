import ts from "typescript";
import {
  assignmentTargetType,
  isInOptionalChain,
  isLiteralPattern,
  skipTypeScriptWrappers,
} from "./semantics.js";
import { clause, error, type Context, type EarlyError } from "./types.js";

const identifiers = clause("sec-identifiers-static-semantics-early-errors", "Identifiers: Early Errors");
const objectInitializer = clause("sec-object-initializer-static-semantics-early-errors", "Object Initializer: Early Errors");
const methodDefinitions = clause("sec-method-definitions", "Method Definitions");
const leftHandSide = clause("sec-left-hand-side-expressions-static-semantics-early-errors", "Left-Hand-Side Expressions: Early Errors");
const optionalChains = clause("sec-optional-chains", "Optional Chains");
const metaProperties = clause("sec-meta-properties", "Meta Properties");
const superKeyword = clause("sec-super-keyword", "The super Keyword");
const importCalls = clause("sec-import-calls", "Import Calls");
const updateExpressions = clause("sec-update-expressions-static-semantics-early-errors", "Update Expressions: Early Errors");
const deleteOperator = clause("sec-delete-operator-static-semantics-early-errors", "The delete Operator: Early Errors");
const exponentiation = clause("sec-exp-operator", "Exponentiation Operator");
const logicalOperators = clause("sec-binary-logical-operators", "Binary Logical Operators");
const assignmentOperators = clause("sec-assignment-operators-static-semantics-early-errors", "Assignment Operators: Early Errors");
const destructuringAssignment = clause(
  "sec-destructuring-assignment-static-semantics-early-errors",
  "Destructuring Assignment: Early Errors",
);
const arrowFunctions = clause("sec-arrow-function-definitions", "Arrow Function Definitions");
const generators = clause("sec-generator-function-definitions-static-semantics-early-errors", "Generator Function Definitions: Early Errors");
const asyncFunctions = clause("sec-async-function-definitions-static-semantics-early-errors", "Async Function Definitions: Early Errors");
const forInOf = clause("sec-for-in-and-for-of-statements-static-semantics-early-errors", "The for-in, for-of, and for-await-of Statements: Early Errors");
const classDefinitions = clause("sec-class-definitions-static-semantics-early-errors", "Class Definitions: Early Errors");
const scripts = clause("sec-scripts-static-semantics-early-errors", "Scripts: Early Errors");
const modules = clause("sec-module-semantics-static-semantics-early-errors", "Module Semantics: Early Errors");
const privateNames = clause("sec-private-names", "Private Names");

const reservedWords: ReadonlySet<string> = new Set([
  "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "enum",
  "export", "extends", "false", "finally", "for", "function", "if", "import", "in", "instanceof", "new", "null", "return",
  "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with", "yield",
]);

const strictReservedWords: ReadonlySet<string> = new Set([
  "implements", "interface", "let", "package", "private", "protected", "public", "static", "yield",
]);

export const isReservedWord = (name: string): boolean => reservedWords.has(name);

export const isStrictReservedWord = (name: string): boolean => strictReservedWords.has(name);

export type Role = "reference" | "binding" | "label" | "name";

const isNamePosition = (id: ts.Identifier, parent: ts.Node): boolean =>
  ((ts.isPropertyAccessExpression(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isGetAccessorDeclaration(parent) ||
    ts.isSetAccessorDeclaration(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isImportAttribute(parent)) &&
    parent.name === id) ||
  (ts.isBindingElement(parent) && parent.propertyName === id) ||
  (ts.isImportSpecifier(parent) && parent.propertyName === id) ||
  ts.isExportSpecifier(parent) ||
  ts.isMetaProperty(parent) ||
  ts.isNamespaceExport(parent);

const isBindingPosition = (id: ts.Identifier, parent: ts.Node): boolean =>
  (ts.isBindingElement(parent) ||
    ts.isVariableDeclaration(parent) ||
    ts.isParameter(parent) ||
    ts.isFunctionDeclaration(parent) ||
    ts.isFunctionExpression(parent) ||
    ts.isClassDeclaration(parent) ||
    ts.isClassExpression(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isImportSpecifier(parent)) &&
  parent.name === id;

export const roleOf = (id: ts.Identifier): Role => {
  const parent = id.parent;
  if (isNamePosition(id, parent)) return "name";
  if (isBindingPosition(id, parent)) return "binding";
  if (ts.isLabeledStatement(parent) || ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) return "label";
  return "reference";
};

export const identifierErrors = (id: ts.Identifier, role: Role, ctx: Context): readonly EarlyError[] => {
  if (role === "name") return [];
  const name = id.text;
  const at = (message: string): readonly EarlyError[] => [error(identifiers, ctx.file, id, message)];
  if (name === "yield") {
    if (ctx.strict) return at("'yield' is a reserved word in strict mode code");
    if (ctx.yield) return at("'yield' cannot be an identifier inside a generator");
    return [];
  }
  if (name === "await") {
    if (ctx.goal === "module") return at("'await' is a reserved word in module code");
    if (ctx.await) return at("'await' cannot be an identifier inside an async function, a class static block or module code");
    return [];
  }
  if (isReservedWord(name)) return at(`'${name}' is a reserved word`);
  if (ctx.strict && isStrictReservedWord(name)) return at(`'${name}' is a reserved word in strict mode code`);
  if (role === "binding" && ctx.strict && (name === "eval" || name === "arguments")) {
    return at(`'${name}' cannot be bound in strict mode code`);
  }
  if (role === "reference" && name === "arguments" && !ctx.arguments) {
    return [error(classDefinitions, ctx.file, id, "'arguments' cannot be used in a class field initializer or static block")];
  }
  return [];
};

const isProtoDefinition = (property: ts.ObjectLiteralElementLike): boolean =>
  ts.isPropertyAssignment(property) &&
  (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
  property.name.text === "__proto__";

const isPatternContainer = (container: ts.Node): boolean =>
  (ts.isArrayLiteralExpression(container) || ts.isObjectLiteralExpression(container)) && isAssignmentPattern(container);

export const isAssignmentPattern = (node: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression): boolean => {
  const parent = node.parent;
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === node) return true;
  if ((ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && parent.initializer === node) return true;
  if (ts.isArrayLiteralExpression(parent)) return isAssignmentPattern(parent);
  if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent) || ts.isPropertyAssignment(parent)) return isPatternContainer(parent.parent);
  return false;
};

export const isPatternDefault = (node: ts.BinaryExpression): boolean => {
  const parent = node.parent;
  if (ts.isArrayLiteralExpression(parent)) return isAssignmentPattern(parent);
  if (ts.isPropertyAssignment(parent) && parent.initializer === node) return isAssignmentPattern(parent.parent);
  return false;
};

const objectLiteralErrors = (node: ts.ObjectLiteralExpression, ctx: Context): readonly EarlyError[] => {
  const pattern = isAssignmentPattern(node);
  const protos = pattern ? [] : node.properties.filter(isProtoDefinition).slice(1);
  return [
    ...protos.map((property) => error(objectInitializer, ctx.file, property, "duplicate __proto__ property in an object literal")),
    ...node.properties.flatMap((property): readonly EarlyError[] => {
      const misplacedModifiers = (ts.canHaveModifiers(property) ? ts.getModifiers(property) ?? [] : []).filter(
        (modifier) => !(ts.isMethodDeclaration(property) && modifier.kind === ts.SyntaxKind.AsyncKeyword),
      );
      const prefixed =
        (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
        property.getStart(ctx.file) !== property.name.getStart(ctx.file);
      const modifierErrors = prefixed
        ? [error(objectInitializer, ctx.file, property, "only a method can have a prefix such as 'async' in an object literal")]
        : misplacedModifiers.map((modifier) =>
            error(objectInitializer, ctx.file, modifier, `'${modifier.getText(ctx.file)}' cannot modify an object literal property`),
          );
      const cover =
        !pattern && ts.isShorthandPropertyAssignment(property) && property.objectAssignmentInitializer !== undefined
          ? [error(objectInitializer, ctx.file, property, "a shorthand property with an initializer is only allowed in a destructuring pattern")]
          : [];
      const privateMember =
        property.name !== undefined && ts.isPrivateIdentifier(property.name)
          ? [error(objectInitializer, ctx.file, property.name, "an object literal cannot have private names")]
          : [];
      return [...modifierErrors, ...cover, ...privateMember];
    }),
  ];
};

export const accessorErrors = (node: ts.AccessorDeclaration, parameters: readonly ts.ParameterDeclaration[], ctx: Context): readonly EarlyError[] => {
  if (ts.isGetAccessorDeclaration(node)) {
    return parameters.length === 0 ? [] : [error(methodDefinitions, ctx.file, node.name, "a getter cannot have parameters")];
  }
  const [first] = parameters;
  if (parameters.length !== 1 || first === undefined) return [error(methodDefinitions, ctx.file, node.name, "a setter must have exactly one parameter")];
  return first.dotDotDotToken === undefined ? [] : [error(methodDefinitions, ctx.file, first, "a setter parameter cannot be a rest parameter")];
};

const targetErrors = (expression: ts.Expression, ctx: Context): readonly EarlyError[] => {
  if (isLiteralPattern(expression)) return patternErrors(skipTypeScriptWrappers(expression) as ts.ObjectLiteralExpression | ts.ArrayLiteralExpression, ctx);
  return assignmentTargetType(expression, ctx.strict) === "simple"
    ? []
    : [error(destructuringAssignment, ctx.file, expression, "invalid destructuring assignment target")];
};

const elementTarget = (element: ts.Expression, ctx: Context): readonly EarlyError[] =>
  ts.isBinaryExpression(element) && element.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ? targetErrors(element.left, ctx)
    : targetErrors(element, ctx);

const restPlacement = (
  elements: ts.NodeArray<ts.Node>,
  index: number,
  ctx: Context,
  node: ts.Node,
): readonly EarlyError[] =>
  index !== elements.length - 1 || elements.hasTrailingComma
    ? [error(destructuringAssignment, ctx.file, node, "a rest element must be last in a destructuring pattern, with no trailing comma")]
    : [];

export const patternErrors = (pattern: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression, ctx: Context): readonly EarlyError[] => {
  if (ts.isArrayLiteralExpression(pattern)) {
    return pattern.elements.flatMap((element, index): readonly EarlyError[] => {
      if (ts.isOmittedExpression(element)) return [];
      if (ts.isSpreadElement(element)) return [...restPlacement(pattern.elements, index, ctx, element), ...targetErrors(element.expression, ctx)];
      return elementTarget(element, ctx);
    });
  }
  return pattern.properties.flatMap((property, index): readonly EarlyError[] => {
    if (ts.isPropertyAssignment(property)) return elementTarget(property.initializer, ctx);
    if (ts.isShorthandPropertyAssignment(property)) {
      return assignmentTargetType(property.name, ctx.strict) === "simple"
        ? []
        : [error(destructuringAssignment, ctx.file, property.name, `'${property.name.text}' is not a valid assignment target`)];
    }
    if (ts.isSpreadAssignment(property)) {
      const literal = isLiteralPattern(property.expression)
        ? [error(destructuringAssignment, ctx.file, property.expression, "the target of an object rest property cannot be a pattern")]
        : targetErrors(property.expression, ctx);
      return [...restPlacement(pattern.properties, index, ctx, property), ...literal];
    }
    return [error(destructuringAssignment, ctx.file, property, "a method cannot appear in a destructuring pattern")];
  });
};

const isAssignmentOperator = (kind: ts.SyntaxKind): boolean =>
  kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;

const logicalAssignments: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

const assignmentErrors = (node: ts.BinaryExpression, ctx: Context): readonly EarlyError[] => {
  const operator = node.operatorToken.kind;
  if (operator === ts.SyntaxKind.EqualsToken) {
    if (isPatternDefault(node)) return [];
    if (isLiteralPattern(node.left) && !ts.isParenthesizedExpression(node.left)) {
      return patternErrors(skipTypeScriptWrappers(node.left) as ts.ObjectLiteralExpression | ts.ArrayLiteralExpression, ctx);
    }
    return assignmentTargetType(node.left, ctx.strict) === "invalid"
      ? [error(assignmentOperators, ctx.file, node.left, "invalid assignment target")]
      : [];
  }
  if (logicalAssignments.has(operator)) {
    return assignmentTargetType(node.left, ctx.strict) === "simple"
      ? []
      : [error(assignmentOperators, ctx.file, node.left, "invalid logical assignment target")];
  }
  return assignmentTargetType(node.left, ctx.strict) === "invalid"
    ? [error(assignmentOperators, ctx.file, node.left, "invalid assignment target")]
    : [];
};

export const forInOfTargetErrors = (initializer: ts.Expression, ctx: Context): readonly EarlyError[] => {
  if (isLiteralPattern(initializer) && !ts.isParenthesizedExpression(initializer)) {
    return patternErrors(skipTypeScriptWrappers(initializer) as ts.ObjectLiteralExpression | ts.ArrayLiteralExpression, ctx);
  }
  return assignmentTargetType(initializer, ctx.strict) === "invalid"
    ? [error(forInOf, ctx.file, initializer, "invalid for-in or for-of target")]
    : [];
};

const unaryOperators: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.TildeToken,
  ts.SyntaxKind.ExclamationToken,
]);

const isUnaryExpression = (node: ts.Expression): boolean =>
  (ts.isPrefixUnaryExpression(node) && unaryOperators.has(node.operator)) ||
  ts.isTypeOfExpression(node) ||
  ts.isDeleteExpression(node) ||
  ts.isVoidExpression(node) ||
  ts.isAwaitExpression(node) ||
  ts.isTypeAssertionExpression(node);

const isLogical = (node: ts.Expression, kinds: readonly ts.SyntaxKind[]): boolean =>
  ts.isBinaryExpression(node) && kinds.includes(node.operatorToken.kind);

const andOr: readonly ts.SyntaxKind[] = [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken];
const coalesce: readonly ts.SyntaxKind[] = [ts.SyntaxKind.QuestionQuestionToken];

const binaryErrors = (node: ts.BinaryExpression, ctx: Context): readonly EarlyError[] => {
  const operator = node.operatorToken.kind;
  if (isAssignmentOperator(operator)) return assignmentErrors(node, ctx);
  if (operator === ts.SyntaxKind.AsteriskAsteriskToken && isUnaryExpression(node.left)) {
    return [error(exponentiation, ctx.file, node.left, "a unary expression cannot be the base of '**' without parentheses")];
  }
  if (operator === ts.SyntaxKind.QuestionQuestionToken && (isLogical(node.left, andOr) || isLogical(node.right, andOr))) {
    return [error(logicalOperators, ctx.file, node, "'??' cannot be mixed with '&&' or '||' without parentheses")];
  }
  if (andOr.includes(operator) && (isLogical(node.left, coalesce) || isLogical(node.right, coalesce))) {
    return [error(logicalOperators, ctx.file, node, "'??' cannot be mixed with '&&' or '||' without parentheses")];
  }
  return [];
};

const privateIdentifierErrors = (node: ts.PrivateIdentifier, ctx: Context): readonly EarlyError[] => {
  const parent = node.parent;
  const declared = ctx.privateNames.has(node.text);
  const undeclared = (): readonly EarlyError[] =>
    declared ? [] : [error(ctx.goal === "module" ? modules : scripts, ctx.file, node, `private name ${node.text} is not declared in an enclosing class`)];
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return undeclared();
  if (ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.InKeyword) return undeclared();
  if (ts.isClassElement(parent) && parent.name === node && ts.isClassLike(parent.parent)) return [];
  if (ts.isObjectLiteralElement(parent)) return [];
  return [error(privateNames, ctx.file, node, `private name ${node.text} cannot appear here`)];
};

const strip = (expression: ts.Expression): ts.Expression => {
  const inner = skipTypeScriptWrappers(expression);
  return ts.isParenthesizedExpression(inner) ? strip(inner.expression) : inner;
};

const deleteErrors = (node: ts.DeleteExpression, ctx: Context): readonly EarlyError[] => {
  const operand = strip(node.expression);
  if (ctx.strict && ts.isIdentifier(operand)) {
    return [error(deleteOperator, ctx.file, node, "'delete' of an unqualified identifier is not allowed in strict mode code")];
  }
  if (ts.isPropertyAccessExpression(operand) && ts.isPrivateIdentifier(operand.name)) {
    return [error(deleteOperator, ctx.file, node, "a private member cannot be deleted")];
  }
  return [];
};

const superErrors = (node: ts.Node, ctx: Context): readonly EarlyError[] => {
  const parent = node.parent;
  const owner = ctx.enclosing;
  if (ts.isCallExpression(parent) && parent.expression === node) {
    return ctx.superCall ? [] : [error(owner, ctx.file, parent, "'super()' is only allowed in the constructor of a derived class")];
  }
  if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) {
    if (parent.questionDotToken !== undefined) return [error(superKeyword, ctx.file, parent, "'super' cannot start an optional chain")];
    if (ts.isPropertyAccessExpression(parent) && ts.isPrivateIdentifier(parent.name)) {
      return [error(superKeyword, ctx.file, parent, "'super' cannot be followed by a private name")];
    }
    return ctx.superProperty ? [] : [error(owner, ctx.file, parent, "'super' property access is only allowed in methods")];
  }
  return [error(superKeyword, ctx.file, node, "'super' must be followed by an argument list or a member access")];
};

const metaPropertyErrors = (node: ts.MetaProperty, ctx: Context): readonly EarlyError[] => {
  if (node.name.getText(ctx.file).includes("\\")) {
    return [error(metaProperties, ctx.file, node.name, "a meta property name cannot contain escape sequences")];
  }
  if (node.keywordToken === ts.SyntaxKind.NewKeyword) {
    if (node.name.text !== "target") return [error(metaProperties, ctx.file, node, `'new.${node.name.text}' is not a meta property`)];
    return ctx.newTarget ? [] : [error(ctx.enclosing, ctx.file, node, "'new.target' is only allowed in functions")];
  }
  if (node.name.text !== "meta") return [error(metaProperties, ctx.file, node, `'import.${node.name.text}' is not a meta property`)];
  return ctx.goal === "module" ? [] : [error(leftHandSide, ctx.file, node, "'import.meta' is only allowed in module code")];
};

const callErrors = (node: ts.CallExpression, ctx: Context): readonly EarlyError[] => {
  if (node.expression.kind !== ts.SyntaxKind.ImportKeyword) return [];
  const count = node.arguments.length;
  const spread = node.arguments.filter(ts.isSpreadElement);
  return [
    ...(count < 1 || count > 2 ? [error(importCalls, ctx.file, node, "'import()' takes one or two arguments")] : []),
    ...spread.map((argument) => error(importCalls, ctx.file, argument, "'import()' arguments cannot be spread")),
  ];
};

const newErrors = (node: ts.NewExpression, ctx: Context): readonly EarlyError[] => {
  const callee = skipTypeScriptWrappers(node.expression);
  if (isInOptionalChain(callee)) return [error(optionalChains, ctx.file, node, "an optional chain cannot be the target of 'new'")];
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return [error(importCalls, ctx.file, node, "'import' cannot be the target of 'new'")];
  return [];
};

const yieldErrors = (node: ts.YieldExpression, ctx: Context): readonly EarlyError[] => {
  if (!ctx.yield) return [error(generators, ctx.file, node, "'yield' expressions are only allowed in generators")];
  return ctx.parameters === null ? [] : [error(ctx.parameters, ctx.file, node, "'yield' expressions are not allowed in parameters")];
};

export const awaitAllowed = (node: ts.Node, ctx: Context, what: string): readonly EarlyError[] => {
  if (!ctx.await) return [error(asyncFunctions, ctx.file, node, `${what} is only allowed in async functions and module code`)];
  if (ctx.parameters !== null) return [error(ctx.parameters, ctx.file, node, `${what} is not allowed in parameters`)];
  if (!ctx.awaitToken) return [error(classDefinitions, ctx.file, node, `${what} is not allowed in a class static block`)];
  return [];
};

const lineTerminatorBefore = (file: ts.SourceFile, from: number, to: number): boolean => /[\n\r\u2028\u2029]/.test(file.text.slice(from, to));

const arrowErrors = (node: ts.ArrowFunction, ctx: Context): readonly EarlyError[] => {
  const arrow = node.equalsGreaterThanToken;
  const previous = node.parameters.end;
  const close = ctx.file.text.lastIndexOf(")", arrow.getStart(ctx.file));
  const headEnd = close >= previous ? close + 1 : previous;
  return lineTerminatorBefore(ctx.file, headEnd, arrow.getStart(ctx.file))
    ? [error(arrowFunctions, ctx.file, arrow, "a line terminator cannot come before '=>'")]
    : [];
};

export const checkExpression = (node: ts.Node, ctx: Context): readonly EarlyError[] => {
  if (ts.isArrowFunction(node)) return arrowErrors(node, ctx);
  if (ts.isIdentifier(node)) return identifierErrors(node, roleOf(node), ctx);
  if (ts.isPrivateIdentifier(node)) return privateIdentifierErrors(node, ctx);
  if (ts.isObjectLiteralExpression(node)) return objectLiteralErrors(node, ctx);
  if (ts.isBinaryExpression(node)) return binaryErrors(node, ctx);
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
    const update = node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken;
    return update && assignmentTargetType(node.operand, ctx.strict) === "invalid"
      ? [error(updateExpressions, ctx.file, node.operand, "invalid increment or decrement target")]
      : [];
  }
  if (ts.isDeleteExpression(node)) return deleteErrors(node, ctx);
  if (node.kind === ts.SyntaxKind.SuperKeyword) return superErrors(node, ctx);
  if (ts.isMetaProperty(node)) return metaPropertyErrors(node, ctx);
  if (ts.isCallExpression(node)) return callErrors(node, ctx);
  if (ts.isNewExpression(node)) return newErrors(node, ctx);
  if (ts.isTaggedTemplateExpression(node)) {
    return isInOptionalChain(node.tag) || isInOptionalChain(node)
      ? [error(leftHandSide, ctx.file, node, "a tagged template cannot be part of an optional chain")]
      : [];
  }
  if (ts.isYieldExpression(node)) return yieldErrors(node, ctx);
  if (ts.isAwaitExpression(node)) return awaitAllowed(node, ctx, "'await'");
  return [];
};
