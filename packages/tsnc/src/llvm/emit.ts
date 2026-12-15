import llvm from "@designliquido/llvm-bindings";
import type {
  BlockId,
  Callee,
  IntrinsicDef,
  LBlock,
  LEdge,
  LFunc,
  LInst,
  LModule,
  LOp,
  LSig,
  LTerm,
  LType,
  Span,
  TagTest,
  ValueId,
} from "../ir/index.js";
import { cfgOf, fromMachineOrJsL } from "../ir/index.js";
import { GENERIC_SIG, lSuccs } from "../ir/lirTypes.js";
import { err, ok, type Result } from "../result.js";
import { createTargetMachine, ehModel, TRACKED_ADDRESS_SPACE, withNonIntegralTracked, type EhModel, type Target } from "./target.js";

export type EmitInput = { readonly strings: readonly string[]; readonly module: LModule; readonly intrinsics: readonly IntrinsicDef[] };

export type EmitError = { readonly k: "notYetImplemented"; readonly construct: string; readonly waitsOn: string; readonly span: Span };

export type Emitted = { readonly ir: string; readonly object: Buffer };

const NUMBER_TAG = 0xfffe_0000_0000_0000n;
const DOUBLE_OFFSET = 0x0002_0000_0000_0000n;
const NOT_CELL_MASK = NUMBER_TAG | 0x2n;
const UNDEFINED_TAG = 0x8n;
const NULL_VALUE = 0x2n;
const FALSE_VALUE = 0x6n;
const UNDEFINED_VALUE = 0xan;
const CANONICAL_NAN = 0x7ff8_0000_0000_0000n;
const SHAPE_OFFSET = 8;
const FUNCTION_CODE_OFFSET = 16;
const IC_CAPACITY = 4;
const COLD_WEIGHT = 1;
const HOT_WEIGHT = 2000;

const WAITS_RUNTIME_ABI = "the runtime ABI rows AB1 to AB5 (U1f)";
const WAITS_LAYOUTS = "the runtime layouts AB4 and FA1 (U1f)";
const WAITS_EXCEPTIONS = "tsm::Exception and rt_throw (U5)";
const WAITS_COROUTINES = "coroutines (U13)";
const WAITS_FUNCLETS = "windows-msvc funclets (the Windows bring-up)";

type Types = {
  readonly i1: llvm.IntegerType;
  readonly i8: llvm.IntegerType;
  readonly i32: llvm.IntegerType;
  readonly i64: llvm.IntegerType;
  readonly f64: llvm.Type;
  readonly ptr: llvm.PointerType;
  readonly tracked: llvm.PointerType;
  readonly voidTy: llvm.Type;
  readonly lpad: llvm.StructType;
  readonly icEntry: llvm.StructType;
  readonly icData: llvm.StructType;
};

type Ctx = {
  readonly input: EmitInput;
  readonly context: llvm.LLVMContext;
  readonly module: llvm.Module;
  readonly builder: llvm.IRBuilder;
  readonly md: llvm.MDBuilder;
  readonly types: Types;
  readonly eh: EhModel;
  readonly funcs: readonly llvm.Function[];
  readonly icGlobals: Map<number, llvm.GlobalVariable>;
  readonly errors: EmitError[];
};

const typesOf = (context: llvm.LLVMContext, builder: llvm.IRBuilder): Types => {
  const ptr = builder.getPtrTy();
  const i32 = builder.getInt32Ty();
  const icEntry = llvm.StructType.get(context, [ptr, i32, i32, ptr, ptr]);
  return {
    i1: builder.getInt1Ty(),
    i8: builder.getInt8Ty(),
    i32,
    i64: builder.getInt64Ty(),
    f64: builder.getDoubleTy(),
    ptr,
    tracked: llvm.PointerType.get(context, TRACKED_ADDRESS_SPACE),
    voidTy: builder.getVoidTy(),
    lpad: llvm.StructType.get(context, [ptr, i32]),
    icEntry,
    icData: llvm.StructType.get(context, [i32, i32, llvm.ArrayType.get(icEntry, IC_CAPACITY)]),
  };
};

