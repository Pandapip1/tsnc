import type {
  AssumptionId,
  BindingId,
  BlockId,
  ContractId,
  EnvLayoutId,
  FrameStateId,
  FuncId,
  Graph,
  IntrinsicId,
  Param,
  PhiJoin,
  PrivateNameId,
  ResumeId,
  ShapeId,
  Span,
  StringId,
  ValueId,
} from "./skeleton.js";
import type {
  Assumption,
  BindingKind,
  CellKind,
  EnvLayout,
  EvalContract,
  HeapLoc,
  IcSite,
  MachineType,
  Shape,
  SourceFile,
  TypedElem,
  WellKnownSymbol,
} from "./tables.js";

export const PRIM_KINDS = ["undefined", "null", "boolean", "int32", "double", "string", "symbol", "bigint", "empty"] as const;
export type PrimKind = (typeof PRIM_KINDS)[number];
export type PrimSet = number & { readonly __brand: "PrimSet" };

export const primSet = (kinds: readonly PrimKind[]): PrimSet =>
  kinds.reduce((bits, k) => bits | (1 << PRIM_KINDS.indexOf(k)), 0) as PrimSet;
export const primKinds = (set: PrimSet): readonly PrimKind[] => PRIM_KINDS.filter((_, i) => (set & (1 << i)) !== 0);
export const PRIM_ALL: PrimSet = primSet(PRIM_KINDS);
export const PRIM_NONEMPTY: PrimSet = primSet(PRIM_KINDS.filter((k) => k !== "empty"));
export const PRIM_EMPTY: PrimSet = primSet(["empty"]);

export type ObjFact =
  | { readonly k: "anyObject" }
  | { readonly k: "callable" }
  | { readonly k: "shapes"; readonly shapes: readonly ShapeId[] }
  | { readonly k: "array" }
  | { readonly k: "typedArray"; readonly elem: TypedElem };

export type HType =
  | { readonly k: "js"; readonly prims: PrimSet; readonly obj: ObjFact | null }
  | { readonly k: "machine"; readonly m: MachineType }
  | { readonly k: "box" }
  | { readonly k: "env"; readonly layout: EnvLayoutId }
  | { readonly k: "dynEnv" }
  | { readonly k: "iterRecord"; readonly async: boolean }
  | { readonly k: "forInIter" }
  | { readonly k: "cell"; readonly kinds: readonly CellKind[] };

export type Key =
  | { readonly k: "name"; readonly s: StringId }
  | { readonly k: "index"; readonly i: number }
  | { readonly k: "symbol"; readonly wk: WellKnownSymbol }
  | { readonly k: "value"; readonly v: ValueId };

export type Arg = { readonly v: ValueId; readonly spread: boolean };

export type BinOp =
  | "+" | "-" | "*" | "/" | "%" | "**" | "<<" | ">>" | ">>>" | "&" | "|" | "^"
  | "==" | "!=" | "===" | "!==" | "<" | "<=" | ">" | ">=" | "instanceof";
export const BIN_OPS: readonly BinOp[] = [
  "+", "-", "*", "/", "%", "**", "<<", ">>", ">>>", "&", "|", "^",
  "==", "!=", "===", "!==", "<", "<=", ">", ">=", "instanceof",
];
export type UnaryOp = "neg" | "plus" | "bitnot" | "not" | "typeof";
export type I32Op = "add" | "sub" | "mul" | "div" | "mod" | "and" | "or" | "xor" | "shl" | "sar" | "shr";
export type F64Op = "add" | "sub" | "mul" | "div" | "mod" | "pow";
export type CmpOp = "eq" | "ne" | "lt" | "le" | "gt" | "ge";
export type ElemKind = "packedInt32" | "packedDouble" | "packedValue" | "holeyValue" | TypedElem;

export type PropDef =
  | {
      readonly k: "data";
      readonly val: ValueId;
      readonly writable: boolean;
      readonly enumerable: boolean;
      readonly configurable: boolean;
    }
  | {
      readonly k: "accessor";
      readonly get: ValueId | null;
      readonly set: ValueId | null;
      readonly enumerable: boolean;
      readonly configurable: boolean;
    }
  | { readonly k: "method"; readonly fn: ValueId; readonly enumerable: boolean };

