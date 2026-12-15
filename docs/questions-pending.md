# Questions pending

Open questions for the user. Each has options, their cost and a recommendation. Nothing in the Open section is decided.

Answered earlier and removed: CS1 to CS12, IG1 to IG5 and EE1 (DESIGN.md D115 to D132).

## Open

### CY1. How the bootstrap (`tsc -b`) builds a cycle of packages (D195)

`tsc -b` rejects cyclic project references (TS6202), and the bootstrap build is `tsc -b` until tsnc builds itself (D13). See docs/package-cycles.md.

- **A. One tsc project per cycle:** the packages of a cycle stay separate npm packages, but one `tsconfig.json` compiles all their sources together, and `tsc -b` references that project. Cost: the cycle's packages are type-checked and emitted together; a change in one rebuilds all.
- **B. The back edge by source path:** one side of the cycle references the other as a project; the other imports it through `paths` pointing at its sources, not its build output. Cost: two ways of importing a workspace package, and the source-path side compiles the other package's files into its own output.
- **C. No cycles in the bootstrap:** cycles are allowed only once tsm and tsnc build the self-host set; until then the packages are arranged without one (for example intrinsics owns the LOp variant types, as IA8 A proposed). Cost: D195's freedom waits for self-hosting.

Recommendation: **A**.

### CY2. How tsm builds a cycle of packages (D195)

- **A. One compilation unit per SCC:** the packages of a cycle are compiled together in one tsnc invocation, one HIR and LIR module set, then split into one library per package (D101). The fixed point is reached in one build by construction. A second build checks it; run on every build, that doubles the cycle's build time; run only in the fixed-point harness (`harness/fixed-point`) or CI, it costs nothing in normal builds but a non-converging cycle is found only there. Cost: the whole cycle recompiles when one package changes, plus the check's cost where it runs.
- **B. Iterate to the fixed point:** build each package of the SCC in turn against the others' last outputs (starting from empty declarations), and repeat until a full round changes no output; a bounded number of rounds without convergence is a build error. Cost: several rounds per build, and the first round needs a starting point for packages not yet built.

Recommendation: **A**, with the check build in the fixed-point harness, which already builds every stage twice.

### CY3. What a cycle produces

D101 makes every package a library; D68 versions each package's symbols.

- **A. One library per package, as without cycles,** each importing the others' symbols. Cost per format: on ELF nothing special (a shared library may leave symbols undefined for the loader); on Mach-O, ld64 needs the other dylib, or a `.tbd` stub of it, at link time, or `-undefined dynamic_lookup`, so the first library of a cycle links against a stub; on Windows (D65), each DLL needs the other's import library, so import libraries are made from `.def` files first. Static links of a cycle need the archives repeated or grouped (`--start-group`).
- **B. One library per SCC,** holding every package of the cycle, with each package's symbols still versioned by D68. Cost: a library that does not match one package, against D101's one library per package.

Recommendation: **A**.

### RC4. What D186's explicit branch requires at a loser's point (D188)

D188 makes a race loser's later settlement an order-dependent point, and D186 requires an explicit branch on every outcome. A loser's settlement often has no natural place to branch: the code that started the race has moved on. The common case is a timeout around a fetch that also fills a cache; when the timeout wins, the fetch completes later and writes the cache.

- **A. The loser's own continuation is the branch:** the code that runs when the loser settles (its `.then`/`.catch`, or the rest of its async function) must test its outcome (fulfilled or rejected) explicitly, and D138 holds for its effects under each order relative to the code after the race. Cost: every loser needs an explicit outcome test, even one whose only effect is filling a cache.
- **B. A handler for both outcomes is enough:** a loser whose settlement reaches a handler for both fulfilment and rejection needs no further branch; its effects are still checked under each order (D138). Cost: weaker than what D186 asks of winners; the cache case passes as written.
- **C. The race's own branch covers the loser:** the winner's branch (for example `if (r === TIMEOUT)`) counts as handling the loser too, if the loser's effects commute with everything after that branch. Cost: the timeout-plus-cache pattern fails whenever the cache write does not commute with the code after the timeout.

