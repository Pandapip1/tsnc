# tsnc intermediate representations

Design for review (D35), revised after the user's review (D47 to D73). Nothing here is implemented, and no IR code is written until the user approves this document. The review's answers are written in as decided and cited by D-number. Where a decision conflicts with another, or leaves a shape choice open, the text says so and points to [Conflicts and questions for the user](#18-conflicts-and-questions-for-the-user) as **(Cn)**. In those places the text describes the decided form, and the conflict section says what it costs.

Decisions this document implements: D2, D3, D4, D5/D30, D6, D7/D27/D28, D8, D9, D10/D38, D11/D29, D12, D24/D26/D37, D36, D45, D46, D47 to D68, D71 to D73, and full ECMA-262 semantics (D16).

LLVM facts are from the LLVM 23.1.0 documentation (LangRef, StackMaps, Statepoints, Coroutines, ExceptionHandling; releases.llvm.org/23.1.0, read 2026-12-14). Facts that come from LLVM source rather than its documentation are marked "source, to prove on llvm-proof".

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
18. Conflicts and questions for the user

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
object file: code, .llvm_stackmaps (deopt, D27), coroutine frame maps (D29),
             deopt descriptors, shapes, IC data, eval contracts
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

SSA is by construction: a `ValueId` is defined exactly once, by a function parameter, a phi or block parameter, or an instruction result. Each `Inst` carries its result id (or none) inside its own record. A HIR phi's `incoming` list must match the block's predecessor edges one to one (rule H3); with block arguments that mismatch cannot be written down, which is why LIR, where the balance rule reads joins, uses them (D48, C1).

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

Every cell starts with two words. The layout is decided (D50).

```
offset 0   u64  rcword:  bits 63..4 refcount (60 bits)
                         bits 3..2 colour (ORC: black 0, grey 1, white 2, purple 3)
                         bit 1    buffered (in the ORC candidate buffer)
                         bit 0    static (immortal: in the image, never freed, not counted by the census)
offset 8   ptr  shape:   the cell's shape (section 6); every cell has one, including strings and environments
```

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
  | { k: "forInIter" };                                 // for-in enumerator state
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
  params: Param<HType>[];          // [closure, this, newTarget, ...declared params]; see 4.5
  restParam: boolean;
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
  | { op: "newArray"; elems: (Arg | "hole")[] }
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
  // iteration
  | { op: "getIterator"; obj: ValueId; async: boolean }              // → iterRecord
  | { op: "iterNext"; rec: ValueId; arg: ValueId | null }            // → iterator result object (checked to be an object)
  | { op: "iterResultDone"; res: ValueId } | { op: "iterResultValue"; res: ValueId }
  | { op: "iterClose"; rec: ValueId }                                // normal completion close
  | { op: "iterCloseOnThrow"; rec: ValueId }                         // throw completion close: errors from return() are ignored
  | { op: "forInStart"; obj: ValueId } | { op: "forInNext"; it: ValueId }      // forInNext → value or empty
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
| newObject, newArray (no spread), restArray, argumentsObject | object | | | x | e | | |
| newArray (with spread) | array | x | x | x | * | * | |
| call, construct, superCall, maybeDirectEval | value | x | x | x | * | * | |
| intrinsic | per intrinsic table | per table | | per table | per table | per table | |
| closure | function object | | | x | | | |
| classCreate | none | x | x | x | * | * | |
| functionSelf, newTargetValue, homeObject | value | | | | | | |
| importMeta | object | | | x (first use) | | | |
| boxNew, envNew, dynEnvNew | box / env / dynEnv | | | x | | | |
| boxLoad, envLoad | value | | | | e | | |
| boxStore, envStore | none | | | | | e | |
| checkInit | the operand, refined to exclude empty | x | | | | | |
| dynLookup, dynStore, dynThis, dynTypeof, dynDelete | value / none | x | x | x | * | * | |
| globalLoad, globalStore, globalDeclare | value / none | x | x | x | * | * | |
| getIterator, iterNext, iterClose, iterCloseOnThrow | iterRecord / object / none | x | x | x | * | * | |
| iterResultDone, iterResultValue | boolean / value | x | x | x | * | * | |
| forInStart, forInNext | forInIter / value-or-empty | x | x | x | * | * | |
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
| kill | none | | | | | the target location (stores `empty`, drops the old value) | |
| materialize | object | | | x | | | |
| caught, resumed | value | | | | | | |

`importMeta` and `templateObject` allocate on first execution only; they still count as allocating.

### 4.4 Terminators, control flow and exception edges

```ts
type HTerm =
  | { t: "jump"; edge: HEdge }
  | { t: "branch"; cond: ValueId; then: HEdge; else: HEdge }         // cond: boolean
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
  | { k: "global" };                                      // script-level var/function: global object properties
```

Closures are flat (D52): `closure { func, captures }` copies each captured value into the function object. A captured binding that is never assigned after it is captured is copied by value (`captured`). A captured binding that is assigned after capture lives in a box, and the box is what gets captured; all reads and writes go through `boxLoad`/`boxStore`. TDZ for a boxed `let`/`const`/`class` is a box holding `empty`, checked with `checkInit`.

Inside a function, captured values are plain parameters: a function's HIR parameters are `[closure, this, newTarget, capture₀ … captureₙ₋₁, param₀ …]`. The captures are loaded from the closure by the function prologue in LIR (section 9), so in HIR they are ordinary SSA values.

Environment records (`envNew`) exist only for module scopes: an exporting module's top-level bindings, because imports are live bindings shared across modules. Everything else is SSA, a capture, a box or a global.

Dynamic scopes: `with (o)` creates `dynEnvNew { kind: "with", obj: ToObject(o) }`; a sloppy function that contains a direct-eval site creates `dynEnvNew { kind: "varExtension" }` lazily populated by eval code that declares `var`s. Every identifier reference that a dynamic scope may shadow becomes `dynLookup`/`dynStore` with `fallback` naming the static binding, so the lookup order is decided at run time and the static binding is used when the dynamic scope does not have the name. Identifier references that no dynamic scope can shadow stay static.

`this`, `new.target`, `super`, `arguments`: arrow functions capture them as ordinary captures from the enclosing non-arrow function. `arguments` is `argumentsObject`; in sloppy functions with simple parameter lists it is mapped: the parameters it maps are forced into boxes, and the arguments object holds those boxes, so the alias is real and not emulated.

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
| H5 | `branch.cond` is boolean; `switch` cases are distinct constants. |
| H6 | A handler block has no phis, starts with `caught`, is not the entry block and is not the target of any normal edge; `caught` appears nowhere else. |
| H7 | A handler sees only values defined in blocks that dominate the start of every block whose handler it is. |
| H8 | `yield` appears only in generators; `await` only in async functions, async generators and modules with top-level await; their target blocks have no phis, start with `resumed`, and are not handlers; `resumed` appears nowhere else. |
| H9 | `tailCall` appears only in strict, non-generator, non-async functions, in blocks whose handler is null. |
| H10 | Guards, `deopt`, `i32` with a state and `materialize` appear only in HIRₛ; `resumePoints` is non-empty only in HIR₀. |
| H11 | Every frame state satisfies section 4.6: its slot count equals the resume point's `live` count; every slot's value is available at every use of the state; no W or J instruction lies between the state's resume point image and the guard (checked by the "current resume point" dataflow). |
| H12 | `outer` chains are acyclic and end in a state of the function being verified; a `callResult` slot appears exactly once in every outer frame and never in the innermost frame, and the outer frame's resume point is the one right after the inlined call. |
| H13 | Values of type `machine` appear only in functions compiled from modules that import `tsnc:intrinsics`, and never flow into JS ops; the one exception is a `finally` completion tag (section 7.4), which is an `i32` constant or phi used only by `switch` terminators and phis. |
| H14 | Every binding with home `ssa` has no `boxNew`/`envStore` for it, and no binding named by a contract has home `ssa` or `captured`. |
| H15 | The function is closed: every `closure` names an existing function whose capture count equals `captures.length`. |
| H16 | No block is unreachable from the entry (unreachable blocks are deleted by the pass that made them, not by a later cleanup). |
| H17 | No operand of a JS op (generic or speculated) has `empty` in its type; only `checkInit`, `forInNext`'s consumers, `boxStore`/`envStore`/`boxNew`, phis and frame states may carry it. |
| H18 | (D55) For every instruction with `assumes` containing `a`: on every path to it, a `guardAssumption a` comes after the function entry (when `a` can be broken before the entry) and after the last instruction that can break `a` (its invalidation set, section 11.4); no `guardAssumption a` exists where neither holds. |
| H19 | (D71) Every `kill` target is outside the future-read set right after the `kill` (section 16); the verifier recomputes that set independently of the pass that placed the kill. |

H16 matters for principle 2: a pass leaves its output fully valid, so no "cleanup" pass ever has to run after it.

### 4.9 Text form (HIR)

One function per paragraph, deterministic, parseable. Values print as `%n` (their `ValueId`), blocks as `bN`, strings as `s"..."` with JSON escapes, numbers by their shortest round-trip decimal (`Number.prototype.toString`), with `-0`, `NaN`, `Infinity` spelled out, and bigint IEEE bits never shown. Interned tables (strings, shapes, contracts, env layouts) print before the functions, in id order.

```
func @f #3 normal(strict, thisMode=strict, ctor=none) (%0: closure, %1: value, %2: value, %3: value) {
  frameStates { fs0 = f#3@r2 [%3] }
b0:                                                       handler=none
  %4 = guardKind %3 prims={int32} obj=none state=fs0      ; f.ts:3:10
  %5 = number 1
  %6 = cmpNum lt %4, %5
  branch %6, b1, b2
b1:                                                       handler=none
  jump b2
b2:                                                       handler=none
  %7 = phi value [b0: %3, b1: %5]
  return %7
}
```

Rules: one instruction per line; a span comment at the end of every line that has a span, as `file:line:col` of `start`; attributes print in the order the type definition lists them; the printer never prints anything that depends on memory addresses, timing or hash order. `parse(print(f))` equals `f`, and `print(parse(t)) === t` for every printed `t`; both are checked by the IR test suite.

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
  frameStates: LFrameState[];
  span: Span;
};