export type StaticRef =
  | { readonly k: "box"; readonly box: ValueId }
  | { readonly k: "env"; readonly env: ValueId; readonly slot: number }
  | { readonly k: "global" };

export type GlobalDecl = {
  readonly name: StringId;
  readonly kind: "var" | "function" | "let" | "const" | "class";
  readonly fn: ValueId | null;
};

export type KillTarget =
  | { readonly k: "prop"; readonly obj: ValueId; readonly key: Key }
  | { readonly k: "elem"; readonly arr: ValueId; readonly index: ValueId }
  | { readonly k: "box"; readonly box: ValueId }
  | { readonly k: "env"; readonly env: ValueId; readonly slot: number }
  | { readonly k: "capture"; readonly closure: ValueId; readonly index: number }
  | { readonly k: "global"; readonly name: StringId };

export type StateSlot =
  | { readonly k: "value"; readonly v: ValueId }
  | { readonly k: "virtual"; readonly obj: number }
  | { readonly k: "const"; readonly c: ConstOp }
  | { readonly k: "callResult" };

export type VirtualObject = { readonly shape: ShapeId; readonly fields: readonly StateSlot[] };

export type ConstOp =
  | { readonly op: "undefined" }
  | { readonly op: "null" }
  | { readonly op: "empty" }
  | { readonly op: "bool"; readonly b: boolean }
  | { readonly op: "number"; readonly bits: bigint }
  | { readonly op: "string"; readonly s: StringId };

