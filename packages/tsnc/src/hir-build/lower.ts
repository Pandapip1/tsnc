import type { Binding, HBlock0, HFunc0, HInst0, HModule, HOp0, HTerm0, HType, Key as HKey } from "../ir/hir.js";
import { resultType, T_CALLABLE, T_VALUE } from "../ir/hirTypes.js";
import type { BindingId, BlockId, FuncId, Param, Span, StringId, ValueId } from "../ir/skeleton.js";
import { blockId, fileId, stringId, valueId } from "../ir/skeleton.js";
import type { IntrinsicDef } from "../ir/tables.js";
import type { WithStrings } from "../ir/text.js";
import type { ModuleSyntax } from "./convert.js";
import { resumePoints } from "./resume.js";
import type { Expr, FuncSyntax, Key, Stmt, Ty } from "./syntax.js";

type Temp = number & { readonly __brand: "Temp" };
type Resolve = (t: Temp) => ValueId;

type PreInst = { readonly result: Temp | null; readonly span: Span; readonly hint: HType | null; readonly op: (r: Resolve) => HOp0 };

type PreBlock = {
  readonly insts: PreInst[];
  term: ((r: Resolve) => HTerm0) | null;
  readonly preds: BlockId[];
  sealed: boolean;
  readonly phis: Temp[];
  readonly incomplete: Map<BindingId, Temp>;
  readonly defs: Map<BindingId, Temp>;
};

type PhiState = { readonly block: BlockId; readonly operands: Temp[] };

type Interner = { readonly strings: string[]; readonly index: Map<string, StringId> };

type FuncState = {
  readonly blocks: PreBlock[];
  readonly types: HType[];
  readonly phis: Map<Temp, PhiState>;
  readonly replaced: Map<Temp, Temp>;
  readonly users: Map<Temp, Set<Temp>>;
  readonly bindingTypes: Map<BindingId, HType>;
  readonly intrinsics: readonly IntrinsicDef[];
  readonly interner: Interner;
  readonly homes: readonly Binding["home"][];
  current: BlockId | null;
};

type Lazy = { id: BlockId | null };
type Loop = { readonly brk: Lazy; readonly cont: Lazy };

const internal = (what: string): never => {
  throw new Error(`internal: ${what}`);
};

const intern = (it: Interner, s: string): StringId => {
  const known = it.index.get(s);
  if (known !== undefined) return known;
  const id = stringId(it.strings.length);
  it.strings.push(s);
  it.index.set(s, id);
  return id;
};

const f64Bits = (d: number): bigint => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, d);
  return view.getBigUint64(0);
};

const phiType = (t: Ty): HType => (t.k === "js" ? T_VALUE : t.k === "machine" ? { k: "machine", m: t.m } : { k: "cell", kinds: t.kinds });

const newTemp = (st: FuncState, ty: HType): Temp => {
  st.types.push(ty);
  return (st.types.length - 1) as Temp;
};

const find = (st: FuncState, t: Temp): Temp => {
  const next = st.replaced.get(t);
  return next === undefined ? t : find(st, next);
};

const newBlock = (st: FuncState, sealed: boolean): BlockId => {
  st.blocks.push({ insts: [], term: null, preds: [], sealed, phis: [], incomplete: new Map(), defs: new Map() });
  return blockId(st.blocks.length - 1);
};

const block = (st: FuncState, b: BlockId): PreBlock => st.blocks[b] ?? internal(`block ${b} does not exist`);

const current = (st: FuncState): BlockId => st.current ?? internal("code emitted into an unreachable point");

const emit = (st: FuncState, span: Span, hint: HType | null, op: (r: Resolve) => HOp0): Temp | null => {
  const ty = resultType(op((t) => valueId(t)), (v) => st.types[v], st.intrinsics);
  const result = ty === null ? null : newTemp(st, ty);
  block(st, current(st)).insts.push({ result, span, hint, op });
  return result;
};

const value = (st: FuncState, span: Span, hint: HType | null, op: (r: Resolve) => HOp0): Temp =>
  emit(st, span, hint, op) ?? internal("an op used as a value has no result");

