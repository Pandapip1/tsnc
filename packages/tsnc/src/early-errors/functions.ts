import ts from "typescript";
import { accessorErrors } from "./expressions.js";
import {
  duplicates,
  isAsync,
  isSimpleParameterList,
  isStatic,
  isTypeScriptOnly,
  jsParameters,
  lexicallyDeclaredNames,
  parameterNames,
  privateName,
  propName,
  useStrictDirective,
  type ClassMember,
} from "./semantics.js";
import { scopeErrors } from "./statements.js";
import { clause, error, type Clause, type Context, type EarlyError } from "./types.js";

const parameterLists = clause("sec-parameter-lists-static-semantics-early-errors", "Parameter Lists: Early Errors");
const parameterGrammar = clause("sec-parameter-lists", "Parameter Lists");
const functionDefinitions = clause("sec-function-definitions-static-semantics-early-errors", "Function Definitions: Early Errors");
const arrowFunctions = clause("sec-arrow-function-definitions-static-semantics-early-errors", "Arrow Function Definitions: Early Errors");
const methodDefinitions = clause("sec-method-definitions-static-semantics-early-errors", "Method Definitions: Early Errors");
const classDefinitions = clause("sec-class-definitions-static-semantics-early-errors", "Class Definitions: Early Errors");
const classGrammar = clause("sec-class-definitions", "Class Definitions");

export type FunctionNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration
  | ts.ConstructorDeclaration;

const isMethodLike = (node: FunctionNode): boolean =>
  ts.isMethodDeclaration(node) || ts.isAccessor(node) || ts.isConstructorDeclaration(node);

const generatorFunctions = clause("sec-generator-function-definitions-static-semantics-early-errors", "Generator Function Definitions: Early Errors");
const asyncGeneratorFunctions = clause(
  "sec-async-generator-function-definitions-static-semantics-early-errors",
  "Async Generator Function Definitions: Early Errors",
);
const asyncFunctions = clause("sec-async-function-definitions-static-semantics-early-errors", "Async Function Definitions: Early Errors");
const asyncArrowFunctions = clause("sec-async-arrow-function-definitions-static-semantics-early-errors", "Async Arrow Function Definitions: Early Errors");

export const functionClause = (node: FunctionNode): Clause => {
  const async = isAsync(node);
  if (ts.isArrowFunction(node)) return async ? asyncArrowFunctions : arrowFunctions;
  const generator = !ts.isAccessor(node) && !ts.isConstructorDeclaration(node) && node.asteriskToken !== undefined;
  if (async && generator) return asyncGeneratorFunctions;
  if (generator) return generatorFunctions;
  if (async) return asyncFunctions;
  return isMethodLike(node) ? methodDefinitions : functionDefinitions;
};

const ruleFor = functionClause;

const restErrors = (parameters: ts.NodeArray<ts.ParameterDeclaration>, ctx: Context): readonly EarlyError[] =>
  parameters.flatMap((parameter, index): readonly EarlyError[] => {
    if (parameter.dotDotDotToken === undefined) return [];
    const last = index === parameters.length - 1 && !parameters.hasTrailingComma;
    return [
      ...(last ? [] : [error(parameterGrammar, ctx.file, parameter, "a rest parameter must be last, with no trailing comma")]),
      ...(parameter.initializer === undefined ? [] : [error(parameterGrammar, ctx.file, parameter, "a rest parameter cannot have an initializer")]),
    ];
  });

export const checkFunction = (node: FunctionNode, ctx: Context): readonly EarlyError[] => {
  const body = node.body;
  const parameters = jsParameters(node.parameters);
  const simple = isSimpleParameterList(parameters);
  const unique = ts.isArrowFunction(node) || isMethodLike(node);
  const names = parameterNames(parameters);
  const rule = ruleFor(node);
  const duplicateErrors =
    unique || ctx.strict || !simple
      ? duplicates(names).map((binding) => error(parameterLists, ctx.file, binding.node, `duplicate parameter '${binding.name}'`))
      : [];
  const statements = body !== undefined && ts.isBlock(body) ? body.statements : [];
  const directive = useStrictDirective(ctx.file, statements);
  const useStrict =
    directive !== null && !simple
      ? [error(rule, ctx.file, directive.parent, "'use strict' is not allowed in a function with a non-simple parameter list")]
      : [];
  const lexical = new Set(lexicallyDeclaredNames(statements, "top").map((binding) => binding.name));
  const clash = names
    .filter((binding) => lexical.has(binding.name))
    .map((binding) => error(rule, ctx.file, binding.node, `parameter '${binding.name}' is also declared in the function body`));
  const accessor = ts.isAccessor(node) ? accessorErrors(node, parameters, ctx) : [];
  return [
    ...duplicateErrors,
    ...useStrict,
    ...clash,
    ...restErrors(node.parameters, ctx),
    ...accessor,
    ...scopeErrors(statements, "top", rule, ctx),
  ];
};

type PrivateEntry = { readonly name: string; readonly node: ts.Node; readonly kind: "get" | "set" | "other"; readonly isStatic: boolean };