export type HOpCommon =
  | ConstOp
  | { readonly op: "bigint"; readonly s: StringId }
  | { readonly op: "regexp"; readonly pattern: StringId; readonly flags: StringId }
  | {
      readonly op: "templateObject";
      readonly site: number;
      readonly cooked: readonly (StringId | null)[];
      readonly raw: readonly StringId[];
    }
  | { readonly op: "unary"; readonly o: UnaryOp; readonly a: ValueId }
  | { readonly op: "binary"; readonly o: BinOp; readonly a: ValueId; readonly b: ValueId }
  | { readonly op: "toNumeric"; readonly a: ValueId }
  | { readonly op: "toNumber"; readonly a: ValueId }
  | { readonly op: "toString"; readonly a: ValueId }
  | { readonly op: "toPropertyKey"; readonly a: ValueId }
  | { readonly op: "toObject"; readonly a: ValueId }
  | { readonly op: "toBoolean"; readonly a: ValueId }
  | { readonly op: "inc"; readonly a: ValueId }
  | { readonly op: "dec"; readonly a: ValueId }
  | { readonly op: "getProp"; readonly obj: ValueId; readonly key: Key }
  | { readonly op: "setProp"; readonly obj: ValueId; readonly key: Key; readonly val: ValueId; readonly strict: boolean }
  | { readonly op: "deleteProp"; readonly obj: ValueId; readonly key: Key; readonly strict: boolean }
  | { readonly op: "hasProp"; readonly obj: ValueId; readonly key: Key }
  | { readonly op: "defineProp"; readonly obj: ValueId; readonly key: Key; readonly def: PropDef }
  | { readonly op: "getSuper"; readonly home: ValueId; readonly receiver: ValueId; readonly key: Key }
  | {
      readonly op: "setSuper";
      readonly home: ValueId;
      readonly receiver: ValueId;
      readonly key: Key;
      readonly val: ValueId;
      readonly strict: boolean;
    }
  | { readonly op: "privateGet"; readonly obj: ValueId; readonly name: PrivateNameId }
  | { readonly op: "privateSet"; readonly obj: ValueId; readonly name: PrivateNameId; readonly val: ValueId }
  | { readonly op: "privateHas"; readonly obj: ValueId; readonly name: PrivateNameId }
  | { readonly op: "privateDefine"; readonly obj: ValueId; readonly name: PrivateNameId; readonly def: PropDef }
  | { readonly op: "setPrototype"; readonly obj: ValueId; readonly proto: ValueId }
  | { readonly op: "copyDataProperties"; readonly target: ValueId; readonly src: ValueId; readonly excluded: readonly Key[] }
  | {
      readonly op: "newObject";
      readonly proto: ValueId | "objectPrototype" | "null";
      readonly predicted: ShapeId | null;
    }
  | { readonly op: "newArray"; readonly elems: readonly (ValueId | "hole")[] }
  | {
      readonly op: "newArraySpread";
      readonly before: readonly (ValueId | "hole")[];
      readonly spread: ValueId;
      readonly after: readonly (Arg | "hole")[];
    }
  | { readonly op: "restArray"; readonly from: number }
  | { readonly op: "argumentsObject"; readonly mapped: readonly BindingId[] | null }
  | { readonly op: "call"; readonly callee: ValueId; readonly thisArg: ValueId; readonly args: readonly Arg[] }
  | { readonly op: "construct"; readonly callee: ValueId; readonly newTarget: ValueId; readonly args: readonly Arg[] }
  | { readonly op: "superCall"; readonly args: readonly Arg[] }
  | { readonly op: "maybeDirectEval"; readonly callee: ValueId; readonly args: readonly Arg[]; readonly contract: ContractId }
  | { readonly op: "intrinsic"; readonly id: IntrinsicId; readonly args: readonly ValueId[] }
  | { readonly op: "closure"; readonly func: FuncId; readonly captures: readonly ValueId[]; readonly home: ValueId | null }
  | { readonly op: "classCreate"; readonly ctor: ValueId; readonly parent: ValueId | "none" | "null" }
  | { readonly op: "functionSelf" }
  | { readonly op: "newTargetValue" }
  | { readonly op: "homeObject" }
  | { readonly op: "importMeta" }
  | { readonly op: "machineInt"; readonly m: MachineIntType; readonly v: bigint }
  | { readonly op: "boxNew"; readonly init: ValueId; readonly binding: BindingId }
  | { readonly op: "boxLoad"; readonly box: ValueId }
  | { readonly op: "boxStore"; readonly box: ValueId; readonly val: ValueId }
  | { readonly op: "envNew"; readonly layout: EnvLayoutId; readonly parent: ValueId | null }
  | { readonly op: "envLoad"; readonly env: ValueId; readonly slot: number }
  | { readonly op: "envStore"; readonly env: ValueId; readonly slot: number; readonly val: ValueId }
  | { readonly op: "checkInit"; readonly v: ValueId; readonly name: StringId }
  | { readonly op: "dynEnvNew"; readonly kind: "with" | "varExtension"; readonly obj: ValueId | null; readonly outer: ValueId }
  | { readonly op: "dynLookup"; readonly scope: ValueId; readonly name: StringId; readonly fallback: StaticRef }
  | {
      readonly op: "dynStore";
      readonly scope: ValueId;
      readonly name: StringId;
      readonly val: ValueId;
      readonly strict: boolean;
      readonly fallback: StaticRef;
    }
  | { readonly op: "dynThis"; readonly scope: ValueId; readonly name: StringId; readonly fallback: StaticRef }
  | { readonly op: "dynTypeof"; readonly scope: ValueId; readonly name: StringId; readonly fallback: StaticRef }
  | { readonly op: "dynDelete"; readonly scope: ValueId; readonly name: StringId; readonly fallback: StaticRef }
  | { readonly op: "globalLoad"; readonly name: StringId; readonly typeofContext: boolean }
  | { readonly op: "globalStore"; readonly name: StringId; readonly val: ValueId; readonly strict: boolean }
  | { readonly op: "globalDeclare"; readonly decls: readonly GlobalDecl[] }
  | { readonly op: "globalLexLoad"; readonly binding: BindingId }
  | { readonly op: "globalLexStore"; readonly binding: BindingId; readonly val: ValueId }
  | { readonly op: "getIterator"; readonly obj: ValueId; readonly async: boolean }
  | { readonly op: "iterNext"; readonly rec: ValueId; readonly arg: ValueId | null }
  | { readonly op: "iterResultDone"; readonly res: ValueId }
  | { readonly op: "iterResultValue"; readonly res: ValueId }
  | { readonly op: "iterClose"; readonly rec: ValueId }
  | { readonly op: "iterCloseOnThrow"; readonly rec: ValueId }
  | { readonly op: "forInStart"; readonly obj: ValueId }
  | { readonly op: "forInNext"; readonly it: ValueId }
  | { readonly op: "isEmpty"; readonly v: ValueId }
  | { readonly op: "dynamicImport"; readonly spec: ValueId; readonly options: ValueId | null }
  | { readonly op: "f64"; readonly o: F64Op; readonly a: ValueId; readonly b: ValueId }
  | { readonly op: "cmpNum"; readonly o: CmpOp; readonly a: ValueId; readonly b: ValueId }
  | {
      readonly op: "slotLoad";
      readonly obj: ValueId;
      readonly shape: ShapeId;
      readonly slot: number;
      readonly assumes: readonly AssumptionId[];
    }
  | { readonly op: "slotStore"; readonly obj: ValueId; readonly shape: ShapeId; readonly slot: number; readonly val: ValueId }
  | { readonly op: "shapeTransition"; readonly obj: ValueId; readonly from: ShapeId; readonly to: ShapeId; readonly val: ValueId }
  | { readonly op: "arrayLength"; readonly arr: ValueId }
  | { readonly op: "stringLength"; readonly s: ValueId }
  | { readonly op: "stringConcat"; readonly a: ValueId; readonly b: ValueId }
  | {
      readonly op: "callKnown";
      readonly func: FuncId;
      readonly closure: ValueId;
      readonly thisArg: ValueId;
      readonly args: readonly ValueId[];
      readonly assumes: readonly AssumptionId[];
    }
  | { readonly op: "callDirect"; readonly func: FuncId; readonly args: readonly ValueId[] }
  | { readonly op: "kill"; readonly target: KillTarget }
  | { readonly op: "caught" }
  | { readonly op: "resumed" };

