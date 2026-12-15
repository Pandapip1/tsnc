import type { LOpName } from "./lir.js";
import type {
  BindingId,
  EnvLayoutId,
  FileId,
  ValueId,
  ContractId,
  FuncId,
  IntrinsicId,
  PrivateNameId,
  ShapeId,
  Span,
  StringId,
  IcSiteId,
  AssumptionId,
} from "./skeleton.js";

export const WELL_KNOWN_SYMBOLS = [
  "asyncIterator",
  "hasInstance",
  "isConcatSpreadable",
  "iterator",
  "match",
  "matchAll",
  "replace",
  "search",
  "species",
  "split",
  "toPrimitive",
  "toStringTag",
  "unscopables",
] as const;
export type WellKnownSymbol = (typeof WELL_KNOWN_SYMBOLS)[number];

export const CELL_KINDS = [
  "object",
  "array",
  "function",
  "boundFunction",
  "proxy",
  "arguments",
  "stringFlat8",
  "stringFlat16",
  "stringRope",
  "symbol",
  "bigint",
  "box",
  "env",
  "dynEnv",
  "generator",
  "asyncFunction",
  "promise",
  "iterRecord",
  "forInIter",
  "arrayBuffer",
  "typedArray",
  "regexp",
  "code",
  "shape",
] as const;
export type CellKind = (typeof CELL_KINDS)[number];

export const MACHINE_TYPES = ["i1", "i8", "i16", "i32", "i64", "f32", "f64", "ptr"] as const;
export type MachineType = (typeof MACHINE_TYPES)[number];

export const TYPED_ELEMS = ["i8", "u8", "u8c", "i16", "u16", "i32", "u32", "f16", "f32", "f64", "bi64", "bu64"] as const;
export type TypedElem = (typeof TYPED_ELEMS)[number];

export type Symbol_ = { readonly mangled: string };

export type PropKey =
  | { readonly k: "string"; readonly s: StringId }
  | { readonly k: "symbol"; readonly wk: WellKnownSymbol }
  | { readonly k: "private"; readonly name: PrivateNameId };

export type PropSlot = {
  readonly key: PropKey;
  readonly slot: number;
  readonly attrs: {
    readonly writable: boolean;
    readonly enumerable: boolean;
    readonly configurable: boolean;
    readonly accessor: boolean;
  };
};

export type ProtoRef =
  | { readonly k: "null" }
  | { readonly k: "builtin"; readonly name: StringId }
  | { readonly k: "staticObject"; readonly sym: Symbol_ }
  | { readonly k: "dynamic" };

export type TraceWord = "value" | "ref" | "raw";
export type TraceLayout = { readonly words: readonly TraceWord[]; readonly tail: "none" | "values" | "raw" };

export type ShapeOrigin =
  | { readonly k: "tsType"; readonly typeName: StringId; readonly span: Span }
  | { readonly k: "literal"; readonly span: Span }
  | { readonly k: "transition"; readonly from: ShapeId; readonly key: StringId }
  | { readonly k: "builtin"; readonly name: StringId };

export type Shape = {
  readonly id: ShapeId;
  readonly kind: CellKind;
  readonly proto: ProtoRef;
  readonly props: readonly PropSlot[];
  readonly inlineSlots: number;
  readonly extensible: boolean;
  readonly dictionary: boolean;
  readonly acyclic: boolean;
  readonly trace: TraceLayout;
  readonly origin: ShapeOrigin;
};

export type IcAccess = "get" | "set" | "has" | "call" | "construct" | "define" | "instanceof" | "iterator";

export type IcSite = {
  readonly id: IcSiteId;
  readonly access: IcAccess;
  readonly key: PropKey | null;
  readonly capacity: 4;
  readonly span: Span;
};

export type BindingKind = "var" | "let" | "const" | "class" | "param" | "function" | "catchParam" | "import" | "callee";

export type ContractBinding = {
  readonly name: StringId;
  readonly binding: BindingId;
  readonly kind: BindingKind;
  readonly writable: boolean;
  readonly mayBeUninitialised: boolean;
  readonly slot: number;
  readonly envSlot: number | null;
};

export type ContractScope = {
  readonly kind: "block" | "function" | "catch" | "class" | "module" | "with" | "varExtension";
  readonly bindings: readonly ContractBinding[];
  readonly dynSlot: number | null;
};

export type EvalContract = {
  readonly id: ContractId;
  readonly span: Span;
  readonly strict: boolean;
  readonly scopes: readonly ContractScope[];
  readonly thisSlot: number | "global";
  readonly newTargetSlot: number | "unavailable";
  readonly homeObjectSlot: number | "unavailable";
  readonly superCallAllowed: boolean;
  readonly argumentsAllowed: boolean;
  readonly privateNames: readonly { readonly name: StringId; readonly id: PrivateNameId; readonly brandSlot: number }[];
  readonly varTarget:
    | { readonly k: "varExtension"; readonly slot: number }
    | { readonly k: "global" }
    | { readonly k: "own" };
};

