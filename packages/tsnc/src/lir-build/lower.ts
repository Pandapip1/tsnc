import { blockId, funcId, resultType, runtimeFnId, staticCellId, stringId, valueId } from "../ir/index.js";
import type {
  BlockId,
  BlockKind,
  Callee,
  External,
  HBlock0,
  HFunc0,
  HInst0,
  HModule,
  HTerm0,
  HType,
  IntBits,
  IntrinsicDef,
  FuncId,
  LEdge,
  LFunc,
  LInst,
  LModule,
  LOp,
  LSig,
  LTerm,
  LType,
  MachineIntType,
  MachineOrJs,
  Param,
  RuntimeFn,
  RuntimeFnId,
  Span,
  StaticCell,
  StaticCellId,
  StringId,
  SourceFile,
  Symbol_,
  ValueId,
  WithStrings,
} from "../ir/index.js";
import { fromMachineOrJsL, GENERIC_CLOSURE, GENERIC_SIG, L_VALUE } from "../ir/lirTypes.js";
import { err, ok } from "../result.js";
import type { Result } from "../result.js";
import { EMPTY_BITS, FALSE_BITS, NULL_BITS, numberBits, numberValueBits, TRUE_BITS, UNDEFINED_BITS } from "./encoding.js";
import { GENERIC_ARG_REGISTERS, genericLowering } from "./generic.js";
import { fillLop } from "./lop.js";
import type { RtArg } from "./generic.js";
import { renameBlock } from "./renumber.js";
import { entrySymbol } from "./symbols.js";

export type RuntimeDecl = Omit<RuntimeFn, "id" | "name">;

export type RuntimeRow = {
  readonly params: readonly MachineOrJs[];
  readonly result: MachineOrJs | null;
  readonly effects: IntrinsicDef["effects"];
};

export const runtimeDecl = (row: RuntimeRow): RuntimeDecl => ({
  sig: {
    params: row.params.map((p) => ({ ty: fromMachineOrJsL(p), conv: "borrowed" as const })),
    ret: row.result === null ? null : { ty: fromMachineOrJsL(row.result), conv: "owned" },
  },
  mayThrow: row.effects.throws,
  mayCallJs: row.effects.callsJs,
  allocates: row.effects.allocates,
  reads: row.effects.reads,
  writes: row.effects.writes,
});

export type LowerError =
  | { readonly k: "notYetImplemented"; readonly construct: string; readonly span: Span }
  | { readonly k: "runtimeMissing"; readonly name: string; readonly span: Span }
  | { readonly k: "runtimeResult"; readonly name: string; readonly span: Span };

export type LowerInput = {
  readonly strings: readonly string[];
  readonly module: HModule;
  readonly runtime: ReadonlyMap<string, RuntimeRow>;
  readonly intrinsics: readonly IntrinsicDef[];
};

const ref = (kind: "box" | "env" | "dynEnv" | "iterRecord" | "forInIter"): LType => ({ k: "ref", kinds: [kind] });

export const lType = (t: HType): LType => {
  switch (t.k) {
    case "js":
      return L_VALUE;
    case "machine":
      return fromMachineOrJsL(t);
    case "box":
    case "env":
    case "dynEnv":
    case "iterRecord":
    case "forInIter":
      return ref(t.k);
    case "cell":
      return { k: "ref", kinds: t.kinds };
  }
};

type Runtime = {
  readonly idOf: (name: string, decl: RuntimeDecl) => RuntimeFnId;
  readonly rows: () => readonly { readonly name: string; readonly decl: RuntimeDecl }[];
};

const runtimeRegistry = (): Runtime => {
  const rows: { name: string; decl: RuntimeDecl }[] = [];
  return {
    idOf: (name, decl) => {
      const found = rows.findIndex((r) => r.name === name);
      if (found >= 0) return runtimeFnId(found);
      rows.push({ name, decl });
      return runtimeFnId(rows.length - 1);
    },
    rows: () => rows,
  };
};

type Externals = {
  readonly add: (ext: External) => Symbol_;
  readonly rows: () => readonly External[];
};

const externalRegistry = (): Externals => {
  const rows: External[] = [];
  return {
    add: (ext) => {
      if (!rows.some((r) => r.sym.mangled === ext.sym.mangled)) rows.push(ext);
      return ext.sym;
    },
    rows: () => rows,
  };
};

