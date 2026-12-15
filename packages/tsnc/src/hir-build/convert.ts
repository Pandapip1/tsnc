import ts from "typescript";
import { diagnostic, type Diagnostic } from "../diagnostic.js";
import type { BinOp, UnaryOp } from "../ir/hir.js";
import type { BindingId, FileId, FuncId, Span } from "../ir/skeleton.js";
import { bindingId, fileId, funcId } from "../ir/skeleton.js";
import type { BindingKind, IntrinsicDef, MachineOrJs } from "../ir/tables.js";
import { err, ok, type Result } from "../result.js";
import { hintOf } from "./hints.js";
import type { Callee, Expr, FuncSyntax, GlobalFunction, Hoisted, Key, Stmt, Ty } from "./syntax.js";

export type Strictness = "strict" | "spec";
export type SourceKind =
  | { readonly goal: "script"; readonly strictness: Strictness }
  | { readonly goal: "module" }
  | { readonly goal: "commonjs"; readonly strictness: Strictness };
export type Goal = SourceKind["goal"];
export type HirSource = { readonly file: ts.SourceFile; readonly modulePath: string; readonly kind: SourceKind };

export type BindingDecl = {
  readonly id: BindingId;
  readonly name: string;
  readonly kind: BindingKind;
  readonly home: { readonly k: "ssa" } | { readonly k: "global" };
};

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

type FileCtx = {
  readonly file: ts.SourceFile;
  readonly fileId: FileId;
  readonly checker: ts.TypeChecker;
  readonly intrinsics: readonly IntrinsicDef[];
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

const error = (f: FileCtx, node: ts.Node, message: string): Errors => [diagnostic("error", message, { file: f.file, start: node.getStart(f.file), end: node.getEnd() })];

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

type Level = "script" | "body" | "block";

type Declared =
  | { readonly kind: "let" | "const"; readonly name: string }
  | { readonly kind: "function"; readonly name: string; readonly node: ts.FunctionDeclaration; readonly body: ts.Block };

type Ids = { readonly binding: number; readonly func: number };
type Made = { readonly bindings: readonly BindingDecl[]; readonly funcs: readonly FuncSyntax[] };
type Step<T> = { readonly r: R<T>; readonly ids: Ids; readonly made: Made };

const NOTHING: Made = { bindings: [], funcs: [] };
const join = (a: Made, b: Made): Made => ({ bindings: [...a.bindings, ...b.bindings], funcs: [...a.funcs, ...b.funcs] });

const allocate = (ids: Ids, name: string, kind: BindingKind, home: BindingDecl["home"]): { readonly ids: Ids; readonly id: BindingId; readonly made: Made } => {
  const id = bindingId(ids.binding);
  return { ids: { ...ids, binding: ids.binding + 1 }, id, made: { bindings: [{ id, name, kind, home }], funcs: [] } };
};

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
    if (level !== "script" && ts.isVariableStatement(s) && !hasModifier(s, ts.SyntaxKind.DeclareKeyword)) return lexicalOf(s.declarationList);
    if (level !== "block" && ts.isFunctionDeclaration(s) && s.body !== undefined && s.name !== undefined)
      return [{ kind: "function", name: s.name.text, node: s, body: s.body }];
    return [];
  });

type Entry = readonly [string, Res];
type Allocated = { readonly d: Declared; readonly binding: BindingId; readonly res: Res };
type DeclOut = { readonly hoisted: Hoisted | null; readonly global: GlobalFunction | null };
type ListOut = { readonly decls: readonly DeclOut[]; readonly body: readonly Stmt[] };
type StmtOut = { readonly stmts: R<readonly Stmt[]>; readonly scope: Scope; readonly ids: Ids; readonly made: Made };