Recommendation: **B**: D188's purpose is that no loser goes unhandled, and a handler for both outcomes does that while keeping the common cache pattern.

### BM1. libuv on bare metal (D191)

D191 implements wasi and bare metal now and leaves libuv on bare metal as a separate question. libuv has no bare-metal port; the runtime's event loop (D144) is built on it.

- **A. A minimal event loop for bare metal** in the C shim, implementing the subset of libuv the runtime calls (timers, an idle loop, no file system or sockets). Cost: a second event-loop implementation under the runtime (principle 7 asks for one abstraction with one implementation per platform; this is that, but a large one).
- **B. No event loop on bare metal:** programs run to completion without timers or I/O; any use is a compile error. Cost: async code beyond promise jobs does not run there. This is a fence (principle 3) with no planned end, unlike D126, whose errors disappear as units land; it needs the user's OK as an extension of D126, as RT1 (D135) and MOD1 (D136) did.
- **C. Port libuv** to bare metal in a fork. Cost: the largest of the three, and upstream libuv does not target bare metal.

Recommendation: **B** until a bare-metal target with real use is scheduled, then A.

### RW1. How runtime code reaches a cell's header words (rcword) from a `ref`

From U1a. The runtime's retain/release slow paths, overflow side table (D109) and collector read and write a cell's rcword (3.2). Header access other than the shape needs the cell's address as `raw`, but there is no op from `ref` to `raw` (L15 forbids the reverse; D199 covers raw memory that is not a cell).

- **A. A new intrinsic-only op `cellAddress(ref): raw`** that borrows its operand; the raw address is valid while the borrow is. Cost: a ref-to-raw escape hatch, checked only by the borrow rule (L13).
- **B. The slow paths and the collector work only on `raw` addresses** handed out by the allocator and the root walk; runtime code never converts a `ref`. Cost: the LIR retain/release lowering must pass the slow path a raw address (the lowering, not runtime code, does the conversion), and every runtime entry that needs the header takes `raw`, not `ref`.
- **C. Header access intrinsics take `ref` directly** (`loadRcword(ref)`, `storeRcword(ref, raw)`), lowered to fixed-offset loads and stores. Cost: one intrinsic per header word, no general address.

Recommendation: **C**: no general ref-to-raw conversion exists, the header layout (3.2) is fixed, and each access stays typed.

## Answered

The question texts, options and costs of these are in git history (this file before plan-d134). Each answer is a DESIGN.md record.

