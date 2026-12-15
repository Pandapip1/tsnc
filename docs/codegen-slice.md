# Codegen slice plan

Plan for the top-priority item in BACKLOG.md: a working compiler with the memory machinery from the start (user, 2026-12-14: "definitely make sure the memory management machinery is there but let's also get a working compiler too").

Pipeline: TS source -> HIR₀ -> LIR-pre -> Perceus -> LIR -> LLVM IR (llvm-bindings fork, experimental Node-API build, D108) -> object -> linked executable that runs.

This plan stays inside DESIGN.md (D1 to D181) and docs/ir.md. Every shape choice they do not settle is a question in [questions-pending.md](questions-pending.md), cited here by its id. A unit marked "blocked by" a question does not start until the user answers it. Answered questions are cited by their decision.

**Scope (D115).** The slice is everything needed to self-host: the language, built-ins and Node APIs that tsnc's own source uses, measured by `tools/lang-census`, which follows the module graph with Node's own resolution from the real entry points (the `bin` of packages/tsnc and packages/tsm, and every source file of packages/intrinsics and packages/runtime), so every npm dependency they reach is included (TypeScript, tsm's dependencies, and llvm-bindings once tsnc imports it). Its output is committed as [tools/lang-census/census.md](../tools/lang-census/census.md). `npm run census:check` regenerates it and fails on any difference (after `npm run build`). It is part of `npm test`, which is what enforces it today. Measured on edamame from a fresh clone of 03944b3 (after `npm ci`; heavy runs on edamame now go through its qd queue, per the repo's AGENTS.md): `census:check` 29.6 s wall, 48.4 s user CPU; the whole `npm test` (build, package and tools tests, census check) 58.1 s wall, 132.3 s user CPU, inside the 5-minute budget. The pre-commit hook `.githooks/pre-commit` runs it when a commit touches package sources, manifests, the lockfile or the census (enabled per clone with `npm run hooks:install`; `tools/hooks/pre-commit.test.ts` checks that its pathspecs match). The CI workflow `.github/workflows/census.yml` exists but does not run: GitHub Actions is blocked by billing for this repo, so it enforces nothing until billing is fixed (backlog). A construct the census newly finds joins the unit that owns it. The slice ends with tsnc compiling itself (U18). The race check (U17) and the solver (U16) come after self-hosting (D134).

## Rules every unit follows

- **Memory machinery from the first program.** Perceus counts (D3), the cycle collector at both scopes (D4, D89, D110), heap counts kept by the store barrier (section 19.3), the exit census (D4, D84) and `liveCells()` / `liveCellsAfterCollection()` (D92) all exist before the first program runs. No unit compiles a program without them.
- **Every test checks the census.** Every executable runs the leak census in every build; survivors print as a per-allocation-site report on stderr and the process exits with status 70 (D119). Every harness therefore fails a leaking test through the exit status with no extra wiring.
- **Every pass is verified.** `verifyHir` after every HIR pass, `verifyLir` on LIR-pre, `verifyLirCounted` (L1 to L16, including the balance rule L13) after Perceus, LLVM's verifier on every emitted module. A verifier failure is a compiler bug, never repaired (section 1).
- **The runtime is TS on `tsnc:intrinsics`** (D8, D98), compiled by tsnc through the same pipeline, Perceus included, and linked into the program's LLVM module (D118). Its ABI (runtime functions, cell layouts) is declared in typed TS tables, checked against the compiled bodies (D122). C only for OS glue in a small shim: page mapping (D123), libuv, process exit.
- **Constructs not yet implemented** are a compile error `not yet implemented: <construct>` with the span (D126, an approved exception to principle 3). Its run-time side, also approved: a built-in reached before its unit lands throws a run-time "not yet implemented" error (D135), and a computed `require`/`import()` of an uncompiled JavaScript module throws one until the JIT lands, while JSON targets are read and parsed at run time (D136). All of it disappears as units land.
- **Generic first (D116).** Every JS op lowers to a runtime call; borrow inference lands in U2; speculation and the other optimising passes in U8.
- **Nothing blocks what comes later.** The incremental tracer (D90), the solver and the race check (D78, D133, after self-hosting per D134), speculation (D7), coroutines (D11, D29) and eval (D45) plug into the shapes built here: the full trace is the 19.2 phase machine from the start (run to completion in the slice), the barrier keeps heap counts from the start, liveness tables use the 19.4 format from the start, and every function gets its direct and generic entries (D61) from the start.
- **Test time.** The e2e suite stays under 5 minutes, measured (project memory: test speed).
- **Commits.** Per the user's rules: `[WIP]`/`[UNTESTED]` only on work branches, one topic per commit, `Assisted-by: Claude Code`.