const convertList = (ctx: Ctx, ids: Ids, statements: readonly ts.Statement[], level: Level): Step<ListOut> => {
  const allocated = declaredIn(statements, level).reduce(
    (acc: { readonly ids: Ids; readonly made: Made; readonly entries: readonly Allocated[] }, d) => {
      const global = level === "script";
      const a = allocate(acc.ids, d.name, d.kind, global ? { k: "global" } : { k: "ssa" });
      const res: Res = global
        ? { k: "global" }
        : { k: "binding", id: a.id, owner: ctx.fn.id, ty: d.kind === "function" ? JS : null, constant: d.kind === "const" };
      return { ids: a.ids, made: join(acc.made, a.made), entries: [...acc.entries, { d, binding: a.id, res }] };
    },
    { ids, made: NOTHING, entries: [] },
  );
  const scope = child(
    ctx.scope,
    allocated.entries.map(({ d, res }): Entry => [d.name, res]),
  );
  const inner: Ctx = { ...ctx, scope };
  const decls = allocated.entries.reduce(
    (acc: { readonly ids: Ids; readonly made: Made; readonly out: readonly R<DeclOut>[] }, { d, binding }) => {
      if (d.kind !== "function") return { ...acc, out: [...acc.out, ok<DeclOut>({ hoisted: null, global: null })] };
      const fn = convertFunction(inner, acc.ids, d.node, d.name, d.body);
      const out = map(fn.r, (func): DeclOut => ({
        hoisted: { func, binding, span: spanOf(ctx.f, d.node) },
        global: level === "script" ? { name: d.name, fn: func } : null,
      }));
      return { ids: fn.ids, made: join(acc.made, fn.made), out: [...acc.out, out] };
    },
    { ids: allocated.ids, made: allocated.made, out: [] },
  );
  const folded = statements.reduce(
    (acc: { readonly out: readonly R<readonly Stmt[]>[]; readonly scope: Scope; readonly ids: Ids; readonly made: Made }, s) => {
      const r = convertStmt({ ...ctx, scope: acc.scope }, acc.ids, s, level);
      return { out: [...acc.out, r.stmts], scope: r.scope, ids: r.ids, made: join(acc.made, r.made) };
    },
    { out: [], scope, ids: decls.ids, made: decls.made },
  );
  return { r: map2(all(decls.out), all(folded.out), (ds, body) => ({ decls: ds, body: body.flat() })), ids: folded.ids, made: folded.made };
};

const convertBlock = (ctx: Ctx, ids: Ids, statement: ts.Statement): Step<readonly Stmt[]> => {
  const list = convertList(ctx, ids, ts.isBlock(statement) ? statement.statements : [statement], "block");
  return { ...list, r: map(list.r, (l) => l.body) };
};

const convertDeclarations = (ctx: Ctx, list: ts.VariableDeclarationList, level: Level): { readonly stmts: R<readonly Stmt[]>; readonly scope: Scope } => {
  const kind = declKind(list);
  if (kind === "var") return { stmts: nyi(ctx.f, list, "var declaration"), scope: ctx.scope };
  if (kind === "using") return { stmts: nyi(ctx.f, list, "using declaration"), scope: ctx.scope };
  return list.declarations.reduce(
    (acc: { readonly stmts: R<readonly Stmt[]>; readonly scope: Scope }, d) => {
      const init = d.initializer === undefined ? null : convertExpr({ ...ctx, scope: acc.scope }, d.initializer);
      const initErrors = init === null ? [] : errorsOf(init.expr);
      if (level === "script") return { stmts: fail(acc.stmts, [...errorsOf(nyi(ctx.f, d, "script-level lexical binding")), ...initErrors]), scope: acc.scope };
      if (!ts.isIdentifier(d.name)) return { stmts: fail(acc.stmts, [...errorsOf(nyi(ctx.f, d.name, "destructuring declaration")), ...initErrors]), scope: acc.scope };
      const res = lookup(acc.scope, d.name.text);
      if (res.k !== "binding") throw new Error(`internal: ${d.name.text} was not declared in its scope`);
      const ty = init === null ? JS : init.ty;
      const stmt = map(optional(init === null ? null : init.expr), (e): Stmt => ({ k: "let", binding: res.id, ty, init: e, span: spanOf(ctx.f, d) }));
      return { stmts: map2(acc.stmts, stmt, (a, s) => [...a, s]), scope: declare(acc.scope, d.name.text, { ...res, ty }) };
    },
    { stmts: ok([]), scope: ctx.scope },
  );
};

