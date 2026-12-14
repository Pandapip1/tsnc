# Questions pending

Open questions for the user. Each has options, their cost and a recommendation. Nothing here is decided.

Answered and removed: CS1 to CS12, IG1 to IG5 and EE1 (DESIGN.md D115 to D132).

## IR

### IG6. Static cells: the table, and how the realm gets into the image (reworked for D120)

`staticCell { sym }` (5.3) names a cell in the image, but `LModule` (21.1, and `lir.ts` at f3cd651) has no table saying what each symbol holds, so LLVM emission has nothing to emit. D120 puts the whole realm in the image as static cells, and section 24 of docs/ir.md now gives the rule for references from static cells to heap cells (they are heap edges, filtered by FR; static cells are roots of the full trace; the exit sweep clears them). That replaces the earlier recommendation that static cells point only at other static cells; it still holds in the image as built, since heap references appear only through run-time stores. Three things are open: the table's form, where the realm's contents come from, and how the runtime finds the mutable static cells (which ST3 and ST4 also touch).

Table form:
- **A. One typed table.** `LModule.staticCells: StaticCell[]`, indexed by a new `StaticCellId`; `staticCell` takes `cell: StaticCellId`, and the symbol is derived at emission. `StaticCell` is a sum: `string`, `shape`, `templateObject`, `object` (shape plus initial slot values, each an immediate or a `StaticCellId`), `function` (shape, the runtime function it runs, initial slots), `array`. Cost: a new id type and a change to the op in 5.3.
- **B. Keyed by symbol.** `staticCell` keeps `sym`; the table maps symbols to contents. Cost: two names for one cell, checked to agree; a string inside the IR.