const cExternal = (def: IntrinsicDef, symbol: string): External => ({
  sym: { mangled: symbol },
  sig: {
    params: def.params.map((p) => ({ ty: fromMachineOrJsL(p), conv: "borrowed" as const })),
    ret: def.result === null || def.result.k === "never" ? null : { ty: fromMachineOrJsL(def.result), conv: "owned" },
  },
  mayThrow: def.effects.throws,
  mayCallJs: def.effects.callsJs,
  allocates: def.effects.allocates,
  reads: def.effects.reads,
  writes: def.effects.writes,
});

type Strings = {
  readonly cellOf: (s: StringId) => StaticCellId;
  readonly cells: () => readonly StaticCell[];
};

const stringCells = (): Strings => {
  const cells: StringId[] = [];
  return {
    cellOf: (s) => {
      const found = cells.indexOf(s);
      if (found >= 0) return staticCellId(found);
      cells.push(s);
      return staticCellId(cells.length - 1);
    },
    cells: () => cells.map((s): StaticCell => ({ k: "string", s })),
  };
};

type PreBlock = {
  readonly join: Param<LType>[];
  readonly insts: LInst[];
  term: LTerm;
  readonly extra: BlockKind;
  readonly group: number;
};

const PROLOGUE_GROUP = -1;

const MACHINE_INT_BITS: Readonly<Record<MachineIntType, IntBits>> = { i1: 1, i8: 8, i16: 16, i32: 32, i64: 64 };

const hirTypesOf = (func: HFunc0, intrinsics: readonly IntrinsicDef[]): ReadonlyMap<ValueId, HType> => {
  const types = new Map<ValueId, HType>(func.params.map((p) => [p.id, p.ty]));
  func.graph.blocks.forEach((b) => b.join.forEach((phi) => types.set(phi.id, phi.ty)));
  func.graph.blocks.forEach((b) =>
    b.insts.forEach((inst) => {
      const t = inst.result === null ? null : resultType(inst.op, (v) => types.get(v), intrinsics);
      if (inst.result !== null && t !== null) types.set(inst.result, t);
    }),
  );
  return types;
};

const lookup = <K, V>(map: ReadonlyMap<K, V>, what: string) => (k: K): V => {
  const found = map.get(k);
  if (found === undefined) throw new Error(`lir-build internal error: no ${what} for ${String(k)}`);
  return found;
};

const fileOf = (module: HModule, func: HFunc0): SourceFile => {
  const file = module.files[func.span.file];
  if (file === undefined) throw new Error(`lir-build internal error: function ${func.id} names file ${func.span.file}`);
  return file;
};

const directSig = (func: HFunc0): LSig => {
  const declared = func.params.slice(3 + func.captures.length);
  return {
    params: [
      { ty: GENERIC_CLOSURE, conv: "borrowed" },
      { ty: lType(func.params[1]!.ty), conv: "owned" },
      { ty: lType(func.params[2]!.ty), conv: "borrowed" },
      ...declared.map((p) => ({ ty: lType(p.ty), conv: "owned" as const })),
    ],
    ret: { ty: L_VALUE, conv: "owned" },
  };
};

const unsupportedKind = (func: HFunc0): string | null => {
  switch (func.kind.k) {
    case "normal":
    case "script":
      return null;
    case "module":
      return func.kind.topLevelAwait ? "top-level await" : null;
    case "generator":
      return func.kind.async ? "async generator function" : "generator function";
    case "async":
      return "async function";
    case "classFieldInit":
      return "class field initialiser";
    case "evalCode":
      return "eval code";
  }
};