const privateEntries = (members: readonly ts.ClassElement[]): readonly PrivateEntry[] =>
  members.flatMap((member): readonly PrivateEntry[] => {
    const name = privateName(member);
    if (name === null || member.name === undefined) return [];
    const kind = ts.isGetAccessorDeclaration(member) ? "get" : ts.isSetAccessorDeclaration(member) ? "set" : "other";
    return [{ name, node: member.name, kind, isStatic: isStatic(member) }];
  });

const privateDuplicateErrors = (members: readonly ts.ClassElement[], ctx: Context): readonly EarlyError[] => {
  const entries = privateEntries(members);
  return entries.flatMap((entry, index): readonly EarlyError[] => {
    const earlier = entries.slice(0, index).filter((other) => other.name === entry.name);
    if (earlier.length === 0) return [];
    const all = entries.filter((other) => other.name === entry.name);
    const pair =
      all.length === 2 &&
      all.some((other) => other.kind === "get") &&
      all.some((other) => other.kind === "set") &&
      all.every((other) => other.isStatic === entry.isStatic);
    return pair ? [] : [error(classDefinitions, ctx.file, entry.node, `private name ${entry.name} is declared more than once`)];
  });
};

const jsModifierErrors = (member: ts.ClassElement, ctx: Context): readonly EarlyError[] => {
  const modifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) ?? [] : [];
  return modifiers.flatMap((modifier): readonly EarlyError[] => {
    if (modifier.kind === ts.SyntaxKind.AsyncKeyword) {
      return ts.isMethodDeclaration(member) || ts.isConstructorDeclaration(member)
        ? []
        : [error(classGrammar, ctx.file, modifier, "'async' can only modify a method")];
    }
    if (modifier.kind === ts.SyntaxKind.ExportKeyword || modifier.kind === ts.SyntaxKind.DefaultKeyword || modifier.kind === ts.SyntaxKind.ConstKeyword) {
      return [error(classGrammar, ctx.file, modifier, `'${modifier.getText(ctx.file)}' cannot modify a class element`)];
    }
    return [];
  });
};

const isMethodDefinition = (member: ts.ClassElement): member is ts.MethodDeclaration | ts.AccessorDeclaration | ts.ConstructorDeclaration =>
  ts.isMethodDeclaration(member) || ts.isAccessor(member) || ts.isConstructorDeclaration(member);

const memberErrors = (member: ClassMember, ctx: Context): readonly EarlyError[] => {
  const name = propName(member);
  const at: ts.Node = ts.isConstructorDeclaration(member) ? member : member.name;
  const staticMember = isStatic(member);
  if (ts.isPropertyDeclaration(member)) {
    if (name === "constructor") return [error(classDefinitions, ctx.file, at, "a class field cannot be named 'constructor'")];
    return staticMember && name === "prototype"
      ? [error(classDefinitions, ctx.file, at, "a static class field cannot be named 'prototype'")]
      : [];
  }
  if (staticMember) {
    return name === "prototype" ? [error(classDefinitions, ctx.file, at, "a static method cannot be named 'prototype'")] : [];
  }
  if (name !== "constructor") return [];
  const special =
    ts.isAccessor(member) ||
    (ts.isMethodDeclaration(member) && (member.asteriskToken !== undefined || isAsync(member))) ||
    (ts.isConstructorDeclaration(member) && isAsync(member));
  return special ? [error(classDefinitions, ctx.file, at, "the class constructor cannot be a getter, setter, generator or async method")] : [];
};

export const checkClass = (node: ts.ClassLikeDeclaration, ctx: Context): readonly EarlyError[] => {
  const members = node.members.filter((member) => !isTypeScriptOnly(member));
  const constructors = members
    .filter(isMethodDefinition)
    .filter((member) => !isStatic(member) && propName(member) === "constructor")
    .slice(1);
  const hashConstructor = members.filter((member) => privateName(member) === "#constructor");
  return [
    ...constructors.map((member) => error(classDefinitions, ctx.file, member, "a class has more than one constructor")),
    ...privateDuplicateErrors(members, ctx),
    ...hashConstructor.map((member) => error(classDefinitions, ctx.file, member.name ?? member, "'#constructor' is not a valid private name")),
    ...members.flatMap((member) =>
      ts.isMethodDeclaration(member) || ts.isAccessor(member) || ts.isConstructorDeclaration(member) || ts.isPropertyDeclaration(member)
        ? memberErrors(member, ctx)
        : [],
    ),
    ...members.flatMap((member) => jsModifierErrors(member, ctx)),
  ];
};

export const checkStaticBlock = (node: ts.ClassStaticBlockDeclaration, ctx: Context): readonly EarlyError[] =>
  scopeErrors(node.body.statements, "top", classDefinitions, ctx);

export const hasHeritage = (node: ts.ClassLikeDeclaration): boolean =>
  (node.heritageClauses ?? []).some((heritage) => heritage.token === ts.SyntaxKind.ExtendsKeyword);

export const heritageExpression = (node: ts.ClassLikeDeclaration): ts.Expression | null => {
  const clause = (node.heritageClauses ?? []).find((heritage) => heritage.token === ts.SyntaxKind.ExtendsKeyword);
  const [type] = clause?.types ?? [];
  return type === undefined ? null : type.expression;
};
