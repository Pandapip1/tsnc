import ts from "typescript";
import { atSpan, type Diagnostic } from "../diagnostic.js";
import type { BinOp, UnaryOp } from "../ir/hir.js";
import type { BindingId, FileId, FuncId, Span } from "../ir/skeleton.js";
import { bindingId, fileId, funcId } from "../ir/skeleton.js";
import type { BindingKind, IntrinsicDef, MachineOrJs } from "../ir/tables.js";
import { err, ok, type Result } from "../result.js";
import { hintOf } from "./hints.js";
import type { Callee, Expr, FuncSyntax, GlobalDeclSyntax, Hoisted, Key, Stmt, Ty } from "./syntax.js";

export type Goal = "script" | "module" | "commonjs";
export type SourceKind = { readonly goal: Goal; readonly strictness: "strict" | "spec" };
export type HirSource = { readonly file: ts.SourceFile; readonly kind: SourceKind };

export type BindingDecl = { readonly name: string; readonly kind: BindingKind; readonly home: { readonly k: "ssa" } | { readonly k: "global" } };

export type ModuleSyntax = {
  readonly files: readonly { readonly path: string; readonly importsIntrinsics: boolean; readonly top: FuncId }[];
  readonly bindings: readonly BindingDecl[];
  readonly funcs: readonly FuncSyntax[];
};

type Errors = readonly Diagnostic[];
type R<T> = Result<T, Errors>;

const errorsOf = <T>(r: R<T>): Errors => (r.kind === "err" ? r.error : []);
const all = <T>(rs: readonly R<T>[]): R<readonly T[]> => {
  const errors = rs.flatMap(errorsOf);
  return errors.length > 0 ? err(errors) : ok(rs.flatMap((r) => (r.kind === "ok" ? [r.value] : [])));
};
const map = <A, B>(r: R<A>, f: (a: A) => B): R<B> => (r.kind === "ok" ? ok(f(r.value)) : r);
const map2 = <A, B, C>(a: R<A>, b: R<B>, f: (a: A, b: B) => C): R<C> =>
  a.kind === "ok" && b.kind === "ok" ? ok(f(a.value, b.value)) : err([...errorsOf(a), ...errorsOf(b)]);
const map3 = <A, B, C, D>(a: R<A>, b: R<B>, c: R<C>, f: (a: A, b: B, c: C) => D): R<D> =>
  map2(map2(a, b, (x, y) => [x, y] as const), c, ([x, y], z) => f(x, y, z));
const optional = <T>(r: R<T> | null): R<T | null> => r ?? ok(null);

type Res =
  | { readonly k: "binding"; readonly id: BindingId; readonly owner: FuncId; readonly ty: Ty | null; readonly constant: boolean }
  | { readonly k: "global" }
  | { readonly k: "intrinsic"; readonly def: IntrinsicDef }
  | { readonly k: "arguments" };

type Scope = { readonly names: ReadonlyMap<string, Res>; readonly parent: Scope | null };

const lookup = (scope: Scope | null, name: string): Res => {
  if (scope === null) return { k: "global" };
  return scope.names.get(name) ?? lookup(scope.parent, name);
};

const declare = (scope: Scope, name: string, res: Res): Scope => ({ names: new Map([...scope.names, [name, res]]), parent: scope.parent });

const child = (scope: Scope, entries: readonly (readonly [string, Res])[]): Scope => ({ names: new Map(entries), parent: scope });

type ModuleState = { readonly bindings: BindingDecl[]; readonly funcs: (FuncSyntax | null)[] };

type FileCtx = {
  readonly file: ts.SourceFile;
  readonly fileId: FileId;
  readonly checker: ts.TypeChecker;
  readonly intrinsics: readonly IntrinsicDef[];
  readonly m: ModuleState;
};

type FuncCtx = { readonly id: FuncId; readonly strict: boolean };

type Ctx = { readonly f: FileCtx; readonly fn: FuncCtx; readonly scope: Scope };

type Conv = { readonly expr: R<Expr>; readonly ty: Ty };

const JS: Ty = { k: "js" };

const KIND_NAMES: ReadonlyMap<number, string> = new Map(
  Object.entries(ts.SyntaxKind).flatMap(([name, value]) => (typeof value === "number" && !/^(First|Last)[A-Z]/.test(name) ? [[value, name] as const] : [])),
);

const kindWords = (node: ts.Node): string => {
  const name = KIND_NAMES.get(node.kind);
  if (name === undefined) throw new Error(`internal: syntax kind ${node.kind} has no name`);
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
};

const spanOf = (f: FileCtx, node: ts.Node): Span => ({ file: f.fileId, start: node.getStart(f.file), end: node.getEnd() });