| Question | Answer |
| --- | --- |
| IG6. Static cells: the table and the realm's source | D150 |
| ST1. WeakRefs and FinalizationRegistry at the exit sweep | D151 |
| ST2. Realms created at run time | D152 |
| ST3. Which static cells the root walk scans | D146 |
| ST4. How static cells count as roots | D153 |
| ST5. Which image holds the realm | D154 |
| IG7. RC results of `select` and `intrinsic` | D155 |
| IG8. The text form | D156 |
| IG9. An intrinsic's `ref` in HIR | D157 |
| IG10. `for-in` and `empty` | D158 |
| IG11. Resume links on `newArray` and `intrinsic` | D159 |
| IG12. Which HIRₛ blocks start a fresh resume point | D160 |
| IG13. Points-to and the call graph | D161 |
| IG14. Raw-typed arithmetic in L11 | D162 |
| IA1. Ownership of `IntrinsicDef`, `MachineType`, `CellKind` | D163 |
| IA2. `lop` lowering variants | D164 |
| IA3. Intrinsic names | D165 |
| IA4. TS types in the declarations | D166 |
| IA5. References held through raw pointers | D167 |
| IA6. C calls | D168 |
| IA7. Where `liveCells()` is counted | D169 |
| SM1. SMT inside the slice or after it | D134 |
| RT1. A built-in reached before it lands | D135 |
| MOD1. Computed `require` and `import()` | D136 |
| LC1. `liveCells()` under Node | D170 |
| CS13. The RegExp engine | D171 |
| R1. Shape of the race analysis | D138 |
| R2. What counts as observable | D139 |
| R3. The soundness boundary | D140 |
| R4. Declaring an order | D141 (placement superseded by D134) |
| R5. Which orders count as possible | D142 |
| R6. Order-dependent constructs | D143 (definition: docs/ir.md section 25; open parts RC1 to RC3) |
| EL1. Deterministic scheduling instead of an event loop | D144 |
| EE2. Span matching for TypeScript diagnostics | D172 |
| EE3. test262 tests for proposals | D145 |
| EE4. Early errors behind `import()` | D173 |
| EE5. A file's goal | D174 |
| EE6. Sloppy or strict for JS input | D147 |
| EE7. `await` in a class field initializer | D148 |
| EE8. Which Unicode data tsnc uses | D149 (the user may revisit it; see EI1) |
| MAC1. Minimum macOS version | D175 |
| NIX1. The patched LLVM in the flake | D176 |
| NIX2. LLVM targets | D177 |
| MERGE1. Merging `ir` before H18 and H19 | D137 |
| LK1. Who owns `main` | D178 |
| LK2. How the shim is built | D179 |
| LK3. The link-only test after U1e | D180 |
| LK4. Finding libuv | D181 |
| ST6. The remembered set: membership and removal | D183 |
| ST7. D150's `tsnc_staticroots` section beside D146's remembered set | D184 |
| RC1. What "handles both outcomes" requires (D143) | D186 |
| RC2. Which constructs D143's exception covers | D187 |
| RC3. The losing activities' later effects | D188 |
| EL2. In a compiled loop-and-wait, when completions become heap cells | D185 |
| EI1. Identifier and RegExp Unicode data when Intl is turned off | D182 |
| WIN1. Minimum Windows version for the shim's page mapping | D189 |
| WIN2. C runtime for the windows-gnu target | D190 |
| TGT1. wasi and bare-metal targets | D191 |
| XC1. How tsnc builds for a target other than the host | D192 |
| PG1. Unmapping a run that is already unmapped | D193 |
| EE9. How tsnc compiles a Script-goal file | D194 |
| IA8. Who owns the template LOp type and the op-variant enums (D163, D164) | D195 (docs/package-cycles.md; open parts CY1 to CY3) |
| IA9. Which conversion turns an `i64` into a `raw` pointer and back | D196 |
| IA10. How `i1` reads under "integers signed" (D166) | D197 |
| IA11. The TS value of a `js` operand in the Node build | D198 |
| IA12. `loadRef` and `storeRef` against one-op templates (D164, D167) and L16 | D199 |
| IA13. Which `ref` rows exist, and the TS spelling of `cell` (D157) | D200 |
| IA14. C rows: names, `size_t` and functions that do not return | D201 |
| EE10. How the early-error pass reaches ICU | D203 |

### PG2. Detecting an unmap of part of a run (D189, D193)

From U1h (`u1h-shim-link` be161bd). D189 releases runs whole on every OS, and D193 makes unmapping a run that is not mapped an error, detected by an OS query. But POSIX, wasi and bare metal can only query whether pages are mapped: a page-aligned part of a mapped run passes and is released. Only Windows (VirtualQuery) checks the exact run.

- **A. The shim keeps a table of mapped runs** (base, count) on every OS; unmap must match an entry exactly. Cost: a C data structure in the shim, on the shim's own pages.
- **B. Caller's contract only:** a wrong count is undefined except on Windows. Cost: behaviour differs by OS for a caller bug (principle 7).
- **C. The runtime's page table (U1f, D121 side tables) checks before calling the shim;** the shim stays OS glue. Cost: none beyond what the runtime keeps anyway; non-runtime callers of the shim are unchecked (there are none).

Recommendation: **C**.

### LIB1. The I/O loop on wasi and bare metal (extends BM1)

From U1h. libuv has no bare-metal port and does not support wasi (uvwasi is a WASI implementation on top of libuv, not libuv on WASI). So on both target families `link()` cannot compile the shim's libuv glue. BM1 asked this for bare metal only; wasi has the same gap.

