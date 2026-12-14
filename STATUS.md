# Status

Updated 2026-12-13.

## Percent done

Setup phase about 70%: design questions written; harnesses written; LLVM proof written but not built (disk).

## Landed

- `main`: nix dev shell (Node 26, libuv), DESIGN.md with the user's decisions and 20 open questions, BACKLOG.md, this file.
- `harness` (work branch): test262 runner (suite pinned at e4a5a93 as a submodule), differential runner with a seed corpus, results comparison, fixed-point check, a Node stand-in adapter and a fake compiler for self-checks.
- `llvm-proof` (work branch, `[UNTESTED]`): proofs/llvm-bindings builds `main` in memory, emits object and assembly for the host and three cross triples, links, runs, checks output. Dev shell gains cmake and LLVM 23.

## Running

- Harness verification on small test262 slices, the seed corpus and the fixed-point self-check.

## Next

- Build and run the LLVM proof once disk allows (needs about 0.5 GB above the 3 GB floor; 2.8 GB free at last check).
- Fork llvm-bindings and fix its leaks and Linker use after free (shape waits on Q19).

## Waiting on the user

- DESIGN.md Q1 to Q20. Q1 (TypeScript 7 is Go, so tscc cannot compile it) blocks everything in the compiler.
- Disk space on the Mac.