const lowerType = (ctx: Ctx, t: LType): llvm.Type => {
  const { builder, types, context } = ctx;
  switch (t.k) {
    case "int":
      return builder.getIntNTy(t.bits);
    case "float":
      return t.bits === 32 ? builder.getFloatTy() : types.f64;
    case "value":
    case "ref":
      return types.tracked;
    case "stack":
    case "raw":
    case "exn":
      return types.ptr;
    case "tuple":
      return llvm.StructType.get(context, t.elems.map((e) => lowerType(ctx, e)));
  }
};

const functionType = (ctx: Ctx, sig: LSig): llvm.FunctionType =>
  llvm.FunctionType.get(
    sig.ret === null ? ctx.types.voidTy : lowerType(ctx, sig.ret.ty),
    sig.params.map((p) => lowerType(ctx, p.ty)),
    false,
  );

const intConst = (ctx: Ctx, bits: number, v: bigint): llvm.ConstantInt =>
  llvm.ConstantInt.get(ctx.context, new llvm.APInt(bits, BigInt.asUintN(bits, v), false));

const i64Const = (ctx: Ctx, v: bigint): llvm.ConstantInt => intConst(ctx, 64, v);

const callingConv = (f: LFunc): number =>
  f.kind.k === "jsEntry" || f.kind.k === "twin" ? llvm.CallingConv.Tail : llvm.CallingConv.C;

const linkageOf = (f: LFunc): number =>
  f.linkage === "internal" ? llvm.Function.LinkageTypes.InternalLinkage : llvm.Function.LinkageTypes.ExternalLinkage;

const stringAt = (ctx: Ctx, id: number): string => {
  const s = ctx.input.strings[id];
  if (s === undefined) throw new Error(`llvm emission internal error: string ${id} is outside the string table`);
  return s;
};

type CalleeLowering = { readonly fnType: llvm.FunctionType; readonly target: llvm.Value; readonly cc: number; readonly prefix: readonly llvm.Value[]; readonly sig: LSig };

const declared = (ctx: Ctx, name: string, sig: LSig): llvm.Value =>
  ctx.module.getOrInsertFunction(name, functionType(ctx, sig)).getCallee();

type FnState = {
  readonly ctx: Ctx;
  readonly func: LFunc;
  readonly fn: llvm.Function;
  readonly values: Map<ValueId, llvm.Value>;
  readonly blocks: Map<BlockId, llvm.BasicBlock>;
  readonly pads: Map<BlockId, llvm.BasicBlock>;
  readonly phis: Map<BlockId, readonly llvm.PHINode[]>;
  readonly allocas: llvm.IRBuilder;
};

const notYet = (st: FnState, construct: string, waitsOn: string, span: Span): void => {
  st.ctx.errors.push({ k: "notYetImplemented", construct, waitsOn, span });
};

const val = (st: FnState, v: ValueId): llvm.Value => {
  const found = st.values.get(v);
  if (found === undefined) throw new Error(`llvm emission internal error: %${v} has no LLVM value in ${st.func.name.mangled}`);
  return found;
};

const word = (st: FnState, v: ValueId): llvm.Value => st.ctx.builder.CreatePtrToInt(val(st, v), st.ctx.types.i64);

const boxWord = (st: FnState, w: llvm.Value): llvm.Value => st.ctx.builder.CreateIntToPtr(w, st.ctx.types.tracked);

const lowerCallee = (st: FnState, callee: Callee): CalleeLowering => {
  const { ctx } = st;
  const m = ctx.input.module;
  switch (callee.k) {
    case "func": {
      const f = m.funcs[callee.func];
      const fn = ctx.funcs[callee.func];
      if (f === undefined || fn === undefined) throw new Error(`llvm emission internal error: fn${callee.func} does not exist`);
      return { fnType: functionType(ctx, f.sig), target: fn, cc: callingConv(f), prefix: [], sig: f.sig };
    }
    case "runtime": {
      const r = m.runtimeFns[callee.fn];
      if (r === undefined) throw new Error(`llvm emission internal error: rt${callee.fn} does not exist`);
      return { fnType: functionType(ctx, r.sig), target: declared(ctx, stringAt(ctx, r.name), r.sig), cc: llvm.CallingConv.C, prefix: [], sig: r.sig };
    }
    case "external": {
      const e = m.externals.find((x) => x.sym.mangled === callee.sym.mangled);
      if (e === undefined) throw new Error(`llvm emission internal error: external ${callee.sym.mangled} is not declared`);
      return { fnType: functionType(ctx, e.sig), target: declared(ctx, e.sym.mangled, e.sig), cc: llvm.CallingConv.C, prefix: [], sig: e.sig };
    }
    case "jsGeneric": {
      const closure = val(st, callee.closure);
      const slot = ctx.builder.CreateGEP(ctx.types.i8, closure, i64Const(ctx, BigInt(FUNCTION_CODE_OFFSET)));
      const code = ctx.builder.CreateLoad(ctx.types.ptr, slot);
      const sig: LSig = GENERIC_SIG;
      return { fnType: functionType(ctx, sig), target: code, cc: llvm.CallingConv.Tail, prefix: [closure], sig };
    }
  }
};