const lowerFunc = (input: LowerInput, runtime: Runtime, externals: Externals, strings: Strings, func: HFunc0, errors: LowerError[]): LFunc | null => {
  const errorsBefore = errors.length;
  const notYet = (construct: string, span: Span): void => {
    errors.push({ k: "notYetImplemented", construct, span });
  };
  const hBlocks = func.graph.blocks;
  const hirTypes = hirTypesOf(func, input.intrinsics);
  const maxHir = Math.max(
    -1,
    ...func.params.map((p) => p.id),
    ...hBlocks.flatMap((b) => [...b.join.map((p) => p.id), ...b.insts.flatMap((i) => (i.result === null ? [] : [i.result]))]),
  );
  let nextTemp = maxHir + 1;
  const fresh = (): ValueId => valueId(nextTemp++);

  const kindProblem = unsupportedKind(func);
  if (kindProblem !== null) notYet(kindProblem, func.span);
  if (func.captures.length > 0) notYet("closure captures", func.span);
  if (func.restParam) notYet("rest parameter", func.span);

  const blocks: PreBlock[] = [];
  const newBlock = (join: Param<LType>[], group: number): number => {
    blocks.push({ join, insts: [], term: { t: "trap", reason: "internal" }, extra: { k: "normal" }, group });
    return blocks.length - 1;
  };
  const hirBlock = (b: BlockId): BlockId => blockId(b + 1);

  const sig = directSig(func);
  const closure = fresh();
  const declared = func.params.slice(3 + func.captures.length);
  const prologue = newBlock(
    [
      { id: closure, ty: sig.params[0]!.ty },
      { id: func.params[1]!.id, ty: sig.params[1]!.ty },
      { id: func.params[2]!.id, ty: sig.params[2]!.ty },
      ...declared.map((p, i) => ({ id: p.id, ty: sig.params[i + 3]!.ty })),
    ],
    PROLOGUE_GROUP,
  );
  hBlocks.forEach((b, i) => newBlock(b.join.map((phi) => ({ id: phi.id, ty: lType(phi.ty) })), i));
  blocks[prologue]!.insts.push(
    { result: func.params[0]!.id, span: func.span, op: { op: "boxRef", a: closure } },
  );
  blocks[prologue]!.term = { t: "jump", edge: { to: hirBlock(blockId(0)), args: [] } };

  const phiArgs = (from: BlockId, to: BlockId, occurrence: number): readonly ValueId[] =>
    hBlocks[to]!.join.map((phi) => phi.incoming.filter((x) => x.from === from)[occurrence]!.v);
  const edgeTo = (from: BlockId, to: BlockId, occurrence: number): LEdge => ({ to: hirBlock(to), args: phiArgs(from, to, occurrence) });

  hBlocks.forEach((hb: HBlock0, bi) => {
    const b = blockId(bi);
    let cur = hirBlock(b);
    const emit = (result: ValueId | null, span: Span, op: LOp): void => {
      blocks[cur]!.insts.push({ result, span, op });
    };
    const constant = (span: Span, op: LOp): ValueId => {
      const v = fresh();
      emit(v, span, op);
      return v;
    };
    const argValue = (a: RtArg, span: Span): ValueId => {
      switch (a.k) {
        case "operand":
          return a.v;
        case "undefined":
          return constant(span, { op: "valueConst", raw: UNDEFINED_BITS });
        case "number":
          return constant(span, { op: "valueConst", raw: numberValueBits(a.n) });
        case "i32":
          return constant(span, { op: "int", bits: 32, v: BigInt(a.n) });
        case "i1":
          return constant(span, { op: "int", bits: 1, v: a.b ? 1n : 0n });
        case "string":
          return constant(span, { op: "staticCell", cell: strings.cellOf(a.s) });
      }
    };
    const invoke = (callee: Callee, args: readonly ValueId[], ret: LType | null, result: ValueId | null): void => {
      const cont = newBlock(ret === null ? [] : [{ id: result ?? fresh(), ty: ret }], bi);
      blocks[cur]!.term = { t: "invoke", callee, args, normal: { to: blockId(cont), args: [] }, unwind: null };
      cur = blockId(cont);
    };
    const callRuntime = (name: string, args: readonly RtArg[], result: ValueId | null, span: Span): void => {
      const row = input.runtime.get(name);
      if (row === undefined) {
        errors.push({ k: "runtimeMissing", name, span });
        return;
      }
      const decl = runtimeDecl(row);
      const ret = decl.sig.ret;
      if (result !== null && ret === null) {
        errors.push({ k: "runtimeResult", name, span });
        return;
      }
      const values = args.map((a) => argValue(a, span));
      const fn = runtime.idOf(name, decl);
      if (decl.mayThrow || decl.mayCallJs) invoke({ k: "runtime", fn }, values, ret === null ? null : ret.ty, result);
      else emit(ret === null ? null : (result ?? fresh()), span, { op: "callNT", callee: { k: "runtime", fn }, args: values });
    };
    const lowerInst = (inst: HInst0): void => {
      const op = inst.op;
      switch (op.op) {
        case "undefined":
          return emit(inst.result, inst.span, { op: "valueConst", raw: UNDEFINED_BITS });
        case "null":
          return emit(inst.result, inst.span, { op: "valueConst", raw: NULL_BITS });
        case "empty":
          return emit(inst.result, inst.span, { op: "valueConst", raw: EMPTY_BITS });
        case "bool":
          return emit(inst.result, inst.span, { op: "valueConst", raw: op.b ? TRUE_BITS : FALSE_BITS });
        case "number":
          return emit(inst.result, inst.span, { op: "valueConst", raw: numberBits(op.bits) });
        case "string":
          return emit(inst.result, inst.span, { op: "staticCell", cell: strings.cellOf(op.s) });
        case "machineInt":
          return emit(inst.result, inst.span, { op: "int", bits: MACHINE_INT_BITS[op.m], v: op.v });
        case "isEmpty": {
          const test = constant(inst.span, { op: "tagTest", a: op.v, test: "empty" });
          return emit(inst.result, inst.span, { op: "boxBool", a: test });
        }
        case "intrinsic": {
          const def = input.intrinsics[op.id]!;
          switch (def.lower.k) {
            case "llvm":
              return emit(inst.result, inst.span, { op: "intrinsic", id: op.id, args: op.args });
            case "runtime":
              return callRuntime(def.lower.name, op.args.map((v) => ({ k: "operand", v })), inst.result, inst.span);
            case "lop":
              return emit(inst.result, inst.span, fillLop(def.lower.template, op.args));
            case "c": {
              const ext = cExternal(def, def.lower.symbol);
              const callee = { k: "external", sym: externals.add(ext) } as const;
              const ret = ext.sig.ret === null ? null : ext.sig.ret.ty;
              return ext.mayThrow || ext.mayCallJs
                ? invoke(callee, op.args, ret, inst.result)
                : emit(ret === null ? null : (inst.result ?? fresh()), inst.span, { op: "callNT", callee, args: op.args });
            }
          }
        }
        default: {
          const g = genericLowering(op);
          if (g === null) return notYet(op.op, inst.span);
          if (g.k === "notYet") return notYet(g.construct, inst.span);
          return callRuntime(g.name, g.args, inst.result, inst.span);
        }
      }
    };
    if (hb.extra.handler !== null) notYet("exception handler", func.span);
    hb.insts.forEach(lowerInst);
    const lowerTerm = (t: HTerm0): LTerm => {
      switch (t.t) {
        case "jump":
          return { t: "jump", edge: edgeTo(b, t.edge.to, 0) };
        case "return":
          return { t: "return", v: t.v };
        case "throw":
          return { t: "throw", v: t.v, unwind: null };
        case "unreachable":
          return { t: "trap", reason: "unreachable" };
        case "branch": {
          const condType = hirTypes.get(t.cond);
          const truth =
            condType?.k === "machine" && condType.m === "i1" ? t.cond : constant(func.span, { op: "tagTest", a: t.cond, test: "true" });
          const second = t.else.to === t.then.to ? 1 : 0;
          return { t: "branch", cond: truth, then: edgeTo(b, t.then.to, 0), else: edgeTo(b, t.else.to, second), weight: "none" };
        }
        case "switch":
        case "tailCall":
        case "yield":
        case "await":
          notYet(t.t, func.span);
          return { t: "trap", reason: "internal" };
      }
    };
    blocks[cur]!.term = lowerTerm(hb.term);
  });

  if (errors.length > errorsBefore) return null;
  const order = blocks.map((_, i) => i).sort((x, y) => blocks[x]!.group - blocks[y]!.group || x - y);
  const blockMap = new Map(order.map((pre, i) => [pre, blockId(i)]));
  const valueMap = new Map<ValueId, ValueId>();
  order.forEach((pre) => {
    const blk = blocks[pre]!;
    blk.join.forEach((p) => valueMap.set(p.id, valueId(valueMap.size)));
    blk.insts.forEach((inst) => {
      if (inst.result !== null) valueMap.set(inst.result, valueId(valueMap.size));
    });
  });
  const renaming = { v: lookup(valueMap, "value"), b: lookup(blockMap, "block") };
  return {
    id: funcId(func.id),
    name: entrySymbol(input.strings, fileOf(input.module, func), input.strings[func.name] ?? "", "direct", func.id),
    linkage: "internal",
    sig,
    kind: { k: "jsEntry", entry: { k: "direct" } },
    graph: { blocks: order.map((pre) => renameBlock(blocks[pre]!, renaming)) },
    span: func.span,
  };
};

