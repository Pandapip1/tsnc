import ts from "typescript";
import { diagnostic, type Diagnostic } from "../diagnostic.js";
import type { BinOp, HType, MachineIntType, UnaryOp } from "../ir/hir.js";
import type { BindingId, FileId, FuncId, Span } from "../ir/skeleton.js";
import { bindingId, fileId, funcId, intFits } from "../ir/skeleton.js";
import type { BindingKind, IntrinsicDef, MachineOrJs } from "../ir/tables.js";
import { err, ok, type Result } from "../result.js";
import { cons, get, insert, toArray, type List, type PMap } from "../persistent.js";
import { hintOf } from "./hints.js";
import { internal } from "./internal.js";
import { onCycles, siblingReferences } from "./recursion.js";
import type { Callee, Expr, FuncSyntax, GlobalName, Hoisted, Key, Signature, Stmt, Ty } from "./syntax.js";
import { directFunctions, INTRINSICS_MODULE, liftedCaptures, resultTyOf, tyOfType } from "./types.js";
import type { Captured } from "./types.js";

export { INTRINSICS_MODULE } from "./types.js";

export type Strictness = "strict" | "spec";
export type SourceKind =
  | { readonly goal: "script"; readonly strictness: Strictness }
  | { readonly goal: "module" }
  | { readonly goal: "commonjs"; readonly strictness: Strictness };
export type Goal = SourceKind["goal"];
export type HirSource = {
  readonly file: ts.SourceFile;
  readonly path: string;
  readonly package: string;
  readonly version: string;
  readonly kind: SourceKind;
};

export type BindingDecl = {
  readonly id: BindingId;
  readonly name: string;
  readonly kind: BindingKind;
  readonly home: { readonly k: "ssa" } | { readonly k: "box" } | { readonly k: "global" } | { readonly k: "globalLexical" };
};

export type FileSyntax = {
  readonly path: string;
  readonly package: string;
  readonly version: string;
  readonly importsIntrinsics: boolean;
  readonly top: FuncId;
};

export type ModuleSyntax = {
  readonly files: readonly FileSyntax[];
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

type Home = "ssa" | "box" | "globalLexical" | "lifted";

type Lifted = { readonly binding: BindingId; readonly name: string; readonly ty: Ty };

type Res =
  | {
      readonly k: "binding";
      readonly id: BindingId;
      readonly owner: FuncId;
      readonly ty: Ty | null;
      readonly constant: boolean;
      readonly home: Home;
    }
  | {
      readonly k: "direct";
      readonly func: FuncId;
      readonly params: readonly Ty[];
      readonly result: Ty | null;
      readonly lifted: readonly Lifted[];
    }
  | { readonly k: "global" }
  | { readonly k: "intrinsic"; readonly def: IntrinsicDef }
  | { readonly k: "arguments" };

type BindingRes = Res & { readonly k: "binding" };

type Scope = { readonly names: PMap<Res>; readonly ids: PMap<BindingRes>; readonly parent: Scope | null };

const lookup = (scope: Scope | null, name: string): Res => {
  if (scope === null) return { k: "global" };
  return get(scope.names, name) ?? lookup(scope.parent, name);
};

const lookupId = (scope: Scope | null, id: BindingId): BindingRes | null => {
  if (scope === null) return null;
  return get(scope.ids, String(id)) ?? lookupId(scope.parent, id);
};

const withIds = (ids: PMap<BindingRes>, res: Res): PMap<BindingRes> => (res.k === "binding" ? insert(ids, String(res.id), res) : ids);

const declare = (scope: Scope, name: string, res: Res): Scope => ({ names: insert(scope.names, name, res), ids: withIds(scope.ids, res), parent: scope.parent });

const child = (scope: Scope | null, entries: readonly (readonly [string, Res])[]): Scope =>
  entries.reduce((sc: Scope, [name, res]) => declare(sc, name, res), { names: null, ids: null, parent: scope });

type FileCtx = {
  readonly file: ts.SourceFile;
  readonly fileId: FileId;
  readonly checker: ts.TypeChecker;
  readonly intrinsics: readonly IntrinsicDef[];
  readonly direct: ReadonlySet<ts.Node>;
  readonly lifted: ReadonlyMap<ts.FunctionDeclaration, readonly Captured[]>;
};

type FuncCtx = { readonly id: FuncId; readonly strict: boolean; readonly captures: readonly BindingId[]; readonly signature: Signature };

type Ctx = { readonly f: FileCtx; readonly fn: FuncCtx; readonly scope: Scope };

type Conv = { readonly expr: R<Expr>; readonly ty: Ty };

const JS: Ty = { k: "js" };

const KIND_NAMES: ReadonlyMap<number, string> = new Map(
  Object.entries(ts.SyntaxKind).flatMap(([name, value]) => (typeof value === "number" && !/^(First|Last)[A-Z]/.test(name) ? [[value, name] as const] : [])),
);

const kindWords = (node: ts.Node): string => {
  const name = KIND_NAMES.get(node.kind);
  if (name === undefined) return internal(`syntax kind ${node.kind} has no name`);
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
    case "direct":
      return { expr: err(notAValue(ctx.f, node)), ty: JS };
    case "binding":
      return readBinding(ctx, res, node.text, node);
  }
};

const notAValue = (f: FileCtx, node: ts.Identifier): Errors => error(f, node, `${node.text} has a machine signature, so it is not a JS value`);

