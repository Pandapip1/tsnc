# Status

Updated 2026-12-15.

## Top priority (user, 2026-12-14)

A working end-to-end compiler (TS -> HIR -> LIR -> LLVM IR -> object -> executable) with the memory machinery from the start: Perceus refcounts, cycle collector, `liveCells` intrinsics, zero leaked cells checked in every test. Then test262 and the Node test suite through the harness, pass rates here. See BACKLOG.md.

Progress toward the first running program: 0% (no compiled output yet). Design settled to D239. U1a (intrinsics) and the IR code have landed; U1b to U1i are in progress or ready (table below).

## Test pass rates

Not running yet: no compiled output.

## Waiting on the user

Questions in docs/questions-pending.md, each with options and a recommendation:

- TC3a, TC3b tail-call ownership of newTarget and the closure; BI1 the generated intrinsics declarations; PT2a the shim's result enum and errno; NIX3a the dynamic linker with a nix sysroot.
- PK1 to PK3 per-package check settings, reporting and conformance runs (D248).
- CV9 the shape of a helper subpackage (D251, D252).
- ND2 to ND7 synchronous non-determinism (D246).
- IE1 initialising RC array tails; CW1, CW2 C `size_t` slots and out-parameters; MB1d assigning a captured `Cell<K>`.

## U1 parts (docs/codegen-slice.md)

| Part | State | Waits on |
| --- | --- | --- |
| U1a intrinsics | landed; follow-ups for D204, D217, D227 rows and the D243, D244 rows (D245 loader) | nothing |
| U1b frontend to HIR₀ | a3e542b, held on HT2; MS1 and NC1 now answered (D240, D241), unblocked | HT2 |
| U1c HIR₀ to LIR-pre | `u1c-lir-follow` 0ccc67f: 309/309, held on RA2 and an EMPTY_BITS fix | RA2 (RA2b), TC3 |
| U1d Perceus | `u1d-perceus` 26e5514 passed review (340/340), held on PC1, PC2 and U1c | PC1, PC2, U1c |
| U1e LLVM emission | running | WA1 (wasm32 only), AB1 to AB5 (allocation, barrier, shapes) |
| U1f runtime core | 12c7851 passed review, held on RC5; RS1, RW2, FA1, NB1 now answered (D242 to D245), unblocked; `u1f-pages` raised PT1 to PT4 | RC5, PT1 to PT4, AB2 to AB5 |
| U1g collector | ready (RW2, FA1 answered: D243, D244) | nothing |
| U1h shim and link | 94ef821: D209/D210 and LK1 proven (host 42/42, cross 8/8, apple 4/4); rework in progress | CV7 (Windows), CV8, CVI, NIX3 |
| U1i e2e runner | 5635c41 passed review, held on EM1 and EG1 (6 programs: 0/6 natively, 6/6 under Node) | EM1, EG1 |

## Landed on main (all reviewed)

- 2026-12-15: decisions D204 to D239 (U1 questions, condvar I/O design D226 and its follow-ups D231 to D236, docs/condvar.md); the merge gate `tools/merge/merge.sh` (D202), landed through itself, with the qd-based test run; later landings through it: ir-d196 (with ir-d155), u1a-intrinsics, plan and docs branches.

- IR code: HIR/LIR data structures, verifiers, text forms, isEmpty (D158); H18/H19 tracked gap (D137). Merge 88a8c58.

- Codegen slice plan (docs/codegen-slice.md, U1 to U18 ending in self-hosting), lang-census with census:check in `npm test`, docs/ir.md section 24 (static realm, D120), pre-commit hook (opt-in).

- Docs: DESIGN.md D1 to D133; docs/ir.md (sections 1 to 23); docs/diagnostics.md.
- Workspace, typed package.json and package-lock v3 library, tsnc frontend.
- Harness: test262, differential, compare, fixed-point check; self-check 6/6.
- tsnc driver (rustc-style flags, JSON diagnostics) and tsm new/build/run/test with profiles.
- LLVM fork frame maps (D29, D62, D104): Pandapip1/llvm-project `ours` e603d6083d, suites green on 23.1.5 and main.
- musl fork Pandapip1/musl `ours` 85c1e34 (D68); GNU ld fix in Pandapip1/binutils-gdb `ours`.

## Running

- edamame is back, but its GitHub access is flaky.
- The Mac disk is nearly full (under 1 GiB free); the Mac qd jobs 2632 and 2633 are held.
- Landed: u1i-e2e-runner (6724a3f), qd-fresh-clone, u1i-status, docs (bd820df).
- llvm-bindings leak proof passed: job 2612, 24/24, all 14 live-object counts 0 (D229).
- U1b frontend to HIR₀ (`u1b-hir-build`); U1c follow-ups; U1d Perceus; U1e LLVM emission; U1f runtime core; U1h shim and link (`u1h-shim-link`); U1i e2e runner.
- TypeScript fork: the D147 strictness fixes (and GL1a to GL1c with the user).
- llvm-proof jobs 2611 to 2614 on edamame's qd.
- nix-llvm job 2603 (patched LLVM in the flake, D176, D177).
- Early-error pass (D100, branch `early-errors`).