const error = (f: FileCtx, node: ts.Node, message: string): Errors => [atSpan("error", message, f.file, node.getStart(f.file), node.getEnd())];

const nyi = <T>(f: FileCtx, node: ts.Node, construct: string): R<T> => err(error(f, node, `not yet implemented: ${construct}`));

const tyText = (t: Ty): string => (t.k === "js" ? "a JS value" : t.k === "machine" ? t.m : `cell<${t.kinds.join("|")}>`);

const conversion = <T>(f: FileCtx, node: ts.Node, from: Ty, to: Ty): R<T> => nyi(f, node, `conversion from ${tyText(from)} to ${tyText(to)}`);

const sameTy = (a: Ty, b: Ty): boolean =>
  a.k === "js"
    ? b.k === "js"
    : a.k === "machine"
      ? b.k === "machine" && a.m === b.m
      : b.k === "cell" && a.kinds.length === b.kinds.length && a.kinds.every((k) => b.kinds.includes(k));

const accepts = (param: MachineOrJs, ty: Ty): boolean =>
  param.k === "js" ? ty.k === "js" : param.k === "machine" ? ty.k === "machine" && ty.m === param.m : ty.k === "cell" && ty.kinds.every((k) => param.kinds.includes(k));

const tyOfParam = (p: MachineOrJs): Ty => (p.k === "ref" ? { k: "cell", kinds: p.kinds } : p);

const asJs = (ctx: Ctx, node: ts.Node, c: Conv): R<Expr> =>
  c.ty.k === "js" ? c.expr : err([...errorsOf(c.expr), ...errorsOf(conversion(ctx.f, node, c.ty, JS))]);

const skip = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isExpressionWithTypeArguments(node)
    ? skip(node.expression)
    : node;

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === kind);

const isDirective = (s: ts.Statement): s is ts.ExpressionStatement & { readonly expression: ts.StringLiteral } =>
  ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression);

const hasUseStrict = (file: ts.SourceFile, statements: readonly ts.Statement[]): boolean => {
  const end = statements.findIndex((s) => !isDirective(s));
  const prologue = end < 0 ? statements : statements.slice(0, end);
  return prologue.some((s) => isDirective(s) && ["'use strict'", '"use strict"'].includes(s.expression.getText(file)));
};

const BINARY: ReadonlyMap<ts.SyntaxKind, BinOp> = new Map<ts.SyntaxKind, BinOp>([
  [ts.SyntaxKind.PlusToken, "+"],
  [ts.SyntaxKind.MinusToken, "-"],
  [ts.SyntaxKind.AsteriskToken, "*"],
  [ts.SyntaxKind.SlashToken, "/"],
  [ts.SyntaxKind.PercentToken, "%"],
  [ts.SyntaxKind.AsteriskAsteriskToken, "**"],
  [ts.SyntaxKind.LessThanLessThanToken, "<<"],
  [ts.SyntaxKind.GreaterThanGreaterThanToken, ">>"],
  [ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken, ">>>"],
  [ts.SyntaxKind.AmpersandToken, "&"],
  [ts.SyntaxKind.BarToken, "|"],
  [ts.SyntaxKind.CaretToken, "^"],
  [ts.SyntaxKind.EqualsEqualsToken, "=="],
  [ts.SyntaxKind.ExclamationEqualsToken, "!="],
  [ts.SyntaxKind.EqualsEqualsEqualsToken, "==="],
  [ts.SyntaxKind.ExclamationEqualsEqualsToken, "!=="],
  [ts.SyntaxKind.LessThanToken, "<"],
  [ts.SyntaxKind.LessThanEqualsToken, "<="],
  [ts.SyntaxKind.GreaterThanToken, ">"],
  [ts.SyntaxKind.GreaterThanEqualsToken, ">="],
  [ts.SyntaxKind.InstanceOfKeyword, "instanceof"],
]);

const COMPOUND: ReadonlyMap<ts.SyntaxKind, BinOp> = new Map<ts.SyntaxKind, BinOp>([
  [ts.SyntaxKind.PlusEqualsToken, "+"],
  [ts.SyntaxKind.MinusEqualsToken, "-"],
  [ts.SyntaxKind.AsteriskEqualsToken, "*"],
  [ts.SyntaxKind.SlashEqualsToken, "/"],
  [ts.SyntaxKind.PercentEqualsToken, "%"],
  [ts.SyntaxKind.AsteriskAsteriskEqualsToken, "**"],
  [ts.SyntaxKind.LessThanLessThanEqualsToken, "<<"],
  [ts.SyntaxKind.GreaterThanGreaterThanEqualsToken, ">>"],
  [ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken, ">>>"],
  [ts.SyntaxKind.AmpersandEqualsToken, "&"],
  [ts.SyntaxKind.BarEqualsToken, "|"],
  [ts.SyntaxKind.CaretEqualsToken, "^"],
]);

