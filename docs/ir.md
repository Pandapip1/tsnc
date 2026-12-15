# tsnc intermediate representations

Design for review (D35), revised after the user's reviews (D47 to D84). Nothing here is implemented, and no IR code is written until the user approves this document. The review's answers are written in as decided and cited by D-number. Choices still open are in [Questions for the user](#23-questions-for-the-user), marked in the text as **(Qn)**.

Decisions this document implements (through D104): D2, D3, D4, D5/D30, D6, D7/D28, D8, D9, D10/D38, D11/D29, D12, D24/D26/D37, D36, D45, D46, D47 to D55, D57 to D68, D71 to D84, and full ECMA-262 semantics (D16). D75 replaces D27 and D56: deoptimisation uses no stack maps, no unwinder and no deopt bundles.

LLVM facts are from the LLVM 23.1.0 documentation (LangRef, Coroutines, ExceptionHandling; releases.llvm.org/23.1.0, read 2026-12-14).

## Contents

1. Pipeline
2. Shared foundations
3. Value encoding and heap header
4. High-level IR (HIR)
5. Low-level IR (LIR)
6. Shapes and inline caches
7. Lowering: TypeScript AST to HIR
8. HIR passes and where each analysis runs
9. Lowering: HIR to LIR
10. Ownership: Perceus, borrows, escape analysis, the balance rule
11. Speculation and deoptimisation end to end
12. Coroutines, frame maps and the cycle collector
13. Lowering: LIR to LLVM IR
14. Intrinsics, Node-API and C++ exports
15. eval: contracts and the in-process JIT
16. Future references (D71, D72, D73)
17. Review decisions by question
18. Answers to the conflicts (D74 to D84)
19. The liveness-aware tracing collector (D76)
20. SMT integration (D78, D81, D82)
21. Additions from the implementation (D99)
22. Answers to the section 22 questions (D85 to D99)
23. Answers to the section 23 questions (D109 to D114)
24. Static cells and the realm (D120)
25. Order-dependent constructs (D133, D138, D143)

---

## 1. Pipeline

```
TS 6.0.3 AST + checker
  │  frontend (section 7)                       hints recorded, never trusted
  ▼
HIR₀  generic HIR: every JS operation in full generality
  │  verify ─────────────────────────────────────► generic twin (section 11)
  │  HIR passes (section 8): inlining, type inference (D28), invalidation sets (D55),
  │  eval narrowing (D59, D72), speculation (D7), redundancy elimination,
  │  escape analysis (D3), future-read kills (D71, D73); verify after each
  ▼
HIRₛ  speculated HIR: guards, typed operations, frame states
  │  lowering (section 9): shapes, ICs, tags, calls, EH, coroutines
  ▼
LIR   no refcounts yet ("LIR-pre")
  │  Perceus insertion + borrow inference (section 10)
  ▼
LIR   explicit refcounts ── refcount-balance check (D2) ── verify
  │  lowering (section 13)
  ▼
LLVM IR ── LLVM 23 pipeline, forked CoroSplit emits frame maps (D29)
  ▼
object file: code, coroutine frame maps (D29), shapes, IC data, eval contracts
```

Rules for every stage:

- **A type in the IR is a fact, never a guess.** TS types are hints (D7, D28). They are stored as hints on HIR₀ instructions and only become types after a guard proves them.
- **Every pass is a pure function** from one verified function to another, over immutable IR with structural sharing (D49). The verifier runs after every pass. A verifier failure is a compiler bug: it stops compilation with an internal diagnostic. There is no repair step anywhere in the pipeline (principle 2).
- **Both IRs print to one deterministic text form** and parse back to an equal value (sections 4.9, 5.8).

## 2. Shared foundations

The type definitions in this document are TypeScript. They are part of the specification, not code that compiles. `readonly` is implied on every field and array.

### 2.1 Identifiers and tables

```ts
type Brand<T, B extends string> = T & { readonly __brand: B };

type FuncId      = Brand<number, "FuncId">;      // index into Module.funcs
type BlockId     = Brand<number, "BlockId">;     // index into Func.blocks
type ValueId     = Brand<number, "ValueId">;     // dense per function: params, then results, in definition order
type StringId    = Brand<number, "StringId">;    // index into Module.strings (interned, deduplicated)
type ShapeId     = Brand<number, "ShapeId">;     // index into Module.shapes (static shapes, section 6)
type IcSiteId    = Brand<number, "IcSiteId">;    // index into Module.icSites
type FrameStateId= Brand<number, "FrameStateId">;// index into Func.frameStates
type ResumeId    = Brand<number, "ResumeId">;    // index into Func.resumePoints of the generic twin
type ContractId  = Brand<number, "ContractId">;  // index into Module.evalContracts
type EnvLayoutId = Brand<number, "EnvLayoutId">; // index into Module.envLayouts
type PrivateNameId = Brand<number, "PrivateNameId">;
type IntrinsicId = Brand<number, "IntrinsicId">; // index into the intrinsic table (section 14)
type RuntimeFnId = Brand<number, "RuntimeFnId">; // index into the runtime function table (LIR only)
type FileId      = Brand<number, "FileId">;
type AssumptionId= Brand<number, "AssumptionId">; // index into Module.assumptions (section 11.4)
type HeapLocId   = Brand<number, "HeapLocId">;    // index into Module.heapLocs (section 16)

type Span = { file: FileId; start: number; end: number };  // UTF-16 offsets, as the TS AST gives them
```

All collections are arrays indexed by these ids. There are no maps keyed by object identity, and iteration order is always array order. This is what makes the text form and the compiler's output byte-identical across stage 2 and stage 3 (D13).

### 2.2 The control-flow skeleton

Both IRs share one skeleton (D47). They differ in their type, instruction and terminator unions, and in how values join at a block (D48): HIR, the optimisation IR, uses phi nodes; LIR, where refcount balance is checked, uses block arguments.

```ts
type Graph<J extends Join, Inst, Term, BlockExtra> = {
  blocks: Block<J, Inst, Term, BlockExtra>[];   // blocks[0] is the entry block
};

type Block<J extends Join, Inst, Term, BlockExtra> = {
  join: J["atBlock"];        // HIR: phis; LIR: block params
  insts: Inst[];
  term: Term;                // its edges have type J["edge"]
  extra: BlockExtra;         // HIR: exception handler; LIR: block kind
};

type Join = { atBlock: unknown; edge: unknown };

type PhiJoin<Ty> = {                                // HIR
  atBlock: Phi<Ty>[];
  edge: { to: BlockId };
};
type Phi<Ty> = { id: ValueId; ty: Ty; incoming: { from: BlockId; v: ValueId }[] };  // one entry per predecessor edge, in predecessor order

type ArgJoin<Ty> = {                                // LIR
  atBlock: Param<Ty>[];
  edge: { to: BlockId; args: ValueId[] };           // args.length === blocks[to].join.length
};
type Param<Ty> = { id: ValueId; ty: Ty };
```

SSA is by construction: a `ValueId` is defined exactly once, by a function parameter, a phi or block parameter, or an instruction result. Each `Inst` carries its result id (or none) inside its own record. A HIR phi's `incoming` list must match the block's predecessor edges one to one (rule H3); with block arguments that mismatch cannot be written down, which is why LIR, where the balance rule reads joins, uses them (D48, D74).

Shared code over the skeleton (dominators, reverse post-order, predecessor lists, loop nests) is written once, generic in `J`. Lowering HIR to LIR turns each phi into a block parameter and each incoming entry into the matching edge argument; nothing else about control flow changes.

### 2.3 Effects

Effects are never stored. They are a pure function of the instruction (`effectsOf(inst)`), given in the instruction tables as columns:

| Column | Meaning |
|---|---|
| T | may throw a JS exception |
| J | may call arbitrary JS (getters, setters, Proxy traps, valueOf, toString, user functions) |
| A | allocates |
| R | reads the heap (which part: `o` object properties, `e` environment and box slots, `x` array elements, `*` all) |
| W | writes the heap (same parts) |
| D | needs a frame state (it is a speculation or may deoptimise) |

J implies T, A, R\* and W\*. An instruction with none of T, J, A, W is pure and may be moved, merged or deleted when unused.

## 3. Value encoding and heap header

### 3.1 The NaN-boxed value (D5, D30)

A JS value is one 64-bit word on every target (D31). The encoding is JavaScriptCore's:

| Bit pattern (hex, 64 bits) | Meaning |
|---|---|
| `0000 0000 0000 0000` | empty (internal: TDZ hole, array hole, "no value"); never visible to JS |
| `0000 0000 0000 0002` | `null` |
| `0000 0000 0000 0004` | deleted (internal: dictionary tombstone) |
| `0000 0000 0000 0006` | `false` |
| `0000 0000 0000 0007` | `true` |
| `0000 0000 0000 000A` | `undefined` |
| `0000 pppp pppp pppp` with p ≥ 0x10, low 4 bits clear | pointer to a heap cell (48-bit address, 16-byte aligned) |
| `0002 0000 0000 0000` to `FFF2 0000 0000 0000` | double: stored as `bits(d) + 2^49` (NaN canonicalised, so no other NaN payload occurs) |
| `FFF2 0000 0000 0001` to `FFFD FFFF FFFF FFFF` | reserved (unused) |
| `FFFE 0000 iiii iiii` | int32 `i` |
| `FFFE 0001 0000 0000` to `FFFF FFFF FFFF FFFF` | reserved (unused) |

Constants (the names the LIR uses):

```ts
const NumberTag       = 0xFFFE_0000_0000_0000n; // all numbers have at least one of the top 15 bits set
const DoubleOffset    = 0x0002_0000_0000_0000n; // 2^49
const OtherTag        = 0x2n;
const BoolTag         = 0x4n;
const UndefinedTag    = 0x8n;
const NotCellMask     = NumberTag | OtherTag;   // v & NotCellMask === 0  ⇔  v is a cell pointer (or empty)
```

Tests (each is one or two machine instructions):

| Test | Expression |
|---|---|
| isInt32 | `v >= NumberTag` (unsigned) |
| isNumber | `v & NumberTag !== 0` |
| isDouble | isNumber and not isInt32 |
| isCell | `v & NotCellMask === 0` and `v !== 0` |
| isUndefinedOrNull | `v & ~UndefinedTag === OtherTag` |
| isBool | `v & ~1 === OtherTag \| BoolTag` |

Doubles are NaN-canonicalised when boxed: every NaN boxes as `bits(NaN) + 2^49` with the canonical quiet NaN `0x7FF8_0000_0000_0000`. Pointers are raw, so a boxed cell is the pointer itself, and `napi_value` is this word (D31).

Strings, symbols, BigInts, objects, functions, environments, boxes and every other heap thing are cells. There are no small immediate strings (D30 gives none).

### 3.2 Heap cell header

Every cell starts with two words (D50), with a 24-bit allocation-site id packed into the refcount word (D88).

```
offset 0   u64  rcword:  bits 63..28 refcount (36 bits)
                         bits 27..4 allocation-site id (24 bits; section 19.4)
                         bits 3..2 colour (ORC: black 0, grey 1, white 2, purple 3)
                         bit 1    buffered (in the ORC candidate buffer)
                         bit 0    static (immortal: in the image, never freed, not counted by the census; section 24)
offset 8   ptr  shape:   the cell's shape (section 6); every cell has one, including strings and environments
```

A count that would pass 2³⁶ − 1 takes the runtime's count-overflow path, which keeps the excess in a side table keyed by the cell (Q15). The heap count and the full trace's cell states live in per-page side tables (section 19), not in the header.

The shape gives the cell kind, its size, which of its words hold values or cell pointers (the trace layout the collector walks), and the acyclic flag (D4). Refcounts are not atomic: JS agents never share cells; the only memory shared between agents is a `SharedArrayBuffer` data block, which is not a cell and uses atomics for its own accesses.

---

## 4. High-level IR (HIR)

HIR is what the frontend produces and what the JS-level optimiser works on. It knows JS: properties, closures, environments, generators, exceptions. It knows nothing about refcounts, tags or memory layout.

### 4.1 Types

```ts
// One bit per primitive kind. int32 and double partition "number".
type PrimKind = "undefined" | "null" | "boolean" | "int32" | "double" | "string" | "symbol" | "bigint"
              | "empty";   // internal: TDZ and holes; never an operand of a JS op (H17)
type PrimSet  = Brand<number, "PrimSet">;   // bit i set ⇔ PRIM_KINDS[i] possible

type ObjFact =
  | { k: "anyObject" }
  | { k: "callable" }                        // [[Call]] exists
  | { k: "shapes"; shapes: ShapeId[] }       // sorted, deduplicated, length ≥ 1; proven by guardShape
  | { k: "array" }                           // exotic Array, unknown shape
  | { k: "typedArray"; elem: TypedElem };

type TypedElem = "i8" | "u8" | "u8c" | "i16" | "u16" | "i32" | "u32" | "f16" | "f32" | "f64" | "bi64" | "bu64";

type MachineType = "i1" | "i8" | "i16" | "i32" | "i64" | "f32" | "f64" | "ptr";

type HType =
  | { k: "js"; prims: PrimSet; obj: ObjFact | null }   // a JS value; obj === null ⇔ cannot be an object
  | { k: "machine"; m: MachineType }                    // intrinsic code only (D8); never a JS value
  | { k: "box" }                                        // a mutable variable cell (section 4.5)
  | { k: "env"; layout: EnvLayoutId }                   // a static environment record
  | { k: "dynEnv" }                                     // a dynamic scope: with object or eval var extension
  | { k: "iterRecord"; async: boolean }                 // Iterator Record { [[Iterator]], [[NextMethod]], [[Done]] }
  | { k: "forInIter" }                                  // for-in enumerator state
  | { k: "cell"; kinds: CellKind[] };                   // D157: intrinsic code only; a cell pointer of one of these kinds, lowered to LIR `ref`
```

Invariants of the type itself: `prims` and `obj` cannot both be empty (that would be the bottom type, which no value has; unreachable code is a terminator, not a type). `{ k: "js", prims: all but empty, obj: anyObject }` is `value`, the top JS type; adding `empty` gives `valueOrEmpty`, the type of box and env contents that may be uninitialised. A function's parameters, `this` and results are `value` in HIR₀.

Subtyping is set inclusion on `prims` plus `shapes ⊂ anyObject`, `callable ⊂ anyObject`, `array ⊂ anyObject`, `typedArray ⊂ anyObject`. Block parameters carry the join of their incoming types; the verifier checks that every edge argument's type is a subtype of the parameter type.

### 4.2 Values and SSA form

- Values are function parameters, phis and instruction results. Every value has exactly one definition and one type.
- Source variables are not values. The frontend maps each binding to one of: an SSA value (renamed at each assignment, not captured, not in an eval contract), a box, an environment slot, or a dynamic lookup (section 4.5). The choice is made once, by a pure analysis of the AST, and recorded in the binding table used by the verifier for frame states and eval contracts.
- Hints: an instruction of HIR₀ may carry `hint: HType` (from the TS checker or inference). Hints never change semantics; the speculation pass turns them into guards.

```ts
type HFunc = {
  id: FuncId;
  name: StringId;
  kind: FuncKind;
  params: Param<HType>[];          // [closure, this, newTarget, ...declared params]; see 4.5. A direct-only function: [...captures, ...declared params]
  restParam: boolean;
  entries: "both" | "direct";      // D219: "direct" for a direct-only function, which has no generic entry and is never a JS value
  result: HType | null;            // value for "both"; a direct-only function's result type, null when it returns nothing
  graph: Graph<PhiJoin<HType>, HInst, HTerm, { handler: BlockId | null }>;
  frameStates: FrameState[];       // section 4.6
  virtualObjects: VirtualObject[]; // section 4.6
  resumePoints: ResumePoint[];     // non-empty only for HIR₀ (the generic version)
  bindings: Binding[];             // section 4.5
  span: Span;
};

type FuncKind =
  | { k: "normal"; strict: boolean; thisMode: "lexical" | "strict" | "sloppy"; constructorKind: "none" | "base" | "derived" }
  | { k: "generator"; strict: boolean; async: boolean }
  | { k: "async"; strict: boolean; arrow: boolean }
  | { k: "module"; topLevelAwait: boolean }
  | { k: "script" }
  | { k: "classFieldInit" }           // instance field initialisers, run by the constructor
  | { k: "evalCode"; contract: ContractId | null; strict: boolean }; // section 15
```

### 4.3 Instructions

Every instruction is `{ result: ValueId | null; span: Span; hint: HType | null; op: HOp }`. `result` is null exactly when the op table says "none". The operand types listed are the verifier's requirements; `v` means `value` (top JS type) or any subtype.

```ts
type Key =
  | { k: "name"; s: StringId }              // o.x, o["x"] with a literal that is not an array index
  | { k: "index"; i: number }               // o[3] with an integer literal 0 ≤ i < 2^32 − 1
  | { k: "symbol"; wk: WellKnownSymbol }    // o[Symbol.iterator]
  | { k: "value"; v: ValueId };             // anything else; ToPropertyKey happens inside the op

type Arg = { v: ValueId; spread: boolean };

type HOp =
  // constants
  | { op: "undefined" } | { op: "null" } | { op: "empty" }
  | { op: "bool"; b: boolean }
  | { op: "number"; bits: bigint }                     // IEEE bits, so -0 and NaN are exact
  | { op: "string"; s: StringId }
  | { op: "bigint"; s: StringId }                      // decimal digits, optional leading "-"
  | { op: "regexp"; pattern: StringId; flags: StringId }
  | { op: "templateObject"; site: number; cooked: (StringId | null)[]; raw: StringId[] }
  // generic JS operators (full semantics, any input)
  | { op: "unary"; o: "neg" | "plus" | "bitnot" | "not" | "typeof"; a: ValueId }
  | { op: "binary"; o: BinOp; a: ValueId; b: ValueId }
  | { op: "toNumeric"; a: ValueId } | { op: "toNumber"; a: ValueId } | { op: "toString"; a: ValueId }
  | { op: "toPropertyKey"; a: ValueId } | { op: "toObject"; a: ValueId } | { op: "toBoolean"; a: ValueId }
  | { op: "inc"; a: ValueId } | { op: "dec"; a: ValueId }           // on a numeric (after toNumeric)
  // properties
  | { op: "getProp"; obj: ValueId; key: Key }
  | { op: "setProp"; obj: ValueId; key: Key; val: ValueId; strict: boolean }
  | { op: "deleteProp"; obj: ValueId; key: Key; strict: boolean }
  | { op: "hasProp"; obj: ValueId; key: Key }                        // `in`
  | { op: "defineProp"; obj: ValueId; key: Key; def: PropDef }       // literals, class members, fields
  | { op: "getSuper"; home: ValueId; receiver: ValueId; key: Key }
  | { op: "setSuper"; home: ValueId; receiver: ValueId; key: Key; val: ValueId; strict: boolean }
  | { op: "privateGet"; obj: ValueId; name: PrivateNameId }
  | { op: "privateSet"; obj: ValueId; name: PrivateNameId; val: ValueId }
  | { op: "privateHas"; obj: ValueId; name: PrivateNameId }          // #x in o
  | { op: "privateDefine"; obj: ValueId; name: PrivateNameId; def: PropDef }
  | { op: "setPrototype"; obj: ValueId; proto: ValueId }             // __proto__: in a literal
  | { op: "copyDataProperties"; target: ValueId; src: ValueId; excluded: Key[] }
  // allocation of JS objects
  | { op: "newObject"; proto: ValueId | "objectPrototype" | "null"; predicted: ShapeId | null }
  | { op: "newArray"; elems: (ValueId | "hole")[] }                 // D159: no spread, pure
  | { op: "newArraySpread"; before: (ValueId | "hole")[]; spread: ValueId; after: (Arg | "hole")[] }
      // D159: elements before the first spread, the first spread, then the rest; at least one spread by construction; J
  | { op: "restArray"; from: number }                                // rest parameter
  | { op: "argumentsObject"; mapped: Binding["id"][] | null }        // null: unmapped (strict or non-simple params)
  // calls
  | { op: "call"; callee: ValueId; thisArg: ValueId; args: Arg[] }
  | { op: "construct"; callee: ValueId; newTarget: ValueId; args: Arg[] }
  | { op: "superCall"; args: Arg[] }                                 // super(...): binds this
  | { op: "maybeDirectEval"; callee: ValueId; args: Arg[]; contract: ContractId } // section 15
  | { op: "intrinsic"; id: IntrinsicId; args: ValueId[] }            // D8; types per intrinsic table
  // functions and classes
  | { op: "closure"; func: FuncId; captures: ValueId[]; home: ValueId | null }
  | { op: "classCreate"; ctor: ValueId; parent: ValueId | "none" | "null" }   // sets prototype chain, checks parent
  | { op: "functionSelf" } | { op: "newTargetValue" } | { op: "homeObject" } | { op: "importMeta" }
  // variables (section 4.5)
  | { op: "boxNew"; init: ValueId }                                  // init may be `empty` (TDZ)
  | { op: "boxLoad"; box: ValueId }
  | { op: "boxStore"; box: ValueId; val: ValueId }
  | { op: "envNew"; layout: EnvLayoutId; parent: ValueId | null }
  | { op: "envLoad"; env: ValueId; slot: number }
  | { op: "envStore"; env: ValueId; slot: number; val: ValueId }
  | { op: "checkInit"; v: ValueId; name: StringId }                  // TDZ: throws ReferenceError if v is empty
  | { op: "dynEnvNew"; kind: "with" | "varExtension"; obj: ValueId | null; outer: ValueId }
  | { op: "dynLookup"; scope: ValueId; name: StringId; fallback: StaticRef }   // returns the binding's value
  | { op: "dynStore"; scope: ValueId; name: StringId; val: ValueId; strict: boolean; fallback: StaticRef }
  | { op: "dynThis"; scope: ValueId; name: StringId; fallback: StaticRef }     // `this` for a call through `with`
  | { op: "dynTypeof"; scope: ValueId; name: StringId; fallback: StaticRef }
  | { op: "dynDelete"; scope: ValueId; name: StringId; fallback: StaticRef }
  | { op: "globalLoad"; name: StringId; typeofContext: boolean }
  | { op: "globalStore"; name: StringId; val: ValueId; strict: boolean }
  | { op: "globalDeclare"; decls: GlobalDecl[] }                     // GlobalDeclarationInstantiation
  | { op: "globalLexLoad"; binding: BindingId }                      // D222: a script-level let/const/class; value or empty, then checkInit
  | { op: "globalLexStore"; binding: BindingId; val: ValueId }       // D222: initialisation, or a write after globalLexLoad and checkInit
  // iteration
  | { op: "getIterator"; obj: ValueId; async: boolean }              // → iterRecord
  | { op: "iterNext"; rec: ValueId; arg: ValueId | null }            // → iterator result object (checked to be an object)
  | { op: "iterResultDone"; res: ValueId } | { op: "iterResultValue"; res: ValueId }
  | { op: "iterClose"; rec: ValueId }                                // normal completion close
  | { op: "iterCloseOnThrow"; rec: ValueId }                         // throw completion close: errors from return() are ignored
  | { op: "forInStart"; obj: ValueId } | { op: "forInNext"; it: ValueId }      // forInNext → value or empty
  | { op: "isEmpty"; v: ValueId }                                    // D158: true when v is `empty`; the only test for it
  // modules
  | { op: "dynamicImport"; spec: ValueId; options: ValueId | null }
  // speculated operations (HIRₛ only; section 4.6)
  | { op: "guardKind"; v: ValueId; prims: PrimSet; obj: ObjFact | null; state: FrameStateId }
  | { op: "guardShape"; v: ValueId; shapes: ShapeId[]; state: FrameStateId }
  | { op: "guardAssumption"; a: AssumptionId; state: FrameStateId }   // D55, section 11.4
  | { op: "i32"; o: I32Op; a: ValueId; b: ValueId; state: FrameStateId | null }   // null for ops that cannot overflow
  | { op: "f64"; o: F64Op; a: ValueId; b: ValueId }
  | { op: "cmpNum"; o: CmpOp; a: ValueId; b: ValueId }
  | { op: "slotLoad"; obj: ValueId; shape: ShapeId; slot: number; assumes: AssumptionId[] }
  | { op: "slotStore"; obj: ValueId; shape: ShapeId; slot: number; val: ValueId }
  | { op: "shapeTransition"; obj: ValueId; from: ShapeId; to: ShapeId; val: ValueId }
  | { op: "elemLoad"; arr: ValueId; index: ValueId; kind: ElemKind; state: FrameStateId }
  | { op: "elemStore"; arr: ValueId; index: ValueId; val: ValueId; kind: ElemKind; state: FrameStateId }
  | { op: "arrayLength"; arr: ValueId }
  | { op: "stringLength"; s: ValueId } | { op: "stringConcat"; a: ValueId; b: ValueId }
  | { op: "callDirect"; func: FuncId; args: ValueId[] }            // D219: a call of a direct-only function; args and result typed by its signature
  | { op: "callKnown"; func: FuncId; closure: ValueId; thisArg: ValueId; args: ValueId[]; assumes: AssumptionId[] }
  | { op: "kill"; target: KillTarget }                                // D71 (section 16)
  | { op: "materialize"; obj: VirtualObject }                        // escape analysis: object rebuilt only on deopt paths
  // values that arrive without an edge (D48: HIR has no block parameters)
  | { op: "caught" }                                                 // first instruction of a handler block: the thrown value
  | { op: "resumed" };                                               // first instruction of a yield/await target: the resume value

type BinOp = "+" | "-" | "*" | "/" | "%" | "**" | "<<" | ">>" | ">>>" | "&" | "|" | "^"
           | "==" | "!=" | "===" | "!==" | "<" | "<=" | ">" | ">=" | "instanceof";
type I32Op = "add" | "sub" | "mul" | "div" | "mod" | "and" | "or" | "xor" | "shl" | "sar" | "shr";
type F64Op = "add" | "sub" | "mul" | "div" | "mod" | "pow";
type CmpOp = "eq" | "ne" | "lt" | "le" | "gt" | "ge";
type ElemKind = "packedInt32" | "packedDouble" | "packedValue" | "holeyValue" | TypedElem;
type PropDef =
  | { k: "data"; val: ValueId; writable: boolean; enumerable: boolean; configurable: boolean }
  | { k: "accessor"; get: ValueId | null; set: ValueId | null; enumerable: boolean; configurable: boolean }
  | { k: "method"; fn: ValueId; enumerable: boolean };               // sets [[HomeObject]] already set by closure
type StaticRef = { k: "box"; box: ValueId } | { k: "env"; env: ValueId; slot: number } | { k: "global" };
type GlobalDecl = { name: StringId; kind: "var" | "function" | "let" | "const" | "class"; fn: ValueId | null };
// D71: clears a heap location after its last possible read (section 16)
type KillTarget =
  | { k: "prop"; obj: ValueId; key: Key }
  | { k: "elem"; arr: ValueId; index: ValueId }
  | { k: "box"; box: ValueId }
  | { k: "env"; env: ValueId; slot: number }
  | { k: "capture"; closure: ValueId; index: number }
  | { k: "global"; name: StringId };
```

Effects and results:

| Op | Result | T | J | A | R | W | D |
|---|---|---|---|---|---|---|---|
| undefined, null, empty, bool, number, string | the constant | | | | | | |
| bigint | bigint | | | x | | | |
| regexp | new RegExp object | | | x | | | |
| templateObject | the per-site frozen array (created once) | | | x | | | |
| unary neg/plus/bitnot | numeric | x | x | x | * | * | |
| unary not, toBoolean | boolean | | | | | | |
| unary typeof | string | | | | | | |
| binary (all but `===`, `!==`) | value | x | x | x | * | * | |
| binary `===`, `!==` | boolean | | | | | | |
| toNumeric, toNumber, toString, toPropertyKey | as named | x | x | x | * | * | |
| toObject | object | x | | x | | | |
| inc, dec | numeric | | | x (BigInt) | | | |
| getProp, getSuper, privateGet | value | x | x | x | * | * | |
| setProp, setSuper, deleteProp, defineProp, setPrototype | none (deleteProp: boolean) | x | x | x | * | * | |
| hasProp | boolean | x | x | x | * | * | |
| privateSet, privateDefine, privateHas | none / boolean | x | x | x | * | * | |
| copyDataProperties | none | x | x | x | * | * | |
| newObject, newArray, restArray, argumentsObject | object | | | x | e | | |
| newArraySpread | array | x | x | x | * | * | |
| call, construct, superCall, maybeDirectEval | value | x | x | x | * | * | |
| intrinsic | per intrinsic table | per table | | per table | per table | per table | |
| closure | function object | | | x | | | |
| classCreate | none | x | x | x | * | * | |
| functionSelf, newTargetValue, homeObject | value | | | | | | |
| importMeta | object | | | x (first use) | | | |
| boxNew, envNew, dynEnvNew | box / env / dynEnv | | | x | | | |
| boxLoad, envLoad | value | | | | e | | |
| boxStore, envStore | none | | | | | e | |
| globalLexLoad | value or empty | | | | e | | |
| globalLexStore | none | | | | | e | |
| checkInit | the operand, refined to exclude empty | x | | | | | |
| dynLookup, dynStore, dynThis, dynTypeof, dynDelete | value / none | x | x | x | * | * | |
| globalLoad, globalStore, globalDeclare | value / none | x | x | x | * | * | |
| getIterator, iterNext, iterClose, iterCloseOnThrow | iterRecord / object / none | x | x | x | * | * | |
| iterResultDone, iterResultValue | boolean / value | x | x | x | * | * | |
| forInStart, forInNext | forInIter / value-or-empty | x | x | x | * | * | |
| isEmpty | boolean | | | | | | |
| dynamicImport | promise | | | x | * | * | |
| guardKind, guardShape | the operand with the refined type | | | | o | | x |
| guardAssumption | none | | | | o | | x |
| i32 (overflowing ops) | int32 | | | | | | x |
| i32 (and, or, xor, shifts), f64, cmpNum | int32 / double / boolean | | | | | | |
| slotLoad | value | | | | o | | |
| slotStore, shapeTransition | none | | | x (slot growth) | o | o | |
| elemLoad, elemStore | value / none | | | x (store growth) | x | x | x |
| arrayLength, stringLength | int32 or double | | | | o | | |
| stringConcat | string | | | x | | | |
| callKnown | value | x | x | x | * | * | |
| callDirect | the callee's result, none when it is null | x | x | x | * | * | |
| kill | none | | | | | the target location (stores `empty`, drops the old value) | |
| materialize | object | | | x | | | |
| caught, resumed | value | | | | | | |

`importMeta` and `templateObject` allocate on first execution only; they still count as allocating.

### 4.4 Terminators, control flow and exception edges

```ts
type HTerm =
  | { t: "jump"; edge: HEdge }
  | { t: "branch"; cond: ValueId; then: HEdge; else: HEdge }         // cond: boolean, or machine i1 in an intrinsic-using module (D218)
  | { t: "switch"; on: ValueId; cases: { lit: ValueId; edge: HEdge }[]; dflt: HEdge } // strict equality on constants only
  | { t: "return"; v: ValueId }
  | { t: "throw"; v: ValueId }
  | { t: "tailCall"; callee: ValueId; thisArg: ValueId; args: Arg[] } // ECMA-262 PrepareForTailCall
  | { t: "yield"; v: ValueId; next: BlockId; ret: BlockId; thr: BlockId }  // generators
  | { t: "await"; v: ValueId; next: BlockId; thr: BlockId }                // async functions and async generators
  | { t: "deopt"; state: FrameStateId }                               // HIRₛ: unconditional deoptimisation
  | { t: "unreachable" };                                             // proven unreachable; lowered to a trap

type HEdge = PhiJoin<HType>["edge"];
```

Exception edges (D51): every block has `handler: BlockId | null`. When an instruction with effect T throws, control goes to the handler; with `null`, the exception leaves the function. The exception value is not a phi (an exception edge carries no incoming entry): the handler's first instruction is `caught`, which yields it. A handler sees only values that dominate the start of the throwing block. The frontend starts a new block wherever a `try` region begins or ends, so the handler of every block is exactly the innermost enclosing `catch` or `finally` entry.

Generator and async terminators:

- `yield`: suspends with `v` (already wrapped as the iterator result by the frontend for sync generators, or the raw value for async generators, where the runtime does the await steps). Resumption with `next(x)` jumps to `next`, `return(x)` to `ret` (so `finally` blocks run), `throw(e)` to `thr`. Each target block's first instruction is `resumed`, which yields `x` or `e`.
- `await`: suspends until the awaited promise settles; fulfilment jumps to `next` with the value, rejection to `thr` with the reason.
- `tailCall`: emitted only where ECMA-262 says a call is in tail position (strict code, not inside `try`/`catch`/`finally` bodies that are still active, not in a generator or async function).

Labelled statements, `break`, `continue`, `switch` fallthrough, short-circuit operators, optional chaining and the conditional operator are all plain CFG: they produce no special ops.

### 4.5 Functions, closures and environments

```ts
type Binding = {
  id: Brand<number, "BindingId">;
  name: StringId;
  kind: "var" | "let" | "const" | "class" | "param" | "function" | "catchParam" | "import" | "callee";
  home: BindingHome;
};

type BindingHome =
  | { k: "ssa" }                                          // not captured, not in any eval contract
  | { k: "box" }                                          // captured and assigned after capture, or in a contract (D58)
  | { k: "captured"; index: number }                      // captured, never assigned after capture: copied into the closure
  | { k: "env"; layout: EnvLayoutId; slot: number }       // module bindings (live imports and exports)
  | { k: "global" }                                       // script-level var/function: global object properties
  | { k: "globalLexical" };                               // D222: script-level let/const/class, in the realm's global lexical environment
```

A script-level `let`, `const` or `class` (D222) lives in the realm's global lexical environment, shared by every script of the realm and not a property of the global object. The declaring script's `globalDeclare` lists it with `fn: null`; its declaration initialises it with `globalLexStore`; every read is `globalLexLoad` followed by `checkInit`, and every write is `globalLexLoad`, `checkInit`, then `globalLexStore`, so TDZ is checked wherever the binding is reached, in any function of the module. Other scripts reach it by name through `globalLoad`/`globalStore`, which resolve the global lexical environment before the global object, as ECMA-262's global environment record does.

A self- or mutually recursive function declaration (D220) cannot be copied into its own flat closure, since its value does not exist when the closure is made. Its binding has home `box`: the declaring function's prologue makes the box with `boxNew` of `empty`, creates the closures, each capturing the boxes it names, and then stores each closure into its box. A function declaration is recursive when it lies on a cycle of the "names in its own body" relation among the function declarations of one function body (itself included); every function of that body that names it captures its box. Reads are `boxLoad` then `checkInit`.

Closures are flat (D52): `closure { func, captures }` copies each captured value into the function object. A captured binding that is never assigned after it is captured is copied by value (`captured`). A captured binding that is assigned after capture lives in a box, and the box is what gets captured; all reads and writes go through `boxLoad`/`boxStore`. TDZ for a boxed `let`/`const`/`class` is a box holding `empty`, checked with `checkInit`.

Inside a function, captured values are plain parameters: a function's HIR parameters are `[closure, this, newTarget, capture₀ … captureₙ₋₁, param₀ …]`. The captures are loaded from the closure by the function prologue in LIR (section 9), so in HIR they are ordinary SSA values.

Environment records (`envNew`) exist only for module scopes: an exporting module's top-level bindings, because imports are live bindings shared across modules. Everything else is SSA, a capture, a box or a global.

Dynamic scopes: `with (o)` creates `dynEnvNew { kind: "with", obj: ToObject(o) }`; a sloppy function that contains a direct-eval site creates `dynEnvNew { kind: "varExtension" }` lazily populated by eval code that declares `var`s. Every identifier reference that a dynamic scope may shadow becomes `dynLookup`/`dynStore` with `fallback` naming the static binding, so the lookup order is decided at run time and the static binding is used when the dynamic scope does not have the name. Identifier references that no dynamic scope can shadow stay static.

`this`, `new.target`, `super`, `arguments`: arrow functions capture them as ordinary captures from the enclosing non-arrow function. `arguments` is `argumentsObject`; in sloppy functions with simple parameter lists it is mapped: the parameters it maps are forced into boxes, and the arguments object holds those boxes, so the alias is real and not emulated.

Direct-only functions (D219, NC1): a function declaration in a module that imports `tsnc:intrinsics`, whose parameter or return annotations name a machine type or `Cell<K>`, gets `entries: "direct"`: it has only a direct entry, its parameters and result are typed from the annotations (machine, cell or `value`), and it is never a JS value: no `closure` names it, and its name may only appear as a callee, where each call is `callDirect`. Its free variables are lambda-lifted (D241): every binding of an enclosing function it reads (parameters, `let`/`const`/`var` locals, and JS function declarations, whose closures are passed as values), directly or through the direct-only functions it calls, becomes a leading parameter (in source order of the declarations), and each caller passes the binding's current value. These bindings are the function's `captures`. Assigning one inside the direct-only function is a D126 error while NC2 (how such a write reaches the enclosing binding) is open. A direct-only sibling is never a value: naming one is a `callDirect`. It needs no box to be recursive, so D220 applies only to JS functions.

Generators and async functions are HIR functions with `kind: generator | async`; the suspension points are `yield`/`await` terminators. The coroutine frame does not exist in HIR.

### 4.6 Speculation sites and frame states

A frame state names the point of the generic twin (section 11) where execution continues after a deoptimisation, and the values of everything live there.

```ts
type ResumePoint = {
  id: ResumeId;
  block: BlockId;                  // in HIR₀ of this function
  after: number;                   // resume after insts[after − 1]; 0 = at block start
  live: ValueId[];                 // HIR₀ values live at this point, ascending ValueId order
};

type FrameState = {
  id: FrameStateId;
  func: FuncId;                    // the function whose generic twin resumes
  resume: ResumeId;                // index into that function's HIR₀ resumePoints
  slots: StateSlot[];              // slots[i] supplies resumePoints[resume].live[i]
  outer: FrameStateId | null;      // caller state when this state is inside an inlined body
};

type StateSlot =
  | { k: "value"; v: ValueId }
  | { k: "virtual"; obj: number }  // index into virtualObjects: an allocation removed by escape analysis
  | { k: "const"; c: HOp & { op: "undefined" | "null" | "empty" | "bool" | "number" | "string" } }
  | { k: "callResult" };           // outer frames only: the result of the call the inner frame was inlined from

type VirtualObject = { shape: ShapeId; fields: StateSlot[] };   // also in HFunc.virtualObjects
```

Rules (D53, resume points after effects):

- Resume points exist in HIR₀ after every instruction that has effect W or J, and at the start of every block that is a loop header, a handler or a suspension target. They do not exist after pure instructions; re-executing pure instructions after a deoptimisation is harmless.
- Each guard (`guardKind`, `guardShape`, `guardAssumption`, overflowing `i32`, `elemLoad`, `elemStore`, `deopt`) names the frame state of the latest resume point that precedes it on every path, with no W or J instruction between that resume point and the guard. The generic twin re-executes from there.
- Inlining sets `outer` on every state copied from the callee to the caller's state at the call site, so one deoptimisation rebuilds a chain of generic frames, innermost first.
- Frame-state slots are ordinary uses. Every pass that replaces a value replaces it in frame states too, dead-code elimination keeps values that a frame state uses, and escape analysis turns a removed allocation into a `virtual` slot.

How states survive optimisation: a pass may move a guard only to a position that has the same latest resume point (so within a run of pure instructions), or it must give the guard the state of its new position. A guard hoisted out of a loop moves above the loop header's resume point, so it takes the state of the latest resume point before the loop; the speculation pass places loop-invariant guards there directly.

### 4.7 Eval contracts in HIR

Every `maybeDirectEval` names a contract (D46); section 15 defines the contract. In HIR, the contract's bindings must all have home `box`, `env` or `global` (never `ssa` or `captured`), which the verifier checks.

### 4.8 Invariants and verifier rules (HIR)

The verifier is a pure function `verifyHir(module, func) → Diagnostic[]`. Each rule:

| # | Rule |
|---|---|
| H1 | Every `ValueId` is defined once; ids are dense, ascending in block order, function params first, then each block's phis before its instructions. |
| H2 | Every use is dominated by its definition; a phi's incoming value is a use at the end of the named predecessor. |
| H3 | Every phi sits in the block's `join` (never among instructions); its `incoming` list has exactly one entry per predecessor edge, in predecessor order, each a subtype of the phi type; a block with one predecessor has no phis. |
| H4 | Every operand has the type the op table requires; every result has the type the table gives. |
| H5 | `branch.cond` is boolean, or `machine i1` in a function compiled from a module that imports `tsnc:intrinsics` (D218); `switch` cases are distinct constants. |
| H6 | A handler block has no phis, starts with `caught`, is not the entry block and is not the target of any normal edge; `caught` appears nowhere else. |
| H7 | A handler sees only values defined in blocks that dominate the start of every block whose handler it is. |
| H8 | `yield` appears only in generators; `await` only in async functions, async generators and modules with top-level await; their target blocks have no phis, start with `resumed`, and are not handlers; `resumed` appears nowhere else. |
| H9 | `tailCall` appears only in strict, non-generator, non-async functions, in blocks whose handler is null. |
| H10 | Guards, `deopt`, `i32` with a state and `materialize` appear only in HIRₛ; `resumePoints` is non-empty only in HIR₀. |
| H11 | Every frame state satisfies section 4.6: its slot count equals the resume point's `live` count; every slot's value is available at every use of the state; no W or J instruction lies between the state's resume point image and the guard (checked by the "current resume point" dataflow). |
| H12 | `outer` chains are acyclic and end in a state of the function being verified; a `callResult` slot appears exactly once in every outer frame and never in the innermost frame, and the outer frame's resume point is the one right after the inlined call. |
| H13 | Values of type `cell` appear only in functions compiled from modules that import `tsnc:intrinsics`, and never flow into JS ops or typed HIR ops; only an intrinsic's `ref` parameter, a phi or a frame state may take one (D157). Values of type `machine` appear only in functions compiled from modules that import `tsnc:intrinsics`, and never flow into JS ops; the one exception is a `finally` completion tag (section 7.4), which is an `i32` constant or phi used only by `switch` terminators and phis. |
| H14 | Every binding with home `ssa` has no `boxNew`/`envStore` for it, no binding named by a contract has home `ssa` or `captured`, and `globalLexLoad`/`globalLexStore` name only bindings with home `globalLexical` (D222). |
| H15 | The function is closed: every `closure` names an existing function with `entries: "both"` whose capture count equals `captures.length`; every `callDirect` names an existing function with `entries: "direct"` (D219). |
| H16 | No block is unreachable from the entry (unreachable blocks are deleted by the pass that made them, not by a later cleanup). |
| H17 | No operand of a JS op (generic or speculated) has `empty` in its type; only `checkInit`, `isEmpty`, `forInNext`'s consumers, `boxStore`/`envStore`/`boxNew`, phis and frame states may carry it. The `empty` constant never reaches a JS op: a test for `empty` is `isEmpty` (D158). |
| H18 | (D55) For every instruction with `assumes` containing `a`: on every path to it, a `guardAssumption a` comes after the function entry (when `a` can be broken before the entry) and after the last instruction that can break `a` (its invalidation set, section 11.4); no `guardAssumption a` exists where neither holds. |
| H19 | (D71) Every `kill` target is outside the future-read set right after the `kill` (section 16); the verifier recomputes that set independently of the pass that placed the kill. |
| H20 | (D99, section 21.14) A `number` constant, including one in a frame-state slot, a virtual-object slot or a `materialize`'s fields, whose bits are a NaN is the canonical quiet NaN. |
| H21 | (D128) Every `StringId` in a HIR module is in the global string table passed beside the module: in the tables, a `SourceFile`'s `path`, `package` and `version`; a binding's name; a shape's builtin prototype name, string property keys and origin names; an IC site's string key; an env layout slot's name; an eval contract's binding and private names; an assumption's builtin or global name; a heap location's builtin site name, string key or global name (each reported once per table row, at the module); in each function, its name, every `StringId` an op names (constants, regexp parts, template strings, name keys, binding and global names, string constants in a `materialize`'s fields) and string constants in frame-state and virtual-object slots (reported at the function). |
| H22 | (D228) An `intrinsic` whose row lowers to an unbox template (`unboxInt32`, `unboxF64`, `unboxBool`, `unboxRef`) is dominated by a `branch` on an intrinsic whose row lowers to the matching `tagTest` on the same operand, on every path (L5's "proven tag" dataflow over the then-edge of each such branch; `int32` and `double` imply `number`); an `unboxRef` also needs its kinds proven, which only an unbox of every cell kind is until a kind test row exists. A type never proves a tag in HIR, since LIR's `value` would not keep that proof. |
| H23 | (D219) A function with `entries: "both"` has result `value` and only JS (or captured box) parameters; a function with `entries: "direct"` is `kind: normal`, compiled from a module that imports `tsnc:intrinsics`, and its parameters and result are machine, cell or JS types (D240). A `callDirect` passes exactly the callee's parameter count, each argument of its parameter's type (H4), and a `return` gives a value of the function's result type, `undefined` when the result is null (H4). |

H16 matters for principle 2: a pass leaves its output fully valid, so no "cleanup" pass ever has to run after it.

### 4.9 Text form (HIR)

A module prints as its interned tables (strings, files, bindings, shapes, IC sites, env layouts, contracts, assumptions, heap locations) in id order, then the `generic` functions (HIR₀) and the `funcs` (the current stage), one function per paragraph. Values print as `%n`, blocks as `bN`, strings as `s"..."` with JSON escapes, numbers by their shortest round-trip decimal (`Number.prototype.toString`) with `-0`, `NaN` and `Infinity` spelled out; IEEE bits are never shown. Each instruction is one line, with its span as `@file:start..end` (UTF-16 offsets, section 21.4) at the end. An op prints its leading run of atomic fields (values, blocks, edges, enums, numbers, strings) positionally, comma-separated, and the rest as `name=value` in type-definition order (D156). The printer never prints anything that depends on memory addresses, timing or hash order. `parse(print(m))` equals `m`, and `print(parse(t)) === t` for every printed `t`.

This example is generated by the printer; the IR test suite checks that it parses and prints back unchanged (D156).

```tsnc-hir
hir
strings [
  s"f",
  s"app",
  s"1.0.0"
]
files [
  (id=file0 path=s"f" importsIntrinsics=false package=s"app" version=s"1.0.0")
]
bindings []
shapes []
icSites []
envLayouts []
evalContracts []
assumptions []
heapLocs []

generic

func fn0 stage=generic name=s"f" kind=normal(strict=true thisMode=strict constructorKind=none) restParam=false captures=[] entries=both result=value span=@0:0..60 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value, %3: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[%3])
  ]
b0: handler=none
  %4 = number 1 @0:20..21
  %5 = binary "<", %3, %4 @0:16..21
  %6 = toBoolean %5 @0:16..21
  branch %6, b1, b2
b1: handler=none
  jump b2
b2: handler=none
  %7 = phi value [b0: %3, b1: %4]
  return %7
}

funcs

func fn0 stage=speculated name=s"f" kind=normal(strict=true thisMode=strict constructorKind=none) restParam=false captures=[] entries=both result=value span=@0:0..60 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value, %3: value)
  frameStates [
    (id=fs0 func=fn0 resume=r0 slots=[value(v=%3)] outer=none)
  ]
  virtualObjects []
b0: handler=none entry=(func=fn0 resume=r0) origin=(func=fn0 block=b0)
  %4 = guardKind %3 prims={int32} obj=none state=fs0 @0:16..17
  %5 = number 1 @0:20..21
  %6 = cmpNum lt, %4, %5 @0:16..21
  branch %6, b1, b2
b1: handler=none entry=(func=fn0 resume=r0) origin=(func=fn0 block=b1)
  jump b2
b2: handler=none entry=(func=fn0 resume=r0) origin=(func=fn0 block=b2)
  %7 = phi value [b0: %3, b1: %5]
  return %7
}
```

---

## 5. Low-level IR (LIR)

LIR is close to LLVM IR but keeps four things LLVM does not have: ownership of references, tagged JS values as a type, frame states, and the coroutine and EH structure in a form that maps to both Itanium landing pads and Windows funclets. It knows nothing about JS semantics: every JS operation is already a sequence of tag tests, loads, stores and calls.

### 5.1 Types

```ts
type CellKind =
  | "object" | "array" | "function" | "boundFunction" | "proxy" | "arguments"
  | "stringFlat8" | "stringFlat16" | "stringRope" | "symbol" | "bigint"
  | "box" | "env" | "dynEnv" | "generator" | "asyncFunction" | "promise"
  | "iterRecord" | "forInIter" | "arrayBuffer" | "typedArray" | "regexp" | "code" | "shape";

type LType =
  | { k: "int"; bits: 1 | 8 | 16 | 32 | 64 }       // unowned
  | { k: "float"; bits: 32 | 64 }                  // unowned
  | { k: "value" }                                 // NaN-boxed word; may be a cell; reference-counted
  | { k: "ref"; kinds: CellKind[] }                // non-null cell pointer, kind is one of `kinds` (sorted); reference-counted
  | { k: "stack"; layout: LayoutId }               // escape-analysed object on the stack; never counted, never stored to the heap
  | { k: "raw" }                                   // untracked pointer: runtime and intrinsic code, IC data, C memory
  | { k: "exn" }                                   // the in-flight exception token inside a handler (section 5.4)
  | { k: "tuple"; elems: LType[] };                // D48: results of multi-result ops; elements are unowned, never tuples

type LayoutId = Brand<number, "LayoutId">;         // index into Module.layouts (field offsets and types of a cell or stack object)
```

`value` and `ref` are the counted types ("RC types"). Every other type is unowned.

Ownership is not a type; it is a property of each RC-typed value at each program point, decided by where the value came from (section 10). Function parameters and results declare a convention:

```ts
type Conv = "owned" | "borrowed";
type LSig = { params: { ty: LType; conv: Conv }[]; ret: { ty: LType; conv: "owned" } | null };
```

Results are always owned (Perceus convention); only parameters can be borrowed.

### 5.2 Values and SSA form

Same skeleton as HIR (section 2.2), with block arguments instead of phis (D48): single definition, dominance. Block parameters of RC type are always owned: a borrowed value that must flow through a block parameter is retained first (rule O5 in section 10).

```ts
type LFunc = {
  id: FuncId;
  name: Symbol_;                    // mangled symbol (section 13.6)
  linkage: "internal" | "export" | "exportC" | "exportCxx";
  sig: LSig;
  kind: LFuncKind;
  graph: Graph<ArgJoin<LType>, LInst, LTerm, BlockKind>;
  span: Span;
};

type LFuncKind =
  | { k: "plain" }
  | { k: "jsEntry"; generic: boolean }           // section 9.3: the two entries of a JS function
  | { k: "coroutine"; promise: LayoutId }        // section 12: switch-resumed LLVM coroutine
  | { k: "twin"; of: FuncId }                    // the generic twin: one per function, switching on a resume id (D75, D85)
  | { k: "cxxExport"; of: FuncId };              // D24/D26 thunk (section 14.3)

type BlockKind =
  | { k: "normal" }
  | { k: "cleanup" }                             // runs on unwind, ends in `resume`
  | { k: "catch" };                              // catches a JS exception; first param is the exception value

type Symbol_ = { mangled: string };              // Itanium (D23, D36); printed verbatim
```

### 5.3 Instructions

Every instruction is `{ result: ValueId | null; span: Span; op: LOp }`.

```ts
type LOp =
  // constants
  | { op: "int"; bits: 1 | 8 | 16 | 32 | 64; v: bigint }
  | { op: "float"; bits: 32 | 64; raw: bigint }
  | { op: "valueConst"; raw: bigint }                          // an immediate JS value (not a cell)
  | { op: "staticCell"; cell: StaticCellId }                   // D150: a static cell in the image, named in LModule.staticCells (section 24.1)
  // integer and float arithmetic
  | { op: "iarith"; o: "add" | "sub" | "mul" | "sdiv" | "udiv" | "srem" | "urem" | "and" | "or" | "xor" | "shl" | "ashr" | "lshr"; a: ValueId; b: ValueId }
  | { op: "iarithOvf"; o: "sadd" | "ssub" | "smul"; a: ValueId; b: ValueId }     // → tuple [int, i1 overflow]
  | { op: "extract"; t: ValueId; index: number }                               // D48: element of a tuple
  | { op: "icmp"; o: "eq" | "ne" | "slt" | "sle" | "sgt" | "sge" | "ult" | "ule" | "ugt" | "uge"; a: ValueId; b: ValueId }
  | { op: "farith"; o: "add" | "sub" | "mul" | "div" | "rem" | "neg"; a: ValueId; b: ValueId | null }
  | { op: "fcmp"; o: "oeq" | "one" | "olt" | "ole" | "ogt" | "oge" | "ueq" | "une" | "uno"; a: ValueId; b: ValueId }
  | { op: "conv"; o: "zext" | "sext" | "trunc" | "sitofp" | "uitofp" | "fptosi" | "fpext" | "fptrunc" | "bitcast" | "toInt32" | "ptrToInt" | "intToPtr"; a: ValueId; to: LType }  // ptrToInt/intToPtr: raw <-> int 64, intrinsic modules only (D196)
  | { op: "select"; c: ValueId; a: ValueId; b: ValueId }      // c: int 1; a, b and the result: one type, never RC (D155)
  // tagged values
  | { op: "boxInt32"; a: ValueId } | { op: "boxF64"; a: ValueId } | { op: "boxBool"; a: ValueId }
  | { op: "boxRef"; a: ValueId }                               // ref → value; ownership moves (no count change)
  | { op: "unboxInt32"; a: ValueId } | { op: "unboxF64"; a: ValueId } | { op: "unboxBool"; a: ValueId }
  | { op: "unboxRef"; a: ValueId; kinds: CellKind[] }          // value → ref; operand must be proven a cell of these kinds
  | { op: "tagTest"; a: ValueId; test: "int32" | "double" | "number" | "cell" | "undefined" | "null" | "undefinedOrNull" | "bool" | "empty" }
  | { op: "kindTest"; a: ValueId; kinds: CellKind[] }          // a: ref
  // memory
  | { op: "loadField"; base: ValueId; layout: LayoutId; field: number }   // borrowed result if RC-typed
  | { op: "storeField"; base: ValueId; layout: LayoutId; field: number; val: ValueId }  // consumes val, releases the old field value
  | { op: "initField"; base: ValueId; layout: LayoutId; field: number; val: ValueId }   // consumes val; field known uninitialised (fresh allocation)
  | { op: "loadSlot"; obj: ValueId; slot: ValueId }            // dynamic slot index (IC path); borrowed result
  | { op: "storeSlot"; obj: ValueId; slot: ValueId; val: ValueId }
  | { op: "loadShape"; a: ValueId }                            // → raw (shapes are static or immortal, never counted)
  | { op: "loadRaw"; ptr: ValueId; offset: number; ty: LType } // intrinsic code only; RC-typed result is borrowed
  | { op: "storeRaw"; ptr: ValueId; offset: number; val: ValueId }         // intrinsic code only; does not consume; never RC (L16)
  | { op: "loadRawOwned"; ptr: ValueId; offset: number; ty: LType }    // D199, D167: intrinsic code only; loadRaw then retain: the memory keeps its count, the result is a new owned reference
  | { op: "storeRawOwned"; ptr: ValueId; offset: number; val: ValueId }  // D199, D167: intrinsic code only; consumes an RC value into memory that is not a cell; the memory now holds that count
  | { op: "icRead"; site: IcSiteId; entry: number; field: "shape" | "slot" | "holder" | "accessor" } // IC data (section 6)
  | { op: "clearField"; base: ValueId; layout: LayoutId; field: number }   // D71: store empty, release the old value
  | { op: "clearSlot"; obj: ValueId; slot: ValueId }
  // allocation and reference counts
  | { op: "alloc"; layout: LayoutId; shape: ValueId }           // → owned ref, every field uninitialised
  | { op: "allocVar"; layout: LayoutId; shape: ValueId; extra: ValueId } // variable-size tail (arrays, strings, envs)
  | { op: "allocStack"; layout: LayoutId }                     // → stack
  | { op: "retain"; a: ValueId }                               // a: value or ref; result: owned copy (same bits)
  | { op: "release"; a: ValueId }                              // consumes a; may free, recursively releasing children
  | { op: "releaseReuse"; a: ValueId; layout: LayoutId }       // consumes a; → raw: its memory if it was unique, else null
  | { op: "allocReuse"; mem: ValueId; layout: LayoutId; shape: ValueId }  // → owned ref, in `mem` if non-null
  // calls that cannot throw
  | { op: "callRuntimeNT"; fn: RuntimeFnId; args: ValueId[] }  // runtime function declared nounwind
  | { op: "intrinsic"; id: IntrinsicId; args: ValueId[] }      // machine intrinsics (D8) that do not throw
  // coroutines (used by generator and async runtime code, not by the coroutine itself)
  | { op: "coroResume"; h: ValueId } | { op: "coroDone"; h: ValueId } | { op: "coroPromise"; h: ValueId }
  // exceptions
  | { op: "exnValue"; e: ValueId };                            // exn → owned value (catch blocks only)
```

Multi-result ops return a `tuple` value that is read only through `extract` (D48); `iarithOvf` is the only one today.

Effects (LIR has no J: every call that may run JS is a terminator, section 5.4):

| Op | Result ownership | T | A | R | W |
|---|---|---|---|---|---|
| int, float, valueConst, iarith, iarithOvf, extract, icmp, farith, fcmp, conv, select, tagTest, kindTest, box\*, unbox\* | unowned, or moves ownership (boxRef, unboxRef) | | | | |
| staticCell | borrowed (static) | | | | |
| loadField, loadSlot, loadRaw | borrowed from base | | | x | |
| storeField, storeSlot | | | | x | x (may free the old value) |
| initField, storeRaw | | | | | x |
| loadRawOwned | owned: `loadRaw` then `retain` (D167); the memory keeps its count | | | x | x (count) |
| storeRawOwned | consumes `val` into the memory | | | | x |
| loadShape, icRead | unowned | | | x | |
| clearField, clearSlot | | | | | x (may free the old value) |
| alloc, allocVar, allocReuse | owned | | x | | |
| allocStack | unowned (stack) | | | | |
| retain | owned | | | | x (count) |
| release, releaseReuse | consumes | | | | x (may free) |
| callRuntimeNT, intrinsic | per declaration | | per declaration | per declaration | per declaration |
| coroResume | | | x | x | x |
| coroDone, coroPromise | unowned | | | x | |
| exnValue | owned | | | | |

A note on `release`: dropping the last reference frees the cell and releases its children, which can cascade, but never calls JS. FinalizationRegistry callbacks are queued as jobs by the runtime; they run later from the event loop.

### 5.4 Terminators, control flow and exception edges

```ts
type Callee =
  | { k: "func"; func: FuncId }                       // known LIR function (direct call)
  | { k: "runtime"; fn: RuntimeFnId }                 // runtime function that may throw
  | { k: "jsGeneric"; closure: ValueId }              // call through the closure's generic entry (section 9.3)
  | { k: "external"; sym: Symbol_ };                  // napi_* or C++ symbol (D9, D24)

type LTerm =
  | { t: "jump"; edge: LEdge }
  | { t: "branch"; cond: ValueId; then: LEdge; else: LEdge; weight: "none" | "thenCold" | "elseCold" }
  | { t: "switchInt"; on: ValueId; cases: { v: bigint; edge: LEdge }[]; dflt: LEdge }
  | { t: "invoke"; callee: Callee; args: ValueId[]; normal: LEdge; unwind: BlockId | null }   // section 21.8 (D99)
  | { t: "tailCall"; callee: Callee; args: ValueId[] }                  // musttail (section 13.4)
  | { t: "return"; v: ValueId | null }
  | { t: "throw"; v: ValueId; unwind: BlockId | null }                  // consumes v
  | { t: "resume"; e: ValueId }                                         // cleanup blocks: continue unwinding
  | { t: "catchRet"; edge: LEdge }                                       // leave a catch block to normal code
  | { t: "suspend"; final: boolean; resume: BlockId; destroy: BlockId } // coroutines (section 12)
  | { t: "trap"; reason: "unreachable" | "internal" };

type LEdge = ArgJoin<LType>["edge"];
```

Rules:

- Every call that may throw or run JS is an `invoke` terminator. `unwind: null` means the exception leaves the function. The normal successor receives the result as its first block parameter, followed by the edge's own args (section 21.8, D99).
- `unwind` names a `cleanup` or `catch` block. A cleanup block takes one param of type `exn`, releases what the unwinding path owns, and ends in `resume` with that `exn`, or jumps to another cleanup or catch block on the same unwind path. A catch block takes one `exn` param, calls `exnValue` to own the thrown JS value, and leaves with `catchRet` to normal code.
- `throw` and calls that throw consume their owned arguments on both the normal and the exceptional exit, so an unwind edge carries exactly the owned set from before the call minus the consumed arguments.
- Guards are not instructions: a guard is a `branch` whose cold side is the deopt sequence lowered from HIR's `deopt` (section 9.7): ordinary calls to twins, then `return` or unwind. LIR has no deopt terminator and no frame states.

These rules are what let one LIR map to both Itanium landing pads and Windows funclets (section 13.3): cleanups and catches are separate blocks with single entries, a catch is left only through `catchRet`, and a cleanup only through `resume` or an unwind-edge jump.

### 5.5 Functions, closures, environments and coroutines in LIR

- A JS function becomes several LIR functions: the direct entry, the generic entry, the generic twin if it has deopt sites (D85), and (for generators and async functions) the coroutine body. Section 9.3 gives the conventions.
- A closure is a cell of kind `function` with layout `{ header, code: raw, env: [captures...] }`; its shape says how many captures it has and whether each is a value or a box.
- A box is a cell of kind `box` with one `value` field. An environment record is a cell of kind `env` with `n` value fields and an optional parent `ref`.
- Strings (D12) are cells of kind `stringFlat8` (Latin-1), `stringFlat16` (UTF-16) or `stringRope` (left, right, length, depth). Code that reads characters calls the runtime's flatten first; `stringConcat` lowers to `rt_concat`, which decides between copying and making a rope. The IR sees only the three kinds and their length field.
- A coroutine function has kind `coroutine`; its frame is never visible in LIR. Values live across `suspend` are ordinary SSA values; LLVM places them in the frame and the LLVM fork emits the frame map (section 12).

### 5.6 Deoptimisation in LIR

LIR has no frame states. HIR's `deopt` terminator is lowered to plain LIR code (section 9.7), which the verifier, Perceus and the balance rule treat like any other code.

### 5.7 Invariants and verifier rules (LIR)

| # | Rule |
|---|---|
| L1 | Every `ValueId` is defined once; ids are dense, ascending in block order, params first. |
| L2 | Every use is dominated by its definition; block params dominate their block; edge args are uses at the end of the predecessor. |
| L3 | Every edge passes exactly as many args as the target has params, each a subtype of the param type. |
| L3a | (D48) A `tuple` value is used only by `extract` with an index in range; it is never an edge arg, call arg, frame-state slot or return value. |
| L4 | An `int` constant, and a `switchInt` case on an `int n`, fits its width: 0 or 1 for `int 1` (D197), the signed range −2ⁿ⁻¹ … 2ⁿ⁻¹ − 1 for `int 8` and up (D166), so each value has one encoding. Operand and result types per the op table; `boxRef`/`unboxRef` change type, never count. An RC-typed `select` is a type error (lowering uses a branch with an owned block parameter), and no `intrinsic` has an RC result (D155). |
| L5 | `unboxRef`, `unboxInt32`, `unboxF64`, `unboxBool`, `loadField` on a `value` are dominated by a `tagTest`/`kindTest` branch that proves the operand's tag and kind on every path (the "proven tag" dataflow), or the operand's type already proves it. |
| L6 | A value of type `stack` is never stored (`storeField`, `storeSlot`, `initField`, `storeRaw`), returned, passed to an owned parameter, passed to `jsGeneric` or `external` callees, captured, or live across `suspend`. |
| L7 | Block kinds: `cleanup` and `catch` blocks are reached only by unwind edges (from `invoke.unwind`, `throw.unwind`) or by jumps from other cleanup blocks; their first param is `exn`; cleanup ends in `resume` or a jump to a cleanup/catch; catch leaves only by `catchRet`; normal blocks never contain `exnValue`. |
| L8 | A cleanup or catch block, and everything reachable from it before `resume`/`catchRet`, contains no `suspend` and no `tailCall`. |
| L9 | `suspend` appears only in `coroutine` functions. |
| L10 | (D97) `tailCall`'s callee is a generic entry and the caller is a JS entry (both `tailcc`; prototypes may differ), all its RC arguments are owned, and the caller owns nothing else at that point. |
| L11 | `loadRaw`, `storeRaw`, `loadRawOwned`, `storeRawOwned`, `raw`-typed arithmetic and `intrinsic` appear only in functions compiled from intrinsic-using modules. `raw`-typed arithmetic means a `conv` to or from `raw` (D162), which is `ptrToInt` or `intToPtr` (D196); `bitcast` never takes or makes `raw`. |
| L12 | (D75, D85) A `twin` function is called only from cold blocks lowered from HIR `deopt`. Its params are the resume id (`int 32`) and the union of the live values of its used resume points (`LModule.resumePoints`), in `ValueId` order, all owned. Slots that the resume point does not use get `undefined` (RC types) or `0` (machine types). |
| L13 | Refcount balance (section 10.4) holds. This rule runs only after Perceus; LIR-pre is checked with the other rules. |
| L14 | (D99, section 21.14) A `float` constant whose bits are a NaN is the canonical quiet NaN of its width (`0x7FF8000000000000` for `f64`, `0x7FC00000` for `f32`). |
| L15 | (D104) No interior pointers in tracked address spaces: every `value` and `ref` holds a cell's start address or an immediate. Producers of RC types are only: function and block params, `alloc`, `allocVar`, `allocReuse`, `staticCell`, `valueConst`, `retain`, `box*`/`unboxRef`, RC-typed `loadField`/`loadSlot`/`loadRaw` (which read stored references), `loadRawOwned` (D199), call results, and `exnValue`. Tuple elements are never RC types (5.1, D262). No op turns a `raw` or integer into a `ref` or `value`; addresses inside cells (element storage, slot arrays) are always `raw`. |
| L16 | (D90, D199) References enter and leave the heap, meaning cells (19.1), only through the barriered stores (`initField`, `storeField`, `storeSlot`, `storeElem` on RC-typed elements (D280), `clearField`, `clearSlot`); `storeRaw` never stores an RC-typed value. `loadRawOwned` and `storeRawOwned` (intrinsic modules only) load and store a counted reference in memory that is not a cell. `loadRawOwned` is `loadRaw` then `retain` (D167): the memory keeps its own count and the result is a new owned reference, so two loads from one address make two counts, never two owners of one. `storeRawOwned` consumes its value into the memory. For both, the address not being inside a cell is a precondition no verifier checks, and it rests on the runtime's code. |
| L17 | (D150) `LModule.staticCells` is well formed (section 24.1): one `string` cell per distinct string, every `ShapeId`, `RuntimeFnId` and `StaticCellId` names an existing entry, the cells a template object names are `string` cells, and `immediate` slots hold a valid D30 value: a canonical double, an int32, `null`, `undefined`, `true` or `false` (not `empty` or `deleted`; SC1 may allow `empty` holes). Checked once per module; diagnostics name the table index. A `staticCell` op names an existing entry (L4). |
| L18 | (D128) Every `StringId` in the LIR tables is in the global string table passed beside the module: a `SourceFile`'s `path`, `package` and `version`; a shape's builtin prototype name, its string property keys and its origin's type name, transition key or builtin name; an IC site's string key; a `string` static cell's string; a runtime function's name. Checked once per module; diagnostics name the table and index. |

### 5.8 Text form (LIR)

Same conventions as HIR. Blocks print their parameters with types, `bN(%p: ty, …): kind`; `int` and `float` widths print short as `i32` or `f64` (D156); signatures print each parameter's ownership convention, because the balance check reads them. The invoke result is the normal block's first parameter (section 21.8).

This example is generated by the printer and checked by the IR test suite (D156).

```tsnc-lir
lir
strings [
  s"app.ts",
  s"app",
  s"1.0.0"
]
files [
  (id=file0 path=s"app.ts" importsIntrinsics=false package=s"app" version=s"1.0.0")
]
shapes []
icSites []
layouts []
staticCells []
runtimeFns []
externals []
resumePoints [
  (func=fn0 resume=r0 live=[(v=%0 ty=value)])
]

func fn0 name=(mangled="_ZN3app3fibEd") linkage=internal sig=(params=[(ty=value conv=borrowed)] ret=(ty=value conv=owned)) kind=jsEntry(generic=false) span=@0:0..90 {
b0(%0: value): normal
  %1 = tagTest %0, int32 @0:10..11
  branch %1, b1(), b2(), elseCold
b1(): normal
  %2 = unboxInt32 %0 @0:10..11
  %3 = int i32, 2 @0:14..15
  %4 = icmp slt, %2, %3 @0:10..15
  %5 = retain %0 @0:20..21
  return %5
b2(): normal
  %6 = retain %0 @0:10..11
  %7 = int i32, 0 @0:10..11
  invoke callee=func(func=fn1) args=[%7, %6] normal=b3() unwind=none
b3(%8: value): normal
  return %8
}

func fn1 name=(mangled="_ZN3app3fibEd.twin") linkage=internal sig=(params=[(ty=i32 conv=owned), (ty=value conv=owned)] ret=(ty=value conv=owned)) kind=twin(of=fn0) span=@0:0..90 {
b0(%0: i32, %1: value): normal
  return %1
}
```

---

## 6. Shapes and inline caches

Only what the IRs need: what a shape id and an IC site are, and which fields the generated code reads.

### 6.1 Shapes (D6)

```ts
type Shape = {
  id: ShapeId;
  kind: CellKind;
  proto: ProtoRef;                       // prototype is part of the shape (one shape per prototype)
  props: PropSlot[];                     // in insertion order
  inlineSlots: number;                   // value slots stored in the cell; the rest go to an out-of-line slot array
  extensible: boolean;
  dictionary: boolean;                   // true: props is empty and the object holds a hash table (megamorphic, deleted props)
  acyclic: boolean;                      // D4: no field of a cell with this shape can reach a cell (strings, bigints, symbols, array buffers)
  trace: TraceLayout;                    // which words of the cell are values or cell pointers
  origin: { k: "tsType"; typeName: StringId; span: Span } | { k: "literal"; span: Span } | { k: "transition"; from: ShapeId; key: StringId } | { k: "builtin"; name: StringId };
};

type PropSlot = { key: PropKey; slot: number; attrs: { writable: boolean; enumerable: boolean; configurable: boolean; accessor: boolean } };
type PropKey = { k: "string"; s: StringId } | { k: "symbol"; wk: WellKnownSymbol } | { k: "private"; name: PrivateNameId };
type ProtoRef = { k: "null" } | { k: "builtin"; name: StringId } | { k: "staticObject"; sym: Symbol_ } | { k: "dynamic" };
type TraceLayout = { words: ("value" | "ref" | "raw")[]; tail: "none" | "values" | "raw" };
```

- **Static shapes** are predicted by the frontend from TS types (`interface`, `class`, object literal types) and from object literals, and emitted into the image as immortal cells (`static` header bit). `ProtoRef.dynamic` shapes are created at run time only; static shapes never have it.
- **Run-time shapes** are created by transitions (adding a property, changing attributes, setting a prototype). The runtime keeps a transition table per shape, so the same sequence of additions from the same shape always yields the same shape, whether that shape is static or not. A static shape's transitions may lead to run-time shapes.
- HIR names shapes by `ShapeId` only in `guardShape`, `slotLoad`/`slotStore`, `shapeTransition` and `newObject.predicted`. LIR compares a cell's `shape` word with the static shape's symbol address.
- A prediction is a hint: `newObject { predicted }` allocates with that shape only when the object it builds will have exactly those properties in that order, which the frontend proves from the literal or constructor body; otherwise the prediction is used only for guards.

### 6.2 Inline caches as data

An IC site is a mutable record in the image's data section, one per property access site that is not fully speculated. Generated code reads it; only the runtime's miss handler writes it.

```ts
type IcSite = {
  id: IcSiteId;
  access: "get" | "set" | "has" | "call" | "construct" | "define" | "instanceof" | "iterator";
  key: PropKey | null;                   // null for keyed (computed) sites
  capacity: 4;                           // entries (D50)
  span: Span;
};

// layout in memory (runtime struct; LIR reads it with icRead)
// struct IcData { u32 state; u32 count; IcEntry entries[capacity]; }
// struct IcEntry { Shape* shape; u32 slot; u32 kind; Cell* holder; Cell* accessor; }
//   kind: own-inline | own-out-of-line | proto (holder) | getter/setter (accessor) | missing (undefined) | array-length | string-length
// state: uninitialised | monomorphic | polymorphic | megamorphic
```

The LIR for a get with an IC: load the object's shape; compare with `entries[0].shape` (then the others up to `count`); on a hit, load the slot (inline or out-of-line by `kind`) or call the accessor; on a miss, invoke the runtime `icGetMiss(site, obj)`, which updates the record and returns the value. IC entries are not future references (D71): an entry can only be used for an object that already has that shape, which keeps the shape alive by itself. So IC entries and shape transition tables hold weak references, cleared when the shape dies (D79). Each shape keeps a list of back-pointers to the IC entries and transition slots that name it, and freeing the shape clears them.

The IC is the fallback for sites that speculation does not cover; a site that speculation covers has a guard and a constant slot offset instead, and no IC record.

---

## 7. Lowering: TypeScript AST to HIR

The frontend reads the TS 6.0.3 AST (D1) directly, with the checker's types as hints, including TypeScript-only syntax, which it lowers itself exactly as tsc emits it (D57, section 7.5). It is one pass per function, producing HIR₀. It does no optimisation.

### 7.1 Scope analysis first

A pure pass over each source file computes, for every binding: its kind, whether it is captured, whether it is assigned after capture, whether it is named by a potential direct-eval site's contract, and whether a dynamic scope can shadow it. The result decides each binding's `home` (section 4.5):

| Condition | Home |
|---|---|
| script-level `var`/`function` in sloppy or strict scripts | global |
| script-level `let`/`const`/`class` | globalLexical (D222) |
| function declaration on a cycle of references among the function declarations of one body (D220) | box |
| module top-level binding that is exported or imported | env (module env) |
| in some eval contract as the frontend builds it (every name in scope at the site) | box (D58); section 8 step 5 narrows contracts (D72) and the boxes that no longer escape become SSA again |
| captured and assigned after capture, or a mapped parameter | box |
| captured, never assigned after capture | captured |
| otherwise | ssa |

### 7.2 Desugaring table

| Construct | HIR |
|---|---|
| `a + b` and other binary operators | `binary`; `&&`, `\|\|`, `??` are branches |
| `x++` | `toNumeric`, `inc`, assignment; result is the old numeric |
| `a?.b`, `a?.()` | `binary ===` against `undefined` and against `null`, a `branch` to the short-circuit result `undefined`, else the access |
| `o.x`, `o[k]` | `getProp` with `Key` name/index/symbol/value |
| assignment to `o.x` | `setProp` (strict from the function) |
| `delete o.x` | `deleteProp` |
| `typeof x` for an unresolvable global | `globalLoad { typeofContext: true }` then `unary typeof` |
| `let`/`const`/`class` declarations | home per 7.1; TDZ: box/env initialised with `empty`, each read that the scope analysis cannot prove initialised gets `checkInit` |
| function declarations | hoisted: `closure` at the start of the enclosing scope (Annex B block-function semantics in sloppy code: the extra var binding is assigned when the declaration is evaluated) |
| arrow functions | `closure`; captures `this`, `new.target`, `arguments`, home object |
| object literal | `newObject { predicted }`, then `defineProp` per member in source order; `...spread` is `copyDataProperties`; `__proto__:` is `setPrototype` |
| array literal | `newArray` with holes; `newArraySpread` when it has spread elements (D159) |
| template literal | `toString` of each substitution and `binary +` chain; tagged: `templateObject` then `call` |
| regexp literal | `regexp` |
| destructuring | `getProp`/iterator steps per ECMA-262 (array patterns use `getIterator`/`iterNext` and close the iterator on abrupt completion through a handler block that calls `iterCloseOnThrow`) |
| `for (const x of it)` | `getIterator`; loop: `iterNext`, `iterResultDone` branch, `iterResultValue`; `break`/`return` exits call `iterClose`; a handler block calls `iterCloseOnThrow` and rethrows |
| `for await (... of ...)` | same with `getIterator { async: true }` and an `await` after each `iterNext` and on close |
| `for (k in o)` | `forInStart`, loop on `forInNext` until `isEmpty` of its result (D158) |
| `switch` | strict-equality `binary ===` chain of branches in case order (`switch` terminator only when all cases are constants) |
| labelled `break`/`continue` | jumps |
| `try { } catch (e) { }` | try-body blocks have `handler` = catch entry; catch entry's param is `e` |
| `finally` | section 7.4 |
| `throw e` | `throw` |
| `function*` | `kind: generator`; `yield e` → `yield` terminator with three targets; `yield* e` → a loop over `iterNext`/`yield` that forwards `return` and `throw` per ECMA-262 |
| `async function` | `kind: async`; `await e` → `await` |
| `async function*` | `kind: generator, async: true`; both terminators |
| `class C extends B { ... }` | constructor `closure`, `classCreate`, methods/accessors via `defineProp` on the prototype or constructor, fields via a `classFieldInit` function called by the constructor, static blocks and static fields as code run after `classCreate`, private names as `PrivateNameId`s with brand checks through `privateHas`/`privateGet` |
| `super.x`, `super(...)` | `getSuper`/`setSuper` with `homeObject`; `superCall` |
| `new.target`, `import.meta` | `newTargetValue`, `importMeta` |
| `arguments` | `argumentsObject` (mapped or unmapped) once at function entry if referenced |
| rest params | `restArray` |
| default params | `branch` on `=== undefined` per parameter, in order, with TDZ for later parameters |
| `with (o) body` | `dynEnvNew { with, ToObject(o) }`; identifiers in `body` that `o` may shadow become `dyn*` ops |
| direct `eval(...)` | `maybeDirectEval` with the site's contract (section 15) |
| `import x from "m"` | an env slot of `m`'s module env; reads get `checkInit` until proven initialised |
| `export` | the binding lives in the module env |
| `import("m")` | `dynamicImport` |
| top-level `await` | the module function has `topLevelAwait: true` and is async |
| `debugger` | nothing |
| a CommonJS file (D221) | the top-level function is Node's wrapper body: `kind: normal` (strict by D147's rules), declared parameters `exports, require, module, __filename, __dirname`, its top-level declarations are function locals, and top-level `return` is an ordinary return; `require` is an ordinary parameter (loading other modules through it is U10) |
| calls in tail position (strict) | `tailCall` terminator |
| `import { f } from "tsnc:intrinsics"` + `f(...)` | `intrinsic` (D8) |

### 7.3 Hints

Each instruction that reads a value whose TS type is known gets `hint`. Hints come from the checker (`checker.getTypeAtLocation`) mapped to `HType`: `number` → `{int32, double}`, a `number` the checker proves integer-valued from literal types → `{int32}`, `string` → `{string}`, an interface or class type → `obj: shapes [predicted]` once U3 predicts shapes, and until then `obj: anyObject` with 4.1's `array` and `callable` facts where the TS type says so (D259), unions → joins, `any`/`unknown` → no hint. `{}`, `Object` and every object type that a primitive is assignable to (an interface whose members all exist on primitives) → every primitive kind plus `anyObject` (D224). Reads of `globalLexical` and `box` bindings carry the hint on their load and on its `checkInit`. D28's own inference (section 8) adds hints where TS has none.

### 7.4 `finally` and completion records

A `finally` block is entered with two block parameters that together are the completion record of the protected region:

| Param | Type | Meaning |
|---|---|---|
| tag | `machine i32` | `0` normal, `1` return, `2` throw, `3 + i` the i-th `break`/`continue` target that crosses this `finally` |
| payload | `value` | the return value or the exception; `undefined` otherwise |

Every exit from the protected region jumps to the `finally` entry with its tag and payload (a throw arrives through the handler, which jumps with tag 2). After the `finally` body, a `switch` on the tag dispatches: fall through, return the payload (or enter the next enclosing `finally` with tag 1), rethrow the payload, or jump to the target. If the `finally` body itself completes abruptly, that exit simply does not go through the dispatch, which is exactly ECMA-262's rule that the new completion replaces the old one. The `machine i32` tag is the one place non-intrinsic code uses a machine type; H13 allows it for values whose only uses are `switch` terminators.

### 7.5 TypeScript-only constructs (D57)

tsnc lowers these itself, to the same JS semantics tsc's emit has, with hints kept on every node. "Exactly as tsc" is relative to the project's tsconfig (D69): the options that change tsc's emit change ours the same way (D83).

| Construct | HIR, matching tsc's emit |
|---|---|
| `enum E { A, B = "x" }` | a `newObject` with numeric members and the reverse mapping (`E[E.A] = "A"`) for numeric members, string members without it; declaration merging adds to the same object |
| `const enum` | uses are constants (no object), as tsc inlines them; with `preserveConstEnums` the object is also built |
| `declare enum`, `declare` anything | nothing |
| `namespace N { ... }` | a function run once that receives `N`'s object (created or merged), with exported members as its properties, as tsc's IIFE does; nested and merged namespaces the same |
| parameter properties | `setProp` (or `defineProp` under `useDefineForClassFields`) of each one at the start of the constructor, after `super(...)` in derived classes |
| legacy decorators (`experimentalDecorators`) | the class and members are built first, then decorators run in tsc's order through the same steps as tsc's `__decorate` helper (property descriptors, return-value replacement); `emitDecoratorMetadata` adds the `design:type`, `design:paramtypes`, `design:returntype` metadata calls tsc emits |
| `import x = require("m")`, `export =` | CommonJS `require` and `module.exports` as tsc emits for the module kind |
| `import x = N.y` | a binding to the property read, as tsc emits |
| type-only imports and exports, `as`, `satisfies`, `!`, type annotations | nothing (the hints keep the types) |
| `abstract` members, overload signatures, `declare` fields | nothing (with `useDefineForClassFields`, `declare` fields still emit nothing) |

---

## 8. HIR passes and where each analysis runs

The order (all on HIR, each a pure function, verifier after each):

1. **Frontend output HIR₀** is saved: it is the generic twin's source and holds the resume points.
2. **Inlining** of small known callees (`callKnown` after closure analysis), composing frame states through `outer`.
3. **Type inference (D28)**: a forward dataflow over HIR types plus hints; produces hints for instructions that have none (for example `let i = 0; i++` in a loop). It never writes types.
4. **Invalidation sets (D55)**: the whole-program analysis of section 11.4, recomputed whenever a pass needs it.
5. **Eval narrowing (D59, D72)**: the string analysis inside type inference bounds each eval argument (section 15.6). A site whose parse is determined is replaced by the parsed code compiled ahead of time, behind the check that `eval` is the real eval; a bounded site's contract shrinks to what its possible inputs can name; an unbounded site keeps every name in scope.
6. **Speculation (D7)**: for each instruction with a hint, if the speculated form is cheaper, insert the guard (with the frame state of the latest resume point) and replace the generic op with the typed op. Guards on loop-invariant values are placed in the loop preheader, with the state of the latest resume point before the loop (section 4.6).
7. **Redundancy elimination**: global value numbering over pure ops and guards (a guard dominated by an equal or stronger guard on the same value is removed), load forwarding for `slotLoad`/`boxLoad`/`envLoad` across instructions without matching W.
8. **Escape analysis (D3)**: flow-sensitive, per function after inlining. An allocation (`newObject`, `newArray`, `newArraySpread`, `closure`, `boxNew`, `envNew`, `argumentsObject`, `restArray`) that does not escape is either scalar-replaced (its fields become SSA values; frame states get `virtual` slots) or marked for stack allocation (LIR `allocStack`). Escaping means: stored into the heap, passed to an unknown callee or a non-borrowed parameter, returned, captured, thrown, live across `yield`/`await`, or named by an eval contract. A box that step 5 removed from every contract usually stops escaping here and is scalar-replaced, which makes its binding SSA again.
9. **Future-read analysis and kills (D71, D73)**: section 16; places `kill` instructions.
10. **Dead code elimination** is part of every pass that makes code dead (H16), not a separate pass.

Perceus, borrow inference and the balance check run on LIR (section 10), because refcounts only exist there.

---

## 9. Lowering: HIR to LIR

A pure function per HIR function. Each HIR op becomes a fixed LIR sequence; the sequences below are the complete set of patterns.

### 9.1 Generic ops

Generic ops (`binary`, `getProp`, `call`, `toNumber`, `dyn*`, `getIterator`, ...) become an `invoke` of a runtime function with the same name (`rt_add`, `rt_getProp`, ...), arguments borrowed, result owned. Runtime functions are TS code in `packages/runtime` compiled by tsnc (D8). Generic `getProp`/`setProp`/`call` sites with an IC record lower to the inline IC sequence of section 6.2 with the runtime call on the miss path.

Fields that are not values are passed in field order: a property name, and the name of `globalLoad`/`globalStore`, as the `staticCell` of its `string` cell; an index key as the `valueConst` of that number (section 3.1: int32 below 2³¹, a double from there up); a boolean (`strict`, `typeofContext`) as an `int 1`. `call` passes the D61 generic register convention: callee, `this`, `argc`, `a₀`…`a₃` (undefined when absent) and `rest`.

The call is an `invoke` exactly when the runtime function's declaration says it may throw or run JS, and `callRuntimeNT` otherwise (section 21.3). The `invoke`'s normal block takes the result as its first parameter (section 21.8). For `unary` and `binary` the operator picks the function:

| Operator | Runtime function |
|---|---|
| `+ - * / % **` | `rt_add rt_sub rt_mul rt_div rt_mod rt_pow` |
| `<< >> >>>` | `rt_shl rt_sar rt_shr` |
| `& \| ^` | `rt_and rt_or rt_xor` |
| `== != === !==` | `rt_looseEq rt_looseNe rt_strictEq rt_strictNe` |
| `< <= > >=`, `instanceof` | `rt_lt rt_le rt_gt rt_ge`, `rt_instanceof` |
| unary `neg plus bitnot not typeof` | `rt_neg rt_plus rt_bitnot rt_not rt_typeof` |

Pure HIR₀ ops that are not JS operations:

| HIR | LIR |
|---|---|
| `undefined`, `null`, `bool`, `empty` | `valueConst` with the section 3.1 immediate |
| `number` | `valueConst` with the section 3.1 encoding of the number |
| `string s` | `staticCell` of the module's one `string` cell for `s` (D150, L17) |
| `machineInt m v` | `int` of `m`'s width |
| `isEmpty v` (D158) | `tagTest v empty`, then `boxBool` |
| `intrinsic` with an `llvm` lowering | LIR `intrinsic` |
| `intrinsic` with a `runtime` lowering (D169) | a call of that runtime function, as for a generic op |
| `intrinsic` with a `lop` lowering (D164) | the template's LIR op, each argument index replaced by that operand of the call; an unbox row (`unboxInt32`, `unboxF64`, `unboxBool`, `unboxRef`) is not yet implemented (D126) until a branch can give it the tag proof L5 needs |
| `intrinsic` with a `c` lowering (D168) | `invoke` of the `External` named by the C symbol (one row per symbol, parameters borrowed, `mayThrow` from the row's effects); the normal block takes the result; a `never` row's block ends in `trap` |
| `unreachable` | `trap unreachable` |

### 9.2 Speculated ops

| HIR | LIR |
|---|---|
| `guardKind v {int32}` | `tagTest v int32`; `branch` to a cold `deopt` block; then `unboxInt32` |
| `guardKind v {double}` / `{int32,double}` | `tagTest number` + `unboxF64` (int32 converts) |
| `guardShape v [s]` | `tagTest cell`, `unboxRef`, `loadShape`, `icmp eq` with `staticCell s`'s address; cold `deopt` |
| `guardAssumption a` | a direct check of the fact (section 11.4): load the holder's shape word or the global's slot and compare with the static value; cold `deopt` |
| `kill` | `clearField`/`clearSlot` on the location (globals: the global object's slot) |
| `i32 add a b state` | `iarithOvf sadd`, `extract` 0 and 1; overflow → cold `deopt` |
| `f64 o a b` | `farith` |
| `slotLoad o s k` | `loadField` of slot `k` (inline) or `loadField` of the slot array, then `loadField` of its element |
| `slotStore`, `shapeTransition` | `storeField`; transition also stores the new shape word (and grows the slot array when the new shape needs it: a runtime call) |
| `elemLoad` | bounds check (cold `deopt`), hole check per kind, `loadField` from the element storage |
| `callKnown f` | `invoke` of `f`'s direct entry |
| `materialize` | `alloc` + `initField`s, placed only on the deopt path |

### 9.3 Functions, closures and calling conventions (D61)

Each JS function `f` becomes:

| LIR function | Signature | Used by |
|---|---|---|
| `f.direct` | `(closure: ref borrowed, this: value, p₀ … pₙ₋₁: value or unboxed per speculation) → value` | `callKnown` with a matching argument count |
| `f.generic` | `(closure: ref borrowed, this: value owned, newTarget: value owned, argc: i32, a₀ a₁ a₂ a₃: value owned, rest: value owned) → value` (D249) | every call through a closure; adapts to `f.direct` (fills missing params with undefined, builds `arguments`/rest from the extra args) |
| `f.twin` | `(resume: i32, s₀ … sₘ₋₁: owned) → value`, where the sᵢ are the union of the live values of the resume points that deopt sites use (D85) | deopt sequences only (section 9.7) |
| `f.coro` | coroutine body (generators, async) | the generator/async runtime |

The closure's `code` field points at `f.generic`. Parameter conventions in `f.direct` come from borrow inference (section 10.2); `f.generic`'s conventions are fixed (D249): `this`, `newTarget`, `a₀..a₃` and `rest` are owned, and the generic entry releases what it does not pass on; `rest` is owned and is `undefined` when `argc ≤ 4`, otherwise an internal array cell holding arguments 4 and up. JS-level tail calls go through `tailCall` to `f.generic`, all owned (section 13.4).

### 9.4 Variables and closures

| HIR | LIR |
|---|---|
| `boxNew v` | `alloc box`, `initField 0 v` |
| `boxLoad b` / `boxStore b v` | `loadField 0` / `storeField 0` |
| `envNew L p` / `envLoad` / `envStore` | `allocVar env` + `initField`s / `loadField` / `storeField` |
| `closure f caps` | `alloc function` with `f`'s shape, `initField code = f.generic`, `initField` per capture |
| capture parameters in `f` | `loadField` of the closure's capture fields in `f.direct`'s entry block (borrowed from the closure) |
| `checkInit v` | `tagTest v empty`, cold branch to `invoke rt_throwTdz(name)` |

### 9.5 Exceptions

| HIR | LIR |
|---|---|
| block with `handler: h` | every `invoke`/`throw` in it gets `unwind` = a new cleanup block that releases what the path owns (filled by Perceus), then jumps to `h'`, the catch block made from `h` |
| handler block `h` (param `e`) | `catch` block: param `x: exn`, `exnValue x` → `e`; ends with `catchRet` to a normal block holding `h`'s body |
| `throw v` | `throw v unwind` |
| a `finally` handler | as a catch handler: it catches, sets completion tag 2, runs the `finally` body, and rethrows by `throw` |

### 9.6 Generators and async functions

A generator `g` lowers to `g.coro`, an LLVM switch-resumed coroutine (D11). The generator object is a `generator` cell holding the coroutine handle and a promise area (section 12.1). A HIR `yield v next ret thr` becomes: store `v` and the state into the promise area, `suspend { resume: r, destroy: d }`; block `r` reads the resume mode (`next`, `return`, `throw`) and the resume value from the promise area and `switchInt`s to the lowered `next`/`ret`/`thr` blocks; block `d` is the destroy path (section 12.3). `await` is the same with two modes. The generator runtime (`%GeneratorPrototype%.next` and friends) writes the promise area and calls `coroResume`.

### 9.7 Deoptimisation (D75)

A HIR `deopt s` becomes a cold block of ordinary LIR. For the frames of `s`, innermost first:

1. Convert each slot to the type of the resume point's live value: `boxInt32`, `boxF64` or `boxBool` for unboxed values; `alloc` plus `initField` for virtual objects, in order; constants as `valueConst` or `staticCell`.
2. `invoke F.twin(K, slots…)` for that frame's function F and resume point K, with unused slots filled per L12. For an outer frame, the `callResult` slot is the inner call's result.
3. If the inner call throws and the outer frame's call was inside a `try` in HIR₀, the unwind edge calls the outer frame's resume entry at that handler's resume point, with the exception as its `caught` value. Otherwise the exception leaves the function.
4. `return` the outermost result.

Perceus treats these like any other calls (all params owned), so borrowed slots get a `retain` and the balance rule covers deoptimisation with no special case. LLVM sees normal calls, so it may inline anything (D75 replaces D56).

---

## 10. Ownership: Perceus, borrows, escape analysis, the balance rule

### 10.1 Where each analysis runs

| Analysis | IR | Input | Output |
|---|---|---|---|
| Escape analysis (D3) | HIRₛ, after inlining (section 8 step 6) | HIRₛ | scalar replacement, `virtual` frame-state slots, stack-allocation marks |
| Borrow inference (D3) | LIR-pre, per strongly connected component of the call graph, callees first | LIR-pre of a module | `conv` of every `direct` entry parameter |
| Perceus insertion (D3) | LIR-pre, per function | LIR-pre + conventions | LIR with `retain`, `release`, `releaseReuse`/`allocReuse` |
| Refcount-balance check (D2) | LIR, after Perceus | LIR | pass or a list of violations (a compiler bug) |
| Acyclic marking (D4) | shapes (section 6.1) | shape trace layouts | `acyclic` flag |
| Future-read analysis (D71, D73) | HIRₛ, whole program (section 16) | HIRₛ of all modules, contracts | `kill` instructions; Perceus then treats a heap location's last read like an SSA value's last use |

### 10.2 Borrow inference

As in Lean 4 and Perceus: start with every RC parameter of every `direct` entry borrowed, then mark a parameter owned if the function body (a) consumes it (stores it into the heap, returns it, passes it to an owned parameter, captures it, throws it), or (b) passes it in a `tailCall` to a parameter that is owned, or (c) receives an owned value for it at a `tailCall` site inside the same SCC (so tail calls never need a release after the call). Iterate to a fixed point per SCC. Generic entries, deopt entries, exported entries and runtime functions have fixed conventions (declared, not inferred).

### 10.3 Perceus insertion

For each function, given each RC value's origin (owned: allocation, call result, `retain`, `loadRawOwned` (D167, D199), owned param, block param, `exnValue`; borrowed: borrowed param, `loadField`/`loadSlot`/`loadRaw` result, `staticCell`):

- An owned value is released immediately after its last use on each path (including the start of a successor block where it is dead), or consumed by that last use if the use consumes.
- A borrowed value used in a consuming position is retained just before that use.
- A borrowed value from a load stays valid only until the next instruction that may write the field it came from or free its base: any `storeField`/`storeSlot`/`clearField`/`clearSlot`, `release` of the base's owner, any `invoke`, or any allocation (`alloc`, `allocVar`, `allocReuse`), since an allocation may trigger the tracing collector (D76, section 19.3). A borrowed load used after such an instruction is retained right after the load.
- Each unwind edge gets a cleanup block that releases the values owned at that edge and not consumed by the call.
- Reuse: a `release` of a unique cell followed (on the same path, with no intervening allocation of the same layout) by an `alloc` of the same layout becomes `releaseReuse` + `allocReuse`.

Stack-allocated objects (`allocStack`, type `stack`) are never counted; L6 guarantees they cannot escape.

### 10.4 The refcount-balance rule (D2)

The checker computes, for every program point, the multiset `Own` of RC values that the function currently owns. It is a pure forward pass over the blocks in reverse post-order; there is no fixed-point iteration, because the rule demands equality at joins.

Transfer, per instruction:

| Event | Effect on `Own` | Violation if |
|---|---|---|
| function entry | `Own` = owned params | |
| block entry with params | `Own` = (pred's `Own` after the edge) ∪ RC params | preds disagree (below) |
| result that the op table calls owned | add | |
| `retain a` | add the result | `a` is not owned and not a valid borrow |
| consuming operand `a` (`release`, `releaseReuse`, `storeField`/`storeSlot`/`initField`/`storeRawOwned` val, owned call arg, `throw`, `return`, edge arg to an RC block param, `boxRef`/`unboxRef`) | remove one `a` | `a` ∉ `Own` |
| borrowing operand `a` | none | `a` is neither in `Own` nor a valid borrow |
| `boxRef`/`unboxRef` | remove operand, add result | operand ∉ `Own` and operand not a valid borrow (then the result is a borrow with the same validity) |
| `invoke` normal edge | after consumed args are removed, add the result | |
| `invoke`/`throw` unwind edge | `Own` before the terminator minus its consumed args | |
| `return v` | remove `v` (owned result) | `Own` ≠ ∅ after removing `v` |
| `tailCall` | remove all args | `Own` ≠ ∅ afterwards |
| `suspend` | none (the frame keeps the values) | |
| `trap` | none | never (the process aborts; aborts are not exits for the census) |

A **valid borrow** at point p is: a borrowed parameter (valid everywhere); a `staticCell` (valid everywhere); or a value loaded from base b, where b is owned or a valid borrow at p, and no instruction on any path between the load and p may write the loaded field or free b (the same rule as 10.3).

At a join, every predecessor edge must yield the same multiset `Own` (after mapping edge args to block params). A block's `Own` from its first visited predecessor is the reference; any other predecessor (including loop back edges) that differs is a violation reported with both multisets.

The rule implies: every owned value is consumed exactly once on every path, nothing is consumed twice or after it is gone, and every exit (return, throw out of the function, tail call) leaves the function owning nothing. Exceptions are covered because every unwind edge is explicit in LIR.

---

## 11. Speculation and deoptimisation end to end

Decided:
- resume points after effects (D53);
- the compiled generic twin (D54);
- static invalidation sets with no run-time policy (D55);
- a cold deopt block that calls the twin's resume entry directly with the live values (D75).

There are no stack maps, no unwinder and no deopt bundles; D75 replaces D27 and D56. A deopt costs code size only, plus the work of the generic code that runs after it.

### 11.1 Representation through the pipeline

| Stage | Form |
|---|---|
| HIR₀ | resume points (section 4.6); hints |
| HIRₛ | guards and `deopt` with `FrameStateId`; frame states with `outer` chains and virtual objects; `assumes` lists and `guardAssumption` (D55) |
| LIR | cold blocks of ordinary code: boxing, materialisation, calls to resume entries, `return` (section 9.7) |
| LLVM IR | ordinary cold blocks with `!prof` weights and `cold` call sites; LLVM may inline anything, since a deopt in inlined code just produces the inlined call's result |
| object file | nothing extra: no stack-map section, no deopt descriptor table |

### 11.2 Frames (D53)

A frame state's frames, outermost first, are its `outer` chain. They are self-describing in HIR: each frame names its function and resume point. Lowering turns them into a chain of resume-entry calls, innermost first. When LLVM inlines a function that contains a deopt block, nothing needs composing: that block's calls produce the inlined call's result, which is exactly the generic continuation the caller expects.

### 11.3 What happens at a deoptimisation

1. A guard fails, and control enters its cold block.
2. The block builds each frame's live values and calls `F.twin(K, …)` for the innermost frame. This is a normal call, and the twin runs the rest of that function generically.
3. Each outer frame's resume entry is called with the inner result as its `callResult`. Exceptions follow section 9.7 step 3.
4. The speculated function returns the outermost result to its caller.
5. Nothing is counted, flagged or recompiled (D55). A site that deopts again takes the same path again.

**Generators and async functions (D86).** Speculation is allowed in coroutine bodies. Their twin is a coroutine too. A deopt in a suspended-and-resumed body calls the twin's ramp with the resume id, the live values and the generator object. The twin takes over the generator object: it stores its own coroutine handle in the object and frees the old frame without running the old frame's cleanups, since every owned value in it was passed to the twin. The deopt block then returns as the old resume function would.

### 11.4 Invalidation: static invalidation sets (D55)

An assumption is a fact about the heap that speculated code relies on beyond one guard:

```ts
type Assumption = { id: AssumptionId; fact: AssumedFact };
type AssumedFact =
  | { k: "holderShape"; holder: StaticObject; shape: ShapeId }   // a prototype or other static object keeps its shape
  | { k: "globalValue"; name: StringId; closureOf: FuncId }       // a global binding still holds a closure of this function
  | { k: "builtinIntact"; builtin: StringId }                     // e.g. %ArrayIteratorPrototype%.next is the original
  | { k: "varExtensionEmpty"; site: ContractId };                 // no eval has added a var (section 15.4)
type StaticObject = { k: "builtin"; name: StringId } | { k: "image"; sym: Symbol_ };
```

- **Invalidation set.** For each assumption, a whole-program analysis computes the set of instructions that can break it: writes that may alias the holder or the global (by points-to), `defineProp`/`deleteProp`/`setPrototype` on it, eval sites whose contract (D72) can reach it, and every call whose callees (transitively) contain one of these. The set is derived data; it is recomputed, never stored in the IR.
- **Checks.** A function whose instructions `assumes` the fact gets `guardAssumption` right after each instruction of the invalidation set in that function, and at its entry if a breaking instruction can run before the function is entered (H18). An assumption with an empty invalidation set needs no check at all. The check reads the fact itself (the holder's shape word, the global's slot); there are no epoch words.
- **No lazy deoptimisation.** A breaking instruction in another function does not touch frames below it; the relying frame checks when control comes back to it, because the call that led there is in its invalidation set. Every deoptimisation happens at a guard of the running function.

### 11.5 The generic twin (D85)

HIR₀ of every function that has at least one deopt site is compiled once more without speculation, as `f.twin`. Its entry block `switchInt`s on the resume id to one block per resume point that a deopt site uses, and that block receives the point's live values from the twin's parameters. The code after the resume points is shared. A function without deopt sites has no twin.

---

## 12. Coroutines, frame maps and the cycle collector

### 12.1 Generator and async objects

A `generator` cell holds: the coroutine handle (the frame pointer returned by the ramp), the generator state (suspendedStart, suspendedYield, executing, completed), and a promise area at a fixed offset inside the coroutine frame (LLVM's `llvm.coro.promise`) with: resume mode (`next`/`return`/`throw`), the resume value (owned), and the yielded value (owned). The cell's shape trace layout covers its own fields; the frame is traced through the frame map.

### 12.2 How the collector sees a frame

ORC's trial deletion (D4) needs, for every cell it scans, its outgoing references. For a generator cell suspended at suspend point `k`, the outgoing references are its own fields plus the frame's promise area plus the frame slots that hold RC values live at `k`. The LLVM fork emits a frame map giving, per coroutine and per suspend index, exactly those frame offsets (section 12.4). The collector:

- reads the frame's resume function pointer (offset 0, fixed by LLVM for switch lowering); null means completed: no frame edges;
- if the generator is executing (it is on the stack), adds no frame edges: under-reporting edges of a live object only keeps more objects alive, which is safe, and an executing generator is live anyway;
- otherwise looks up the frame map record by resume function address, reads the suspend index at the record's index offset, and visits the slots listed for that index.

### 12.3 Destroying a suspended coroutine

When a suspended generator's count drops to zero, the runtime calls `llvm.coro.destroy`. The destroy path is the `destroy` successor of each `suspend`, which Perceus fills with `release` of every value owned at that suspend point (rule: `suspend` keeps `Own`, so the destroy successor starts with the same `Own` and must end with it empty).

When the collector frees a garbage cycle that contains a generator, it uses the same rule as for every other cell (Nim ORC's collect-white step): it first marks every cell of the white set as being collected, then runs each white cell's ordinary release-children routine (for a generator, the destroy function), then frees the white cells' memory. A `release` whose count reaches zero on a cell marked as being collected does nothing in the slow path, so releases inside the white set never free twice, and releases of cells outside the white set behave normally. The frame map is used only for the trial-deletion scan; freeing never needs it.

### 12.4 The frame-map format (D29), proposed for upstream

Goal of the patch: an opt-in, frontend-agnostic way for CoroSplit's switch lowering to describe, per suspend point, which frame slots hold values of frontend-designated types. Useful to any GC or RC language with LLVM coroutines.

**How values are designated.** A function attribute on the pre-split coroutine names the tracked address spaces:

```llvm
define ptr @g(...) presplitcoroutine "coro-frame-map"="1" { ... }
```

Every spilled value whose type is a pointer in a listed address space (`ptr addrspace(1)`), or a vector or struct whose elements are, is recorded. tsnc therefore types RC values as `ptr addrspace(1)` in LLVM IR (section 13.1), declared non-integral with non-address bits in the datalayout (D63).

**What CoroFrame must record.** After frame layout (including slot overlap from alloca lifetime analysis), for each suspend index `k` the set of frame offsets that hold a tracked value live across suspend `k`. Allocas moved into the frame are recorded only if their allocated type is a tracked pointer or an aggregate of them; tsnc keeps no RC values in allocas across suspends (L6 and Perceus put them in SSA), so this case does not arise for us but is specified for other users.

**Section and encoding (D104).** One frame-map section per function:
- ELF: `llvm_coroframemaps`, a C identifier so the linker defines `__start_`/`__stop_` symbols (D62). It is writable, and carries `SHF_LINK_ORDER` pointing at the function's text section, so it is kept or dropped with the function.
- Mach-O: `__LLVM,__coroframemap`, marked no-dead-strip.
- COFF: `.crfmap`.

Addresses are zero-extended to 64 bits on 32-bit targets. Little-endian on little-endian targets, natural alignment, version 1:

```
Header {
  u8   Version = 1
  u8   Reserved = 0
  u16  Reserved = 0
  u32  NumCoroutines
}
CoroRecord[NumCoroutines] {
  u64  ResumeFnAddress        ; relocated address of the `.resume` clone (the key)
  u64  DestroyFnAddress
  u32  FrameSize
  u32  FrameAlign
  u32  IndexOffset            ; byte offset of the suspend index field
  u8   IndexSize              ; 1, 2 or 4 bytes
  u8   Reserved = 0
  u16  NumSuspends            ; index values 0..NumSuspends-1 as stored by the switch lowering
  u32  PromiseOffset          ; UINT32_MAX if no promise
  u32  Reserved = 0
  SuspendRecord[NumSuspends] {
    u16  NumSlots
    u16  Reserved = 0
    u32  SuspendId            ; from the optional "coro-suspend-id" bundle; UINT32_MAX if none (D104)
    Slot[NumSlots] {
      u32  Offset             ; byte offset from the frame start
      u16  AddrSpace          ; which tracked address space
      u16  Size               ; bytes (8 for a pointer)
    }
  }
  padding to 8 bytes
}
```

The final suspend's index is included with the slots live there (normally none). The record is keyed by the resume function because the switch ABI stores it at offset 0 of every frame and a completed coroutine stores null there (LLVM Coroutines doc). JIT users (ORC, D45) get the section through a JITLink plugin.

**What the fork needs, now that stack maps are gone (D75).** The fork no longer touches stack maps, statepoints or deopt. It needs exactly:
1. CoroSplit (switch ABI) records the frame map above, opted in by `"coro-frame-map"`;
2. the frame-map section is emitted under the per-format names above, with the C-identifier name on ELF (D62 now applies only to this section).

3. (D76, D104) each suspend record carries a frontend-assigned suspend id from an optional operand bundle `"coro-suspend-id"(i32 N)` on `llvm.coro.suspend` (`UINT32_MAX` when absent), so that tsnc's liveness tables can be found for a suspended frame. An operand bundle, unlike metadata, cannot be dropped by optimisation. A suspend that LLVM duplicates keeps its id.

Nothing else in it is ours.

**Tests for the patch:** `llvm/test/Transforms/Coroutines/` IR tests checking the recorded offsets after CoroSplit (FileCheck on a debug dump), a CodeGen test checking the emitted section on x86-64 ELF, Mach-O arm64 and COFF, and tests for slot overlap where one offset holds a tracked value at one suspend and an untracked value at another.

---

## 13. Lowering: LIR to LLVM IR

### 13.1 Types

| LIR | LLVM |
|---|---|
| `int n`, `float n` | `iN`, `float`/`double` |
| `value` | a pointer in tsnc's tracked address space, a number no backend in tsnc's target set uses (D63, D253; written `addrspace(1)` in this document's examples) (64-bit; immediates made with `inttoptr`) |
| `ref` | `ptr addrspace(1)` |
| `stack` | `ptr` (an `alloca`) |
| `raw` | `ptr` |
| `exn` | `ptr` (Itanium: the exception object from the landing pad) or `token` (funclets: the pad) |

### 13.2 Construct by construct

| Construct | LLVM 23 feature |
|---|---|
| tag tests, box/unbox | `ptrtoint`, integer ops, `inttoptr`; `!range` metadata on shape loads |
| `retain`/`release` | inline fast path (`static` bit test, add/sub on the rcword), cold call to `rt_free`/`rt_orcBuffer`; `release` of acyclic shapes skips ORC buffering |
| `loadRawOwned`, `storeRawOwned` | `loadRawOwned`: a `load` from the raw address followed by the `retain` fast path (D167); `storeRawOwned`: a plain `store`, the count moving with the value |
| fields | `getelementptr` + `load`/`store` with TBAA tags per layout field |
| IC reads | plain loads from a private global per site (`IcData`); the data changes at run time, so no `!invariant.load` |
| guards | `br` with `!prof` branch weights to a cold block; the deopt block's resume-entry calls are marked `cold` (D75) |
| `invoke` | `invoke` with a landing pad (Itanium) or a `catchswitch`/`cleanuppad` (funclets) |
| JS calls through closures | indirect `call`/`invoke` of `f.generic` with a fixed signature |
| `tailCall` | `musttail call` with `tailcc` on all JS entries (D61) |
| `suspend` | `@llvm.coro.save` + `@llvm.coro.suspend`, `switch i8` to resume/destroy/default (Coroutines doc, switched-resume lowering) |
| coroutine setup | `@llvm.coro.id` with a promise `alloca`, `@llvm.coro.alloc`/`coro.begin`, frame memory from `rt_coroAlloc`, `@llvm.coro.free`, `@llvm.coro.end` |
| `coroResume`/`coroDone`/`coroPromise` | `@llvm.coro.resume`, `@llvm.coro.done`, `@llvm.coro.promise` |
| frame maps | the forked CoroSplit with `"coro-frame-map"="1"` |
| intrinsics (D8) | the matching LLVM instruction or intrinsic per the intrinsic table; a `never` intrinsic is the call followed by LIR `trap`'s normal lowering, `@llvm.trap` + `unreachable` (D201) |
| `trap` | `@llvm.trap` + `unreachable` |

### 13.3 Exceptions (D10, D38, D64, D65)

Targets and their EH lowering:

| Targets | Model | Personality | C++ ABI of `tsm::Exception` |
|---|---|---|---|
| Linux, macOS, other ELF and Mach-O | landing pads | `__gxx_personality_v0` | Itanium |
| x86_64-w64-windows-gnu (D65) | landing pads, unwinding over SEH | `__gxx_personality_seh0` | Itanium |
| x86_64-pc-windows-msvc (D65) | funclets | `__CxxFrameHandler3` | MSVC |

D38's "Itanium C++ exception ABI" holds on every target except windows-msvc, where the C++ ABI is MSVC's; D83 reads D38 as "the target's C++ ABI".

**Landing-pad targets.** A JS throw is a C++ throw of `tsm::Exception` (holding the owned JS value) by the runtime function `rt_throw`. A LIR cleanup block becomes a `landingpad { ptr, i32 } cleanup` ending in `resume`. A catch block becomes a `landingpad` with two clauses, `catch ptr @_ZTIN3tsm9ExceptionE` and `catch ptr null` (catch-all, D64), then `__cxa_begin_catch`:
- selector = `tsm::Exception`: `exnValue` loads the JS value from it;
- otherwise (a foreign C++ exception, D64): `exnValue` returns a new `ForeignException` object (below).
`__cxa_end_catch` runs at `catchRet`.

**windows-msvc.** A cleanup block becomes a `cleanuppad` funclet ending in `cleanupret`; a catch block becomes a `catchswitch` with two `catchpad`s, one for the MSVC type descriptor of `tsm::Exception` and one catch-all, both left with `catchret`; every call inside a funclet carries the `"funclet"` operand bundle (LangRef). L7 and L8 are what make this mapping always possible.

**Foreign C++ exceptions (D64).** A JS `catch` receives an Error-like object whose `name` is the C++ type (demangled) and whose `message` is `what()` when the exception derives from `std::exception`, otherwise the empty string. The object holds a `std::exception_ptr` to the original. Throwing that object again (`throw e`, or a rethrow by a `finally`) rethrows the original C++ exception unchanged with `std::rethrow_exception`, so C++ code above sees its own type. This needs C++ in the runtime (`std::current_exception`, `std::exception`'s `what()`, demangling); it lives in libtsm's C++ part beside `tsm::Exception` (D83). The wrapper is a cell like any other, counted in the census, and dropping it releases the `exception_ptr`.

**Deopt inside handlers**: cleanup paths are generated code and are never speculated. A speculated catch body is normal code after `catchRet`, so its deopt blocks are ordinary calls.

### 13.4 Tail calls (D97)

ECMA-262 proper tail calls (strict mode) need unbounded tail recursion. Every JS entry (direct, generic, twin) uses the `tailcc` calling convention, and a `tailCall` becomes `musttail call tailcc`. LangRef 23: with `tailcc`, `musttail` does not require the prototypes to match, so a direct entry can tail-call any generic entry. Rule L10 makes the caller own nothing at the call, and borrow inference (10.2 c) makes the arguments owned, so no release runs after the call. The generic entry's parameters are owned (D249), so a JS-to-JS call in tail position (`return f(n - 1)`, or a call passing a fresh `undefined` as `this` and `newTarget`) passes owned values and is `musttail`; D239's pass-through rule applies to borrowed parameters, which only direct entries still have.

The tail call is guaranteed only on targets and in situations that LLVM supports (CodeGenerator doc, "Tail call optimization"):
- x86/x86-64, PowerPC, AArch64 and WebAssembly only;
- on x86-64 PIC code, only calls to module-local (hidden or protected) callees.

Where a target or a call cannot get it, there is no fallback: it goes to the user as a question (D97). Q19 and Q20 are the cases known now.

### 13.5 Sections at run time

The runtime reads three kinds of tsnc data from each loaded image: coroutine frame maps (`llvm_coroframemaps`, emitted by the LLVM fork), eval contracts (`tsnc_evalcontracts`) and liveness tables (`tsnc_liveness`, section 19.4). tsnc emits the last two itself as ordinary global arrays in sections with those names, so no fork is involved.

| Image kind | How the runtime finds them |
|---|---|
| Mach-O | `getsectiondata` per loaded image |
| PE/COFF | walk the mapped section table of each loaded module |
| ELF | `__start_`/`__stop_` symbols of the C-identifier section names (D62) |
| ORC JIT (D45) | a JITLink `ObjectLinkingLayer::Plugin` hands over the sections when an object is linked, and removes them when its resource tracker is removed |

Each linked image may hold several concatenated frame-map blobs (one per object file); each blob's length follows from its header counts.

### 13.6 Symbols

Itanium mangling with the package name as the namespace (D23, D36): `_ZN<len><package><len><module path parts>...<len><name>E<params>`. Internal LIR functions (`.direct`, `.generic`, `.deopt`, `.coro`) get a fixed suffix inside the name part so the C++-visible export (section 14.3) is the only symbol with the plain name. On ELF targets each package library's symbols get an ELF symbol version named after the package version, through the version script tsm passes to the linker (D68); this is a link step, and the IR carries only the package and version of each function's module, as `SourceFile.package` and `SourceFile.version` of the function's `span.file`. A static link of two versions of one package is a link error (D68). The exact grammar belongs to the C++ header generator, not to this document.

---

## 14. Intrinsics, Node-API and C++ exports

### 14.1 `tsnc:intrinsics` (D8)

The runtime (TS) imports typed intrinsics. Each intrinsic is one row of a table that the HIR, the LIR and the TS declaration file all derive from (D67). The table's source is a typed TypeScript module in `packages/intrinsics`, a `const` array of `IntrinsicDef` (D98).

```ts
// packages/intrinsics, module tsnc-intrinsics/def (D98, D163); the IR imports these types
type IntrinsicDef = {
  id: IntrinsicId;
  name: string;                                    // TS export name, e.g. "load64" (a plain string, D128)
  params: MachineOrJs[];                           // HIR operand types
  result: MachineOrJs | { k: "never" } | null;     // null: no result; never: does not return (D201)
  effects: { throws: boolean; allocates: boolean; reads: boolean; writes: boolean };
  lower:
    | { k: "lop"; template: LopTemplate }          // the LIR op it lowers to, with argument indices in place of values
    | { k: "llvm"; name: string }                  // an LLVM instruction or intrinsic
    | { k: "runtime"; name: string }               // a runtime function, resolved by name (D128)
    | { k: "c"; symbol: string };                  // a C function, named after its symbol (D201)
};
type MachineOrJs = { k: "machine"; m: MachineType } | { k: "js" } | { k: "ref"; kinds: CellKind[] };
```

`IntrinsicDef`, `MachineOrJs`, `MachineType` and `CellKind` are defined once, in `tsnc-intrinsics/def` (D163); the IR imports them. `LopTemplate` and the op enums it uses also live there. The IR reads only `params`, `result` and `effects`. In lowering, a `lop` row's call becomes its LIR op and a `runtime` or `c` row's call becomes a runtime or C call; only an `llvm` row stays a LIR `intrinsic` op, so no LIR `intrinsic` op has an RC result (D155). The template's op lists are checked at compile time to be contained in the LIR's (`IntrinsicListsAgree`, ir/intrinsicsAgree.ts), and each template op names an `LOp` variant with the same field names; the template's `LTypeTemplate` is contained in `LType`. The template `TagTest` leaves out `empty`: HIR tests for `empty` with `isEmpty` (D158), and no intrinsic does.

In TS the machine types are branded number/bigint types (`type i32 = number & { __i32: never }` and so on), so the runtime's source type-checks under tsc and still runs under Node for the bootstrap (D13): the Node build of `tsnc:intrinsics` is a TS module implementing each intrinsic on a simulated heap. The groups the IR needs: integer and float arithmetic at each width; raw loads and stores; pointer arithmetic; value tagging (box, unbox, tag tests); cell header and shape access; explicit `retain`/`release` for raw-pointer-held references; atomics (SharedArrayBuffer, D44); the unwinder interface (deopt); coroutine handle operations; C calls (libuv, ICU, OS glue).

Runtime code goes through the same pipeline, including Perceus for its JS values; raw pointers are untracked, and a reference held only through a raw pointer is retained and released explicitly with intrinsics.

### 14.2 Node-API (D9, D31)

`napi_*` functions are runtime functions with `exportC` linkage. `napi_value` is the `value` word. Under LTO the addon's bitcode calls them directly and LLVM inlines them; no IR construct is special. Handle scopes: creating a `napi_value` that the addon may hold retains it into the current scope's release list; closing the scope releases the list (D31). In LIR this is ordinary runtime code.

### 14.3 C++ exports (D24, D26, D36, D37)

Each exported function `f` gets a `cxxExport` LIR function with the C++ signature from D37:

| Hinted TS type | C++ parameter | LIR conversion in the thunk |
|---|---|---|
| `number` | `tsm::Number` (the boxed word) | none: it is already a `value` holding a number |
| `boolean` | `bool` | `boxBool` |
| `string` | `std::string_view` in, `tsm::String` out | runtime `rt_stringFromUtf8` (allocates); out: retain into the handle |
| arrays of primitives | `std::span<T>` in, `std::vector<T>` out | runtime copy into a new array / out of the array |
| typed arrays | `std::span<Elem>` | a typed array over the caller's memory is not allowed (no lifetime); the thunk copies into a new typed array |
| all-primitive interface | plain struct | `newObject` with the interface's static shape + `initField`s |
| other objects, callbacks, `tsm::Array<T>` | RAII handle | the handle's `value`, borrowed |
| string-literal union | `enum class` | `staticCell` of the literal per enumerator |
| `T \| undefined`, optional | `std::optional<T>` | conversion of `T` or `undefined` |
| discriminated union | `std::variant` | per alternative |
| other unions, `any`, `unknown` | `napi_value` | none |

The thunk calls `f.direct` with the converted values. No guard checks the arguments (D26): their types are exact by construction, so the guards that `f.direct` would have on its parameters are removed as proven facts. Inside `f`, JS semantics and guards are unchanged. A `tsm::Exception` thrown inside `f` leaves the thunk as a C++ exception (D38).

**Results (D66).** The result is converted to the hinted C++ type with no run-time check. The compiler must prove, on `f` specialised to the thunk's exact parameter types, that every value `f` can return has the hinted type; if it cannot, the export is a compile error naming the return that could not be proven. The proof is HIR type inference (D28) on the specialised body, whose types are facts. The diagnostic points at the return it could not prove and suggests a narrowing (`typeof r === "number"`) that the proof will then see (D77). A hint of `any` is satisfied by every result, so an `any` result is never an error; it crosses as `napi_value` (D77).

---

## 15. eval: contracts and the in-process JIT (D45, D46)

### 15.1 Sites

A potential direct-eval site is a call expression whose callee is the identifier `eval` (not a member expression, not parenthesised into a comma) and which does not resolve to a binding that is certainly not the global `eval` (a local `let eval`, a parameter named `eval` in strict code, and so on). Each site becomes `maybeDirectEval { callee, args, contract }`. At run time, if `callee` is the realm's `%eval%` and the first argument is a string, it is a direct eval against the contract; otherwise it is an ordinary call (ECMA-262 PerformEval's rules).

Indirect eval, `new Function` and the other dynamic function constructors (`%GeneratorFunction%`, `%AsyncFunction%`, `%AsyncGeneratorFunction%`) compile against the global scope only. Their sites are every call whose callee may be one of those built-ins (by points-to: `globalThis.eval`, `(0, eval)`, `f.constructor`, `Reflect.construct(Function, ...)`). For D71 they are eval sites with a global-only contract (section 16). Eval narrowing and ahead-of-time compilation apply to them exactly as to direct eval (D78).

### 15.2 The contract (D46)

```ts
type EvalContract = {
  id: ContractId;
  span: Span;
  strict: boolean;                           // eval code inherits strictness
  scopes: ContractScope[];                   // innermost first, up to and excluding the global scope
  thisSlot: number | "global";               // index into the site's frame array, or the global this
  newTargetSlot: number | "unavailable";     // "unavailable": `new.target` in the eval code is a SyntaxError
  homeObjectSlot: number | "unavailable";    // for super property access
  superCallAllowed: boolean;                 // direct eval inside a derived constructor
  argumentsAllowed: boolean;                 // false inside class field initialisers
  privateNames: { name: StringId; id: PrivateNameId; brandSlot: number }[];
  varTarget: { k: "varExtension"; slot: number }   // sloppy: `var` in eval code adds to the caller's var scope
           | { k: "global" }                        // sloppy, caller is global code
           | { k: "own" };                          // strict: eval code has its own var environment
};

type ContractScope = {
  kind: "block" | "function" | "catch" | "class" | "module" | "with" | "varExtension";
  bindings: ContractBinding[];               // in declaration order
  dynSlot: number | null;                    // for with / varExtension scopes: the dynEnv's frame slot
};

type ContractBinding = {
  name: StringId;
  kind: Binding["kind"];
  writable: boolean;                         // false for const, class inner name, callee name
  mayBeUninitialised: boolean;               // TDZ check needed on access
  slot: number;                              // index into the site's frame array: the binding's box or env
  envSlot: number | null;                    // non-null when slot holds an env record rather than a box
};
```

- **Only what the eval can access (D72).** The frontend builds each contract with every name in scope. Eval narrowing (section 8 step 5) shrinks it to the names the site's possible inputs can reference, using the same analysis that decides ahead-of-time compilation (D59, section 15.6). A site whose inputs cannot be bounded keeps every name in scope. A name left out of every contract is not kept alive by any eval and is freed at its last use (D71).
- **HIR**: `module.evalContracts[contract]`. The verifier (H14) checks that every binding named has home `box` or `env` and that the slots are consistent with the values the site passes.
- **LIR**: the site builds a frame array (`allocStack`, borrowed references to the boxes, envs, `this`, `new.target`, home object, dynamic scopes, private brands) and invokes `rt_maybeDirectEval(callee, source, contractSym, frame)`.
- **At run time**: the contract is static data in the image (`tsnc_evalContract` records with names as static string cells), so the JIT reads it without knowing the program's IR.

### 15.3 Where contracted locals live, and how writes flow back (D58)

Every binding that any contract names lives in a box (or in an env record if it already has one) for the whole activation of its scope. The eval code is compiled as an `evalCode` function whose free identifiers resolve, in scope order, against the contract; a resolved binding is a `box` binding of the eval function, reached through the frame array. Reads and writes from eval code are `boxLoad`/`boxStore` on the caller's box, so writes flow back with no extra step, and closures created by eval code capture the same box, so they stay live after eval returns.

### 15.4 What the optimiser may and may not do

| Around a `maybeDirectEval` site | Rule |
|---|---|
| Effects | R\*, W\*, J, T, A (it can run anything) |
| Box and env contents | no load forwarding or store sinking across the site for any contracted binding |
| Types | values loaded from contracted boxes after the site are `value`; any speculation on them needs new guards |
| Escape analysis | every box, env and dynamic scope in the frame array escapes; such boxes are never scalar-replaced or stack-allocated |
| Perceus | the frame array holds borrowed references; the eval code retains what it keeps |
| Frame states | contracted bindings appear in frame states as their box (a `value` slot holding the box), never as an unboxed copy |
| Inlining | a function containing a site may be inlined; its boxes are still allocated per activation |
| Dynamic scope | in sloppy code, every identifier reference after a site that the eval code could shadow with a `var` goes through `dynLookup` on the varExtension scope, with a `guardAssumption` fast path (the extension is still empty) whose invalidation set is exactly the sites that may add `var`s |

Bindings not named by any contract are unaffected, and so is every function that has no site and is not an enclosing function of one.

### 15.5 The JIT (D45)

1. `rt_maybeDirectEval` (or `rt_indirectEval`, `rt_newFunction`) parses the source with the TS 6.0.3 parser compiled into libtsm, builds HIR₀ against the contract (or the global scope), and runs the same pipeline as AOT, including the generic twin, Perceus and the balance check.
2. The LLVM module goes to an ORC `LLJIT` with JITLink, inside libtsm. Exception tables are registered with the EH-frame registration plugin on Itanium targets (Windows unwind registration: to prove on llvm-proof), frame maps and contracts with tsnc's own JITLink plugin (section 13.5).
3. The result is a `code` cell that owns the JIT resources; every closure created by the eval code holds a reference to it. When its count reaches zero, the runtime removes its ORC resource tracker, which frees the code and unregisters its sections. Code cells count in the census (D4).

Linking (D60): one ORC resource tracker per eval compilation; a cache keyed by (source, contract), where an entry lives as long as the eval'd string or the function containing the site, whichever lives longer (D79); the JIT'd code references libtsm's runtime symbols only and reaches program state only through the contract's frame array. Eval code has no TS types, so its speculation uses D28's inference only.

### 15.6 Ahead-of-time eval (D59)

An eval is compiled ahead of time whenever the compiler can work out what its argument parses to (D59). This covers direct eval, indirect eval and `new Function` (D78). Narrowing uses an SMT solver with string theory (D78), always under a deterministic resource budget, never a wall-clock timeout (D82). 

- The string facts that type inference has about the argument become SMT constraints: literals, concatenations, `String(x)` of values whose kinds are known, and refinements from guards (`/^[a-z0-9]+$/.test(s)`, `typeof`, comparisons).
- **Determined parse.** The compiler takes one model `s₀`, lexes and parses it, and builds a template from the result: the token sequence with each string, numeric, template or BigInt literal token turned into a hole. It then asks whether some argument value fails to match the template's regular expression. `unsat` means the parse is determined. The eval is then one AST whose holes become HIR values computed from the argument at run time, compiled ahead of time behind the check that the callee is the real `%eval%`. For `eval('"' + mystr + '"')` with `mystr` alphanumeric, the result is `mystr` itself.
- **Narrowed contract (D72).** For each binding `n` in scope, the compiler asks whether some argument value contains `n` as an identifier token. It asks once more whether some value contains an identifier outside the names in scope; a yes there puts "any global" in the contract. `sat` and `unknown` both put the name in the contract (D82).
- **Unknown.** Whenever the solver answers `unknown`, the eval is JIT-compiled at run time and the answer is read as "may be needed" (D82).

### 15.7 Size and start-up cost of carrying the compiler and LLVM

To be measured when there is something to measure (D45). The record will hold, per target, for a hello-world program and for tsnc itself:

| Measure | How | Value |
|---|---|---|
| libtsm size of the runtime alone | sum of the runtime's sections in the linker map, excluding the compiler, the TS parser and LLVM | not measured |
| libtsm size with tsnc, the TS parser and LLVM | file size; libLLVM counted separately when shared | not measured |
| process start-up time | wall and instructions retired from exec to `main`'s first statement, median of a fixed sample plan, idle machine (principle 11) | not measured |
| first direct-eval latency | from the call to the result, cold | not measured |
| resident memory after start-up | RSS | not measured |

---

## 16. Future references (D71, D72, D73)

### 16.1 The rule

A reference counts only while some code may still read it (D71). An object is reclaimed as soon as no code can access it again, even if it is still reachable, and that includes globals reachable through `globalThis`. This extends Perceus's drop at last use from SSA values to heap locations. It applies to the cycle collector too: a reference that will never be read does not make data live.

ECMA-262 allows this. Its liveness definition (section 9.10, "WeakRef-oblivious execution") lets an implementation collect any object whose identity no future execution observes. One thing is a future reference in the spec's terms: a target added to [[KeptAlive]] by `WeakRef.prototype.deref`, until the end of the job.

### 16.2 Heap locations

```ts
type AllocSiteRef =
  | { k: "inst"; func: FuncId; v: ValueId }        // an allocating HIR instruction
  | { k: "builtin"; name: StringId }               // %Array.prototype%, the global object, ...
  | { k: "foreign" };                              // created by native code or by JIT-compiled eval code

type HeapLoc =                                     // Module.heapLocs[HeapLocId]
  | { k: "prop"; site: AllocSiteRef; key: PropKey }
  | { k: "propAny"; site: AllocSiteRef }           // read by computed keys, enumeration, reflection, JSON, Proxy traps
  | { k: "elem"; site: AllocSiteRef }
  | { k: "box"; site: AllocSiteRef }
  | { k: "capture"; func: FuncId; index: number }
  | { k: "moduleEnv"; layout: EnvLayoutId; slot: number }
  | { k: "global"; name: StringId }
  | { k: "globalAny" };                            // any global, including ones created at run time
```

### 16.3 Future reads

For each program point p, the future-read set FR(p) is the set of heap locations that some execution continuing from p may read. It is a backward, interprocedural analysis over HIRₛ of the whole program, on top of points-to. The readers are:

| Reader | Reads |
|---|---|
| loads (`getProp`, `slotLoad`, `boxLoad`, `envLoad`, `elemLoad`, captures, `globalLoad`, ...) | the locations its operands may point to |
| ops with effect J | what their possible callees read |
| enumeration, reflection, `JSON.stringify`, `Object.assign`, spread, Proxy, computed keys | `propAny` of the objects reached |
| eval sites (D72, D73) | everything in the site's contract; an unbounded site reads every name in scope plus `globalAny` |
| native code (D9 addons, D24 hosts) | everything reachable from its arguments plus `globalAny`, narrowed by analysing the addon's bitcode for `napi_*` calls with constant names (D80); binary-only addons stay unnarrowed |
| frame states | their slots (a deopt path reads them) |

Continuations count: the caller's code after a return, pending jobs (promise reactions, timers, libuv callbacks), suspended generators and async functions, FinalizationRegistry callbacks, and exported entry points for as long as the host can call them (D39: until `tsm::Runtime` is destroyed).

### 16.4 Kills

When location L of object o is in FR just before point p and not just after it, and o is available at p as an SSA value, the pass inserts `kill` at p. The kill stores `empty` and releases the old value. That release is an ordinary `release` in LIR, so the balance rule (section 10.4) and the collector need nothing new. Globals are killed in the global object's slot. A location whose holder is not in hand at that point is left to the liveness-aware tracing collector (D76). H19 re-checks every kill.

### 16.5 Eval sites (D72, D73)

An eval site is one more possible future use of everything in its contract, and nothing else. A contract lists only what the site's possible inputs can name (D72, section 15.6). A binding or global named only by eval sites stays alive while one of those sites can still run, and is killed at its last use once none can (D73). Whether an eval site can still run is decided by the same SMT-backed analysis (D81). It is whole-program reachability over the call graph and continuations, with each path condition checked by the solver under the deterministic budget. `unknown` counts as reachable (D82). Indirect eval and `new Function` sites are eval sites whose contract is the global scope only (section 15.1).

### 16.6 The cycle collector, globals and the exit census

- **Cycle collector.** Dead references are cleared by kills, so ORC's trial deletion (D4) runs unchanged. A garbage cycle that was held only through killed locations has no outside count left and is collected. What kills cannot reach goes to the liveness-aware tracing collector (D76). Inline caches, shape transitions and the eval cache follow D79.
- **Globals.** The global object is a static cell in the image (D120, section 24), and each global is a location in it. `globalThis` enumeration and reflection read `propAny` of the global object, and unbounded eval sites read `globalAny`.
- **Census.** At exit no code can run, so nothing is live. The final collection and the zero-live-cells census (D4) are unchanged. The census cannot show that something was freed too late. Tests do that with the `liveCells()` intrinsic (D84).
- **Lifetimes that other decisions extend.** A value in a frame state is a future read until the next resume point, because the deopt block passes it to a resume entry (D75). Contract boxes (D58) live while their sites can run (D73, D81).

---

## 17. Review decisions by question

| Draft question | Decision |
|---|---|
| Q1 separate IRs | D47: separate types over a shared skeleton |
| Q2 joins, multi-result ops | D48: phis in HIR, block arguments in LIR; tuple type plus `extract` |
| Q3 immutability | D49: immutable IR with structural sharing |
| Q4 header, ICs | D50: two-word header, 4-entry ICs |
| Q5 HIR exception edges | D51: handler per block in HIR, invoke-style LIR |
| Q6 closures | D52: flat closures with boxes |
| Q7 frame states | D53: resume points after effects, self-describing frames |
| Q8 deopt target | D54: compiled generic twin |
| Q9 invalidation, repeated deopts | D55: static invalidation sets; no run-time counters, flags or policy |
| Q10 LLVM inlining | D56: deopt bundle on every call to a speculated function (replaced by D75) |
| Q11 TS-only syntax | D57: tsnc lowers it itself, exactly as tsc |
| Q12 contracted locals | D58: boxes; contracts as static data |
| Q13 constant eval | D59: ahead of time whenever the parse can be determined |
| Q14 eval linking | D60: tracker per compilation, (source, contract) cache, runtime symbols only |
| Q15 calling convention | D61: direct plus generic entry, 4 registers, `tailcc` |
| Q16 ELF sections | D62: C-identifier names from the LLVM fork |
| Q17 RC values in LLVM | D63: `ptr addrspace(1)`; -O2 quality and 32-bit targets to prove |
| Q18 foreign C++ exceptions | D64: catchable through an Error-like wrapper; rethrow rethrows the original |
| Q19 Windows | D65: both windows-msvc and windows-gnu |
| Q20 export results | D66: proven at compile time or a compile error |
| Q21 intrinsics | D67: one generated table |
| (new) | D71 to D73: future references, eval contracts and liveness (section 16) |

---

## 18. Answers to the conflicts (D74 to D84)

| Conflict | Decision |
|---|---|
| C1 D48's reading | D74: phis in HIR, block arguments in LIR, confirmed |
| C2 deopt cost | D75: cold deopt blocks call the twin's resume entry directly; no stack maps, unwinder or deopt bundles; replaces D27 and D56 |
| C3 D71 precision | D76: static kills plus a liveness-aware tracing collector |
| C4 unprovable export results | D77: compile error with a suggested narrowing; `any` results cross as `napi_value` |
| C5 eval narrowing scope | D78: an SMT solver, for direct eval, indirect eval and `new Function` |
| C6 weak caches | D79: eval-cache entry lives as long as the string or the containing function, whichever is longer; ICs and transitions weak, cleared when a shape dies |
| C7 native readers | D80: addon bitcode analysed |
| C8 eval-site reachability | D81: decided by SMT too |
| C5, C8 determinism | D82: deterministic resource budget, never wall-clock; unknown means may be needed |
| C9 smaller items | D83: tsconfig-driven TS lowering; D38 is the target's C++ ABI; D64 in libtsm's C++ part |
| C10 testing D71 | D84: a `liveCells()` test intrinsic |

---

## 19. The liveness-aware tracing collector (D76, D87 to D92)

Static kills (section 16.4) free what the compiler can reach with a handle. This collector frees the rest of what D71 requires: data that is still reachable but that no future execution reads. There is one algorithm, used at two scopes (D89): **cycle collection** over ORC's candidate buffer, and the **full trace** over the whole heap. The full trace is incremental, with a store barrier (D90).

### 19.1 Definition

A collection cycle starts at a point p₀.

- **Heap count.** Each cell has an exact heap count hc: the number of references to it held in heap cells (fields, slots, elements, suspended coroutine frames). The store barrier keeps it exact at all times (section 19.3).
- **Roots.** A cell is a root when its refcount exceeds its heap count, that is, when something outside the heap holds a counted reference to it. That something is a frame (Perceus counts every owned reference) or a runtime root (the global object, module envs, job queues, timers, libuv handles, napi handle scopes, C++ handles). Roots are read from the counts, so no stack is scanned.
- **Active points** A(p₀): p₀, every call site that may be on the stack below p₀, every pending job and callback entry, every suspended coroutine at its suspend id, every export the host may call (D39), and every eval site that can still run (D73, D81). The call sites below p₀ come from static caller summaries per collection site (D87).
- **Live edges.** A reference stored in heap location L of a cell is a live edge when L ∈ FR_A = ⋃ FR(a) over a ∈ A(p₀) (section 16.3). The frame slots of a suspended coroutine are live edges by construction, since the frame map lists only slots live at that suspend.
- **Live cell.** A cell reachable from a root through live edges. Every other cell is dead, even if it is reachable.

Soundness at p₀: no execution after p₀ reads a dead cell. Reaching it would need a read of a location not in FR_A.

Soundness across the cycle: every later point is a continuation of p₀, so its future reads are a subset of FR_A. Using FR_A(p₀) for the whole cycle is therefore sound. A cell that is dead at p₀ is never read again, so the mutator cannot copy a reference to it into a frame or into a live location. It can only drop references to it: overwriting a dead field, a kill, or freeing a holder.

### 19.2 One cycle of the full trace

Cell states for the cycle live in per-page side tables, never in the header:
- **white**: not yet reached;
- **grey**: reached, fields not yet scanned;
- **black**: scanned, or allocated during the cycle;
- **free**: the slot holds no cell.

| Phase | Work per increment | Ends when |
|---|---|---|
| **Start** (one increment) | compute FR_A(p₀) as the union of the active points' BDDs (D91); set every allocated cell white; turn the marking barrier on | at once |
| **Mark** | either visit the next k cells in allocation order and grey each white root (refcount > hc), or scan the next k grey cells: for each field whose location is in FR_A, grey its white target, then blacken the cell | the root walk is done and no grey cell is left |
| **Sweep** | visit the next k cells in allocation order. A black cell: store `empty` in each field that points to a white cell (a dead edge into a dead cell; the target is freed in this phase, so its count is not touched). A white cell: free it with the collect-white rule (section 12.3), where releases to other white cells are ignored. | every cell from before p₀ is visited; then the barrier turns off, WeakRefs to freed cells are cleared and FinalizationRegistry jobs are queued, both in registration order |

Cells allocated during the cycle are black from birth. A slot freed by ordinary refcounting during the cycle becomes free; a grey entry for it is skipped. If the slot is reused, the new cell is black and rescanning it is harmless.

The cycle-collection scope (ORC's candidates) runs the same mark and sweep over the candidates' subgraph in one bounded increment. Within that scope, a cell is a root if its refcount exceeds the references to it from inside the scope, found by the usual trial subtraction over the subgraph. Whether candidate runs happen while a full trace is in progress is Q16.

### 19.3 The store barrier

Every LIR store of an RC value into the heap goes through the barrier: `initField`, `storeField`, `storeSlot`, `clearField`, `clearSlot`, plus the children released when a cell is freed. These are the only ways a reference enters or leaves the heap (rule L16). For a store that replaces `old` with `new` in a cell:

| Part | Always | While a full trace is marking |
|---|---|---|
| heap count | `hc(new) += 1`, `hc(old) −= 1` (cells only) | same |
| snapshot (deletion) | none | if `old` is white, grey it |
| insertion | none | if `new` is white, grey it |

Why both marking halves are needed:
- The deletion half keeps every cell that was reachable at p₀ marked, even when its last edge is overwritten.
- The insertion half catches a root that stops being a root before the root walk reaches it, because the mutator moved it into the heap and dropped its frame reference.

A cell that leaves the root set any other way has had its references released, so it is garbage under refcounting anyway.

More reads that the barrier covers:
- **Suspended coroutines.** Their frames are heap. When a coroutine suspends, the runtime adds `hc += 1` for every tracked slot that the frame map lists for that suspend id (and greys new targets while marking). When it resumes, it subtracts them (Q17).
- **WeakRef.** `deref` during marking greys its target, since it creates a strong reference outside the edge rules.

Cost: two side-table updates on every RC store, plus one flag test, and two colour tests while marking.

### 19.4 Tables the compiler emits

- **A site id in every cell's refcount word** (D88, section 3.2), so a field maps to its `HeapLoc`.
- **FR sets as BDDs** over `HeapLocId` bits (D91), in a `tsnc_liveness` section (a C-identifier name, found as in section 13.5). They are indexed by collection site, job-entry function, export, and (coroutine, suspend id). Each collection site's entry already includes its static caller summary (D87). Variable order: `HeapLocId` order, which is deterministic. Node tables are emitted in canonical form.
- **Allocation-site map**: for each site id, the layout and which `HeapLocId` each field position is. JIT code gets site ids from a run-time range, and its sites are `foreign`, so all their fields are live edges.

No root locations are needed, because roots come from counts.

### 19.5 When it runs, increments, determinism

- **Start.** A full trace starts when the bytes allocated since the last cycle ended exceed `max(minimum, factor × live bytes at that end)`, checked in the allocation slow path. It also starts at an event-loop turn boundary if the threshold is half reached, when a test calls `liveCellsAfterCollection()` (which runs the cycle to completion), and at exit (D4, run to completion).
- **Increments.** While a cycle runs, each allocation slow path does work proportional to the bytes allocated since the last increment, and each event-loop turn boundary does one bounded increment. The proportion is set so the cycle ends before the heap can double (Q18). An increment visits whole cells and never stops inside one.
- **Determinism.** Starts and increments depend only on allocation sizes and turn boundaries. Every walk goes in allocation order (pages in creation order, slots in order), never by address. FR sets are static data. The only visible effects, WeakRef clearing and FinalizationRegistry jobs, happen at the end of the sweep, in registration order. A synchronous program, and the part of a program that runs before its first I/O completion or timer, runs the same increments and frees the same cells at the same points on every run with the same input (D13, D17). An asynchronous program does not get that promise: under the condvar I/O design (D226), woken completions resume in arrival order (D232), so the order of allocations, and with it collection starts, increments, WeakRef clearing and FinalizationRegistry jobs, can differ between runs with the same input. A run is reproducible given the same input and the same order of I/O arrivals. Inside a compiled loop-and-wait region (D144), I/O completions stay in raw memory during the wait and become cells after it, in issue order (D185), so nothing allocates in arrival order there: the region is reproducible on its own when it is entered in the same heap state. All of this holds per host: identifier and RegExp Unicode data come from the engine running tsnc (D182, D203). In stage 1 that engine is Node, so the data is Node's own ICU (the system ICU only when Node was built with `--with-intl=system-icu`); self-hosted, it is tsnc's runtime on the always-linked system ICU. Compiled output, and with it allocation and collection, can therefore depend on the ICU version of the host, and in stage 1 on how Node was built. The self-hosting fixed point (D13, D115) holds per host, not across hosts with different ICU versions, and stage 1 can differ from stages 2 and 3 when Node's ICU differs from the system ICU; differential tests against Node (D17) need matching ICU versions.

### 19.6 `liveCells()` (D84, D92)

| Intrinsic | Returns |
|---|---|
| `liveCells(): i64` | non-static cells allocated and not yet freed, without collecting |
| `liveCellsAfterCollection(): i64` | finishes any running cycle, runs a full one from this point to completion, then counts as above |

### 19.7 How it fits the rest

| Part | Relation |
|---|---|
| Perceus | Counts are unchanged. An instruction that may run a collection increment (`alloc`, `allocVar`, `allocReuse`, every `invoke`) invalidates borrows from loads (sections 10.3, 10.4); the balance checker enforces it. |
| Static kills | A kill is a store of `empty`, so it goes through the barrier. During marking, the killed value is greyed by the deletion half and survives this cycle unless its count drops to zero; refcounting frees it then, and its grey entry is skipped. |
| ORC (D4, D89) | The cycle-collection scope of the same algorithm, with live-edge filtering. |
| D71, D73 | Section 19.1 is D71's rule, to the precision of FR. A reachable eval site is an active point, so its contract stays live. |
| JIT code (D45) | `foreign` sites; their fields are live edges. |
| Census (D4) | The exit cycle has no active points and FR_A is empty, so everything is dead, and the census must read zero. |

---

## 20. SMT integration (D78, D81, D82)

Decided:
- an SMT solver narrows direct eval, indirect eval and `new Function` (D78), and decides whether eval sites can still run (D81);
- it is reached through LLVM's SMT interface (`SMTAPI`). Our LLVM fork adds string and regular-expression theories to it, backed by Z3, and our llvm-bindings fork exposes them (D93);
- the budget is a constant times the query size, given to z3 as `rlimit` (D94);
- results are cached in memory and on disk in `target/<profile>/`, keyed by the query hash, the z3 version and the budget (D95);
- libtsm carries no z3: evals nested in eval'd code count as unbounded (D96);
- it always runs under a deterministic resource budget, never a wall-clock timeout (D82);
- `unknown` means "may be needed": the name stays alive and the eval is JIT-compiled (D82).

Facts checked 2026-12-14:
- LLVM 23's `llvm/Support/SMTAPI.h` (`SMTSolver`, backed by Z3 when LLVM is built with `LLVM_ENABLE_Z3_SOLVER`) has booleans, bitvectors, floating point and `setUnsignedParam`, but **no string or regular-expression theory**.
- The latest z3 release is z3-5.5.0 (2026-12-05).
- z3's `rlimit` parameter is a deterministic resource count.

Queries:

| Use | Query | `unsat` | `sat` or `unknown` |
|---|---|---|---|
| determined parse (section 15.6) | does some argument value fail to match the template regex? | compile ahead of time | JIT |
| contract narrowing (D72) | does some argument value contain identifier token `n`? | `n` left out | `n` in the contract |
| site reachability (D81) | is the path condition to the eval site satisfiable from this point? | the site cannot run from here | the site may run |

Determinism rules:
- Queries are built in a canonical order and printed as canonical SMT-LIB2 text.
- The solver runs single-threaded, with a fixed `random_seed` and the budget as `rlimit`.
- The solver version is pinned by the nix flake.
- A cached result must equal what recomputing would give, so the cache cannot change output.



---

## 21. Additions from the implementation (D99)

Building the IR (branch `ir`) found places where this document was silent or contradicted itself. The user accepted every addition below as written (D99), with the tail-call rule changed to match D97.

### 21.1 Modules (D99)

```ts
type HModule = {
  files: SourceFile[];                       // 21.6
  strings: string[]; shapes: Shape[]; icSites: IcSite[]; envLayouts: EnvLayout[];
  evalContracts: EvalContract[]; assumptions: Assumption[]; heapLocs: HeapLoc[];
  generic: HFunc0[];                         // HIR₀ of every function, indexed by FuncId: frame states resolve here
  funcs: HFunc[];                            // the current stage of every function, indexed by FuncId
};
type LModule = {
  files: SourceFile[]; strings: string[]; shapes: Shape[]; icSites: IcSite[];
  layouts: Layout[]; staticCells: StaticCell[];                        // 24.1 (D150)
  runtimeFns: RuntimeFn[]; externals: External[];                      // 21.3
  resumePoints: ResumeSig[];                 // 21.13
  funcs: LFunc[];
};
```

Structural sharing (D49) makes keeping `generic` beside `funcs` cheap.

### 21.2 Stage as a sum type (D99)

```ts
type HFunc = HFunc0 | HFuncS;
type HFunc0 = HFuncBase & { stage: "generic"; resumePoints: ResumePoint[] };
type HFuncS = HFuncBase & { stage: "speculated"; frameStates: FrameState[]; virtualObjects: VirtualObject[] };
```

H10 becomes a type fact: guards, `deopt`, stated `i32` and `materialize` are allowed only in `HFuncS`.

### 21.3 Tables (D99)

```ts
type Layout = { id: LayoutId; kind: CellKind | "stackObject"; fields: { ty: LType; offset: number }[];
                tail: { k: "none" } | { k: "array"; elem: LType; lengthField: number } };
type RuntimeFn = { id: RuntimeFnId; name: StringId; sig: LSig; mayThrow: boolean; mayCallJs: boolean;
                   allocates: boolean; reads: boolean; writes: boolean };
type External = { sym: Symbol_; sig: LSig; mayThrow: boolean };   // napi_* and C++; all effects assumed
type EnvLayout = { id: EnvLayoutId; slots: { binding: BindingId; name: StringId }[] };
type BindingId = Brand<number, "BindingId">;
```

`invoke` is required exactly for `mayThrow || mayCallJs` callees; `callRuntimeNT` for the rest.

### 21.4 Spans in the text form (D99)

`@<fileId>:<start>..<end>` (UTF-16 offsets), printed after the instruction. It parses back exactly; line and column are derived, never printed.

### 21.5 Binding links (D99)

`boxNew`, `envNew` slots and `ContractBinding` carry `binding: BindingId` (globals carry their name). `HFuncBase` gains `captures: BindingId[]`, so H15 checks `closure.captures.length === captures.length` of the target. For a function with `entries: "direct"` (D219), `captures` lists its lifted bindings (D241), which arrive as its leading parameters; no closure carries them.

### 21.6 Intrinsic modules and the machine constant (D99)

```ts
type SourceFile = { id: FileId; path: StringId; importsIntrinsics: boolean; package: StringId; version: StringId };  // package name and version for mangling and symbol versions (13.6)
```

H13 and L11 check the function's `span.file`. `SourceFile.path` is the file's path relative to its package root, so HIR text does not depend on the build directory, and a file's top-level function is named `""` (empty), so its symbol carries the module path once (D223). A new HIR op, `{ op: "machineInt"; m: "i1" | "i8" | "i16" | "i32" | "i64"; v: bigint }`, makes machine constants, including the `finally` tag; a numeric literal (optionally negated) whose checker type is one of `tsnc:intrinsics`'s machine integer types, as in `1 as i32`, becomes one, and a literal that is not an integer of that width is an error (D217). It is pure. A `machineInt` fits its width: 0 or 1 for `i1` (D197), the signed range for `i8` and up (D166); checked under H4 `constRange`. An intrinsic whose result is `{ k: "never" }` does not return (D201): its call has no result value, and it is the last instruction of its block, followed by `unreachable` in HIR and `trap` in LIR (checked under H4 and L4).

### 21.7 Effects relative to HIR₀ (D99, D129, D160)

Every HIRₛ instruction with effect W or J carries `after: { func: FuncId; resume: ResumeId }`, the HIR₀ resume point right after it (the callee's own point when inlined). Passes keep it, since it is part of the instruction. H11's dataflow is: the current point is the `after` of the latest W/J instruction, and at a block join all predecessors must agree; every guard's frame state must name the current point.

Every HIRₛ block carries `entry: ResumeLink`, the current point at its start, and `origin: { func; block } | null`, the HIR₀ block it was made from (D129, D160). The entry block names HIR₀'s block-0 start point. A block starts a fresh point, with no agreement from its predecessors, only when its `origin` is the HIR₀ block whose start point its `entry` names and that HIR₀ block is a loop header, a handler or a suspension target; otherwise every predecessor's exit point must equal its `entry`. Blocks a pass creates have `origin: null`.

### 21.8 Invoke result (D99)

`invoke.normal` is an edge. Its target's first block parameter is the call result (when the callee returns a value), followed by the edge args. This matches the block-argument form of LIR (D48) and the existing example. The balance rule's "add the result" applies to that parameter.

### 21.9 Operand types of speculated and LIR ops (D99)

| Op | Operand types |
|---|---|
| `i32` | `{int32}` both |
| `f64`, `cmpNum` | `{int32, double}` both (int32 converts) |
| `slotLoad`/`slotStore`/`shapeTransition` | `obj`: `shapes` fact containing the named shape |
| `elemLoad`/`elemStore` | `arr`: `array` or `typedArray` matching `kind`; `index`: `{int32}` |
| `arrayLength` | `array`; `stringLength`, `stringConcat`: `{string}` |
| `boxLoad`/`boxStore` | `box`; `envLoad`/`envStore`: `env` with a slot in range |
| `checkInit` | any JS type, `empty` allowed |
| generic JS ops | `value` without `empty` (H17) |
| LIR `iarith`/`icmp` | equal int widths; `farith`/`fcmp`: equal float widths; `boxInt32`: `int 32`; `boxF64`: `float 64`; `boxBool`: `int 1` |
| LIR `select` | `c`: `int 1`; `a`, `b` and the result: one type, not `value` or `ref` (D155) |
| LIR `intrinsic` | result never `value` or `ref`: such intrinsics lower to the matching LIR op or runtime call (D155) |

### 21.10 `newTarget` in the generic entry (D99)

Borrowed, like `this` (section 9.3 now says so).

### 21.11 Immediates in `value` (D99)

A `value` is an RC type for the balance rule whatever it holds, so every owned `value` is consumed exactly once. At run time, `retain` and `release` of a non-cell do nothing; the fast path's cell test folds away for known immediates. `valueConst` results are static borrows, like `staticCell`.

### 21.12 Tail-call signatures

Changed by D97: every JS entry is `tailcc`, and `musttail` with `tailcc` needs no matching prototypes, so any JS entry tail-calls any generic entry (L10, section 13.4).

### 21.13 Resume-entry signatures in LIR (D99)

`LModule.resumePoints` holds, per (function, resume point) that a deopt site uses, the LIR types of its live values, copied from HIR₀ at lowering. The twin's parameters are the union of these per function (D85); L12 checks calls against it.

### 21.14 NaN constants (D99)

The runtime canonicalises every NaN (section 3.1), so the IR does too. A HIR `number` or LIR `float` constant whose bits are a NaN must be the canonical quiet NaN (new rules H20 and L14). It prints as `NaN`, so the text form round-trips.

### 21.15 The intrinsics table

The source is a typed TypeScript module in `packages/intrinsics` (D98, section 14.1).

## 22. Answers to the section 22 questions (D85 to D99)

| Question | Decision |
|---|---|
| Q1 twin entries | D85: one twin per function, switching on a resume id |
| Q2 deopt in coroutines | D86: allowed; the twin takes over the generator object |
| Q3 active points | D87: static caller summaries per collection site |
| Q4 site at run time | D88: 24-bit site id in the refcount word, 36-bit count |
| Q5 ORC and tracing | D89: one algorithm, two scopes |
| Q6 pauses | D90: incremental, with a store barrier |
| Q7 FR tables | D91: BDDs |
| Q8 liveCells | D92: two intrinsics |
| Q9 solver access | D93: string and regex theories in LLVM's SMTAPI (fork), exposed through the bindings |
| Q10 budget | D94: constant times query size |
| Q11 cache | D95: memory and disk, keyed by query hash, z3 version, budget |
| Q12 SMT in the JIT | D96: no; nested evals are unbounded |
| Q13 tail calls | D97: `tailcc` now; unsupported targets come back as questions, no fallback |
| Q14 intrinsics source | D98: typed TS module in `packages/intrinsics` |
| section 21 | D99: all additions accepted, tail-call rule per D97 |

---

## 23. Answers to the section 23 questions (D109 to D114)

| Question | Decision |
|---|---|
| Q15 refcount overflow | D109: excess in a side table keyed by the cell; decrements drain it first |
| Q16 cycle collection during a full trace | D110: runs, sharing the trace's colours; the combined colour state is to be specified here |
| Q17 suspended coroutine frames | D111: runtime adds frame-map slots to heap counts at suspend, subtracts at resume |
| Q18 increment pacing | D112: work per byte from the live size at the last cycle end; each cycle ends before the heap doubles |
| Q19 targets without guaranteed tail calls | D113: fix each backend in our LLVM fork, upstreamable; target order asked when the work starts |
| Q20 x86-64 PIC cross-library tail calls | D114: fix in the LLVM fork; no GOT stub |

The question texts follow for reference.

### Questions as asked


**Q15. Refcount overflow.** D88 leaves 36 bits for the count.
- A: on overflow, the excess goes to a side table keyed by the cell; decrements drain it first. Cost: one more branch in the slow path.
- B: an overflowing cell becomes collector-only (no counting) until the next full trace. Cost: its frees wait for tracing.
- Recommendation: A.

**Q16. Cycle-collection runs during a full trace.**
- A: skip candidate runs while a full trace is in progress, keeping the buffer for later. Cost: cycles are freed later.
- B: run them, sharing the trace's colours. Cost: the two scopes' states interact, with more cases to get right.
- Recommendation: A.

**Q17. Heap counts for suspended coroutine frames** (LLVM writes the spills, so they bypass the barrier).
- A: the runtime adds the frame-map slots to the heap counts at suspend and subtracts them at resume. Cost: work per suspend, proportional to live slots.
- B: treat suspended frames as roots in the full trace. Cost: dead suspended generators are freed only by cycle collection.
- Recommendation: A.

**Q18. Increment pacing.**
- A: a fixed amount of work per allocated byte. Cost: cycles may not finish before the heap grows a lot.
- B: work per byte derived from the live size at the last cycle end, so each cycle ends before the heap doubles. Cost: none beyond a computation at each cycle start; still deterministic.
- Recommendation: B.

**Q19. Targets without guaranteed tail calls** (D97). LLVM 23 guarantees `tailcc` tail calls only on x86/x86-64, PowerPC, AArch64 and WebAssembly. Other targets (32-bit ARM, RISC-V, others) have no guarantee.
- A: do not support those targets until LLVM does. Cost: fewer targets.
- B: fix LLVM in our fork for each target as it is needed, upstreamable. Cost: backend work per target.
- Recommendation: B, starting from the targets the user names.

**Q20. x86-64 PIC tail calls across libraries.** On x86-64 PIC code, LLVM guarantees the tail call only to module-local callees. A JS tail call into another shared library (D22) is not module-local.
- A: fix it in our LLVM fork, upstreamable. Cost: backend work.
- B: route cross-library tail calls through a module-local stub that tail-jumps through the GOT. Cost: generated stubs, and to prove on llvm-proof.
- Recommendation: B if the proof holds, else A.

---

## 24. Static cells and the realm (D120)

The realm (the global object, the intrinsic prototypes and constructors, the built-in functions) is static in the image: immortal static cells with the header's `static` bit set (D120). JS code mutates these cells (`globalThis.x = o`, `Array.prototype.f = g`), so static cells come to hold references to heap cells. This section applies D120, D146, D150 to D154, D183 and D184.

### 24.1 What a static cell is

- A cell whose header has the `static` bit set. It lives in the image, outside the heap pages, so it has no per-page side-table entry.
- **The table (D150).** `LModule.staticCells: StaticCell[]`, indexed by `StaticCellId`; `staticCell` names a cell by `StaticCellId`, and its symbol is derived at emission. `StaticCell` is a sum: `string`, `shape`, `templateObject`, `object` (shape plus initial slot values, each an immediate or a `StaticCellId`), `function` (shape, the runtime function it runs, initial slots), `array`. The realm's objects and functions come from a declarative realm table in `packages/runtime` (D150), which the compiler turns into `StaticCell`s.

  ```ts
  type StaticSlot = { k: "immediate"; raw: bigint } | { k: "cell"; cell: StaticCellId };
  type CookedEntry = { k: "string"; cell: StaticCellId } | { k: "undefined" };
  type StaticCell =
    | { k: "string"; s: StringId }                                   // one per distinct string per module
    | { k: "shape"; shape: ShapeId }
    | { k: "templateObject"; cooked: CookedEntry[]; raw: StaticCellId[] }   // raw: string cells
    | { k: "object"; shape: ShapeId; slots: StaticSlot[] }
    | { k: "function"; shape: ShapeId; runs: RuntimeFnId; slots: StaticSlot[] }
    | { k: "array"; shape: ShapeId; elems: StaticSlot[] };
  ```

  Rule L17 checks the table: each string appears in at most one `string` cell; every `ShapeId`, `RuntimeFnId` and `StaticCellId` names an existing entry; the cells a template object names (its `raw` entries and its cooked `string` entries) are `string` cells; an `immediate` slot holds a valid D30 value (section 3.1): a canonical double, an int32, `null`, `undefined`, `true` or `false`, never a reserved pattern, a non-canonical NaN, `empty` or `deleted` (whether a static array may hold an `empty` hole is SC1; until then it is rejected). Rule L18 checks that every `StringId` in the LIR tables is in the global string table (D128).
- **Counts (D153).** The `static` bit means an infinite count. The rcword count is never read or written: `retain` and `release` test the `static` bit and do nothing (section 13.2). A static cell is never freed, never an ORC candidate, and never counted by the census or by `liveCells()` (19.6).
- Its rcword carries the D88 allocation-site id of the `builtin` allocation site it stands for (section 16.2, `AllocSiteRef.builtin`), or of the literal's site for strings and template objects, so the allocation-site map (19.4) gives each of its fields a `HeapLoc` like any other cell's.
- **Read-only or writable.** A static cell goes in a read-only section exactly when no word of it can be written at run time: its kind is `stringFlat8`, `stringFlat16`, `bigint` or `symbol`, or it is a template object (frozen, section 4.3). Any field of such a cell that the runtime would otherwise fill lazily (for example a string hash, if the layout has one) is filled by the compiler in the image. Every other static cell (realm objects, built-in functions, static shapes) goes in a writable section.
- In the image, a static cell refers only to other static cells and to immediates. References to heap cells appear only at run time, through stores.
- **Weak fields.** A word that holds a weak reference (an IC entry's shape, a shape transition table's target, D79) is a `raw` word in its cell's `TraceLayout`, never `value` or `ref`. So neither scope of the collector greys through it, no store to it goes through the barrier, and it adds nothing to any count or heap count. When a run-time shape dies, its back-pointers clear the words that name it (section 6.2), including words inside static shapes.

### 24.2 References from static cells to heap cells

A field of a static cell is a heap location like any other (section 16.2): the global object's slots are `global` locations, other realm objects' slots are `prop`/`elem` locations of their `builtin` allocation site.

- **Stores.** A store into a static cell's field is an ordinary barriered store (L16): it consumes an owned value, so the static cell holds a counted reference to the target, and it updates heap counts as in section 19.3: `hc(new) += 1`, `hc(old) −= 1`. A reference held by a static cell is a heap reference.
- **Remembered set (D146, D183).** The barrier also records the holder: a store of a heap reference into a static cell sets the cell's bit in the remembered set. The set is a bitmap per loaded image, one bit per 8-byte word of that image's writable static section, indexed by (address − section start) ÷ 8; a cell's bit is the bit of its first word. Finding the image is a range check over the loaded images' writable static sections. A cell leaves the set when the sweep finds that it holds no heap reference any more (24.3).
- **Stores of static cells.** A reference to a static cell stored anywhere changes no count and no heap count (the target has neither).
- **Growth.** When a static object outgrows its inline slots, its out-of-line slot array is a heap cell allocated at run time and stored into the static object through the barrier, like any other object (section 6.1).
- **Why heap and not root.** D71 requires a global, or data reachable only from built-ins, to be freed once no future read reaches it, so these edges must be filtered by FR like every other heap edge. Counting them as heap references is what makes them edges.

Section 16.6 is updated to match: the global object is a static cell; each global is still a location in it.

### 24.3 The collector

- **Roots (D153, D146).** A static cell's count is infinite, so by 19.1's rule (refcount above heap count) it is a root, and 19.1 and 19.4 stand as written: roots come from counts, and no root locations are needed. The root walk visits pages in allocation order and, in addition, the cells whose bits are set in the remembered set, in address order (the bitmap's order); each white heap target in a remembered cell's fields whose location is in FR_A is greyed. A static cell outside the set holds no heap reference, so it has nothing to scan.
- **Sweep.** Static cells are black, so the sweep stores `empty` into each of their fields that points to a white cell (a dead edge into a dead cell), exactly as for a black heap cell. The sweep visits pages in allocation order and, in addition, the cells of the remembered set, so it reaches every static field that can point to a heap cell. After clearing a remembered cell's dead edges, the sweep clears its bit if no field of the cell points to a heap cell any more (D183); a later store sets it again.
- **Cycle-collection scope.** Static cells are never candidates and never inside a candidate subgraph. A reference from a static cell into the subgraph is an outside reference, so a cell held by a static cell is never freed by cycle collection; only the full trace, with FR filtering, frees data held only by the realm.
- **Barrier while marking.** The deletion and insertion halves (section 19.3) apply to stores into static cells like any other store.
- **No `tsnc_staticroots` section (D184).** The remembered set alone finds every static cell with a heap reference, so the section D150 accepted is dropped. The runtime still needs each image's writable static section bounds for the bitmap, found like the other run-time sections (13.5).

### 24.4 Exit

The exit cycle has no active points, so FR_A is empty and every edge is dead (section 19.7). Static cells are black, so the sweep clears every field that points to a heap cell in the remembered set's cells and frees those heap cells; their bits are cleared with them. Heap cells held only by the realm are therefore freed at exit and never survive into the census. A heap cell that survives is one with refcount above its heap count: an unbalanced count, reported by the census (D119) with its allocation site. At this sweep WeakRefs are cleared and FinalizationRegistry jobs are dropped, not run, as Node does (D151).

### 24.5 Which image holds the realm, and run-time realms

- **The executable holds the realm (D154).** With shared libraries (D22, D101), the realm and the runtime live in the executable's image; libraries are linked without them and import their symbols, which the loader resolves to the executable's copies. The C++ host case (D39's `tsm::Runtime`) is asked again when that is built.
- **Run-time realms (D152).** `$262.createRealm()` and ShadowRealm clone the image's realm into heap cells: ordinary counted cells, freed like any data.

---

## 25. Order-dependent constructs (D133, D138, D143, D186 to D188)

D133 and D138 require every pair of concurrently pending activities to commute: both orders give the same state and the same observable behaviour (D139), proven by the solver, with `unknown` a compile error. D143 makes one exception: `Promise.race`, timeouts and cancellation are allowed when the code handles both outcomes. D186 to D188 define it.

### 25.1 Order-dependent points (D187)

An order-dependent point is exactly one of:

- **A race:** the settlement of `Promise.race(xs)` whose inputs are settled by concurrent activities. A timeout is a race with a timer: `Promise.race([op, timer])`.
- **An `AbortSignal` cancellation:** the point where an activity observes that its `AbortSignal` was aborted by another activity (`signal.aborted`, the `abort` event, `signal.throwIfAborted()`).
- **A loser's later completion (D188):** the point where an input that lost a race settles after the race did.

Nothing else is an order-dependent point. `Promise.any`, hand-written cancellation flags and any other read of a location that a concurrent activity may write stay under D133 and D138 and must commute.

The outcome of a point is what differs: for a race, which input settled first and whether it fulfilled or rejected; for a cancellation, whether the abort was observed; for a loser's completion, where its effects fall relative to the code after the race.

### 25.2 What is required at each point

- **Only the outcome may differ.** Any difference in state or output between orders must come from the outcome of an order-dependent point. A program with no order-dependent point is deterministic in state and output (D139), as D133 requires.
- **Each possible outcome is checked.** The code after a point is checked once per possible outcome, symbolically: the solver treats the outcome as an input with one value per possibility, and D138 applies under each.
- **The code handles both outcomes (D186).** At every point:
  - the outcome reaches an explicit branch that distinguishes every possible outcome (a tagged result, `if (r === TIMEOUT)`, a test of `signal.aborted`);
  - no outcome leaves an unhandled rejection or an uncaught exception that another outcome does not also leave;
  - D138 holds under each outcome.
  Different states and outputs per outcome are allowed: a timeout may print "timed out".
- **Losers are handled too (D188).** A loser keeps running and settles later. That settlement is itself an order-dependent point. A loser whose rejection would go unhandled is a compile error. What D186's explicit branch requires at a loser's point is RC4.
