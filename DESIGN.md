# tsnc and tsm design

## Decisions made by the user

These are requirements, recorded verbatim.

- **Purpose:** a rustc/cargo-like toolchain that compiles JS and TS to native code through LLVM. ~~`eval` (and `new Function`) need not be implemented.~~ (superseded by D45) Compiled programs must never leak memory.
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
  (1) test262, ~~minus eval and documented exclusions~~ (superseded by D16 and D45: nothing is excluded, eval tests count normally);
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
- **D16. Scope:** all of ECMA-262, including Annex B, Temporal, and Intl now. Nothing is excluded from test262 up front. (The eval clause, "`eval` and `Function` throw `EvalUnsupportedError` and count as xfail", is superseded by D45.)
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

## Decisions on the second open questions (user, 2026-12-14)

These answer N1 to N18 (git history has the options). They are requirements.

- **D27 (N1). Deoptimisation (replaced by D75):** through LLVM stack maps (deopt operand bundles / stack maps; the runtime rebuilds the generic frame from the stack map).
- **D28 (N2). Speculation guesses:** TS types plus our own type inference, for now.
- **D29 (N3). Coroutine frames:** fork LLVM so its coroutine passes emit frame maps that the cycle collector reads. The change is made as an upstreamable patch in our LLVM fork; upstreaming is queued and needs approval to send.
- **D30 (N4). NaN-boxing encoding:** JSC style (pointers raw, doubles offset by 2^49, int32 and other immediates in reserved high patterns).
- **D31 (N5). napi_value:** the raw 64-bit value on every target, defined by our own header.
  - tsm always rebuilds addons from source against our header and ignores shipped prebuilt binaries.
  - Addons with no source at all still work on 64-bit targets, where the value fits in a pointer; they are unsupported on 32-bit targets.
  - Handle scopes keep a release list so values stay alive until the scope closes.