const condition = (ctx: Ctx, node: ts.Expression): R<Expr> => asJs(ctx, node, convertExpr(ctx, node));

const convertFor = (ctx: Ctx, ids: Ids, node: ts.ForStatement): Step<readonly Stmt[]> => {
  const init = node.initializer;
  const declared = init !== undefined && ts.isVariableDeclarationList(init) ? lexicalOf(init) : [];
  const allocated = declared.reduce(
    (acc: { readonly ids: Ids; readonly made: Made; readonly entries: readonly Entry[] }, d) => {
      const a = allocate(acc.ids, d.name, d.kind, { k: "ssa" });
      const res: Res = { k: "binding", id: a.id, owner: ctx.fn.id, ty: null, constant: d.kind === "const" };
      return { ids: a.ids, made: join(acc.made, a.made), entries: [...acc.entries, [d.name, res] as const] };
    },
    { ids, made: NOTHING, entries: [] },
  );
  const head: Ctx = { ...ctx, scope: child(ctx.scope, allocated.entries) };
  const initOut =
    init === undefined
      ? { stmts: ok<readonly Stmt[]>([]), scope: head.scope }
      : ts.isVariableDeclarationList(init)
        ? convertDeclarations(head, init, "block")
        : { stmts: map(convertExpr(head, init).expr, (e): readonly Stmt[] => [{ k: "expr", e }]), scope: head.scope };
  const loop: Ctx = { ...head, scope: initOut.scope };
  const test = optional(node.condition === undefined ? null : condition(loop, node.condition));
  const update = optional(node.incrementor === undefined ? null : convertExpr(loop, node.incrementor).expr);
  const body = convertBlock(loop, allocated.ids, node.statement);
  return {
    r: map3(map2(initOut.stmts, test, (i, t) => [i, t] as const), update, body.r, ([i, t], u, b): readonly Stmt[] => [
      { k: "for", init: i, test: t, update: u, body: b },
    ]),
    ids: body.ids,
    made: join(allocated.made, body.made),
  };
};

const convertReturn = (ctx: Ctx, node: ts.ReturnStatement): R<readonly Stmt[]> => {
  const here = spanOf(ctx.f, node);
  if (node.expression === undefined) return ok<readonly Stmt[]>([{ k: "return", value: null, span: here }]);
  return map(asJs(ctx, node.expression, convertExpr(ctx, node.expression)), (v): readonly Stmt[] =>
    ctx.fn.strict && v.k === "call" ? [{ k: "tailCall", call: v }] : [{ k: "return", value: v, span: here }],
  );
};

export const INTRINSICS_MODULE = "tsnc:intrinsics";

const isIntrinsicImport = (node: ts.ImportDeclaration): boolean => ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === INTRINSICS_MODULE;

const isTypeOnly = (node: ts.Statement): boolean =>
  ts.isInterfaceDeclaration(node) ||
  ts.isTypeAliasDeclaration(node) ||
  (ts.isImportDeclaration(node) && node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword) ||
  (ts.isExportDeclaration(node) && node.isTypeOnly);

