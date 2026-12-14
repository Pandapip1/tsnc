# Status

Updated 2026-12-13.

## Percent done

Setup 85%. Compiler 0%: the first pipeline items wait on N4, N5 and N9.

## Landed

- `main`: nix dev shell, DESIGN.md (user decisions D1 to D21, open questions N1 to N9), BACKLOG.md, this file.
- `harness` 318a70a: test262 runner, differential runner, compare, fixed-point check, Node stand-in; verified (Array.prototype.map 429/429, seed corpus 5/5, fixed point catches a 1-byte difference).
- `llvm-proof` 19e6d91 `[UNTESTED]`: LLVM binding native-emit proof, not built yet.

## Running

- Workspace, TypeScript 6.0.3 fork, tsm skeleton (branch `workspace`).
- LLVM proof build, llvm-bindings fork fixes (branch `llvm-proof`).
- Harness update for xfail and stderr first line (branch `harness`).

## Waiting on the user

- DESIGN.md N1 to N9.
