# Status

Updated 2026-12-14.

## Milestone: tracing collector and SMT design ready for review

docs/ir.md sections 19 to 21 (main 27247e6, from ir-draft e457af3): liveness-aware tracing collector (D76), SMT integration (D78, D82), and questions Q1 to Q12 in section 21. Nothing built. Decisions D74 to D84 are applied to the rest of docs/ir.md (79ecf40).

## Waiting on the user

- docs/ir.md section 21, Q1 to Q12 (twin resume entries, deopt in generators, finding frames below a collection point, allocation site at run time, one or two collectors, pauses, liveness table form, liveCells intrinsics, reaching the solver, budget, caching, SMT in the JIT).
- DESIGN.md N22 (TS codes covering both early errors and legal JS), N23 (library kind per package or profile), N24 (`tsm test --release`).

## Landed on main (all reviewed)

- Docs: DESIGN.md D1 to D84; docs/ir.md; docs/diagnostics.md.
- Workspace, typed package.json and package-lock v3 library, tsnc frontend.
- Harness: test262, differential, compare, fixed-point check; self-check 6/6.
- tsnc driver (rustc-style flags, JSON diagnostics) and tsm new/build/run/test with profiles.

## Running

- IR code (branch `ir`): HIR/LIR data structures, verifiers, text forms; excludes what depends on Q1, Q2.
- LLVM fork Pandapip1/llvm-project: coroutine frame maps (D29, D62), on edamame.
- musl fork Pandapip1/musl: loader honours symbol versions (D68), on edamame.
- tsm-n20 (D69, D70) review fixes: early-error codes, test262 negative-test gap check, `.d.ts` exclusion, library file names.
- llvm-bindings fork branch tests on edamame (static-link failure was the dev shell missing libffi, zlib, libxml2; fixed in 03b469a; create-target-machine-null passes 138/138).
