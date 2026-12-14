# Codegen slice plan

Plan for the top-priority item in BACKLOG.md: a working compiler with the memory machinery from the start (user, 2026-12-14: "definitely make sure the memory management machinery is there but let's also get a working compiler too").

Pipeline: TS source -> HIR₀ -> LIR-pre -> Perceus -> LIR -> LLVM IR (llvm-bindings fork, experimental Node-API build, D108) -> object -> linked executable that runs.

This plan stays inside DESIGN.md (D1 to D114) and docs/ir.md. Every shape choice they do not settle is a question in [questions-pending.md](questions-pending.md), cited here as **(CSn)**, **(IGn)** or **(EE1)**. A unit marked "blocked by" a question does not start until the user answers it.

## Rules every unit follows

- **Memory machinery from the first program.** Perceus counts (D3), the cycle collector at both scopes (D4, D89, D110), heap counts kept by the store barrier (section 19.3), the exit census (D4, D84) and `liveCells()` / `liveCellsAfterCollection()` (D92) all exist before the first program runs. No unit compiles a program without them.
- **Every test checks the census.** Every e2e test compiles a program, runs it, compares stdout and exit status, and fails if the census reports a live cell (CS5 decides how the result reaches the test).
- **Every pass is verified.** `verifyHir` after every HIR pass, `verifyLir` on LIR-pre, `verifyLirCounted` (L1 to L16, including the balance rule L13) after Perceus, LLVM's verifier on every emitted module. A verifier failure is a compiler bug, never repaired (section 1).
- **The runtime is TS on `tsnc:intrinsics`** (D8, D98), compiled by tsnc through the same pipeline, Perceus included. C only for OS glue in a small shim (libuv, memory from the OS, process exit).
- **Nothing blocks what comes later.** The incremental tracer (D90), SMT eval narrowing (D78), speculation (D7), coroutines (D11, D29) and eval (D45) plug into the shapes built here: the full trace is the 19.2 phase machine from the start (run to completion in the slice), the barrier keeps heap counts from the start, liveness tables use the 19.4 format from the start, and every function gets its direct and generic entries (D61) from the start.
- **Test time.** The e2e suite stays under 5 minutes, measured (project memory: test speed).
- **Commits.** Per the user's rules: `[WIP]`/`[UNTESTED]` only on work branches, one topic per commit, `Assisted-by: Claude Code`.

## Prerequisites (owned by other running work)

| Item | Where | Needed by |
| --- | --- | --- |
| IR code merged to main, with sections 21 to 23 applied and IG1 to IG5 answered | branch `ir` (being rebased) | every unit |
| llvm-bindings fork built with `NAPI_EXPERIMENTAL` and pure finalizers (D105, D108); the dispose loop passes (it failed on `llvm-proof` 11ebbb3: RSS 171.8 to 333.8 MiB) | Pandapip1/llvm-bindings `ours`, proof on `llvm-proof` | U1 |
| LLVM 23 through nix (`llvmPackages_23`, D20 shared libLLVM) | flake.nix | U1 |

The LLVM coroutine frame-map fork (D29) is not needed until generators and async functions (after the slice).

## Units

The plan is a walking skeleton first (U1: one small program through every stage, with the whole memory machinery), then vertical units that each widen the language through every stage. The runtime is compiled by tsnc itself, so the frontend must handle every construct the runtime source uses; runtime source only uses constructs that have landed.