const gep = (st: FnState, base: llvm.Value, offset: number): llvm.Value =>
  offset === 0 ? base : st.ctx.builder.CreateGEP(st.ctx.types.i8, base, i64Const(st.ctx, BigInt(offset)));

const icGlobal = (ctx: Ctx, site: number): llvm.GlobalVariable => {
  const existing = ctx.icGlobals.get(site);
  if (existing !== undefined) return existing;
  const g = new llvm.GlobalVariable(
    ctx.module,
    ctx.types.icData,
    false,
    llvm.GlobalValue.LinkageTypes.PrivateLinkage,
    llvm.Constant.getNullValue(ctx.types.icData),
    `tsnc.ic.${site}`,
  );
  ctx.icGlobals.set(site, g);
  return g;
};

const IC_FIELD_INDEX = { shape: 0, slot: 1, holder: 3, accessor: 4 } as const;

const intrinsicCall = (st: FnState, module: llvm.Module, id: number, types: readonly llvm.Type[], args: readonly llvm.Value[]): llvm.Value =>
  st.ctx.builder.CreateCall(llvm.Intrinsic.getDeclaration(module, id, [...types]), [...args]);

const toInt32 = (st: FnState, a: llvm.Value): llvm.Value => {
  const { builder, types, module } = st.ctx;
  const two32 = llvm.ConstantFP.get(types.f64, 4294967296);
  const zero = llvm.ConstantFP.get(types.f64, 0);
  const truncated = intrinsicCall(st, module, llvm.Intrinsic.trunc, [types.f64], [a]);
  const rem = builder.CreateFRem(truncated, two32);
  const positive = builder.CreateSelect(builder.CreateFCmpOLT(rem, zero), builder.CreateFAdd(rem, two32), rem);
  const finite = builder.CreateSelect(builder.CreateFCmpUNO(positive, positive), zero, positive);
  return builder.CreateTrunc(builder.CreateFPToUI(finite, types.i64), types.i32);
};

const tagTest = (st: FnState, a: ValueId, test: TagTest): llvm.Value => {
  const { builder } = st.ctx;
  const c = (v: bigint): llvm.Value => i64Const(st.ctx, v);
  const w = word(st, a);
  const isInt32 = (): llvm.Value => builder.CreateICmpUGE(w, c(NUMBER_TAG));
  const isNumber = (): llvm.Value => builder.CreateICmpNE(builder.CreateAnd(w, c(NUMBER_TAG)), c(0n));
  switch (test) {
    case "int32":
      return isInt32();
    case "number":
      return isNumber();
    case "double":
      return builder.CreateAnd(isNumber(), builder.CreateNot(isInt32()));
    case "cell":
      return builder.CreateAnd(builder.CreateICmpEQ(builder.CreateAnd(w, c(NOT_CELL_MASK)), c(0n)), builder.CreateICmpNE(w, c(0n)));
    case "undefined":
      return builder.CreateICmpEQ(w, c(UNDEFINED_VALUE));
    case "null":
      return builder.CreateICmpEQ(w, c(NULL_VALUE));
    case "undefinedOrNull":
      return builder.CreateICmpEQ(builder.CreateAnd(w, c(~UNDEFINED_TAG & 0xffff_ffff_ffff_ffffn)), c(NULL_VALUE));
    case "bool":
      return builder.CreateICmpEQ(builder.CreateAnd(w, c(~1n & 0xffff_ffff_ffff_ffffn)), c(FALSE_VALUE));
    case "empty":
      return builder.CreateICmpEQ(w, c(0n));
  }
};

const PENDING: unique symbol = Symbol("pending");
type Lowered = llvm.Value | null | typeof PENDING;