Where the realm's contents come from:
- **C. A declarative realm table in `packages/runtime`** (typed TS, like D122's tables): each built-in object with its prototype, properties, attributes and the runtime function behind each built-in function. The compiler turns it into `StaticCell`s. Cost: the realm is described twice in spirit (the table and the code behind each function), and the table must follow ECMA-262's property lists exactly; a test compares it with the spec's property tables.
- **D. A snapshot:** the runtime's realm-building code runs at compile time on the simulated heap (section 14.1), and the resulting cells are written into the image. Cost: the compiler runs runtime code; the simulated heap must match the real layouts bit for bit; the snapshot is only as deterministic as that run.

Finding mutable static cells:
- **E. A run-time section** `tsnc_staticroots` (C-identifier name, found as in section 13.5) listing the address of every mutable static cell in image order; the root walk scans it in order. Cost: one more section per image.
- **F. All mutable static cells contiguous** in one writable section, walked cell by cell using each cell's shape for its size. Cost: section placement must keep them together; walking needs every static cell's size from its shape.

Recommendation: **A, C and E**.

### ST1. WeakRefs and FinalizationRegistry at the exit sweep

Section 24.4: the exit sweep frees every heap cell held only by the realm. Section 19.2 clears WeakRefs to freed cells and queues FinalizationRegistry jobs at the end of every sweep. Node does not run FinalizationRegistry callbacks when the process exits.

- **A. Clear WeakRefs, drop the jobs** at the exit sweep, as Node behaves. Cost: none visible; registered cleanups never run at exit.
- **B. Run the queued jobs, then collect again** until nothing new is queued. Cost: code runs after the program's end, unlike Node, and may allocate; the exit may loop.

Recommendation: **A**.

### ST2. Realms created at run time

D120 puts the realm in the image. `$262.createRealm()` (test262) and ShadowRealm need new realms while the program runs.

- **A. Clone the image's realm** into heap cells when a realm is created: same contents, ordinary counted cells, freed like any data. Cost: a deep copy of the realm per created realm; two representations of realm objects (static and heap) that all built-in code must handle, which it already must, since user code stores heap objects next to built-ins.
- **B. Build it from the same declarative table** (IG6 C) at run time. Cost: a second path that turns the table into cells, beside the compiler's.

Recommendation: **A**.

### ST3. Which static cells the root walk scans

Section 24.3: static cells are always live, so a full trace must scan their fields. Sections 19.1 and 19.4 have no such step today.

- **A. Scan every mutable static cell** in each cycle's root walk. Cost: work proportional to the whole realm (thousands of cells) every cycle, even when few of them hold heap references.
- **B. A remembered set kept by the barrier:** a store of a heap reference into a static cell adds the cell to a set (once); the root walk scans only the set. Cost: one more test in the barrier for stores into static cells (the `static` bit of the holder), and the set itself.

Recommendation: **B**. It keeps the root walk proportional to what the program touched.

### ST4. How static cells count as roots

Sections 19.1 and 19.4 say roots come from counts (refcount above heap count) and that no root locations are needed. Static cells have no counts (24.1), so as written they are never roots, and their heap edges would never be scanned.

- **A. A second root set:** 19.1 and 19.4 change to "roots come from counts, plus the static cells" (all of them, or ST3's remembered set). Cost: a second root mechanism, written into both sections.
- **B. The `static` bit means an infinite count:** a static cell is a root by 19.1's own rule (its refcount always exceeds its heap count), so 19.1 and 19.4 stay as they are; what remains is finding static cells, since the root walk visits pages in allocation order and static cells are not in pages (ST3 decides which ones it visits). Cost: one sentence in 19.1; the root walk gains the static area (or the remembered set) as one more region it visits.

Recommendation: **B**. One root rule, read from the counts, as the design already says.

### ST5. Which image holds the realm when shared libraries are loaded

D120 puts the realm in the image. D22 and D101 make every package a library, shared by default, and D118 links the runtime's bitcode into each executable's module. If each shared library also carries the runtime and a realm, one process has several realms and several heaps, which is wrong.

- **A. The realm and the runtime live in the executable.** Shared libraries are linked without the runtime and import its symbols (the realm's cells, the runtime functions), which the loader resolves to the executable's copies. Cost: a library cannot be loaded into a process whose executable was not built by tsnc (a C++ host, D39) unless that host links the runtime itself.
- **B. The realm and the runtime live in one shared library, libtsm,** which the executable and every library link. Cost: D118's single module per executable loses the runtime (runtime fast paths cannot inline into the program across the library boundary); C++ hosts link libtsm.
- **C. A in executables, B for C++ hosts:** an executable carries the runtime; a C++ host links libtsm instead. Cost: two packagings of the runtime.

Recommendation: **A**, with the C++ host case asked again when D39's `tsm::Runtime` is built.

### IG7. L15 rejects RC results from `select` and `intrinsic`

L15 (5.7) lists the only producers of RC types; `select` is not listed, and `intrinsic` is covered only if "call results" includes it. Section 21.11 does not mention either. At f3cd651, `verifyLir.ts` takes the list literally (`RC_PRODUCERS` has neither `select` nor `intrinsic`), so both are L15 errors. But `balance.ts` at the same commit gives `select` an `alias` result (borrows both operands) and every `intrinsic` result `owned`. The verifier and the balance check disagree, and the doc settles neither.

`select`:
- **A. Allowed; the result is a borrow of both operands,** valid while both are owned or valid borrows; Perceus keeps both operands alive until the result's last use, and a consuming use gets a `retain`. Cost: a borrow with two sources in 10.3 and 10.4.
- **B. Forbidden on RC types** (L4): lowering writes a branch with an owned block parameter instead, and LLVM turns it back into a `select` after retains and releases fold. Cost: more blocks in LIR.

`intrinsic`:
- **C. Never an RC result in LIR.** An intrinsic whose result is `js` or `ref` lowers, at HIR to LIR, to the LIR op or runtime call that produces it (`loadRaw` then `retain` for a reference held through a raw pointer, section 14.1; `callRuntimeNT`/`invoke` for runtime lowerings), so L15 stays exact and no op turns a raw word into a reference. Cost: such intrinsics need a `lop` or `runtime` lowering, never `llvm`.
- **D. Allowed, with a declared convention:** `IntrinsicDef.result` gains `conv: "owned" | "borrowed"`, L15 lists `intrinsic`, and L15's "no op turns a `raw` or integer into a `ref` or `value`" gets an exception for intrinsics (only in intrinsic modules, L11). Cost: an exception to the rule that makes interior pointers impossible (D104).

Recommendation: **B** and **C**. Both keep L15's list exact and need no new ownership kinds; the branch's `alias` and `owned` cases in `balance.ts` go away.


### IG8. The text form in the code differs from sections 4.9 and 5.8

At f3cd651 the printer and parser are generated from one schema per op: every field prints by name in type-definition order, for example `%5 = binary o="<" a=%3 b=%4 hint=js(prims={boolean} obj=none) @0:3..10` and `int(bits=32)`. Sections 4.9 and 5.8 specify a hand-written syntax: `cmpNum lt %4, %5`, `i32`, `func @f #3 normal(strict, thisMode=strict, ctor=none) (...)`, `fs0 = f#3@r2 [%3]`, `value borrowed`. Both forms round-trip; they are different languages.

- **A. Change the doc to the schema form.** Sections 4.9 and 5.8 describe the generic rule (field names, order, value syntax) and their examples are regenerated by the printer. Cost: longer lines; reviewers read `int(bits=32)` instead of `i32`.
- **B. Change the code to the doc's syntax:** a hand-written printer and parser per op and per type. Cost: about 200 ops and types written twice (print and parse), each a place for round-trip bugs that the schema form cannot have.
- **C. Schema form with short spellings:** keep the generated codec, but the schema declares a short spelling for types and for positional fields (`i32`, `binary < %3, %4`), and the doc is updated to whatever the schema prints. Cost: the schema language grows positional fields and aliases.

Recommendation: **C**. It keeps round-trip by construction and gives reviewers the short forms. The doc examples are regenerated from the printer either way.

### IG9. How an intrinsic's `ref` operand or result is typed in HIR

`MachineOrJs` (14.1) has `{ k: "ref"; kinds: CellKind[] }`. At f3cd651, `fromMachineOrJs` (hirTypes.ts, line 76) maps every `ref` to `T_OBJECT`, a JS object of any kind. The doc does not say how a `ref` is typed in HIR. `CellKind` includes kinds that are not JS objects: strings (`stringFlat8`, `stringFlat16`, `stringRope`), `symbol`, `bigint`, and internal kinds (`box`, `env`, `shape`, `code`, `iterRecord`, ...). Typing a string cell as an object is wrong, and internal kinds have no JS type at all.

- **A. Map by kind to JS types:** object kinds to `anyObject` (`function` to `callable`, `array` to `array`), string kinds to `{string}`, `symbol` to `{symbol}`, `bigint` to `{bigint}`; an intrinsic whose `ref` lists an internal kind is invalid. Cost: runtime code cannot pass shapes, boxes or envs through intrinsics as typed cells; it must use `raw`.
- **B. A new HIR type `{ k: "cell"; kinds: CellKind[] }`** for intrinsic code only (H13, like `machine`), lowered to LIR `ref` with the same kinds. A `cell` of JS kinds converts to a JS value by an explicit intrinsic. Cost: one more HType variant and its subtyping rules.
- **C. Keep `T_OBJECT` and restrict `ref` in intrinsics to object kinds.** Cost: no typed string or internal-cell intrinsics; runtime string code works on `raw`.

Recommendation: **B**. The runtime needs counted references to internal cells (shapes, boxes, envs) in typed form; `raw` would hide them from Perceus (section 14.1).

### IG10. `for-in` tests for `empty`, which H17 forbids (IR agent Q-A)

Section 7.2 lowers `for (k in o)` to a loop on `forInNext` until it returns `empty`, so the loop tests `r === empty`. H17 forbids `empty` as an operand of any JS op, with an exception only for `forInNext`'s consumers, and `binary ===` is a JS op.

- **A. A new pure op `isEmpty v`** returning a boolean, allowed on any value including `empty`. Cost: one more op.
- **B. Special-case H17** for `===` against `empty` when the operand came from `forInNext`. Cost: a special case in the verifier (principle 1).
- **C. `forInNext` returns a pair** (done flag, key) as a tuple. Cost: a tuple in HIR, which D48 gives only LIR.

Recommendation: **A**.

### IG11. `newArray` and `intrinsic` carry a resume link they may not need (IR agent Q-B)

Section 21.7 gives every HIRₛ instruction with effect W or J an `after` link. `newArray` has W or J only with spread elements, and an intrinsic's effects come from its table row, so both keep the type `ResumeLink | null` and the verifier decides per instance.

- **A. Split `newArray`** into a plain form (no spread, no link) and a spread form (always a link), and give `IntrinsicDef` an effect class that says whether calls need a link. Cost: two changes.
- **B. Split `newArray` only;** intrinsics keep the nullable link checked against their table row. Cost: the nullable link stays for one op.
- **C. Neither.** Cost: two ops whose link presence is checked, not typed.

Recommendation: **B**.

### IG12. Which HIRₛ blocks may start a fresh resume point (IR agent Q-C)

D129 gives HIRₛ an entry resume point and per-block `entry` links. The IR agent reads it as: a block may start a fresh point when its `entry` names a HIR₀ block-start point. The reviewer notes this keys the exemption from "predecessors agree" on the HIR₀ point named, not on the HIRₛ block itself, so a pass could attach a block-start point to any block.

- **A. The agent's reading,** keyed on the HIR₀ point. Cost: a block can claim a point it does not correspond to.
- **B. An explicit HIRₛ-to-HIR₀ block map** that passes maintain; a block may start a fresh point only if it maps to the HIR₀ block that owns that point. Cost: every pass that splits, merges or duplicates blocks keeps the map.
- **C. No join agreement:** every block start is a fresh point. Cost: H11 checks much less.

Recommendation: **B**, if passes can keep the map (inlining and loop transforms are the hard cases); otherwise A.

### IG13. The points-to analysis and call graph for H18 and H19 (IR agent Q-D)

H18 (invalidation sets) and H19 (future reads), and very likely the race analysis (D133, R1), need points-to and a call graph. The doc does not say which analysis.

- **A. Andersen-style, context-insensitive, with allocation sites as abstract objects;** eval sites and native calls point to `foreign` plus whatever their arguments reach. Cost: imprecise across shared helper functions.
- **B. A plus one level of call-site context.** Cost: more time and memory; better precision for helpers and factories.
- **C. Steensgaard (unification).** Cost: fast but coarse; more false conflicts for D133 and fewer kills for D71.

Recommendation: **A**.

### IG14. What "raw-typed arithmetic" in L11 means (IR agent Q-E)

L11 restricts `raw`-typed arithmetic to intrinsic modules, but `iarith` takes integer operands only (21.9), so there is no raw arithmetic to restrict.

- **A. It means `conv` to or from `raw`** (pointer to integer and back), which only intrinsic modules may do. Cost: none; the rule says what was meant.
- **B. Allow `iarith` on `raw` operands** in intrinsic modules. Cost: a new typing rule.
- **C. Delete the phrase.** Cost: pointer and integer conversions are allowed everywhere, which L15 (no interior pointers) does not want.

Recommendation: **A**.

### IA1. Which package owns `IntrinsicDef`, `MachineType` and `CellKind` (U1a agent)

`packages/intrinsics` generates the table and the IR in `packages/tsnc` reads it; `tsc -b` forbids a cycle between the two packages.

- **A. `packages/intrinsics` owns them,** and `packages/tsnc` imports them. Cost: the IR's types are split across two packages.
- **B. A new types-only package** both import. Cost: one more workspace.
- **C. All IR types move to `packages/intrinsics`.** Cost: the IR leaves the compiler package.

Recommendation: **A**.

### IA2. A `lop` lowering cannot name which variant of an op (U1a agent)

`lower: { k: "lop"; op: LOp["op"] }` names an op like `iarith` but not its variant (`add`, width), so one row cannot say "this intrinsic is `iarith add` on `i32`".

- **A. A template LOp with argument indices:** the row holds a partial LOp, with the intrinsic's arguments filled in by position. Cost: a template type per op.
- **B. Name LLVM instructions** (`add i32`) instead. Cost: bypasses LIR, so the LIR verifier and Perceus do not see what the intrinsic does.

Recommendation: **A**.

### IA3. Intrinsic names (U1a agent)

- **A. One row per op and width:** `add32`, `add64`, `load32`. Cost: a long table.
- **B. Overloaded names** resolved by argument types. Cost: overload resolution in the frontend.

Recommendation: **A**.

### IA4. TS types in the generated declarations (U1a agent)

Proposal: `i1` to `i32`, `f32` and `f64` as branded `number`; `i64` and `ptr` as branded `bigint`; integers signed; `js` as `unknown`; `ref` waits on IG9.

- **A. Accept.** Cost: unsigned arithmetic is written with explicit intrinsics.
- **B. Separate unsigned brands** (`u32`, `u64`). Cost: twice the integer types.

Recommendation: **A**.

### IA5. Retain and release for references held through raw pointers (U1a agent)

Section 14.1 needs them for runtime code that keeps references in raw memory.

- **A. `retainRaw`/`releaseRaw` runtime functions.** Cost: a call each.
- **B. New LIR ops for intrinsic modules only.** Cost: more LIR ops and verifier rules.
- **C. `loadRef`/`storeRef` at the boundary:** a reference read from raw memory comes back as a borrow (`loadRaw`) and is retained with the ordinary `retain`; storing goes through a barriered store. This is IG7 C. Cost: depends on IG7.

Recommendation: **C if IG7 is answered C, otherwise A**.

### IA6. C calls (U1a agent)

The shim and libuv are C. An intrinsic row needs a way to call a C function.

- **A. A new lowering `{ k: "c"; symbol }`,** emitted as an `External` (21.3). Cost: one more lowering kind.
- **B. C functions declared as runtime functions** in D122's tables. Cost: runtime functions that are not written in TS sit in the TS runtime's table.

Recommendation: **A**.

### IA7. Where `liveCells()` is counted (U1a agent)

- **A. A `runtime` lowering,** resolved by name against the runtime module (D128); the count lives in the runtime, and the test of the intrinsic moves to U1f/U1g. Cost: none beyond the move.
- **B. The simulated heap counts cells itself** in the Node build. Cost: a second count that can disagree with the real runtime.

Recommendation: **A**.

## Slice

### SM1. SMT inside the slice or after it

The user said "the incremental tracer and SMT can come after the slice". D115 ends the slice with self-hosting, and D133 says tsnc's own source must pass the race proof. If the race analysis uses the solver (R1 B or C), the solver is inside the slice. The plan makes U16 (solver) and U17 (race analysis) conditional on this answer.

- **A. The solver comes into the slice** for the race analysis only (eval narrowing, D78, stays after the slice). Cost: the slice grows by the solver integration (D93 to D95), and self-hosting waits for it.
- **B. The race analysis in the slice without a solver** (R1 A, a list of commutative forms). Cost: principle 1 (a list of instances); more of the self-host set fails until the general proof lands.
- **C. Self-hosting first; the race proof on tsnc's own source after the slice.** Cost: the slice ends with a compiler that D133 has not checked.

Recommendation: **A**.

### RT1. A built-in that has not landed, reached at run time

D126 makes an unimplemented construct a compile error. A built-in is different: `[].flat()` before U12 is ordinary syntax reaching a missing method at run time, and `globalThis.eval(s)` reached dynamically cannot be found at compile time. D45 says eval has no "unsupported" error.

- **A. A run-time error naming it:** the built-in exists and throws `Error: not yet implemented: Array.prototype.flat` (and the same for eval until D45 lands). Cost: extends D126's exception to run time; needs the user's OK like D126.
- **B. The built-in is absent:** `[].flat` is `undefined`, so the call throws a `TypeError` as on an engine without it. Cost: the failure names no missing built-in; tests that probe for features see them as absent, which is what an older engine does.
- **C. A compile error when points-to shows the built-in may be reached,** else A. Cost: points-to over-approximates, so many programs that never reach the built-in fail to compile.

Recommendation: **A**, as the run-time side of D126; it disappears as U12 and D45 land.

### MOD1. Computed `require` and `import()` of modules not in the image

D118 links one module per executable. The census lists computed `require`/`import()` sites in the self-host set (census.md, "Module graph"; TypeScript has one computed plugin `require`). At such a site the target is known only at run time.

Both computed sites in the self-host set are unbounded: `typescript.js:8405` loads a plugin by a path from the configuration, and `@npmcli/config/lib/index.js:292` loads a module by a computed name. Both sit inside `try`, so the program goes on when the load throws.

- **A. Bounded targets compiled ahead of time, unbounded ones through the JIT,** the same rule as eval (D59, D72): every module a bounded specifier can name is compiled into the image; an unbounded site loads the source at run time and compiles it through ORC (D45). Cost: the JIT (D45) comes after the slice, so both self-host sites wait for it, and U18 waits for D45, against D115's slice.
- **B. Bounded targets ahead of time; unbounded sites a compile error** until D45 lands (D126). Cost: tsnc cannot compile its own source, so U18 is blocked inside the slice, against D115.
- **C. Every module the package could contain** compiled in. Cost: large images; wrong for paths outside the package, which is exactly what the plugin path is.
- **D. Bounded targets ahead of time; an unbounded site throws at run time** a catchable error naming the specifier (`not yet implemented: loading uncompiled module "<spec>"`) until the JIT lands, then becomes A. Both self-host sites are inside `try`, so tsnc and tsm still run; a TypeScript plugin or an npm config module that is not in the image fails to load with that error. Cost: a run-time error where Node would load the module, until D45 (like RT1, it needs the user's OK as D126's run-time side).

- **E. D, except that a target resolving to a `.json` file is loaded at run time** by reading and parsing it (`JSON.parse`), as Node's loader does for `.json`, with no compilation. `@npmcli/config/lib/index.js:292` is such a site: `require(join(this.npmPath, 'package.json')).version`. Cost: a run-time file read and parse; JSON is data, so no JIT is involved.

What tsm loses under D against E: under D the npm config site throws, its `catch` leaves `npm-version` out of the defaults, so tsm's configuration lacks npm's version (anything that reads the `npm-version` config value sees it unset). Under E it gets the version, as under Node. The TypeScript plugin site (`typescript.js:8405`) loads JavaScript, so it behaves as D under both until the JIT lands.

Recommendation: **E**, becoming A for JavaScript targets when D45 lands. It is the only option that lets the slice end with self-hosting (D115) without a fence at compile time, and it loses nothing Node would load at the JSON site. Its run-time error for uncompiled JavaScript needs the user's OK, like RT1.

### LC1. `liveCells()` when e2e programs also run under Node

D17 runs each e2e program under Node and compares exit status, stdout and the first stderr line. Under Node, `tsnc:intrinsics` is the Node build on a simulated heap (14.1), which cannot count Node's own objects.

- **A. `liveCells()` checks never reach output:** programs use them only in assertions that exit nonzero on failure; the Node build returns the same value from both intrinsics (0), so the assertions hold and the output matches. Cost: the Node run checks behaviour only, never memory; the intrinsics return a meaningless constant under Node.
- **B. Programs that call `liveCells()` do not run under Node.** Cost: a list of excluded programs (principle 3).
- **C. The Node build counts objects** with `FinalizationRegistry` and `--expose-gc`. Cost: counts Node's objects, not cells; the numbers differ, so the checks cannot be compared.

Recommendation: **A**.

### CS13. The RegExp engine

The census finds 403 regexp literals in the self-host set (U11). ECMA-262 defines RegExp matching as backtracking semantics; how it is implemented is open.

- **A. A compiler from pattern to bytecode plus one backtracking interpreter** in the TS runtime, used for literals and for `new RegExp` alike. Cost: interpreted matching is slower than native code.
- **B. Literals compiled ahead of time** to native code through tsnc (the pattern becomes HIR), dynamic patterns through A's interpreter. Cost: two engines that must agree on every pattern.
- **C. Literals ahead of time, dynamic patterns JIT-compiled** through the same pattern-to-HIR compiler and ORC (D45). Cost: dynamic patterns need the JIT in libtsm, which lands with eval, after the slice.

Recommendation: **A** for the slice: one engine, one behaviour. C can replace it later as one engine compiled two ways.

## Races (D133)

D133: every pair of concurrently pending async activities must commute (same state and same observable behaviour in every order the scheduler allows), or compilation fails with a diagnostic naming both activities and the object. The read-write question is dropped: under commutativity a read whose result depends on another activity's write counts exactly when it changes state or output (D133). Two edge cases that commutativity alone does not settle remain, as R5 and R6.

How much of tsnc's own source this touches: tools/lang-census/census.md's table "Write sites that concurrent activities could race on" gives, per group, an upper bound on write sites without points-to (syntactic write targets, call sites and sites that may run code implicitly) and the syntactic write targets directly inside async functions.

### R1. Shape of the analysis

Parts that every option shares: activities are the code between suspension points (async function segments between `await`s, promise reactions, callbacks, timer and I/O handlers); a may-happen-in-parallel relation over them is built from the job graph (an activity started after another's result is awaited is ordered after it); each activity's read and write footprint comes from points-to and the heap locations of section 16; pairs with disjoint footprints, and no shared observable channel (R2), commute without further work.

For pairs whose footprints overlap:
- **A. A fixed list of commutative update forms:** increments and decrements by constants with no read of the value in between, insertion into a Set or Map whose iteration order no future read observes (FR, section 16.3), writes of the same value, `min`/`max` updates, bitwise or/and. Anything else is an error. Cost: a list of special patterns (principle 1); real code that commutes for other reasons fails.
- **B. A general proof:** encode both orders of the two activities' overlapping effects symbolically and ask the solver (D78) whether the resulting states and the observable outputs are equal, under the deterministic budget (D82, D94); `unknown` is a compile error. Increments, unordered set insertion and same-value writes are proven by this, not listed. Cost: solver time per overlapping pair; more compile errors when the budget runs out; needs theories for the heap (arrays over locations) beyond D93's strings and regexes.
- **C. B for the order of the whole set of pending activities** rather than pairwise. Cost: exponential in the number of activities; pairwise commutativity already implies every order is equal when each pair commutes on every reachable state.

Recommendation: **B**. It is the general mechanism; A would be a list of instances.

Solver: B and C need the solver (D78), so with D133 they pull it into the slice (SM1); A does not.

### R2. What counts as observable

Each channel is either observable (an order difference there is a race) or not.

- **A. What leaves the process, per channel, plus the final state:** the byte sequence on stdout, on stderr, written to each file, and sent on each connection, each separately; the exit status; the program's state when it goes idle. Not observable: interleaving between different channels (stdout against a file), timing, and the order of collector work (finalizer callbacks are activities themselves, so their own writes are checked like any other). Cost: two activities each printing a line race unless their lines are equal; programs that log from concurrent tasks fail.
- **B. A, but console output is not observable.** Cost: stdout order differs from run to run without an error; D17's differential tests then see nondeterministic output.
- **C. A, plus the relative order across channels.** Cost: almost every concurrent program that writes a file and logs fails.

Recommendation: **A**.

### R3. The soundness boundary

What tsnc cannot see at compile time:

- **Eval (D45, D82).** An eval site whose input is bounded (D72, D78) has a known footprint. An unbounded site may read and write everything in its contract and every global.
  - **A.** An unbounded eval site inside an activity writes its whole contract and `globalAny`; any concurrent activity touching those is a compile error. Cost: unbounded eval in async code mostly fails to compile.
  - **B.** Check at JIT time: the JIT runs the analysis on the eval'd code against the program's recorded activity summaries and throws if it races. Cost: a run-time error, not the compile error D133 asks for.
- **C++ hosts calling exports (D24, D39).** The host calls exported functions at event-loop turn boundaries, in an order tsnc cannot see.
  - **C.** Each export is an activity that may run at any turn boundary, concurrent with every pending activity and with every other export, and must commute with them. Cost: exports that share state with pending async work fail.
  - **D.** The host's call order is the host's responsibility; exports are not checked against each other. Cost: not a proof.
- **Node-API addons (D9, D80).** Addons rebuilt from source have their effects read from bitcode (D80); binary-only addons may write everything reachable from their arguments and globals; threadsafe-function callbacks are activities.
  - **E.** Use D80's narrowed effects; binary-only addons write everything they can reach. Cost: binary-only addons used from concurrent code fail to compile.

Recommendation: **A, C and E**. Each keeps the proof sound; the cost is compile errors where tsnc cannot see.

### R4. Declaring an order, and where the analysis sits in the plan

Order:
- **A. No declarations.** Order comes only from the program: awaiting one activity before starting another (`await a(); await b();`) already makes them sequential, so they are never concurrent. Note: a lock or queue does not help under D133, because it removes interleaving but leaves the arrival order, and with it the outcome, to the scheduler. Cost: none in the language; code that needs a fixed order must await in sequence.
- **B. An ordered queue primitive** in `tsnc:sync` whose operations run in program order of enqueueing, which the analysis knows. Cost: a new library primitive; only helps when the enqueue order is itself fixed.
- **C. An assertion that the order does not matter** (an escape hatch). Cost: not a proof; contradicts D133's "if we can't prove, compile error".

Placement (tsnc's own source must pass, D115):
- **D. A slice unit after future reads (U7) and coroutines,** before self-hosting; from then on the check runs on tsnc's own source in CI. Cost: self-hosting waits for the solver integration (D78) and the analysis.
- **E. After the slice.** Cost: the self-hosted compiler is not checked; contradicts D133's "tsnc's own source must pass it".

Recommendation: **A and D**.

Solver: D puts the race analysis in the slice, and with R1 B or C that brings the solver into the slice too (SM1). E keeps both after the slice.

### R5. Which orders count as possible

ECMA-262 fixes the order of promise jobs: two async functions that never wait on I/O or timers interleave the same way on every conforming engine. ECMA-262 has no timers; Node fixes their order (deadline, then creation order for equal deadlines). Only I/O completions, timers with different deadlines and host events have an order that depends on the implementation or the environment.

- **A. Only implementation-dependent orders count.** Activities whose order ECMA-262 fixes (promise job order) or Node fixes (same-deadline timers in creation order, `nextTick` before promise jobs) are sequential, not concurrent. Cost: code that is correct only because of spec job order passes, even if a later edit to an unrelated await would reorder it.
- **B. Every pair not ordered by an await or data dependency counts,** even when the spec fixes their order. Cost: more compile errors; `Promise.all` over pure computations must commute.

Recommendation: **A**. It matches the user's "depending on the implementation".

### R6. Constructs that are order-dependent by design

`Promise.race`, `Promise.any`, a timeout racing an operation, and cancellation flags (one task sets `cancelled = true`, another checks it) exist to observe which activity finished first. Under D133 their outcome is not commutative whenever it changes state or output.

- **A. They are races like anything else:** compile error when the winner affects state or output. Cost: timeouts and cancellation cannot be written in a program tsnc accepts, unless the outcome is the same either way.
- **B. The winner's identity is allowed to differ** when the program handles both outcomes, as an exception to D133. Cost: an exception to the requirement; the analysis must decide what "handles both outcomes" means.

Recommendation: **A**, since D133 has no exception; the user may want B for timeouts.

## Event loop

### EL1. Deterministic scheduling instead of an event loop (user idea, to evaluate)

The user: "Consider also not using a 'true' event loop and instead for things that return a promise because they are actually async-able (like http), we instead make a condvar (or equivalent), then move on. If we have no more work to do, we sleep until the condvar wakes us up. For example, sending off a bunch of http requests at the same time could simply be compiled deterministically as 'send off all the http requests then while at least one isn't done, sleep', rather than as an event loop."

**How it pairs with D133.** D133 proves that concurrent activities commute. Once they do, every order gives the same state and output, so the compiler may pick one fixed order and the program becomes deterministic by construction. Real I/O then decides only when a wait ends, never what runs next.

**What it must still match:**
- **ECMA-262 job order.** Promise reactions run in FIFO order of enqueueing, and test262 observes it (logs from interleaved `then` chains). That order is fixed by the spec, so it is not a choice the schedule can make (R5 A treats spec-fixed orders as sequential). Every option keeps the spec's job queue; only the order in which I/O completions enter it is free.
- **Node's phases.** `process.nextTick` before promise jobs, then timers, I/O callbacks, `setImmediate`, close callbacks; Node's test suite checks these relative orders. A fixed schedule must be one that Node could produce. Node itself is not deterministic in places (`setTimeout(0)` against `setImmediate` in the main module), so a fixed pick is allowed there.
- **libuv** (the current decision) stays as the I/O layer in every option: it issues the requests, owns the sockets, files, timers and child processes, and a "sleep until the condvar wakes us" is `uv_run` with `UV_RUN_ONCE` until the awaited request completes. Nothing replaces libuv; what changes is who decides which completion JS sees next.
- **Code the compiler cannot see** (eval'd code, D45; C++ hosts calling exports, D39) creates promises, timers and requests at run time, so its schedule cannot be fixed at compile time.
- **A dynamic number of tasks is covered** (user: "promise.all on an array.map async sending off http requests still can be compiled to a single loop + wait"). `Promise.all(arr.map(async x => fetch(x)))` compiles to a loop that issues every request, then one wait until all of them have completed; the continuations then run in a fixed order (array order), which D133's commutativity makes safe. The same holds for any fan-out whose tasks are all started before the first wait, however many there are.
- **What that pattern does not cover**, and what the scheduler does for each:
  - *Tasks spawned from inside continuations* (a crawler that fetches a page and then fetches its links). The set of tasks grows while others are pending. The scheduler keeps a queue of pending requests in issue order; each continuation runs when its request completes and it is the oldest pending one, and any requests it starts join the end of the queue. The order is fixed by the program and its inputs, not by timing.
  - *Servers and other unbounded sources* (accepting connections, reading stdin, signals). The events are external input with no end. The scheduler handles them in the order they arrive at the process, which is input, not a scheduling choice; each handler must commute with every other pending activity (D133). Determinism means the same input sequence gives the same run.
  - *Timers whose delays depend on data.* Timers fire in deadline order, then creation order for equal deadlines, as Node does; the deadlines come from the clock, so this order is input like an arrival.
  - *Code the compiler cannot see* (eval, C++ hosts): its tasks enter the same queue at run time, in issue order.

**Delivery order can hang where Node finishes.** If completions are delivered in issue order, or all at once after a wait-all, then a request whose completion depends on what a younger task does after its own completion never completes: request 1 is a read on a socket whose peer answers only after request 2's continuation sends something. Node runs request 2's continuation as soon as it completes and finishes; issue order waits for request 1 forever. The compiler cannot rule this out when the peer is outside the process. A wait-all is safe exactly when the continuations it defers issue no I/O (their effect summary has none): then no completion can depend on them.

**Requests and sources.** Issue-order delivery needs a line between operations that complete once (requests: a file read or write, a connect, one HTTP request and its response, a child's exit) and operations that complete many times (sources: `data` events on a stream or socket, child IPC messages, stdin, accepted connections, signals, intervals). A stream read that the program pulls chunk by chunk (`fs.read` with an offset) is a request per chunk. Whether event-emitting streams count as sources (delivered in arrival order) or as a request per chunk is EL1's sub-question (a) below.

Options:
- **A. Full static scheduling.** The compiler emits loops of issues followed by waits for every async pattern, as in the `Promise.all` case. It reaches every fan-out and fan-in, of fixed or dynamic size. Cost: spawning from continuations, servers, data-dependent timers, eval and C++ hosts cannot be fixed at compile time, so they would be compile errors (a fence, D16 and D45); and it can hang where Node finishes, whenever a deferred continuation issues I/O that another request's completion waits for.
- **B. One scheduler, issue-order delivery, specialised where the schedule is known.** The runtime scheduler keeps the spec's job queue and Node's phases and delivers I/O completions in issue order, sleeping in libuv until the next one in that order arrives; where the compiler can compute the schedule (fan-out started before its first wait), it inlines the same scheduler as A's loop-and-wait. Cost: the same hang as A; head-of-line delay; a specialisation pass to build and verify.
- **C. One scheduler, arrival-order delivery, specialised where provably equivalent.** The scheduler keeps the spec's job queue and Node's phases and delivers completions in arrival order, as Node does, so it never hangs where Node finishes. The compiler inlines A's loop-and-wait form only where the deferred continuations issue no I/O; that condition is sufficient for the inlined form to change no completion, not necessary. Costs:
  - **It mostly declines the user's idea.** In the user's own example the continuation after `fetch` reads the response body, which is I/O, so the loop-and-wait form does not apply; most real fan-outs read a body, a file or a socket after their first await.
  - **Outputs can differ between runs.** Arrival order changes when allocations happen, so collection points change (19.5), and with them when `WeakRef.deref` starts returning `undefined` and when FinalizationRegistry callbacks run. A program whose output depends on those differs between runs. D133 does not cover this: it is about concurrent activities' writes, not about the collector.
  - **It breaks 19.5's promise** that the same program with the same input runs the same increments and frees the same cells at the same points, which D13 and D17 rely on. 19.5 would have to say "the same input and the same I/O arrival order". This does not threaten the self-hosting fixed point (D13): typescript.js 6.0.3 has no `WeakRef` or `FinalizationRegistry`, tsm's sources and npm dependencies have none either, and a `WeakMap` cannot observe when its keys are collected, so collector timing cannot reach the compiler's output. The exposure is in user programs that use `WeakRef` or `FinalizationRegistry` across async work.
- **D. Keep the plain event loop.** Arrival order, no specialisation. Cost: as C, without the compiled fan-out.

Sub-question (a), only if B is chosen: event-emitting streams count as **(a1)** sources, delivered in arrival order (cost: their handlers' order varies), or **(a2)** a request per chunk, in issue order (cost: more cases that can hang).

Interaction with the memory machinery:

| | A | B | C | D |
| --- | --- | --- | --- | --- |
| Leak census (D119) | runs after the last wait | runs when the scheduler is idle | runs when the scheduler is idle | runs when the loop is idle |
| Cycle collection at turn boundaries (D124) | no turns exist; each wait becomes the boundary | each scheduler step is a boundary, in a fixed order | each scheduler step is a boundary, in arrival order | turn boundaries in arrival order |
| `liveCells()` timing (D92, 19.5) | deterministic | deterministic for the same inputs | varies with I/O arrival order (19.5 would change) | varies with I/O timing |
| A program that hangs where Node finishes | possible | possible | never | never |

Recommendation: **C**. No option keeps all three of: never hanging where Node finishes, 19.5's determinism for async programs, and the user's compiled loop-and-wait in real code. B's hang is a silent behaviour difference from Node on valid programs, which is a known gap (principles 3 and 5) that D17's differential tests would flag; recommending it would be recommending a gap. C behaves as Node does, its cost is confined to collector timing in programs that use `WeakRef` or `FinalizationRegistry` across async work, and it changes one promise in 19.5. B remains the user's option, but only as an explicit exception the user approves, like RT1, MOD1 D and MERGE1: the hang would be written into B's semantics, not left as an unknown. C mostly declines the user's idea; that is stated above, not hidden. Either way it needs D133 (R1) first and decides the shape of U13's job queue.

## Early errors

From the early-error pass (branch `early-errors`, 71a9cce).

### EE2. "Same span" in D132 fails for 2559 test262 variants

D132 turns a TypeScript diagnostic into a note under tsnc's early error when both have the same span. In 2559 test262 variants they report the same mistake at different spans (TypeScript points at a token, tsnc at the whole construct, or the reverse), so the TS diagnostic stays a separate error and the gap check counts a miss.

- **A. Exact spans:** tsnc's pass reports at the span TypeScript uses. Cost: tsnc's spans follow TypeScript's choices rule by rule, not the spec's.
- **B. Containment:** the TS diagnostic becomes a note under the innermost tsnc early error whose span contains it. Cost: a TS diagnostic inside a larger unrelated tsnc error is attached to it.
- **C. Same line.** Cost: unrelated errors on one line pair up.

Recommendation: **B**.

### EE3. test262 tests for proposals that are not in ECMA-262

293 negative variants test proposals (`import.source`, `import.defer`) that are not part of ECMA-262 yet. tsnc rejects that syntax, so these negative tests pass, and the positive tests for the same proposals fail.

- **A. Count them as they come out:** the negative tests pass, the positive ones fail. Rejecting syntax that ECMA-262 does not have is the correct behaviour for an ECMA-262 implementation today, so the passes are not accidental. Cost: when a proposal joins ECMA-262, tsnc must implement it, and until then its positive tests count as failures.
- **B. Implement the proposals now.** Cost: work on syntax that may still change; D16 covers ECMA-262.
- **C. Report them separately** as neither pass nor fail. Cost: removes 293 variants from the count, which breaks D16 ("nothing is excluded from test262 up front") and principle 3 (no exemptions).

Recommendation: **A**. Every test counts, and each result is correct for what ECMA-262 says today.

### EE4. Early errors in modules reached only through `import()`

A module that is loaded only by a dynamic `import()` and contains an early error: today tsnc reports a compile error for the whole program. In JS, the program runs and the `import()` promise rejects with a `SyntaxError`.

- **A. Compile error** (current). Cost: rejects programs that JS runs, for example one that never takes the `import()` path.
- **B. A rejected import at run time:** the module is compiled to a stub whose evaluation rejects with the `SyntaxError`, and the compiler reports the error as a warning. Cost: a compiled stub per broken module.

Recommendation: **B**, as JS does.

### EE5. How a file's goal (script or module) is decided

TypeScript 6 with `module: nodenext` treats every file as a module, CommonJS files included, so its early errors for module code (strict mode, `await` as an identifier) apply to files that Node runs as scripts or as CommonJS.

- **A. Node's rules:** `.mjs` and `.cjs` by extension, `.js` by the nearest `package.json` `type`, ESM syntax detection as Node 26 does; tsnc's pass uses that goal, and TypeScript's module-only diagnostics on non-module files become notes. Cost: the goal can differ from what TypeScript assumes.
- **B. TypeScript's view:** every file is a module. Cost: rejects valid sloppy scripts and CommonJS files, which test262 and npm packages contain.
- **C. The tsconfig decides** (`moduleDetection`). Cost: settings can make tsnc disagree with Node about the same file.

Recommendation: **A**.

## Tooling and process

### MAC1. tsnc's minimum macOS version

The macOS proof fails three link checks on the ld warning "built for newer macOS (27.2) than being linked (14.0)": the objects tsnc emits name the running OS version, while the toolchain links for an older deployment target.

- **A. The toolchain's deployment target:** tsnc emits for the target the linker uses (for example `arm64-apple-macosx14.0` from nix's `MACOSX_DEPLOYMENT_TARGET`). Cost: the minimum follows the toolchain, not a decision.
- **B. A fixed minimum the user picks,** set in the target triple and passed to the linker. Cost: one more setting to keep with the toolchain.
- **C. The running OS version.** Cost: binaries do not run on older macOS; the linker warning stays unless the toolchain matches.

Recommendation: **A**.

### NIX1. How the flake gets the patched LLVM

The LLVM fork Pandapip1/llvm-project `ours` is llvmorg-23.1.5 plus e603d6083d (coroutine frame maps, D29). Every option rebuilds LLVM, about 20 minutes on edamame for X86 and AArch64.

- **A. Override `llvmPackages_23`** with the fork as its source. Cost: the flake depends on the fork's repository.
- **B. A patch file in tsnc,** `nix/llvm/coro-frame-maps.patch`, applied to nixpkgs' LLVM 23.1.5. Cost: the patch is copied from the fork and must be kept in step with it.
- **C. A or B, plus a binary cache on edamame** (nix-serve or attic) later, so other machines download the build. Cost: a service to run.
- **D. Build LLVM outside nix.** Cost: the toolchain is no longer reproducible from the flake.

Recommendation: **B** now, **C** later.

### NIX2. Which LLVM targets the build includes

- **A. All targets,** as nixpkgs builds them. Cost: about twice the build time; the cross-object proof covers only the targets tsnc tests.
- **B. Only tsnc's targets now:** X86 and AArch64, plus what the Windows targets (D65) need. Cost: D113 adds 32-bit ARM and RISC-V later, each a rebuild.

Recommendation: **B**, widened when D113's targets start.

### MERGE1. May `ir` merge before H18 and H19 exist?

H18 (invalidation sets) and H19 (future reads) wait on points-to (IG13). Merging `ir` now leaves two section 4.8 rules unimplemented on main, which needs the user's explicit OK (principle 3: no known gaps).

- **A. Merge now,** with H18 and H19 as backlog items that land with U7 and U8. Cost: main carries a verifier that checks two rules fewer than docs/ir.md says.
- **B. Wait** until IG13 is answered and H18 and H19 are built. Cost: everything that depends on `ir` (every unit) waits.

Separately, IG10 must be answered before any merge: the `forInAndTdz` test is red until then.

Recommendation: **A**, once IG10 is answered and fixed; it unblocks U1 while H18 and H19 have no user yet (nothing produces `kill` or `guardAssumption` before U7 and U8).


## Linking and startup

From the U1h agent (branch `u1h-shim-link`, 08a026c).

### LK1. Who owns `main` and D39's order

D39 fixes the order: initialise, run, final collection, census. Something has to call those steps.

- **A. tsnc emits `main` in the program's module,** calling runtime entry points written in TS (initialise, run, final collection, census). The C shim stays OS glue only, and C++ hosts (D39's `tsm::Runtime`) call the same entry points. Cost: the compiler emits one more function per executable.
- **B. A C `main` in the shim** that calls the runtime. Cost: startup logic in C, a second place for D39's order besides the C++ host.

Recommendation: **A**.

### LK2. How the shim is built once U1f exists

U1h lands with or after U1e and U1f, so there is no interim build path to decide.

- **A. Compiled on every link,** about 0.3 s per program. Cost: that time on every build and every e2e test.
- **B. Built once as an archive** by the `packages/runtime` workspace build, and linked from there. Cost: one more build output that must stay in step with the shim's sources.

Recommendation: **B**.

### LK3. Whether the link-only test stays once U1e lands

The U1h branch tests the link step with a hand-written `.ll` file compiled by stock `llc` from `llvmPackages_23`, linked with the shim and libuv. Once U1e lands, tsnc emits objects itself.

- **A. Keep it as a separate link test:** the hand-written `.ll` keeps testing the shim, libuv and the `c++` driver on their own, so a link failure is told apart from an emission failure. Cost: `llc` stays in the dev shell (switching to the patched LLVM with NIX1), and a second test of the link step beside the e2e tests.
- **B. Replace it by tsnc's own emission:** the e2e tests (U1i) are the link test. Cost: a link failure shows up as an e2e failure, mixed with everything else that can fail between source and executable.
- **C. Keep it, but generate the `.ll` with tsnc** from a fixed LIR program. Cost: it no longer isolates the link step from tsnc's emission.

Recommendation: **B**. Every e2e test links, so the link step stays tested on every run with no second test path or extra tool; the e2e runner's report names the failing stage (build, link or run), which keeps link failures distinguishable.

### LK4. Finding libuv

The U1h agent finds libuv through pkg-config, the same way D21 finds ICU, and added pkg-config to the flake.

- **A. pkg-config,** as for ICU (D21). Cost: pkg-config must be present wherever tsnc links.
- **B. A path tsnc is configured with** (flag or `tsm` field). Cost: a second way of finding C libraries beside D21's.
- **C. libuv vendored and built with the runtime.** Cost: a copy of libuv to keep current; a second build system in the repo.

Recommendation: **A**, confirming what the agent did.

### EE6. How tsnc decides sloppy or strict for JS input

TypeScript 6 deprecates `alwaysStrict: false`. Today the early-error pass reads that option (early-errors/index.ts:161), and the gap check sets `ignoreDeprecations` to get sloppy code, which silences a checker.

- **A. Spec rules only, for every input:** strictness comes from the Module goal, `"use strict"` directives and class bodies; no tsconfig option is read. Cost: a `.ts` script without a directive runs sloppy, unlike what tsc 6 emits.
- **B. Follow TypeScript 6: every file is strict.** Cost: valid sloppy JS (`with`, Annex B functions, legacy octal) is rejected, against D16; about half the test262 sloppy variants fail.
- **C. By file kind:** `.ts`, `.mts`, `.cts` are always strict (TypeScript 6 has no sloppy TS); `.js`, `.cjs`, `.mjs` follow the spec rules; no option is read. Cost: two rules to explain. The gap check then runs test262 as `.js` files, which also stops TS-only parses such as `a < b > (c)` as a generic call from applying.

Recommendation: **C**.

### EE7. `await` in a class field initializer: the spec text against a staging test

test262 `staging/sm/fields/await-identifier-module-3.js` is `async () => class { x = await 1 }` in a module, marked as a parse error. In the current draft, FieldDefinition's Initializer takes [?Await] from the enclosing class (ClassElement[Yield, Await] to FieldDefinition[?Yield, ?Await]), and no early-error rule forbids `await` or `yield` there, so by the spec text it is valid. Engines and the staging test reject it; TypeScript reports TS1308.

- **A. Follow the spec text and accept it.** The staging test stays a recorded divergence, and TS1308 there stays unowned under D132. Raising it with TC39 as a likely spec bug needs the user's approval to send.
- **B. Follow the engines and the staging test:** add a rule that a field initializer has no [Await] or [Yield]. Cost: a rule the spec does not contain, with no clause to cite (against D100).

Recommendation: **A**, with the TC39 report queued for approval.

### EE8. Which Unicode data tsnc uses

The early-error pass's RegExp pattern check and identifier rules (ID_Start, ID_Continue) must not use the host's data (principle 7, D115). ECMA-262 asks for the latest Unicode version.

- **A. Pin one Unicode version's UCD files,** downloaded by URL with checksums (PropertyAliases, PropertyValueAliases, DerivedCoreProperties, DerivedGeneralCategory, Scripts, ScriptExtensions, emoji-data, emoji-sequences and the string properties); a script in the repo generates compact range tables, which are committed. Bumping the version is one line plus regeneration.
- **B. The `@unicode/unicode-<version>` npm package** (as regexpu uses). Cost: an extra large dependency, no parsing code of our own.
- **C. The system ICU tsnc links for Intl.** Cost: the data depends on the build host's ICU version; not reproducible.

Recommendation: **A**, with the latest released Unicode version; runtime RegExp (CS13) and identifier handling use the same generated tables.

### WIN1. Minimum Windows version for the shim's page mapping

From U1h (`u1h-shim-link` 4671aa5). Mapping aligned 64 KiB page runs that can be partly unmapped, as on Linux, macOS and FreeBSD, needs VirtualAlloc2 placeholders (Windows 10 1803 or later).

- **A. VirtualAlloc2 placeholders:** any page run can be unmapped page by page, the same on every OS. Cost: Windows 10 1803 or later.
- **B. Plain VirtualAlloc** (already 64 KiB aligned): a run must be released whole. Cost: the allocator's unmap contract becomes whole-run on every OS (one behaviour everywhere), or Windows differs.

Recommendation: **A**.

### WIN2. C runtime for the windows-gnu target

D65's windows-gnu target links through mingw-w64. nixpkgs offers mingw with msvcrt (`mingw-msvcrt-x86_64`, used by the U1h cross tests) or with UCRT.

- **A. msvcrt.** Cost: the legacy runtime; weaker C99/UTF-8 support.
- **B. UCRT,** the runtime Windows 10+ ships and MSVC uses. Cost: needs Windows 10 or the UCRT redistributable (matches WIN1 A anyway).

Recommendation: **B**, so both Windows targets share one C runtime.

### TGT1. wasi and bare-metal targets

From U1h (`u1h-shim-link` 53c730f). The shim has page mapping for Linux, macOS, FreeBSD, NetBSD, OpenBSD and Windows (run or compiled as recorded in docs/shim.md); other Apple OSes, DragonFly, illumos and Cygwin are in progress or not yet built. wasi and bare metal have no page mapping.

- **A. Extend D126's not-yet-implemented exception to targets:** the link step fails with "not yet implemented: page mapping for <triple>" until implemented. Cost: the exception grows.
- **B. Implement now:** wasi via `memory.grow` (cannot unmap, so a free list under `tsm_pages_unmap`); bare metal via a linker-provided heap region and the same free list. Cost: a second allocator under the runtime's, and libuv has no bare-metal port.

Recommendation: **A**, until a target outside the first-tested set is scheduled.

### XC1. How tsnc builds for a target other than the host

From U1h. `link()` now uses only the toolchain's own target. Interacts with MAC1 and NIX1.

- **A. One clang driver with `--target=<triple>` and `--sysroot`:** needs a sysroot and libuv per target.
- **B. A per-target toolchain from nix (`pkgsCross.<target>`):** consistent libraries, but only on hosts with nix; some cross sets are broken today (OpenBSD link, Cygwin).
- **C. tsnc emits objects for any triple through LLVM; only the final link uses a target toolchain found by A or B.**

Recommendation: **C, with A as the default toolchain lookup**; MAC1's deployment target becomes one driver flag.

### PG1. Unmapping a run that is already unmapped

From U1h. Linux, the BSDs and macOS return 0; Windows returns -EINVAL.

- **A. An error (-EINVAL) everywhere:** the shim asks the OS first (msync ENOMEM, mach_vm_region, VirtualQuery). Cost: one extra system call per unmap; unmaps are rare.
- **B. Success everywhere:** hides double frees.
- **C. A caller error with undefined behaviour,** untested; only the runtime's page table guards it.

Recommendation: **A** (principle 6).

### EE9. How tsnc compiles a Script-goal file

From the early-error pass, after D174 (Node's goal rules). Node never runs a classic Script: a file is ESM or CommonJS, and CommonJS is parsed as the body of Node's wrapper function (so top-level `return`, `new.target` and `arguments` are legal, and `import`, `export`, `import.meta` are errors). test262's non-module tests are Script goal, so under Node's rules alone a script test that checks a Script-goal error (top-level `return`, `new.target`) would be accepted as CommonJS. Six gap-check failures wait on this.

- **A. A goal option on the tsnc command line,** `--goal=script|module|commonjs`, defaulting to Node's rules; the test262 harness passes `script`. Cost: one more option, used only by the harness and embedders.
- **B. A file extension meaning Script** (for example `.script.js`). Cost: an invented convention Node does not have.
- **C. Compile test262 script tests as CommonJS.** Cost: wrong outcomes for exactly the tests that check Script-goal errors.

Recommendation: **A**.

### IA8. Who owns the template LOp type and the op-variant enums (D163, D164)

From U1a. D163 puts `IntrinsicDef` in `packages/intrinsics` (tsnc imports it); D164 makes a `lop` lowering hold a template LOp. So `packages/intrinsics` cannot import tsnc's `LOp` without a cycle.

- **A. `packages/intrinsics` owns `LopTemplate`:** a closed union of the LIR ops intrinsics lower to (`iarith`, `icmp`, `farith`, `fcmp`, `conv`, `loadRaw`, `storeRaw`) with operand fields as argument indices, plus the variant enums they use (`IArithOp`, `ICmpOp`, `FArithOp`, `FCmpOp`, `ConvOp`, `IntBits`, `FloatBits`). tsnc's `LOp` imports the enums, and tsnc checks at compile time that every filled-in `LopTemplate` is assignable to `LOp`. The template's type fields use a structural subset of `LType` (`int`, `float`, `raw`, later `ref` for `loadRef`). Cost: the variant enums move out of tsnc.
- **B. A type parameter `IntrinsicDef<T>`:** intrinsics declares its rows with its own string-literal unions; tsnc instantiates `T` from `LOp` with a `satisfies` check. Cost: the enum lists exist twice, kept in step only by that check.
- **C. `LOp` and every LIR type it uses move to `packages/intrinsics`.** Cost: the LIR op type leaves the compiler package.

Recommendation: **A**: one source for each enum, and tsnc still owns `LOp`.
