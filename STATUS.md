# Status

Updated 2026-12-14.

## Percent done

Setup 95%. Compiler 0%: IR code waits on the user's review of docs/ir.md (D35).

## Milestone: IR draft ready for review

`docs/ir.md` on branch `ir-draft` (9f02dfe): both IRs (types, op sets with effects, verifier rules, text forms), NaN-box layout, shapes and inline caches, desugaring, Perceus and the refcount-balance rule, stack-map deopt, coroutine frame-map format v1 for the LLVM fork, LLVM lowering, Node-API, C++ export thunks, eval contracts (D45, D46). Its section 16 holds 21 questions (Q1 to Q21) with options, costs and recommendations. Three LLVM behaviours are marked "to prove on llvm-proof".

## Landed

- `main`: DESIGN.md decisions D1 to D46; BACKLOG.md ordered.
- `main` b6abb14 (reviewed, PASS): npm workspaces, tsnc frontend, typed package.json and package-lock v3 library (13/13 tests).
- `main` 5a190f4 (reviewed, PASS): harness: test262 runner, differential runner, compare, fixed-point check, Node stand-in; eval real; self-check 6/6 (test262 slice 65/65, corpus 8/8).

- `main` 26025ee (reviewed, PASS): tsnc driver (rustc-style flags, rustc-schema JSON diagnostics with LSP ranges, docs/diagnostics.md; D33), `tsm` field with cargo-like profiles (D34), tsm new/build/run/test with npm discovery and flags (D41, D42); 31/31 tests. `tsm build` reaches tsnc, which reports that code generation is not implemented.

## In review or running

- LLVM: fork Pandapip1/llvm-bindings, 12 branches merged into `ours`; ORC (D45) being added; build and tests on edamame (Mac disk below the 3 GB floor).

## Waiting on the user

- docs/ir.md review and its Q1 to Q21.
- DESIGN.md N19 (two versions of a package on glibc/musl and in static links), N20 (tsm/tsnc details), N21 (are TS type errors fatal).
- Approval of the frame-map format (docs/ir.md section 12) before forking LLVM for D29.