const terminate = (st: FuncState, term: (r: Resolve) => HTerm0, targets: readonly BlockId[]): void => {
  const b = current(st);
  block(st, b).term = term;
  targets.forEach((t) => block(st, t).preds.push(b));
  st.current = null;
};

const jump = (st: FuncState, to: BlockId): void => terminate(st, () => ({ t: "jump", edge: { to } }), [to]);

const jumpLazy = (st: FuncState, to: Lazy): void => {
  const target = to.id ?? newBlock(st, false);
  to.id = target;
  jump(st, target);
};

const branch = (st: FuncState, cond: Temp, then: BlockId, els: BlockId): void =>
  terminate(st, (r) => ({ t: "branch", cond: r(cond), then: { to: then }, else: { to: els } }), [then, els]);

const writeVar = (st: FuncState, b: BlockId, binding: BindingId, t: Temp): void => {
  block(st, b).defs.set(binding, t);
};

const readVar = (st: FuncState, b: BlockId, binding: BindingId): Temp => {
  const def = block(st, b).defs.get(binding);
  return def === undefined ? readVarRecursive(st, b, binding) : find(st, def);
};

const newPhi = (st: FuncState, b: BlockId, binding: BindingId): Temp => {
  const t = newTemp(st, st.bindingTypes.get(binding) ?? internal(`binding ${binding} read before its declaration was lowered`));
  st.phis.set(t, { block: b, operands: [] });
  block(st, b).phis.push(t);
  return t;
};

const readVarRecursive = (st: FuncState, b: BlockId, binding: BindingId): Temp => {
  const blk = block(st, b);
  const only = blk.preds.length === 1 ? blk.preds[0] : undefined;
  const val = ((): Temp => {
    if (!blk.sealed) {
      const phi = newPhi(st, b, binding);
      blk.incomplete.set(binding, phi);
      return phi;
    }
    if (only !== undefined) return readVar(st, only, binding);
    const phi = newPhi(st, b, binding);
    writeVar(st, b, binding, phi);
    return addPhiOperands(st, binding, phi);
  })();
  writeVar(st, b, binding, val);
  return val;
};

const usersOf = (st: FuncState, t: Temp): Set<Temp> => {
  const known = st.users.get(t);
  if (known !== undefined) return known;
  const fresh = new Set<Temp>();
  st.users.set(t, fresh);
  return fresh;
};

const phiState = (st: FuncState, phi: Temp): PhiState => st.phis.get(phi) ?? internal(`temp ${phi} is not a phi`);

const addPhiOperands = (st: FuncState, binding: BindingId, phi: Temp): Temp => {
  const ps = phiState(st, phi);
  block(st, ps.block).preds.forEach((p) => {
    const o = readVar(st, p, binding);
    ps.operands.push(o);
    usersOf(st, o).add(phi);
  });
  return tryRemoveTrivialPhi(st, phi);
};

const tryRemoveTrivialPhi = (st: FuncState, phi: Temp): Temp => {
  const others = [...new Set(phiState(st, phi).operands.map((o) => find(st, o)))].filter((o) => o !== phi);
  const same = others.length === 1 ? others[0] : undefined;
  if (others.length === 0) return internal(`phi ${phi} has no defining operand`);
  if (same === undefined) return phi;
  const users = [...usersOf(st, phi)].filter((u) => u !== phi);
  st.replaced.set(phi, same);
  st.phis.delete(phi);
  users.forEach((u) => usersOf(st, same).add(u));
  users.forEach((u) => {
    if (st.phis.has(u)) tryRemoveTrivialPhi(st, u);
  });
  return find(st, same);
};

const seal = (st: FuncState, b: BlockId): void => {
  const blk = block(st, b);
  blk.sealed = true;
  [...blk.incomplete].forEach(([binding, phi]) => addPhiOperands(st, binding, phi));
};

const lowerKey = (st: FuncState, key: Key): ((r: Resolve) => HKey) => {
  switch (key.k) {
    case "name": {
      const s = intern(st.interner, key.s);
      return () => ({ k: "name", s });
    }
    case "index": {
      const i = key.i;
      return () => ({ k: "index", i });
    }
    case "value": {
      const v = lowerExpr(st, key.v);
      return (r) => ({ k: "value", v: r(v) });
    }
  }
};

