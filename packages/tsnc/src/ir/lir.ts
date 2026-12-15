import type {
  ArgJoin,
  BlockId,
  FuncId,
  Graph,
  IcSiteId,
  IntrinsicId,
  LayoutId,
  ResumeId,
  RuntimeFnId,
  ShapeId,
  Span,
  StaticCellId,
  StringId,
  ValueId,
} from "./skeleton.js";
import type { CellKind, IcSite, Shape, SourceFile, Symbol_ } from "./tables.js";

export type IntBits = 1 | 8 | 16 | 32 | 64;
export type FloatBits = 32 | 64;

export type LType =
  | { readonly k: "int"; readonly bits: IntBits }
  | { readonly k: "float"; readonly bits: FloatBits }
  | { readonly k: "value" }
  | { readonly k: "ref"; readonly kinds: readonly CellKind[] }
  | { readonly k: "stack"; readonly layout: LayoutId }
  | { readonly k: "raw" }
  | { readonly k: "exn" }
  | { readonly k: "tuple"; readonly elems: readonly LType[] };

export type Conv = "owned" | "borrowed";

export type LSig = {
  readonly params: readonly { readonly ty: LType; readonly conv: Conv }[];
  readonly ret: { readonly ty: LType; readonly conv: "owned" } | null;
};

export type LFuncKind =
  | { readonly k: "plain" }
  | { readonly k: "jsEntry"; readonly generic: boolean }
  | { readonly k: "coroutine"; readonly promise: LayoutId }
  | { readonly k: "twin"; readonly of: FuncId }
  | { readonly k: "cxxExport"; readonly of: FuncId };

export type BlockKind = { readonly k: "normal" } | { readonly k: "cleanup" } | { readonly k: "catch" };

export type IArithOp = "add" | "sub" | "mul" | "sdiv" | "udiv" | "srem" | "urem" | "and" | "or" | "xor" | "shl" | "ashr" | "lshr";
export type ICmpOp = "eq" | "ne" | "slt" | "sle" | "sgt" | "sge" | "ult" | "ule" | "ugt" | "uge";
export type FArithOp = "add" | "sub" | "mul" | "div" | "rem" | "neg";
export type FCmpOp = "oeq" | "one" | "olt" | "ole" | "ogt" | "oge" | "ueq" | "une" | "uno";
export type ConvOp = "zext" | "sext" | "trunc" | "sitofp" | "uitofp" | "fptosi" | "fpext" | "fptrunc" | "bitcast" | "toInt32" | "ptrToInt" | "intToPtr";
export type TagTest = "int32" | "double" | "number" | "cell" | "undefined" | "null" | "undefinedOrNull" | "bool" | "empty";
export type IcField = "shape" | "slot" | "holder" | "accessor";