## Prerequisites (owned by other running work)

| Item | Where | Needed by |
| --- | --- | --- |
| IR code, merged to main (bdbd5b0) with IG10 fixed (D137, D158); the rest of D155 to D162 (for example `newArraySpread`, D159, and `staticCells`, D150, which main does not have yet) lands in the IR follow-ups before the units that use them; H18 and H19 are a tracked gap, approved by the user, until they land with U7 and U8 (D137) | main | every unit |
| llvm-bindings fork: `ours` c29bf17 built with `NAPI_EXPERIMENTAL` and basic finalizers (D105, D108); proof 24/24 on Linux. The dispose loop still grows 18 MiB (down from 162 MiB); being investigated | Pandapip1/llvm-bindings `ours`, proof on `llvm-proof` | U1 (U1e can start; the dispose growth must be fixed before U18) |
| LLVM coroutine frame-map fork (D29, D62, D104), owned by the LLVM agent, in the flake as a patch file `nix/llvm/coro-frame-maps.patch` over `llvmPackages_23`, building only tsnc's targets (D176, D177) | Pandapip1/llvm-project `ours` | U13: on the critical path, since the census finds generators and async functions in the self-host set |
| LLVM 23 through nix (`llvmPackages_23`, D20 shared libLLVM) | flake.nix | U1 |

## Units

The plan is a walking skeleton first (U1: one small program through every stage, with the whole memory machinery), then vertical units that each widen the language through every stage. The runtime is compiled by tsnc itself, so the frontend must handle every construct the runtime source uses; runtime source only uses constructs that have landed.