const undefinedAt = (st: FuncState, span: Span): Temp => value(st, span, null, () => ({ op: "undefined" }));

const lowerExpr = (st: FuncState, e: Expr): Temp => {
  switch (e.k) {
    case "number": {
      const bits = f64Bits(e.value);
      return value(st, e.span, null, () => ({ op: "number", bits }));
    }
    case "string": {
      const s = intern(st.interner, e.value);
      return value(st, e.span, null, () => ({ op: "string", s }));
    }
    case "bool": {
      const b = e.value;
      return value(st, e.span, null, () => ({ op: "bool", b }));
    }
    case "null":
      return value(st, e.span, null, () => ({ op: "null" }));
    case "read":
      return readVar(st, current(st), e.binding);
    case "global": {
      const name = intern(st.interner, e.name);
      const typeofContext = e.typeofContext;
      return value(st, e.span, e.hint, () => ({ op: "globalLoad", name, typeofContext }));
    }
    case "unary": {
      const a = lowerExpr(st, e.a);
      const o = e.o;
      return value(st, e.span, e.hint, (r) => ({ op: "unary", o, a: r(a) }));
    }
    case "binary": {
      const a = lowerExpr(st, e.a);
      const b = lowerExpr(st, e.b);
      const o = e.o;
      return value(st, e.span, e.hint, (r) => ({ op: "binary", o, a: r(a), b: r(b) }));
    }
    case "getProp": {
      const obj = lowerExpr(st, e.obj);
      const key = lowerKey(st, e.key);
      return value(st, e.span, e.hint, (r) => ({ op: "getProp", obj: r(obj), key: key(r) }));
    }
    case "call": {
      const { callee, thisArg } = lowerCallee(st, e);
      const args = e.args.map((a) => lowerExpr(st, a));
      const self = thisArg ?? undefinedAt(st, e.span);
      return value(st, e.span, e.hint, (r) => ({ op: "call", callee: r(callee), thisArg: r(self), args: args.map((a) => ({ v: r(a), spread: false })) }));
    }
    case "intrinsic": {
      const args = e.args.map((a) => lowerExpr(st, a));
      const id = e.def.id;
      const result = emit(st, e.span, null, (r) => ({ op: "intrinsic", id, args: args.map(r) }));
      return result ?? undefinedAt(st, e.span);
    }
    case "assign": {
      const v = lowerExpr(st, e.value);
      writeVar(st, current(st), e.binding, v);
      return v;
    }
  }
};

const lowerCallee = (st: FuncState, e: Expr & { readonly k: "call" }): { readonly callee: Temp; readonly thisArg: Temp | null } => {
  const c = e.callee;
  if (c.k === "plain") return { callee: lowerExpr(st, c.fn), thisArg: null };
  const obj = lowerExpr(st, c.obj);
  const key = lowerKey(st, c.key);
  return { callee: value(st, c.span, c.hint, (r) => ({ op: "getProp", obj: r(obj), key: key(r) })), thisArg: obj };
};

const condition = (st: FuncState, test: Expr): Temp => {
  const c = lowerExpr(st, test);
  return value(st, test.span, null, (r) => ({ op: "toBoolean", a: r(c) }));
};

const lowerStmts = (st: FuncState, stmts: readonly Stmt[], loops: readonly Loop[]): void =>
  stmts.forEach((s) => {
    if (st.current !== null) lowerStmt(st, s, loops);
  });

const innermost = (loops: readonly Loop[]): Loop => loops[loops.length - 1] ?? internal("break or continue outside a loop");

const lowerIf = (st: FuncState, s: Stmt & { readonly k: "if" }, loops: readonly Loop[]): void => {
  const c = condition(st, s.test);
  const thenB = newBlock(st, true);
  const elseB = s.else.length > 0 ? newBlock(st, true) : null;
  const join: Lazy = { id: elseB === null ? newBlock(st, false) : null };
  branch(st, c, thenB, elseB ?? join.id ?? internal("if without a join"));
  st.current = thenB;
  lowerStmts(st, s.then, loops);
  if (st.current !== null) jumpLazy(st, join);
  if (elseB !== null) {
    st.current = elseB;
    lowerStmts(st, s.else, loops);
    if (st.current !== null) jumpLazy(st, join);
  }
  if (join.id !== null) seal(st, join.id);
  st.current = join.id;
};

