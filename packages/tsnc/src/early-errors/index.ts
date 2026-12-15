import ts from "typescript";
import { checkExpression } from "./expressions.js";
import { checkClass, checkFunction, functionClause, checkStaticBlock, hasHeritage, heritageExpression, type FunctionNode } from "./functions.js";
import { checkLexical } from "./lexical.js";
import { checkSourceFile, placementErrors } from "./modules.js";
import { bodyContainsUseStrict, containsUseStrict, carriesNoJavaScript, declaredPrivateNames, isAsync, isStatic, isTypeScriptOnly, jsParameters } from "./semantics.js";
import { checkStatement, isLoopLabel } from "./statements.js";
import type { SourceKind } from "../goal.js";
import { clause, type Clause, type Context, type EarlyError } from "./types.js";

const scripts = clause("sec-scripts-static-semantics-early-errors", "Scripts: Early Errors");
const commonjsWrapper = clause("sec-function-definitions-static-semantics-early-errors", "Function Definitions: Early Errors");
const modules = clause("sec-module-semantics-static-semantics-early-errors", "Module Semantics: Early Errors");
const objectInitializer = clause("sec-object-initializer-static-semantics-early-errors", "Object Initializer: Early Errors");
const classDefinitions = clause("sec-class-definitions-static-semantics-early-errors", "Class Definitions: Early Errors");

export type { Clause, EarlyError } from "./types.js";

const children = (node: ts.Node): readonly ts.Node[] => {
  const found: ts.Node[] = [];
  ts.forEachChild(node, (child) => {
    found.push(child);
  });
  return found;
};

const rulesAt = (node: ts.Node, ctx: Context): readonly EarlyError[] => [
  ...checkLexical(node, ctx),
  ...checkExpression(node, ctx),
  ...checkStatement(node, ctx),
  ...placementErrors(node, ctx),
];

const isFunctionNode = (node: ts.Node): node is FunctionNode =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isGetAccessorDeclaration(node) ||
  ts.isSetAccessorDeclaration(node) ||
  ts.isConstructorDeclaration(node);

const functionScope = {
  awaitToken: true,
  return: true,
  parameters: null,
  labels: [],
  breakable: false,
  continuable: false,
} as const;

const enclosingOf = (node: FunctionNode, method: boolean): Clause =>
  !method ? functionClause(node) : ts.isObjectLiteralExpression(node.parent) ? objectInitializer : classDefinitions;

const visitFunction = (node: FunctionNode, outer: Context, method: boolean, derivedConstructor: boolean): readonly EarlyError[] => {
  const body = node.body;
  if (body === undefined) return [];
  const strict = outer.strict || bodyContainsUseStrict(outer.file, body);
  const async = isAsync(node);
  const generator = !ts.isArrowFunction(node) && !ts.isAccessor(node) && !ts.isConstructorDeclaration(node) && node.asteriskToken !== undefined;
  const inner: Context = ts.isArrowFunction(node)
    ? { ...outer, ...functionScope, strict, yield: false, await: async }
    : {
        ...outer,
        ...functionScope,
        strict,
        yield: generator,
        await: async,
        superProperty: method,
        superCall: derivedConstructor,
        newTarget: true,
        arguments: true,
        enclosing: enclosingOf(node, method),
      };
  const parameters: Context = ts.isArrowFunction(node)
    ? { ...inner, yield: outer.yield, await: async || outer.await, parameters: functionClause(node) }
    : { ...inner, parameters: functionClause(node) };
  const name =
    ts.isFunctionDeclaration(node) && node.name !== undefined
      ? visit(node.name, { ...outer, strict })
      : ts.isFunctionExpression(node) && node.name !== undefined
        ? visit(node.name, { ...outer, strict, yield: generator, await: async })
        : [];
  const statements = ts.isBlock(body) ? body.statements.flatMap((statement) => visit(statement, inner)) : visit(body, inner);
  return [
    ...checkFunction(node, inner),
    ...name,
    ...jsParameters(node.parameters).flatMap((parameter) => visit(parameter, parameters)),
    ...statements,
  ];
};