export type StaticObject = { readonly k: "builtin"; readonly name: StringId } | { readonly k: "image"; readonly sym: Symbol_ };

export type AssumedFact =
  | { readonly k: "holderShape"; readonly holder: StaticObject; readonly shape: ShapeId }
  | { readonly k: "globalValue"; readonly name: StringId; readonly closureOf: FuncId }
  | { readonly k: "builtinIntact"; readonly builtin: StringId }
  | { readonly k: "varExtensionEmpty"; readonly site: ContractId };

export type Assumption = { readonly id: AssumptionId; readonly fact: AssumedFact };

export type AllocSiteRef =
  | { readonly k: "inst"; readonly func: FuncId; readonly v: ValueId }
  | { readonly k: "builtin"; readonly name: StringId }
  | { readonly k: "foreign" };

export type HeapLoc =
  | { readonly k: "prop"; readonly site: AllocSiteRef; readonly key: PropKey }
  | { readonly k: "propAny"; readonly site: AllocSiteRef }
  | { readonly k: "elem"; readonly site: AllocSiteRef }
  | { readonly k: "box"; readonly site: AllocSiteRef }
  | { readonly k: "capture"; readonly func: FuncId; readonly index: number }
  | { readonly k: "moduleEnv"; readonly layout: EnvLayoutId; readonly slot: number }
  | { readonly k: "global"; readonly name: StringId }
  | { readonly k: "globalAny" };

export type MachineOrJs =
  | { readonly k: "machine"; readonly m: MachineType }
  | { readonly k: "js" }
  | { readonly k: "ref"; readonly kinds: readonly CellKind[] };

export type IntrinsicLowering =
  | { readonly k: "lop"; readonly op: LOpName }
  | { readonly k: "llvm"; readonly name: string }
  | { readonly k: "runtime"; readonly name: string };

export type IntrinsicDef = {
  readonly id: IntrinsicId;
  readonly name: string;
  readonly params: readonly MachineOrJs[];
  readonly result: MachineOrJs | { readonly k: "never" } | null;
  readonly effects: {
    readonly throws: boolean;
    readonly allocates: boolean;
    readonly reads: boolean;
    readonly writes: boolean;
  };
  readonly lower: IntrinsicLowering;
};


export type SourceFile = {
  readonly id: FileId;
  readonly path: StringId;
  readonly importsIntrinsics: boolean;
  readonly package: StringId;
  readonly version: StringId;
};

export type EnvLayout = {
  readonly id: EnvLayoutId;
  readonly slots: readonly { readonly binding: BindingId; readonly name: StringId }[];
};

export const propKeyStrings = (k: PropKey): readonly StringId[] => (k.k === "string" ? [k.s] : []);

export const shapeStrings = (s: Shape): readonly StringId[] => [
  ...(s.proto.k === "builtin" ? [s.proto.name] : []),
  ...s.props.flatMap((p) => propKeyStrings(p.key)),
  ...(s.origin.k === "tsType" ? [s.origin.typeName] : s.origin.k === "transition" ? [s.origin.key] : s.origin.k === "builtin" ? [s.origin.name] : []),
];

const allocSiteStrings = (a: AllocSiteRef): readonly StringId[] => (a.k === "builtin" ? [a.name] : []);
const staticObjectStrings = (o: StaticObject): readonly StringId[] => (o.k === "builtin" ? [o.name] : []);

export const contractStrings = (c: EvalContract): readonly StringId[] => [
  ...c.scopes.flatMap((sc) => sc.bindings.map((b) => b.name)),
  ...c.privateNames.map((p) => p.name),
];

export const assumptionStrings = (a: Assumption): readonly StringId[] => {
  switch (a.fact.k) {
    case "holderShape":
      return staticObjectStrings(a.fact.holder);
    case "globalValue":
      return [a.fact.name];
    case "builtinIntact":
      return [a.fact.builtin];
    case "varExtensionEmpty":
      return [];
  }
};

export const heapLocStrings = (h: HeapLoc): readonly StringId[] => {
  switch (h.k) {
    case "prop":
      return [...allocSiteStrings(h.site), ...propKeyStrings(h.key)];
    case "propAny":
    case "elem":
    case "box":
      return allocSiteStrings(h.site);
    case "global":
      return [h.name];
    case "capture":
    case "moduleEnv":
    case "globalAny":
      return [];
  }
};
