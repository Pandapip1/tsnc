# tscc and tsm design

## Decisions made by the user

These are requirements, recorded verbatim.

- **Purpose:** a rustc/cargo-like toolchain that compiles JS and TS to native code through LLVM. `eval` (and `new Function`) need not be implemented. Compiled programs must never leak memory.
- **Names:** the compiler is `tscc` (like rustc); the package manager and build tool is `tsm` (like cargo/npm; "typescript manage").
- **Self-hosted:** tscc and tsm are written in TypeScript. They bootstrap by running under Node.js, then compile themselves. The compiler source must always stay runnable under Node.
- **Parser:** TypeScript's own parser (Microsoft's TS compiler API), which tscc must eventually compile too.
- **LLVM:** in memory through @designliquido/llvm-bindings (Node-API, wraps LLVM's C++ API). It's active as of Dec 2026, but verify its LLVM version and API coverage yourself. If it needs fixes, fork it under Pandapip1, fix it there, and queue the upstreaming.
- **FFI:** Node-API only. tscc must make Node-API calls fast and move as much of that work as possible to compile time (for example treat napi_* calls as intrinsics, specialise them, inline them). The LLVM binding being a Node-API addon is intended: the same addon serves both the Node bootstrap and the self-hosted compiler.
- **Memory:** static ownership/lifetime inference at compile time where provable; reference counting plus cycle collection everywhere else. No leaks, including cycles.
- **Types:** full JS semantics. TS types are hints for choosing fast paths, guarded by runtime checks that fall back when a type lies. A program never behaves differently from JS because of its types.
- **Runtime:** ECMAScript built-ins plus a Node-compatible subset (fs, path, process, timers, Buffer). Written in TypeScript using low-level compiler intrinsics, compiled by tscc itself; a small C shim only where libuv or OS glue truly needs it.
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
- **Name clash.** An unrelated Rust project github.com/cowboycodr/tscc also compiles TS to native through LLVM.

## LLVM binding

@designliquido/llvm-bindings 10.1.0 requires LLVM 23 (its `cmake/LLVM.cmake` rejects older); nixpkgs has `llvmPackages_23` (23.1.5). Coverage read from its source (not yet built here, see STATUS.md):

- Present: about 110 IRBuilder `Create*` ops, 306 intrinsic ids, function/parameter/return attributes, calling conventions, `TargetMachine.emitToFile`/`emitToBuffer` (object and assembly), `InitializeAll*` targets, module Linker, bitcode write.
- Partial: DIBuilder (no struct, pointer or array debug types); pass manager (default pipeline by opt level, only SROA, EarlyCSE, InstCombine individually, no pipeline strings).
- Missing: `CreateMemCpy`/`CreateMemSet`, `CreateAtomicCmpXchg`, `CreateFence`, tail-call marking, bitcode read from a buffer, host CPU name and features, ORC JIT, GC statepoints (not needed with RC).
- Bugs: nothing is ever freed (Context, Module, IRBuilder, TargetMachine wrappers have no finaliser or dispose); `Linker` takes ownership of the source Module while the JS wrapper keeps the raw pointer (use after free); `createTargetMachine` does not check for a null result. These get fixed in our fork Pandapip1/llvm-bindings.

## Open questions for the user

Each question lists options, their costs and a recommendation. Nothing below is built until you choose.

### Q1. Which TypeScript parser, given TS 7 is Go?

The decision says tscc uses Microsoft's parser and must eventually compile it. TS 7 is Go, so tscc can never compile it.

- **A. Pin TS 6.0.3 (JavaScript), in our fork.** tscc compiles it; a 201k-line real program is also the best self-hosting test. Cost: frozen at 6.0 syntax; any syntax TS 7.x adds later must be backported into our fork by hand.
- **B. Use the TS 7.1 API (Go process over IPC, or the WASI build).** Always current. Cost: tscc can never compile its own parser; the compiled compiler ships or spawns a Go binary; breaks "must eventually compile too".
- **C. A at first, move to our own parser later.** Cost: contradicts "TypeScript's own parser".

Recommendation: **A**, fork `microsoft/TypeScript` at v6.0.3 as Pandapip1/TypeScript, branch `ours`. Also use its checker for type hints (Q6).

### Q2. Intermediate representations and pass structure

- **A. TS AST straight to LLVM IR.** Least code. Cost: ownership inference, guard placement and generator lowering need explicit control flow and SSA; doing them on the AST is hard and leaves it all to LLVM, which knows nothing about JS values.
- **B. One own SSA IR (CFG with explicit exception edges, JS-level ops), passes as pure functions IR to IR, then one lowering to LLVM IR.** Ownership, type-guard and Node-API passes all work on the same IR. Cost: we write and maintain the IR, its verifier and printer.
- **C. Two own IRs: high-level (JS ops, closures, generators) and low-level (explicit refcounts, shapes, tagged values), then LLVM.** Each pass sees only what it needs; the low IR is checkable for RC balance. Cost: two IRs and a lowering between them.

Recommendation: **C**. RC balance and "no leaks" are then checkable in the low IR before LLVM sees it.

### Q3. Ownership and lifetime inference, and where RC starts

- **A. RC everywhere, then a pass removes redundant increment/decrement pairs.** Simple and always correct. Cost: slow; most savings depend on the pass.
- **B. Perceus-style precise RC insertion with borrow inference (owned versus borrowed parameters), plus escape analysis.** Values freed at last use; non-escaping objects go on the stack or in a function-local region with no RC at all. RC starts wherever a value escapes into the heap, a closure, a global, a generator frame, or an unknown call. Cost: escape analysis must be sound across closures and `arguments`; reuse optimisations only apply to provably unique objects since JS objects are mutable.
- **C. Region inference (Tofte-Talpin / MLKit).** Bulk freeing. Cost: regions can hold garbage for a long time in loops (memory growth that looks like a leak), complex.
- **D. Lobster-style compile-time ownership that elides most RC.** Cost: less studied for languages with dynamic shapes.

Recommendation: **B**.

### Q4. Cycle collection

- **A. Bacon-Rajan synchronous trial deletion.** Decrements that leave a count above zero buffer a candidate root; collection scans only the subgraph reachable from candidates. Collects every cycle. Pauses scale with that subgraph. Run at event-loop turn boundaries and when the buffer fills.
- **B. A plus compile-time acyclic marking (Nim ORC).** Values that cannot be in a cycle (strings, numbers, BigInt, typed arrays, shapes proven to hold only acyclic values) are never buffered. Cost: the analysis; JS objects are mostly not provably acyclic.
- **C. CPython-style generational scan of all container objects.** Cost: tracks every container; pauses scale with the young generation.
- **D. Backup tracing collector over the whole heap.** Cost: needs stack maps and root enumeration, which is a tracing GC.

Every option needs every container to be traversable: closure environments, generator and async frames, Map, Set, WeakMap, Promise reactions, bound functions. This forces Q11 (generators) to make frames visible.

"Never leak" needs a measurable definition. Proposal: after the final collection at exit, the heap census is zero live objects, checked on every test in every harness.

Recommendation: **B**, with the exit census as the definition.

### Q5. Value representation

- **A. NaN-boxing, 64-bit, with an int32 tag (JSC/SpiderMonkey style).** Doubles stay unboxed, so no allocation and no RC traffic for numbers. Pointers fit in 48 bits on all four first targets; 32-bit targets fit naturally. Cost: relies on the top 16 address bits being free (arm64 MTE/TBI on some Linux systems); every pointer use masks.
- **B. Pointer tagging with small ints, doubles boxed (V8 style).** Cost: each non-small number is a heap allocation with RC.
- **C. 128-bit tag plus payload (QuickJS style).** Simplest. Cost: twice the memory for values, two registers per value, napi_value cannot be the value itself.

Typed fast paths use raw f64, i32 or pointers in registers regardless; this choice governs storage and boundaries.

Recommendation: **A**.

### Q6. Object layout

- **A. Hidden classes (shapes) with transition trees, inline slots plus an overflow array, dictionary mode after deletes or very many properties; elements stored apart with kinds (packed int, packed double, packed value, holey, dictionary).**
- **B. Always a hash map.** Simple. Cost: slow property access everywhere.
- **C. A, plus shapes predicted at compile time from TS classes, interfaces and object literals.** Code loads at fixed offsets after a shape-id compare; a lying type fails the compare and takes the generic path.

Second part: per-site inline caches stored in mutable data slots (no code patching) for sites with no predicted shape. Cost: a data slot per site.

Recommendation: **C plus data inline caches**.

### Q7. Type-guided fast paths and guards

- **A. Per-operation guards: guard, inline fast path, out-of-line generic path, merge.** No deoptimisation. Cost: code size.
- **B. Function versioning: a specialised clone for typed parameters, entry guard dispatching to the generic clone; inside the clone, guards only where untyped values enter.** Cost: two copies of typed functions.
- **C. Speculation with deoptimisation into the generic version (frame reconstruction).** Fastest steady state. Cost: very complex ahead of time; on-stack state transfer.

Where hints come from: the TS checker's types, plus our own type inference on the IR, so proven types need no guard at all.

Recommendation: **A within functions plus B at call boundaries**, TS checker types plus own inference, no deoptimisation.

### Q8. Low-level intrinsics for the runtime language

- **A. A typed intrinsic module (`tscc:intrinsics`) with nominal branded types (i8 to u64, f32, f64, `Ptr<T>`, `Raw`), load/store, pointer arithmetic, value tag ops, refcount ops, LLVM intrinsic calls and `extern` C declarations.** Runtime code is ordinary TS that type-checks with the TS checker. RC is still inserted automatically for JS values; raw memory is manual.
- **B. A decorator or annotation dialect (`@inline`, `@unsafe`) on otherwise normal TS.** Cost: semantics hidden in annotations; weaker types.
- **C. Inline LLVM IR text.** Cost: untyped strings, against principle 14.

Recommendation: **A**.

### Q9. How Node-API calls get compiled

Compiled programs have no Node, so the tscc runtime must itself implement the napi_* ABI for any addon, including the LLVM binding in the self-hosted compiler.

- **A. Binary ABI only: the runtime exports napi_* functions; addons load with dlopen.** napi_value is our 64-bit value itself (with Q5 A); handle scopes become RC borrow scopes. Works with prebuilt binaries. Cost: every call is an opaque call; nothing inlines.
- **B. A plus building addons from source to LLVM bitcode and linking them with the runtime's napi implementation (also bitcode) under LTO.** napi_* calls inline and specialise into direct runtime ops; most npm addons ship sources (node-gyp, cmake-js; node-addon-api is header-only). Cost: tsm must drive clang for addon sources and match their build flags.
- **C. B plus treating napi_* as IR intrinsics recognised in our own IR** (for napi calls emitted from TS-side declarations). Cost: a second path to the same thing.

Recommendation: **B**, A as the path for addons that only ship binaries.

### Q10. Exceptions

- **A. LLVM zero-cost unwinding (invoke, landing pads).** Cost: a cleanup pad for every live RC value at every call; Windows SEH differs from Itanium EH; larger binaries.
- **B. Explicit status: every call that can throw returns a flag checked by the caller (Swift-style error register).** Same on every target; matches Node-API's pending-exception model; RC cleanup is plain code. Cost: a branch after each call that can throw.

Recommendation: **B**.

### Q11. Generators and async functions

- **A. LLVM coroutine intrinsics.** Cost: LLVM picks the frame layout, so the cycle collector cannot traverse frames (Q4).
- **B. Our own state-machine lowering in the IR,** frames as ordinary heap objects with known slots. Cost: we write the lowering.
- **C. Stackful coroutines (separate stacks).** Cost: stacks are opaque to RC and cycle collection; memory per generator.

Recommendation: **B**.

### Q12. Strings

- **A. Flat UTF-16 only.** Cost: double memory for ASCII.
- **B. Flat Latin-1 or UTF-16 per string, chosen at creation.** Cost: two code paths in string built-ins.
- **C. B plus ropes for concatenation, flattened on first indexed access.**

Recommendation: **C**.

### Q13. Bootstrap stages

Stage 0 is the tscc source under Node; stage 1 is built by stage 0; stage 2 by stage 1; stage 3 by stage 2; stage 2 and stage 3 must match byte for byte, and stage 2 must pass everything stage 0 passes.

How Node runs the source:
- **A. Node runs the `.ts` files directly (type stripping, erasable syntax only: no enums, namespaces or parameter properties).** No build step; one source of truth. The rule is mechanically checkable with `erasableSyntaxOnly`.
- **B. The source is compiled to JS by tsc first.** Any TS syntax. Cost: a build step before stage 0.

Runtime library: built per target as part of every stage, or prebuilt and shipped? Rebuilding per stage keeps the fixed point honest.

Recommendation: **A**, runtime rebuilt in every stage.

### Q14. Repo and package layout

- **A. One repo, npm workspaces: `packages/tscc`, `packages/runtime`, `packages/tsm`, `packages/intrinsics` (types only), `harness/`, `proofs/`.** tsm takes over the workspace once it can.
- **B. One package.** Cost: tsm, compiler and runtime ship together.
- **C. Several repos.** Cost: cross-repo changes for every interface change.

Recommendation: **A**.

### Q15. tsm lockfiles and manifest

- **A. Read and write npm's `package-lock.json` v3 exactly; tsm-specific settings in a `tsm` field in package.json.** Existing npm projects build as they are.
- **B. Own `tsm.lock`, importing from package-lock on first run.** Cost: a second lockfile.
- **C. A plus reading pnpm and yarn lockfiles.** Cost: three formats.

Recommendation: **A**, C later as backlog.

### Q16. Scope of built-ins and test262 exclusions

The decision allows "documented exclusions" but does not say which.

- **ECMA-402 Intl** (intl402, 3,421 tests; Node's own Intl needs ICU): include with ICU linked, include later, or exclude.
- **Temporal** (6,775 tests): include or defer.
- **SharedArrayBuffer, Atomics, Workers** (agents in test262): include or defer.
- **Annex B, staging.**
- **How eval tests are identified** (counts on the pinned suite, 53,999 tests; no `features` tag exists for it):
  - by directory (`built-ins/eval`, `language/eval-code`, `annexB/language/eval-code`): 826 files; misses eval used elsewhere;
  - static scan for direct `eval(`: 1,495; indirect forms (`(0,eval)`, `.eval`): 686; `Function(` or `new Function(`: 358; text scans over-match (comments, strings);
  - runtime detection: `eval` and `Function` throw a distinct "needs eval" error and the runner classes those tests as excluded; exact by construction, no list to maintain. Not counted yet.
  - Harness files themselves use it: `fnGlobalObject.js` (`Function('return this')`, about 130 tests), `resizableArrayBufferUtils.js` (about 188), `wellKnownIntrinsicObjects.js` (about 10). Excluding those tests loses unrelated coverage; alternatively the compiler could constant-fold `Function('return this')`, which is a special case the rules forbid unless you allow it.
- **`$262.evalScript`** (33 tests) runs a script string at runtime, which is eval in all but name: exclude with eval, or support it.
- **`$262.agent`** needs threads, SharedArrayBuffer and `Atomics.wait`; **`$262.createRealm`** needs several realms in one process.

Recommendation: everything in ECMA-262 including Annex B and Temporal; Intl with ICU as a later milestone; staging reported but not gating; eval tests identified at runtime by the throwing stub; `evalScript` excluded with eval; realms and agents in scope.


### Q17. Differential testing corpus and comparison

- Fuzzer: Fuzzilli (FuzzIL, needs Swift; designed for crashes, outputs nondeterministic programs unless constrained), a grammar-based generator of deterministic self-checking programs written by us, or both.
- Real-world corpus: npm package test suites, web-tooling-benchmark, TypeScript's own test cases.
- What must match: stdout and exit status for sure; uncaught-error output on stderr differs in format (options in STATUS.md).

- Module kind of corpus files: the runner compiles each as an ES module while Node decides `.js`/`.ts` by its own detection. Options: require `.mjs`/`.mts`; or force ESM in the Node run.
- How a compiler reports a negative (expected-error) test: currently a stderr line `test262-error: phase=<parse|resolution|runtime> type=<Name>`; alternative: structured diagnostics output by tscc.

Recommendation: our own deterministic generator first (Fuzzilli outputs need nondeterminism filtering), plus npm test suites; compare stdout, exit status and the error's name and message only; `.mjs`/`.mts` for corpus files; structured diagnostics from tscc for negative tests (tooling needs them anyway), replacing the stderr line.

### Q18. Name

`tscc` is also the name of an unrelated LLVM TS compiler (cowboycodr/tscc). Keep the name, or rename? Recommendation: keep it; note the clash.

### Q19. How the LLVM binding frees LLVM objects

The binding currently frees nothing. LLVM ownership is nested (Context owns Types and Constants; Module owns Functions; Linker consumes a Module).

- **A. Node-API finalisers, with each wrapper holding a reference to its parent** (a Module wrapper keeps its Context wrapper alive; a consumed Module's wrapper is marked consumed and throws on use). Natural Node-API style; under tscc's RC the finalisers run deterministically at last use. Cost: finaliser order under Node's GC is not deterministic, so parent references are required for safety.
- **B. Explicit `dispose()` (and `Symbol.dispose` for `using`).** Deterministic everywhere. Cost: a missed dispose is a leak; double dispose must be an error.
- **C. Both: A as the guarantee, B for prompt release.**

Recommendation: **C**. The fork changes the binding's interface, so upstream may want only part of it.

### Q20. Link LLVM statically or dynamically into the binding

- **A. Static (upstream's choice).** One self-contained `.node`. Cost: about 250 MB of static libraries linked in; large addon, long links.
- **B. Shared `libLLVM` (nix ships it).** Small addon, fast builds, less disk. Cost: the shipped compiler needs `libLLVM` beside it; a change in our fork.

Recommendation: **B**. One build everywhere; the toolchain ships `libLLVM` next to tscc, as rustc does.