Order: U1, then U2 to U6 in order (each needs the previous one's runtime code), U7 after U6, then the census-driven units U9 to U15 in the order below (most-used constructs first), and U18 self-hosting. U8 (speculation, D116) runs beside U9 to U15 and must land before U18. The critical path is U1 to U6, U13 (waits on the frame-map fork), then U18. The solver (U16) and the race check (U17) come after U18 (D134): the fixed point runs before the race check exists, and D133 applies from then on.

### U1. Walking skeleton

Program: `console.log(1 + 2); console.log("a" + "b");` and a runtime written in the same subset plus intrinsics. Proof: stdout `3\nab\n`, exit 0, census zero, and `liveCells()` checks around a block of allocations (e2e). U1 is split into parts with separate owners; the e2e test is the shared proof, and each part also has its own unit tests.

| Part | Owns | Implements | Blocked by |
| --- | --- | --- | --- |
| U1a intrinsics table | `packages/intrinsics/` (new workspace): the typed table (D98), the generated `tsnc:intrinsics` declaration file, the Node implementation on a simulated heap (section 14.1) | D8, D67, D98, D128 (plain string names in the global table), D157 (`ref` as the intrinsic-only HIR type `cell`), D163 (the package owns `IntrinsicDef`, `MachineType`, `CellKind`), D164 (template LOp lowerings), D165 (`<op><bits>` rows), D166 (TS declaration types), D167 (`loadRef`/`storeRef` at the raw boundary), D168 (`{k:"c"}` lowerings), D169 (`liveCells` through the runtime lowering), D195 (intrinsics and tsnc may form a cycle, docs/package-cycles.md), D196 (`ptrToInt`/`intToPtr`), D197 (`i1` is 0 or 1), D198 (a `js` value is a bigint holding the D30 word in the Node build), D199 (`loadRawOwned`/`storeRawOwned`), D200 (one `ref` row per op and kinds set; opaque `Cell<K>`), D201 (C rows named after the symbol, `size_t` as i64, `never` results); groups: integer and float arithmetic, raw loads and stores, pointer arithmetic, tagging (3.1), header and shape access (3.2), C calls | none (CY1 and RW1 answered: D205, D204) |
| U1b frontend to HIR₀ | `packages/tsnc/src/hir-build/` (scope analysis 7.1, lowering 7.2 for the U1 subset, hints 7.3) | D47, D49, D51, D52, D57 (only what U1 needs), D126, D130 (module-wide `BindingId`), D147 (strictness by file kind), D157, D158 (`isEmpty`), D174 (file goal by Node's rules), D182 and D203 (Unicode data from the engine running tsnc: Node's ICU in stage 1, the always-linked system ICU self-hosted), D194 (`--goal`); constants, `binary`, `globalLoad`, `getProp`, `call`, functions, `if`/`while`/`for`, `let`/`const` as SSA, intrinsic imports (H13, 21.6) | TP1 (only for unbox intrinsics in runtime source); GL1 (only for `.js` inputs) |
| U1c HIR₀ to LIR-pre | `packages/tsnc/src/lir-build/` (9.1, 9.3, 9.4, 9.5) | D48, D61 (direct and generic entries, `tailcc`), D97, D116, D122, D155 (RC `select` lowers to a branch with an owned block parameter; no RC intrinsic results); generic ops become `invoke` of runtime functions | EX1 (calls to externals and `c` rows) |
| U1d Perceus | `packages/tsnc/src/ownership/` (10.3; borrow inference 10.2 lands in U2, D116) | D2, D3, D116 (owned parameters first), D131 (`box*` results are static borrows), D155; balance check L13 runs after it | none |
| U1e LLVM emission | `packages/tsnc/src/llvm/` (13.1, 13.2 without coroutines, 13.3 landing pads, 13.4, 13.5 `tsnc_liveness`, 13.6) | D10, D38, D61, D63 (`ptr addrspace(1)`, non-integral), D97, D105, D108, D118, D156 (golden tests in the generated text form); static cells from `LModule.staticCells` and the realm table (D120, D150, docs/ir.md section 24), no `tsnc_staticroots` section (D184) | EX1 (how external calls are emitted); LB1 (the bindings proof it builds on) |
| U1f runtime core | `packages/runtime/` (new workspace): the ABI tables (D122), allocator on size-classed 64 KiB pages (D121), header and rcword (3.2, D88 site ids), retain/release slow paths, count overflow side table (D109), free with release of children by trace layout, heap counts through the barrier's always-on half and the static-cell remembered set as a bitmap over each image's writable static section (19.3, 24.2, D146, D183), shapes with exactly the shape's inline slots (D121), flat strings (D12), the declarative realm table and the global object with `console.log` for numbers and strings (D120, D150), the realm in the executable's image (D154) | D4, D6, D12, D50, D88, D109, D120, D121, D122, D146, D150, D153, D154, D183 | CV1, CV2, CV4, CV5 (only the I/O loop and the run step of D39's order); nothing else |
| U1g collector | `packages/runtime/src/collector/` and the compiler side of `tsnc_liveness` in `packages/tsnc/src/liveness/` | D4, D89: one algorithm, two scopes. Cycle-collection scope over ORC's candidate buffer (trial deletion, collect-white rule 12.3), triggered by ORC's adaptive threshold and at event-loop turn boundaries (D124), using the header's colour bits (3.2). Full trace as the 19.2 phase machine with its states in the page side tables, run to completion at exit and by `liveCellsAfterCollection()`, with static cells as roots by their infinite count (D153) and the remembered set scanned by the root walk and the sweep, which also removes cells holding no heap reference (D146, D183, section 24.3); because it always runs to completion, the mutator never runs during marking, so the barrier's marking halves are built but never active. The two scopes never overlap in the slice, so D110's shared-colour state is not built: it is not yet written in docs/ir.md, and it comes with the incremental tracer (D90). D91 BDD tables in their final format with every location live (D117) and the allocation-site map (19.4). D92 intrinsics. Exit census (D4, D84) with a per-site report of survivors and exit status 70 (D119); at the exit sweep WeakRefs are cleared and FinalizationRegistry jobs dropped (D151) | none (RW1 answered, D204) |
| U1h startup and linking | `packages/runtime/shim/` (C), `packages/tsnc/src/link/`, the code-generation step in `packages/tsnc/src/compile.ts` (replacing "code generation is not implemented") | D20, D118 (runtime bitcode linked into the program's module, then the system `c++` driver with the shim and libuv), D123 (the shim maps pages), D178 (tsnc emits `main`, calling runtime entry points in D39's order), D179 (the shim is an archive built by `packages/runtime`), D181 (libuv through pkg-config), D175 (macOS minimum is the toolchain's deployment target), D189 (plain VirtualAlloc; page runs released whole on every OS), D190 (msvcrt on windows-gnu), D191 (wasi through `memory.grow`, bare metal through a linker heap with a free list), D192 (objects for any triple; the final link through clang `--target`/`--sysroot`), D193 (unmapping an unmapped run is an error everywhere); tsm `build`/`run` use it | LK1; CV1, CV5 (the shim's condvar interface and its backend); EX1 (C calls) |
| U1i e2e runner | `packages/tsnc/test/e2e/` (programs, expected output, runner) | D4 "checked in every test" through D119's exit status, D17 (each e2e program also runs under Node; exit status, stdout and first stderr line must match); every failure names its stage: build (tsnc), link, run, or census (exit status 70, D119), so a link failure is told apart from an emission failure; tsnc's own emission is the link test once U1e lands (D180); `liveCells` checks never reach output, and the Node build returns a constant (D170) | none |

Dependencies inside U1: U1a first; U1b, U1e, U1f in parallel after it; U1c after U1b; U1d after U1c; U1g after U1f; U1h (the shim and the link step) may be built early on its own branch (`u1h-shim-link`), but it lands with or after U1e and U1f, wired into the code-generation step; U1i with U1h. The whole of U1 is done only when the shared e2e test passes on Linux x86_64 and macOS arm64.

#### U1 after D204 to D226 (2026-12-15)

Two answers reshape U1. **D221 (HB5): the e2e programs are CommonJS**, so the CommonJS goal (Node's wrapper-function body, D174: `module`, `exports`, `require`, `__filename`, `__dirname` as parameters, top-level `return` legal) moves from U10 into U1; `require` of other files and packages stays in U10. **D226: the I/O loop is the condvar design** on every target, so the shim and the runtime's run step implement the condvar interface instead of a libuv event loop; CV1 to CV6 are open.

| Part | What the answers change | State | Still waits on |
| --- | --- | --- | --- |
| U1a intrinsics | `loadRcword`/`storeRcword` rows (D204); conversion intrinsics and `machineInt` literals (D217); the package may form a cycle with tsnc, built as one tsc project (D205) | landed (`u1a-intrinsics`); the D204 rows and their LIR ops on `u1f-runtime-core`; the D217 rows are follow-up work, unblocked | nothing |
| U1b frontend to HIR₀ (`u1b-hir-build` 0dcf166) | NM1 and PM1 answered (D223 fixed top-level name, D225 AVL map kept, moved to `packages/tsnc/src/persistent.ts` with tests); CommonJS goal in U1 (D221); `globalLexical` home (D222); `branch` on `i1` (D218); machine signatures (D219); recursive functions boxed (D220); hints (D224) | unblocked | TP1 for unbox intrinsics; GL1 only for `.js` inputs (U1's programs are `.ts`) |
| U1c HIR₀ to LIR-pre (`u1c-lir-build` 8ecc507) | ABI table rows in the intrinsics vocabulary (D211); generic-to-direct tail call and `newTarget` (D212); `tagTest true` (D213); `funcAddr` (D214); symbols with the FuncId and `v` (D215) | unblocked except external calls | EX1 |
| U1d Perceus | L10's generic-to-own-direct case (D212); boxed recursive bindings (D220) | can start once U1c lands its LIR | nothing |
| U1e LLVM emission | `funcAddr` (D214), symbols (D215), static arrays with holes (D216) | can start | EX1 for external calls; LB1 for the bindings proof's leak check |
| U1f runtime core | page table checks unmaps before the shim (D209); header intrinsics (D204); machine-typed functions (D219) | allocator, header, refcounts, shapes and strings unblocked | CV1, CV2, CV4, CV5 for the I/O and run step only |
| U1g collector | header access through D204 | can start with U1f | nothing |
| U1h shim and link (`u1h-shim-link` ea1262b) | no run table in the shim; drop the partial-unmap check (D209, D210); libuv-on-wasi and bare-metal questions replaced by the condvar interface (D226) | link step and page mapping unblocked; the I/O loop blocked | LK1; CV1 and CV5 (interface backend and sources); EX1 for C calls |
| U1i e2e runner | programs are CommonJS `.ts` (D221) | can start | nothing |



#### U1 after D227 to D239 (2026-12-15, second batch)

The I/O loop is now settled: plain libc under the condvar interface (D231), arrival order (D232), one job queue and one task FIFO (D234), re-issued one-shot sources (D235); docs/condvar.md has the per-OS mechanism. libuv is gone (D181 superseded), so the link step drops it. Externals carry effect fields and `callNT` (D227); HIR checks tag proofs (D228); the bindings proof counts live objects (D229); the linker comes from the target table (D237); tail calls take an explicit `direct` link and pass-through borrows (D238, D239).

| Part | Now unblocked on | Still waits on |
| --- | --- | --- |
| U1a intrinsics | D227 (`c` rows declare their effects), D228 | RW2 (cell page, key, retire rows), FA1 (layout rows), NB1 (running the Node implementation in runtime tests) |
| U1b frontend to HIR₀ | D228 (H rule for unbox intrinsics), D230 for `.js` goals once its fit with D174/D194 is settled | MS1 (machine signatures, `callDirect`), NC1 (nested direct-only functions), RS1 (module-level machine state) |
| U1c HIR₀ to LIR-pre | D227 (`callNT`, effect fields), D238, D239 | MS1 part 3 (how direct-only calls lower) |
| U1d Perceus | D239 (pass-through borrows at tail calls) | nothing |
| U1e LLVM emission | D227 (external calls), D229 (the bindings proof it builds on), D237 | nothing |
| U1f runtime core | D231 to D235 (the run step and the condvar loop), D227 | RS1 (where its state lives), RW2, FA1, NB1 |
| U1g collector | (as before) | RW2 (cell key and page for side tables), FA1 (walking fields by layout) |
| U1h shim and link | D231 (libc shim, libuv removed from the link), D235, D237 (linker from the target table) | CV7 (Windows), CV8 (blocking calls) |
| U1i e2e runner | (as before) | nothing |

### U2. Functions, numbers and control flow for JS values

Owns: additions in `hir-build/`, `lir-build/`, `ownership/` (borrow inference), `packages/runtime/src/ops/` (abstract operations: ToNumber, ToPrimitive, ToString, numeric `+ - * / % **`, comparisons, equality, `typeof`), Number-to-string with Dragonbox (D125).

Implements: borrow inference (10.2, D116), D61 argument adaptation in the generic entry (missing parameters, extra arguments, rest), D97 proper tail calls, `switch`, `do`/`while`/`for`, labelled `break`/`continue`, `&&`/`||`/`??`, `?:`, increments.

Proof (e2e): recursive `fib(25)`; a strict tail-recursive loop to depth 1,000,000 that must not overflow the stack; number printing cases (`-0`, `NaN`, `1e21`, `0.1 + 0.2`); every program matches Node and the census is zero.

Depends on U1.

### U3. Objects and strings

Owns: additions in `hir-build/`, `lir-build/` (IC sequences 6.2), `packages/runtime/src/objects/` (shapes, transitions, out-of-line slots, dictionary mode, IC miss handlers, weak IC and transition entries per D79), `packages/runtime/src/strings/` (ropes, flattening, Latin-1 and UTF-16, D12), `packages/runtime/src/console/` (Node's `util.inspect` output for the value kinds landed so far).

Implements: D6, D12, D50 (4-entry ICs), D79; object literals with predicted shapes, `getProp`/`setProp`/`deleteProp`/`hasProp`/`defineProp`, computed property names, getters and setters in literals, object spread, template literals, optional chaining, `??` and logical assignment, string comparison and concatenation.

Proof (e2e): objects built and printed as Node prints them; a cycle (`a.self = a; b.a = a; a.b = b`) dropped and freed by the cycle-collection scope, checked with `liveCells()` before and after `liveCellsAfterCollection()`; shape transitions shared between two objects built the same way; census zero.

Depends on U2.

### U4. Closures

Owns: additions in `hir-build/` (captures, boxes, TDZ), `lir-build/` (9.4), runtime function cells.

Implements: D52 flat closures with boxes, `checkInit` TDZ, arrow functions capturing `this`, `new.target` and `arguments`, `arguments` objects (mapped and unmapped), default and rest parameters, function declarations hoisting (Annex B in sloppy code).

Proof (e2e): counters and adders; a closure stored in an object it captures (a cycle through a function cell and a box) freed by the cycle-collection scope; TDZ errors as Node reports them; census zero.

Depends on U3.

### U5. Exceptions

Owns: additions in `hir-build/` (7.4 completion records), `lir-build/` (9.5 cleanup and catch blocks), `llvm/` (13.3 for Linux and macOS first; both Windows models with the Windows bring-up), `packages/runtime/src/errors/` (Error and its native subclasses, `rt_throw`, the uncaught-exception report), libtsm's C++ part for `tsm::Exception` (D38, D83).

Implements: D10, D38, D51, D64 (foreign C++ exceptions, with the libtsm C++ part), `throw`, `try`/`catch`/`finally`, uncaught exceptions printed as Node prints them with exit status 1.

Proof (e2e): exceptions thrown through several frames that own objects, caught and rethrown through `finally`; an uncaught throw whose stderr first line and exit status match Node; the census is zero after an uncaught throw too (every unwind path releases what it owns, section 10.4).

Depends on U4.

### U6. Arrays and iteration

Owns: additions in `hir-build/` (array literals, spread, destructuring, `for-of`, `for-in`), `lir-build/`, `packages/runtime/src/arrays/`, `packages/runtime/src/iteration/`.

Implements: element kinds, holes, `length`, the iterator protocol (`getIterator`, `iterNext`, `iterClose`, `iterCloseOnThrow`), destructuring bindings and assignments, array spread, labels, `for-in` enumeration order.

Proof (e2e): arrays of objects that form cycles through elements, iteration closed by `break` and by a throw; census zero.

Depends on U5.

### U7. Future reads, kills and narrowed liveness tables

Owns: `packages/tsnc/src/hir-pass/future-reads/` (section 16: points-to, FR sets, `kill` placement), H19 in the HIR verifier, the narrowed `tsnc_liveness` tables (19.4).

Implements: D71, D73 (the self-host set has no eval call, per the census; an eval site the compiler cannot bound keeps its whole contract alive, D82's "unknown means may be needed"), D76, D87, D91, D117 (the slice is not done until this lands), D161 (Andersen-style points-to), and H19 (D137).

Proof (e2e): data that stays reachable through a global or a property but is never read again is freed at the right point, checked with `liveCells()` right after the last read, and with `liveCellsAfterCollection()` where only the tracer can reach it; census zero.

Depends on U6 and U1g (tables).

### U8. Speculation, twins and deoptimisation

Owns: `packages/tsnc/src/hir-pass/` (inference D28, invalidation sets D55, speculation D7, redundancy elimination, escape analysis D3), the twin lowering (9.7, 11.5), `LModule.resumePoints`.

Implements: D7, D28, D53, D54, D55, D75, D85, escape analysis (D3) with scalar replacement and `allocStack`, H18 (D137), D159 (`newArray` and `newArraySpread`), and D160 (the HIRₛ-to-HIR₀ block map that decides fresh resume points).

Proof (e2e): a program whose hints lie (a `number` parameter given a string) deoptimises into the twin mid-function and prints what Node prints; a speculated loop's counts drop (retain and release counts measured before and after, reported with numbers); census zero in both.

Produces `LModule.resumePoints` entries and HIRₛ entry links; their types and verifier rules (D127, D129) are owned by the `ir` branch (prerequisites), and U8 only fills them in.

Depends on U6.

### Census-driven units (D115)

Ordered by how much of the self-host set needs each one; the counts live in census.md, not here, so the plan does not go stale when the census changes. Every unit's proof is e2e programs that use its constructs the way the self-host set does, matching Node, with a zero census; from U10 on, each unit also compiles the parts of the self-host set it unblocks and runs their own tests under the compiled build.

| Unit | Constructs and APIs (census) | Owns | Implements | Depends on | Blocked by |
| --- | --- | --- | --- | --- | --- |
| U9 classes | classes, `extends`, `super`, class fields, private names, getters and setters, computed names | `hir-build/` class lowering (7.2), `packages/runtime/src/classes/` | class desugaring of 7.2, private names with brand checks, `classCreate`, home objects | U6 | none |
| U10 modules | `require`, ESM import and export, `import.meta`, `import()`, the computed sites listed in census.md's module graph | `hir-build/` module lowering, module envs (4.5), `packages/runtime/src/modules/` (CommonJS loader and ESM linking with Node's resolution) | module envs and live bindings, CommonJS `require`/`module.exports` as Node runs them; every module of the self-host set compiles into one executable per binary (D118); computed targets per D136 | U9 | CY2, CY3 answered (D206, D207); none |
| U11 RegExp | regexp literals, `RegExp` methods, `String` methods taking regexps | `packages/runtime/src/regexp/` | ECMA-262 RegExp semantics, Unicode sets as used; one pattern-to-bytecode compiler and one backtracking interpreter for literals and `new RegExp` (D171); Unicode data from the system ICU, always linked (D149, D182) | U6 | none |
| U12 built-ins | every object in census.md's generated table "Built-ins by object", in its order, with exactly the members listed there, plus every built-in named in "Possible built-ins on untyped receivers". While that table has a `[computed]` row (computed keys on untyped values; the self-host set has hundreds, mostly in TypeScript), soundness makes the list every member of every built-in that the self-host set's realm contains | `packages/runtime/src/builtins/` | ECMA-262 for each; `Intl.Collator` through system ICU (D21) | U9 | none |
| U13 coroutines and async | generator functions, `yield`, `yield*`, async functions, `await`, top-level `await`, `Promise` and its combinators | `hir-build/` (`yield`/`await` terminators), `lir-build/` (9.6), `llvm/` (coroutines, frame maps), `packages/runtime/src/coroutines/`, `packages/runtime/src/jobs/` (job queue, libuv loop) | D11, D29, D86 (deopt in coroutines comes with U8), D111 (frame slots in heap counts at suspend and resume), frame maps read by the collector (12.2); one scheduler with arrival-order delivery, like Node, on the condvar I/O design (D226, docs/condvar.md) instead of D144's event loop; completion order, Node's phases and endless sources are CV2 to CV5; completions held in raw memory and turned into cells after the wait (D185) | U6, U12 (`Promise`); the LLVM frame-map fork | CV2, CV3, CV4, CV5, CV6 |
| U14 Node subset | every Node built-in module in census.md's module graph, and every Node API in its "Node APIs" and "Possible built-ins on untyped receivers" tables | `packages/runtime/src/node/` | each API as Node v26 behaves, on libuv | U10, U13 | none |
| U15 Node-API host | the compiler loads the llvm-bindings addon | `packages/runtime/src/napi/`, our napi header | D9 (addon built from source to bitcode, LTO), D31 (raw 64-bit `napi_value`, handle-scope release lists), D105/D108 finalizers | U13 | none |
| U16 solver, after self-hosting (D134) | needed by the race analysis (D138) | `packages/tsnc/src/smt/` | D78, D82, D93, D94, D95; proof (e2e): a program with a commuting pair that only the solver can prove (two increments of one counter from two tasks) compiles, runs as Node does, zero census; a query over budget gives the same `unknown` on every run | U18 | none |
| U17 race check, after self-hosting (D134) | every pair of concurrent activities in the self-host set (census.md's race table) | `packages/tsnc/src/hir-pass/races/` | D133, D138 (solver proof of both orders), D139 (observable: per-channel bytes, exit status, final state), D140 (conservative boundary), D141 (no order declarations), D142 (only implementation-dependent orders count), D143 and D186 to D188 (order-dependent constructs: `Promise.race` and `AbortSignal` only, an explicit branch on every outcome, losers handled too; docs/ir.md section 25; the branch at a loser's point is RC4); proof (e2e): two async functions writing `x = 2` and `x = 3` must fail to compile with a diagnostic naming both functions and `x`; two tasks writing to separate objects, `Promise.all` over independent fetch-like tasks, and a timeout race that handles both outcomes compile, run as Node does, zero census; from then on tsnc's own source passes | U7, U13, U16, U18 | RC4 |
| U18 self-hosting | the whole self-host set | `harness/fixed-point/` (exists), CI | D13: stage 1 (Node-run tsnc builds tsnc, tsm, TypeScript and the dependencies), stage 2 and stage 3 byte-identical; the self-built compiler passes everything the Node-run one does; the race check does not exist yet (D134); proof: stage 2 and stage 3 byte-identical, every stage's own test suites and e2e tests pass, and every stage's executables exit with a zero census | U8 to U15 | CY2, CY3 |

U8 lands before U18 because D116 puts speculation in the slice. Classes, built-ins and the Node subset are measured, not guessed: a census entry is implemented in full, and no entry is skipped. For values the checker cannot type, the census over-reports (every built-in with a member of that name counts as used). A built-in reached at run time before its unit lands throws a run-time "not yet implemented" error (D135).

## After the slice

The incremental tracer (D90, D112) once D110's combined colour state is written in docs/ir.md; eval (D45, the frontend in libtsm); Windows targets (D65). Each follows the same pattern.

## Path to test262

1. **tsnc adapter for the harness.** `harness/adapters/tsnc/adapter.json` running `tsnc` (build) and the executable (run). Preludes (`assert.js`, `sta.js`, `doneprintHandle.js`, `compareArray.js`, `propertyHelper.js`) are separate scripts that share the global scope, which needs script GlobalDeclarationInstantiation across several scripts in one executable. A new report format `tsnc`: build failures read the `negative` field of tsnc's JSON diagnostics (docs/diagnostics.md), runtime failures read the error type from the uncaught-exception report. A census failure fails the test through exit status 70 (D119). Depends on U5.
2. **Host object `$262`.** `global`, `gc` (runs `liveCellsAfterCollection()`), `detachArrayBuffer`, `createRealm` (a clone of the image's realm, D152), `agent`; `evalScript` needs eval (D45) and fails as an ordinary failure until eval lands.
3. **Early errors.** tsnc's own early-error pass (D100, branch `early-errors`); it owns each early error, and a TypeScript table or ambiguous diagnostic nests under the innermost tsnc early error whose span contains it (D132, D172). Strictness by file kind (D147) and goals by Node's rules (D174). Early errors in modules reached only through `import()` compile to a stub that rejects with the SyntaxError, with a compile warning (D173). `await` in a class field initializer follows the spec text; the staging test `staging/sm/fields/await-identifier-module-3.js` is a recorded divergence (D148). Identifier and RegExp Unicode data come from the system ICU (D149), so results depend on the host's ICU version. Tests for proposals not in ECMA-262 count normally: tsnc's rejection of their syntax is a correct rejection (D145); every test counts (D16). The harness passes each test's goal with `--goal` (D194). Identifier and RegExp Unicode data come from the engine running tsnc (D203): Node's ICU in stage 1, the always-linked system ICU once self-hosted, so results depend on the host's ICU version (D182).
4. **Pass rates in STATUS.md** by a script that runs the suite on edamame and writes the per-directory table; no agent copies numbers by hand.
5. **Widen by failure bucket**: built-ins (Object, Function, Array, String, Number, Math, JSON, Symbol, Error, Reflect, Proxy, Map, Set, WeakMap, WeakRef), classes, generators and async (after the frame-map fork), RegExp, BigInt, typed arrays, Intl (D21), Temporal (D32), eval (D45).

## Path to Node's test suite

1. **Modules.** ESM and CommonJS across files (`require`, `module.exports`, `import`), with module environments (section 4.5).
2. **Node subset** in `packages/runtime/src/node/`: `process` (argv, env, exit, stdout/stderr streams), `path`, `fs` (libuv), timers (libuv), `Buffer`, `assert`, `util.inspect` complete.
3. **Runner** `harness/node/`: runs `test/parallel/test-{path,fs,timers,buffer,process}-*.js` from Node's source (v26.15.0), each compiled with tsnc, with Node's `test/common` compiled in; exit status decides, the census applies.
4. **Pass rates in STATUS.md** by the same kind of script.

## Questions this plan waits on

| Question | Blocks |
| --- | --- |
| CV7 Windows under the condvar interface | U1h on Windows, U13, U14 on Windows |
| CV8 libc calls that block | U1h, U14 (fs, dns) |
| MS1 machine signatures in HIR | U1b, U1c |
| NC1 nested direct-only functions that capture | U1b |
| RS1 runtime machine state | U1b, U1f |
| RW2 cell page, key and retire | U1a, U1f, U1g |
| FA1 cell fields, tails and allocation | U1a, U1f, U1g |
| NB1 runtime source under Node for tests | U1a, U1f |
