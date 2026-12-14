# Questions pending

Questions for the user from the codegen slice plan ([codegen-slice.md](codegen-slice.md)), the IR implementation (branch `ir`, b8d4384) and the early-error pass (branch `early-errors`, c8f5b0d). Each has options, their cost and a recommendation. Nothing here is decided.

## Codegen slice shape

### CS1. Language scope of the slice

The slice must compile and run real programs, and the runtime is written in the same subset plus intrinsics.

- **A. Core:** numbers, strings, booleans, `undefined`/`null`, operators, functions, control flow, objects, closures, exceptions, arrays and iteration, `console.log`, scripts (no modules). Units U1 to U6. Cost: no classes, generators, async, modules, RegExp, BigInt or Symbol in the slice.
- **B. A plus classes and modules.** Cost: two more units before the first test262 numbers; classes need home objects, `super` and fields.
- **C. A without arrays and iteration.** Cost: test262's harness (`compareArray.js`) and most real programs need arrays, so the slice runs fewer real programs.

Recommendation: **A**. Generators and async wait for the LLVM frame-map fork anyway (D29).

### CS2. Order of the pipeline stages

The design's full pipeline has passes (borrow inference, escape analysis, type inference, speculation, twins) that change speed, not behaviour.

- **A. Generic first:** the slice lowers HIR₀ straight to LIR (every JS op a runtime call, section 9.1), Perceus with every `direct`-entry parameter owned; borrow inference lands in U2; escape analysis, inference and speculation land in U8. Cost: slow code until U8; every function's direct entry has fixed owned conventions until borrow inference lands.
- **B. Every pass from U1.** Cost: the first running program waits for inference, speculation, twins and IG1/IG3; much more to debug at once.
- **C. Bottom-up:** runtime and LLVM emission from hand-written LIR first, frontend last. Cost: no real program runs until the end; hand-written LIR is thrown away.

Recommendation: **A**. Owned parameters are valid input to the balance rule (10.4), so nothing is replaced later; later passes only add.

### CS3. Future-read analysis (D71) in the slice

The collector filters edges by the liveness tables (FR sets, 19.1). The analysis that builds them (section 16) is whole-program and needs points-to.

