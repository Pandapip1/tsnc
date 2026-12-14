# Status

Updated 2026-12-14.

## Top priority (user, 2026-12-14)

A working end-to-end compiler (TS -> HIR -> LIR -> LLVM IR -> object -> executable) with the memory machinery from the start: Perceus refcounts, cycle collector, `liveCells` intrinsics, zero leaked cells checked in every test. Then test262 and the Node test suite through the harness, pass rates here. See BACKLOG.md.

Progress toward the first running program: 0%. Design settled to D133 (codegen slice answers D115 to D132; race freedom D133). U1a (intrinsics table) started; IR branch failed review, being fixed; slice being re-planned to end in self-hosting (D115).

## Test pass rates

Not running yet: no compiled output.

## Waiting on the user

- 45 questions in docs/questions-pending.md (merged b3b2d88), each with options and a recommendation. U1 parts are blocked on them as listed in docs/codegen-slice.md.

## Landed on main (all reviewed)

- IR code: HIR/LIR data structures, verifiers, text forms, isEmpty (D158); H18/H19 tracked gap (D137). Merge 88a8c58.

- Codegen slice plan (docs/codegen-slice.md, U1 to U18 ending in self-hosting), lang-census with census:check in `npm test`, docs/ir.md section 24 (static realm, D120), pre-commit hook (opt-in).

- Docs: DESIGN.md D1 to D133; docs/ir.md (sections 1 to 23); docs/diagnostics.md.
- Workspace, typed package.json and package-lock v3 library, tsnc frontend.
- Harness: test262, differential, compare, fixed-point check; self-check 6/6.
- tsnc driver (rustc-style flags, JSON diagnostics) and tsm new/build/run/test with profiles.
- LLVM fork frame maps (D29, D62, D104): Pandapip1/llvm-project `ours` e603d6083d, suites green on 23.1.5 and main.
- musl fork Pandapip1/musl `ours` 85c1e34 (D68); GNU ld fix in Pandapip1/binutils-gdb `ours`.

## Running

- Early-error pass (D100, branch `early-errors`): restoring Node, then continuing.
- llvm-bindings fork `ours` c29bf17 (D108 experimental build): every branch green alone, Linux x86_64 proof 24/24 (llvm-proof f218289); macOS proof 21/24 (MAC1 question); dispose-loop growth traced to node-addon-api, fix in a fork running.
- tsm-n20 (D69, D70): waits on the llvm-bindings `Triple` wrapper.
