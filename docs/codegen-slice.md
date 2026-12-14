# Codegen slice plan

Plan for the top-priority item in BACKLOG.md: a working compiler with the memory machinery from the start (user, 2026-12-14: "definitely make sure the memory management machinery is there but let's also get a working compiler too").

Pipeline: TS source -> HIR₀ -> LIR-pre -> Perceus -> LIR -> LLVM IR (llvm-bindings fork, experimental Node-API build, D108) -> object -> linked executable that runs.

This plan stays inside DESIGN.md (D1 to D133) and docs/ir.md. Every shape choice they do not settle is a question in [questions-pending.md](questions-pending.md), cited here by its id (IGn, STn, CS13, Rn). A unit marked "blocked by" a question does not start until the user answers it. Answered questions are cited by their decision (D115 to D132).

**Scope (D115).** The slice is everything needed to self-host: the language, built-ins and Node APIs that tsnc's own source uses, measured by `tools/lang-census`, which follows the module graph with Node's own resolution from the real entry points (the `bin` of packages/tsnc and packages/tsm, and every source file of packages/intrinsics and packages/runtime), so every npm dependency they reach is included (TypeScript, tsm's dependencies, and llvm-bindings once tsnc imports it). Its output is committed as [tools/lang-census/census.md](../tools/lang-census/census.md). `npm run census:check` regenerates it and fails on any difference (after `npm run build`). It is part of `npm test`, which is what enforces it today. Measured on edamame from a fresh clone of 03944b3 (after `npm ci`): `census:check` 29.6 s wall, 48.4 s user CPU; the whole `npm test` (build, package and tools tests, census check) 58.1 s wall, 132.3 s user CPU, inside the 5-minute budget. The pre-commit hook `.githooks/pre-commit` runs it when a commit touches package sources, manifests, the lockfile or the census (enabled per clone with `npm run hooks:install`; `tools/hooks/pre-commit.test.ts` checks that its pathspecs match). The CI workflow `.github/workflows/census.yml` exists but does not run: GitHub Actions is blocked by billing for this repo, so it enforces nothing until billing is fixed (backlog). A construct the census newly finds joins the unit that owns it. The slice ends with tsnc compiling itself (U18).

## Rules every unit follows

- **Memory machinery from the first program.** Perceus counts (D3), the cycle collector at both scopes (D4, D89, D110), heap counts kept by the store barrier (section 19.3), the exit census (D4, D84) and `liveCells()` / `liveCellsAfterCollection()` (D92) all exist before the first program runs. No unit compiles a program without them.
- **Every test checks the census.** Every executable runs the leak census in every build; survivors print as a per-allocation-site report on stderr and the process exits with status 70 (D119). Every harness therefore fails a leaking test through the exit status with no extra wiring.
- **Every pass is verified.** `verifyHir` after every HIR pass, `verifyLir` on LIR-pre, `verifyLirCounted` (L1 to L16, including the balance rule L13) after Perceus, LLVM's verifier on every emitted module. A verifier failure is a compiler bug, never repaired (section 1).
- **The runtime is TS on `tsnc:intrinsics`** (D8, D98), compiled by tsnc through the same pipeline, Perceus included, and linked into the program's LLVM module (D118). Its ABI (runtime functions, cell layouts) is declared in typed TS tables, checked against the compiled bodies (D122). C only for OS glue in a small shim: page mapping (D123), libuv, process exit.
- **Constructs not yet implemented** are a compile error `not yet implemented: <construct>` with the span (D126, an approved exception to principle 3). It disappears construct by construct as units land.
- **Generic first (D116).** Every JS op lowers to a runtime call; borrow inference lands in U2; speculation and the other optimising passes in U8.
- **Nothing blocks what comes later.** The incremental tracer (D90), SMT eval narrowing (D78), speculation (D7), coroutines (D11, D29) and eval (D45) plug into the shapes built here: the full trace is the 19.2 phase machine from the start (run to completion in the slice), the barrier keeps heap counts from the start, liveness tables use the 19.4 format from the start, and every function gets its direct and generic entries (D61) from the start.
- **Test time.** The e2e suite stays under 5 minutes, measured (project memory: test speed).
- **Commits.** Per the user's rules: `[WIP]`/`[UNTESTED]` only on work branches, one topic per commit, `Assisted-by: Claude Code`.

## Prerequisites (owned by other running work)

| Item | Where | Needed by |
| --- | --- | --- |
| IR code merged with D127 to D131 applied, IG6 to IG10 answered, and MERGE1 answered (H18 and H19) | branch `ir` (f3cd651 under review) | every unit |
| llvm-bindings fork: `ours` c29bf17 built with `NAPI_EXPERIMENTAL` and basic finalizers (D105, D108); proof 24/24 on Linux. The dispose loop still grows 18 MiB (down from 162 MiB); being investigated | Pandapip1/llvm-bindings `ours`, proof on `llvm-proof` | U1 (U1e can start; the dispose growth must be fixed before U18) |
| LLVM coroutine frame-map fork (D29, D62, D104), owned by the LLVM agent | Pandapip1/llvm-project `coro-frame-maps` | U13: on the critical path, since the census finds generators and async functions in the self-host set |
| LLVM 23 through nix (`llvmPackages_23`, D20 shared libLLVM) | flake.nix | U1 |

## Units

The plan is a walking skeleton first (U1: one small program through every stage, with the whole memory machinery), then vertical units that each widen the language through every stage. The runtime is compiled by tsnc itself, so the frontend must handle every construct the runtime source uses; runtime source only uses constructs that have landed.

Order: U1, then U2 to U6 in order (each needs the previous one's runtime code), U7 after U6, then the census-driven units U9 to U15 in the order below (most-used constructs first), U16 and U17 for D133 (their place depends on SM1), and U18 self-hosting. U8 (speculation, D116) runs beside U9 to U15 and must land before U18. The critical path is U1 to U6, U13 (waits on the frame-map fork), then U16 and U17 if SM1 puts them in the slice, then U18.

### U1. Walking skeleton

Program: `console.log(1 + 2); console.log("a" + "b");` and a runtime written in the same subset plus intrinsics. Proof: stdout `3\nab\n`, exit 0, census zero, and `liveCells()` checks around a block of allocations (e2e). U1 is split into parts with separate owners; the e2e test is the shared proof, and each part also has its own unit tests.

| Part | Owns | Implements | Blocked by |
| --- | --- | --- | --- |
| U1a intrinsics table | `packages/intrinsics/` (new workspace): the typed table (D98), the generated `tsnc:intrinsics` declaration file, the Node implementation on a simulated heap (section 14.1) | D8, D67, D98, D128 (plain string names in the global table); groups: integer and float arithmetic, raw loads and stores, pointer arithmetic, tagging (3.1), header and shape access (3.2), retain and release for raw-held references, C calls | IG9, IG14, IA1 to IA7 |
| U1b frontend to HIR₀ | `packages/tsnc/src/hir-build/` (scope analysis 7.1, lowering 7.2 for the U1 subset, hints 7.3) | D47, D49, D51, D52, D57 (only what U1 needs), D126, D130 (module-wide `BindingId`); constants, `binary`, `globalLoad`, `getProp`, `call`, functions, `if`/`while`/`for`, `let`/`const` as SSA, intrinsic imports (H13, 21.6) | IG9, IG10 |
| U1c HIR₀ to LIR-pre | `packages/tsnc/src/lir-build/` (9.1, 9.3, 9.4, 9.5) | D48, D61 (direct and generic entries, `tailcc`), D97, D116, D122; generic ops become `invoke` of runtime functions | IG7 |
| U1d Perceus | `packages/tsnc/src/ownership/` (10.3; borrow inference 10.2 lands in U2, D116) | D2, D3, D116 (owned parameters first), D131 (`box*` results are static borrows); balance check L13 runs after it | IG7 |
| U1e LLVM emission | `packages/tsnc/src/llvm/` (13.1, 13.2 without coroutines, 13.3 landing pads, 13.4, 13.5 `tsnc_liveness`, 13.6) | D10, D38, D61, D63 (`ptr addrspace(1)`, non-integral), D97, D105, D108, D118; static cells and the static realm (D120, docs/ir.md section 24) | IG6, IG8 (text form used by its golden tests) |
| U1f runtime core | `packages/runtime/` (new workspace): the ABI tables (D122), allocator on size-classed 64 KiB pages (D121), header and rcword (3.2, D88 site ids), retain/release slow paths, count overflow side table (D109), free with release of children by trace layout, heap counts through the barrier's always-on half (19.3, including stores into static cells, section 24.2), shapes with exactly the shape's inline slots (D121), flat strings (D12), the static realm with the global object and `console.log` for numbers and strings (D120) | D4, D6, D12, D50, D88, D109, D120, D121, D122 | IG6 |
| U1g collector | `packages/runtime/src/collector/` and the compiler side of `tsnc_liveness` in `packages/tsnc/src/liveness/` | D4, D89: one algorithm, two scopes. Cycle-collection scope over ORC's candidate buffer (trial deletion, collect-white rule 12.3), triggered by ORC's adaptive threshold and at event-loop turn boundaries (D124), using the header's colour bits (3.2). Full trace as the 19.2 phase machine with its states in the page side tables, run to completion at exit and by `liveCellsAfterCollection()`, with static cells scanned per section 24.3 (ST3, ST4); because it always runs to completion, the mutator never runs during marking, so the barrier's marking halves are built but never active. The two scopes never overlap in the slice, so D110's shared-colour state is not built: it is not yet written in docs/ir.md, and it comes with the incremental tracer (D90). D91 BDD tables in their final format with every location live (D117) and the allocation-site map (19.4). D92 intrinsics. Exit census (D4, D84) with a per-site report of survivors and exit status 70 (D119) | IG6, ST1, ST3, ST4 |
| U1h startup and linking | `packages/runtime/shim/` (C), `packages/tsnc/src/link/`, the code-generation step in `packages/tsnc/src/compile.ts` (replacing "code generation is not implemented") | D20, D118 (runtime bitcode linked into the program's module, then the system `c++` driver with the shim and libuv), D123 (the shim maps pages), D39's order (initialise, run, final collection, census); tsm `build`/`run` use it | none |
| U1i e2e runner | `packages/tsnc/test/e2e/` (programs, expected output, runner) | D4 "checked in every test" through D119's exit status, D17 (each e2e program also runs under Node; exit status, stdout and first stderr line must match); every failure names its stage: build (tsnc), link, run, or census (exit status 70, D119), so a link failure is told apart from an emission failure, which LK3 B depends on | LC1 |

Dependencies inside U1: U1a first; U1b, U1e, U1f in parallel after it; U1c after U1b; U1d after U1c; U1g after U1f; U1h (the shim and the link step) may be built early on its own branch (`u1h-shim-link`), but it lands with or after U1e and U1f, wired into the code-generation step; U1i with U1h. The whole of U1 is done only when the shared e2e test passes on Linux x86_64 and macOS arm64.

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

Implements: D71, D73 (the self-host set has no eval call, per the census; an eval site the compiler cannot bound keeps its whole contract alive, D82's "unknown means may be needed"), D76, D87, D91, D117 (the slice is not done until this lands).

Proof (e2e): data that stays reachable through a global or a property but is never read again is freed at the right point, checked with `liveCells()` right after the last read, and with `liveCellsAfterCollection()` where only the tracer can reach it; census zero.

Depends on U6 and U1g (tables).

### U8. Speculation, twins and deoptimisation

Owns: `packages/tsnc/src/hir-pass/` (inference D28, invalidation sets D55, speculation D7, redundancy elimination, escape analysis D3), the twin lowering (9.7, 11.5), `LModule.resumePoints`.

Implements: D7, D28, D53, D54, D55, D75, D85, and escape analysis (D3) with scalar replacement and `allocStack`.

Proof (e2e): a program whose hints lie (a `number` parameter given a string) deoptimises into the twin mid-function and prints what Node prints; a speculated loop's counts drop (retain and release counts measured before and after, reported with numbers); census zero in both.

Produces `LModule.resumePoints` entries and HIRₛ entry links; their types and verifier rules (D127, D129) are owned by the `ir` branch (prerequisites), and U8 only fills them in.

Depends on U6.

### Census-driven units (D115)

Ordered by how much of the self-host set needs each one; the counts live in census.md, not here, so the plan does not go stale when the census changes. Every unit's proof is e2e programs that use its constructs the way the self-host set does, matching Node, with a zero census; from U10 on, each unit also compiles the parts of the self-host set it unblocks and runs their own tests under the compiled build.

| Unit | Constructs and APIs (census) | Owns | Implements | Depends on | Blocked by |
| --- | --- | --- | --- | --- | --- |
| U9 classes | classes, `extends`, `super`, class fields, private names, getters and setters, computed names | `hir-build/` class lowering (7.2), `packages/runtime/src/classes/` | class desugaring of 7.2, private names with brand checks, `classCreate`, home objects | U6 | none |
| U10 modules | `require`, ESM import and export, `import.meta`, `import()`, the computed sites listed in census.md's module graph | `hir-build/` module lowering, module envs (4.5), `packages/runtime/src/modules/` (CommonJS loader and ESM linking with Node's resolution) | module envs and live bindings, CommonJS `require`/`module.exports` as Node runs them; every module of the self-host set compiles into one executable per binary (D118) | U9 | MOD1 |
| U11 RegExp | regexp literals, `RegExp` methods, `String` methods taking regexps | `packages/runtime/src/regexp/` | ECMA-262 RegExp semantics, Unicode sets as used | U6 | CS13 |
| U12 built-ins | every object in census.md's generated table "Built-ins by object", in its order, with exactly the members listed there, plus every built-in named in "Possible built-ins on untyped receivers". While that table has a `[computed]` row (computed keys on untyped values; the self-host set has hundreds, mostly in TypeScript), soundness makes the list every member of every built-in that the self-host set's realm contains | `packages/runtime/src/builtins/` | ECMA-262 for each; `Intl.Collator` through system ICU (D21) | U9 | none |
| U13 coroutines and async | generator functions, `yield`, `yield*`, async functions, `await`, top-level `await`, `Promise` and its combinators | `hir-build/` (`yield`/`await` terminators), `lir-build/` (9.6), `llvm/` (coroutines, frame maps), `packages/runtime/src/coroutines/`, `packages/runtime/src/jobs/` (job queue, libuv loop) | D11, D29, D86 (deopt in coroutines comes with U8), D111 (frame slots in heap counts at suspend and resume), frame maps read by the collector (12.2) | U6, U12 (`Promise`); the LLVM frame-map fork | EL1 (the job queue's shape) |
| U14 Node subset | every Node built-in module in census.md's module graph, and every Node API in its "Node APIs" and "Possible built-ins on untyped receivers" tables | `packages/runtime/src/node/` | each API as Node v26 behaves, on libuv | U10, U13 | none |
| U15 Node-API host | the compiler loads the llvm-bindings addon | `packages/runtime/src/napi/`, our napi header | D9 (addon built from source to bitcode, LTO), D31 (raw 64-bit `napi_value`, handle-scope release lists), D105/D108 finalizers | U13 | none |
| U16 solver (in the slice only if SM1 says so) | needed by the race analysis if R1 is B or C | `packages/tsnc/src/smt/` | D82, D93, D94, D95, for the race analysis only; D78's eval narrowing stays after the slice (SM1 A); proof (e2e): a program with a commuting pair that only the solver can prove (two increments of one counter from two tasks) compiles, runs as Node does, zero census; a query over budget gives the same `unknown` on every run | U7 | SM1, R1 |
| U17 race analysis (place set by SM1) | every pair of concurrent activities in the self-host set (census.md's race table) | `packages/tsnc/src/hir-pass/races/` | D133: commutativity of concurrent activities or a compile error naming both activities and the object; proof (e2e): two async functions writing `x = 2` and `x = 3` must fail to compile with a diagnostic naming both functions and `x`; two tasks writing to separate objects, and `Promise.all` over independent fetch-like tasks, compile, run as Node does, zero census; tsnc's own source passes | U7, U13, U16 if R1 needs it | SM1, R1 to R6, EL1 |
| U18 self-hosting | the whole self-host set | `harness/fixed-point/` (exists), CI | D13: stage 1 (Node-run tsnc builds tsnc, tsm, TypeScript and the dependencies), stage 2 and stage 3 byte-identical; the self-built compiler passes everything the Node-run one does; D133 holds on tsnc's own source (if SM1 puts it in the slice); proof: stage 2 and stage 3 byte-identical, every stage's own test suites and e2e tests pass, and every stage's executables exit with a zero census | U8 to U15, and U16, U17 per SM1 | SM1 |

U8 lands before U18 because D116 puts speculation in the slice. Classes, built-ins and the Node subset are measured, not guessed: a census entry is implemented in full, and no entry is skipped. For values the checker cannot type, the census over-reports (every built-in with a member of that name counts as used). A built-in reached at run time before its unit lands follows RT1.

## After the slice

The incremental tracer (D90, D112) once D110's combined colour state is written in docs/ir.md; eval (D45, the frontend in libtsm); Windows targets (D65). Each follows the same pattern.

## Path to test262

1. **tsnc adapter for the harness.** `harness/adapters/tsnc/adapter.json` running `tsnc` (build) and the executable (run). Preludes (`assert.js`, `sta.js`, `doneprintHandle.js`, `compareArray.js`, `propertyHelper.js`) are separate scripts that share the global scope, which needs script GlobalDeclarationInstantiation across several scripts in one executable. A new report format `tsnc`: build failures read the `negative` field of tsnc's JSON diagnostics (docs/diagnostics.md), runtime failures read the error type from the uncaught-exception report. A census failure fails the test through exit status 70 (D119). Depends on U5.
2. **Host object `$262`.** `global`, `gc` (runs `liveCellsAfterCollection()`), `detachArrayBuffer`, `createRealm` (ST2), `agent`; `evalScript` needs eval (D45) and fails as an ordinary failure until eval lands.
3. **Early errors.** tsnc's own early-error pass (D100, branch `early-errors`); it owns each early error and TypeScript's diagnostic at the same span becomes a note (D132).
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
| IG6 static cells and the realm's source | U1e, U1f |
| IG7 RC results of `select` and `intrinsic` | U1c, U1d |
| IG8 text form | U1e golden tests, every unit's LIR golden tests |
| IG9 `ref` in HIR | U1a, U1b |
| ST1 weak references at the exit sweep | U1g |
| ST2 realms created at run time | test262 step 2 |
| CS13 RegExp engine | U11 |
| SM1 SMT in the slice | U16, U17, U18 |
| MAC1 minimum macOS | U1h (macOS link) |
| LK1 to LK4 `main`, shim build, link test, libuv | U1h |
| NIX1, NIX2 patched LLVM in the flake | U13 (frame-map fork) |
| MERGE1 merging `ir` before H18/H19 | every unit (prerequisite) |
| RT1 built-ins reached before they land | every unit's run-time behaviour |
| MOD1 computed `require`/`import()` | U10 |
| LC1 `liveCells()` under Node | U1i |
| ST3, ST4 static cells in the root walk | U1g |
| ST5 which image holds the realm | U1f, U10 (libraries) |
| IG10 to IG14 IR questions | U1b (IG10), U8 (IG11, IG12), U7 (IG13), U1a (IG14) |
| IA1 to IA7 intrinsics questions | U1a |
| EE2 to EE5 early errors | test262 step 3 |
| R1 to R6 races | U16, U17 |
| EL1 deterministic scheduling | U13, U17 |