const UNARY: ReadonlyMap<ts.SyntaxKind, UnaryOp> = new Map<ts.SyntaxKind, UnaryOp>([
  [ts.SyntaxKind.MinusToken, "neg"],
  [ts.SyntaxKind.PlusToken, "plus"],
  [ts.SyntaxKind.TildeToken, "bitnot"],
  [ts.SyntaxKind.ExclamationToken, "not"],
]);

const keyOfString = (s: string): Key => (/^(0|[1-9][0-9]*)$/.test(s) && Number(s) < 2 ** 32 - 1 ? { k: "index", i: Number(s) } : { k: "name", s });

const convertKey = (ctx: Ctx, node: ts.Expression): R<Key> => {
  const e = skip(node);
  if (ts.isNumericLiteral(e)) return ok(keyOfString(String(Number(e.text))));
  if (ts.isStringLiteral(e)) return ok(keyOfString(e.text));
  return map(asJs(ctx, node, convertExpr(ctx, node)), (v): Key => ({ k: "value", v }));
};

const fail = <T>(r: R<T>, errors: Errors): R<T> => err([...errorsOf(r), ...errors]);

const readIdentifier = (ctx: Ctx, node: ts.Identifier, typeofContext: boolean): Conv => {
  const res = lookup(ctx.scope, node.text);
  switch (res.k) {
    case "global":
      return { expr: ok<Expr>({ k: "global", name: node.text, typeofContext, span: spanOf(ctx.f, node), hint: hintOf(ctx.f.checker, node) }), ty: JS };
    case "intrinsic":
      return { expr: nyi(ctx.f, node, "intrinsic used as a value"), ty: JS };
    case "arguments":
      return { expr: nyi(ctx.f, node, "arguments object"), ty: JS };
    case "binding":
      if (res.owner !== ctx.fn.id) return { expr: nyi(ctx.f, node, `closure capture of ${node.text}`), ty: res.ty ?? JS };
      if (res.ty === null) return { expr: nyi(ctx.f, node, `read of ${node.text} before its initialisation`), ty: JS };
      return { expr: ok<Expr>({ k: "read", binding: res.id, ty: res.ty, span: spanOf(ctx.f, node) }), ty: res.ty };
  }
};

type Target = { readonly id: BindingId; readonly ty: Ty };

const writeTarget = (ctx: Ctx, node: ts.Expression): R<Target> => {
  const target = skip(node);
  if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) return nyi(ctx.f, target, "property assignment");
  if (!ts.isIdentifier(target)) return nyi(ctx.f, target, "destructuring assignment");
  const res = lookup(ctx.scope, target.text);
  switch (res.k) {
    case "global":
      return nyi(ctx.f, target, "assignment to a global");
    case "intrinsic":
      return nyi(ctx.f, target, "assignment to an intrinsic");
    case "arguments":
      return nyi(ctx.f, target, "arguments object");
    case "binding":
      if (res.owner !== ctx.fn.id) return nyi(ctx.f, target, `closure capture of ${target.text}`);
      if (res.ty === null) return nyi(ctx.f, target, `assignment to ${target.text} before its initialisation`);
      if (res.constant) return nyi(ctx.f, target, "assignment to a constant");
      return ok({ id: res.id, ty: res.ty });
  }
};

const compoundValue = (ctx: Ctx, node: ts.BinaryExpression, o: BinOp, t: Target, rhs: Conv): Conv => {
  const a = asJs(ctx, node.left, { expr: ok<Expr>({ k: "read", binding: t.id, ty: t.ty, span: spanOf(ctx.f, node.left) }), ty: t.ty });
  return {
    expr: map2(a, asJs(ctx, node.right, rhs), (x, b): Expr => ({ k: "binary", o, a: x, b, span: spanOf(ctx.f, node), hint: hintOf(ctx.f.checker, node) })),
    ty: JS,
  };
};

const convertAssignment = (ctx: Ctx, node: ts.BinaryExpression, op: BinOp | null): Conv => {
  const target = writeTarget(ctx, node.left);
  const rhs = convertExpr(ctx, node.right);
  if (target.kind === "err") return { expr: fail(rhs.expr, target.error), ty: op === null ? rhs.ty : JS };
  const t = target.value;
  if (op !== null && t.ty.k !== "js") return { expr: fail(rhs.expr, errorsOf(conversion(ctx.f, node.left, t.ty, JS))), ty: JS };
  const value = op === null ? rhs : compoundValue(ctx, node, op, t, rhs);
  const checked = sameTy(value.ty, t.ty) ? value.expr : fail(value.expr, errorsOf(conversion(ctx.f, node.right, value.ty, t.ty)));
  return { expr: map(checked, (v): Expr => ({ k: "assign", binding: t.id, value: v, span: spanOf(ctx.f, node) })), ty: value.ty };
};