Order: U1, then U2 to U5 in order (each needs the previous one's runtime code), U6 and U7 after U5, U8 after U6. Language scope is CS1; stage order is CS2.

### U1. Walking skeleton

Program: `console.log(1 + 2); console.log("a" + "b");` and a runtime written in the same subset plus intrinsics. Proof: stdout `3\nab\n`, exit 0, census zero, and `liveCells()` checks around a block of allocations (e2e). U1 is split into parts with separate owners; the e2e test is the shared proof, and each part also has its own unit tests.

| Part | Owns | Implements | Blocked by |
| --- | --- | --- | --- |
| U1a intrinsics table | `packages/intrinsics/` (new workspace): the typed table (D98), the generated `tsnc:intrinsics` declaration file, the Node implementation on a simulated heap (section 14.1) | D8, D67, D98; groups: integer and float arithmetic, raw loads and stores, pointer arithmetic, tagging (3.1), header and shape access (3.2), retain and release for raw-held references, C calls | IG2 |
| U1b frontend to HIR₀ | `packages/tsnc/src/hir-build/` (scope analysis 7.1, lowering 7.2 for the U1 subset, hints 7.3) | D47, D49, D51, D52, D57 (only what U1 needs); constants, `binary`, `globalLoad`, `getProp`, `call`, functions, `if`/`while`/`for`, `let`/`const` as SSA, intrinsic imports (H13, 21.6) | CS1, IG4 |
| U1c HIR₀ to LIR-pre | `packages/tsnc/src/lir-build/` (9.1, 9.3, 9.4, 9.5) | D48, D61 (direct and generic entries, `tailcc`), D97; generic ops become `invoke` of runtime functions | CS2, CS8 |
| U1d Perceus | `packages/tsnc/src/ownership/` (10.3; borrow inference 10.2 per CS2) | D2, D3; balance check L13 runs after it | IG5, CS2 |
| U1e LLVM emission | `packages/tsnc/src/llvm/` (13.1, 13.2 without coroutines, 13.3 landing pads, 13.4, 13.5 `tsnc_liveness`, 13.6) | D10, D38, D61, D63 (`ptr addrspace(1)`, non-integral), D97, D105, D108 | IG6 |
| U1f runtime core | `packages/runtime/` (new workspace): allocator and pages, header and rcword (3.2, D88 site ids), retain/release slow paths, count overflow side table (D109), free with release of children by trace layout, heap counts through the barrier's always-on half (19.3), shapes and transitions (6.1), flat strings (D12), the global object and `console.log` for numbers and strings | D4, D6, D12, D50, D88, D109 | CS6, CS7, CS8, CS9 |
| U1g collector | `packages/runtime/src/collector/` and the compiler side of `tsnc_liveness` in `packages/tsnc/src/liveness/` | D4, D89, D110: one algorithm, two scopes. Cycle-collection scope over ORC's candidate buffer (trial deletion, collect-white rule 12.3); full trace as the 19.2 phase machine, run to completion at exit and by `liveCellsAfterCollection()`. D91 BDD tables and the allocation-site map (19.4). D92 intrinsics. Exit census (D4, D84) with a per-site report of survivors | CS3, CS5, CS10 |
| U1h startup and linking | `packages/runtime/shim/` (C), `packages/tsnc/src/link/`, the code-generation step in `packages/tsnc/src/compile.ts` (replacing "code generation is not implemented") | D20, D39's order (initialise, run, final collection, census), libuv loop (event-loop decision); tsm `build`/`run` use it | CS4, CS6 |
| U1i e2e runner | `packages/tsnc/test/e2e/` (programs, expected output, runner) | D4 "checked in every test", D17 (each e2e program also runs under Node; exit status, stdout and first stderr line must match) | CS5 |

Dependencies inside U1: U1a first; U1b, U1e, U1f in parallel after it; U1c after U1b; U1d after U1c; U1g after U1f; U1h after U1e and U1f; U1i with U1h. The whole of U1 is done only when the shared e2e test passes on Linux x86_64 and macOS arm64.

### U2. Functions, numbers and control flow for JS values

Owns: additions in `hir-build/`, `lir-build/`, `packages/runtime/src/ops/` (abstract operations: ToNumber, ToPrimitive, ToString, numeric `+ - * / % **`, comparisons, equality, `typeof`), Number-to-string (CS11).

Implements: borrow inference (10.2, per CS2), D61 argument adaptation in the generic entry (missing parameters, extra arguments, rest), D97 proper tail calls, `switch`, `do`/`while`/`for`, labelled `break`/`continue`, `&&`/`||`/`??`, `?:`, increments, default parameters.

Proof (e2e): recursive `fib(25)`; a strict tail-recursive loop to depth 1,000,000 that must not overflow the stack; number printing cases (`-0`, `NaN`, `1e21`, `0.1 + 0.2`); every program matches Node and the census is zero.

Depends on U1. Blocked by CS1, CS11.

### U3. Objects and strings

Owns: additions in `hir-build/`, `lir-build/` (IC sequences 6.2), `packages/runtime/src/objects/` (shapes, transitions, out-of-line slots, dictionary mode, IC miss handlers, weak IC and transition entries per D79), `packages/runtime/src/strings/` (ropes, flattening, Latin-1 and UTF-16, D12), `packages/runtime/src/console/` (Node's `util.inspect` output for the value kinds landed so far).

Implements: D6, D12, D50 (4-entry ICs), D79; object literals with predicted shapes, `getProp`/`setProp`/`deleteProp`/`hasProp`/`defineProp`, computed keys, template literals, string comparison and concatenation.

Proof (e2e): objects built and printed as Node prints them; a cycle (`a.self = a; b.a = a; a.b = b`) dropped and freed by the cycle-collection scope, checked with `liveCells()` before and after `liveCellsAfterCollection()`; shape transitions shared between two objects built the same way; census zero.

Depends on U2. Blocked by CS1, CS7.

### U4. Closures

Owns: additions in `hir-build/` (captures, boxes, TDZ), `lir-build/` (9.4), runtime function cells.

Implements: D52 flat closures with boxes, `checkInit` TDZ, arrow functions capturing `this`, `new.target` and `arguments`, `arguments` objects (mapped and unmapped), function declarations hoisting (Annex B in sloppy code).

Proof (e2e): counters and adders; a closure stored in an object it captures (a cycle through a function cell and a box) freed by the cycle-collection scope; TDZ errors as Node reports them; census zero.

Depends on U3.

### U5. Exceptions

Owns: additions in `hir-build/` (7.4 completion records), `lir-build/` (9.5 cleanup and catch blocks), `llvm/` (13.3 for Linux and macOS first; both Windows models with the Windows bring-up), `packages/runtime/src/errors/` (Error and its native subclasses, `rt_throw`, the uncaught-exception report), libtsm's C++ part for `tsm::Exception` (D38, D83).

Implements: D10, D38, D51, D64 (foreign C++ exceptions, with the libtsm C++ part), `throw`, `try`/`catch`/`finally`, uncaught exceptions printed as Node prints them with exit status 1.

Proof (e2e): exceptions thrown through several frames that own objects, caught and rethrown through `finally`; an uncaught throw whose stderr first line and exit status match Node; the census is zero after an uncaught throw too (every unwind path releases what it owns, section 10.4).

Depends on U4.

### U6. Arrays and iteration

Owns: additions in `hir-build/` (array literals, spread, destructuring, `for-of`, `for-in`), `lir-build/`, `packages/runtime/src/arrays/`, `packages/runtime/src/iteration/`.

Implements: element kinds, holes, `length`, the iterator protocol (`getIterator`, `iterNext`, `iterClose`, `iterCloseOnThrow`), `for-in` enumeration order.

Proof (e2e): arrays of objects that form cycles through elements, iteration closed by `break` and by a throw; census zero.

Depends on U5. Blocked by CS1.

### U7. Future reads, kills and narrowed liveness tables

Owns: `packages/tsnc/src/hir-pass/future-reads/` (section 16: points-to, FR sets, `kill` placement), H19 in the HIR verifier, the narrowed `tsnc_liveness` tables (19.4).

Implements: D71, D73 (without SMT: an eval site in the slice can only be one the compiler cannot bound, so it keeps its whole contract alive, D82's "unknown means may be needed"), D76, D87, D91.

Proof (e2e): data that stays reachable through a global or a property but is never read again is freed at the right point, checked with `liveCells()` right after the last read, and with `liveCellsAfterCollection()` where only the tracer can reach it; census zero.

Depends on U3 (property locations) and U1g (tables). Blocked by CS3.

### U8. Speculation, twins and deoptimisation

Owns: `packages/tsnc/src/hir-pass/` (inference D28, invalidation sets D55, speculation D7, redundancy elimination, escape analysis D3), the twin lowering (9.7, 11.5), `LModule.resumePoints`.

Implements: D7, D28, D53, D54, D55, D75, D85, and escape analysis (D3) with scalar replacement and `allocStack`.

Proof (e2e): a program whose hints lie (a `number` parameter given a string) deoptimises into the twin mid-function and prints what Node prints; a speculated loop's counts drop (retain and release counts measured before and after, reported with numbers); census zero in both.

Depends on U6. Blocked by CS2, IG1, IG3.

## What comes after the slice

Coroutines (D11, D29, D86, D111) after the LLVM fork lands; the incremental tracer (D90, D112) once D110's combined colour state is written in docs/ir.md (section 23 says it is still to be specified); classes (U4 extended); eval (D45, needs the frontend in libtsm); SMT (D78). Each follows the same pattern: a unit with owned files and an e2e proof with a zero census.

## Path to test262

1. **tsnc adapter for the harness.** `harness/adapters/tsnc/adapter.json` running `tsnc` (build) and the executable (run). Preludes (`assert.js`, `sta.js`, `doneprintHandle.js`, `compareArray.js`, `propertyHelper.js`) are separate scripts that share the global scope, which needs script GlobalDeclarationInstantiation across several scripts in one executable. A new report format `tsnc`: build failures read the `negative` field of tsnc's JSON diagnostics (docs/diagnostics.md), runtime failures read the error type from the uncaught-exception report. A census failure fails the test through the exit status (CS5). Depends on U5.
2. **Host object `$262`.** `global`, `gc` (runs `liveCellsAfterCollection()`), `detachArrayBuffer`, `createRealm`, `agent`; `evalScript` needs eval (D45) and fails as an ordinary failure until eval lands.
3. **Early errors.** tsnc's own early-error pass (D100, branch `early-errors`), with EE1 answered.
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
| CS1 language scope | U1b, U2, U3, U6 |
| CS2 stage order | U1c, U1d, U8 |
| CS3 future reads in the slice | U1g, U7 |
| CS4 runtime packaging and linking | U1h |
| CS5 leak check in tests | U1g, U1i, test262 step 1 |
| CS6 realm construction | U1f, U1h |
| CS7 allocator and cell layouts | U1f, U3 |
| CS8 runtime ABI sources | U1c, U1f |
| CS9 OS memory source | U1f |
| CS10 cycle-collection trigger | U1g |
| CS11 number to string | U2 |
| CS12 unsupported constructs | all units |
| IG1 ResumeSig | U8 |
| IG2 intrinsic names | U1a |
| IG3 H11 links | U8 |
| IG4 BindingId scope | U1b |
| IG5 box* ownership | U1d |
| IG6 static cells | U1d, U1e |
| IG7 RC results of `select` and `intrinsic` | U1c, U1d |
| EE1 early-error overlap | test262 step 3 |