- **D32 (N6). Temporal time zones:** the OS time zone database. If this relies on an existing library, that library can be a compile option like Intl (D21).
- **D33 (N7). tsnc command line and diagnostics:** rustc-style flags; rustc-style JSON diagnostics with LSP-compatible ranges.
- **D34 (N8). The `tsm` field:** cargo-like profiles, which also carry the Intl option (D21). tsnc is a devDependency of each project.
- **D35 (N9). IR data models:** an Opus agent drafts `docs/ir.md` (both IRs' instruction sets, types and invariants). No IR code until the user approves it.
- **D36 (N10). Mangling namespace:** the Itanium namespace is the package name only, with no version. Version conflicts are left to the dynamic loader: Spicule (the user's libc) gives each dynamic library its own base address. Behaviour with other loaders and static linking is written down below.
- **D37 (N11). C++ type mapping at exports:**
  - A hinted `number` crosses as a boxed number (double XOR int).
  - Strings: `std::string_view` in, `tsm::String` out.
  - Arrays: `std::span` in and `std::vector` out for primitive elements; `tsm::Array<T>` handles otherwise. Typed arrays: `std::span` of their element type.
  - Objects: plain C++ structs for interfaces whose fields are all primitives; generated RAII handle classes otherwise.
  - Unions: string-literal unions to `enum class`; `T | undefined` and optional parameters to `std::optional<T>`; discriminated unions to `std::variant`; other unions to napi_value.
  - Callbacks: `tsm::Function<Sig>` handles.
  - No usable hint (`any`, `unknown`, implicit any): napi_value.
  - libtsm handle classes are RAII: copy retains, move transfers, destructor releases.
- **D38 (N12). Exceptions across C++:** JS exceptions are real C++ exceptions (`tsm::Exception` on the Itanium C++ exception ABI), in both directions.
- **D39 (N13). C++ host start:** an RAII `tsm::Runtime`: the constructor initialises, `run()` runs the event loop until idle, the destructor runs the final collection and the heap census.
- **D40 (N14).** Superseded by D45.
- **D41 (N15). tsm discovery and flags:** npm-like: npm's own package.json discovery rules, and npm's flags (`--workspace`, `--prefix`, ...).
- **D42 (N16). `tsm new`:** creates the full project: package.json with the default profiles, `src/main.ts`, `tsconfig.json`, `.gitignore`, and `git init`.
- **D43 (N17). TypeScript dependency:** npm's `typescript@6.0.3` until our fork carries its first patch, then switch to the fork.
- **D44 (N18). [[CanBlock]]:** the main thread can block, like Node.

## Decision on eval (user, 2026-12-14)

- **D45. eval and `new Function` are implemented.** libtsm always carries the tsnc compiler and LLVM, and JIT-compiles eval'd code through LLVM ORC. Every program can eval; there is no option to turn it off. test262 eval tests count normally: no xfail, no uncatchable error. This supersedes "eval need not be implemented", the eval clause of D16, and D40 (N14).
  - Size and startup cost of carrying the compiler and LLVM in libtsm: to be measured and written here once there is something to measure.
  - Consequences: the llvm-bindings fork needs ORC JIT (it has none today); the runtime needs the frontend (TypeScript 6.0.3 parser) compiled into libtsm; `$262.evalScript` uses the same path.

- **D46. Direct eval reaches locals through contracts.** At every potential direct-eval call site, the compiler generates a contract listing which locals are available at that point. The JIT compiles the eval'd code against that contract. The locals in a contract must be reachable and writable by the eval'd code, which constrains what the optimiser may do with them at those sites.
  - For the IR review (docs/ir.md), not decided yet: how a contract is represented; where each local lives (slot, register recovered via stack map, or environment object); how writes flow back.

## Package-name mangling with other loaders and with static linking (D36)

With the version absent from symbols, two versions of package `foo` in one process export the same symbol names (`_ZN3foo...`). What happens depends on how the loader binds imports:

- **Spicule:** the user's libc loader gives each dynamic library its own base address; per D36, version conflicts are left to it.
- **macOS dyld (two-level namespace):** each import is bound to a named library (install name). Two versions coexist if their dylibs have different install names (for example `libfoo.1.dylib` and `libfoo.2.dylib`), and each consumer was linked against the one it uses. Works.
- **Windows:** imports are bound per DLL name. Two versions coexist if the DLL names differ. Works under the same condition.
- **glibc and musl on Linux (flat ELF namespace):** a symbol is resolved to the first definition in load order, for every library that imports it. A consumer of `foo` 2 can silently call `foo` 1's code. glibc's ELF symbol versioning (version scripts) could bind imports to a version node, but musl does not support symbol versioning. **This is a real problem** on the Linux targets, which are among the four tested first.
- **Static linking:** both versions define the same symbols, so the link fails with duplicate symbols (or, with archives, silently takes the first). Two versions of one package cannot be statically linked into one binary.

Both problems are raised as N19 below. The decision is not changed.

## Decisions on the IR review and N19 to N21 (user, 2026-12-14)

These answer docs/ir.md section 16 (Q1 to Q21) and N19 to N21. They are requirements; docs/ir.md is revised to match.

- **D47 (IR Q1).** HIR and LIR are separate types over a shared skeleton.
- **D48 (IR Q2).** Phi nodes in HIR (the optimisation IR); block arguments in LIR (where refcount balance is checked). This is the coordinator's reading of the user's "block args for refcount checks; phi nodes for opti". Multi-result ops: a tuple type plus extract.
- **D49 (IR Q3).** Immutable IR with structural sharing.
- **D50 (IR Q4).** Two-word object header; inline caches with 4 entries.
- **D51 (IR Q5).** A handler per block in HIR; LIR stays invoke-style.
- **D52 (IR Q6).** Flat closures with boxes.
- **D53 (IR Q7).** Resume points after effects; self-describing deopt frames.
- **D54 (IR Q8).** Deopt resumes in the compiled generic twin.
- **D55 (IR Q9).** Invalidation uses static invalidation sets: the compiler works out at compile time which code can break each assumption and checks only right after that code; no epoch words checked everywhere. Repeated deopts: deopt sites are checked at compile time; deopt overhead exists only in code size; no runtime counters, flags or policy. Any conflict with D27 (stack maps) or D56 goes back to the user.
- **D56 (IR Q10, replaced by D75).** A deopt bundle on every call to a speculated function, so LLVM may inline anything.
- **D57 (IR Q11).** tsnc lowers TS-only constructs itself (enums, namespaces, parameter properties, legacy decorators), matching tsc exactly, with full hints.
- **D58 (IR Q12).** Boxes for contracted bindings; contracts as static data records.
- **D59 (IR Q13).** eval is compiled ahead of time whenever the compiler can work out what the argument parses to, not only literals (with `mystr` known to hold only alphanumerics, `eval('"' + mystr + '"')` is the string `mystr`). JIT only otherwise. The check that `eval` is the real eval stays.
- **D60 (IR Q14).** An ORC resource tracker per eval compilation, a (source, contract) cache, runtime symbols only.
- **D61 (IR Q15).** A direct entry plus a generic entry with 4 argument registers, all `tailcc`.
- **D62 (IR Q16).** The LLVM fork emits C-identifier section names on ELF.
- **D63 (IR Q17).** `ptr addrspace(1)` for refcounted values. To prove: -O2 code quality, and the 64-bit address space on 32-bit targets.
- **D64 (IR Q18).** JS catch blocks can catch foreign C++ exceptions. The catch receives an Error-like wrapper (name = the C++ type, message = `what()`); rethrowing it rethrows the original C++ exception unchanged.
- **D65 (IR Q19).** Both Windows targets: x86_64-pc-windows-msvc (funclets) and x86_64-w64-windows-gnu (Itanium over SEH).
- **D66 (IR Q20).** A C++ export's result is checked against its hint at compile time. If the compiler cannot prove the result has the hinted type, that is a compile error. No runtime check.
- **D67 (IR Q21).** One generated intrinsics table.
- **D68 (N19).** Package versions are separated with ELF symbol versioning. musl's loader is believed to ignore symbol versions: verify against current musl, and if true, fix musl's loader in our fork (upstreamable patch, upstreaming in the backlog). A static link with two versions of one package is a link-time error.
- **D69 (N20).** All N20 proposals accepted: `src/lib.ts` builds a library (shared by default, static on request) and `src/main.ts` a binary; `tsm test` builds each `test/**/*.ts` as a binary in the dev profile and runs it, exit status decides; output in `target/<profile>/`; tsnc uses the nearest `tsconfig.json` above the input, error if none; one table keyed by TS diagnostic code maps checker errors to JS early-error types; new projects reference tsnc by a `file:` path until it is published, then a caret range; `tsm new @scope/name` creates directory `name` with the full name in package.json.
- **D70 (N21).** Same behaviour as tsc: type errors are warnings by default, and fatal when the tsconfig makes them fatal.

- **D71. Refcounts count future references, not the existence of a reference.** An object must be reclaimable as soon as no code can access it again, even if it is still reachable. Example: globals are always reachable through `window`/`globalThis`; if nothing will access the global object or that global again (directly or by any other route) from some point on, the global is reclaimed at that point. This extends Perceus "drop at last use" to globals, properties and anything reachable, and applies to the cycle collector too: reachable-but-dead data does not count as live. How this fits docs/ir.md (ownership analysis, globals, the cycle collector, the exit census) is worked out in the IR doc; tensions go to the user with options. The obvious one: eval is always available (D45), and indirect eval or `new Function` with an unknown string can name any global.

- **D72. Eval contracts list only what the eval could possibly access.** If the compiler can prove an eval cannot need something, it stays out of the eval's contract and is still freed at its last use (with `mystr` known to be alphanumeric, `eval('"' + mystr + '"')` cannot reference any binding or global). The bound comes from the same analysis that decides ahead-of-time compilation of evals (D59). Only evals whose possible inputs cannot be bounded keep alive everything they could name.

- **D73. Whatever an eval could need stays alive until that eval, and no longer.** An eval site with an unbounded input is just another possible future use of everything in its contract. Once no eval site that could name a binding or global is reachable any more (and there are no other future uses), it is freed at its last use like anything else. This settles the D71/D45 tension.

## Decisions on the IR conflicts C1 to C10 (user, 2026-12-14)

- **D74 (C1).** Phis in HIR and block arguments in LIR, confirmed (D48).
- **D75 (C2).** A cold deopt block calls the generic twin's resume entry directly with the live values. No stack maps, no unwinder, no deopt bundles on calls. **This replaces D27 and D56.** The frame-map LLVM fork for coroutines (D29) is still needed for the cycle collector; what it needs is re-checked now that stack maps are gone.
- **D76 (C3).** Static kills plus a liveness-aware tracing collector. Its design goes into docs/ir.md and its shape comes back to the user before it is built.
- **D77 (C4).** A C++ export whose result cannot be proven to match its hint is a compile error with a suggested narrowing (D66). A hint of `any` is trivially satisfied by any result, so an `any` result is never an error; it crosses as napi_value.
- **D78 (C5).** Eval narrowing (D59, D72) uses an SMT solver (z3 or similar, ideally through LLVM's own SMT tooling) for direct eval, indirect eval and `new Function`.
- **D79 (C6).** The eval cache: an entry lives as long as the eval'd string or its containing function, whichever is longer. Inline caches and shape transitions: weak references, cleared when a shape dies.
- **D80 (C7).** Addon bitcode is analysed to narrow what native calls may read.
- **D81 (C8).** SMT also decides when an eval site is no longer reachable (D73).
- **D82 (C5, C8).** The solver always runs under a deterministic resource budget (for example z3 rlimit), never a wall-clock timeout, so the self-hosting fixed point stays byte-identical. "Unknown" means "may be needed": keep it alive, or JIT.
- **D83 (C9).** TS lowering follows the project's tsconfig. D38 reads as "the target's C++ ABI". Catching C++ exceptions (D64) lives in libtsm's C++ part.
- **D84 (C10).** A `liveCells()` test intrinsic checks that D71 frees data on time.

- **N27 settled by the user's rules (2026-12-14).** Every AI-written commit carries `Assisted-by:` (or `Generated-by:` for wholly generated content), upstream-ready branches included; never `Co-authored-by`.

## Decisions on docs/ir.md sections 21 and 22, N22 to N26 and the binding (user, 2026-12-14)

- **D85 (IR Q1).** One generic twin per function, switching on a resume id.
- **D86 (IR Q2).** Speculation inside generator and async bodies; the resume entry takes over the generator object and frees the old frame.
- **D87 (IR Q3).** Static caller summaries per collection site find the frames below a collection point.
- **D88 (IR Q4).** A 24-bit allocation-site id packed into the refcount word, leaving a 36-bit count.
- **D89 (IR Q5).** One collection algorithm at two scopes: cycle collection and full trace.
- **D90 (IR Q6).** Incremental collection with a store barrier, not stop-the-world.
- **D91 (IR Q7).** BDDs for the liveness tables.
- **D92 (IR Q8).** Two test intrinsics: `liveCells()` and `liveCellsAfterCollection()`.
- **D93 (IR Q9).** String and regex theories are added to LLVM's SMT interface in our LLVM fork and exposed through the bindings.
- **D94 (IR Q10).** Solver budget = a constant times the query size.
- **D95 (IR Q11).** Solver results cached in memory and on disk in `target/<profile>/`, keyed by query hash, z3 version and budget.
- **D96 (IR Q12).** No z3 in libtsm; evals nested in eval'd code count as unbounded.
- **D97 (IR Q13).** Proper tail calls use LLVM `tailcc` now. If a target cannot do it, that comes back to the user as a question; no fallback.
- **D98 (IR Q14).** The intrinsics table's source is a typed TypeScript module in `packages/intrinsics`.
- **D99 (IR section 21).** All 13 proposed additions accepted as written, with the tail-call rule changed to match D97.
- **D100 (N22).** tsnc has its own early-error pass written against the spec; the TS-code table keeps only unambiguous codes.
- **D101 (N23).** "All packages are libraries. Any defined executables are built as executables." Each package builds as a library (shared by default, D22) and its defined executables (`bin`) build as executables. There is no library-kind setting.
- **D102 (N24).** `tsm test` takes `--release` and `--profile`, dev by default.
- **D103 (N25).** The musl fork keeps "symbol not found" in the main patch and adds the load-time verneed check as a second, follow-up commit.
- **D104 (N26).** COFF frame-map section `.crfmap`; the suspend-id bundle stays optional (`UINT32_MAX` means none); interior pointers are forbidden in tracked address spaces, checked by the LIR verifier; addresses zero-extended to 64 bits on 32-bit targets, writable ELF section, no-dead-strip Mach-O section; one frame-map section per function, with `SHF_LINK_ORDER` on ELF.
- **D105 (binding).** llvm-bindings `dispose` uses Node-API pure finalizers.
- **D106 (binding).** LLVM fatal errors: the binding checks LLVM's documented preconditions before each call that can hit one and throws a JS error instead; real internal failures still abort, with the message printed.

## Decisions on N28, N29 and IR Q15 to Q20 (user, 2026-12-14)

- **D107 (N28).** "When a package is built in static mode. Libraries are always built." A static library is built when the package is built in static mode (the static profile or flag). Every package produces a library either way (D101).
- **D108 (N29).** Use the experimental build: the llvm-bindings fork is built with `NAPI_EXPERIMENTAL` and D105's pure (basic) finalizers. This is a permanent experimental-ABI build switch, chosen by the user knowing that; it is an explicit exception to principle 4 (no switches for experiments). Upstreaming of this part is unlikely.
- **D109 (IR Q15).** Refcount overflow past 36 bits: the excess goes to a side table keyed by the cell; decrements drain it first.
- **D110 (IR Q16).** Candidate cycle collection runs during a full trace, sharing the trace's colours (not the recommendation). The shared-colour state must be designed carefully: every combination of the two scopes' states is defined in docs/ir.md.
- **D111 (IR Q17).** Suspended coroutine frames: the runtime adds the frame-map slots to the heap counts at each suspend and subtracts them at each resume.
- **D112 (IR Q18).** Increment pacing: work per allocated byte derived from the live size at the last cycle end, so each cycle ends before the heap doubles.
- **D113 (IR Q19).** Targets without guaranteed tail calls: each backend is fixed in our LLVM fork as upstreamable patches. The order of targets (32-bit ARM, RISC-V, others) goes to the user as a question when that work starts.
- **D114 (IR Q20).** x86-64 PIC tail calls across shared libraries are fixed in the LLVM fork directly, upstreamable. No GOT stub.

## Decisions on the codegen slice questions (user, 2026-12-14)

Questions in docs/questions-pending.md (branch `codegen-plan`).

- **D115 (CS1).** "Everything needed to selfhost." The slice language is whatever tsnc's own source uses (compiler, tsm, runtime and the TS 6.0.3 fork it runs), measured mechanically by scanning those sources for syntax kinds and built-ins used. The slice ends with tsnc compiling itself. If the set includes generators or async functions, the coroutine frame-map fork (D29) is on the critical path.
- **D116 (CS2).** Generic code first: owned parameters first, borrow inference in U2, speculation and the rest in U8.
- **D117 (CS3).** Liveness tables come first in their final format with every location live; U7 narrows them. The slice is not done until U7 lands.
- **D118 (CS4).** One LLVM module per executable: runtime bitcode is linked into the program's module, then linked with the C shim and libuv through the system `c++` driver.
- **D119 (CS5).** Every executable enforces the leak census in every build: survivors print as a per-allocation-site report on stderr and the process exits with status 70.
- **D120 (CS6).** The realm is static in the image: immortal static cells (not the recommendation). The rule for pointers from static cells to heap cells (heap counts and the census) is written in docs/ir.md; any real choice it raises goes to the user.
- **D121 (CS7).** Size-classed 64 KiB pages; inline slots exactly as the shape says.
- **D122 (CS8).** Runtime ABI: typed TS tables in `packages/runtime`, with the compiled bodies checked against them.
- **D123 (CS9).** The C shim maps pages from the OS.
- **D124 (CS10).** Cycle collection triggers on ORC's adaptive threshold plus event-loop turn boundaries.
- **D125 (CS11).** Number to string uses Dragonbox (not Ryu, the recommendation).
- **D126 (CS12).** A construct not yet implemented is a compile error "not yet implemented: <construct>". The user explicitly approved this as an exception to principle 3 (no fences): it rejects valid input only until the unit that implements the construct lands.
- **D127 (IG1).** `ResumeSig = {func, resume, live: {v, ty}[]}`, sorted by (func, resume), in `LModule.resumePoints`; the twin's parameters are derived from the union, not stored.
- **D128 (IG2).** One global string table passed beside the modules; `IntrinsicDef.name` keeps plain string names there, and the runtime lowering is resolved by name.
- **D129 (IG3).** HIRₛ gets an entry resume point and a per-block `entry` resume link, so H11 is checked at function entry and block starts.
- **D130 (IG4).** `BindingId` indexes the module-wide `HModule.bindings`.
- **D131 (IG5).** `boxInt32`, `boxF64` and `boxBool` results are static borrows like `valueConst`, with retains folded away; there is no "immediate" ownership category.
- **D132 (EE1).** tsnc's early-error pass owns each early error; a TS diagnostic at the same span (table code or ambiguous code) becomes a note under it; the gap check fails when a table code fires without a tsnc error.

## Requirement: proven freedom from races (user, 2026-12-14)

- **D133.** The user: "we should prove no races. If we can't prove no races, compile error. Note that a race happens when two things can modify the same underlying object. A bunch of http requests being sent off in arbitrary order e.g. is not a race, whereas two async functions setting x = 2 and x = 3 at the same time is."
  Definition (user, sharpened 2026-12-14, replaces the wording above where it conflicts): "A race is where the state could be one of multiple possible options and simultaneously be correct depending on the implementation. Think basically that async operations have to be commutative."
  So the requirement is commutativity: every pair of concurrently pending async activities (async functions, promise continuations, event callbacks, timers, generators driven from different tasks, and anything else whose relative order depends on scheduling or I/O timing) must commute. Running them in any order the scheduler allows gives the same resulting state and the same observable behaviour. If tsnc cannot prove they commute, that is a compile error, with a diagnostic naming both activities and the object. Two writers of different values to `x` do not commute (a race); independent writes to separate objects commute; commutative updates (two increments, adding to a set whose order is never observed) may commute, as far as the analysis can prove it. A read whose result depends on another task's write breaks commutativity when it affects state or output. Open questions (docs/questions-pending.md): the shape of the analysis, what counts as observable, the soundness boundary (eval, C++ hosts, Node-API addons), and any way to declare an order. tsnc's own source must pass it, since the slice self-hosts (D115).

## Decisions on docs/questions-pending.md (user, 2026-12-14)

The user answered SM1, RT1, MOD1, MERGE1, R1 to R6, EL1, EE3, ST3, EE6, EE7 and EE8 directly. Every other question of that batch takes its recommendation, by the user's choice. The question texts, options and costs stay in docs/questions-pending.md.

User's own answers:
- **D134 (SM1).** "We can add the race check in after we selfhost." The race check (D133) and the solver (D78, D82, D93 to D95) come after self-hosting; they are not slice units. The self-hosting fixed point runs before the race check exists; D133 applies from then on.
- **D135 (RT1).** A built-in reached at run time before its unit lands throws a run-time "not yet implemented" error. The user explicitly approved this as an extension of D126's exception to principle 3.
- **D136 (MOD1).** Computed `require`/`import()` targets that resolve to JSON are read and parsed at run time, as Node does. JS targets throw a run-time "not yet implemented" error until the JIT (D45) lands, then go through it. Explicitly approved as an exception to principle 3.
- **D137 (MERGE1).** `ir` merges once IG10 is fixed. H18 and H19 land with U7 and U8; until then they are a tracked gap, explicitly approved by the user.
- **D138 (R1).** Race analysis: the solver proves that both orders of two concurrent activities give the same state and output; `unknown` is a compile error. No list of special commutative forms.
- **D139 (R2).** Observable: the byte order on each output channel separately, the exit status and the final state. Order across different channels does not count.
- **D140 (R3).** Conservative boundary: an unbounded eval site writes its whole contract and every global; each C++ export is an activity that may run at any turn boundary; addons use D80's effects, and binary-only addons write everything they can reach.
- **D141 (R4).** No order declarations: only awaits and data dependencies order activities. Placement is superseded by D134 (after self-hosting).
- **D142 (R5).** Only orders that depend on the implementation or environment count as concurrent; orders fixed by ECMA-262 (promise jobs) or by Node (same-deadline timers, nextTick) are sequential.
- **D143 (R6).** Promise.race, timeouts and cancellation are allowed when the code handles both outcomes: an exception to D133. What "handles both outcomes" means is defined precisely in the docs; any real choice in that definition goes to the user.
- **D144 (EL1, mechanism superseded by D226).** One scheduler with arrival-order delivery, like Node. Loop-and-wait is compiled only where the deferred continuations do no I/O. docs/ir.md 19.5's determinism promise is updated honestly for async programs (collection timing varies with arrival order).
- **D145 (EE3).** test262 tests for proposals not in ECMA-262 count as correct rejections; every test counts.
- **D146 (ST3).** The root walk reaches static cells holding heap references through a remembered set kept by the store barrier (option B).
- **D147 (EE6).** Strictness by file kind: `.ts`, `.mts`, `.cts` are strict; `.js`, `.cjs`, `.mjs` follow the spec rules (Module goal, directives, class bodies). No tsconfig option is read.
- **D148 (EE7).** Follow the spec text: `await` in a field initializer is accepted where the spec allows it. The test262 staging test stays a recorded divergence. A report to TC39 goes on the backlog; sending it needs approval.
- **D149 (EE8).** Identifier and RegExp Unicode data come from the system ICU, as Intl does (D21, through pkg-config), not from pinned UCD files. Results depend on the host's ICU version; that dependence is recorded.

Recommendations taken (the recommended option of each question as written in docs/questions-pending.md):
- **D150 (IG6).** Options A, C and E: a typed `LModule.staticCells` table with `StaticCellId`; the realm's contents from a declarative realm table in `packages/runtime`; a `tsnc_staticroots` section for the root walk.
- **D151 (ST1).** At the exit sweep, WeakRefs are cleared and FinalizationRegistry jobs dropped, as Node does.
- **D152 (ST2).** Realms created at run time clone the image's realm into heap cells.
- **D153 (ST4).** The static bit means an infinite count, so roots still come from counts (19.1, 19.4).
- **D154 (ST5).** The executable's image holds the realm; libraries import its symbols. The C++ host case is asked again when D39's `tsm::Runtime` is built.
- **D155 (IG7).** RC-typed `select` is a type error (lowering uses a branch with an owned block parameter); no LIR intrinsic has an RC result (they lower to the matching LIR op or runtime call).
- **D156 (IG8).** Keep the generated codec, add short spellings and positional fields; the doc's examples are regenerated from the printer.
- **D157 (IG9).** A new intrinsic-only HIR type `cell`, lowered to LIR `ref`.
- **D158 (IG10).** A dedicated `isEmpty` HIR op tests for `empty`; the `empty` constant never reaches a JS op.
- **D159 (IG11).** `newArray` is split into a pure `newArray` (no spread) and `newArraySpread` (J); `intrinsic` stays verifier-checked.
- **D160 (IG12).** An explicit HIRₛ-to-HIR₀ block map decides which blocks may start a fresh resume point (option B).
- **D161 (IG13).** Points-to: Andersen-style, inclusion-based, context-insensitive, allocation-site abstraction; eval and native calls point to `foreign` plus everything reachable from their arguments.
- **D162 (IG14).** L11's "raw-typed arithmetic" means a `conv` to or from `raw`.
- **D163 (IA1).** `packages/intrinsics` owns `IntrinsicDef`, `MachineType` and `CellKind`; tsnc's IR imports them.
- **D164 (IA2).** A `lop` lowering holds a template LOp with operand fields replaced by argument indices.
- **D165 (IA3).** One intrinsic row per op and width, named `<op><bits>` (`add32`), generated from op x width lists.
- **D166 (IA4).** Declarations: i1 to i32, f32, f64 as branded `number`; i64 and ptr as branded `bigint`; integers signed; `js` as `unknown`; `ref` per D157.
- **D167 (IA5).** References held through raw pointers convert at the boundary: `loadRef` is `loadRaw` then `retain` (owned), `storeRef` consumes its reference (follows D155).
- **D168 (IA6).** C calls use a `{k:"c", symbol}` lowering emitted as an External call.
- **D169 (IA7).** `liveCells()` and `liveCellsAfterCollection()` use the `runtime` lowering, resolved by name against the runtime module; the liveCells test moves to U1f/U1g.
- **D170 (LC1).** When e2e programs also run under Node, `liveCells` checks never reach output; the Node build returns a constant from both intrinsics.
- **D171 (CS13).** RegExp: one pattern-to-bytecode compiler and one backtracking interpreter, for literals and `new RegExp` alike.
- **D172 (EE2).** A TypeScript table or ambiguous diagnostic nests under the innermost tsnc early error whose span contains it.
- **D173 (EE4).** Early errors in modules reached only through `import()` compile to a stub whose evaluation rejects with the SyntaxError; the compiler reports a warning. Linking errors in modules reached only through `import()` stay compile errors; only early errors become a rejected import (user, 2026-12-14).
- **D174 (EE5).** A file's goal follows Node's rules: `.mjs`/`.cjs` by extension, `.js` by the nearest package.json `type`, ESM syntax detection as Node 26 does.
- **D175 (MAC1).** tsnc's minimum macOS version is the toolchain's deployment target (MACOSX_DEPLOYMENT_TARGET).
- **D176 (NIX1).** The flake overrides `llvmPackages_23` with a patch file kept in tsnc (`nix/llvm/coro-frame-maps.patch`, exported from Pandapip1/llvm-project `ours`); a binary cache on edamame comes later.
- **D177 (NIX2).** The patched LLVM builds only tsnc's targets now, widened when D113's targets start.
- **D178 (LK1).** tsnc emits `main` in the program module, calling runtime entry points in TS for D39's order; the shim stays OS glue; C++ hosts call the same entry points.
- **D179 (LK2).** The shim is built once as an archive by the `packages/runtime` workspace build.
- **D180 (LK3).** Once U1e lands, tsnc's own emission replaces the hand-written `.ll` link test; the e2e runner names the failing stage.
- **D181 (LK4, superseded by D231).** libuv is found through pkg-config, as ICU is (D21).

## Decisions on the remaining questions (user, 2026-12-14)

- **D182 (EE8 confirmed, EI1).** D149 stands: identifier and RegExp Unicode data come from the system ICU, which is always linked, even with Intl off. Recorded host dependencies: the self-hosting fixed point (D115) holds per host, not across hosts with different ICU versions or between Node's bundled ICU and the system ICU; differential tests against Node (D17) need matching ICU versions, or a difference may come from ICU rather than tsnc; compiled output can depend on the host's ICU version (19.5, D13).
- **D183 (ST6).** The remembered set is a bitmap with one bit per 8-byte word of each image's writable static section (option B2); the sweep removes cells that no longer hold heap references (option E).
- **D184 (ST7).** The `tsnc_staticroots` section is dropped (overrides that part of D150).
- **D185 (EL2).** I/O completions stay in raw memory and become cells after the wait, in issue order.
- **D186 (RC1).** "Handles both outcomes" (D143) requires no outcome to leave an unhandled rejection or uncaught exception the other does not, D138 to hold under each outcome, and an explicit branch on the outcome (option B).
- **D187 (RC2).** D143's exception covers exactly Promise.race (a timeout is a race with a timer) and AbortSignal cancellation.
- **D188 (RC3).** A loser's later completion is itself an order-dependent point that must be handled.
- **D189 (WIN1).** Windows uses plain VirtualAlloc, and page runs are released whole on every OS (principle 7); no partial unmap anywhere.
- **D190 (WIN2).** windows-gnu uses the msvcrt C runtime.
- **D191 (TGT1).** wasi and bare metal are implemented now: page mapping through memory.grow on wasi, and a linker-provided heap with a free list on bare metal. libuv on bare metal is a separate question for the user.
- **D192 (XC1).** LLVM emits objects for any triple; only the final link uses a target toolchain, found by default through clang `--target` and `--sysroot`.
- **D193 (PG1).** Unmapping a run that is not mapped is an error on every OS, detected by an OS query first.
- **D194 (EE9).** tsnc takes `--goal=script|module|commonjs`, defaulting to Node's rules (D174); the test262 harness passes the goal.
- **D195 (IA8).** "Allow cycles as long as they produce a fixed point." Packages may import each other in a cycle when the build reaches a fixed point. What this means for npm workspaces, `tsc -b` project references and tsm's build order is written in the docs; any real choice it raises goes to the user.
- **D196 (IA9).** New conv ops `ptrToInt` and `intToPtr`, allowed only in intrinsic modules.
- **D197 (IA10).** i1 is 0 or 1; D166's signed rule applies from i8 up.
- **D198 (IA11).** In the Node build a `js` value is a bigint holding the D30 encoding.
- **D199 (IA12).** New intrinsic-only ops `loadRawOwned` and `storeRawOwned`; L16's "heap" means cells (19.1); L16 states the unchecked precondition that the address is not inside a cell.
- **D200 (IA13).** One `ref` row per op and per kinds set the runtime uses, generated from listed kinds sets; `Cell<K>` is an opaque branded TS type.
- **D201 (IA14).** C rows are named after the C symbol; `size_t` is always i64 (zero-extended on 32-bit targets); a noreturn function has a `never` result kind, lowered to the call followed by a LIR `trap`.
- **D202 (merge gate).** Landing on main goes through `tools/merge/merge.sh`, which tests the exact merge commit on edamame and prints the push for the agent to run, so the guard sees every push to main (option B).

- **D203 (EE10).** The early-error pass gets identifier and RegExp Unicode data by asking the engine running tsnc. Under Node (stage 1) that is Node's own ICU and RegExp engine; self-hosted it is tsnc's runtime on the system ICU. So stage 1's data depends on how Node was built (system ICU only with `--with-intl=system-icu`). This narrows D182's "system ICU" to the self-hosted compiler: under Node the data comes from Node's ICU, which may differ from the system ICU. D182's recorded host dependencies widen accordingly.

## Decisions on the U1 questions (user, 2026-12-15)

- **D204 (RW1).** Runtime code reaches a cell's header words through typed intrinsics on a `ref`, `loadRcword(ref): i64` and `storeRcword(ref, i64)` (corrected by D263), lowered to fixed-offset loads and stores (option C). There is no general ref-to-raw conversion.
- **D205 (CY1).** The bootstrap (`tsc -b`) builds a cycle of packages as one tsc project per cycle; the packages stay separate npm packages (option A).
- **D206 (CY2).** tsm builds each strongly connected group of packages as one compilation unit; a second build that checks the fixed point runs in the fixed-point harness (option A).
- **D207 (CY3).** A cycle still produces one library per package (option A).
- **D208 (RC4).** At a race loser's point (D188), a handler for both fulfilment and rejection is enough; the loser's effects are still checked under each order (D138) (option B).
- **D209 (PG2).** The runtime's page table (U1f, D121) checks every unmap against the runs it mapped before calling the shim; the shim stays OS glue (option C).
- **D210 (SH1, settled by D209).** The shim keeps no run table; D189's "no partial unmap anywhere" is enforced by the runtime's page table (D209), on every OS alike.
- **D211 (LW1).** The runtime ABI table's rows use the intrinsics table's vocabulary (`MachineOrJs`, D163), converted to LIR signatures and checked against the compiled bodies (option B).
- **D212 (LW2).** L10 also allows `f.generic` to tail-call its own `f.direct` when every argument is owned; the direct entry gains `newTarget: value borrowed` after `this` (option A).
- **D213 (LW3).** A new LIR tag test `true` (`v == 0x7`) branches on a JS boolean in one compare (option B).
- **D214 (LW4).** A LIR op `funcAddr f` returns a function's code address as `raw` (option A).
- **D215 (MG2).** Same-named functions in one file are told apart by the FuncId inside the symbol's name part, not by a discriminator (part 1, option A); internal JS entries' symbols always end in `v` (part 2, option A).
- **D216 (SC1).** Static arrays may hold holes (`empty` in an element slot), so literals with elisions can be static cells (option A).
- **D217 (HB1).** As recommended: explicit conversion intrinsics for JS-to-machine conversions (option B), plus checker-typed literals becoming `machineInt` (option A).
- **D218 (HB2).** HIR `branch` takes a `machine i1` condition in intrinsic modules (option B).
- **D219 (HB3).** Functions in intrinsic-using modules get machine signatures from their TS parameter types (direct entries only) (option A).
- **D220 (HB4).** A self- or mutually recursive function's binding has home `box`, and the closure captures the box; the resulting cycle is collected by the cycle collector (option A).
- **D221 (HB5).** "CommonJS now." U1's e2e programs compile under the CommonJS goal (Node's wrapper-function body, D174), so CommonJS support moves forward from U10 into U1 (option C).
- **D222 (SL1).** Script-level `let`, `const` and `class` bindings get a new home `globalLexical`, read and written through the realm's global lexical environment with TDZ checks (option A).
- **D223 (NM1).** `SourceFile.path` is the package-relative path, and the top-level function has a fixed name, so its symbol carries the module path once (option A).
- **D224 (HT1).** `{}`, `Object` and primitive-compatible interfaces hint "primitive or object" (option B).
- **D225 (PM1).** Keep the hand-written AVL persistent map, shared (`packages/tsnc/src/persistent.ts`) and fully tested (option A).
- **D226 (LIB1, BM1, LB2).** "Implement the condvar interface and move to the condvar implementation." On every target, hosted OSes included, the runtime's I/O loop is the user's condvar design (EL1): an asynchronous operation issues its I/O, and when no work is left the program sleeps until a completion wakes it. There is no Node-style event loop. One condvar interface in the shim, one implementation per target family. This supersedes D144's "one scheduler with arrival-order delivery, like Node" and the wasi/bare-metal libuv questions (LIB1, BM1, LB2). What it changes and what it reopens: docs/condvar.md.

## Decisions on the second U1 batch (user, 2026-12-15)

- **D227 (EX1).** Externals get the same effect fields as runtime functions (`mayThrow`, `mayCallJs`, and optionally `allocates`/`reads`/`writes`), replacing "all effects assumed"; `callRuntimeNT` becomes `callNT`, naming either a runtime function or an external (option A).
  - Applied (working call, 2026-12-15): `IntrinsicDef.effects` gains `callsJs: boolean`, set honestly on every row, and HIR's J effect comes from it. A `c` row lowers to `callNT` only when neither `throws` nor `callsJs` is set. Reason: D168 lowers `c` rows to Externals, and D227 makes Externals declare their effects honestly, so the row must carry the effect. `tsm_loop_run` is `callsJs: true`.
- **D228 (TP1).** A HIR rule mirrors L5: an unbox intrinsic must be dominated by a branch on the matching tag test, checked in HIR (option A).
- **D229 (LB1).** The LLVM bindings proof judges leaks by counting live LLVM objects through the binding, not by RSS (option C).
- **D230 (GL1; fit settled by D254 to D256).** "package.json." The TypeScript fork learns a `.js` file's goal itself, from the nearest `package.json` `type`. How this fits D174 (Node 26 syntax detection) and D194 (`--goal`) is still being settled with the fork agent.
- **D231 (CV1).** "libc." Under the condvar interface on hosted OSes, the shim uses plain libc calls; libuv goes. What this means per OS, and the platforms libc alone does not cover, are in docs/condvar.md.
- **D232 (CV2).** Woken completions resume in arrival order (option B).
- **D233 (CV3).** Not needed: with arrival order (D232) the EL1 hang cannot happen.
- **D234 (CV4; nextTick order changed by D257).** "Whichever is fastest/simplest while still being spec-compliant." Delegated by the user and recorded as the simplest order ECMA-262 permits: promise jobs exactly per spec; `process.nextTick`, timers, I/O completions and `setImmediate` in the simplest order that stays spec-compliant. The exact order, and the Node ordering tests that diverge from it by this decision (D16 still counts them), are in docs/condvar.md.
- **D235 (CV5).** Servers, stdin, signals, child-process events and timers are one-shot operations, re-issued after each event; the sleep's timeout is the earliest timer deadline (option A).
- **D236 (CV6).** D133's race check is unchanged: it still proves commutativity under every implementation-dependent order (option A).
- **D237 (LK1).** rustc's model: each entry in tsnc's target table names its default linker (windows-gnu: `x86_64-w64-mingw32-gcc` or the mingw32 ld; wasm: lld), and a flag or the `tsm` config overrides it.
- **D238 (TC1).** The generic `jsEntry` kind carries an explicit `direct: FuncId` naming its own direct entry (option A).
- **D239 (TC2).** Pass-through borrows at tail calls: an argument to an owned parameter must be owned, and an argument to a borrowed parameter must be one of the caller's own borrowed parameters, passed through (option B). This refines D212's "every argument owned".

## Working calls recorded as applications of existing decisions (2026-12-15)

- **BA1 (principle 8, D113 pattern).** llvm-bindings emission APIs that are missing go on a `feat/emission-api` branch of our fork, merged into `ours` by its single owner.
- **RA1 (D122, D211).** The runtime ABI rows that emission needs live in U1f's table in `packages/runtime`.
- **FA4 (D122, D205).** The layout table stays in `packages/runtime`, and `packages/intrinsics` imports it to generate the D244 rows.
- **NIX1 (D192).** Cross links use an unwrapped clang with `--target` and `--sysroot`.
- **MS1a (D240).** Direct-only functions take no closure, `this` or `newTarget` parameters: they are never JS values (H15), so nothing supplies those.
- **MB1 (D285).** The cell kind is `mbox`: one 64-bit raw word, never traced. Its HIR type is `{ k: "mbox"; m: MachineType }`, checked by H4. A JS-valued assigned capture uses the existing `box`.
- **SW1 to SW7 (D242, D277 to D279).** Static words are private `tsnc.static.<id>` globals in writable data (6.2's precedent); one table per HModule, with ES live-binding semantics (principle 3); a missing initialiser is an error (D277); the binding's Node build value is the Node word (D245); a module machine `const` with a non-constant initialiser is an error; `init` is encoded signed for integers, as IEEE bits for floats, unsigned for `ptr` (L4, D166); the hir-build wiring lands on a stacked branch.
- **LE2 (D244).** `loadElem` and `storeElem` accept the same bases as `loadField` and `storeField` (`ref`, `value` under L5, `stack`).
- **CS1 (D201).** Emission truncates `i64` `size_t` arguments to the target's C `size_t` width and zero-extends results back; that width is the address-space-0 pointer size.
- **WW1 (D252).** Windows `tsm_write` calls `WriteFile` directly; `GetLastError` maps to errno with the UCRT's own table, cited in docs/shim.md.
- **KT1 (D269).** `kindTest` reads the shape's `kind i8` (D269); `SHAPE_KIND_OFFSET` lives in tsnc-intrinsics' definitions until U1f's layout table owns it.
- **CVa (D126).** Where no condvar backend exists for a target, the compiler raises the D126 not-yet-implemented error when a program needs the loop; `link()` still links programs without I/O, and it exports which targets have a condvar backend.
- **WA1a (D253).** The tracked address space is number 64, free on every backend in tsnc's target set.
- **AB1a (D266).** U1c adds the `site` field to LIR `alloc`, `allocVar` and `allocReuse`.
- **LE1 (D61, 5.5, 6.2, 13.1): U1e's emission defaults.**
  - (b) Calling conventions: plain functions, `cxxExport`, runtime and external callees use the C convention; `jsEntry` and twin functions use `tailcc` (D61).
  - (c) A `RuntimeFn`'s symbol is its `name` string verbatim (for example `rt_free`).
  - (d) IC data: one private, zero-initialised global per site, named `tsnc.ic.<id>`, typed `{i32, i32, [4 x {ptr, i32, i32, ptr, ptr}]}` as 6.2 lays out.
  - (e) `thenCold` and `elseCold` branches get weights of 2000:1, LLVM's `__builtin_expect` numbers.
  - (f) `resume` rebuilds the landing-pad pair with an undef selector, since `exn` is a `ptr` (13.1).
  - (g) `toInt32` is branch-free: truncate, `frem` by 2^32, add 2^32 if negative, map NaN and infinities to 0, then `fptoui` and truncate. It must match ECMA-262 ToInt32 exactly, with tests for -0, ±2^31, ±2^32, NaN, ±Infinity and 2^53+1.
  - (h) The `jsGeneric` code pointer is loaded at offset 16, from 5.5's `{ header, code: raw, env }`.
  - (i) `allocStack` is an `alloca` of `[ceil(size / 8) x i64]`, where size is the end of the layout's last field.

## Decisions on MS1, NC1, RS1, RW2, FA1, NB1 (user, 2026-12-15)

- **D240 (MS1).** Direct-only functions are those whose annotations name a machine type or `Cell<K>` (part 1, option A). `HFuncBase` gains `result: HType | null` and `entries: "both" | "direct"`, with parameters typed `machine`, `cell` or `value` (part 2, as written). They are called through a new op `callDirect { func, args }` (part 3, option A); a direct-only function is never a JS value (H15), and recursion through `callDirect` needs no box.
- **D241 (NC1).** "Pass captures as params." A nested direct-only function's captured variables are lambda-lifted into extra direct parameters, passed at each `callDirect`. There is no fence.
- **D242 (RS1).** A module-level machine-typed `let` in runtime source becomes a static data word in the image, with a new HIR binding home and LIR load and store ops (option A).
- **D243 (RW2).** Three intrinsics: `cellPage(ref): ptr`, `cellKey(ref): i64`, and `retireCell(ref owned): ptr` returning a freed cell's memory to the allocator (option A).
- **D244 (FA1).** D122's layout table generates intrinsic rows per layout (typed field loads and stores, allocation), plus LIR ops `loadElem` and `storeElem` for variable tails (option A).
- **D245 (NB1).** Runtime source runs under Node for tests through a `module.registerHooks` loader that maps `tsnc:intrinsics` to the Node implementations on the simulated heap, plus a simulated shim (option A).

## Requirement: flag synchronous non-determinism (user, 2026-12-15)

- **D246.** The user: "we should also flag non-determinisms in non-async too (like iterating across an object's keys in a non-commutative way)". D133's commutativity check extends to synchronous code: wherever a result depends on an order or a value that is not fixed, it is flagged. Like D133 (D134), it applies after self-hosting. What counts, and how it is flagged, is in docs/determinism.md; the open choices are ND1 to ND7 in docs/questions-pending.md.

## Decisions of round 6 (user, 2026-12-15)

- **D247 (ND1).** The order check (D246) covers implementation-defined orders and also incidental dependence on insertion order: a non-commutative fold over an object's keys, a Map or a Set is flagged even though ECMA-262 fixes the order.
- **D248 (per-package checks).** The user: "we should also make these checks per-package. Default is enabled race checks, enabled order checks. If we want, we can also add strict race checks which skips the 'each branch of the race is explicitly checked' and makes all such patterns invalid within that package (note that e.g. a library that uses that pattern has its own rule set applied, not the toplevel caller)." Each package has its own race-check (D133), order-check (D246) and strict-race settings; both checks are on by default; strict race removes the D143/D186 handled-race exception inside that package; a package's settings apply to its own code only, never to its callers or dependencies. The settings live in the package.json `tsm` field, as D21's options do. These are package settings the user chose, an explicit decision beside principle 4 (no switches for experiments), not experiment switches. Open details: PK1 to PK3.
- **D249 (TC3).** The generic entry takes `this`, `newTarget` and `a0` to `a3` owned, and the callee releases them (option A), so JS-to-JS calls in tail position are `musttail` (D97). docs/ir.md 9.3 and 13.4 updated.
- **D250 (CVI).** The shim's condvar interface is an operation interface (option B): `read`, `write`, `accept`, `connect`, `timer` and `child`, each issued with its arguments, then `wait` returning completions.
- **D251 (CV8).** "Platform-specific helper subpackages (explicit exception to rule)." Calls that cannot be made nonblocking (regular-file I/O, `getaddrinfo`) are handled by platform-specific helper subpackages. An explicit user exception to principle 7 (one behaviour everywhere, no platform branches in shared code). docs/condvar.md describes them; open details: CV9.
- **D252 (CV7).** Windows implements the interface through a helper subpackage, the same mechanism as D251.
- **D253 (WA1).** C plus A: D63 keeps its tracked pointers in an address-space number that no backend in tsnc's target set uses; our LLVM fork adds 64-bit pointers in that address space and `tailcc` on wasm (the D113 pattern). wasm waits on the fork work.
- **D254 (GL1a).** The TypeScript fork does Node's ESM syntax detection for a `.js` file with no package `type`; tsnc's `hasModuleSyntax` goes (option a).
- **D255 (GL1b).** `--goal` reaches the fork as a new host-set `goal: "script" | "module" | "commonjs"` on `CreateSourceFileOptions`, which wins over `package.json` and detection (option a).
- **D256 (GL1c).** The fork is the single source of a file's goal: `file.goal` is read by the binder's strictness, by emit and by tsnc (option a). D230's fit with D174 and D194 is settled by D254 to D256.
- **D257 (nextTick).** `process.nextTick` keeps Node's order, which is spec-compliant: after each task, every queued nextTick callback runs before promise jobs, in a fixed order. This changes D234's recorded order; docs/condvar.md updated.
- **D258 (RA2).** Runtime rows mark each `MachineOrJs` parameter owned or borrowed (option A). RA2b is moot.
- **D259 (HT2).** Interface and class types hint `obj: anyObject` until U3, plus 4.1's `array` and `callable` facts; 7.3 says so (option A, the recommendation, by the user's choice).
- **D260 (PC1).** Drop-reuse within one block in U1; path-wide with U8 (option A, the recommendation).
- **D261 (PC2).** Copies for edge arguments are retained in the predecessor (option A, the recommendation).
- **D262 (XR1).** Tuple elements are never RC types (5.1); L15 drops "`extract` of an RC element" (option A, the recommendation).
- **D263 (RC5).** The rcword is an `i64`: D204's text is corrected to `storeRcword(ref, i64)` (option A, the recommendation).
- **D264 (EM1).** Stage outputs keep the names `--emit=hir`, `--emit=lir` and `--emit=perceus` (option A, the recommendation).
- **D265 (EG1).** The e2e suite stays out of the merge gate; its pass counts go into STATUS.md at each landing, and it joins the gate once every stage exists (option B, the recommendation).
- **D266 (AB1).** A `site` field on LIR `alloc`, `allocVar` and `allocReuse`, passed to `rt_alloc` as an `i32` (option A, the recommendation).
- **D267 (AB2).** `rt_alloc(bytes i64, shape ptr, site i32) -> ref owned`, `rt_allocVar` the same, and `releaseReuse` as an inline uniqueness test plus `rt_releaseReuse(ref owned, bytes i64) -> ptr` (option A, the recommendation).
- **D268 (AB3).** One `rt_barrier(old js, new js)`, skipped when both values are statically non-cells; the marking halves sit inside it (option A, the recommendation).
- **D269 (AB4).** The shape cell layout as proposed: kind as the `CELL_KINDS` index (`i8`, so the list is append-only), flags, inline slots, cell size, proto, props and transitions, and a pointer to a static trace word list (option A, the recommendation).
- **D270 (AB5).** `rt_rcOverflowInc(ref)` and `rt_rcOverflowDec(ref) -> i1`, entered when the count field is saturated (option A, the recommendation).
- **D271 (PT1).** The page table is a radix page map that also holds the per-page side tables of 19.x and serves `cellPage` (option C, the recommendation).
- **D272 (PT2).** The shim's page-mapping calls return a `TSM_OK` / `TSM_ERROR_NOT_MAPPED` / `TSM_ERROR_OS` enum on every OS (option B, the recommendation).
- **D273 (PT3).** D209's page-table check replaces D193's OS query; the shim no longer queries (option B, the recommendation).
- **D274 (PT4).** `c` rows carry a `restrictedTo` field naming the modules allowed to call them, checked in HIR (option A, the recommendation).
- **D275 (NIX3).** Host links use a nix host sysroot, the same mechanism as D192's cross sysroot (option A, the recommendation).

## Decisions of round 7 (user, 2026-12-15)

- **D276 (FA2).** A flat string's length is an `i64`, not the recommended `i32` (the user chose option C over A): strings may reach the spec's 2^53 - 1 code units. The tail is `i8` (Latin-1) or `i16` (UTF-16); no hash until U3.
- **D277 (RS2).** Only machine constants may initialise a module machine `let` (option A).
- **D278 (RS3).** A module machine `const` is inlined as `machineInt` at each use, with no storage (option A).
- **D279 (RS4).** Static words may be `i1` to `i64`, `f32`, `f64` or `ptr`; never `ref` or `js` (option A).
- **D280 (FA3).** One `loadElem`/`storeElem` pair, barriered by the element type; L16 lists `storeElem` among the barriered stores (option B).
- **D281 (LE1a).** Exported symbols get default visibility, so D154's libraries can import the executable's realm symbols (option A).

## Decisions of round 8 (user, 2026-12-15)

- **D282 (DL2).** `ni:` is stripped from the module's layout right before `addPassesToEmitFile`, after the whole IR pipeline including CoroSplit and CoroCleanup; that is where D63's non-integral semantics end (option A).
- **D283 (TC3a).** `f.generic` keeps `newTarget` borrowed, an exception within D249; a JS tail call's `new.target` is `undefined`, an immediate (option B).
- **D284 (TC3b).** The closure is owned in both entries, and the callee releases it (option A).
- **D285 (NC2).** A machine-typed box, not the recommendation (the user chose option C over A): a new cell kind holding a raw word, shared by reference, so a direct-only function can assign a captured binding.

## Open questions for the user

None at the moment.