const convertBinary = (ctx: Ctx, node: ts.BinaryExpression): Conv => {
  const kind = node.operatorToken.kind;
  if (kind === ts.SyntaxKind.EqualsToken) return convertAssignment(ctx, node, null);
  const compound = COMPOUND.get(kind);
  if (compound !== undefined) return convertAssignment(ctx, node, compound);
  const o = BINARY.get(kind);
  if (o === undefined) return { expr: nyi(ctx.f, node.operatorToken, `${node.operatorToken.getText(ctx.f.file)} operator`), ty: JS };
  return {
    expr: map2(asJs(ctx, node.left, convertExpr(ctx, node.left)), asJs(ctx, node.right, convertExpr(ctx, node.right)), (a, b): Expr => ({
      k: "binary",
      o,
      a,
      b,
      span: spanOf(ctx.f, node),
      hint: hintOf(ctx.f.checker, node),
    })),
    ty: JS,
  };
};

const operandCount = (f: FileCtx, node: ts.Node, def: IntrinsicDef): Errors => error(f, node, `intrinsic ${def.name} takes ${def.params.length} operands`);

const convertIntrinsicCall = (ctx: Ctx, node: ts.CallExpression, def: IntrinsicDef): Conv => {
  const ty: Ty = def.result === null ? JS : tyOfParam(def.result);
  if (node.arguments.length !== def.params.length) return { expr: err(operandCount(ctx.f, node, def)), ty };
  const args = node.arguments.map((a, i): R<Expr> => {
    const param = def.params[i];
    const c = convertExpr(ctx, a);
    if (param === undefined) return fail(c.expr, operandCount(ctx.f, a, def));
    return accepts(param, c.ty) ? c.expr : fail(c.expr, errorsOf(conversion(ctx.f, a, c.ty, tyOfParam(param))));
  });
  return { expr: map(all(args), (as): Expr => ({ k: "intrinsic", def, args: as, span: spanOf(ctx.f, node) })), ty };
};

const memberKey = (ctx: Ctx, node: ts.PropertyAccessExpression | ts.ElementAccessExpression): R<Key> => {
  if (ts.isOptionalChain(node)) return nyi(ctx.f, node, "optional chaining");
  if (ts.isElementAccessExpression(node)) return convertKey(ctx, node.argumentExpression);
  if (ts.isPrivateIdentifier(node.name)) return nyi(ctx.f, node.name, "private name");
  return ok<Key>({ k: "name", s: node.name.text });
};

const convertCall = (ctx: Ctx, node: ts.CallExpression): Conv => {
  const js = (expr: R<Expr>): Conv => ({ expr, ty: JS });
  if (ts.isOptionalChain(node)) return js(nyi(ctx.f, node, "optional chaining"));
  const callee = skip(node.expression);
  if (callee.kind === ts.SyntaxKind.SuperKeyword) return js(nyi(ctx.f, node, "super call"));
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return js(nyi(ctx.f, node, "dynamic import"));
  const spread = node.arguments.find(ts.isSpreadElement);
  if (spread !== undefined) return js(nyi(ctx.f, spread, "spread argument"));
  if (ts.isIdentifier(callee)) {
    const res = lookup(ctx.scope, callee.text);
    if (res.k === "intrinsic") return convertIntrinsicCall(ctx, node, res.def);
  }
  const fn: R<Callee> =
    ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)
      ? map2(asJs(ctx, callee.expression, convertExpr(ctx, callee.expression)), memberKey(ctx, callee), (obj, key): Callee => ({
          k: "method",
          obj,
          key,
          span: spanOf(ctx.f, callee),
          hint: hintOf(ctx.f.checker, callee),
        }))
      : map(asJs(ctx, callee, convertExpr(ctx, callee)), (f): Callee => ({ k: "plain", fn: f }));
  const args = all(node.arguments.map((a) => asJs(ctx, a, convertExpr(ctx, a))));
  return js(map2(fn, args, (c, as): Expr => ({ k: "call", callee: c, args: as, span: spanOf(ctx.f, node), hint: hintOf(ctx.f.checker, node) })));
};

