# Status

Updated 2026-12-14.

## Top priority (user, 2026-12-14)

A working end-to-end compiler (TS -> HIR -> LIR -> LLVM IR -> object -> executable) with the memory machinery from the start: Perceus refcounts, cycle collector, `liveCells` intrinsics, zero leaked cells checked in every test. Then test262 and the Node test suite through the harness, pass rates here. See BACKLOG.md.

Progress toward the first running program: 0%. Design is settled up to D114; IR code exists (branch `ir`), no codegen or runtime yet.

## Test pass rates

Not running yet: no compiled output.

## Waiting on the user

- 20 questions on branch `codegen-plan` docs/questions-pending.md: codegen slice CS1 to CS12, IR doc gaps IG1 to IG5, early-error overlap EE1, static cells IG6, L15 producers IG7 (77ec22c).

## Landed on main (all reviewed)

- Docs: DESIGN.md D1 to D114; docs/ir.md (sections 1 to 23); docs/diagnostics.md.
- Workspace, typed package.json and package-lock v3 library, tsnc frontend.
- Harness: test262, differential, compare, fixed-point check; self-check 6/6.
- tsnc driver (rustc-style flags, JSON diagnostics) and tsm new/build/run/test with profiles.
- musl fork Pandapip1/musl `ours` 85c1e34 (D68); GNU ld fix in Pandapip1/binutils-gdb `ours`.

## Running

- IR code (branch `ir`): rebase onto main, apply sections 21 to 23, review, merge.
- LLVM fork coroutine frame maps (D29, D62): clang-format done, rebuild and suites on edamame.
- Early-error pass (D100, branch `early-errors`): restoring Node, then continuing.
- llvm-bindings fork `ours` c29bf17 (D108 experimental build): every branch green alone, Linux x86_64 proof 24/24 (llvm-proof f218289); macOS proof next; 18 MiB residual RSS in the dispose loop under investigation.
- tsm-n20 (D69, D70): waits on the llvm-bindings `Triple` wrapper.