type LFuncKind =
  | { k: "plain" }
  | { k: "jsEntry"; generic: boolean }           // section 9.3: the two entries of a JS function
  | { k: "coroutine"; promise: LayoutId }        // section 12: switch-resumed LLVM coroutine
  | { k: "deoptEntry"; of: FuncId }              // generic twin's resume entry (section 11)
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
  | { op: "staticCell"; sym: Symbol_ }                         // a static cell in the image: string literal, static shape, template object
  // integer and float arithmetic
  | { op: "iarith"; o: "add" | "sub" | "mul" | "sdiv" | "udiv" | "srem" | "urem" | "and" | "or" | "xor" | "shl" | "ashr" | "lshr"; a: ValueId; b: ValueId }
  | { op: "iarithOvf"; o: "sadd" | "ssub" | "smul"; a: ValueId; b: ValueId }     // → tuple [int, i1 overflow]
  | { op: "extract"; t: ValueId; index: number }                               // D48: element of a tuple
  | { op: "icmp"; o: "eq" | "ne" | "slt" | "sle" | "sgt" | "sge" | "ult" | "ule" | "ugt" | "uge"; a: ValueId; b: ValueId }
  | { op: "farith"; o: "add" | "sub" | "mul" | "div" | "rem" | "neg"; a: ValueId; b: ValueId | null }
  | { op: "fcmp"; o: "oeq" | "one" | "olt" | "ole" | "ogt" | "oge" | "ueq" | "une" | "uno"; a: ValueId; b: ValueId }
  | { op: "conv"; o: "zext" | "sext" | "trunc" | "sitofp" | "uitofp" | "fptosi" | "fpext" | "fptrunc" | "bitcast" | "toInt32"; a: ValueId; to: LType }
  | { op: "select"; c: ValueId; a: ValueId; b: ValueId }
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
  | { op: "storeRaw"; ptr: ValueId; offset: number; val: ValueId }         // intrinsic code only; does not consume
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
  | { t: "jump"; edge: Edge }
  | { t: "branch"; cond: ValueId; then: Edge; else: Edge; weight: "none" | "thenCold" | "elseCold" }
  | { t: "switchInt"; on: ValueId; cases: { v: bigint; edge: Edge }[]; dflt: Edge }
  | { t: "invoke"; result: ValueId | null; callee: Callee; args: ValueId[]; normal: BlockId; unwind: BlockId | null }
  | { t: "tailCall"; callee: Callee; args: ValueId[] }                  // musttail (section 13.4)
  | { t: "return"; v: ValueId | null }
  | { t: "throw"; v: ValueId; unwind: BlockId | null }                  // consumes v
  | { t: "resume"; e: ValueId }                                         // cleanup blocks: continue unwinding
  | { t: "catchRet"; edge: Edge }                                       // leave a catch block to normal code
  | { t: "suspend"; final: boolean; resume: BlockId; destroy: BlockId } // coroutines (section 12)
  | { t: "deopt"; state: Brand<number, "LFrameStateId"> }               // section 11
  | { t: "trap"; reason: "unreachable" | "internal" };