const convertExpr = (ctx: Ctx, outer: ts.Expression): Conv => {
  const node = skip(outer);
  const js = (expr: R<Expr>): Conv => ({ expr, ty: JS });
  const here = spanOf(ctx.f, node);
  if (ts.isNumericLiteral(node)) return js(ok<Expr>({ k: "number", value: Number(node.text), span: here }));
  if (ts.isStringLiteral(node)) return js(ok<Expr>({ k: "string", value: node.text, span: here }));
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword)
    return js(ok<Expr>({ k: "bool", value: node.kind === ts.SyntaxKind.TrueKeyword, span: here }));
  if (node.kind === ts.SyntaxKind.NullKeyword) return js(ok<Expr>({ k: "null", span: here }));
  if (node.kind === ts.SyntaxKind.ThisKeyword) return js(nyi(ctx.f, node, "this"));
  if (ts.isIdentifier(node)) return readIdentifier(ctx, node, false);
  if (ts.isPrefixUnaryExpression(node)) {
    const o = UNARY.get(node.operator);
    if (o === undefined) return js(nyi(ctx.f, node, node.operator === ts.SyntaxKind.PlusPlusToken ? "increment" : "decrement"));
    return js(map(asJs(ctx, node.operand, convertExpr(ctx, node.operand)), (a): Expr => ({ k: "unary", o, a, span: here, hint: hintOf(ctx.f.checker, node) })));
  }
  if (ts.isPostfixUnaryExpression(node)) return js(nyi(ctx.f, node, node.operator === ts.SyntaxKind.PlusPlusToken ? "increment" : "decrement"));
  if (ts.isTypeOfExpression(node)) {
    const operand = skip(node.expression);
    const inner = ts.isIdentifier(operand) ? readIdentifier(ctx, operand, true) : convertExpr(ctx, node.expression);
    return js(map(asJs(ctx, node.expression, inner), (a): Expr => ({ k: "unary", o: "typeof", a, span: here, hint: hintOf(ctx.f.checker, node) })));
  }
  if (ts.isBinaryExpression(node)) return convertBinary(ctx, node);
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
    return js(
      map2(asJs(ctx, node.expression, convertExpr(ctx, node.expression)), memberKey(ctx, node), (obj, key): Expr => ({
        k: "getProp",
        obj,
        key,
        span: here,
        hint: hintOf(ctx.f.checker, node),
      })),
    );
  if (ts.isCallExpression(node)) return convertCall(ctx, node);
  return js(nyi(ctx.f, node, kindWords(node)));
};

type Level = "body" | "block";

type Declared =
  | { readonly kind: "let" | "const"; readonly name: string }
  | { readonly kind: "function"; readonly name: string; readonly node: ts.FunctionDeclaration; readonly body: ts.Block };

const declKind = (list: ts.VariableDeclarationList): "let" | "const" | "var" | "using" =>
  list.flags & ts.NodeFlags.Using ? "using" : list.flags & ts.NodeFlags.Const ? "const" : list.flags & ts.NodeFlags.Let ? "let" : "var";

const lexicalOf = (list: ts.VariableDeclarationList): readonly Declared[] => {
  const kind = declKind(list);
  return kind === "let" || kind === "const"
    ? list.declarations.flatMap((d): readonly Declared[] => (ts.isIdentifier(d.name) ? [{ kind, name: d.name.text }] : []))
    : [];
};

const declaredIn = (statements: readonly ts.Statement[], level: Level): readonly Declared[] =>
  statements.flatMap((s): readonly Declared[] => {
    if (ts.isVariableStatement(s) && !hasModifier(s, ts.SyntaxKind.DeclareKeyword)) return lexicalOf(s.declarationList);
    if (level === "body" && ts.isFunctionDeclaration(s) && s.body !== undefined && s.name !== undefined)
      return [{ kind: "function", name: s.name.text, node: s, body: s.body }];
    return [];
  });

const newBinding = (m: ModuleState, decl: BindingDecl): BindingId => {
  m.bindings.push(decl);
  return bindingId(m.bindings.length - 1);
};

const reserveFunc = (m: ModuleState): FuncId => {
  m.funcs.push(null);
  return funcId(m.funcs.length - 1);
};

type DeclOut = { readonly hoisted: Hoisted | null; readonly global: GlobalDeclSyntax };
type ListOut = { readonly decls: readonly DeclOut[]; readonly body: readonly Stmt[] };