export type HOpSpecOnly =
  | {
      readonly op: "guardKind";
      readonly v: ValueId;
      readonly prims: PrimSet;
      readonly obj: ObjFact | null;
      readonly state: FrameStateId;
    }
  | { readonly op: "guardShape"; readonly v: ValueId; readonly shapes: readonly ShapeId[]; readonly state: FrameStateId }
  | { readonly op: "guardAssumption"; readonly a: AssumptionId; readonly state: FrameStateId }
  | {
      readonly op: "elemLoad";
      readonly arr: ValueId;
      readonly index: ValueId;
      readonly kind: ElemKind;
      readonly state: FrameStateId;
    }
  | {
      readonly op: "elemStore";
      readonly arr: ValueId;
      readonly index: ValueId;
      readonly val: ValueId;
      readonly kind: ElemKind;
      readonly state: FrameStateId;
    }
  | { readonly op: "materialize"; readonly obj: VirtualObject }
  | { readonly op: "i32"; readonly o: I32Op; readonly a: ValueId; readonly b: ValueId; readonly state: FrameStateId };

export type I32Unstated = { readonly op: "i32"; readonly o: I32Op; readonly a: ValueId; readonly b: ValueId; readonly state: null };

export type HOp0 = HOpCommon | I32Unstated;
export type HOpS = HOpCommon | I32Unstated | HOpSpecOnly;
export type HOp = HOpS;
export type HOpName = HOp["op"];

export type MachineIntType = "i1" | "i8" | "i16" | "i32" | "i64";

export type ResumeLink = { readonly func: FuncId; readonly resume: ResumeId };

export type InstBase = { readonly result: ValueId | null; readonly span: Span; readonly hint: HType | null };

export type HInst0 = InstBase & { readonly op: HOp0 };