const lowerOp = (st: FnState, inst: LInst): Lowered => {
  const { ctx } = st;
  const { builder, types } = ctx;
  const op: LOp = inst.op;
  const pending = (waitsOn: string): typeof PENDING => {
    notYet(st, op.op, waitsOn, inst.span);
    return PENDING;
  };
  switch (op.op) {
    case "int":
      return intConst(ctx, op.bits, op.v);
    case "float":
      return builder.CreateBitCast(intConst(ctx, op.bits, op.raw), op.bits === 32 ? builder.getFloatTy() : types.f64);
    case "valueConst":
      return boxWord(st, i64Const(ctx, op.raw));
    case "staticCell":
      return pending(WAITS_LAYOUTS);
    case "iarith": {
      const a = val(st, op.a);
      const b = val(st, op.b);
      switch (op.o) {
        case "add":
          return builder.CreateAdd(a, b);
        case "sub":
          return builder.CreateSub(a, b);
        case "mul":
          return builder.CreateMul(a, b);
        case "sdiv":
          return builder.CreateSDiv(a, b);
        case "udiv":
          return builder.CreateUDiv(a, b);
        case "srem":
          return builder.CreateSRem(a, b);
        case "urem":
          return builder.CreateURem(a, b);
        case "and":
          return builder.CreateAnd(a, b);
        case "or":
          return builder.CreateOr(a, b);
        case "xor":
          return builder.CreateXor(a, b);
        case "shl":
          return builder.CreateShl(a, b);
        case "ashr":
          return builder.CreateAShr(a, b);
        case "lshr":
          return builder.CreateLShr(a, b);
      }
      break;
    }
    case "iarithOvf": {
      const a = val(st, op.a);
      const id = op.o === "sadd" ? llvm.Intrinsic.sadd_with_overflow : op.o === "ssub" ? llvm.Intrinsic.ssub_with_overflow : llvm.Intrinsic.smul_with_overflow;
      return intrinsicCall(st, ctx.module, id, [a.getType()], [a, val(st, op.b)]);
    }
    case "extract":
      return builder.CreateExtractValue(val(st, op.t), [op.index]);
    case "icmp": {
      const a = val(st, op.a);
      const b = val(st, op.b);
      switch (op.o) {
        case "eq":
          return builder.CreateICmpEQ(a, b);
        case "ne":
          return builder.CreateICmpNE(a, b);
        case "slt":
          return builder.CreateICmpSLT(a, b);
        case "sle":
          return builder.CreateICmpSLE(a, b);
        case "sgt":
          return builder.CreateICmpSGT(a, b);
        case "sge":
          return builder.CreateICmpSGE(a, b);
        case "ult":
          return builder.CreateICmpULT(a, b);
        case "ule":
          return builder.CreateICmpULE(a, b);
        case "ugt":
          return builder.CreateICmpUGT(a, b);
        case "uge":
          return builder.CreateICmpUGE(a, b);
      }
      break;
    }
    case "farith": {
      const a = val(st, op.a);
      if (op.b === null) return builder.CreateFNeg(a);
      const b = val(st, op.b);
      switch (op.o) {
        case "add":
          return builder.CreateFAdd(a, b);
        case "sub":
          return builder.CreateFSub(a, b);
        case "mul":
          return builder.CreateFMul(a, b);
        case "div":
          return builder.CreateFDiv(a, b);
        case "rem":
          return builder.CreateFRem(a, b);
        case "neg":
          return builder.CreateFNeg(a);
      }
      break;
    }
    case "fcmp": {
      const a = val(st, op.a);
      const b = val(st, op.b);
      switch (op.o) {
        case "oeq":
          return builder.CreateFCmpOEQ(a, b);
        case "one":
          return builder.CreateFCmpONE(a, b);
        case "olt":
          return builder.CreateFCmpOLT(a, b);
        case "ole":
          return builder.CreateFCmpOLE(a, b);
        case "ogt":
          return builder.CreateFCmpOGT(a, b);
        case "oge":
          return builder.CreateFCmpOGE(a, b);
        case "ueq":
          return builder.CreateFCmpUEQ(a, b);
        case "une":
          return builder.CreateFCmpUNE(a, b);
        case "uno":
          return builder.CreateFCmpUNO(a, b);
      }
      break;
    }
    case "conv": {
      const a = val(st, op.a);
      const to = lowerType(ctx, op.to);
      switch (op.o) {
        case "zext":
          return builder.CreateZExt(a, to);
        case "sext":
          return builder.CreateSExt(a, to);
        case "trunc":
          return builder.CreateTrunc(a, to);
        case "sitofp":
          return builder.CreateSIToFP(a, to);
        case "uitofp":
          return builder.CreateUIToFP(a, to);
        case "fptosi":
          return builder.CreateFPToSI(a, to);
        case "fpext":
          return builder.CreateFPExt(a, to);
        case "fptrunc":
          return builder.CreateFPTrunc(a, to);
        case "bitcast":
          return builder.CreateBitCast(a, to);
        case "ptrToInt":
          return builder.CreatePtrToInt(a, to);
        case "intToPtr":
          return builder.CreateIntToPtr(a, to);
        case "toInt32":
          return toInt32(st, a);
      }
      break;
    }
    case "select":
      return builder.CreateSelect(val(st, op.c), val(st, op.a), val(st, op.b));
    case "boxInt32":
      return boxWord(st, builder.CreateOr(builder.CreateZExt(val(st, op.a), types.i64), i64Const(ctx, NUMBER_TAG)));
    case "boxF64": {
      const a = val(st, op.a);
      const canonical = builder.CreateSelect(builder.CreateFCmpUNO(a, a), builder.CreateBitCast(i64Const(ctx, CANONICAL_NAN), types.f64), a);
      return boxWord(st, builder.CreateAdd(builder.CreateBitCast(canonical, types.i64), i64Const(ctx, DOUBLE_OFFSET)));
    }
    case "boxBool":
      return boxWord(st, builder.CreateOr(builder.CreateZExt(val(st, op.a), types.i64), i64Const(ctx, FALSE_VALUE)));
    case "boxRef":
    case "unboxRef":
      return val(st, op.a);
    case "unboxInt32":
      return builder.CreateTrunc(word(st, op.a), types.i32);
    case "unboxF64":
      return builder.CreateBitCast(builder.CreateSub(word(st, op.a), i64Const(ctx, DOUBLE_OFFSET)), types.f64);
    case "unboxBool":
      return builder.CreateTrunc(word(st, op.a), types.i1);
    case "tagTest":
      return tagTest(st, op.a, op.test);
    case "kindTest":
      return pending(WAITS_LAYOUTS);
    case "loadField": {
      const field = ctx.input.module.layouts[op.layout]?.fields[op.field];
      if (field === undefined) throw new Error(`llvm emission internal error: layout${op.layout} has no field ${op.field}`);
      return builder.CreateLoad(lowerType(ctx, field.ty), gep(st, val(st, op.base), field.offset));
    }
    case "loadShape":
      return builder.CreateLoad(types.ptr, gep(st, val(st, op.a), SHAPE_OFFSET));
    case "loadRaw":
      return builder.CreateLoad(lowerType(ctx, op.ty), gep(st, val(st, op.ptr), op.offset));
    case "storeRaw":
      builder.CreateStore(val(st, op.val), gep(st, val(st, op.ptr), op.offset));
      return null;
    case "icRead": {
      const g = icGlobal(ctx, op.site);
      const index = (n: number): llvm.Value => builder.getInt32(n);
      const at = builder.CreateInBoundsGEP(types.icData, g, [index(0), index(2), index(op.entry), index(IC_FIELD_INDEX[op.field])]);
      return builder.CreateLoad(op.field === "slot" ? types.i32 : types.ptr, at);
    }
    case "allocStack": {
      const layout = ctx.input.module.layouts[op.layout];
      if (layout === undefined) throw new Error(`llvm emission internal error: layout${op.layout} does not exist`);
      const dl = ctx.module.getDataLayout();
      const bytes = layout.fields.reduce((end, f) => Math.max(end, f.offset + dl.getTypeAllocSize(lowerType(ctx, f.ty))), 0);
      return st.allocas.CreateAlloca(llvm.ArrayType.get(types.i64, Math.ceil(bytes / 8)));
    }
    case "callRuntimeNT": {
      const callee = lowerCallee(st, { k: "runtime", fn: op.fn });
      const call = builder.CreateCall(callee.fnType, callee.target, op.args.map((a) => val(st, a)));
      return callee.sig.ret === null ? null : call;
    }
    case "intrinsic": {
      const def = ctx.input.intrinsics[op.id];
      if (def === undefined) throw new Error(`llvm emission internal error: intrinsic ${op.id} does not exist`);
      const sig: LSig = {
        params: def.params.map((p) => ({ ty: fromMachineOrJsL(p), conv: "borrowed" as const })),
        ret: def.result === null || def.result.k === "never" ? null : { ty: fromMachineOrJsL(def.result), conv: "owned" },
      };
      const args = op.args.map((a) => val(st, a));
      switch (def.lower.k) {
        case "llvm":
        case "runtime": {
          const call = builder.CreateCall(functionType(ctx, sig), declared(ctx, def.lower.name, sig), args);
          return sig.ret === null ? null : call;
        }
        case "lop":
        case "c":
          throw new Error(`llvm emission internal error: intrinsic ${def.name} has a ${def.lower.k} lowering, which LIR building expands`);
      }
      break;
    }
    case "storeField":
    case "initField":
    case "storeSlot":
    case "clearField":
    case "clearSlot":
      return pending(WAITS_RUNTIME_ABI);
    case "loadSlot":
      return pending(WAITS_LAYOUTS);
    case "loadRawOwned":
    case "storeRawOwned":
    case "alloc":
    case "allocVar":
    case "allocReuse":
    case "retain":
    case "release":
    case "releaseReuse":
      return pending(WAITS_RUNTIME_ABI);
    case "coroResume":
    case "coroDone":
    case "coroPromise":
      return pending(WAITS_COROUTINES);
    case "exnValue":
      return pending(WAITS_EXCEPTIONS);
  }
  throw new Error(`llvm emission internal error: op ${op.op}`);
};

