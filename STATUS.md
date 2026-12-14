# Status

Updated 2026-12-13.

## Percent done

Setup phase about 85%: design questions written; harnesses verified with a Node stand-in; LLVM proof written but not built.

## Landed

- `main`: nix dev shell (Node 26, libuv), DESIGN.md with the user's decisions and 20 open questions, BACKLOG.md, this file.
- `harness` (work branch, 318a70a, tested): test262 runner (suite pinned at e4a5a93 as a submodule), differential runner with a seed corpus, results comparison, fixed-point check, a Node stand-in adapter and a fake compiler for self-checks.
- `llvm-proof` (work branch, `[UNTESTED]`): proofs/llvm-bindings builds `main` in memory, emits object and assembly for the host and three cross triples, links, runs, checks output. Dev shell gains cmake and LLVM 23.

## Running

- Nothing. Harness checks under the Node stand-in: Array.prototype.map 429/429; for-of, module, negative, raw, async slices pass; one real failure kept (annexB iterator-method-emulates-undefined, no $262.IsHTMLDDA in the stand-in); seed corpus 5/5; fixed point detects a 1-byte stage difference; compare.ts flags injected regressions.

## Next

- Build and run the LLVM proof once disk allows (needs about 0.5 GB above the 3 GB floor; 4.6 GB free at last check, so it can run now).
- Fork llvm-bindings and fix its leaks and Linker use after free (shape waits on Q19).

## Waiting on the user

- DESIGN.md Q1 to Q20. Q1 (TypeScript 7 is Go, so tscc cannot compile it) blocks everything in the compiler.
- Disk space on the Mac.
