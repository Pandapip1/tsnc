# Backlog

New work goes here the moment it appears. D-numbers are decisions and N-numbers open questions in DESIGN.md.

## Top priority: a working compiler with the memory machinery (user, 2026-12-14)

User: "definitely make sure the memory management machinery is there but let's also get a working compiler too."

End to end: TS source -> HIR -> LIR -> LLVM IR -> object -> linked executable that runs. The memory machinery is there from the start: Perceus refcounting with liveness-based counts (D3), the cycle collector (D4, D89), and the `liveCells()` / `liveCellsAfterCollection()` intrinsics (D92) with the exit heap census (D84). Leak checks are part of "working"; no skipping RC to get output sooner. The incremental tracer (D90) and SMT (D78) come after the slice, but the slice's design must not block them.

1. Smallest vertical slice that compiles and runs real programs, zero leaked cells checked in every test. Plan: lower LIR to LLVM through the llvm-bindings fork, plus a minimal runtime in TS on intrinsics (D8, D98).
2. test262 and the Node test suite through the harness, pass rates tracked in STATUS.md.
3. Widen coverage.

Plan and questions: branch `codegen-plan` 7347fdc (docs/codegen-slice.md units U1a to U8; docs/questions-pending.md CS1 to CS12, IG1 to IG5, EE1), waiting on the user.