const GENERIC_FIXED = 3;
const ARGC = GENERIC_FIXED;
const FIRST_REGISTER = GENERIC_FIXED + 1;

const lowerGeneric = (input: LowerInput, func: HFunc0, id: FuncId, errors: LowerError[]): LFunc | null => {
  const declared = func.params.length - GENERIC_FIXED - func.captures.length;
  if (declared > GENERIC_ARG_REGISTERS) {
    errors.push({ k: "notYetImplemented", construct: "more than 4 parameters", span: func.span });
    return null;
  }
  const params = GENERIC_SIG.params.map((p, i) => ({ id: valueId(i), ty: p.ty }));
  const fixed = Array.from({ length: GENERIC_FIXED }, (_, i) => valueId(i));
  const register = (i: number): ValueId => valueId(FIRST_REGISTER + i);
  const call = (args: readonly ValueId[]): LTerm => ({ t: "tailCall", callee: { k: "func", func: func.id }, args: [...fixed, ...args] });
  const undef = valueId(params.length);
  const joined = Array.from({ length: declared }, (_, i) => valueId(params.length + 1 + i));
  const edge = (argc: number): LEdge => ({ to: blockId(1), args: Array.from({ length: declared }, (_, i) => (i < argc ? register(i) : undef)) });
  const blocks: LFunc["graph"]["blocks"] =
    declared === 0
      ? [{ join: params, insts: [], term: call([]), extra: { k: "normal" } }]
      : [
          {
            join: params,
            insts: [{ result: undef, span: func.span, op: { op: "valueConst", raw: UNDEFINED_BITS } }],
            term: {
              t: "switchInt",
              on: valueId(ARGC),
              cases: Array.from({ length: declared }, (_, k) => ({ v: BigInt(k), edge: edge(k) })),
              dflt: edge(declared),
            },
            extra: { k: "normal" },
          },
          { join: joined.map((v) => ({ id: v, ty: L_VALUE })), insts: [], term: call(joined), extra: { k: "normal" } },
        ];
  return {
    id,
    name: entrySymbol(input.strings, fileOf(input.module, func), input.strings[func.name] ?? "", "generic", id),
    linkage: "internal",
    sig: GENERIC_SIG,
    kind: { k: "jsEntry", entry: { k: "generic", direct: func.id } },
    graph: { blocks },
    span: func.span,
  };
};