const addIncoming = (st: FnState, to: BlockId, from: llvm.BasicBlock, args: readonly llvm.Value[]): void => {
  const phis = st.phis.get(to);
  if (phis === undefined) throw new Error(`llvm emission internal error: b${to} is not emitted`);
  if (phis.length !== args.length) throw new Error(`llvm emission internal error: edge to b${to} passes ${args.length} values for ${phis.length} params`);
  phis.forEach((phi, i) => phi.addIncoming(args[i]!, from));
};

const edgeDest = (st: FnState, edge: LEdge, from: llvm.BasicBlock, shared: boolean, leading: readonly llvm.Value[] = []): llvm.BasicBlock => {
  const target = st.blocks.get(edge.to);
  if (target === undefined) throw new Error(`llvm emission internal error: b${edge.to} is not emitted`);
  const args = [...leading, ...edge.args.map((a) => val(st, a))];
  if (!shared || args.length === 0) {
    addIncoming(st, edge.to, from, args);
    return target;
  }
  const { builder, context } = st.ctx;
  const saved = builder.GetInsertBlock();
  const trampoline = llvm.BasicBlock.Create(context, `b${edge.to}.edge`, st.fn);
  builder.SetInsertPoint(trampoline);
  builder.CreateBr(target);
  addIncoming(st, edge.to, trampoline, args);
  if (saved !== null) builder.SetInsertPoint(saved);
  return trampoline;
};