export type LOp =
  | { readonly op: "int"; readonly bits: IntBits; readonly v: bigint }
  | { readonly op: "float"; readonly bits: FloatBits; readonly raw: bigint }
  | { readonly op: "valueConst"; readonly raw: bigint }
  | { readonly op: "staticCell"; readonly cell: StaticCellId }
  | { readonly op: "iarith"; readonly o: IArithOp; readonly a: ValueId; readonly b: ValueId }
  | { readonly op: "iarithOvf"; readonly o: "sadd" | "ssub" | "smul"; readonly a: ValueId; readonly b: ValueId }
  | { readonly op: "extract"; readonly t: ValueId; readonly index: number }
  | { readonly op: "icmp"; readonly o: ICmpOp; readonly a: ValueId; readonly b: ValueId }
  | { readonly op: "farith"; readonly o: FArithOp; readonly a: ValueId; readonly b: ValueId | null }
  | { readonly op: "fcmp"; readonly o: FCmpOp; readonly a: ValueId; readonly b: ValueId }
  | { readonly op: "conv"; readonly o: ConvOp; readonly a: ValueId; readonly to: LType }
  | { readonly op: "select"; readonly c: ValueId; readonly a: ValueId; readonly b: ValueId }
  | { readonly op: "boxInt32"; readonly a: ValueId }
  | { readonly op: "boxF64"; readonly a: ValueId }
  | { readonly op: "boxBool"; readonly a: ValueId }
  | { readonly op: "boxRef"; readonly a: ValueId }
  | { readonly op: "unboxInt32"; readonly a: ValueId }
  | { readonly op: "unboxF64"; readonly a: ValueId }
  | { readonly op: "unboxBool"; readonly a: ValueId }
  | { readonly op: "unboxRef"; readonly a: ValueId; readonly kinds: readonly CellKind[] }
  | { readonly op: "tagTest"; readonly a: ValueId; readonly test: TagTest }
  | { readonly op: "kindTest"; readonly a: ValueId; readonly kinds: readonly CellKind[] }
  | { readonly op: "loadField"; readonly base: ValueId; readonly layout: LayoutId; readonly field: number }
  | { readonly op: "storeField"; readonly base: ValueId; readonly layout: LayoutId; readonly field: number; readonly val: ValueId }
  | { readonly op: "initField"; readonly base: ValueId; readonly layout: LayoutId; readonly field: number; readonly val: ValueId }
  | { readonly op: "loadElem"; readonly base: ValueId; readonly layout: LayoutId; readonly index: ValueId }
  | { readonly op: "storeElem"; readonly base: ValueId; readonly layout: LayoutId; readonly index: ValueId; readonly val: ValueId }
  | { readonly op: "loadSlot"; readonly obj: ValueId; readonly slot: ValueId }
  | { readonly op: "storeSlot"; readonly obj: ValueId; readonly slot: ValueId; readonly val: ValueId }
  | { readonly op: "loadShape"; readonly a: ValueId }
  | { readonly op: "loadRcword"; readonly a: ValueId }
  | { readonly op: "storeRcword"; readonly a: ValueId; readonly val: ValueId }
  | { readonly op: "cellPage"; readonly a: ValueId }
  | { readonly op: "cellKey"; readonly a: ValueId }
  | { readonly op: "retireCell"; readonly a: ValueId }
  | { readonly op: "loadRaw"; readonly ptr: ValueId; readonly offset: number; readonly ty: LType }
  | { readonly op: "storeRaw"; readonly ptr: ValueId; readonly offset: number; readonly val: ValueId }
  | { readonly op: "loadRawOwned"; readonly ptr: ValueId; readonly offset: number; readonly ty: LType }
  | { readonly op: "storeRawOwned"; readonly ptr: ValueId; readonly offset: number; readonly val: ValueId }
  | { readonly op: "icRead"; readonly site: IcSiteId; readonly entry: number; readonly field: IcField }
  | { readonly op: "clearField"; readonly base: ValueId; readonly layout: LayoutId; readonly field: number }
  | { readonly op: "clearSlot"; readonly obj: ValueId; readonly slot: ValueId }
  | { readonly op: "alloc"; readonly layout: LayoutId; readonly shape: ValueId }
  | { readonly op: "allocVar"; readonly layout: LayoutId; readonly shape: ValueId; readonly extra: ValueId }
  | { readonly op: "allocStack"; readonly layout: LayoutId }
  | { readonly op: "retain"; readonly a: ValueId }
  | { readonly op: "release"; readonly a: ValueId }
  | { readonly op: "releaseReuse"; readonly a: ValueId; readonly layout: LayoutId }
  | { readonly op: "allocReuse"; readonly mem: ValueId; readonly layout: LayoutId; readonly shape: ValueId }
  | { readonly op: "callRuntimeNT"; readonly fn: RuntimeFnId; readonly args: readonly ValueId[] }
  | { readonly op: "intrinsic"; readonly id: IntrinsicId; readonly args: readonly ValueId[] }
  | { readonly op: "coroResume"; readonly h: ValueId }
  | { readonly op: "coroDone"; readonly h: ValueId }
  | { readonly op: "coroPromise"; readonly h: ValueId }
  | { readonly op: "exnValue"; readonly e: ValueId };

export type LOpName = LOp["op"];

export type LInst = { readonly result: ValueId | null; readonly span: Span; readonly op: LOp };

export type LEdge = ArgJoin<LType>["edge"];