const readBinding = (ctx: Ctx, res: BindingRes, name: string, node: ts.Node): Conv => {
  const span = spanOf(ctx.f, node);
  const hint = hintOf(ctx.f.checker, node);
  if (res.home === "globalLexical") return { expr: ok<Expr>({ k: "lexRead", binding: res.id, name, span, hint }), ty: JS };
  if (!reachable(ctx, res)) return { expr: nyi(ctx.f, node, `closure capture of ${name}`), ty: res.ty ?? JS };
  if (res.home === "box") return { expr: ok<Expr>({ k: "boxRead", binding: res.id, name, span, hint }), ty: JS };
  if (res.ty === null) return { expr: nyi(ctx.f, node, `read of ${name} before its initialisation`), ty: JS };
  return { expr: ok<Expr>({ k: "read", binding: res.id, ty: res.ty, span }), ty: res.ty };
};

const reachable = (ctx: Ctx, res: Res & { readonly k: "binding" }): boolean =>
  res.owner === ctx.fn.id || (res.home === "box" && ctx.fn.captures.includes(res.id));

type Target =
  | { readonly k: "ssa"; readonly id: BindingId; readonly ty: Ty }
  | { readonly k: "lexical" | "box"; readonly id: BindingId; readonly name: string; readonly hint: HType | null };

const targetTy = (t: Target): Ty => (t.k === "ssa" ? t.ty : JS);

const readTarget = (t: Target, span: Span): Expr =>
  t.k === "ssa"
    ? { k: "read", binding: t.id, ty: t.ty, span }
    : t.k === "lexical"
      ? { k: "lexRead", binding: t.id, name: t.name, span, hint: t.hint }
      : { k: "boxRead", binding: t.id, name: t.name, span, hint: t.hint };

const writeTo = (t: Target, value: Expr, span: Span): Expr =>
  t.k === "ssa"
    ? { k: "assign", binding: t.id, value, span }
    : t.k === "lexical"
      ? { k: "lexWrite", binding: t.id, name: t.name, value, span, hint: t.hint }
      : { k: "boxWrite", binding: t.id, value, span };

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
    case "direct":
      return err(notAValue(ctx.f, target));
    case "binding":
      if (res.constant) return nyi(ctx.f, target, "assignment to a constant");
      if (res.home === "lifted") return nyi(ctx.f, target, `assignment to ${target.text}, which a direct-only function captures`);
      if (res.home === "globalLexical") return ok<Target>({ k: "lexical", id: res.id, name: target.text, hint: hintOf(ctx.f.checker, target) });
      if (!reachable(ctx, res)) return nyi(ctx.f, target, `closure capture of ${target.text}`);
      if (res.home === "box") return ok<Target>({ k: "box", id: res.id, name: target.text, hint: hintOf(ctx.f.checker, target) });
      if (res.ty === null) return nyi(ctx.f, target, `assignment to ${target.text} before its initialisation`);
      return ok<Target>({ k: "ssa", id: res.id, ty: res.ty });
  }
};

