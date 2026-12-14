# Backlog

New work goes here the moment it appears. Items marked "waiting on user" depend on an open question in DESIGN.md.

## Now

- DESIGN.md: record the user's decisions verbatim and write up the open questions.
- Correctness harnesses: test262 runner, differential-vs-Node runner, fixed-point check script, each pointed at a compiler command.
- Proof: @designliquido/llvm-bindings builds against nix LLVM on macOS arm64 and emits and runs a native program from TypeScript under Node.

## Waiting on user

- tsm CLI skeleton (package.json handling): needs the bootstrap stages, repo layout and lockfile format (DESIGN.md Q13, Q14, Q15).
- Everything in the compiler and runtime: needs DESIGN.md Q1 to Q12.

## Later

- Node's own test suite runner for fs, path, process, timers, Buffer.
- Differential corpus: fuzzer and real-world programs (DESIGN.md open question).
- CI for macOS arm64, Linux x86_64, Linux arm64, Windows x86_64.
- Fork microsoft/TypeScript at v6.0.3 if Q1 picks option A.
- Heap census at exit in every harness, if Q4's definition of "never leak" is accepted.
- llvm-bindings fork (Pandapip1/llvm-bindings): fix the leaks (no finaliser or dispose on Context, Module, IRBuilder, TargetMachine), the Linker use after free, the unchecked null in createTargetMachine; then upstream each fix (needs user approval to send). Waiting on Q19 for the freeing interface.
- llvm-bindings fork: add CreateMemCpy/CreateMemSet, CreateAtomicCmpXchg, CreateFence, tail calls, bitcode read from buffer, host CPU features, DIBuilder composite types, pass pipeline strings; upstream each.
- LLVM proof: build and run proofs/llvm-bindings on branch llvm-proof once about 3.5 GB disk is free (needs about 0.5 GB).