const lowerWhile = (st: FuncState, s: Stmt & { readonly k: "while" }, loops: readonly Loop[]): void => {
  const header = newBlock(st, false);
  jump(st, header);
  st.current = header;
  const c = condition(st, s.test);
  const body = newBlock(st, true);
  const exit = newBlock(st, false);
  branch(st, c, body, exit);
  st.current = body;
  lowerStmts(st, s.body, [...loops, { brk: { id: exit }, cont: { id: header } }]);
  if (st.current !== null) jump(st, header);
  seal(st, header);
  seal(st, exit);
  st.current = exit;
};

const lowerFor = (st: FuncState, s: Stmt & { readonly k: "for" }, loops: readonly Loop[]): void => {
  lowerStmts(st, s.init, loops);
  if (st.current === null) return;
  const header = newBlock(st, false);
  jump(st, header);
  st.current = header;
  const exit: Lazy = { id: null };
  if (s.test !== null) {
    const c = condition(st, s.test);
    const body = newBlock(st, true);
    exit.id = newBlock(st, false);
    branch(st, c, body, exit.id);
    st.current = body;
  }
  const update = s.update;
  const cont: Lazy = { id: update === null ? header : null };
  lowerStmts(st, s.body, [...loops, { brk: exit, cont }]);
  if (st.current !== null) jumpLazy(st, cont);
  if (update !== null && cont.id !== null) {
    seal(st, cont.id);
    st.current = cont.id;
    lowerExpr(st, update);
    jump(st, header);
  }
  seal(st, header);
  if (exit.id !== null) seal(st, exit.id);
  st.current = exit.id;
};

const lowerStmt = (st: FuncState, s: Stmt, loops: readonly Loop[]): void => {
  switch (s.k) {
    case "expr":
      lowerExpr(st, s.e);
      return;
    case "let": {
      st.bindingTypes.set(s.binding, phiType(s.ty));
      const v = s.init === null ? undefinedAt(st, s.span) : lowerExpr(st, s.init);
      writeVar(st, current(st), s.binding, v);
      return;
    }
    case "if":
      return lowerIf(st, s, loops);
    case "while":
      return lowerWhile(st, s, loops);
    case "for":
      return lowerFor(st, s, loops);
    case "return": {
      const v = s.value === null ? undefinedAt(st, s.span) : lowerExpr(st, s.value);
      return terminate(st, (r) => ({ t: "return", v: r(v) }), []);
    }
    case "tailCall": {
      const call = s.call;
      const { callee, thisArg } = lowerCallee(st, call);
      const args = call.args.map((a) => lowerExpr(st, a));
      const self = thisArg ?? undefinedAt(st, call.span);
      return terminate(st, (r) => ({ t: "tailCall", callee: r(callee), thisArg: r(self), args: args.map((a) => ({ v: r(a), spread: false })) }), []);
    }
    case "break":
      return jumpLazy(st, innermost(loops).brk);
    case "continue":
      return jumpLazy(st, innermost(loops).cont);
  }
};

const finalize = (st: FuncState, params: readonly Temp[]): { readonly params: readonly Param<HType>[]; readonly blocks: readonly HBlock0[] } => {
  const order: readonly Temp[] = [
    ...params,
    ...st.blocks.flatMap((b) => [...b.phis.filter((p) => st.phis.has(p)), ...b.insts.flatMap((i) => (i.result === null ? [] : [i.result]))]),
  ];
  const ids = new Map(order.map((t, i) => [t, valueId(i)] as const));
  const resolve: Resolve = (t) => ids.get(find(st, t)) ?? internal(`temp ${t} has no value id`);
  const typeOf = (t: Temp): HType => st.types[t] ?? internal(`temp ${t} has no type`);
  const blocks = st.blocks.map((b): HBlock0 => {
    const term = b.term ?? internal("a block has no terminator");
    return {
      join: b.phis
        .filter((p) => st.phis.has(p))
        .map((p) => ({
          id: resolve(p),
          ty: typeOf(p),
          incoming: phiState(st, p)
            .operands.map((o, k) => ({ from: b.preds[k] ?? internal("phi operand without a predecessor"), v: resolve(o) }))
            .sort((x, y) => x.from - y.from),
        })),
      insts: b.insts.map((i): HInst0 => ({ result: i.result === null ? null : resolve(i.result), span: i.span, hint: i.hint, op: i.op(resolve) })),
      term: term(resolve),
      extra: { handler: null },
    };
  });
  return { params: params.map((t) => ({ id: resolve(t), ty: typeOf(t) })), blocks };
};

