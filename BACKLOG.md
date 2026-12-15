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
- U1a `u1a-intrinsics` 2557071: review PASS (245/245 fresh clone, census passes); lands through the merge tool. Waiting parts: D195 restructure (CY1-CY3), kindTest rows (U1f shape layout), rcword access (RW1).
- Workspace `npm test` takes 5m43s through `nix develop` (197 s tests + ~2 min shell start): over the 5-minute budget; measure and fix.
- Done: IR code merged to main 88a8c58 (`ir` ec31324, review PASS, 183/183). H18/H19 are a tracked gap until U8/U7 (D137). IR `ir-d196` e58384a (on ir-d155; D155 to D162, D196, D197, D199, D201): review PASS, 198/198 fresh clone; lands through the merge tool. `ir-d150` 195d575 (D150, D183, D184, 13.6, L17, L18): review PASS, 201/201 fresh clone; lands after ir-d196.
- docs/ir.md section 9: add lowering rows for `isEmpty` (tagTest v empty), `machineInt`, `caught`, `resumed` when HIR-to-LIR lowering (U1c) is written.
- Condvar I/O (EL1): decided by D226 for every target, hosted OSes included ("Implement the condvar interface and move to the condvar implementation"); D144's event-loop mechanism superseded. Open: CV1 to CV6 (backend under the interface, completion order, the hang, Node phases, endless sources and timers, D133's scope); write-up in docs/condvar.md.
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
- node-addon-api fork Pandapip1/node-addon-api: fix 808bd49 passes experimental and standard suites (edamame); `ours` 034cd69. llvm-bindings `ours` 8c75ca4 [UNTESTED]; tsnc llvm-proof 18ef977 [UNTESTED]; nix-llvm a90d38e [UNTESTED] (patch + flake). Binding test, proof RSS curve and nix LLVM build queued on qd (2600a, 2601a, 2602a, slow/2603).
- Route all edamame jobs through qd (rule in AGENTS.md): builds, npm test, TS/LLVM/node-addon-api suites, test262, and the merge gate (test-remote.sh submits to the queue).
- D176/D177: nix LLVM patch file and flake override, branch `nix-llvm` (LLVM agent, after the binding work).
- llvm-bindings `feat/triple` cba1485 passes 144/144: the Triple wrapper tsm-n20 waited on exists; resume tsm-n20 (re-review) and replace link.ts triple parsing with it.
- Generic qd submit helper in tools/qd (from early-errors 2df883d submit-tsnc-full.sh): headers incl. QD_EST_MIN, https fetch, worktree and sha; several agents hit lint and no-SSH-agent failures writing job scripts by hand. Make AGENTS.md point at it.
- D163 switch on `ir-d163` (in review). Still duplicated: LIR op enums (IArithOp, ICmpOp, FArithOp, FCmpOp, ConvOp, IntBits, FloatBits, TagTest, which differs in `empty`) in lir.ts and tsnc-intrinsics def.ts; resolved by the D195 cycle move after CY1 to CY3.
- HIR verifier: an L18-equivalent range check of every StringId in the HIR tables (files, bindings, shapes, contracts, env layouts); today only string and bigint ops are checked. IR agent.
- U1b copies `Goal` and `hasUseStrict` from early-errors and now uses a sum-type `SourceKind`; early-errors goal.ts adopts the same sum type, then U1b imports from it and deletes the copies.
- Reviewed and waiting for the merge tool, in landing order: ir-d196 e58384a, u1a-intrinsics 2557071, ir-d150 218169f (rebased on main+ir-d196, section 24 resolved), u1c-strings dd72975 (rebased onto ir-d150 218169f, no conflicts, fresh-clone 228/228), ir-hir-strings 174e920. Merge tool fdf0bcf failed final review on three exit-path holes; fixing.
- Shape prediction for interface/class type hints (7.3 `obj: shapes [predicted]`): U3; U1b gives anyObject until then.
- U1b `u1b-hir-build` 0dcf166 (on ir-d155): review fixes complete (230/230 fresh clone); merge waits on NM1, PM1 and early-errors caff589 being tested.
- merge tool: validate the `since` line format from edamame (refuse with exit 3 if it is not a UTC stamp) so stray ssh output can never become qwait's argument.
- census:check is single-threaded checker work over typescript.js: ~30 s quiet, >10 min under load, which overruns merge-gate jobs. Cache its result keyed by a hash of its inputs (resolved files, TS version, tool source) so an unchanged self-host set checks in seconds.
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

- U1c `call` lowering held on RA2 (per-parameter ownership in runtime rows); RA2b decides what happens meanwhile.
- HIR `tailCall` held on TC3 (JS-to-JS proper tail calls under D239).
- docs/ir.md: record D74 to D84; design the liveness-aware tracing collector (D76) and SMT integration (D78, D82) for user review.
- IR code (branch `ir`, 5 commits to b8d4384, 95 tests): data structures, verifiers, text forms. Waiting on docs/ir.md gap fills (15 items found by the implementation) and review; H18/H19 need the invalidation-set and future-read analyses; intrinsics table needs a source of truth.
- `npm test` on main timed out after 600 s once under load: measure where the time goes and fix (likely e2e tests building packages).
- TS 6.0.3 parser rejects 74 valid test262 variants (TS1260, TS1005, TS18030; list in packages/tsnc/negative-gap.json on tsm-n20): fix each in Pandapip1/TypeScript `ours` (first patch, then switch the workspace to the fork per D43), upstream (needs approval).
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
- tsm: library crate type and entry (`src/lib.ts`), test discovery and `tsm test`, target directory layout, version specifier of tsnc in new projects (see report of branch `tsm-cli`).
- tsnc: code generation behind the driver; early-error to test262 phase mapping for checker diagnostics (docs/diagnostics.md).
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

- Synchronous non-determinism check (D246, docs/determinism.md), after self-hosting like the race check (D134); open choices ND1 to ND7.
- Report to TC39 (EE7, D148): `await` in a class field initializer is valid by the spec text (FieldDefinition's Initializer takes [?Await]; no early error forbids it), while engines and test262 `staging/sm/fields/await-identifier-module-3.js` reject it; likely a spec bug. tsnc follows the spec text; the staging test is a recorded divergence. Sending the report needs the user's approval.
- Recorded fact (EE8, D149): identifier (ID_Start, ID_Continue) and RegExp Unicode data come from the system ICU found through pkg-config, as Intl does (D21). Early-error and RegExp results therefore depend on the host's ICU version; two hosts with different ICU versions can disagree on the same source. The user may revisit D149.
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