const unwindDest = (st: FnState, block: BlockId): llvm.BasicBlock => {
  const pad = st.pads.get(block);
  if (pad === undefined) throw new Error(`llvm emission internal error: b${block} has no landing pad`);
  return pad;
};

const emitCall = (st: FnState, callee: Callee, args: readonly ValueId[]): { readonly call: llvm.CallInst; readonly sig: LSig } => {
  const lowered = lowerCallee(st, callee);
  const call = st.ctx.builder.CreateCall(lowered.fnType, lowered.target, [...lowered.prefix, ...args.map((a) => val(st, a))]);
  call.setCallingConv(lowered.cc);
  return { call, sig: lowered.sig };
};

const lowerTerm = (st: FnState, term: LTerm, span: Span): void => {
  const { ctx } = st;
  const { builder, types } = ctx;
  const here = builder.GetInsertBlock();
  if (here === null) throw new Error("llvm emission internal error: no insertion block");
  const succs = lSuccs(term).map((s) => s.to);
  const shared = (to: BlockId): boolean => succs.filter((s) => s === to).length > 1;
  switch (term.t) {
    case "jump":
      builder.CreateBr(edgeDest(st, term.edge, here, false));
      return;
    case "branch": {
      const br = builder.CreateCondBr(val(st, term.cond), edgeDest(st, term.then, here, shared(term.then.to)), edgeDest(st, term.else, here, shared(term.else.to)));
      if (term.weight !== "none") {
        br.setMetadata("prof", term.weight === "thenCold" ? ctx.md.createBranchWeights(COLD_WEIGHT, HOT_WEIGHT) : ctx.md.createBranchWeights(HOT_WEIGHT, COLD_WEIGHT));
      }
      return;
    }
    case "switchInt": {
      const on = val(st, term.on);
      const sw = builder.CreateSwitch(on, edgeDest(st, term.dflt, here, shared(term.dflt.to)), term.cases.length);
      const bits = lowerBits(st, term.on);
      term.cases.forEach((c) => sw.addCase(intConst(ctx, bits, c.v), edgeDest(st, c.edge, here, shared(c.edge.to))));
      return;
    }
    case "invoke": {
      const lowered = lowerCallee(st, term.callee);
      const args = [...lowered.prefix, ...term.args.map((a) => val(st, a))];
      if (term.unwind === null) {
        const call = builder.CreateCall(lowered.fnType, lowered.target, args);
        call.setCallingConv(lowered.cc);
        builder.CreateBr(edgeDest(st, term.normal, here, false, lowered.sig.ret === null ? [] : [call]));
        return;
      }
      if (ctx.eh.k === "funclets") {
        notYet(st, "invoke with an unwind block", WAITS_FUNCLETS, span);
        builder.CreateUnreachable();
        return;
      }
      const normal = st.blocks.get(term.normal.to);
      if (normal === undefined) throw new Error(`llvm emission internal error: b${term.normal.to} is not emitted`);
      const invoke = builder.CreateInvoke(lowered.fnType, lowered.target, normal, unwindDest(st, term.unwind), args);
      invoke.setCallingConv(lowered.cc);
      addIncoming(st, term.normal.to, here, [...(lowered.sig.ret === null ? [] : [invoke]), ...term.normal.args.map((a) => val(st, a))]);
      return;
    }
    case "tailCall": {
      const { call, sig } = emitCall(st, term.callee, term.args);
      call.setTailCallKind(llvm.CallInst.TailCallKind.TCK_MustTail);
      if (sig.ret === null) builder.CreateRetVoid();
      else builder.CreateRet(call);
      return;
    }
    case "return":
      if (term.v === null) builder.CreateRetVoid();
      else builder.CreateRet(val(st, term.v));
      return;
    case "resume": {
      const pair = builder.CreateInsertValue(llvm.UndefValue.get(types.lpad), val(st, term.e), [0]);
      builder.CreateResume(pair);
      return;
    }
    case "trap":
      builder.CreateCall(llvm.Intrinsic.getDeclaration(ctx.module, llvm.Intrinsic.trap, []), []);
      builder.CreateUnreachable();
      return;
    case "throw":
    case "catchRet":
      notYet(st, term.t, WAITS_EXCEPTIONS, span);
      builder.CreateUnreachable();
      return;
    case "suspend":
      notYet(st, term.t, WAITS_COROUTINES, span);
      builder.CreateUnreachable();
      return;
  }
};

