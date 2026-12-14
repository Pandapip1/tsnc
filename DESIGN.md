# tsnc and tsm design

## Decisions made by the user

These are requirements, recorded verbatim.

- **Purpose:** a rustc/cargo-like toolchain that compiles JS and TS to native code through LLVM. `eval` (and `new Function`) need not be implemented. Compiled programs must never leak memory.
- **Names:** the compiler is `tsnc` ("TypeScript native compiler", like rustc; renamed from tscc on 2026-12-13); the package manager and build tool is `tsm` (like cargo/npm; "typescript manage").
- **Self-hosted:** tsnc and tsm are written in TypeScript. They bootstrap by running under Node.js, then compile themselves. The compiler source must always stay runnable under Node.
- **Parser:** TypeScript's own parser (Microsoft's TS compiler API), which tsnc must eventually compile too.
- **LLVM:** in memory through @designliquido/llvm-bindings (Node-API, wraps LLVM's C++ API). It's active as of Dec 2026, but verify its LLVM version and API coverage yourself. If it needs fixes, fork it under Pandapip1, fix it there, and queue the upstreaming.
- **FFI:** Node-API only. tsnc must make Node-API calls fast and move as much of that work as possible to compile time (for example treat napi_* calls as intrinsics, specialise them, inline them). The LLVM binding being a Node-API addon is intended: the same addon serves both the Node bootstrap and the self-hosted compiler.
- **Memory:** static ownership/lifetime inference at compile time where provable; reference counting plus cycle collection everywhere else. No leaks, including cycles.
- **Types:** full JS semantics. TS types are hints for choosing fast paths, guarded by runtime checks that fall back when a type lies. A program never behaves differently from JS because of its types.
- **Runtime:** ECMAScript built-ins plus a Node-compatible subset (fs, path, process, timers, Buffer). Written in TypeScript using low-level compiler intrinsics, compiled by tsnc itself; a small C shim only where libuv or OS glue truly needs it.
- **Event loop:** libuv.
- **Packages:** package.json, lockfiles and the npm registry, so existing projects build as-is. tsm subcommands are like cargo's: new, build, run, test, and so on.
- **Targets:** every triple LLVM supports, through LLVM. macOS arm64, Linux x86_64, Linux arm64 and Windows x86_64 are tested first.
- **Correctness:** all four are required:
  (1) test262, minus eval and documented exclusions;
  (2) Node's own test suite for the APIs we implement;
  (3) a self-hosting fixed point: stage 2 and stage 3 are byte-identical, and the self-built compiler passes everything the Node-run one does;
  (4) differential testing against Node on a fuzzed and real-world corpus.

Binding working rules from the user's AGENTS.md that shape everything below: fix the general mechanism, never the instance; no hidden repair steps; no flags for experiments; as close to purely functional as the language allows, with exact types (principle 14).

## Facts checked for this document (2026-12-13)

- **TypeScript.** `typescript@latest` is 7.0.2, the Go port. 7.0 has no programmatic API; 7.1 (RC 2026-12-04) adds `typescript/sync` and `typescript/async` clients that talk to the Go process, plus an experimental WASI build. TS 6.0 is "the last release based on the current JavaScript codebase"; latest is 6.0.3 (2026-04-16), no 6.1. `lib/typescript.js` 6.0.3 is 201,039 lines (8.7 MB) and uses no `eval`, `new Function`, `with` or `Proxy`; it uses generators, async functions, Symbols, BigInt, WeakMap/WeakRef, getters, and conditional `require` of fs, path, os, crypto, perf_hooks, inspector and one computed plugin `require`.
- **Node.js.** v26 is Active LTS (26.15.0). Type stripping is stable and on by default; only erasable syntax runs (no enums, namespaces, parameter properties). `--experimental-transform-types` was removed in v26. Node-API max version is 10.
- **libuv.** 1.53.0 (2026-09-24). Tier 1: Linux, macOS 11+, Windows 10+.
- **test262.** HEAD e4a5a93 (2026-12-12), 53,999 tests: built-ins 23,909, language 23,979, intl402 3,421, staging 1,487, annexB 1,086. Temporal-tagged 6,775. About 1,787 files contain `eval(` or `Function(`; no `features` tag marks them.
- **@designliquido/llvm-bindings.** 10.1.0 (2026-12-02), built with cmake-js and node-addon-api. LLVM version and coverage: see "LLVM binding" below.
- **Prior art.** Static Hermes (AOT, typed mode guarded, Hades GC), Porffor (JS to C, about 50% test262), Perry (SWC + LLVM, generational GC), scriptc (Vercel Labs, LLVM, subset), ChadScript (rejects `any` and runtime shape changes), js2wasm (WasmGC, 88% test262). None combines full semantics with RC plus cycle collection. Nim ORC is the closest memory model (Bacon-Rajan trial deletion with acyclic-type pruning). Perceus and Lean 4 give precise RC insertion and borrow inference but do not collect cycles.

## LLVM binding

@designliquido/llvm-bindings 10.1.0 requires LLVM 23 (its `cmake/LLVM.cmake` rejects older); nixpkgs has `llvmPackages_23` (23.1.5). Coverage read from its source (not yet built here, see STATUS.md):

- Present: about 110 IRBuilder `Create*` ops, 306 intrinsic ids, function/parameter/return attributes, calling conventions, `TargetMachine.emitToFile`/`emitToBuffer` (object and assembly), `InitializeAll*` targets, module Linker, bitcode write.
- Partial: DIBuilder (no struct, pointer or array debug types); pass manager (default pipeline by opt level, only SROA, EarlyCSE, InstCombine individually, no pipeline strings).
- Missing: `CreateMemCpy`/`CreateMemSet`, `CreateAtomicCmpXchg`, `CreateFence`, tail-call marking, bitcode read from a buffer, host CPU name and features, ORC JIT, GC statepoints (not needed with RC).
- Bugs: nothing is ever freed (Context, Module, IRBuilder, TargetMachine wrappers have no finaliser or dispose); `Linker` takes ownership of the source Module while the JS wrapper keeps the raw pointer (use after free); `createTargetMachine` does not check for a null result. These get fixed in our fork Pandapip1/llvm-bindings (see D19, D20).

## Decisions on the first open questions (user, 2026-12-13)

These answer Q1 to Q20 of the first version of this document (git history has the options and costs). They are requirements.

- **D1. Parser:** TypeScript 6.0.3, the last JavaScript TypeScript, in our fork Pandapip1/TypeScript (branch `ours`, PandapipBot as collaborator). Its checker supplies the type hints.
- **D2. IRs:** two IRs. A high-level SSA IR (JS operations, closures, generators), then a low-level IR with explicit refcounts, shapes and tagged values. Refcount balance is checked on the low-level IR before LLVM.
- **D3. Ownership:** Perceus-style precise refcount insertion with borrow inference, plus escape analysis (non-escaping values need no refcount).
- **D4. Cycles:** Nim ORC style: Bacon-Rajan trial deletion with compile-time acyclic marking. "Never leaks" means zero live objects at exit after the final collection, checked in every test of every harness.
- **D5. Values:** NaN-boxing.
- **D6. Objects:** shapes (hidden classes) predicted from TS types, plus inline caches stored as data.
- **D7. Fast paths:** speculation plus deoptimisation.
- **D8. Intrinsics:** a typed `tsnc:intrinsics` module.
- **D9. Node-API:** addons that ship sources are built to LLVM bitcode and linked with the runtime's napi implementation under LTO, so napi_* calls inline; binary-only addons use the exported napi_* functions.
- **D10. Exceptions:** LLVM zero-cost unwinding.
- **D11. Generators and async:** LLVM coroutines, with the cycle collector made to work with coroutine frames.
- **D12. Strings:** Latin-1 or UTF-16 per string, plus ropes.
- **D13. Bootstrap:** TS 6.0.3's tsc builds the compiler to JS first, so full TS syntax is allowed. The source must always be buildable and runnable through Node. Stage 2 and stage 3 must be byte-identical.
- **D14. Layout:** one repo, npm workspaces (`packages/tsnc`, `packages/runtime`, `packages/tsm`, `packages/intrinsics`, plus `harness/` and `proofs/`).
- **D15. Lockfile:** npm's package-lock.json v3; tsm settings in a `tsm` field in package.json.
- **D16. Scope:** all of ECMA-262, including Annex B, Temporal, and Intl now. Nothing is excluded from test262 up front: `eval` and `Function` throw a custom exception (`EvalUnsupportedError`), and a test that hits it counts as xfail.
- **D17. Differential testing:** our own deterministic program generator plus npm test suites. Compare exit status, stdout and the first line of stderr. tsnc emits structured diagnostics.
- **D18. Name:** the compiler is tsnc ("TypeScript native compiler"); the repo is Pandapip1/tsnc.
- **D19. LLVM binding memory:** Node-API finalisers whose wrappers keep their parent objects alive, plus explicit `dispose()`.
- **D20. LLVM linking:** the binding links the shared libLLVM.
- **D21. Intl:**
  - Intl support is an explicit compile option, on by default. It can be set on the command line and in package.json (in the `tsm` field).
  - It is implemented by linking the system ICU, found through pkg-config (libicu). It is not rewritten in TypeScript.
  - If Intl is enabled, the program needs it and pkg-config can't find libicu, the link step fails with a clear error.
  - With Intl turned off: if static analysis proves the program uses Intl, that is a compile error pointing at the use; otherwise, any reference to Intl at runtime throws a ReferenceError whose message says Intl was disabled at compile time.
  - This is the one sanctioned C dependency in the runtime, beyond the small libuv/OS glue.

- **D22. Libraries:** packages used as libraries compile to library objects. Shared libraries are the default; static is on request.
- **D23. Mangling:** Itanium C++ mangling. How package names and versions map into it (so two versions of one package can coexist) is still open (N10).
- **D24. C++ exports (C++ only, not C, since C does not fit Itanium mangling):** every normally exported function becomes a C++-callable symbol, with C++ headers generated automatically. For types C++ can't express directly, the runtime library **libtsm** provides C++ definitions (classes, enums, constructors, destructors).
- **D25. What crosses the boundary:** C++ primitive types plus napi_value handles (our own Node-API implementation).
- **D26. C++ exports trust the type hints:** the C++ signature uses the hinted types as exact native types, with no guards at the boundary (a fibonacci function is exported as int64 to int64, not JS value to JS value; `fibonacci([])` is possible in JS but not through the C++ export). Inside the program, JS semantics and guards stay as decided (D7); this applies only to C++ entry points. How TS types map to C++ types is open (N11).

## Open questions for the user

New shape questions raised by the decisions above. Nothing that depends on one is built until it is answered.

### N1. How deoptimisation works ahead of time (D7)

A speculated fast path whose guard fails must continue in generic code with the same state.

- **A. Deopt exits in our own IR.** Every guard failure branches to an exit block that materialises the live values (and, after inlining, the chain of inlined frames) into a frame-state record and calls the generic version of the function at a matching resume point. The generic version gets one resume entry per deopt site. All in IR, the same on every target, checkable. Cost: one resume entry per site makes generic versions bigger.
- **B. LLVM `deopt` operand bundles plus stack maps.** The runtime reads the stack map at a failing guard and rebuilds the generic frame. Cost: stack-map parsing and frame rebuilding per target and calling convention; unusual LLVM features with less support on Windows.
- **C. Deopt only at function entry and loop headers** (the generic version re-runs from the last safe point). Cost: needs side effects since that point to be replayable, which JS rarely allows.

Also: after a site deopts, does it stay generic (a per-site counter in data) or keep speculating? Recommendation: **A**, and a site that fails its guard N times switches to generic permanently, with N a compile-time constant.

### N2. Where speculation guesses come from (D7)

- **A. TS types plus our own type inference only.**
- **B. A plus profile-guided optimisation** (an instrumented build records types per site; a second build speculates on them).

Recommendation: **A** now, B as a later backlog item.

### N3. Coroutine frames and the cycle collector (D11)

LLVM's CoroSplit chooses the coroutine frame layout, so the collector cannot see which slots hold values.

- **A. Values that live across a suspend and hold references are kept in a heap object we lay out (one per generator), and the LLVM frame holds only scalars and the pointer to it.** The collector traverses our object like any other. Cost: we decide spills for reference values ourselves, duplicating part of CoroSplit for them.
- **B. Fork LLVM so CoroSplit emits a per-coroutine frame map** (which offsets hold values). Cost: an LLVM fork to maintain and upstream; the binding must expose the maps.
- **C. Conservative scanning of frames.** Cost: unsound for refcounting (a misread slot cannot be decremented safely). Not viable.

Recommendation: **A**.

### N4. NaN-boxing encoding (D5)

- **A. JSC style: doubles stored offset by 2^49; pointers stored raw (top 16 bits zero); int32 and the other immediates in reserved high patterns.** Pointer use needs no masking, which suits refcount operations (the most frequent). Cost: an add/subtract to box or unbox each double.
- **B. SpiderMonkey "punbox" style: doubles raw; everything else in the NaN space with a 17-bit tag.** Doubles are free. Cost: every pointer use masks the tag off.

Recommendation: **A**.

### N5. napi_value representation (D9, D5)

napi_value is pointer-sized; on 32-bit targets a NaN-boxed 64-bit value does not fit.

- **A. A handle arena everywhere: napi_value points to a slot in the current handle scope's arena.** One behaviour on every target; handle scopes map onto refcount borrow scopes; with LTO the arena access inlines. Cost: a store per value crossing into an addon.
- **B. The 64-bit value itself on 64-bit targets, an arena on 32-bit ones.** Cost: a platform branch in shared code, which the rules forbid.

Recommendation: **A**.

### N6. Temporal time zones (D16, D21)

Temporal needs the time zone database; ICU carries one, but Intl can be turned off.

- **A. Temporal uses ICU's zone data; with Intl off, Temporal is limited to UTC and fixed offsets** and named zones throw like Intl does (compile error when proven, ReferenceError-style error otherwise). Cost: Temporal behaviour depends on the Intl option.
- **B. Temporal reads the OS time zone database** (`/usr/share/zoneinfo` on Unix; Windows has no tzdb files, so ICU is needed there anyway). Cost: a platform split, and a second data source that can disagree with ICU.
- **C. Treat named-zone Temporal as part of the Intl option** (same as A, stated as one option covering both).

Recommendation: **A**.

### N7. tsnc's command line and structured diagnostics (D17)

- Command line: mirror rustc (`tsnc main.ts -o main`, `--target <triple>`, `--emit=llvm-ir,asm,obj,link`, `-C opt-level=`, `-C intl=on|off`) or define our own. Recommendation: mirror rustc.
- Diagnostics: **A.** rustc-style JSON lines (`--error-format=json`), human-readable by default; **B.** LSP `Diagnostic` objects as JSON lines; **C.** SARIF 2.1. Each diagnostic carries the test262 phase (parse, resolution, runtime) and error type where it applies. Recommendation: **A** with LSP-compatible ranges, so editors and the harness read the same thing.

### N8. What goes in the `tsm` field, and how tsm finds tsnc (D15)

- Field contents (it must at least carry the Intl option, D21): cargo-like `profiles` (`dev`, `release`: opt level, debug info, Intl option, speculation), `targets`; or keep it to build options only. Recommendation: cargo-like profiles, nothing else until needed.
- Finding tsnc: **A.** tsnc is a devDependency of the project (pinned per project like `typescript`); **B.** a rustup-like toolchain manager; **C.** whatever `tsnc` is on PATH. Recommendation: **A**.

### N9. The two IRs' data models (D2)

The exact instruction sets of the high-level and low-level IRs are data models, so they are your call. Options: **A.** an agent drafts `docs/ir.md` (types, instructions, invariants, verifier rules, text form) for your review before any IR code; **B.** you specify them. Recommendation: **A**.

### N10. Package names and versions in Itanium mangling (D23)

Two versions of one package must coexist in one process, so the version must be part of every symbol.

- **A. Package as an outer namespace, version as an inner one:** `pkg::v1_2_3::module::fn` mangled as nested names (`_ZN3pkg6v1_2_37module2fnE...`). Readable in demanglers. Cost: npm names contain `@`, `/`, `.` and `-`, so they need an escape scheme inside identifiers (for example `_` followed by hex); exact version strings with prerelease and build tags get long.
- **B. Package plus a semver-compatibility bucket:** `v1` for `1.x.y`, `v0_3` for `0.3.x` (cargo's rule). Symbols stay stable across compatible updates, so a shared library can be swapped for a compatible version. Cost: two copies in the same bucket cannot coexist, so tsm must unify them (as cargo does).
- **C. Package plus a short hash of the exact resolved version and integrity** (rustc's crate disambiguator). Always unique. Cost: symbols are not readable and change with every release; C++ headers must use these names or aliases.
- **D. Module path inside the package:** file path segments as further nested namespaces (all options), escaped as in A.

Recommendation: **B** with A's escape scheme and D for module paths: readable, matches cargo, and swappable shared libraries within a compatible range.

### N11. How TS types map to C++ types at exports (D24, D25, D26)

The boundary trusts the hints (D26), so each mapping is exact and unguarded. Callers inside the program still go through the JS-semantics version; the export is a separate entry point.

- **`number`:**
  - **A.** Always `double`. Simple and exact to JS. Cost: fibonacci becomes double to double, not the int64 the user's example shows.
  - **B.** `std::int64_t` when the compiler proves the function integral (integral inputs give integral results in the safe-integer range, by range analysis), else `double`. Cost: a signature changes when the body changes; the proof can fail on correct integer code.
  - **C.** Only explicit `tsnc:intrinsics` types (`i64`, `i32`, `f64`, ...) give integer C++ types; plain `number` is `double`. Cost: exported integer functions must be annotated with intrinsic types.
  - What happens when an int64 result would exceed the safe-integer range inside the export: wrap, saturate, or `std::terminate`.
  - Recommendation: **C** with `std::terminate` on overflow: explicit, stable signatures, nothing guessed.
- **`boolean`:** `bool`. **`bigint`:** `std::int64_t`/`std::uint64_t` only with an intrinsic type, else a `tsm::BigInt` handle.
- **Strings:** **A.** `tsm::String` (refcounted RAII handle, UTF-8 and UTF-16 views); **B.** `std::string` (UTF-8 copy); **C.** `std::string_view` for parameters, `tsm::String` for results. Recommendation: **C**.
- **Arrays `T[]`:** **A.** `std::span<T>` borrowed for parameters, `std::vector<T>` for results (copies), when `T` maps to a primitive; **B.** a `tsm::Array<T>` RAII handle (no copy, element access through the handle); **C.** A for primitive `T`, B otherwise. Typed arrays map to `std::span` of their element type. Recommendation: **C**.
- **Objects:** **A.** a generated C++ class per exported TS class or interface (RAII handle; getters, setters, methods); **B.** a plain C++ struct copied by value for interfaces whose fields all map to primitives; **C.** both, by that rule. Recommendation: **C**.
- **Unions:** string-literal unions to a generated `enum class`; `T | undefined` and optional parameters to `std::optional<T>`; discriminated unions of object types to `std::variant` of their mapped types; any other union to napi_value. Recommendation: these rules.
- **Functions** (callbacks): `std::function` of the mapped signature, or a `tsm::Function<Sig>` handle. Recommendation: `tsm::Function<Sig>` (keeps the closure alive by refcount).
- **No usable hint** (`any`, `unknown`, implicit any): **A.** napi_value; **B.** a compile error asking for a hint on exported functions. Recommendation: **A**.
- Ownership: libtsm handle classes are RAII (copy retains, move transfers, destructor releases), so C++ callers cannot leak or double free.

### N12. JS exceptions thrown into C++ callers (D10, D24)

- **A. A JS exception is a C++ exception:** tsnc's zero-cost unwinding uses the Itanium C++ exception ABI with a libtsm exception class `tsm::Exception` holding the JS value, so it propagates into C++ callers and C++ exceptions propagate back into JS as catchable values. No conversion at the boundary. Cost: tsnc's unwinding is tied to the C++ personality routine and runtime (libc++abi/libstdc++, MSVC EH on Windows).
- **B. Own personality and exception class; exported wrappers catch at the boundary and rethrow as `tsm::Exception`.** Cost: a landing pad in every exported wrapper; C++ exceptions thrown into JS need the reverse wrapper.
- **C. Abort the process on an exception crossing the boundary.**

Recommendation: **A**.

### N13. Runtime start and the event loop when the host is C++ (D22, D24)

- **A. An RAII `tsm::Runtime` object: the constructor initialises; `run()` runs the event loop until idle; the destructor runs the final collection and the heap census.** The host decides when the loop runs.
- **B. Lazy start on the first call, and each exported call runs the loop until idle before returning.** Cost: async work started by one call silently blocks the caller.

Recommendation: **A**.

### N14. Eval tests that catch the error (D16)

Tests such as `assert.throws(SyntaxError, () => eval("..."))` catch `EvalUnsupportedError`, then fail with a Test262Error, so they count as fail, not xfail. In a sample of 33 eval-related runs: 16 pass, 11 xfail, 6 fail this way.

- **A. The runtime records any eval or `Function` attempt and prints an `EvalUnsupportedError:` line at exit; a test that did not pass and attempted eval is xfail.** A test that passes despite the attempt stays a pass.
- **B. Leave them as failures.** Cost: about a third of eval tests show as real failures that no compiler change can fix.
- **C. Make `EvalUnsupportedError` uncatchable (it ends the program).** Cost: it is then not a JS exception, against "throw a custom exception".

Also: does `$262.evalScript` count as eval (so its 33 tests are xfail)? It runs a script string at runtime, which is eval in all but name. Recommendation: yes.

Recommendation: **A**.

### N15. tsm command details (cargo-like)

- `tsm new @scope/name`: **A.** reject scoped names; **B.** create the directory `name` with `"name": "@scope/name"` in package.json. Recommendation: **B**.
- Finding package.json for `build`, `run`, `test`: **A.** current directory only; **B.** walk up parent directories like cargo, stopping at the first package.json (and resolving to the workspace root for workspace-wide commands). Recommendation: **B**.
- Flags: add cargo's `--manifest-path`, `-p <package>`, `--release` (selects the release profile, N8) when tsm is wired to tsnc. Recommendation: yes, together with N8.

### N16. What `tsm new` creates

- **A. Like cargo: `package.json` (name, version, private, `type: module`), `src/main.ts`, `tsconfig.json`, `.gitignore`, and `git init`.**
- **B. `package.json` and `src/main.ts` only;** tsnc needs no tsconfig (its options come from the `tsm` field).
- **C. A and a `tsm` field with the default profiles (N8).**

Recommendation: **C** once N8 is answered; until then nothing.

### N17. How the workspace depends on our TypeScript fork (D1)

The fork Pandapip1/TypeScript has branch `ours` at the v6.0.3 commit, with no patches yet. The workspace currently uses npm's `typescript@6.0.3` (the same release).

- **A. A git dependency on the fork (`github:Pandapip1/TypeScript#<commit>`).** Cost: npm downloads the whole repository archive (100+ MB) and runs its build on install, on a disk-short, loaded Mac.
- **B. Build the fork's package once per change and attach the tarball to a release on the fork (made as PandapipBot); depend on that tarball URL with its integrity hash.** Cost: one build per fork change; a release on a public fork is visible to others.
- **C. npm's `typescript@6.0.3` until the fork carries its first patch, then B.** Cost: a temporary state the rules discourage.

Recommendation: **B**.

### N18. The main thread's [[CanBlock]] (test262 `CanBlockIsTrue` / `CanBlockIsFalse`)

Node's main thread can block (`Atomics.wait` works), so tests flagged `CanBlockIsFalse` do not apply to it by the spec; the runner reports them as "inapplicable", not excluded.

- **A. CanBlock true on every thread, like Node.** The 2 `CanBlockIsFalse` tests are inapplicable.
- **B. False on the main thread** (it runs the event loop), like browsers. The 7 `CanBlockIsTrue` tests are inapplicable there and run in workers.

Recommendation: **A** (Node compatibility).