const convertStmt = (ctx: Ctx, ids: Ids, node: ts.Statement, level: Level): StmtOut => {
  const just = (stmts: R<readonly Stmt[]>): StmtOut => ({ stmts, scope: ctx.scope, ids, made: NOTHING });
  const step = (s: Step<readonly Stmt[]>): StmtOut => ({ stmts: s.r, scope: ctx.scope, ids: s.ids, made: s.made });
  const unsupported = (construct: string): StmtOut => just(nyi(ctx.f, node, construct));
  if (hasModifier(node, ts.SyntaxKind.DeclareKeyword) || isTypeOnly(node) || ts.isEmptyStatement(node)) return just(ok([]));
  if (hasModifier(node, ts.SyntaxKind.ExportKeyword)) return unsupported("export");
  if (ts.isExpressionStatement(node)) return just(map(convertExpr(ctx, node.expression).expr, (e): readonly Stmt[] => [{ k: "expr", e }]));
  if (ts.isVariableStatement(node)) return { ...convertDeclarations(ctx, node.declarationList, level), ids, made: NOTHING };
  if (ts.isFunctionDeclaration(node)) return level !== "block" || node.body === undefined ? just(ok([])) : unsupported("function declaration in a block");
  if (ts.isIfStatement(node)) {
    const then = convertBlock(ctx, ids, node.thenStatement);
    const els = node.elseStatement === undefined ? { r: ok<readonly Stmt[]>([]), ids: then.ids, made: NOTHING } : convertBlock(ctx, then.ids, node.elseStatement);
    return step({
      r: map3(condition(ctx, node.expression), then.r, els.r, (test, t, e): readonly Stmt[] => [{ k: "if", test, then: t, else: e }]),
      ids: els.ids,
      made: join(then.made, els.made),
    });
  }
  if (ts.isWhileStatement(node)) {
    const body = convertBlock(ctx, ids, node.statement);
    return step({ ...body, r: map2(condition(ctx, node.expression), body.r, (test, b): readonly Stmt[] => [{ k: "while", test, body: b }]) });
  }
  if (ts.isForStatement(node)) return step(convertFor(ctx, ids, node));
  if (ts.isBlock(node)) return step(convertBlock(ctx, ids, node));
  if (ts.isReturnStatement(node)) return just(convertReturn(ctx, node));
  if (ts.isBreakStatement(node)) return node.label === undefined ? just(ok<readonly Stmt[]>([{ k: "break" }])) : unsupported("labelled break");
  if (ts.isContinueStatement(node)) return node.label === undefined ? just(ok<readonly Stmt[]>([{ k: "continue" }])) : unsupported("labelled continue");
  if (ts.isImportDeclaration(node)) return isIntrinsicImport(node) ? just(ok([])) : unsupported("import declaration");
  if (ts.isExportDeclaration(node)) {
    const empty =
      node.moduleSpecifier === undefined && node.exportClause !== undefined && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length === 0;
    return empty ? just(ok([])) : unsupported("export declaration");
  }
  return unsupported(kindWords(node));
};

const convertFunction = (ctx: Ctx, ids: Ids, node: ts.FunctionDeclaration, name: string, body: ts.Block): Step<FuncId> => {
  if (node.asteriskToken !== undefined) return { r: nyi(ctx.f, node, "generator function"), ids, made: NOTHING };
  if (hasModifier(node, ts.SyntaxKind.AsyncKeyword)) return { r: nyi(ctx.f, node, "async function"), ids, made: NOTHING };
  const id = funcId(ids.func);
  const strict = ctx.fn.strict || hasUseStrict(ctx.f.file, body.statements);
  const params = node.parameters
    .filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"))
    .reduce(
      (acc: { readonly ids: Ids; readonly made: Made; readonly out: readonly R<readonly [string, BindingId]>[] }, p) => {
        const reject = (r: R<readonly [string, BindingId]>) => ({ ...acc, out: [...acc.out, r] });
        if (p.dotDotDotToken !== undefined) return reject(nyi(ctx.f, p, "rest parameter"));
        if (p.initializer !== undefined) return reject(nyi(ctx.f, p, "default parameter"));
        if (!ts.isIdentifier(p.name)) return reject(nyi(ctx.f, p.name, "destructuring parameter"));
        const a = allocate(acc.ids, p.name.text, "param", { k: "ssa" });
        return { ids: a.ids, made: join(acc.made, a.made), out: [...acc.out, ok([p.name.text, a.id] as const)] };
      },
      { ids: { ...ids, func: ids.func + 1 }, made: NOTHING, out: [] },
    );
  const paramList = all(params.out);
  const paramEntries = (paramList.kind === "ok" ? paramList.value : []).map(([n, b]): Entry => [n, { k: "binding", id: b, owner: id, ty: JS, constant: false }]);
  const scope = child(ctx.scope, [["arguments", { k: "arguments" }], ...paramEntries]);
  const here = spanOf(ctx.f, node);
  const list = convertList({ f: ctx.f, fn: { id, strict }, scope }, params.ids, body.statements, "body");
  const result = map2(paramList, list.r, (ps, l): FuncSyntax => ({
    id,
    name,
    kind: { k: "normal", strict, thisMode: strict ? "strict" : "sloppy", constructorKind: "base" },
    params: ps.map(([, b]) => b),
    prologue: { hoisted: l.decls.flatMap((d) => (d.hoisted === null ? [] : [d.hoisted])), globals: null, span: here },
    body: l.body,
    span: here,
  }));
  const made = join(params.made, list.made);
  return { r: map(result, () => id), ids: list.ids, made: result.kind === "ok" ? join(made, { bindings: [], funcs: [result.value] }) : made };
};

