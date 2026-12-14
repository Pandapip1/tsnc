# Backlog

New work goes here the moment it appears. Items marked "waiting on user" depend on an open question in DESIGN.md.

## Now

- DESIGN.md: record the user's decisions verbatim and write up the open questions.
- Correctness harnesses: test262 runner, differential-vs-Node runner, fixed-point check script, each pointed at a compiler command.
- Proof: @designliquido/llvm-bindings builds against nix LLVM on macOS arm64 and emits and runs a native program from TypeScript under Node.

## Waiting on user

- tsm CLI skeleton (package.json handling): needs the repo and package layout and the bootstrap stage structure (DESIGN.md Q9, Q10).
- Everything in the compiler and runtime: needs DESIGN.md Q1 to Q8.

## Later

- Node's own test suite runner for fs, path, process, timers, Buffer.
- Differential corpus: fuzzer and real-world programs (DESIGN.md open question).
- CI for macOS arm64, Linux x86_64, Linux arm64, Windows x86_64.
