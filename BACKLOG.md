# Backlog

New work goes here the moment it appears. D-numbers are decisions and N-numbers open questions in DESIGN.md.

## Running

- Workspace layout (D14), fork of TypeScript 6.0.3 (D1), tsm skeleton: package.json and package-lock v3 types, `tsm new`, `build`/`run`/`test` arguments (D15). Branch `workspace`.
- LLVM proof build and run; llvm-bindings fork: finalisers plus dispose (D19), Linker use after free, null TargetMachine, shared libLLVM (D20), missing APIs, funclet EH (D10), coroutines (D11), deopt support (D7). Branch `llvm-proof`, fork Pandapip1/llvm-bindings.
- Harness: rename, `EvalUnsupportedError` as xfail, no exclusions (D16), first stderr line in differential runs (D17). Branch `harness`.

## Compiler pipeline, in order

1. IR specs `docs/ir.md` for both IRs (waiting on N9).
2. Value encoding and napi_value representation (waiting on N4, N5).
3. Frontend to high-level IR, IR verifier and text form.
4. High-level passes: type inference, speculation with deopt exits (waiting on N1, N2).
5. Low-level IR: shapes and inline caches (D6), Perceus refcounts with borrow inference and escape analysis (D3), refcount balance checker (D2).
6. LLVM lowering: zero-cost unwinding (D10), coroutines (D11, waiting on N3).
7. Runtime core in TS on `tsnc:intrinsics` (D8): allocator, refcounts, ORC cycle collector (D4), exit heap census, shapes, strings with ropes (D12).
8. Built-ins: ECMA-262 with Annex B, Temporal (waiting on N6), Intl through system ICU via pkg-config, option on the command line and in the `tsm` field (D21).
9. libuv event loop; Node subset: fs, path, process, timers, Buffer.
10. Node-API host: exported napi_*, addon sources to bitcode with LTO (D9).
11. tsnc command line and structured diagnostics (waiting on N7); tsm build, run, test wired to tsnc (waiting on N8).
12. Self-hosting: stages 1 to 3, fixed-point check in CI.

## Later

- Node's own test suite runner for fs, path, process, timers, Buffer.
- Deterministic differential program generator and npm test-suite corpus (D17).
- Structured diagnostics in the test262 negative-test contract once N7 is answered.
- Switch to a build of Pandapip1/TypeScript `ours` when it carries its first patch.
- Profile-guided speculation, if N2 picks B later.
- CI for macOS arm64, Linux x86_64, Linux arm64, Windows x86_64.
- Upstream each llvm-bindings fix (needs user approval to send).