- Race freedom (D133, user requirement): concurrently pending async activities must provably commute (same state and observable behaviour in every scheduler order); otherwise compile error naming both activities and the object. Shape questions R1 to R4 to the user first; then a unit in the slice plan before self-hosting (tsnc's own source must pass). Not needed by U1 (no async).
- U1a intrinsics (`u1a-intrinsics` cba16d9): rcword, simulated memory and header landed (20 tests); table, generated declarations and liveCells wait on questions IA1 to IA7 (type ownership package, lop templates, naming, TS types, raw retain/release, C calls, liveCells lowering) and IG7.
- Workspace `npm test` takes 5m43s through `nix develop` (197 s tests + ~2 min shell start): over the 5-minute budget; measure and fix.
- Done: IR code merged to main 88a8c58 (`ir` ec31324, review PASS, 183/183). H18/H19 are a tracked gap until U8/U7 (D137). IR step 2 (D155 to D162) `ir-d155` b3c1a14: review PASS (192/192); lands through the merge script when it exists. D163 waits on IA8.
- docs/ir.md section 9: add lowering rows for `isEmpty` (tagTest v empty), `machineInt`, `caught`, `resumed` when HIR-to-LIR lowering (U1c) is written.
- User idea to evaluate (not decided): no true event loop; async I/O ops become condvar waits in a compiler-fixed schedule (send all, sleep while any pending). Question EL1 (codegen-plan a19cbb8, rec. B one deterministic scheduler), with D133 commutativity, ECMA job order, Node ordering, libuv, eval/hosts, dynamic async, census and CS10 interactions.
- Early errors `early-errors` 71a9cce: review FAIL (stale gap record; host RegExp and Unicode data; silenced TS deprecation; test262 module+raw workaround; skipped enum/namespace/decorator subtrees; pass skipped when any file has a syntax error; wrong clause citations; few CLI tests). Fixes running, incl. TS fork parser fixes and a Pandapip1/test262 metadata fork. New questions coming: EE6 sloppy/strict for JS input, EE7 await in field initializer (spec vs staging test), EE8 Unicode data version and source.
- Upstream the test262 module+raw metadata fix (needs approval to send).
- Regex early errors: the pass parses patterns with the host engine (V8 under bootstrap), so behaviour differs between bootstrap and self-host; must use tsnc's own pattern parser (CS13).
- TS fork misparses to fix in Pandapip1/TypeScript `ours`: `let` + newline, `for (let in ...)`, top-level `await` before a template literal (13 tests); plus the 74 known rejections.
- Questions outside codegen-plan's list: MAC1 minimum macOS version (rec. toolchain deployment target); NIX1 how the flake gets patched LLVM (A fork source, B patch file in tsnc (rec.), C plus binary cache on edamame later, D outside nix); NIX2 LLVM targets: all or tsnc's targets only (D113 adds 32-bit ARM and RISC-V later).
- U1h `u1h-shim-link` 9106aa9: review clean (fifth review's only finding fixed with the reviewer's wording; 38/38, cross 4/4 on edamame). Merge waits on U1e, U1f, WIN1, WIN2; `npm run test:apple` and Mac host tests wait on the Mac restriction lifting.
- Replace link.ts triple parsing with LLVM's Triple once tsnc imports llvm-bindings.
- Fix nixpkgs OpenBSD cross link (compiler_rt missing from the wrapper) in a fork, then link the OpenBSD page test.
- Fix nixpkgs x86_64-cygwin newlib-cygwin build with gcc 16 in a fork, then cross-compile the shim for Cygwin.
- FreeBSD tests compile and link only: no FreeBSD runner exists; needs a VM runner to run them.
- Build the shim for DragonFly: needs a DragonFly cross toolchain (nixpkgs addition or sysroot).
- Build the shim for illumos and Solaris: needs a cross toolchain (nixpkgs addition or sysroot).
- Build the shim for x86_64-pc-windows-msvc: needs an MSVC SDK (xwin or a Windows runner).
- Run the shim tests on Apple embedded OSes (iOS, tvOS, watchOS, visionOS) on a simulator or device runner.
- Early errors `early-errors` cb34606 (49/49): accepted negatives 40 of 8989 (all wait on EE9), unowned table codes 0, 74 valid rejected (known TS parser rejections). In review. RegExp checker `early-errors-regexp` 2818067 held on D149.
- TS fork Pandapip1/TypeScript `ours`: 3 parser fixes (let+newline d19ef5c786, let in for heads 1e50959912, sloppy octal 10a985e765); workspace on `ours-npm` 9617d1c. Still: the 74 known rejections (TS1260, TS1005, TS18030); scanner rejects Unicode 16/17 identifiers.
- Upstream the three TS parser fixes (needs approval; octal errors were made unconditional on purpose in TS PR #51837).
- census.md is current on main (checked on edamame at 9d3f6b4). `early-errors` switches typescript to the fork build without regenerating census.md, so it must regenerate before merging (assigned).
- Merge gate: tools/merge.sh merges on a fresh edamame clone and pushes main only when `npm ci && npm test` pass (building, branch `merge-tool`); every merge to main goes through it. CI does the same once GitHub billing is fixed.
- node-addon-api fork Pandapip1/node-addon-api: Reference::~Reference fix 9922cd9 [UNTESTED] (experimental suite passes on Mac and edamame; standard suite pending edamame memory); `ours` 2b1db43; llvm-bindings `ours` 524c608 re-pinned [UNTESTED]; dispose-loop RSS with the fix not yet measured.
- Shared tsnc build lock on edamame: agents' test runs collided (a TS fork run starved the node-addon-api build). Script a lock (or route heavy runs through one queue) and have the merge tool and agents use it.
- D176/D177: nix LLVM patch file and flake override, branch `nix-llvm` (LLVM agent, after the binding work).
- D110: specify the combined colour state of cycle collection during a full trace in docs/ir.md (every combination of the two scopes' states). Not needed by the slice (trace runs to completion there) but needed before the incremental tracer (D90).
- Done: LLVM frame maps, Pandapip1/llvm-project `ours` = `coro-frame-maps` e603d6083d (tag 23.1.5 + patch), `coro-frame-maps-main` 2b22520aa2; all suites green on both (Coroutines 166/177, Transforms, Bitcode, Verifier, X86, AArch64, 0 failures). Nix packaging question pending from the LLVM agent.
- Upstream the CoroSplit frame-map patch (needs approval to send).
- llvm-bindings dispose loop growth (~2.2 KB/iteration) is node-addon-api 8.9.2 deferring napi_delete_reference under NAPI_EXPERIMENTAL (TODO for nodejs/node#55620); immediate delete levels RSS at 99 MiB. Fix in fork Pandapip1/node-addon-api (running), point the binding at it.
- Upstream the node-addon-api Reference fix (needs approval to send).
- macOS proof 21/24: 3 link checks fail on ld "built for newer macOS (27.2) than being linked (14.0)"; question MAC1 (minimum macOS version; rec. toolchain deployment target).
- Planner questions now 20: IG6 static-cell table, IG7 L15 vs select/intrinsic (codegen-plan 77ec22c).

## Running

- Workspace layout (D14), fork of TypeScript 6.0.3 (D1), tsm skeleton: package.json and package-lock v3 types, `tsm new`, `build`/`run`/`test` arguments (D15). Branch `workspace`.
- LLVM proof build and run; llvm-bindings fork: finalisers plus dispose (D19), Linker use after free, null TargetMachine, shared libLLVM (D20), missing APIs, funclet EH (D10), coroutines (D11), deopt support (D7). Branch `llvm-proof`, fork Pandapip1/llvm-bindings.
- Harness: rename, `EvalUnsupportedError` as xfail, no exclusions (D16), first stderr line in differential runs (D17). Branch `harness`.

- IR draft `docs/ir.md` (D35), branch `ir-draft`; user review before any IR code.
- Re-review of `workspace` and `harness`; then merge both into main.

## Next

- docs/ir.md: record D74 to D84; design the liveness-aware tracing collector (D76) and SMT integration (D78, D82) for user review.
- IR code (branch `ir`, 5 commits to b8d4384, 95 tests): data structures, verifiers, text forms. Waiting on docs/ir.md gap fills (15 items found by the implementation) and review; H18/H19 need the invalidation-set and future-read analyses; intrinsics table needs a source of truth.
- `npm test` on main timed out after 600 s once under load: measure where the time goes and fix (likely e2e tests building packages).
- TS fork parser rejects 64 valid test262 variants (TS1260, 32 also TS1005): an escaped contextual keyword used as a class field name (`g\u0065t a = 1;`, `s\u0065t`, `st\u0061tic`, ASI before a comment or method), e.g. `language/statements/class/elements/escaped-get-field-asi-before-method.js`. Fix in Pandapip1/TypeScript fix-parser with a TS-form test; upstream needs approval.
- TS fork rejects 8 valid test262 variants with TS18030 ("An optional chain cannot contain private identifiers"): `obj?.#m` is valid since ES2022, e.g. `language/statements/class/elements/grammar-private-field-optional-chaining.js`. Fix in fix-parser with a TS-form test; upstream needs approval.
- TS fork parser rejects 2 valid test262 variants with TS1005: `in` inside an assignment-pattern default in a for-of head (`for ([ x = 'x' in {} ] of [[]])`; the LeftHandSideExpression's initializers take [+In]), e.g. `language/statements/for-of/dstr/array-elem-init-in.js`. Fix in fix-parser with a TS-form test; upstream needs approval.
- 2589 of 8996 negative test262 variants still compile: early errors TS doesn't report; needs tsnc's own early-error pass (N22).
- Disk on the Mac fell to 269 MB once during tsm-n20 work: keep agents' scratch output small; clean finished worktrees' node_modules.
- tsm/tsnc: D69 (library entry, tsm test, target/<profile>, TS code to early-error table, scoped `tsm new`) and D70 (type errors as warnings, as tsc). Branch `tsm-n20`.
- Done: musl loader binds by symbol version (Pandapip1/musl `symbol-versioning`/`ours` 9f38062 (incl. load-time verneed check, D103); libc-test Pandapip1/libc-test `symbol-versioning` 551daea; suite upstream 15, patched 13 FAIL lines, our tests pass; suite 14 to 13 FAIL, only diff is the new test).
- GNU ld 2.46 bug, reproduced (ld.bfd only; gold and lld correct): a reference to `foo@V2` (default version in liba.so) links to `foo@@V3` from an earlier libb.so; `-pie` gives an R_X86_64_NONE reloc and a call into libb. Repro in upstream/binutils-ld-default-version/. Suspected cause: override branch of `_bfd_elf_add_default_symbol` (bfd/elflink.c). Fork Pandapip1/binutils-gdb exists. Next: build master on edamame, confirm cause, fix on `fix-default-version-ref` with an ld-elfvers test, `make check-ld` before/after, merge into `ours`; upstream bugzilla report plus patch (needs approval).
- Upstream the libc-test symbol-versioning test (needs approval to send).
- Upstream the musl symbol-versioning patch (needs approval to send).
- ELF symbol versioning per package version in tsnc's linking; link-time error for two versions in a static link (D68).
- LLVM fork Pandapip1/llvm-project `coro-frame-maps` 6ac8392 [UNTESTED], made through the GitHub API (unsigned): build on edamame (X86+AArch64, shared libLLVM, MemoryMax=6G), baseline and patched `check-llvm-transforms` + Bitcode/Verifier/X86/AArch64 CodeGen, fill Coroutines IR CHECK lines, replace with a signed commit, rebase `coro-frame-maps-main`, merge `ours`; nix overlay proposal to consume it (after a build). Questions N26.
- Prove `ptr addrspace(1)` -O2 quality and 64-bit address space on 32-bit targets (D63).

- Harness: eval tests count normally, no xfail, real eval in the stand-in (D45); tsnc diagnostics decoder (D33) once tsnc's JSON format exists.
- llvm-bindings fork (Pandapip1/llvm-bindings `ours` a83ab54; shared libLLVM `ours` passed 170/170 on Linux x86_64 at b521241, incl. ORC LLJIT):
  - test each of the 15 branches alone in upstream's static configuration (only create-target-machine-null ran: 138/138); squash fixups, drop [UNTESTED] prefixes; needs edamame.
  - fix: Metadata and Attribute wrappers don't keep their owners alive; Values taken from a module before Linker consumes it dangle; AttrKind typings out of date.
  - tsnc proof (proofs/llvm-bindings, branch `llvm-proof` 03b469a): re-pin the fork to a83ab54, commit package-lock.json, cap CMAKE_BUILD_PARALLEL_LEVEL; run on Linux x86_64 and macOS arm64 (Mac needs about 1 GB more free disk).
- tsnc: code generation behind the driver. Shrink `harness/test262/negative-gap.json` (2584 of 8988 negative test262 variants are still accepted); rerun `node harness/test262/negative-gap.ts` after each change to the early-error table.
- LLVM fork (Pandapip1/llvm-project): CoroSplit emits frame maps for the cycle collector (D29), format from docs/ir.md; upstreamable patch; build on edamame.
- Decide N19 (two versions of a package on glibc/musl and in static links).

## Compiler pipeline, in order (after the IR draft is approved)

1. IR data structures, verifiers and text forms per docs/ir.md.
2. Value encoding (D30) and napi_value (D31) in the runtime core.
3. Frontend to high-level IR, IR verifier and text form.
4. High-level passes: type inference, speculation with cold deopt blocks into the generic twin (D75, D28), static invalidation sets (D55), SMT eval narrowing (D78, D82).
5. Low-level IR: shapes and inline caches (D6), Perceus refcounts with borrow inference and escape analysis (D3), refcount balance checker (D2).
6. LLVM lowering: zero-cost unwinding (D10, D38), coroutines with frame maps (D11, D29).
7. Runtime core in TS on `tsnc:intrinsics` (D8): allocator, refcounts, ORC cycle collector (D4), liveness-aware tracing collector (D76, after user review), exit heap census and `liveCells()` (D84), shapes with weak inline caches (D79), strings with ropes (D12).
8. Built-ins: ECMA-262 with Annex B, Temporal on the OS tz database (D32), Intl through system ICU via pkg-config, option on the command line and in the `tsm` field (D21).
9. libuv event loop; Node subset: fs, path, process, timers, Buffer.
10. Node-API host: our napi header with raw 64-bit napi_value (D31), addons always rebuilt from source to bitcode with LTO (D9).
11. C++ exports: generated headers, libtsm classes, type mapping (D24, D26, D37), exceptions (D38), tsm::Runtime (D39).
12. eval and `new Function` through ORC JIT in libtsm, with the frontend compiled into libtsm (D45); measure libtsm size and startup.
13. Self-hosting: stages 1 to 3, fixed-point check in CI.

## Later

- Report to TC39 (EE7, D148): `await` in a class field initializer is valid by the spec text (FieldDefinition's Initializer takes [?Await]; no early error forbids it), while engines and test262 `staging/sm/fields/await-identifier-module-3.js` reject it; likely a spec bug. tsnc follows the spec text; the staging test is a recorded divergence. Sending the report needs the user's approval.
- Recorded fact (EE8, D149): identifier (ID_Start, ID_Continue) and RegExp Unicode data come from the system ICU found through pkg-config, as Intl does (D21). Early-error and RegExp results therefore depend on the host's ICU version; two hosts with different ICU versions can disagree on the same source. The user may revisit D149.
- test262 metadata bug: test/language/comments/hashbang/module.js and test/language/module-code/import-attributes/allow-nlt-before-with.js (flags `[module, raw]`), upstream report (needs approval).
- Drop the vendored `packages/tsm/src/vendor/npm-get-workspaces.ts` once npm exports get-workspaces.
- Upstream: npm export of get-workspaces (needs approval to send).
- Node's own test suite runner for fs, path, process, timers, Buffer.
- Deterministic differential program generator and npm test-suite corpus (D17).
- Switch to a build of Pandapip1/TypeScript `ours` when it carries its first patch.
- CI for macOS arm64, Linux x86_64, Linux arm64, Windows x86_64.
- GitHub Actions is blocked by billing for this repo: fix billing so `.github/workflows/census.yml` (census check) runs; until then `npm test` is what enforces `census:check`.
- Upstream each llvm-bindings fix (needs user approval to send).
- Upstream the LLVM CoroSplit frame-map patch (needs user approval to send).
- Addon bitcode analysis for native-call read sets (D80).
- Done: GNU ld default-version fix, Pandapip1/binutils-gdb `fix-default-version-ref` 1ead46a58f2, `ours` 0693b5bafd9; `make check-ld` 12 to 11 failures, only the new vers33c test changed. Upstream the ld fix (sourceware bugzilla report plus patch; needs approval to send).