const compoundValue = (ctx: Ctx, node: ts.BinaryExpression, o: BinOp, t: Target, rhs: Conv): Conv => {
  const a = asJs(ctx, node.left, { expr: ok(readTarget(t, spanOf(ctx.f, node.left))), ty: targetTy(t) });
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
  const ty = targetTy(t);
  if (op !== null && ty.k !== "js") return { expr: fail(rhs.expr, errorsOf(conversion(ctx.f, node.left, ty, JS))), ty: JS };
  const value = op === null ? rhs : compoundValue(ctx, node, op, t, rhs);
  const checked = sameTy(value.ty, ty) ? value.expr : fail(value.expr, errorsOf(conversion(ctx.f, node.right, value.ty, ty)));
  return { expr: map(checked, (v) => writeTo(t, v, spanOf(ctx.f, node))), ty: value.ty };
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

const convertIntrinsicCall = (ctx: Ctx, node: ts.CallExpression, def: IntrinsicDef, statement: boolean): Conv => {
  const ty: Ty = def.result === null || def.result.k === "never" ? JS : tyOfParam(def.result);
  if (def.result?.k === "never" && !statement) return { expr: nyi(ctx.f, node, `${def.name} used as a value, which does not return`), ty };
  if (node.arguments.length !== def.params.length) return { expr: err(operandCount(ctx.f, node, def)), ty };
  const args = node.arguments.map((a, i): R<Expr> => {
    const param = def.params[i];
    const c = convertExpr(ctx, a);
    if (param === undefined) return fail(c.expr, operandCount(ctx.f, a, def));
    return accepts(param, c.ty) ? c.expr : fail(c.expr, errorsOf(conversion(ctx.f, a, c.ty, tyOfParam(param))));
  });
  return { expr: map(all(args), (as): Expr => ({ k: "intrinsic", def, args: as, span: spanOf(ctx.f, node) })), ty };
};

const fits = (param: Ty, ty: Ty): boolean =>
  param.k === "js" ? ty.k === "js" : param.k === "machine" ? ty.k === "machine" && ty.m === param.m : ty.k === "cell" && ty.kinds.every((k) => param.kinds.includes(k));

const convertDirectCall = (ctx: Ctx, node: ts.CallExpression, callee: ts.Identifier, res: Res & { readonly k: "direct" }): Conv => {
  const ty = res.result ?? JS;
  if (node.arguments.length !== res.params.length)
    return { expr: err(error(ctx.f, node, `${callee.text} takes ${res.params.length} arguments`)), ty };
  const lifted = res.lifted.map((l): R<Expr> => {
    const b = lookupId(ctx.scope, l.binding) ?? internal(`${l.name}, captured by ${callee.text}, is not in scope at its call`);
    const c = readBinding(ctx, b, l.name, callee);
    return c.expr;
  });
  const args = node.arguments.map((a, i): R<Expr> => {
    const param = res.params[i] ?? internal("argument without a parameter");
    const c = convertExpr(ctx, a);
    return fits(param, c.ty) ? c.expr : fail(c.expr, errorsOf(conversion(ctx.f, a, c.ty, param)));
  });
  return { expr: map(all([...lifted, ...args]), (as): Expr => ({ k: "callDirect", func: res.func, args: as, span: spanOf(ctx.f, node) })), ty };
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
    if (res.k === "intrinsic") return convertIntrinsicCall(ctx, node, res.def, false);
    if (res.k === "direct") return convertDirectCall(ctx, node, callee, res);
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

const MACHINE_INTS: readonly MachineIntType[] = ["i1", "i8", "i16", "i32", "i64"];

const machineIntOf = (type: ts.Type): MachineIntType | null => {
  const ty = tyOfType(type);
  return ty.k === "machine" ? (MACHINE_INTS.find((t) => t === ty.m) ?? null) : null;
};

const literalValue = (node: ts.Expression): bigint | null => {
  const negated = ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken;
  const lit = negated ? skip(node.operand) : node;
  if (!ts.isNumericLiteral(lit)) return null;
  const n = Number(lit.text);
  const v = /^[0-9]+$/.test(lit.text) ? BigInt(lit.text) : Number.isInteger(n) ? BigInt(n) : null;
  return v === null ? null : negated ? -v : v;
};

const isNumberLiteral = (node: ts.Expression): boolean =>
  ts.isNumericLiteral(node) || (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(skip(node.operand)));

const machineLiteral = (ctx: Ctx, outer: ts.Expression): Conv | null => {
  const node = skip(outer);
  if (!isNumberLiteral(node)) return null;
  const m = machineIntOf(ctx.f.checker.getTypeAtLocation(outer));
  if (m === null) return null;
  const v = literalValue(node);
  const ty: Ty = { k: "machine", m };
  if (v === null || !intFits(Number(m.slice(1)), v))
    return { expr: err(error(ctx.f, node, `${node.getText(ctx.f.file)} is not an ${m} value`)), ty };
  return { expr: ok<Expr>({ k: "machineInt", m, v, span: spanOf(ctx.f, node) }), ty };
};

const convertExpr = (ctx: Ctx, outer: ts.Expression): Conv => {
  const literal = machineLiteral(ctx, outer);
  if (literal !== null) return literal;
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
  | { readonly kind: "let" | "const" | "var"; readonly name: string }
  | { readonly kind: "function"; readonly name: string; readonly node: ts.FunctionDeclaration; readonly body: ts.Block };
type FunctionDeclared = Declared & { readonly kind: "function" };

type Ids = { readonly binding: number; readonly func: number };
type St = { readonly ids: Ids; readonly bindings: List<BindingDecl>; readonly funcs: List<FuncSyntax> };
type Step<T> = { readonly r: R<T>; readonly st: St };

const allocate = (st: St, name: string, kind: BindingKind, home: BindingDecl["home"]): { readonly st: St; readonly id: BindingId } => {
  const id = bindingId(st.ids.binding);
  return { id, st: { ...st, ids: { ...st.ids, binding: st.ids.binding + 1 }, bindings: cons({ id, name, kind, home }, st.bindings) } };
};

const reserveFunc = (st: St): { readonly st: St; readonly id: FuncId } => ({ id: funcId(st.ids.func), st: { ...st, ids: { ...st.ids, func: st.ids.func + 1 } } });

const addFunc = (st: St, fn: R<FuncSyntax>): St => (fn.kind === "ok" ? { ...st, funcs: cons(fn.value, st.funcs) } : st);

const declKind = (list: ts.VariableDeclarationList): "let" | "const" | "var" | "using" =>
  list.flags & ts.NodeFlags.Using ? "using" : list.flags & ts.NodeFlags.Const ? "const" : list.flags & ts.NodeFlags.Let ? "let" : "var";

const lexicalOf = (list: ts.VariableDeclarationList): readonly Declared[] => {
  const kind = declKind(list);
  return kind === "let" || kind === "const"
    ? list.declarations.flatMap((d): readonly Declared[] => (ts.isIdentifier(d.name) ? [{ kind, name: d.name.text }] : []))
    : [];
};

const varNames = (statements: readonly ts.Statement[]): readonly string[] => {
  const names: string[] = [];
  const walk = (n: ts.Node): void => {
    if (ts.isFunctionLike(n) || ts.isClassLike(n)) return;
    if (ts.isVariableDeclarationList(n) && declKind(n) === "var")
      n.declarations.forEach((d) => {
        if (ts.isIdentifier(d.name) && !names.includes(d.name.text)) names.push(d.name.text);
      });
    ts.forEachChild(n, walk);
  };
  statements.forEach((st) => {
    if (!(ts.isVariableStatement(st) && hasModifier(st, ts.SyntaxKind.DeclareKeyword))) walk(st);
  });
  return names;
};

const varsIn = (ctx: Ctx, statements: readonly ts.Statement[], level: Level, others: readonly Declared[]): readonly Declared[] =>
  level !== "body"
    ? []
    : varNames(statements)
        .filter((name) => !others.some((d) => d.name === name))
        .filter((name) => {
          const own = lookup(ctx.scope, name);
          return !(own.k === "binding" && own.owner === ctx.fn.id);
        })
        .map((name): Declared => ({ kind: "var", name }));

const declaredIn = (statements: readonly ts.Statement[], level: Level): readonly Declared[] =>
  statements.flatMap((s): readonly Declared[] => {
    if (ts.isVariableStatement(s) && !hasModifier(s, ts.SyntaxKind.DeclareKeyword)) return lexicalOf(s.declarationList);
    if (level !== "block" && ts.isFunctionDeclaration(s) && s.body !== undefined && s.name !== undefined)
      return [{ kind: "function", name: s.name.text, node: s, body: s.body }];
    return [];
  });

type Entry = readonly [string, Res];
type Allocated = { readonly d: Declared; readonly binding: BindingId; readonly func: FuncId | null; readonly res: Res };
type DeclOut = { readonly hoisted: Hoisted | null; readonly global: GlobalName | null };
type ListOut = { readonly decls: readonly DeclOut[]; readonly boxes: readonly BindingId[]; readonly body: readonly Stmt[] };
type StmtOut = { readonly stmts: R<readonly Stmt[]>; readonly scope: Scope; readonly st: St };

const isDirect = (f: FileCtx, d: Declared): boolean => d.kind === "function" && f.direct.has(d.node);

const homeOf = (f: FileCtx, level: Level, d: Declared, boxed: ReadonlySet<ts.Node>): BindingDecl["home"] => {
  if (isDirect(f, d)) return { k: "ssa" };
  if (level === "script") return d.kind === "function" ? { k: "global" } : { k: "globalLexical" };
  return d.kind === "function" && boxed.has(d.node) ? { k: "box" } : { k: "ssa" };
};

const resOf = (ctx: Ctx, d: Declared, id: BindingId, home: BindingDecl["home"]): Res =>
  home.k === "global"
    ? { k: "global" }
    : { k: "binding", id, owner: ctx.fn.id, ty: d.kind === "function" || d.kind === "var" ? JS : null, constant: d.kind === "const", home: home.k };

const globalName = (d: Declared, fn: FuncId | null): GlobalName => {
  switch (d.kind) {
    case "function":
      return { kind: "function", name: d.name, fn: fn ?? internal(`global function ${d.name} has no FuncId`) };
    case "var":
      return internal(`var ${d.name} was declared at script level`);
    default:
      return { kind: d.kind, name: d.name };
  }
};

const liftedOf = (ctx: Ctx, scope: Scope, d: FunctionDeclared): readonly Lifted[] =>
  (ctx.f.lifted.get(d.node) ?? []).map((decl): Lifted => {
    if (decl.name === undefined || !ts.isIdentifier(decl.name)) return internal("a lifted capture is not a plain name");
    const name = decl.name.text;
    const res = lookup(scope, name);
    if (res.k !== "binding") return internal(`${name}, captured by ${d.name}, does not resolve to a binding`);
    return { binding: res.id, name, ty: res.ty ?? tyOfType(ctx.f.checker.getTypeAtLocation(decl.name)) };
  });

const directRes = (ctx: Ctx, scope: Scope, d: FunctionDeclared, func: FuncId): Res & { readonly k: "direct" } => ({
  k: "direct",
  func,
  params: d.node.parameters
    .filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"))
    .map((p) => tyOfType(ctx.f.checker.getTypeAtLocation(p))),
  result: resultTyOf(ctx.f.checker, d.node),
  lifted: liftedOf(ctx, scope, d),
});

const convertList = (ctx: Ctx, st: St, statements: readonly ts.Statement[], level: Level): Step<ListOut> => {
  const named = declaredIn(statements, level);
  const declared = [...named, ...varsIn(ctx, statements, level, named)];
  const fns = declared.filter((d): d is FunctionDeclared => d.kind === "function" && !isDirect(ctx.f, d));
  const refs = siblingReferences(
    ctx.f.checker,
    fns.map((d) => d.node),
  );
  const refsOf = (n: ts.FunctionDeclaration): readonly ts.FunctionDeclaration[] => refs.get(n) ?? internal("function without sibling references");
  const boxed: ReadonlySet<ts.Node> = level === "body" ? onCycles(fns.map((d) => d.node), refsOf) : new Set();
  const allocated = declared.reduce(
    (acc: { readonly st: St; readonly entries: List<Allocated> }, d) => {
      const home = homeOf(ctx.f, level, d, boxed);
      const a = allocate(acc.st, d.name, d.kind, home);
      const r = d.kind === "function" ? reserveFunc(a.st) : { st: a.st, id: null };
      return { st: r.st, entries: cons({ d, binding: a.id, func: r.id, res: resOf(ctx, d, a.id, home) }, acc.entries) };
    },
    { st, entries: null },
  );
  const entries = toArray(allocated.entries);
  const funcOf = (e: Allocated): FuncId => e.func ?? internal("a function declaration without a FuncId");
  const bindingOf = new Map(entries.map((e) => [e.d.kind === "function" ? e.d.node : null, e.binding] as const));
  const capturesOf = (n: ts.FunctionDeclaration): readonly BindingId[] =>
    refsOf(n)
      .filter((r) => boxed.has(r))
      .map((r) => bindingOf.get(r) ?? internal("captured function without a binding"))
      .sort((a, b) => a - b);
  const values = child(
    ctx.scope,
    entries.flatMap(({ d, res }): readonly Entry[] => (isDirect(ctx.f, d) ? [] : [[d.name, res]])),
  );
  const direct = new Map(
    entries.flatMap((e) => (e.d.kind === "function" && isDirect(ctx.f, e.d) ? [[e.d.node, directRes(ctx, values, e.d, funcOf(e))] as const] : [])),
  );
  const scope = [...direct].reduce((sc: Scope, [node, res]) => declare(sc, node.name?.text ?? internal("a function declaration without a name"), res), values);
  const inner: Ctx = { ...ctx, scope };
  const decls = entries.reduce(
    (acc: { readonly st: St; readonly out: List<R<DeclOut>> }, e) => {
      const { d, binding } = e;
      if (d.kind !== "function")
        return { st: acc.st, out: cons(ok<DeclOut>({ hoisted: null, global: level === "script" ? globalName(d, null) : null }), acc.out) };
      const dr = direct.get(d.node);
      if (dr !== undefined) {
        const signature: Signature = { k: "direct", params: [...dr.lifted.map((l) => l.ty), ...dr.params], result: dr.result };
        const fn = convertFunction(inner, acc.st, d, funcOf(e), { captures: dr.lifted.map((l) => l.binding), lifted: dr.lifted, signature, paramTys: dr.params });
        return { st: fn.st, out: cons(map(fn.r, (): DeclOut => ({ hoisted: null, global: null })), acc.out) };
      }
      const fn = convertFunction(inner, acc.st, d, funcOf(e), { captures: capturesOf(d.node), lifted: [], signature: { k: "js" }, paramTys: [] });
      const out = map(fn.r, (func): DeclOut => ({
        hoisted: { func, binding, span: spanOf(ctx.f, d.node) },
        global: level === "script" ? globalName(d, func) : null,
      }));
      return { st: fn.st, out: cons(out, acc.out) };
    },
    { st: allocated.st, out: null },
  );
  const boxes = entries.flatMap((e) => (e.d.kind === "function" && boxed.has(e.d.node) ? [e.binding] : []));
  const varInits = entries.flatMap((e): readonly Stmt[] =>
    e.d.kind === "var" ? [{ k: "let", binding: e.binding, ty: JS, init: null, span: spanOf(ctx.f, statements[0] ?? ctx.f.file) }] : [],
  );
  const folded = statements.reduce(
    (acc: { readonly out: List<R<readonly Stmt[]>>; readonly scope: Scope; readonly st: St }, s) => {
      const r = convertStmt({ ...ctx, scope: acc.scope }, acc.st, s, level);
      return { out: cons(r.stmts, acc.out), scope: r.scope, st: r.st };
    },
    { out: null, scope, st: decls.st },
  );
  return { r: map2(all(toArray(decls.out)), all(toArray(folded.out)), (ds, body) => ({ decls: ds, boxes, body: [...varInits, ...body.flat()] })), st: folded.st };
};

const convertBlock = (ctx: Ctx, st: St, statement: ts.Statement): Step<readonly Stmt[]> => {
  const list = convertList(ctx, st, ts.isBlock(statement) ? statement.statements : [statement], "block");
  return { r: map(list.r, (l) => l.body), st: list.st };
};

const convertVar = (ctx: Ctx, list: ts.VariableDeclarationList): R<readonly Stmt[]> =>
  map(
    all(
      list.declarations.map((d): R<readonly Stmt[]> => {
        if (!ts.isIdentifier(d.name)) return nyi(ctx.f, d.name, "destructuring declaration");
        if (lookup(ctx.scope, d.name.text).k === "global") return nyi(ctx.f, list, "script-level var declaration");
        if (d.initializer === undefined) return ok([]);
        const target = writeTarget(ctx, d.name);
        const value = convertExpr(ctx, d.initializer);
        if (target.kind === "err") return fail(map(value.expr, () => []), target.error);
        const t = target.value;
        const ty = targetTy(t);
        const checked = sameTy(value.ty, ty) ? value.expr : fail(value.expr, errorsOf(conversion(ctx.f, d.initializer, value.ty, ty)));
        return map(checked, (v): readonly Stmt[] => [{ k: "expr", e: writeTo(t, v, spanOf(ctx.f, d)) }]);
      }),
    ),
    (xs) => xs.flat(),
  );

const convertDeclarations = (ctx: Ctx, list: ts.VariableDeclarationList): { readonly stmts: R<readonly Stmt[]>; readonly scope: Scope } => {
  const kind = declKind(list);
  if (kind === "var") return { stmts: convertVar(ctx, list), scope: ctx.scope };
  if (kind === "using") return { stmts: nyi(ctx.f, list, "using declaration"), scope: ctx.scope };
  const folded = list.declarations.reduce(
    (acc: { readonly out: List<R<Stmt>>; readonly scope: Scope }, d) => {
      const init = d.initializer === undefined ? null : convertExpr({ ...ctx, scope: acc.scope }, d.initializer);
      const initErrors = init === null ? [] : errorsOf(init.expr);
      const reject = (construct: string, node: ts.Node) => ({ out: cons<R<Stmt>>(err([...error(ctx.f, node, `not yet implemented: ${construct}`), ...initErrors]), acc.out), scope: acc.scope });
      if (!ts.isIdentifier(d.name)) return reject("destructuring declaration", d.name);
      const res = lookup(acc.scope, d.name.text);
      if (res.k !== "binding") return internal(`${d.name.text} was not declared in its scope`);
      if (res.home === "globalLexical") {
        const value = optional(init === null || d.initializer === undefined ? null : asJs({ ...ctx, scope: acc.scope }, d.initializer, init));
        const stmt = map(value, (e): Stmt => ({ k: "lexInit", binding: res.id, init: e, span: spanOf(ctx.f, d) }));
        return { out: cons(stmt, acc.out), scope: declare(acc.scope, d.name.text, { ...res, ty: JS }) };
      }
      const ty = init === null ? JS : init.ty;
      const stmt = map(optional(init === null ? null : init.expr), (e): Stmt => ({ k: "let", binding: res.id, ty, init: e, span: spanOf(ctx.f, d) }));
      return { out: cons(stmt, acc.out), scope: declare(acc.scope, d.name.text, { ...res, ty }) };
    },
    { out: null, scope: ctx.scope },
  );
  return { stmts: all(toArray(folded.out)), scope: folded.scope };
};

const condition = (ctx: Ctx, node: ts.Expression): R<Expr> => {
  const c = convertExpr(ctx, node);
  return c.ty.k === "machine" && c.ty.m === "i1" ? c.expr : asJs(ctx, node, c);
};

const convertFor = (ctx: Ctx, st: St, node: ts.ForStatement): Step<readonly Stmt[]> => {
  const init = node.initializer;
  const declared = init !== undefined && ts.isVariableDeclarationList(init) ? lexicalOf(init) : [];
  const allocated = declared.reduce(
    (acc: { readonly st: St; readonly entries: List<Entry> }, d) => {
      const a = allocate(acc.st, d.name, d.kind, { k: "ssa" });
      const res: Res = { k: "binding", id: a.id, owner: ctx.fn.id, ty: null, constant: d.kind === "const", home: "ssa" };
      return { st: a.st, entries: cons<Entry>([d.name, res], acc.entries) };
    },
    { st, entries: null },
  );
  const head: Ctx = { ...ctx, scope: child(ctx.scope, toArray(allocated.entries)) };
  const initOut =
    init === undefined
      ? { stmts: ok<readonly Stmt[]>([]), scope: head.scope }
      : ts.isVariableDeclarationList(init)
        ? convertDeclarations(head, init)
        : { stmts: map(convertExpr(head, init).expr, (e): readonly Stmt[] => [{ k: "expr", e }]), scope: head.scope };
  const loop: Ctx = { ...head, scope: initOut.scope };
  const test = optional(node.condition === undefined ? null : condition(loop, node.condition));
  const update = optional(node.incrementor === undefined ? null : convertExpr(loop, node.incrementor).expr);
  const body = convertBlock(loop, allocated.st, node.statement);
  return {
    r: map3(map2(initOut.stmts, test, (i, t) => [i, t] as const), update, body.r, ([i, t], u, b): readonly Stmt[] => [
      { k: "for", init: i, test: t, update: u, body: b },
    ]),
    st: body.st,
  };
};

const convertDirectReturn = (ctx: Ctx, node: ts.ReturnStatement, result: Ty | null, here: Span): R<readonly Stmt[]> => {
  const done: Stmt = { k: "return", value: null, span: here };
  if (node.expression === undefined)
    return result === null || result.k === "js" ? ok<readonly Stmt[]>([done]) : conversion(ctx.f, node, JS, result);
  const c = convertExpr(ctx, node.expression);
  if (result === null) return map(c.expr, (e): readonly Stmt[] => [{ k: "expr", e }, done]);
  return fits(result, c.ty)
    ? map(c.expr, (v): readonly Stmt[] => [{ k: "return", value: v, span: here }])
    : err([...errorsOf(c.expr), ...errorsOf(conversion(ctx.f, node.expression, c.ty, result))]);
};

const convertReturn = (ctx: Ctx, node: ts.ReturnStatement): R<readonly Stmt[]> => {
  const here = spanOf(ctx.f, node);
  const sig = ctx.fn.signature;
  if (sig.k === "direct") return convertDirectReturn(ctx, node, sig.result, here);
  if (node.expression === undefined) return ok<readonly Stmt[]>([{ k: "return", value: null, span: here }]);
  return map(asJs(ctx, node.expression, convertExpr(ctx, node.expression)), (v): readonly Stmt[] =>
    ctx.fn.strict && v.k === "call" ? [{ k: "tailCall", call: v }] : [{ k: "return", value: v, span: here }],
  );
};

const isIntrinsicImport = (node: ts.ImportDeclaration): boolean => ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === INTRINSICS_MODULE;

const isTypeOnly = (node: ts.Statement): boolean =>
  ts.isInterfaceDeclaration(node) ||
  ts.isTypeAliasDeclaration(node) ||
  (ts.isImportDeclaration(node) && node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword) ||
  (ts.isExportDeclaration(node) && node.isTypeOnly);

const neverIntrinsic = (ctx: Ctx, node: ts.Expression): { readonly call: ts.CallExpression; readonly def: IntrinsicDef } | null => {
  const call = skip(node);
  if (!ts.isCallExpression(call)) return null;
  const callee = skip(call.expression);
  const res = ts.isIdentifier(callee) ? lookup(ctx.scope, callee.text) : null;
  return res?.k === "intrinsic" && res.def.result?.k === "never" ? { call, def: res.def } : null;
};

const convertStmt = (ctx: Ctx, st: St, node: ts.Statement, level: Level): StmtOut => {
  const just = (stmts: R<readonly Stmt[]>): StmtOut => ({ stmts, scope: ctx.scope, st });
  const step = (s: Step<readonly Stmt[]>): StmtOut => ({ stmts: s.r, scope: ctx.scope, st: s.st });
  const unsupported = (construct: string): StmtOut => just(nyi(ctx.f, node, construct));
  if (hasModifier(node, ts.SyntaxKind.DeclareKeyword) || isTypeOnly(node) || ts.isEmptyStatement(node)) return just(ok([]));
  if (hasModifier(node, ts.SyntaxKind.ExportKeyword)) return unsupported("export");
  if (ts.isExpressionStatement(node)) {
    const never = neverIntrinsic(ctx, node.expression);
    if (never !== null)
      return just(map(convertIntrinsicCall(ctx, never.call, never.def, true).expr, (call): readonly Stmt[] => (call.k === "intrinsic" ? [{ k: "noReturn", call }] : internal("an intrinsic call converted to another expression"))));
    return just(map(convertExpr(ctx, node.expression).expr, (e): readonly Stmt[] => [{ k: "expr", e }]));
  }
  if (ts.isVariableStatement(node)) return { ...convertDeclarations(ctx, node.declarationList), st };
  if (ts.isFunctionDeclaration(node)) return level !== "block" || node.body === undefined ? just(ok([])) : unsupported("function declaration in a block");
  if (ts.isIfStatement(node)) {
    const then = convertBlock(ctx, st, node.thenStatement);
    const els = node.elseStatement === undefined ? { r: ok<readonly Stmt[]>([]), st: then.st } : convertBlock(ctx, then.st, node.elseStatement);
    return step({ r: map3(condition(ctx, node.expression), then.r, els.r, (test, t, e): readonly Stmt[] => [{ k: "if", test, then: t, else: e }]), st: els.st });
  }
  if (ts.isWhileStatement(node)) {
    const body = convertBlock(ctx, st, node.statement);
    return step({ r: map2(condition(ctx, node.expression), body.r, (test, b): readonly Stmt[] => [{ k: "while", test, body: b }]), st: body.st });
  }
  if (ts.isForStatement(node)) return step(convertFor(ctx, st, node));
  if (ts.isBlock(node)) return step(convertBlock(ctx, st, node));
  if (ts.isReturnStatement(node)) return just(convertReturn(ctx, node));
  if (ts.isBreakStatement(node)) return node.label === undefined ? just(ok<readonly Stmt[]>([{ k: "break" }])) : unsupported("labelled break");
  if (ts.isContinueStatement(node)) return node.label === undefined ? just(ok<readonly Stmt[]>([{ k: "continue" }])) : unsupported("labelled continue");
  if (ts.isImportDeclaration(node)) return level !== "script" && isIntrinsicImport(node) ? just(ok([])) : unsupported("import declaration");
  if (ts.isExportDeclaration(node)) {
    const empty =
      node.moduleSpecifier === undefined && node.exportClause !== undefined && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length === 0;
    return empty ? just(ok([])) : unsupported("export declaration");
  }
  return unsupported(kindWords(node));
};

const convertFunction = (
  ctx: Ctx,
  st: St,
  d: FunctionDeclared,
  id: FuncId,
  shape: { readonly captures: readonly BindingId[]; readonly lifted: readonly Lifted[]; readonly signature: Signature; readonly paramTys: readonly Ty[] },
): Step<FuncId> => {
  const { captures, lifted, signature, paramTys } = shape;
  const node = d.node;
  if (node.asteriskToken !== undefined) return { r: nyi(ctx.f, node, "generator function"), st };
  if (hasModifier(node, ts.SyntaxKind.AsyncKeyword)) return { r: nyi(ctx.f, node, "async function"), st };
  const strict = ctx.fn.strict || hasUseStrict(ctx.f.file, d.body.statements);
  const params = node.parameters
    .filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"))
    .reduce(
      (acc: { readonly st: St; readonly out: List<R<readonly [string, BindingId]>> }, p) => {
        const reject = (r: R<readonly [string, BindingId]>) => ({ st: acc.st, out: cons(r, acc.out) });
        if (p.dotDotDotToken !== undefined) return reject(nyi(ctx.f, p, "rest parameter"));
        if (p.initializer !== undefined) return reject(nyi(ctx.f, p, "default parameter"));
        if (!ts.isIdentifier(p.name)) return reject(nyi(ctx.f, p.name, "destructuring parameter"));
        const a = allocate(acc.st, p.name.text, "param", { k: "ssa" });
        return { st: a.st, out: cons<R<readonly [string, BindingId]>>(ok([p.name.text, a.id] as const), acc.out) };
      },
      { st, out: null },
    );
  const paramList = all(toArray(params.out));
  const liftedEntries = lifted.map((l): Entry => [l.name, { k: "binding", id: l.binding, owner: id, ty: l.ty, constant: false, home: "lifted" }]);
  const scope = child(ctx.scope, [["arguments", { k: "arguments" }], ...liftedEntries, ...paramEntriesOf(paramList, id, paramTys)]);
  const here = spanOf(ctx.f, node);
  const list = convertList({ f: ctx.f, fn: { id, strict, captures, signature }, scope }, params.st, d.body.statements, "body");
  const result = map2(paramList, list.r, (ps, l): FuncSyntax => ({
    id,
    name: d.name,
    kind: { k: "normal", strict, thisMode: strict ? "strict" : "sloppy", constructorKind: "base" },
    signature,
    captures,
    params: ps.map(([, b]) => b),
    prologue: { boxes: l.boxes, hoisted: hoistedOf(l), globals: null, span: here },
    body: l.body,
    span: here,
  }));
  return { r: map(result, () => id), st: addFunc(list.st, result) };
};

const paramEntriesOf = (params: R<readonly (readonly [string, BindingId])[]>, owner: FuncId, tys: readonly Ty[]): readonly Entry[] =>
  (params.kind === "ok" ? params.value : []).map(([n, b], i): Entry => [n, { k: "binding", id: b, owner, ty: tys[i] ?? JS, constant: false, home: "ssa" }]);

const hoistedOf = (l: ListOut): readonly Hoisted[] => l.decls.flatMap((d) => (d.hoisted === null ? [] : [d.hoisted]));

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

const COMMONJS_PARAMS = ["exports", "require", "module", "__filename", "__dirname"] as const;

const allocateParams = (st: St, names: readonly string[]): { readonly st: St; readonly params: readonly (readonly [string, BindingId])[] } =>
  names.reduce(
    (acc: { readonly st: St; readonly params: readonly (readonly [string, BindingId])[] }, n) => {
      const a = allocate(acc.st, n, "param", { k: "ssa" });
      return { st: a.st, params: [...acc.params, [n, a.id] as const] };
    },
    { st, params: [] },
  );

const convertFile = (f: FileCtx, st: St, source: HirSource): Step<FuncId> => {
  const kind = source.kind;
  const reserved = reserveFunc(st);
  const id = reserved.id;
  const strict = kind.goal === "module" || kind.strictness === "strict" || hasUseStrict(f.file, f.file.statements);
  const imports = kind.goal === "script" ? ok<readonly Entry[]>([]) : intrinsicImports(f);
  const wrapper = allocateParams(reserved.st, kind.goal === "commonjs" ? COMMONJS_PARAMS : []);
  const params = paramEntriesOf(ok(wrapper.params), id, []);
  const outer: Scope = child(null, imports.kind === "ok" ? imports.value : []);
  const scope = kind.goal === "commonjs" ? child(outer, [["arguments", { k: "arguments" }], ...params]) : outer;
  const here: Span = { file: f.fileId, start: 0, end: f.file.text.length };
  const level: Level = kind.goal === "script" ? "script" : "body";
  const list = convertList({ f, fn: { id, strict, captures: [], signature: { k: "js" } }, scope }, wrapper.st, f.file.statements, level);
  const result = map2(imports, list.r, (_, l): FuncSyntax => ({
    id,
    name: "",
    kind:
      kind.goal === "module"
        ? { k: "module", topLevelAwait: false }
        : kind.goal === "script"
          ? { k: "script" }
          : { k: "normal", strict, thisMode: strict ? "strict" : "sloppy", constructorKind: "base" },
    signature: { k: "js" },
    captures: [],
    params: wrapper.params.map(([, b]) => b),
    prologue: {
      boxes: l.boxes,
      hoisted: hoistedOf(l),
      globals: kind.goal === "script" ? l.decls.flatMap((d) => (d.global === null ? [] : [d.global])) : null,
      span: here,
    },
    body: l.body,
    span: here,
  }));
  return { r: map(result, () => id), st: addFunc(list.st, result) };
};

const dense = <T extends { readonly id: number }>(xs: readonly T[], what: string): readonly T[] => {
  const sorted = [...xs].sort((a, b) => a.id - b.id);
  if (!sorted.every((x, i) => x.id === i)) return internal(`${what} ids are not dense`);
  return sorted;
};

export const convertModule = (sources: readonly HirSource[], checker: ts.TypeChecker, intrinsics: readonly IntrinsicDef[]): R<ModuleSyntax> => {
  const folded = sources.reduce(
    (acc: { readonly st: St; readonly files: List<R<FileSyntax>> }, source, i) => {
      const direct = importsIntrinsics(source.file) ? directFunctions(checker, source.file) : [];
      const f: FileCtx = {
        file: source.file,
        fileId: fileId(i),
        checker,
        intrinsics,
        direct: new Set(direct),
        lifted: liftedCaptures(checker, direct, source.kind.goal === "script"),
      };
      const step = convertFile(f, acc.st, source);
      const file = map(step.r, (top): FileSyntax => ({
        path: source.path,
        package: source.package,
        version: source.version,
        importsIntrinsics: importsIntrinsics(source.file),
        top,
      }));
      return { st: step.st, files: cons(file, acc.files) };
    },
    { st: { ids: { binding: 0, func: 0 }, bindings: null, funcs: null }, files: null },
  );
  return map(all(toArray(folded.files)), (files): ModuleSyntax => ({
    files,
    bindings: dense(toArray(folded.st.bindings), "binding"),
    funcs: dense(toArray(folded.st.funcs), "function"),
  }));
};