const isValueImport = (checker: ts.TypeChecker, el: ts.ImportSpecifier): boolean => {
  const symbol = checker.getSymbolAtLocation(el.name);
  return symbol === undefined || (checker.getAliasedSymbol(symbol).flags & ts.SymbolFlags.Value) !== 0;
};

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

const convertFile = (f: FileCtx, ids: Ids, source: HirSource): Step<FuncId> => {
  const kind = source.kind;
  if (kind.goal === "commonjs") return { r: nyi(f, f.file, "CommonJS module"), ids, made: NOTHING };
  const module = kind.goal === "module";
  const id = funcId(ids.func);
  const strict = kind.goal === "module" || kind.strictness === "strict" || hasUseStrict(f.file, f.file.statements);
  const imports = module ? intrinsicImports(f) : ok<readonly Entry[]>([]);
  const scope: Scope = { names: new Map(imports.kind === "ok" ? imports.value : []), parent: null };
  const here: Span = { file: f.fileId, start: 0, end: f.file.text.length };
  const list = convertList({ f, fn: { id, strict }, scope }, { ...ids, func: ids.func + 1 }, f.file.statements, module ? "body" : "script");
  const result = map2(imports, list.r, (_, l): FuncSyntax => ({
    id,
    name: source.modulePath,
    kind: module ? { k: "module", topLevelAwait: false } : { k: "script" },
    params: [],
    prologue: {
      hoisted: l.decls.flatMap((d) => (d.hoisted === null ? [] : [d.hoisted])),
      globals: module ? null : l.decls.flatMap((d) => (d.global === null ? [] : [d.global])),
      span: here,
    },
    body: l.body,
    span: here,
  }));
  return { r: map(result, () => id), ids: list.ids, made: result.kind === "ok" ? join(list.made, { bindings: [], funcs: [result.value] }) : list.made };
};

const dense = <T extends { readonly id: number }>(xs: readonly T[], what: string): readonly T[] => {
  const sorted = [...xs].sort((a, b) => a.id - b.id);
  if (!sorted.every((x, i) => x.id === i)) throw new Error(`internal: ${what} ids are not dense`);
  return sorted;
};

export const convertModule = (sources: readonly HirSource[], checker: ts.TypeChecker, intrinsics: readonly IntrinsicDef[]): R<ModuleSyntax> => {
  const folded = sources.reduce(
    (acc: { readonly ids: Ids; readonly made: Made; readonly files: readonly R<ModuleSyntax["files"][number]>[] }, source, i) => {
      const step = convertFile({ file: source.file, fileId: fileId(i), checker, intrinsics }, acc.ids, source);
      const file = map(step.r, (top) => ({ path: source.modulePath, importsIntrinsics: importsIntrinsics(source.file), top }));
      return { ids: step.ids, made: join(acc.made, step.made), files: [...acc.files, file] };
    },
    { ids: { binding: 0, func: 0 }, made: NOTHING, files: [] },
  );
  return map(all(folded.files), (files): ModuleSyntax => ({
    files,
    bindings: dense(folded.made.bindings, "binding"),
    funcs: dense(folded.made.funcs, "function"),
  }));
};