export const lowerModule = (input: LowerInput): Result<WithStrings<LModule>, readonly LowerError[]> => {
  const errors: LowerError[] = [];
  const runtime = runtimeRegistry();
  const cells = stringCells();
  const externals = externalRegistry();
  const funcs = input.module.funcs.map((f): LFunc | null => {
    if (f.stage === "speculated") {
      errors.push({ k: "notYetImplemented", construct: "speculated function", span: f.span });
      return null;
    }
    return lowerFunc(input, runtime, externals, cells, f, errors);
  });
  const count = input.module.funcs.length;
  const generics = input.module.funcs.map((f): LFunc | null =>
    f.stage === "speculated" ? null : lowerGeneric(input, f, funcId(count + f.id), errors),
  );
  if (errors.length > 0) return err(errors);
  const strings = [...input.strings];
  const nameId = (name: string): number => {
    const found = strings.indexOf(name);
    if (found >= 0) return found;
    strings.push(name);
    return strings.length - 1;
  };
  const runtimeFns: RuntimeFn[] = runtime.rows().map((r, i) => ({ id: runtimeFnId(i), name: stringId(nameId(r.name)), ...r.decl }));
  return ok({
    strings,
    module: {
      files: input.module.files,
      shapes: input.module.shapes,
      icSites: input.module.icSites,
      layouts: [],
      staticCells: cells.cells(),
      runtimeFns,
      externals: externals.rows(),
      resumePoints: [],
      funcs: [...funcs, ...generics].filter((f): f is LFunc => f !== null),
    },
  });
};