const convertList = (ctx: Ctx, statements: readonly ts.Statement[], level: Level, globalFunctions: boolean): R<ListOut> => {
  const declared = declaredIn(statements, level).map((d) => {
    const global = d.kind === "function" && globalFunctions;
    const binding = newBinding(ctx.f.m, { name: d.name, kind: d.kind, home: global ? { k: "global" } : { k: "ssa" } });
    const res: Res = global
      ? { k: "global" }
      : { k: "binding", id: binding, owner: ctx.fn.id, ty: d.kind === "function" ? JS : null, constant: d.kind === "const" };
    return { d, binding, res };
  });
  const scope = child(
    ctx.scope,
    declared.map(({ d, res }) => [d.name, res] as const),
  );
  const inner: Ctx = { ...ctx, scope };
  const decls = all(
    declared.map(({ d, binding }): R<DeclOut> => {
      if (d.kind !== "function") return ok<DeclOut>({ hoisted: null, global: { name: d.name, kind: d.kind, fn: null } });
      return map(convertFunction(inner, d.node, d.name, d.body), (func): DeclOut => ({
        hoisted: { func, binding, span: spanOf(ctx.f, d.node) },
        global: { name: d.name, kind: "function", fn: func },
      }));
    }),
  );
  const folded = statements.reduce(
    (acc: { readonly out: readonly R<readonly Stmt[]>[]; readonly scope: Scope }, s) => {
      const r = convertStmt({ ...ctx, scope: acc.scope }, s, level);
      return { out: [...acc.out, r.stmts], scope: r.scope };
    },
    { out: [], scope },
  );
  return map2(decls, all(folded.out), (ds, body) => ({ decls: ds, body: body.flat() }));
};

const convertBlock = (ctx: Ctx, statement: ts.Statement): R<readonly Stmt[]> =>
  map(convertList(ctx, ts.isBlock(statement) ? statement.statements : [statement], "block", false), (l) => l.body);

type StmtOut = { readonly stmts: R<readonly Stmt[]>; readonly scope: Scope };

const none = (scope: Scope): StmtOut => ({ stmts: ok([]), scope });

const convertDeclarations = (ctx: Ctx, list: ts.VariableDeclarationList): StmtOut => {
  const kind = declKind(list);
  if (kind === "var") return { stmts: nyi(ctx.f, list, "var declaration"), scope: ctx.scope };
  if (kind === "using") return { stmts: nyi(ctx.f, list, "using declaration"), scope: ctx.scope };
  return list.declarations.reduce(
    (acc: StmtOut, d): StmtOut => {
      if (!ts.isIdentifier(d.name)) return { stmts: fail(acc.stmts, errorsOf(nyi(ctx.f, d.name, "destructuring declaration"))), scope: acc.scope };
      const res = lookup(acc.scope, d.name.text);
      if (res.k !== "binding") throw new Error(`internal: ${d.name.text} was not declared in its scope`);
      const init = d.initializer === undefined ? null : convertExpr({ ...ctx, scope: acc.scope }, d.initializer);
      const ty = init === null ? JS : init.ty;
      const stmt = map(optional(init === null ? null : init.expr), (e): Stmt => ({ k: "let", binding: res.id, ty, init: e, span: spanOf(ctx.f, d) }));
      return { stmts: map2(acc.stmts, stmt, (a, s) => [...a, s]), scope: declare(acc.scope, d.name.text, { ...res, ty }) };
    },
    { stmts: ok([]), scope: ctx.scope },
  );
};

const condition = (ctx: Ctx, node: ts.Expression): R<Expr> => asJs(ctx, node, convertExpr(ctx, node));

const convertFor = (ctx: Ctx, node: ts.ForStatement): R<readonly Stmt[]> => {
  const init = node.initializer;
  const declared = init !== undefined && ts.isVariableDeclarationList(init) ? lexicalOf(init) : [];
  const entries = declared.map((d): readonly [string, Res] => [
    d.name,
    { k: "binding", id: newBinding(ctx.f.m, { name: d.name, kind: d.kind, home: { k: "ssa" } }), owner: ctx.fn.id, ty: null, constant: d.kind === "const" },
  ]);
  const head: Ctx = { ...ctx, scope: child(ctx.scope, entries) };
  const initOut: StmtOut =
    init === undefined
      ? none(head.scope)
      : ts.isVariableDeclarationList(init)
        ? convertDeclarations(head, init)
        : { stmts: map(convertExpr(head, init).expr, (e): readonly Stmt[] => [{ k: "expr", e }]), scope: head.scope };
  const loop: Ctx = { ...head, scope: initOut.scope };
  const test = optional(node.condition === undefined ? null : condition(loop, node.condition));
  const update = optional(node.incrementor === undefined ? null : convertExpr(loop, node.incrementor).expr);
  const body = convertBlock(loop, node.statement);
  return map3(map2(initOut.stmts, test, (i, t) => [i, t] as const), update, body, ([i, t], u, b): readonly Stmt[] => [
    { k: "for", init: i, test: t, update: u, body: b },
  ]);
};