export const WJ_OPS = [
  "toNumeric", "toNumber", "toString", "toPropertyKey", "getProp", "getSuper", "privateGet", "setProp", "setSuper",
  "deleteProp", "defineProp", "setPrototype", "hasProp", "privateSet", "privateDefine", "privateHas", "copyDataProperties",
  "call", "construct", "superCall", "maybeDirectEval", "classCreate", "dynLookup", "dynStore", "dynThis", "dynTypeof",
  "dynDelete", "globalLoad", "globalStore", "globalDeclare", "globalLexStore", "getIterator", "iterNext", "iterClose", "iterCloseOnThrow",
  "iterResultDone", "iterResultValue", "forInStart", "forInNext", "callKnown", "callDirect", "newArraySpread", "dynamicImport", "boxStore", "envStore",
  "slotStore", "shapeTransition", "elemLoad", "elemStore", "kill",
] as const;
export type WJOpName = (typeof WJ_OPS)[number];
type FieldDependentName = "unary" | "binary" | "intrinsic";
type PureOpS = Exclude<HOpS, { readonly op: WJOpName | FieldDependentName }>;
type WJOpS = Extract<HOpS, { readonly op: WJOpName }>;
type UnaryOp_ = Extract<HOpS, { readonly op: "unary" }>;
type BinaryOp_ = Extract<HOpS, { readonly op: "binary" }>;

type WithAfter<O> = InstBase & { readonly op: O; readonly after: ResumeLink };
type NoAfter<O> = InstBase & { readonly op: O };

export type HInstS =
  | NoAfter<PureOpS>
  | WithAfter<WJOpS>
  | NoAfter<UnaryOp_ & { readonly o: "not" | "typeof" }>
  | WithAfter<UnaryOp_ & { readonly o: "neg" | "plus" | "bitnot" }>
  | NoAfter<BinaryOp_ & { readonly o: "===" | "!==" }>
  | WithAfter<BinaryOp_ & { readonly o: Exclude<BinOp, "===" | "!=="> }>
  | (InstBase & { readonly op: Extract<HOpS, { readonly op: "intrinsic" }>; readonly after: ResumeLink | null });

export type HInst = HInst0 | HInstS;

const WJ_NAMES: readonly string[] = WJ_OPS;
const FIELD_DEPENDENT: readonly string[] = ["unary", "binary", "intrinsic"];
const isWJ = (op: HOpS): op is WJOpS => WJ_NAMES.includes(op.op);
const isPureOp = (op: HOpS): op is PureOpS => !WJ_NAMES.includes(op.op) && !FIELD_DEPENDENT.includes(op.op);
const isPureUnary = (op: UnaryOp_): op is UnaryOp_ & { readonly o: "not" | "typeof" } => op.o === "not" || op.o === "typeof";
const isJsUnary = (op: UnaryOp_): op is UnaryOp_ & { readonly o: "neg" | "plus" | "bitnot" } =>
  op.o === "neg" || op.o === "plus" || op.o === "bitnot";
const isStrictEq = (op: BinaryOp_): op is BinaryOp_ & { readonly o: "===" | "!==" } => op.o === "===" || op.o === "!==";
const isJsBinary = (op: BinaryOp_): op is BinaryOp_ & { readonly o: Exclude<BinOp, "===" | "!=="> } => !isStrictEq(op);

export const makeInstS = (base: InstBase, op: HOpS, after: ResumeLink | null): HInstS | null => {
  if (op.op === "intrinsic") return { ...base, op, after };
  if (op.op === "unary") {
    if (isPureUnary(op)) return after === null ? { ...base, op } : null;
    if (isJsUnary(op)) return after === null ? null : { ...base, op, after };
    return null;
  }
  if (op.op === "binary") {
    if (isStrictEq(op)) return after === null ? { ...base, op } : null;
    if (isJsBinary(op)) return after === null ? null : { ...base, op, after };
    return null;
  }
  if (isWJ(op)) return after === null ? null : { ...base, op, after };
  if (isPureOp(op)) return after === null ? { ...base, op } : null;
  return null;
};

export type HEdge = PhiJoin<HType>["edge"];

type HTermCommon =
  | { readonly t: "jump"; readonly edge: HEdge }
  | { readonly t: "branch"; readonly cond: ValueId; readonly then: HEdge; readonly else: HEdge }
  | {
      readonly t: "switch";
      readonly on: ValueId;
      readonly cases: readonly { readonly lit: ValueId; readonly edge: HEdge }[];
      readonly dflt: HEdge;
    }
  | { readonly t: "return"; readonly v: ValueId }
  | { readonly t: "throw"; readonly v: ValueId }
  | { readonly t: "tailCall"; readonly callee: ValueId; readonly thisArg: ValueId; readonly args: readonly Arg[] }
  | { readonly t: "yield"; readonly v: ValueId; readonly next: BlockId; readonly ret: BlockId; readonly thr: BlockId }
  | { readonly t: "await"; readonly v: ValueId; readonly next: BlockId; readonly thr: BlockId }
  | { readonly t: "unreachable" };