- **A. Analysis first:** U7 lands before U1g, so the first collector already has narrowed tables. Cost: the first running program waits for points-to and FR.
- **B. Tables before analysis:** U1g emits the tables in their final format with every heap location in FR (the analysis's sound answer when it knows nothing). U7 narrows them and adds kills. The slice is not done until U7 lands. Cost: until U7, reachable-but-dead data is freed only at exit, so D71 tests (`liveCells()` timing) come with U7.
- **C. After the slice.** Cost: D71 is not part of "working" for the slice.

Recommendation: **B**. Same tables, same collector, same format; U7 changes only what the tables hold.

### CS4. Runtime packaging, linking and startup

- **A. One LLVM module:** tsnc compiles `packages/runtime` to bitcode once per target and profile (cached in `target/<profile>/`), links it into the program's module with the LLVM Linker before optimisation, emits one object, and links it with the C shim and libuv through the system C++ compiler driver (`c++`, or `$CXX`). The shim's `main` initialises the runtime, runs the script, runs the libuv loop until idle, then the final collection and the census (D39's order). Cost: whole-program compile of the runtime per program build (cached bitcode, but optimised again with the program).
- **B. libtsm as a shared library** (D22's default) holding the runtime, linked by each executable. Cost: runtime fast paths (`rt_*`) cannot inline into the program; D9's LTO of napi calls needs bitcode anyway.
- **C. A static runtime archive** per target. Cost: same lack of inlining as B; a second packaging path when libtsm becomes shared for C++ hosts (D24, D39).

Recommendation: **A**. It matches D9 (napi calls inline under LTO) and gives the future-read analysis (D71) the whole program. libtsm as a library for C++ hosts comes with D24.

### CS5. How the leak check reaches every test

- **A. The executable enforces it:** after the final collection, a nonzero census prints `tsnc: N cells leaked` plus one line per allocation site (from the D88 site ids) to stderr and exits with a fixed status (proposed 70). Every harness (e2e, test262, Node, differential) fails the test through the exit status with no extra wiring. Cost: the census runs in every build, release included (it is already in D39's destructor).
- **B. A side channel:** the census writes its count to a file descriptor named by an environment variable, and each harness reads it. Cost: every harness needs the wiring; a harness that forgets it passes leaking programs.
- **C. Census only in dev and test profiles.** Cost: release builds never check; a profile changes behaviour.

Recommendation: **A**.

### CS6. Building the realm

The global object, `Object.prototype`, `Function.prototype`, `console` and the other built-ins.

- **A. Built at startup** by runtime code, as ordinary counted cells; released at exit before the final collection. Cost: startup time grows with the built-ins (to be measured with D45's startup measurement).
- **B. In the image** as static cells (header `static` bit), immortal. Cost: static cells that point to heap cells need their own rule for heap counts and the census; D71 can never free an unused built-in.

Recommendation: **A**. The census then proves the realm's teardown too.

### CS7. Allocator and the slice's cell layouts

Section 19 fixes per-page side tables and allocation-order walks. Still open:

- **A. Size-classed pages:** 64 KiB pages, each holding cells of one size class (16-byte steps to 256 bytes, then powers of two to 16 KiB); larger cells get their own run of pages. Side tables per page: heap counts and trace state. Objects get exactly `inlineSlots` value slots from their shape (6.1) and an out-of-line slot array cell when they grow. Strings: header, length (u32), hash (u32, computed lazily, FNV-1a over code units), then the characters. Dictionary objects: an insertion-ordered open-addressing table cell.
- **B. Same pages, fixed 4 inline slots** for every object. Cost: wasted space for small objects, more out-of-line arrays for large ones, but one object layout.
- **C. malloc per cell plus a page registry** for allocation-order walks. Cost: malloc's own metadata and order are not ours; walking in allocation order needs a separate list.

Recommendation: **A**.

### CS8. Where the runtime's ABI is declared

Runtime functions need fixed LIR signatures (`RuntimeFn`, 21.3: conventions, effects), and runtime cells need `Layout` entries (21.3). Nothing says where their source is.

- **A. Typed TS tables in `packages/runtime`**, like the intrinsics table (D98): one `const` array of runtime functions (name, signature with conventions, effects) and one of layouts; the compiler checks each runtime function's compiled body against its declared effects and signature, and generates typed field accessors for runtime code. Cost: two more tables to keep in step with the code (the check catches drift).
- **B. Derived from the runtime's TS source:** signatures from branded machine types, conventions by borrow inference, effects inferred, layouts from `interface X extends Cell` declarations. Cost: the ABI moves when the code changes; TS types gain meaning in intrinsic modules.

Recommendation: **A**.

### CS9. Memory from the OS

- **A. The C shim maps pages** (`mmap`, `VirtualAlloc`) and the TS allocator does everything else. Cost: a small platform file per OS in the shim.
- **B. The shim calls `malloc` for page runs.** Cost: an extra allocator under ours.

Recommendation: **A**.

### CS10. When the cycle-collection scope runs

Section 19.5 says when a full trace starts, not when ORC's candidate buffer is collected. It must be deterministic (19.5).

- **A. Nim ORC's rule:** when the buffer passes a threshold, collect; the threshold doubles when a run frees little and resets when it frees much; also at each event-loop turn boundary when the buffer is non-empty. Cost: tuning constants.
- **B. Only at turn boundaries and at exit.** Cost: a long synchronous program holds every garbage cycle until it returns to the loop.
- **C. Fixed threshold.** Cost: quadratic work when many candidates survive.

Recommendation: **A**.

### CS11. Number to string

ECMA-262 Number::toString needs the shortest round-trip digits.

- **A. Ryu** (exact, no slow path). Cost: lookup tables in the runtime image (about 10 KiB).
- **B. Dragonbox** (exact, no slow path, smaller tables). Cost: a more complex port.
- **C. Grisu3** with a slow fallback. Cost: a fallback path (principle 2).

Recommendation: **A**.

### CS12. Constructs the slice does not compile yet

A program may use a construct whose unit has not landed.

- **A. A compile error** `not yet implemented: <construct>` with the span, from the frontend. The test fails at build. Cost: none beyond the honest failure.
- **B. Lower it to a runtime call that throws.** Cost: a program that never reaches the construct runs, but code paths exist that will be replaced.

Recommendation: **A**. It rejects valid input until the unit lands, which needs the user's OK under the "no fences" rule; it is honest state (principle 9) and disappears as units land.

## IR doc gaps found by the IR implementation

### IG1. `ResumeSig` is used but never defined

Section 21.1 gives `LModule.resumePoints: ResumeSig[]`, and 21.13 says it holds, "per (function, resume point) that a deopt site uses, the LIR types of its live values". No type is given: how an entry names its function and resume point, and whether it stores the twin's parameter positions. The `ir` branch (b8d4384) has no `ResumeSig` and still uses the old `resumeEntry` kind with `{ of, resume }` (verifyLir L12).

- **A.** `type ResumeSig = { func: FuncId; resume: ResumeId; live: { v: ValueId; ty: LType }[] }` (HIR₀ value ids, ascending), sorted by `(func, resume)`. The twin's parameters are derived as the union by `ValueId` (D85); nothing derived is stored. Cost: lookups search the array.
- **B.** Indexed by `FuncId`: `resumePoints: (ResumeSig[] | null)[]`, plus each twin's parameter list stored. Cost: stores derived data that must be checked against the union.
- **C.** Drop the module table; the twin's kind carries `{ k: "twin"; of; points: { resume; params: number[] }[] }` (indices into its signature). Cost: changes 21.1 and 21.13 as accepted in D99.

Recommendation: **A**.

### IG2. `IntrinsicDef.name` is a `StringId`, but in which string table?

Section 14.1 gives `name: StringId`. A `StringId` indexes `Module.strings` (2.1), which is per module, but the intrinsics table is one generated table for all modules (D67, D98) and is in neither `HModule` nor `LModule` (21.1). The `ir` branch passes the table to `verifyHir` as a separate argument; at b8d4384 it also sat in `LModule.intrinsics` and in the text form's module header, which the in-progress rebase removes. `lower: { k: "runtime"; fn: RuntimeFnId }` has the same problem: `RuntimeFnId` indexes the per-module `LModule.runtimeFns`.

- **A.** The table is one global constant passed beside modules. `name: string`, and the runtime lowering names its function by name, resolved to the module's `RuntimeFnId` when lowering. Cost: two plain strings in an IR table.
- **B.** Each module carries a copy of the table, with names interned in its own strings. Cost: a copy per module, printed in every text form and checked equal to the source.
- **C.** No name in the IR's `IntrinsicDef`; names live only in `packages/intrinsics` and the printer looks them up there. Cost: the text form depends on the table to print and parse.

Recommendation: **A**.

### IG3. H11 has no resume link at function entry and at block-start resume points

Section 4.6 puts resume points at the start of loop headers, handlers and suspension targets (`after = 0`), and its example (4.9) guards a parameter at the start of `b0` with state `fs0`. Section 21.7 defines the "current point" only through the `after` link of W/J instructions, with all predecessors agreeing at joins. So: the function entry has no resume point at all; at a block-start resume point no instruction carries the link; and at a loop header the back edge brings a different point than the entry edge, so "predecessors agree" fails exactly where the header's own point applies. Guards on parameters and loop-invariant guards in preheaders (section 8 step 6) therefore have no legal frame state. The `ir` branch resets the current point to null at every block start and skips the check while it is null (verifyHir.ts, the `current` variable), so H11 checks nothing for those guards.

- **A.** Add a resume point at function entry (block 0, `after = 0`), and give each HIRₛ block `entry: { func: FuncId; resume: ResumeId } | null` in its block extra: non-null exactly for blocks that carry a HIR₀ block-start point (entry, loop headers, handlers, suspension targets, and their images after inlining). H11: the current point at a block start is `entry` when set, else the value all predecessors agree on. Cost: one field per HIRₛ block that passes keep.
- **B.** A pure marker instruction `{ op: "point"; at: { func; resume } }` at those block starts. Cost: a pseudo-instruction that every pass must keep in place and DCE must not remove.
- **C.** Derive the link from an `origin: BlockId` per HIRₛ block. Cost: inlining and loop transforms break one-to-one origins.

Recommendation: **A**.

### IG4. Which table does a `BindingId` index?

Bindings are per function (`HFunc.bindings`, 4.5) and 21.3 only brands `BindingId`. But `EnvLayout.slots[].binding` (21.3) is module-level, and env slots are read from other functions (nested functions, importing modules); `ContractBinding.binding` (21.5) names bindings of enclosing functions, not the function that holds the eval site. The `ir` branch reads `func.bindings[cb.binding]` (verifyHir.ts, H14), so a contract naming an outer function's binding is checked against the wrong table.

- **A.** `BindingId` is module-wide: `HModule.bindings: Binding[]`, and `HFunc.bindings` becomes the `BindingId[]` it declares. Cost: one more module table.
- **B.** Per function, with every outside reference written `{ func: FuncId; binding: BindingId }`. Cost: two-part references in env layouts, contracts and `argumentsObject.mapped`.

Recommendation: **A**.

### IG5. Ownership of `boxInt32`, `boxF64` and `boxBool` results

Their result type is `value`, an RC type, so the balance rule needs each to be owned or a valid borrow. Section 5.3's effects table puts them in the row "unowned, or moves ownership"; 21.11 makes `valueConst` results static borrows but says nothing of `box*`; 10.3's origin list names neither. It matters where a boxed number is consumed: `return`, owned call arguments, and the deopt sequence (9.7 step 1 passes box* results to the twin's owned parameters). The `ir` branch's balance check gives them a fourth category, `immediate`, together with `valueConst` (balance.ts), which the doc does not have.

- **A.** Static borrows, like `valueConst` (21.11): a consuming use gets a `retain`, which folds away at run time because the operand is a known immediate. Cost: retains of immediates in the LIR text; LLVM lowering must fold them.
- **B.** Owned: consumed exactly once, released if unused (the release folds away). Cost: releases of immediates in the LIR text; same folding.
- **C.** A new category `immediate`: never in `Own`, consumable any number of times, no retain or release (what the branch does). Cost: a new rule in 10.3 and 10.4, and `valueConst` moves to it too.

Recommendation: **A**.

### IG6. LModule has no table of static cells

`staticCell { sym }` (5.3) names a cell in the image: a string literal, a static shape or a template object. `LModule` (21.1, and `lir.ts` at f3cd651) has no table that says what each symbol holds, so LLVM emission has nothing to emit for it. Facts that bind the answer: the header's `static` bit marks a cell as immortal and not counted by the census (3.2); `liveCells()` counts only non-static cells (19.6); `staticCell` results are borrows valid everywhere (10.3, 10.4); `retain`/`release` test the `static` bit and skip (13.2); static shapes keep mutable transition tables and IC back-pointers, both weak (6.2, D79).

- **A. One typed table.** `LModule.staticCells: StaticCell[]`, indexed by a new `StaticCellId`; `staticCell` takes `cell: StaticCellId` instead of a symbol, and the symbol is derived at emission. `StaticCell = { k: "string"; s: StringId } | { k: "shape"; shape: ShapeId } | { k: "templateObject"; cooked: (StringId | null)[]; raw: StringId[] }`. Layout: the normal two-word header (rcword with only the `static` bit set, count 0, site id 0; shape word pointing at a static shape), then the kind's own fields. Static cells point only at other static cells, so they are never traced and never get heap counts; the barrier skips them by the `static` bit. Strings and template objects go in a read-only section, `linkonce_odr` keyed by content so equal literals fold across modules; shapes go in a writable section (their transition tables and back-pointer lists change at run time). Cost: a new id type and a change to the op in 5.3.
- **B. The same table, keyed by symbol.** `staticCell` keeps `sym`, and `LModule.staticCells` maps each symbol to its contents. Cost: two names for one cell (symbol and contents), checked to agree; the symbol is a string inside the IR.
- **C. No table; derive from existing tables.** String cells from `LModule.strings`, shapes from `LModule.shapes`, template objects from a new template-site table, with symbols made by a naming rule. Cost: `staticCell` still carries a symbol string that must match the rule, and the verifier cannot check it against a typed source.

Recommendation: **A**. Mutable static objects (`ProtoRef.staticObject`, a prototype in the image) would point at heap cells once JS adds properties; they are left out until CS6 is answered (CS6 recommends building the realm at startup, which leaves no mutable static cells).

### IG7. L15 rejects RC results from `select` and `intrinsic`

L15 (5.7) lists the only producers of RC types; `select` is not listed, and `intrinsic` is covered only if "call results" includes it. Section 21.11 does not mention either. At f3cd651, `verifyLir.ts` takes the list literally (`RC_PRODUCERS` has neither `select` nor `intrinsic`), so both are L15 errors. But `balance.ts` at the same commit gives `select` an `alias` result (borrows both operands) and every `intrinsic` result `owned`. The verifier and the balance check disagree, and the doc settles neither.

`select`:
- **A. Allowed; the result is a borrow of both operands,** valid while both are owned or valid borrows; Perceus keeps both operands alive until the result's last use, and a consuming use gets a `retain`. Cost: a borrow with two sources in 10.3 and 10.4.
- **B. Forbidden on RC types** (L4): lowering writes a branch with an owned block parameter instead, and LLVM turns it back into a `select` after retains and releases fold. Cost: more blocks in LIR.

`intrinsic`:
- **C. Never an RC result in LIR.** An intrinsic whose result is `js` or `ref` lowers, at HIR to LIR, to the LIR op or runtime call that produces it (`loadRaw` then `retain` for a reference held through a raw pointer, section 14.1; `callRuntimeNT`/`invoke` for runtime lowerings), so L15 stays exact and no op turns a raw word into a reference. Cost: such intrinsics need a `lop` or `runtime` lowering, never `llvm`.
- **D. Allowed, with a declared convention:** `IntrinsicDef.result` gains `conv: "owned" | "borrowed"`, L15 lists `intrinsic`, and L15's "no op turns a `raw` or integer into a `ref` or `value`" gets an exception for intrinsics (only in intrinsic modules, L11). Cost: an exception to the rule that makes interior pointers impossible (D104).

Recommendation: **B** and **C**. Both keep L15's list exact and need no new ownership kinds; the branch's `alias` and `owned` cases in `balance.ts` go away.

## Early errors

### EE1. tsnc's own early errors overlap TypeScript's diagnostics

D100: tsnc has its own early-error pass written against the spec; the TS-code table keeps only unambiguous codes. On branch `early-errors`, `packages/tsnc/src/early-errors.ts` is the table (74 TS codes, for example TS1104 `continue` outside a loop, TS1102 `delete` of an identifier in strict code, TS2480 `let` as a name), and every TS diagnostic with one of those codes is fatal and carries `negative: {phase: "parse"}` (docs/diagnostics.md on that branch). Codes that also cover legal JS (TS1117, TS2300, TS2393, TS2451) stay out of the table and are warnings (D70). The pass itself is not written yet; `harness/test262/negative-gap.json` lists 2584 of 8988 negative test262 variants still accepted.

A pass written against the spec reports every early error, so for each table code the same mistake is reported twice: once by TypeScript (with a TS code) and once by tsnc (code `null`). For an ambiguous code it is worse: TypeScript's warning (for example TS2451 on a redeclared `let`) and tsnc's error point at the same span with different levels.

- **A. Report both.** Cost: two errors for one mistake in every table case; users and the harness see duplicates.
- **B. The pass covers only what the table cannot** (ambiguous codes and rules TypeScript never reports). Cost: the pass is not the spec's rule list; which rules it holds depends on what TS 6.0.3 reports and moves with every TS patch.
- **C. The pass covers every rule and owns the error.** When a TypeScript diagnostic in the table (or an ambiguous code) has the same span as a tsnc early error, it becomes a `note` child of tsnc's error instead of a separate diagnostic. The gap check fails if a table code fires with no tsnc error at that span (the pass missed a rule). The table then lists which TS codes are early errors, for that pairing. Cost: span matching between two reporters; the table's role changes from deciding fatality to pairing.

Recommendation: **C**. One error per mistake, the spec rules in one place, and the check makes a missed rule a test failure instead of a silent gap.