- **A. A shim I/O layer with one implementation per target family:** libuv on hosted OSes; wasi-libc `fd_write` and a run-to-completion loop on wasi; a board write hook (`tsm_board_write`) and a loop without I/O events on bare metal. Same `tsm_init`, `tsm_loop_run`, `tsm_write`, `tsm_exit` interface, so the runtime sees one ABI; the loop follows D144's scheduler. Cost: two more implementations of the loop glue.
- **B. Port libuv to wasi and bare metal in a fork** (principle 8). Cost: a large port; libuv's model (threads, epoll/kqueue) does not fit either target.
- **C. No I/O loop on those targets:** timers or I/O are a D126-style compile error there, console output through a write hook. Cost: a fence with no planned end (principle 3), needing the user's OK.

Recommendation: **A**. This supersedes BM1's options if the user prefers to answer both together.

### LW1. The runtime ABI table's form (D122)

From U1c (`u1c-lir-build` ce8da0b). LIR building reads runtime functions by name as LIR `RuntimeFn` signatures (21.3). D122 says typed TS tables in `packages/runtime`, checked against the compiled bodies, but not in which vocabulary.

- **A. Rows are LIR signatures directly.** Cost: the runtime package depends on LIR's types.
- **B. Rows in the intrinsics table's vocabulary** (`MachineOrJs`, as D163), converted to LIR signatures and checked against the compiled bodies. Cost: one conversion function.
- **C. Rows derived from the compiled bodies only.** Cost: the table only exists after the runtime is compiled, so LIR building cannot start from it.

Recommendation: **B**.

### LW2. Generic entry to direct entry under D97 tail calls (D61)

From U1c. L10 allows `tailCall` only to a generic entry, so `f.generic` cannot musttail its own `f.direct` after adapting arguments.

- **A. L10 also allows `f.generic` to tail-call its own `f.direct`** with every argument owned. Cost: one more L10 case.
- **B. The generic entry invokes the direct entry.** Cost: a frame per JS tail call; unbounded tail recursion through generic calls breaks D97.
- **C. The body lives in the generic entry and the direct entry tail-calls it.** Cost: defeats D61's fast direct entry.

Recommendation: **A**. Sub-question: 9.3's direct entry has no `newTarget`, so a direct body reads it as undefined; recommendation: add `newTarget: value borrowed` after `this` so constructs keep `new.target` from generic to direct.

### LW3. Branching on a JS boolean in LIR

From U1c. L5 requires a `tagTest` proof before `unboxBool`, and a LIR `value` cannot carry HIR₀'s "boolean" type.

- **A. `tagTest bool`, a cold `trap`, then `unboxBool`.** Cost: a run-time check that never fails.
- **B. A new tag test `true`** (`v == 0x7`, like the `undefined` and `null` tests), giving the i1 in one compare. Cost: an IR change.
- **C. `callRuntimeNT rt_isTrue`.** Cost: a call per branch.

Recommendation: **B**.

### LW4. A function's code address in LIR (closures, 9.4)

From U1c. `initField code = f.generic` needs a function's address as `raw`, and no LIR op gives one; `alloc` also needs the function shape's address (a static cell, D150).

- **A. A LIR op `funcAddr f` returning `raw`,** shapes from D150's static cells. Cost: one op.
- **B. Function cells for every function are static cells (D150) built by the compiler,** and closures copy them. Cost: a static cell per function even when never closed over.

Recommendation: **A**. Owned by U4, but needed in U1 if the runtime creates closures.

### MG2. Two open parts of 13.6's internal symbol grammar

From U1c (moving the mangler to a shared module). 13.6 gives `_ZN<len><package><len><path parts>...<len><name>E<params>` with `.direct`/`.generic` suffixes, but leaves two parts open.