export type HTerm0 = HTermCommon;
export type HTermS = HTermCommon | { readonly t: "deopt"; readonly state: FrameStateId };
export type HTerm = HTermS;

export type HBlockExtra0 = { readonly handler: BlockId | null };
export type BlockOrigin = { readonly func: FuncId; readonly block: BlockId };
export type HBlockExtraS = { readonly handler: BlockId | null; readonly entry: ResumeLink; readonly origin: BlockOrigin | null };

export type HGraph0 = Graph<PhiJoin<HType>, HInst0, HTerm0, HBlockExtra0>;
export type HGraphS = Graph<PhiJoin<HType>, HInstS, HTermS, HBlockExtraS>;
export type HBlock0 = HGraph0["blocks"][number];
export type HBlockS = HGraphS["blocks"][number];
export type HBlock = HBlock0 | HBlockS;

export type BindingHome =
  | { readonly k: "ssa" }
  | { readonly k: "box" }
  | { readonly k: "captured"; readonly index: number }
  | { readonly k: "env"; readonly layout: EnvLayoutId; readonly slot: number }
  | { readonly k: "global" }
  | { readonly k: "globalLexical" };

export type Binding = {
  readonly id: BindingId;
  readonly name: StringId;
  readonly kind: BindingKind;
  readonly home: BindingHome;
};

export type ResumePoint = {
  readonly id: ResumeId;
  readonly block: BlockId;
  readonly after: number;
  readonly live: readonly ValueId[];
};

export type FrameState = {
  readonly id: FrameStateId;
  readonly func: FuncId;
  readonly resume: ResumeId;
  readonly slots: readonly StateSlot[];
  readonly outer: FrameStateId | null;
};

export type FuncKind =
  | {
      readonly k: "normal";
      readonly strict: boolean;
      readonly thisMode: "lexical" | "strict" | "sloppy";
      readonly constructorKind: "none" | "base" | "derived";
    }
  | { readonly k: "generator"; readonly strict: boolean; readonly async: boolean }
  | { readonly k: "async"; readonly strict: boolean; readonly arrow: boolean }
  | { readonly k: "module"; readonly topLevelAwait: boolean }
  | { readonly k: "script" }
  | { readonly k: "classFieldInit" }
  | { readonly k: "evalCode"; readonly contract: ContractId | null; readonly strict: boolean };

type HFuncBase = {
  readonly id: FuncId;
  readonly name: StringId;
  readonly kind: FuncKind;
  readonly params: readonly Param<HType>[];
  readonly restParam: boolean;
  readonly captures: readonly BindingId[];
  readonly entries: FuncEntries;
  readonly result: HType | null;
  readonly span: Span;
};

export type FuncEntries = "both" | "direct";

export type HFunc0 = HFuncBase & {
  readonly stage: "generic";
  readonly graph: HGraph0;
  readonly resumePoints: readonly ResumePoint[];
};
export type HFuncS = HFuncBase & {
  readonly stage: "speculated";
  readonly graph: HGraphS;
  readonly frameStates: readonly FrameState[];
  readonly virtualObjects: readonly VirtualObject[];
};
export type HFunc = HFunc0 | HFuncS;

export type HModule = {
  readonly files: readonly SourceFile[];
  readonly bindings: readonly Binding[];
  readonly shapes: readonly Shape[];
  readonly icSites: readonly IcSite[];
  readonly envLayouts: readonly EnvLayout[];
  readonly evalContracts: readonly EvalContract[];
  readonly assumptions: readonly Assumption[];
  readonly heapLocs: readonly HeapLoc[];
  readonly generic: readonly HFunc0[];
  readonly funcs: readonly HFunc[];
};