const lowerBits = (st: FnState, v: ValueId): number => {
  const t = st.values.get(v)?.getType();
  if (t === undefined) throw new Error(`llvm emission internal error: %${v} has no type`);
  const width = [1, 8, 16, 32, 64].find((b) => t.isIntegerTy(b));
  if (width === undefined) throw new Error(`llvm emission internal error: switch on a non-integer %${v}`);
  return width;
};

const emitBody = (ctx: Ctx, func: LFunc, fn: llvm.Function): void => {
  const { context, builder } = ctx;
  const blocks = func.graph.blocks;
  const cfg = cfgOf(blocks.length, (b) => lSuccs(blocks[b]!.term).map((s) => s.to));
  const order = cfg.rpo;
  const entry = llvm.BasicBlock.Create(context, "entry", fn);
  const allocas = new llvm.IRBuilder(entry);
  const st: FnState = {
    ctx,
    func,
    fn,
    values: new Map(),
    blocks: new Map(order.map((b) => [b, llvm.BasicBlock.Create(context, `b${b}`, fn)] as const)),
    pads: new Map(),
    phis: new Map(),
    allocas,
  };
  const unwinds = order.filter((b) => blocks[b]!.extra.k !== "normal");
  if (unwinds.length > 0 && ctx.eh.k === "landingPads") {
    fn.setPersonalityFn(ctx.module.getOrInsertFunction(ctx.eh.personality, llvm.FunctionType.get(ctx.types.i32, true)).getCallee() as llvm.Constant);
  }
  order.forEach((b) => {
    const block: LBlock = blocks[b]!;
    builder.SetInsertPoint(st.blocks.get(b)!);
    const phis = block.join.map((p) => builder.CreatePHI(lowerType(ctx, p.ty), 1, `v${p.id}`));
    block.join.forEach((p, i) => st.values.set(p.id, phis[i]!));
    st.phis.set(b, phis);
  });
  unwinds.forEach((b) => {
    const kind = blocks[b]!.extra.k;
    if (kind === "catch") {
      notYet(st, "catch block", WAITS_EXCEPTIONS, func.span);
      return;
    }
    const pad = llvm.BasicBlock.Create(context, `b${b}.pad`, fn);
    builder.SetInsertPoint(pad);
    const landing = builder.CreateLandingPad(ctx.types.lpad, 0);
    landing.setCleanup(true);
    const exn = builder.CreateExtractValue(landing, [0]);
    builder.CreateBr(st.blocks.get(b)!);
    addIncoming(st, b, pad, [exn]);
    st.pads.set(b, pad);
  });
  addIncoming(st, 0 as BlockId, entry, func.sig.params.map((_, i) => fn.getArg(i)));
  const before = ctx.errors.length;
  for (const b of order) {
    const block = blocks[b]!;
    builder.SetInsertPoint(st.blocks.get(b)!);
    for (const inst of block.insts) {
      const v = lowerOp(st, inst);
      if (v === PENDING) return;
      if (inst.result !== null && v !== null) st.values.set(inst.result, v);
    }
    lowerTerm(st, block.term, func.span);
    if (ctx.errors.length > before) return;
  }
  allocas.CreateBr(st.blocks.get(0 as BlockId)!);
};