const convertReturn = (ctx: Ctx, node: ts.ReturnStatement): R<readonly Stmt[]> => {
  const here = spanOf(ctx.f, node);
  if (node.expression === undefined) return ok<readonly Stmt[]>([{ k: "return", value: null, span: here }]);
  return map(asJs(ctx, node.expression, convertExpr(ctx, node.expression)), (v): readonly Stmt[] =>
    ctx.fn.strict && v.k === "call" ? [{ k: "tailCall", call: v }] : [{ k: "return", value: v, span: here }],
  );
};

const isIntrinsicImport = (node: ts.ImportDeclaration): boolean => ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === INTRINSICS_MODULE;

export const INTRINSICS_MODULE = "tsnc:intrinsics";

const convertStmt = (ctx: Ctx, node: ts.Statement, level: Level): StmtOut => {
  const just = (stmts: R<readonly Stmt[]>): StmtOut => ({ stmts, scope: ctx.scope });
  const unsupported = (construct: string): StmtOut => just(nyi(ctx.f, node, construct));
  if (hasModifier(node, ts.SyntaxKind.DeclareKeyword)) return none(ctx.scope);
  if (hasModifier(node, ts.SyntaxKind.ExportKeyword)) return unsupported("export");
  if (ts.isExpressionStatement(node)) return just(map(convertExpr(ctx, node.expression).expr, (e): readonly Stmt[] => [{ k: "expr", e }]));
  if (ts.isVariableStatement(node)) return convertDeclarations(ctx, node.declarationList);
  if (ts.isFunctionDeclaration(node)) return level === "body" || node.body === undefined ? none(ctx.scope) : unsupported("function declaration in a block");
  if (ts.isIfStatement(node))
    return just(
      map3(
        condition(ctx, node.expression),
        convertBlock(ctx, node.thenStatement),
        node.elseStatement === undefined ? ok([]) : convertBlock(ctx, node.elseStatement),
        (test, then, els): readonly Stmt[] => [{ k: "if", test, then, else: els }],
      ),
    );
  if (ts.isWhileStatement(node))
    return just(map2(condition(ctx, node.expression), convertBlock(ctx, node.statement), (test, body): readonly Stmt[] => [{ k: "while", test, body }]));
  if (ts.isForStatement(node)) return just(convertFor(ctx, node));
  if (ts.isBlock(node)) return just(convertBlock(ctx, node));
  if (ts.isReturnStatement(node)) return just(convertReturn(ctx, node));
  if (ts.isBreakStatement(node)) return node.label === undefined ? just(ok<readonly Stmt[]>([{ k: "break" }])) : unsupported("labelled break");
  if (ts.isContinueStatement(node)) return node.label === undefined ? just(ok<readonly Stmt[]>([{ k: "continue" }])) : unsupported("labelled continue");
  if (ts.isEmptyStatement(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return none(ctx.scope);
  if (ts.isImportDeclaration(node))
    return isIntrinsicImport(node) || node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword ? none(ctx.scope) : unsupported("import declaration");
  if (ts.isExportDeclaration(node)) {
    const empty =
      node.moduleSpecifier === undefined && node.exportClause !== undefined && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length === 0;
    return node.isTypeOnly || empty ? none(ctx.scope) : unsupported("export declaration");
  }
  return unsupported(kindWords(node));
};

const convertFunction = (ctx: Ctx, node: ts.FunctionDeclaration, name: string, body: ts.Block): R<FuncId> => {
  if (node.asteriskToken !== undefined) return nyi(ctx.f, node, "generator function");
  if (hasModifier(node, ts.SyntaxKind.AsyncKeyword)) return nyi(ctx.f, node, "async function");
  const id = reserveFunc(ctx.f.m);
  const strict = ctx.fn.strict || hasUseStrict(ctx.f.file, body.statements);
  const params = all(
    node.parameters
      .filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"))
      .map((p): R<readonly [string, BindingId]> => {
        if (p.dotDotDotToken !== undefined) return nyi(ctx.f, p, "rest parameter");
        if (p.initializer !== undefined) return nyi(ctx.f, p, "default parameter");
        if (!ts.isIdentifier(p.name)) return nyi(ctx.f, p.name, "destructuring parameter");
        return ok([p.name.text, newBinding(ctx.f.m, { name: p.name.text, kind: "param", home: { k: "ssa" } })] as const);
      }),
  );
  const fn: FuncCtx = { id, strict };
  const paramEntries = (params.kind === "ok" ? params.value : []).map(([n, b]): readonly [string, Res] => [n, { k: "binding", id: b, owner: id, ty: JS, constant: false }]);
  const scope = child(ctx.scope, [["arguments", { k: "arguments" }], ...paramEntries]);
  const here = spanOf(ctx.f, node);
  const result = map2(params, convertList({ f: ctx.f, fn, scope }, body.statements, "body", false), (ps, list): FuncSyntax => ({
    id,
    name,
    kind: { k: "normal", strict, thisMode: strict ? "strict" : "sloppy", constructorKind: "base" },
    params: ps.map(([, b]) => b),
    prologue: { hoisted: list.decls.flatMap((d) => (d.hoisted === null ? [] : [d.hoisted])), globals: null, span: here },
    body: list.body,
    span: here,
  }));
  if (result.kind === "ok") ctx.f.m.funcs[id] = result.value;
  return map(result, () => id);
};

const isValueImport = (checker: ts.TypeChecker, el: ts.ImportSpecifier): boolean => {
  const symbol = checker.getSymbolAtLocation(el.name);
  return symbol === undefined || (checker.getAliasedSymbol(symbol).flags & ts.SymbolFlags.Value) !== 0;
};

type Entry = readonly [string, Res];

const importEntries = (f: FileCtx, s: ts.ImportDeclaration): R<readonly Entry[]> => {
  const clause = s.importClause;
  if (clause === undefined || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return ok([]);
  if (clause.phaseModifier !== undefined) return nyi(f, s, "deferred import");
  if (clause.name !== undefined) return nyi(f, clause.name, `default import from ${INTRINSICS_MODULE}`);
  const named = clause.namedBindings;
  if (named === undefined) return ok([]);
  if (ts.isNamespaceImport(named)) return nyi(f, named, `namespace import of ${INTRINSICS_MODULE}`);
  return all(
    named.elements
      .filter((el) => !el.isTypeOnly && isValueImport(f.checker, el))
      .map((el): R<Entry> => {
        const imported = (el.propertyName ?? el.name).text;
        const def = f.intrinsics.find((d) => d.name === imported);
        return def === undefined ? err(error(f, el, `${INTRINSICS_MODULE} has no intrinsic named ${imported}`)) : ok([el.name.text, { k: "intrinsic", def }] as const);
      }),
  );
};

const intrinsicImports = (f: FileCtx): R<readonly Entry[]> =>
  map(
    all(f.file.statements.filter((s): s is ts.ImportDeclaration => ts.isImportDeclaration(s) && isIntrinsicImport(s)).map((s) => importEntries(f, s))),
    (xs) => xs.flat(),
  );

const importsIntrinsics = (file: ts.SourceFile): boolean =>
  file.statements.some((s) => ts.isImportDeclaration(s) && isIntrinsicImport(s) && s.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword);

const convertFile = (f: FileCtx, kind: SourceKind): R<FuncId> => {
  if (kind.goal === "commonjs") return nyi(f, f.file, "CommonJS module");
  const module = kind.goal === "module";
  const id = reserveFunc(f.m);
  const strict = kind.strictness === "strict" || module || hasUseStrict(f.file, f.file.statements);
  const imports = module ? intrinsicImports(f) : ok([]);
  const scope: Scope = { names: new Map(imports.kind === "ok" ? imports.value : []), parent: null };
  const here: Span = { file: f.fileId, start: 0, end: f.file.text.length };
  const result = map2(imports, convertList({ f, fn: { id, strict }, scope }, f.file.statements, "body", !module), (_, list): FuncSyntax => ({
    id,
    name: f.file.fileName,
    kind: module ? { k: "module", topLevelAwait: false } : { k: "script" },
    params: [],
    prologue: {
      hoisted: list.decls.flatMap((d) => (d.hoisted === null ? [] : [d.hoisted])),
      globals: module ? null : list.decls.map((d) => d.global),
      span: here,
    },
    body: list.body,
    span: here,
  }));
  if (result.kind === "ok") f.m.funcs[id] = result.value;
  return map(result, () => id);
};

export const convertModule = (sources: readonly HirSource[], checker: ts.TypeChecker, intrinsics: readonly IntrinsicDef[]): R<ModuleSyntax> => {
  const m: ModuleState = { bindings: [], funcs: [] };
  const files = all(
    sources.map((s, i) =>
      map(convertFile({ file: s.file, fileId: fileId(i), checker, intrinsics, m }, s.kind), (top) => ({
        path: s.file.fileName,
        importsIntrinsics: importsIntrinsics(s.file),
        top,
      })),
    ),
  );
  return map(files, (fs): ModuleSyntax => {
    const funcs = m.funcs.flatMap((fn) => (fn === null ? [] : [fn]));
    if (funcs.length !== m.funcs.length) throw new Error("internal: a converted module has an unfilled function");
    return { files: fs, bindings: m.bindings, funcs };
  });
};