export type Callee =
  | { readonly k: "func"; readonly func: FuncId }
  | { readonly k: "runtime"; readonly fn: RuntimeFnId }
  | { readonly k: "jsGeneric"; readonly closure: ValueId }
  | { readonly k: "external"; readonly sym: Symbol_ };

export type LTerm =
  | { readonly t: "jump"; readonly edge: LEdge }
  | {
      readonly t: "branch";
      readonly cond: ValueId;
      readonly then: LEdge;
      readonly else: LEdge;
      readonly weight: "none" | "thenCold" | "elseCold";
    }
  | {
      readonly t: "switchInt";
      readonly on: ValueId;
      readonly cases: readonly { readonly v: bigint; readonly edge: LEdge }[];
      readonly dflt: LEdge;
    }
  | {
      readonly t: "invoke";
      readonly callee: Callee;
      readonly args: readonly ValueId[];
      readonly normal: LEdge;
      readonly unwind: BlockId | null;
    }
  | { readonly t: "tailCall"; readonly callee: Callee; readonly args: readonly ValueId[] }
  | { readonly t: "return"; readonly v: ValueId | null }
  | { readonly t: "throw"; readonly v: ValueId; readonly unwind: BlockId | null }
  | { readonly t: "resume"; readonly e: ValueId }
  | { readonly t: "catchRet"; readonly edge: LEdge }
  | { readonly t: "suspend"; readonly final: boolean; readonly resume: BlockId; readonly destroy: BlockId }
  | { readonly t: "trap"; readonly reason: "unreachable" | "internal" };

export type LGraph = Graph<ArgJoin<LType>, LInst, LTerm, BlockKind>;
export type LBlock = LGraph["blocks"][number];

export type Linkage = "internal" | "export" | "exportC" | "exportCxx";

export type LFunc = {
  readonly id: FuncId;
  readonly name: Symbol_;
  readonly linkage: Linkage;
  readonly sig: LSig;
  readonly kind: LFuncKind;
  readonly graph: LGraph;
  readonly span: Span;
};

export type LayoutTail = { readonly k: "none" } | { readonly k: "array"; readonly elem: LType; readonly lengthField: number };

export type Layout = {
  readonly id: LayoutId;
  readonly kind: CellKind | "stackObject";
  readonly fields: readonly { readonly ty: LType; readonly offset: number }[];
  readonly tail: LayoutTail;
};

export type RuntimeFn = {
  readonly id: RuntimeFnId;
  readonly name: StringId;
  readonly sig: LSig;
  readonly mayThrow: boolean;
  readonly mayCallJs: boolean;
  readonly allocates: boolean;
  readonly reads: boolean;
  readonly writes: boolean;
};

export type External = { readonly sym: Symbol_; readonly sig: LSig; readonly mayThrow: boolean };

export type StaticSlot = { readonly k: "immediate"; readonly raw: bigint } | { readonly k: "cell"; readonly cell: StaticCellId };

export type CookedEntry = { readonly k: "string"; readonly cell: StaticCellId } | { readonly k: "undefined" };

export type StaticCell =
  | { readonly k: "string"; readonly s: StringId }
  | { readonly k: "shape"; readonly shape: ShapeId }
  | { readonly k: "templateObject"; readonly cooked: readonly CookedEntry[]; readonly raw: readonly StaticCellId[] }
  | { readonly k: "object"; readonly shape: ShapeId; readonly slots: readonly StaticSlot[] }
  | { readonly k: "function"; readonly shape: ShapeId; readonly runs: RuntimeFnId; readonly slots: readonly StaticSlot[] }
  | { readonly k: "array"; readonly shape: ShapeId; readonly elems: readonly StaticSlot[] };

export type ResumeSig = {
  readonly func: FuncId;
  readonly resume: ResumeId;
  readonly live: readonly { readonly v: ValueId; readonly ty: LType }[];
};

export type LModule = {
  readonly files: readonly SourceFile[];
  readonly shapes: readonly Shape[];
  readonly icSites: readonly IcSite[];
  readonly layouts: readonly Layout[];
  readonly staticCells: readonly StaticCell[];
  readonly runtimeFns: readonly RuntimeFn[];
  readonly externals: readonly External[];
  readonly resumePoints: readonly ResumeSig[];
  readonly funcs: readonly LFunc[];
};