```

Rules:

- Every call that may throw or run JS is an `invoke` terminator. `unwind: null` means the exception leaves the function. The normal successor receives the result as `result`, which is defined at the start of `normal` (like LLVM's invoke).
- `unwind` names a `cleanup` or `catch` block. A cleanup block takes one param of type `exn`, releases what the unwinding path owns, and ends in `resume` with that `exn`, or jumps to another cleanup or catch block on the same unwind path. A catch block takes one `exn` param, calls `exnValue` to own the thrown JS value, and leaves with `catchRet` to normal code.
- `throw` and calls that throw consume their owned arguments on both the normal and the exceptional exit, so an unwind edge carries exactly the owned set from before the call minus the consumed arguments.
- Guards are not instructions: a guard is a `branch` whose cold side is a block that ends in `deopt`.

These rules are what let one LIR map to both Itanium landing pads and Windows funclets (section 13.3): cleanups and catches are separate blocks with single entries, a catch is left only through `catchRet`, and a cleanup only through `resume` or an unwind-edge jump.

### 5.5 Functions, closures, environments and coroutines in LIR

- A JS function becomes up to four LIR functions: the direct entry, the generic entry, the generic twin's deopt entry, and (for generators and async functions) the coroutine body. Section 9.3 gives the conventions.
- A closure is a cell of kind `function` with layout `{ header, code: raw, env: [captures...] }`; its shape says how many captures it has and whether each is a value or a box.
- A box is a cell of kind `box` with one `value` field. An environment record is a cell of kind `env` with `n` value fields and an optional parent `ref`.
- Strings (D12) are cells of kind `stringFlat8` (Latin-1), `stringFlat16` (UTF-16) or `stringRope` (left, right, length, depth). Code that reads characters calls the runtime's flatten first; `stringConcat` lowers to `rt_concat`, which decides between copying and making a rope. The IR sees only the three kinds and their length field.
- A coroutine function has kind `coroutine`; its frame is never visible in LIR. Values live across `suspend` are ordinary SSA values; LLVM places them in the frame and the LLVM fork emits the frame map (section 12).

### 5.6 Frame states in LIR

```ts
type LFrameState = {
  frames: LFrame[];                                  // outermost first; length 1 unless inlined
  virtualObjects: { layout: LayoutId; shape: ShapeId; fields: LSlot[] }[];
};
type LFrame = { func: FuncId; resume: ResumeId; slots: LSlot[] };
type LSlot =
  | { k: "value"; v: ValueId; enc: "value" | "int32" | "f64" | "bool"; own: "owned" | "borrowed" }
  | { k: "virtual"; obj: number }
  | { k: "const"; raw: bigint }                      // an immediate value
  | { k: "callResult" };                             // as in HIR