(1) **Uniqueness of same-named functions in one file** (nested or anonymous functions):
- **A. The FuncId inside the name part** (`<len>f.direct.3`). Cost: symbols change when functions are renumbered.
- **B. An Itanium-style discriminator `_<n>`** counting same-named functions in the file in source order. Cost: one counter pass; stable across unrelated edits.
- **C. Nesting by enclosing function names (`f::g`)**, plus B for true duplicates. Cost: needs HIR nesting that HModule does not keep.

Recommendation: **B**.

(2) **What `E<params>` holds for internal JS entries** (5.8's example `_ZN3app3fibEd` encodes a TS `number`, but internal entries have fixed LIR signatures):
- **A. Always `v`;** only exports (the header generator, 13.6) get real C++ parameter types. Cost: internal symbols do not show parameter types.
- **B. Encode the TS parameter types,** as the example does. Cost: needs checker types that HIR₀ only has as hints.

Recommendation: **A**, and the 5.8 example is regenerated to match.

Path parts use `SourceFile.path` without its extension, split on `/`; the version is not in the symbol (it goes to the ELF version script, D68).

### SC1. Holes in static arrays (D150)

From the review of `ir-d150`. A static `array` cell (D150) lists its elements as slots. Section 3.1 has an internal `empty` word that marks a hole in a holey array. No D-record says whether a static array may contain holes.

- **A. Static arrays may hold holes** (`empty` in an element slot), so array literals with elisions (`[1, , 3]`) can be static cells. Cost: the static-array element type admits `empty`, and the runtime's holey-array handling applies to static arrays too.
- **B. No holes in static arrays:** an array literal with elisions is built at run time. Cost: those literals are never static cells.

Recommendation: **A**: one array representation whether static or not (principle 7).

### HB1. Machine constants and JS-to-machine conversions in runtime source

From U1b (`u1b-hir-build` 8bab833). Runtime code (D8) needs machine constants and must pass JS numbers to intrinsics taking `i32` etc. Today any JS value meeting a machine slot is the D126 error "conversion from a JS value to i32".

- **A. A checker-typed literal becomes `machineInt`** (`1 as i32`). Cost: literals only; no general conversion.
- **B. Explicit conversion intrinsics** (for example `toI32(x)`). Cost: every conversion is written out.
- **C. Only intrinsic results produce machine values.** Cost: constants need an intrinsic call each.

Recommendation: **B for conversions plus A for literals**.

### HB2. Branching on an `i1` in runtime code

From U1b. `if (lt32(a, b))` is a D126 error because HIR `branch` needs a JS boolean.

- **A. A HIR op or intrinsic converting `i1` to a JS boolean,** then branch on it. Cost: an extra op on every machine condition.
- **B. `branch` takes `machine i1` in intrinsic modules** (a verifier rule change). Cost: one more operand type for `branch`.

Recommendation: **B**. Relates to LW3 (branching on a JS boolean in LIR).

### HB3. Machine-typed function parameters and results in intrinsic modules

From U1b. HIR₀ makes every parameter and result `value`, so `function f(x: i32)` gets a JS `x` and `add32(x, x)` is a D126 error. This blocks writing the U1f runtime as ordinary functions.

- **A. Functions in intrinsic-using modules get machine signatures** from their TS parameter types (direct entries only; no generic entry for machine-typed functions). Cost: a second kind of function signature in HIR and LIR.
- **B. Runtime code converts at entry** (parameters arrive as JS values and are converted by HB1's intrinsics). Cost: a conversion per parameter per call in the runtime's hot paths.

Recommendation: **A**.

### HB4. Self- and mutually recursive function declarations under flat closures (D52)

From U1b. With flat closures, a function capturing itself, or two functions capturing each other, cannot be copied by value. Today any capture is a D126 error (U4), which blocks module-level runtime helpers that call each other.

- **A. The binding's home is a box** (the closure captures the box). Cost: an indirection per call and a reference cycle collected by the cycle collector.
- **B. A `letrec` closure group:** the mutually recursive functions share one environment cell created once. Cost: a new HIR construct.
- **C. Module-level functions are reached through the module's static cells (D150)** and are never captured. Cost: only covers module-level functions; nested recursive closures still need A or B.

Recommendation: **C for module-level functions plus A for nested ones**.

### HB5. Which goal the U1 e2e programs compile under

From U1b. By Node's rules (D174) a `.ts` file with no `type` field is CommonJS, which is U10 work (D126 error today).

- **A. The e2e runner passes `--goal=script`** (D194) for U1 programs. Cost: e2e tests do not use Node's default goal.
- **B. U1 programs are `.mts` files (module goal).** Cost: module semantics (imports, top-level await) earlier than U10 plans.
- **C. Implement the CommonJS goal in U1.** Cost: U10 work pulled into U1.

Recommendation: **A**.

### SL1. Where script-level `let`/`const`/`class` bindings live

From the review of U1b. In ECMA-262 these bindings live in the global lexical environment: shared by every script of the realm, not properties of the global object, and in TDZ until initialised. docs/ir.md 7.1 gives them home `ssa` ("otherwise ssa"), while `GlobalDecl` lists let/const kinds, and `BindingHome` has no home for a global lexical binding; so a second script's `globalLoad` would see a declared, never-stored binding.

- **A. A new binding home `globalLexical`:** reads and writes go through the realm's global lexical environment (a static cell under D120), with TDZ checks (`checkInit`). Cost: a new home and ops, one environment per realm.
- **B. Home `ssa` within the declaring script, plus a store into the global lexical environment at declaration and after each assignment** so other scripts see it. Cost: two copies of one binding kept in step.
- **C. Treat them as properties of the global object.** Cost: wrong per the spec (they are not global object properties); test262 checks this.

Recommendation: **A**. Until answered, script-level lexical bindings are a D126 error.

### NM1. What `SourceFile.path` holds, and what the top-level function is named

From the U1b review. 21.6's `SourceFile.path` has held the file path (used by diagnostics and debug info). U1b changed it to a package-relative module path so HIR text does not depend on the build directory, and named the top-level function after it. 13.6 symbols are `<package><module path parts><name>`, so naming the top function after the path puts the path in its symbol twice. No D-record settles either.

- **A. `SourceFile.path` is the package-relative path; the top-level function has a fixed name** (for example empty or `<top>`), so its symbol is the module path once. Cost: diagnostics print package-relative paths (tools map them back through the package root).
- **B. `SourceFile.path` is the package-relative path, and the top-level function is named after it.** Cost: the path appears twice in its symbol.
- **C. `SourceFile.path` stays the file path as given;** a separate package-relative module path drives symbols. Cost: HIR text and debug info depend on the build directory unless the given path is already relative.

Recommendation: **A**.

### HT1. Type hints for `{}`, `Object` and primitive-compatible interfaces (7.3)

From the U1b review. TypeScript lets `{}`, `Object` and interfaces whose members all exist on primitives hold primitive values, so a hint of "object, never a primitive" for them would be false. 7.3 does not say how such types map. Separately, 7.3 maps interface and class types to `obj: shapes [predicted]`; shape prediction is U3's, and U1b gives `anyObject` until then.

- **A. These types give no hint** (any value). Cost: no fast path for them.
- **B. They give "primitive or object"** (all primitive kinds plus `anyObject`). Cost: a wide hint that rarely helps.

Recommendation: **B**, since it is still true and keeps the object half for later shape prediction.

### PM1. A hand-written persistent map, or a package

From the U1b review. hir-build's scopes need a persistent (immutable, shared-structure) map so declarations don't copy the scope (principle 14, linear cost). U1b wrote a 55-line AVL map (`persistent.ts`). Two user rules pull against each other: "no hand-rolled code where the platform or a package already does it" and keeping tsnc's self-host set (D115) small.

- **A. Keep the hand-written AVL map,** moved to a shared place (`packages/tsnc/src/persistent.ts`) with its own tests (random inserts against a native Map, the balance invariant, sorted keys). Cost: we own 55 lines of tree code.
- **B. `immutable` (immutable.js Map).** Cost: about 5k lines of classes, iterators and Symbol protocols join the self-host set and the census.
- **C. A small package such as `functional-red-black-tree`.** Cost: small, but unmaintained; joins the self-host set.
- **D. Native `Map` copied per declaration.** Cost: quadratic again; the TS checker's large function bodies have thousands of names per scope.

Recommendation: **A**. The platform has no persistent map, and the AVL uses only constructs already in the slice.

### EX1. May some externals be declared as not calling JS? (21.3)

From U1c and the IR agent. 21.3 declares externals as `{ sym; sig; mayThrow }   // napi_* and C++; all effects assumed`, and requires `invoke` exactly for `mayThrow || mayCallJs` callees. "All effects assumed" includes calling JS, so every external needs `invoke`, even a nounwind C function such as a D201 `c` intrinsic row (libuv, ICU, the shim).

- **A. Externals get the same effect fields as `RuntimeFn`** (`mayThrow`, `mayCallJs`, optionally `allocates`/`reads`/`writes`), dropping "all effects assumed"; `callRuntimeNT` becomes `callNT` naming either a runtime function or an external. `invoke` of an external with neither flag set is an L4 `callForm` error. Cost: one op renamed; externals' effects must be declared honestly (napi functions that call JS keep `mayCallJs`).
- **B. Keep externals as "all effects assumed", always `invoke`;** C functions that cannot throw or call JS are declared as `RuntimeFn` entries named by their C symbol. Cost: "runtime function" also covers plain C functions.
- **C. A separate `callExternalNT` op** alongside `callRuntimeNT`, plus A's effect fields. Cost: a near-duplicate op pair.

Recommendation: **A**.

### TP1. Should HIR require a tag proof before an unbox intrinsic? (L5)

From the U1c review. LIR's L5 requires an unbox (`unboxInt32`, `unboxF64`, `unboxBool`, `unboxRef`) to be preceded by a branch on a tag test proving the tag (and kind). HIR has no such rule, so runtime source can call an unbox intrinsic with no proof: it passes the HIR verifier and then fails L5 after lowering (a compiler bug under section 1). Until LW3/HB2 give runtime code a way to branch, unbox rows are a D126 error.

- **A. An H rule mirroring L5:** an unbox intrinsic must be dominated by a branch on the matching tag test, checked in HIR, so the mistake is reported against the runtime source. Cost: the proof analysis exists in both IRs.
- **B. Only L5:** a missing proof is reported after lowering, mapped back to the HIR call's span. Cost: the error surfaces one stage late, through lowering.
- **C. Unbox intrinsics take the tag test themselves** (a checked unbox that branches to a failure path). Cost: a different intrinsic shape; the check costs a branch at every unbox.

Recommendation: **A**, since the user writes HIR-level runtime code and principle 6 says catch it where it is written.

### LB1. How the LLVM bindings proof judges a leak (D19, D105)

From the `llvm-proof` review. The dispose-loop check allows 32 MiB of RSS growth over 5000 iterations, but the node-addon-api leak it was written to catch grew 18.0 MiB, so the check passes with the bug present. With the fix, a longer run steps up about 6 MiB between 5500 and 15500 iterations (allocator warm-up) and is then flat to 30500.

- **A. Bound the growth after warm-up:** run long enough (for example 30500 iterations), and require growth over the second half to stay under a small bound (for example 1 MiB). Cost: a longer proof run.
- **B. Fit a slope over the whole curve** and require it to be near zero. Cost: a statistical threshold to choose.
- **C. Count live LLVM objects** through the binding instead of RSS (no wrappers left after dispose and GC). Cost: needs a counting hook in the binding; RSS no longer measured.

Recommendation: **A**, plus C later when the binding can count.

### GL1. How the TypeScript fork learns a `.js` file's goal (D147, D174, D194)

From the D147 fork review: the fork still derives `.js`/`.cjs`/`.mjs` strictness from TypeScript's `externalModuleIndicator`, which reads `module`, `moduleResolution`, `moduleDetection` and `jsx`. Already settled: `.mjs` is Module, `.cjs` is CommonJS and sloppy, a `.js` file's goal comes from the nearest `package.json` `type` plus Node 26 syntax detection (D174), and `--goal` overrides (D194). tsnc already computes every goal; the open part is how the fork receives it.

- **A. A host-set goal:** a new `goal: "script" | "module" | "commonjs"` on `CreateSourceFileOptions`, stored on the SourceFile and the only input to strictness. With no host value, `.js`/`.jsx` are Script, `.mjs` Module, `.cjs` CommonJS. Cost: plain `tsc` users of the fork get sloppy `.js` unless they pass a goal; a small fork change.
- **A'. Reuse `impliedNodeFormat`** (ESNext means Module). Cost: TypeScript's program overwrites it from `moduleResolution` when the host doesn't set it, so tsconfig still leaks into strictness.
- **B. The fork implements Node's rules itself** (`package.json` `type` through TS's cache, plus syntax detection). Cost: duplicates goal.ts (D174), the two can drift, and Node logic sits in the binder.
- **C. Syntax only** (`isFileProbablyExternalModule`). Cost: wrong for `"type": "module"` files and modules without import/export; violates D174.

Recommendation: **A**: the host already computes the goal, the field matches D194's three values, and nothing in the fork reads tsconfig for strictness.

### SH1. How "no partial unmap anywhere" (D189) is enforced

From the U1h review (166a922). Windows refuses a partial unmap of a live run (VirtualQuery), but POSIX, Darwin, the BSDs, wasi and bare metal accept it (`pages_posix.c`, `pages_darwin.c`, `pages_freebsd.c`, `pages_arena.c`): two behaviours (principle 7). POSIX cannot see run boundaries.

- **A. A run table in the shim** (base to page count) on every OS; a partial unmap is an error. Cost: a small sorted table and a lookup per map and unmap.
- **B. `unmap(base)` with no length:** the shim takes the length from the same table, so a partial unmap cannot be written (principle 6). Cost: the table, plus an interface change for the runtime callers.
- **C. An unchecked caller contract,** with the Windows check dropped to match. Cost: misuse goes unnoticed (against principle 6).

Recommendation: **B**.

### LB2. libuv on wasi (D191)

From the U1h review. libuv has no wasi port, and `link()` always adds libuv, so `link()` cannot link wasi or bare metal; the tests go around it. D191 left bare-metal libuv as a separate question; wasi has the same gap.

- **A. libuv only where it has a port;** on wasi and bare metal the runtime's I/O layer uses another backend (WASI preview 2 calls; a minimal no-OS layer). Cost: a second I/O backend behind the runtime's I/O interface.
- **B. Port libuv** to wasi and bare metal in our fork. Cost: a large port; processes, signals and threads have no wasi meaning.
- **C. No async I/O** on those targets; an I/O call is a compile error there. Cost: Node-subset programs don't build for them.

Recommendation: **A**, which could also settle D191's bare-metal question.

### LK1. How `link()` finds the linker when the triple spelling differs from the toolchain's (D65, D192)

From the U1h review. clang looks for `<triple>-ld`; with D65's `x86_64-w64-windows-gnu` it misses nix's `x86_64-w64-mingw32-ld` and falls back to the host's ELF ld. The cross test uses the mingw32 spelling to step around it. The wasi cross shell also puts lld on PATH to cover a nixpkgs wrapper gap.

- **A. Always link with lld** (`-fuse-ld=lld`), which handles ELF, COFF/MinGW, Mach-O and wasm: one linker, no prefix lookup, lld a declared toolchain dependency. Cost: a dependency on lld instead of the system ld.
- **B. Probe known aliases** of the normalised triple. Cost: an alias table (a special case).
- **C. An explicit linker field on `Toolchain`,** defaulting to clang's lookup. Cost: windows-gnu still fails unless the user sets it.

Recommendation: **A**; it also makes the wasi lld a real dependency rather than a workaround (otherwise a nixpkgs fork fix plus a backlog item, principle 8).