type ModuleCtx = { readonly intrinsics: readonly IntrinsicDef[]; readonly interner: Interner; readonly homes: readonly Binding["home"][] };

const lowerFunc = (mc: ModuleCtx, fn: FuncSyntax): HFunc0 => {
  const name = intern(mc.interner, fn.name);
  const st: FuncState = {
    blocks: [],
    types: [],
    phis: new Map(),
    replaced: new Map(),
    users: new Map(),
    bindingTypes: new Map(),
    intrinsics: mc.intrinsics,
    interner: mc.interner,
    homes: mc.homes,
    current: null,
  };
  const closure = newTemp(st, T_CALLABLE);
  const fixed = [closure, newTemp(st, T_VALUE), newTemp(st, T_VALUE)];
  const declared = fn.params.map((b) => {
    st.bindingTypes.set(b, T_VALUE);
    return [b, newTemp(st, T_VALUE)] as const;
  });
  st.current = newBlock(st, true);
  declared.forEach(([b, t]) => writeVar(st, current(st), b, t));
  const closures = new Map<FuncId, Temp>(
    fn.prologue.hoisted.map((h) => {
      const func = h.func;
      const t = value(st, h.span, null, () => ({ op: "closure", func, captures: [], home: null }));
      if (homeOf(st, h.binding).k === "ssa") {
        st.bindingTypes.set(h.binding, T_VALUE);
        writeVar(st, current(st), h.binding, t);
      }
      return [func, t] as const;
    }),
  );
  const globals = fn.prologue.globals;
  if (globals !== null) {
    const decls = globals.map((g) => ({ name: intern(mc.interner, g.name), fn: closures.get(g.fn) ?? internal("global function without a closure") }));
    emit(st, fn.prologue.span, null, (r) => ({ op: "globalDeclare", decls: decls.map((d) => ({ name: d.name, kind: "function" as const, fn: r(d.fn) })) }));
  }
  lowerStmts(st, fn.body, []);
  if (st.current !== null) {
    const u = undefinedAt(st, fn.span);
    terminate(st, (r) => ({ t: "return", v: r(u) }), []);
  }
  const done = finalize(st, [...fixed, ...declared.map(([, t]) => t)]);
  return {
    id: fn.id,
    name,
    kind: fn.kind,
    params: done.params,
    restParam: false,
    captures: [],
    span: fn.span,
    stage: "generic",
    graph: { blocks: done.blocks },
    resumePoints: resumePoints(done.blocks, mc.intrinsics),
  };
};

const homeOf = (st: FuncState, b: BindingId): Binding["home"] => st.homes[b] ?? internal(`binding ${b} has no home`);

export const lowerModule = (syntax: ModuleSyntax, intrinsics: readonly IntrinsicDef[]): WithStrings<HModule> => {
  const interner: Interner = { strings: [], index: new Map() };
  const files = syntax.files.map((f, i) => ({ id: fileId(i), path: intern(interner, f.path), importsIntrinsics: f.importsIntrinsics }));
  const bindings = syntax.bindings.map((b): Binding => ({ id: b.id, name: intern(interner, b.name), kind: b.kind, home: b.home }));
  const mc: ModuleCtx = { intrinsics, interner, homes: bindings.map((b) => b.home) };
  const generic = syntax.funcs.map((fn) => lowerFunc(mc, fn));
  return {
    strings: interner.strings,
    module: {
      files,
      bindings,
      shapes: [],
      icSites: [],
      envLayouts: [],
      evalContracts: [],
      assumptions: [],
      heapLocs: [],
      generic,
      funcs: generic,
    },
  };
};