const visitClass = (node: ts.ClassLikeDeclaration, outer: Context): readonly EarlyError[] => {
  const strictOuter: Context = { ...outer, strict: true };
  const inner: Context = { ...strictOuter, privateNames: new Set([...outer.privateNames, ...declaredPrivateNames(node)]) };
  const derived = hasHeritage(node);
  const heritage = heritageExpression(node);
  const memberScope = {
    ...functionScope,
    return: false,
    superProperty: true,
    superCall: false,
    newTarget: true,
    arguments: false,
    enclosing: classDefinitions,
  } as const;
  const members = node.members.filter((member) => !isTypeScriptOnly(member)).flatMap((member): readonly EarlyError[] => {
    const name = [...decoratorsOf(member, inner), ...(member.name === undefined ? [] : visit(member.name, inner))];
    if (ts.isMethodDeclaration(member) || ts.isAccessor(member) || ts.isConstructorDeclaration(member)) {
      const constructs = ts.isConstructorDeclaration(member) && derived && !isStatic(member);
      return [...name, ...visitFunction(member, inner, true, constructs)];
    }
    if (ts.isPropertyDeclaration(member)) {
      const field: Context = { ...inner, ...memberScope, awaitToken: inner.awaitToken };
      return [...name, ...(member.initializer === undefined ? [] : visit(member.initializer, field))];
    }
    if (ts.isClassStaticBlockDeclaration(member)) {
      const block: Context = { ...inner, ...memberScope, yield: false, await: true, awaitToken: false };
      return [...checkStaticBlock(member, block), ...member.body.statements.flatMap((statement) => visit(statement, block))];
    }
    return name;
  });
  return [
    ...decoratorsOf(node, strictOuter),
    ...checkClass(node, strictOuter),
    ...(node.name === undefined ? [] : visit(node.name, strictOuter)),
    ...(heritage === null ? [] : visit(heritage, strictOuter)),
    ...members,
  ];
};

const decoratorsOf = (node: ts.Node, ctx: Context): readonly EarlyError[] =>
  (ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : []).flatMap((decorator) => visit(decorator.expression, ctx));

const namespaceScope = { return: false, parameters: null, labels: [], breakable: false, continuable: false } as const;

const descend = (node: ts.Node, ctx: Context): readonly EarlyError[] => {
  if (ts.isDecorator(node)) return visit(node.expression, ctx);
  if (ts.isEnumDeclaration(node)) {
    return node.members.flatMap((member) => [...visit(member.name, ctx), ...(member.initializer === undefined ? [] : visit(member.initializer, ctx))]);
  }
  if (ts.isModuleDeclaration(node)) {
    const body = node.body;
    if (body === undefined) return [];
    return ts.isModuleBlock(body) ? body.statements.flatMap((statement) => visit(statement, { ...ctx, ...namespaceScope })) : visit(body, ctx);
  }
  if (isFunctionNode(node)) {
    const method = !ts.isFunctionDeclaration(node) && !ts.isFunctionExpression(node) && !ts.isArrowFunction(node);
    const name = method && node.name !== undefined ? visit(node.name, ctx) : [];
    return [...name, ...visitFunction(node, ctx, method, false)];
  }
  if (ts.isClassLike(node)) return visitClass(node, ctx);
  if (ts.isLabeledStatement(node)) {
    const labelled: Context = { ...ctx, labels: [...ctx.labels, { name: node.label.text, iteration: isLoopLabel(node) }] };
    return [...visit(node.label, ctx), ...visit(node.statement, labelled)];
  }
  if (ts.isIterationStatement(node, false)) {
    const loop: Context = { ...ctx, breakable: true, continuable: true };
    return children(node).flatMap((child) => visit(child, child === node.statement ? loop : ctx));
  }
  if (ts.isSwitchStatement(node)) {
    return [...visit(node.expression, ctx), ...visit(node.caseBlock, { ...ctx, breakable: true })];
  }
  return children(node).flatMap((child) => visit(child, ctx));
};

const visit = (node: ts.Node, ctx: Context): readonly EarlyError[] =>
  carriesNoJavaScript(node) ? [] : [...rulesAt(node, ctx), ...descend(node, ctx)];

export const earlyErrors = (file: ts.SourceFile, kind: SourceKind): readonly EarlyError[] => {
  const goal = kind.goal;
  const commonjs = goal === "commonjs";
  const ctx: Context = {
    file,
    goal,
    strict: kind.goal === "module" || kind.strictness === "strict" || containsUseStrict(file, file.statements),
    yield: false,
    await: goal === "module",
    awaitToken: true,
    return: commonjs,
    parameters: null,
    superProperty: false,
    superCall: false,
    newTarget: commonjs,
    arguments: true,
    labels: [],
    breakable: false,
    continuable: false,
    privateNames: new Set(),
    enclosing: goal === "module" ? modules : commonjs ? commonjsWrapper : scripts,
  };
  const errors = [...checkSourceFile(file, ctx), ...file.statements.flatMap((statement) => visit(statement, ctx))];
  return [...errors].sort((a, b) => a.start - b.start || a.end - b.end);
};