```

`enc` says how the deoptimiser boxes the slot (an unboxed int32 in a register becomes `boxInt32`). `own` says whether the deoptimisation takes over a reference (owned) or must retain it (borrowed); section 10 gives the rule that fixes which.

### 5.7 Invariants and verifier rules (LIR)

| # | Rule |
|---|---|
| L1 | Every `ValueId` is defined once; ids are dense, ascending in block order, params first. |
| L2 | Every use is dominated by its definition; block params dominate their block; edge args are uses at the end of the predecessor. |
| L3 | Every edge passes exactly as many args as the target has params, each a subtype of the param type. |
| L3a | (D48) A `tuple` value is used only by `extract` with an index in range; it is never an edge arg, call arg, frame-state slot or return value. |
| L4 | Operand and result types per the op table; `boxRef`/`unboxRef` change type, never count. |
| L5 | `unboxRef`, `unboxInt32`, `unboxF64`, `unboxBool`, `loadField` on a `value` are dominated by a `tagTest`/`kindTest` branch that proves the operand's tag and kind on every path (the "proven tag" dataflow), or the operand's type already proves it. |
| L6 | A value of type `stack` is never stored (`storeField`, `storeSlot`, `initField`, `storeRaw`), returned, passed to an owned parameter, passed to `jsGeneric` or `external` callees, captured, or live across `suspend`. |
| L7 | Block kinds: `cleanup` and `catch` blocks are reached only by unwind edges (from `invoke.unwind`, `throw.unwind`) or by jumps from other cleanup blocks; their first param is `exn`; cleanup ends in `resume` or a jump to a cleanup/catch; catch leaves only by `catchRet`; normal blocks never contain `exnValue`. |
| L8 | A cleanup or catch block, and everything reachable from it before `resume`/`catchRet`, contains no `suspend` and no `tailCall`. |
| L9 | `suspend` appears only in `coroutine` functions; `deopt` terminators appear only in functions compiled from HIRₛ and not in `deoptEntry`, `cxxExport` or coroutine cleanup paths. |
| L10 | `tailCall`'s callee convention equals the caller's signature shape (section 13.4), all its RC arguments are owned, and the caller owns nothing else at that point. |
| L11 | `loadRaw`, `storeRaw`, `raw`-typed arithmetic and `intrinsic` appear only in functions compiled from intrinsic-using modules. |
| L12 | Every frame state slot refers to a value available at the `deopt`; virtual objects are acyclic in their `fields` references or refer to each other only through indices less than their own (materialisation order is defined). |
| L13 | Refcount balance (section 10.4) holds. This rule runs only after Perceus; LIR-pre is checked with L1 to L12. |

### 5.8 Text form (LIR)

Same conventions as HIR. Ownership annotations are printed, because the balance check reads them and reviewers need them:

```
func @_ZN3app3fibEd jsEntry(direct) (%0: value borrowed) -> value owned {
b0(%0):
  %1 = tagTest %0 int32
  branch %1, b1(), b3() elseCold
b1():
  %2 = unboxInt32 %0
  %3 = int i32 2
  %4 = icmp slt %2, %3
  branch %4, b2(), b4()
...
b3():                                              ; cold
  deopt lfs0
}
lfs0 = [ fib#2@r0 { %0 value borrowed } ]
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

The LIR for a get with an IC: load the object's shape; compare with `entries[0].shape` (then the others up to `count`); on a hit, load the slot (inline or out-of-line by `kind`) or call the accessor; on a miss, invoke the runtime `icGetMiss(site, obj)`, which updates the record and returns the value. IC entries are not future references (D71): an entry can only be used for an object that already has that shape, which keeps the shape alive by itself. So entries must not keep shapes or holders alive; how they are made weak (and the same for shape transition tables and the eval cache, D60) is C6.

The IC is the fallback for sites that speculation does not cover; a site that speculation covers has a guard and a constant slot offset instead, and no IC record.

---

## 7. Lowering: TypeScript AST to HIR

The frontend reads the TS 6.0.3 AST (D1) directly, with the checker's types as hints, including TypeScript-only syntax, which it lowers itself exactly as tsc emits it (D57, section 7.5). It is one pass per function, producing HIR₀. It does no optimisation.

### 7.1 Scope analysis first

A pure pass over each source file computes, for every binding: its kind, whether it is captured, whether it is assigned after capture, whether it is named by a potential direct-eval site's contract, and whether a dynamic scope can shadow it. The result decides each binding's `home` (section 4.5):

| Condition | Home |
|---|---|
| script-level `var`/`function` in sloppy or strict scripts | global |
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
| array literal | `newArray` with holes and spreads |
| template literal | `toString` of each substitution and `binary +` chain; tagged: `templateObject` then `call` |
| regexp literal | `regexp` |
| destructuring | `getProp`/iterator steps per ECMA-262 (array patterns use `getIterator`/`iterNext` and close the iterator on abrupt completion through a handler block that calls `iterCloseOnThrow`) |
| `for (const x of it)` | `getIterator`; loop: `iterNext`, `iterResultDone` branch, `iterResultValue`; `break`/`return` exits call `iterClose`; a handler block calls `iterCloseOnThrow` and rethrows |
| `for await (... of ...)` | same with `getIterator { async: true }` and an `await` after each `iterNext` and on close |
| `for (k in o)` | `forInStart`, loop on `forInNext` until `empty` |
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
| calls in tail position (strict) | `tailCall` terminator |
| `import { f } from "tsnc:intrinsics"` + `f(...)` | `intrinsic` (D8) |

### 7.3 Hints

Each instruction that reads a value whose TS type is known gets `hint`. Hints come from the checker (`checker.getTypeAtLocation`) mapped to `HType`: `number` → `{int32, double}`, a `number` the checker proves integer-valued from literal types → `{int32}`, `string` → `{string}`, an interface or class type → `obj: shapes [predicted]`, unions → joins, `any`/`unknown` → no hint. D28's own inference (section 8) adds hints where TS has none.

### 7.4 `finally` and completion records

A `finally` block is entered with two block parameters that together are the completion record of the protected region:

| Param | Type | Meaning |
|---|---|---|
| tag | `machine i32` | `0` normal, `1` return, `2` throw, `3 + i` the i-th `break`/`continue` target that crosses this `finally` |
| payload | `value` | the return value or the exception; `undefined` otherwise |

Every exit from the protected region jumps to the `finally` entry with its tag and payload (a throw arrives through the handler, which jumps with tag 2). After the `finally` body, a `switch` on the tag dispatches: fall through, return the payload (or enter the next enclosing `finally` with tag 1), rethrow the payload, or jump to the target. If the `finally` body itself completes abruptly, that exit simply does not go through the dispatch, which is exactly ECMA-262's rule that the new completion replaces the old one. The `machine i32` tag is the one place non-intrinsic code uses a machine type; H13 allows it for values whose only uses are `switch` terminators.

### 7.5 TypeScript-only constructs (D57)

tsnc lowers these itself, to the same JS semantics tsc's emit has, with hints kept on every node. "Exactly as tsc" is relative to the project's tsconfig (D69): the options that change tsc's emit change ours the same way (C9).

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
8. **Escape analysis (D3)**: flow-sensitive, per function after inlining. An allocation (`newObject`, `newArray`, `closure`, `boxNew`, `envNew`, `argumentsObject`, `restArray`) that does not escape is either scalar-replaced (its fields become SSA values; frame states get `virtual` slots) or marked for stack allocation (LIR `allocStack`). Escaping means: stored into the heap, passed to an unknown callee or a non-borrowed parameter, returned, captured, thrown, live across `yield`/`await`, or named by an eval contract. A box that step 5 removed from every contract usually stops escaping here and is scalar-replaced, which makes its binding SSA again.
9. **Future-read analysis and kills (D71, D73)**: section 16; places `kill` instructions.
10. **Dead code elimination** is part of every pass that makes code dead (H16), not a separate pass.

Perceus, borrow inference and the balance check run on LIR (section 10), because refcounts only exist there.

---

## 9. Lowering: HIR to LIR

A pure function per HIR function. Each HIR op becomes a fixed LIR sequence; the sequences below are the complete set of patterns.

### 9.1 Generic ops

Generic ops (`binary`, `getProp`, `call`, `toNumber`, `dyn*`, `getIterator`, ...) become an `invoke` of a runtime function with the same name (`rt_add`, `rt_getProp`, ...), arguments borrowed, result owned. Runtime functions are TS code in `packages/runtime` compiled by tsnc (D8). Generic `getProp`/`setProp`/`call` sites with an IC record lower to the inline IC sequence of section 6.2 with the runtime call on the miss path.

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
| `f.generic` | `(closure: ref borrowed, this: value, newTarget: value, argc: i32, a₀ a₁ a₂ a₃: value, rest: value) → value` | every call through a closure; adapts to `f.direct` (fills missing params with undefined, builds `arguments`/rest from the extra args) |
| `f.deopt` | `(state: raw) → value` | the deoptimiser only (section 11) |
| `f.coro` | coroutine body (generators, async) | the generator/async runtime |

The closure's `code` field points at `f.generic`. Parameter conventions in `f.direct` come from borrow inference (section 10.2); `f.generic`'s conventions are fixed: `this` and `a₀..a₃` borrowed; `rest` is owned and is `undefined` when `argc ≤ 4`, otherwise an internal array cell holding arguments 4 and up. JS-level tail calls go through `tailCall` to `f.generic`, all owned (section 13.4).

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

For each function, given each RC value's origin (owned: allocation, call result, `retain`, owned param, block param, `exnValue`; borrowed: borrowed param, `loadField`/`loadSlot`/`loadRaw` result, `staticCell`):

- An owned value is released immediately after its last use on each path (including the start of a successor block where it is dead), or consumed by that last use if the use consumes.
- A borrowed value used in a consuming position is retained just before that use.
- A borrowed value from a load stays valid only until the next instruction that may write the field it came from or free its base: any `storeField`/`storeSlot`/`clearField`/`clearSlot`, `release` of the base's owner, or any `invoke`. A borrowed load used after such an instruction is retained right after the load.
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
| consuming operand `a` (`release`, `releaseReuse`, `storeField`/`storeSlot`/`initField` val, owned call arg, `throw`, `return`, edge arg to an RC block param, `boxRef`/`unboxRef`) | remove one `a` | `a` ∉ `Own` |
| borrowing operand `a` | none | `a` is neither in `Own` nor a valid borrow |
| `boxRef`/`unboxRef` | remove operand, add result | operand ∉ `Own` and operand not a valid borrow (then the result is a borrow with the same validity) |
| `invoke` normal edge | after consumed args are removed, add the result | |
| `invoke`/`throw` unwind edge | `Own` before the terminator minus its consumed args | |
| `return v` | remove `v` (owned result) | `Own` ≠ ∅ after removing `v` |
| `tailCall` | remove all args | `Own` ≠ ∅ afterwards |
| `deopt s` | remove every slot of `s` marked `owned` | `Own` ≠ ∅ afterwards, or a `borrowed` slot is not a valid borrow |
| `suspend` | none (the frame keeps the values) | |
| `trap` | none | never (the process aborts; aborts are not exits for the census) |

A **valid borrow** at point p is: a borrowed parameter (valid everywhere); a `staticCell` (valid everywhere); or a value loaded from base b, where b is owned or a valid borrow at p, and no instruction on any path between the load and p may write the loaded field or free b (the same rule as 10.3).

At a join, every predecessor edge must yield the same multiset `Own` (after mapping edge args to block params). A block's `Own` from its first visited predecessor is the reference; any other predecessor (including loop back edges) that differs is a violation reported with both multisets.

The rule implies: every owned value is consumed exactly once on every path, nothing is consumed twice or after it is gone, and every exit (return, throw out of the function, tail call, deopt) leaves the function owning nothing. Exceptions are covered because every unwind edge is explicit in LIR.

---

## 11. Speculation and deoptimisation end to end

Decided: stack maps (D27), resume points after effects with self-describing frames (D53), the compiled generic twin (D54), static invalidation sets with no run-time policy (D55), and a deopt bundle on every call to a speculated function (D56). D55 says deopt overhead exists only in code size; section 18 (C2) shows where the stack-map path and D56 add run-time work, and what the alternatives cost.

### 11.1 Representation through the pipeline

| Stage | Form |
|---|---|
| HIR₀ | resume points (section 4.6); hints |
| HIRₛ | guards and `deopt` with `FrameStateId`; frame states with `outer` chains and virtual objects; `assumes` lists and `guardAssumption` (D55) |
| LIR | cold `branch` to blocks ending in `deopt`; `LFrameState` with encodings and ownership; every `invoke` of a speculated function's entry carries the caller's frame state for the resume point right after the call (D56) |
| LLVM IR | a cold block with `call @llvm.experimental.deoptimize(...) [ "deopt"(...) ]` followed by `ret`; every call to a speculated function carries a `"deopt"` bundle with the caller's state, so LLVM may inline anything and composes the states (LangRef, D56) |
| object file | a `.llvm_stackmaps` record per call with a deopt bundle (statepoint-style record, the deopt operands as locations); a deopt descriptor table (`tsnc_deopt`) |

### 11.2 The deopt bundle encoding (D53)

The bundle is a flat list of LLVM values, self-describing per frame so that composition by our inliner or LLVM's is plain concatenation, as LangRef requires of frontends: LLVM's inliner prepends the call site's bundle to every bundle in the inlined body, which yields frames outermost first.

```
"deopt"( i64 desc₀, <slots of frame 0>..., i64 desc₁, <slots of frame 1>..., ... )
```

`descᵢ` is a constant index into the module's deopt descriptor table:

```ts
type DeoptDescriptor = {
  func: FuncId;                       // generic twin to resume
  resume: ResumeId;
  deoptEntry: Symbol_;                // f.deopt
  slots: ({ enc: "value" | "int32" | "f64" | "bool"; own: "owned" | "borrowed" } | { enc: "virtual" | "const" | "callResult" })[];
  virtualObjects: { shape: Symbol_; layout: LayoutId; fieldCount: number }[];
};
```

`virtual` slots are followed in the bundle by the virtual object's field slots, depth-first. A `callResult` slot has no bundle operand: the deoptimiser fills it with the inner frame's result. A call site's bundle (D56) describes the caller's frame at the resume point after that call, so its own `callResult` slot is exactly where an inlined callee's result goes. Constants appear as stack-map `Constant`/`ConstIndex` locations, so they cost nothing at run time.

The generic twin also calls speculated functions, so its calls carry bundles too; their descriptors name the twin's own resume entries.

### 11.3 What happens at a deoptimisation

1. The speculated function `f` reaches a cold block and calls `@llvm.experimental.deoptimize`, which LLVM lowers to a call to `__llvm_deoptimize` (LangRef) with a stack map record for that call site. That the deopt bundle of a plain call or `llvm.experimental.deoptimize` call is lowered to a statepoint-format stack map record without `gc.statepoint` is from LLVM source (`SelectionDAGBuilder::LowerCallSiteWithDeoptBundle`), not from the docs; to prove on llvm-proof.
2. `__llvm_deoptimize` is a runtime function (TS, intrinsics). It finds its caller's frame with the platform unwinder (libunwind's cursor on Itanium targets, `RtlVirtualUnwind` on Windows; one abstraction with one implementation per platform), takes the return address, and looks up the stack map record by return address in a table built from every loaded image's stack map section (D62 for ELF).
3. It reads the record's locations (`Indirect [reg+off]` for spilled values, `Register` for callee-saved registers from the unwind cursor, constants inline), decodes the frames with the descriptors, boxes slots by `enc`, retains `borrowed` slots, and materialises virtual objects in order.
4. It calls the innermost frame's `f.deopt(state)`; the generic twin continues from the resume point. When it returns, the next outer frame's deopt entry runs with that return value in its `callResult` slot. The outermost result is the value `__llvm_deoptimize` returns, which `f` returns to its caller in tail position (LangRef's rule that `llvm.experimental.deoptimize` is followed by `ret`).
5. Nothing is counted, flagged or recompiled (D55). A site that deopts again simply takes the same path again; which sites exist is fixed at compile time.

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

### 11.5 The generic twin

HIR₀ of every function that has at least one deopt site is compiled a second time without speculation, as `f.deopt` (D54). Its entry block reads the `state` buffer and `switchInt`s on the resume id to a block per resume point, whose params are that point's `live` values. Code after the resume points is shared with the ordinary generic path, so the twin is one function with extra entries, not one copy per resume point. A function without deopt sites has no twin.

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

**Section and encoding.** Section `llvm_coroframemaps` (ELF, a C identifier so that `__start_`/`__stop_` exist, D62; the same option renames `.llvm_stackmaps`), `__LLVM,__coroframemap` (Mach-O), `.llvm_coroframemaps` (COFF); same per-object-format placement as `.llvm_stackmaps`. A local symbol `__LLVM_CoroFrameMaps` marks the start, as `__LLVM_StackMaps` does for stack maps (source, to prove on llvm-proof). Little-endian on little-endian targets, natural alignment, version 1:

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
    Slot[NumSlots] {
      u32  Offset             ; byte offset from the frame start
      u16  AddrSpace          ; which tracked address space
      u16  Size               ; bytes (8 for a pointer)
    }
  }
  padding to 8 bytes
}
```

The final suspend's index is included with the slots live there (normally none). The record is keyed by the resume function because the switch ABI stores it at offset 0 of every frame and a completed coroutine stores null there (LLVM Coroutines doc). JIT users (ORC, D45) get the section through a JITLink plugin, the same way stack maps are collected.

**Tests for the patch:** `llvm/test/Transforms/Coroutines/` IR tests checking the recorded offsets after CoroSplit (FileCheck on a debug dump), a CodeGen test checking the emitted section on x86-64 ELF, Mach-O arm64 and COFF, and tests for slot overlap where one offset holds a tracked value at one suspend and an untracked value at another.

---

## 13. Lowering: LIR to LLVM IR

### 13.1 Types

| LIR | LLVM |
|---|---|
| `int n`, `float n` | `iN`, `float`/`double` |
| `value` | `ptr addrspace(1)` (64-bit; immediates made with `inttoptr`) (D63) |
| `ref` | `ptr addrspace(1)` |
| `stack` | `ptr` (an `alloca`) |
| `raw` | `ptr` |
| `exn` | `ptr` (Itanium: the exception object from the landing pad) or `token` (funclets: the pad) |

### 13.2 Construct by construct

| Construct | LLVM 23 feature |
|---|---|
| tag tests, box/unbox | `ptrtoint`, integer ops, `inttoptr`; `!range` metadata on shape loads |
| `retain`/`release` | inline fast path (`static` bit test, add/sub on the rcword), cold call to `rt_free`/`rt_orcBuffer`; `release` of acyclic shapes skips ORC buffering |
| fields | `getelementptr` + `load`/`store` with TBAA tags per layout field |
| IC reads | plain loads from a private global per site (`IcData`); the data changes at run time, so no `!invariant.load` |
| guards | `br` with `!prof` branch weights to a cold block (also `cold` on the deopt call) |
| `deopt` | `@llvm.experimental.deoptimize` with a `"deopt"` operand bundle, then `ret` |
| `invoke` | `invoke` with a landing pad (Itanium) or a `catchswitch`/`cleanuppad` (funclets) |
| JS calls through closures | indirect `call`/`invoke` of `f.generic` with a fixed signature |
| `tailCall` | `musttail call` with `tailcc` on all JS entries (D61) |
| `suspend` | `@llvm.coro.save` + `@llvm.coro.suspend`, `switch i8` to resume/destroy/default (Coroutines doc, switched-resume lowering) |
| coroutine setup | `@llvm.coro.id` with a promise `alloca`, `@llvm.coro.alloc`/`coro.begin`, frame memory from `rt_coroAlloc`, `@llvm.coro.free`, `@llvm.coro.end` |
| `coroResume`/`coroDone`/`coroPromise` | `@llvm.coro.resume`, `@llvm.coro.done`, `@llvm.coro.promise` |
| frame maps | the forked CoroSplit with `"coro-frame-map"="1"` |
| intrinsics (D8) | the matching LLVM instruction or intrinsic per the intrinsic table |
| `trap` | `@llvm.trap` + `unreachable` |

### 13.3 Exceptions (D10, D38, D64, D65)

Targets and their EH lowering:

| Targets | Model | Personality | C++ ABI of `tsm::Exception` |
|---|---|---|---|
| Linux, macOS, other ELF and Mach-O | landing pads | `__gxx_personality_v0` | Itanium |
| x86_64-w64-windows-gnu (D65) | landing pads, unwinding over SEH | `__gxx_personality_seh0` | Itanium |
| x86_64-pc-windows-msvc (D65) | funclets | `__CxxFrameHandler3` | MSVC |

D38's "Itanium C++ exception ABI" holds on every target except windows-msvc, where the C++ ABI is MSVC's; D65 requires that target (C9 lists this).

**Landing-pad targets.** A JS throw is a C++ throw of `tsm::Exception` (holding the owned JS value) by the runtime function `rt_throw`. A LIR cleanup block becomes a `landingpad { ptr, i32 } cleanup` ending in `resume`. A catch block becomes a `landingpad` with two clauses, `catch ptr @_ZTIN3tsm9ExceptionE` and `catch ptr null` (catch-all, D64), then `__cxa_begin_catch`:
- selector = `tsm::Exception`: `exnValue` loads the JS value from it;
- otherwise (a foreign C++ exception, D64): `exnValue` returns a new `ForeignException` object (below).
`__cxa_end_catch` runs at `catchRet`.

**windows-msvc.** A cleanup block becomes a `cleanuppad` funclet ending in `cleanupret`; a catch block becomes a `catchswitch` with two `catchpad`s, one for the MSVC type descriptor of `tsm::Exception` and one catch-all, both left with `catchret`; every call inside a funclet carries the `"funclet"` operand bundle (LangRef). L7 and L8 are what make this mapping always possible.

**Foreign C++ exceptions (D64).** A JS `catch` receives an Error-like object whose `name` is the C++ type (demangled) and whose `message` is `what()` when the exception derives from `std::exception`, otherwise the empty string. The object holds a `std::exception_ptr` to the original. Throwing that object again (`throw e`, or a rethrow by a `finally`) rethrows the original C++ exception unchanged with `std::rethrow_exception`, so C++ code above sees its own type. This needs C++ in the runtime (`std::current_exception`, `std::exception`'s `what()`, demangling); it lives in libtsm's C++ part beside `tsm::Exception` (C9). The wrapper is a cell like any other, counted in the census, and dropping it releases the `exception_ptr`.

**Deopt inside handlers**: L9 forbids `deopt` in cleanup paths; a catch body that is speculated is normal code after `catchRet`, so `deopt` there is ordinary.

### 13.4 Tail calls

ECMA-262 proper tail calls (strict mode) need unbounded tail recursion. All JS entries use the `tailcc` calling convention and every generic entry has the same LLVM signature, so `musttail` is always legal between them (LangRef: `musttail` needs matching prototypes). Rule L10 makes the caller own nothing at the call, and borrow inference (10.2 c) makes the arguments owned, so no release runs after the call.

### 13.5 Stack maps and sections at run time

| Image kind | How the runtime finds `.llvm_stackmaps`, `.llvm_coroframemaps`, `tsnc_deopt` |
|---|---|
| Mach-O | `getsectiondata` per loaded image |
| PE/COFF | walk the mapped section table of each loaded module |
| ELF | the LLVM fork emits the sections under C-identifier names (`llvm_stackmaps`, `llvm_coroframemaps`) so the linker defines `__start_`/`__stop_` symbols (D62) |
| ORC JIT (D45) | a JITLink `ObjectLinkingLayer::Plugin` hands over the sections when an object is linked and removes them when its resource tracker is removed |

Each linked image may hold several concatenated blobs (one per object file); each blob's length follows from its header counts.

### 13.6 Symbols

Itanium mangling with the package name as the namespace (D23, D36): `_ZN<len><package><len><module path parts>...<len><name>E<params>`. Internal LIR functions (`.direct`, `.generic`, `.deopt`, `.coro`) get a fixed suffix inside the name part so the C++-visible export (section 14.3) is the only symbol with the plain name. On ELF targets each package library's symbols get an ELF symbol version named after the package version, through the version script tsm passes to the linker (D68); this is a link step, and the IR carries only the package and version of each function's module. A static link of two versions of one package is a link error (D68). The exact grammar belongs to the C++ header generator, not to this document.

---

## 14. Intrinsics, Node-API and C++ exports

### 14.1 `tsnc:intrinsics` (D8)

The runtime (TS) imports typed intrinsics. Each intrinsic is one row of a table that the HIR, the LIR and the TS declaration file all derive from (D67):

```ts
type IntrinsicDef = {
  id: IntrinsicId;
  name: StringId;                                  // TS export name, e.g. "load64"
  params: MachineOrJs[];                           // HIR operand types
  result: MachineOrJs | null;
  effects: { throws: boolean; allocates: boolean; reads: boolean; writes: boolean };
  lower: { k: "lop"; op: LOp["op"] } | { k: "llvm"; name: string } | { k: "runtime"; fn: RuntimeFnId };
};
type MachineOrJs = { k: "machine"; m: MachineType } | { k: "js" } | { k: "ref"; kinds: CellKind[] };
```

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

**Results (D66).** The result is converted to the hinted C++ type with no run-time check. The compiler must prove, on `f` specialised to the thunk's exact parameter types, that every value `f` can return has the hinted type; if it cannot, the export is a compile error naming the return that could not be proven. The proof is HIR type inference (D28) on the specialised body, whose types are facts. Which exports this rejects is C4.

---

## 15. eval: contracts and the in-process JIT (D45, D46)

### 15.1 Sites

A potential direct-eval site is a call expression whose callee is the identifier `eval` (not a member expression, not parenthesised into a comma) and which does not resolve to a binding that is certainly not the global `eval` (a local `let eval`, a parameter named `eval` in strict code, and so on). Each site becomes `maybeDirectEval { callee, args, contract }`. At run time, if `callee` is the realm's `%eval%` and the first argument is a string, it is a direct eval against the contract; otherwise it is an ordinary call (ECMA-262 PerformEval's rules).

Indirect eval, `new Function` and the other dynamic function constructors (`%GeneratorFunction%`, `%AsyncFunction%`, `%AsyncGeneratorFunction%`) compile against the global scope only. Their sites are every call whose callee may be one of those built-ins (by points-to: `globalThis.eval`, `(0, eval)`, `f.constructor`, `Reflect.construct(Function, ...)`). For D71 they are eval sites with a global-only contract (section 16). Whether D59's ahead-of-time compilation applies to them too is C5.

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
2. The LLVM module goes to an ORC `LLJIT` with JITLink, inside libtsm. Exception tables are registered with the EH-frame registration plugin on Itanium targets (Windows unwind registration: to prove on llvm-proof), stack maps, frame maps, deopt descriptors and contracts with tsnc's own JITLink plugin (section 13.5).
3. The result is a `code` cell that owns the JIT resources; every closure created by the eval code holds a reference to it. When its count reaches zero, the runtime removes its ORC resource tracker, which frees the code and unregisters its sections. Code cells count in the census (D4).

Linking (D60): one ORC resource tracker per eval compilation; a cache keyed by (source, contract) whose entries do not keep their code alive (C6); the JIT'd code references libtsm's runtime symbols only and reaches program state only through the contract's frame array. Eval code has no TS types, so its speculation uses D28's inference only.

### 15.6 Ahead-of-time eval (D59)

An eval is compiled ahead of time whenever the compiler can work out what its argument parses to. The mechanism, a shape choice listed as C5:

- Type inference carries an abstract string for each string value: a regular language over UTF-16 code units, built from literals, concatenation, `String(x)` of values with known kinds, and refinements from guards (`/^[a-z0-9]+$/.test(s)`, `typeof`, comparisons).
- For an eval argument with language `L`, the compiler runs the ECMAScript lexer automaton over `L`. If every string in `L` lexes to the same token sequence, and the only tokens that vary are string, numeric, template or BigInt literal tokens, the parse is determined: the eval's code is one AST whose varying literals become HIR values computed from the argument at run time (for `eval('"' + mystr + '"')` with `mystr` alphanumeric, the result is `mystr` itself).
- If the parse is determined, the eval is compiled ahead of time against its narrowed contract, behind the run-time check that the callee is the real `%eval%` (D59). Otherwise the JIT compiles it at run time.
- The narrowed contract (D72) is computed even when the parse is not determined: a binding `n` in scope is in it exactly when some string in `L` lexes to a token sequence with `n` as an identifier reference token, which is an intersection of regular languages and is decidable. Globals not known at compile time are covered the same way: if `L` can produce identifier tokens outside the names in scope, the contract includes "any global". If `L` is every string, the contract is every name in scope plus any global.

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
| native code (D9 addons, D24 hosts) | per C7 |
| frame states | their slots (a deopt path reads them) |

Continuations count: the caller's code after a return, pending jobs (promise reactions, timers, libuv callbacks), suspended generators and async functions, FinalizationRegistry callbacks, and exported entry points for as long as the host can call them (D39: until `tsm::Runtime` is destroyed).

### 16.4 Kills

When location L of object o is in FR just before point p and not just after it, and o is available at p as an SSA value, the pass inserts `kill` at p. The kill stores `empty` and releases the old value. That release is an ordinary `release` in LIR, so the balance rule (section 10.4) and the collector need nothing new. Globals are killed in the global object's slot. A location whose holder is not in hand at that point stays until a later kill point or until its holder dies (C3). H19 re-checks every kill.

### 16.5 Eval sites (D72, D73)

An eval site is one more possible future use of everything in its contract, and nothing else. A contract lists only what the site's possible inputs can name (D72, section 15.6). A binding or global named only by eval sites stays alive while one of those sites can still run, and is killed at its last use once none can (D73). How "no eval site that could name X can still run" is computed across functions and modules is C8. Indirect eval and `new Function` sites are eval sites whose contract is the global scope only (section 15.1).

### 16.6 The cycle collector, globals and the exit census

- **Cycle collector.** Dead references are cleared by kills, so ORC's trial deletion (D4) runs unchanged. A garbage cycle that was held only through killed locations has no outside count left and is collected. Weak runtime caches must not hold counts at all (C6).
- **Globals.** The global object is an ordinary cell, and each global is a location in it. `globalThis` enumeration and reflection read `propAny` of the global object, and unbounded eval sites read `globalAny`.
- **Census.** At exit no code can run, so nothing is live. The final collection and the zero-live-cells census (D4) are unchanged. The census cannot show that something was freed too late; testing that is C10.
- **Lifetimes that other decisions extend.** A value in a frame state is a future read until the next resume point. Under D56, the caller's state at every call to a speculated function is read by that call (C2). Contract boxes (D58) live while their sites can run (C8).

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
| Q10 LLVM inlining | D56: deopt bundle on every call to a speculated function |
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

## 18. Conflicts and questions for the user

Each item gives the options, what each costs, and a recommendation. The text above follows the decisions as written; nothing here is resolved.

### C1. Does D48's reading fit? (phis in HIR, block arguments in LIR)

- **A. As recorded.** It fits: optimisation passes get phis, and the balance rule keeps block arguments, where joins must agree. Cost: the shared skeleton is generic over two join forms. A HIR phi whose entries do not match its predecessors can be written down, which goes against principle 14; H3 catches it. Handlers and resume targets need the `caught` and `resumed` ops (section 4.4).
- **B. Phis in both IRs; the balance rule reads phi incoming lists.** Cost: illegal join states can be written in both IRs.
- **C. Block arguments in both** (the first draft). Cost: contradicts the recorded reading.

Recommendation: **A**.

### C2. D55 against D27 and D56: deopt costs more than code size

As decided, deoptimisation does run-time work:
1. At each deopt, the runtime steps the unwinder, finds the stack-map record by return address, decodes the locations, boxes values and materialises objects.
2. D56 lowers every call to a speculated function as a statepoint, which spills the caller's state before each such call even when nothing deopts. That cost is on the fast path, and it keeps those values alive across the call (D71).
3. At start-up, the runtime indexes each image's stack maps.

- **A. Keep D27 and D56, and read D55 as "no counters, flags or policy".** Cost: costs 1 to 3 stay.
- **B. Replace the stack-map deopt with a direct call.** A cold deopt block calls the twin's resume entry with the live values as arguments (`return f.deopt.rK(a, b, …)`). There are no stack maps and no unwinder. When LLVM inlines such a function, its deopt call's result becomes the inlined call's result, which is exactly the generic continuation, so D56's bundles are not needed and D53 frames collapse to one per site. Cost: replaces D27 and makes D56 moot; one resume entry per resume point that has a deopt site, and argument-passing code on cold paths (code size only).
- **C. Keep D27 and drop D56** (`noinline` on functions with deopt sites). Cost: contradicts D56; LLVM cannot inline those functions.

Recommendation: **B**. It is the only option where deopt costs nothing but code size.

### C3. D71's precision bar

"As soon as no code can access it" is undecidable in general.

- **A. Static kills only** (section 16.4): data is freed when the whole-program analysis proves the location dead and a handle to its holder is in hand. Cost: dead data with no handle at that point, or hidden behind imprecise points-to, lives until its holder dies.
- **B. A, plus a liveness-based tracing collection.** The collector follows only edges whose location is in the future-read set of code that can still run, using per-call-site maps emitted like stack maps. Cost: a tracing collector beside RC, maps at every call site, and much more machinery.

Recommendation: **A**, with D71 recorded as "to the precision of the analysis".

### C4. D66 and exports the compiler cannot prove

Some exports fail to compile. A result fails when it comes from `any`, `JSON.parse`, an unknown callback, a `Map.get`, an array element (possibly `undefined`), or anywhere tsc's own unsoundness (casts, `!`, covariant arrays) is what makes the hint true. The proof uses the thunk's exact parameter types, so `fib(n: number): number` passes. Which exports compile can change as inference improves.

- **A. D66 as decided.** The diagnostic points at the unproven return and suggests a narrowing (`typeof r === "number"`), which the proof then sees. Cost: some libraries do not export unchanged.
- **B. Fall back to a `napi_value` result with a warning.** Cost: the C++ signature depends on the prover; against D66.

Recommendation: **A**.

### C5. D59's analysis scope

- **A. Whole-program regular-language strings with a lexer check** (section 15.6), widened after a fixed number of steps so it terminates. Cost: a string-automaton domain and its compile time.
- **B. Constant folding plus character-class facts from guards, within one function.** Cost: misses strings built in other functions.
- **C. SMT string solving.** Cost: solver time limits make results depend on timing, which would break the byte-identical fixed point (D13).

Also: does D59 apply to indirect eval and `new Function`? Applying it costs nothing extra, because the mechanism is the same; not applying it leaves them to the JIT.

Recommendation: **A**, and **yes**.

### C6. Weak runtime caches under D71

IC entries, shape transition tables and the eval cache (D60) must not keep dead shapes, prototypes or code alive.

- **A. Weak with clearing on death.** A shape keeps back-pointers to the IC entries and transition slots that name it, and freeing the shape clears them. Eval-cache entries go when their code cell dies. Cost: back-pointer lists, and work when a shape dies.
- **B. Weak, validated on use** (generation numbers). Cost: an extra compare on every IC hit.
- **C. Strong.** Cost: violates D71.

Recommendation: **A**.

### C7. Native code as a future reader (D9, D24, D39)

Native code can read any global by name and any property of what it is given, and a C++ host can call exports until `tsm::Runtime` is destroyed.

- **A. Each native call reads everything reachable from its arguments, plus `globalAny`.** Cost: a program with addons keeps every global alive while any native call can run.
- **B. A, narrowed by analysing the addon bitcode** (D9 builds it) for `napi_*` calls with constant names. Cost: an analysis of LLVM IR inside tsnc; binary-only addons stay at A.

Recommendation: **B**.

### C8. Is an eval site still reachable? (D73, across functions and modules)

- **A. Whole-program static.** A link-time call graph plus continuations (jobs, generators, callbacks). Cost: needs the whole program; shared libraries (D22), JIT code and `import()` of unknown specifiers make everything reachable.
- **B. Per-module summaries combined at link time.** Cost: a summary format; less precise than A, with the same problem at library boundaries.
- **C. At run time, through refcounts.** Each closure whose function contains, or can create, an eval site holds that site's contract root: an object holding the site's boxes and the list of its globals. When the root dies, those globals whose static last use has passed are killed. Cost: one capture per such closure and a kill list per root. It is exact at run time and works across libraries and JIT code.

Recommendation: **C**.

### C9. Smaller items

- **D57 "exactly as tsc".** tsc's emit depends on tsconfig (`useDefineForClassFields`, `experimentalDecorators`, `emitDecoratorMetadata`, `preserveConstEnums`, `module`, `esModuleInterop`, `verbatimModuleSyntax`, `target`). **A.** Follow the project's tsconfig (D69) for every option that changes emit; cost: every combination needs tests. **B.** One fixed configuration; cost: differs from tsc for other configs. Recommendation: **A**.
- **D38 against D65.** windows-msvc throws `tsm::Exception` with MSVC's C++ ABI, not Itanium. **A.** Read D38 as "the target's C++ exception ABI"; cost: none. Recommendation: **A**.
- **D64 needs C++ in the runtime** (`what()`, `std::exception_ptr`, demangling), while the runtime is TS plus a small C shim. **A.** Put it in libtsm's C++ part beside `tsm::Exception`; cost: more C++ in libtsm. **B.** A C shim calling a C++ table; cost: indirection with no gain. Recommendation: **A**.

### C10. Testing D71's timing

The exit census (D4) cannot see an object freed late.

- **A. A test intrinsic `liveCells()`**, with tests that check counts after last uses. Cost: tests tied to exact counts.
- **B. WeakRef and FinalizationRegistry tests.** Cost: the spec allows collection but does not require it, and [[KeptAlive]] delays it to the end of the job, so tests are weak.
- **C. Nothing beyond the census.** Cost: D71 goes unchecked.

Recommendation: **A**.