const declareFunc = (ctx: Ctx, f: LFunc): llvm.Function => {
  const fn = llvm.Function.Create(functionType(ctx, f.sig), linkageOf(f), f.name.mangled, ctx.module);
  fn.setCallingConv(callingConv(f));
  return fn;
};

const withModule = <T>(
  input: EmitInput,
  target: Target,
  finish: (module: llvm.Module, machine: llvm.TargetMachine, ir: string) => T,
): Result<T, readonly EmitError[]> => {
  const machine = createTargetMachine(target);
  const context = new llvm.LLVMContext();
  const module = new llvm.Module(input.module.files[0] === undefined ? "tsnc" : (input.strings[input.module.files[0].path] ?? "tsnc"), context);
  try {
    module.setTargetTriple(target.triple);
    module.setDataLayout(withNonIntegralTracked(machine.createDataLayout().getStringRepresentation()));
    const builder = new llvm.IRBuilder(context);
    const base = { input, context, module, builder, md: new llvm.MDBuilder(context), types: typesOf(context, builder), eh: ehModel(target.triple), icGlobals: new Map<number, llvm.GlobalVariable>(), errors: [] as EmitError[] };
    const funcs = input.module.funcs.map((f) => declareFunc({ ...base, funcs: [] }, f));
    const ctx: Ctx = { ...base, funcs };
    input.module.funcs.forEach((f, i) => emitBody(ctx, f, funcs[i]!));
    if (ctx.errors.length > 0) return err(ctx.errors);
    const ir = module.print();
    if (llvm.verifyModule(module)) throw new Error(`llvm emission internal error: LLVM's verifier rejects the module\n${ir}`);
    return ok(finish(module, machine, ir));
  } finally {
    module.dispose();
    context.dispose();
    machine.dispose();
  }
};

export const emitIr = (input: EmitInput, target: Target): Result<string, readonly EmitError[]> => withModule(input, target, (_module, _machine, ir) => ir);

export const emitObject = (input: EmitInput, target: Target): Result<Emitted, readonly EmitError[]> =>
  withModule(input, target, (module, machine, ir) => {
    module.setDataLayout(machine.createDataLayout());
    return { ir, object: machine.emitToBuffer(module, llvm.CodeGenFileType.Object) };
  });
