# Questions pending

Open questions for the user. Each has options, their cost and a recommendation. Nothing in the Open section is decided.

Answered earlier and removed: CS1 to CS12, IG1 to IG5 and EE1 (DESIGN.md D115 to D132).

## Open

### CV1. What sits under the condvar interface on hosted OSes (D226)

D226 puts one condvar interface in the shim on every target. On Linux, macOS, the BSDs and Windows the shim uses libuv today (event-loop decision, D181).

- **A. libuv stays as the backend:** submitting an operation is a libuv request; sleeping is `uv_run(UV_RUN_ONCE)` until a completion callback marks the operation done; the runtime never sees libuv. Cost: libuv's loop and threadpool stay underneath (a loop inside the "no event loop" design, hidden behind the interface); fs operations still run on libuv's threadpool.
- **B. Own backends per OS family** (epoll or io_uring on Linux, kqueue on macOS and the BSDs, IOCP on Windows) behind the interface; libuv goes away. Cost: four backends to write and test; file I/O needs threads or io_uring where the OS has no async file I/O.
- **C. Blocking calls on worker threads,** each completing by signalling a real condition variable the main thread sleeps on. Cost: a thread per in-flight operation or a pool; cross-thread handoff of completions (raw memory only, D185); no threads at all on wasi and bare metal, so a second implementation there anyway.

Recommendation: **A** now (the shim already links libuv through pkg-config, D181), with B as a later replacement behind the same interface if libuv's loop gets in the way.

### CV2. In what order woken completions resume their continuations (D226)

D226 makes the program sleep until a completion wakes it. When several operations are pending, something decides which continuation runs next. EL1's idea (a19cbb8) assumed a compiler-fixed order; D144 chose arrival order.

- **A. Issue order:** a continuation runs when its operation and every operation issued before it have completed. Cost: deterministic given the input (19.5 holds for issued requests), but it can hang where Node finishes (CV3), and a fast reply waits for every slower one issued before it.
- **B. Arrival order:** whichever completion wakes the program first resumes first, as Node does. Cost: no hang, but async runs differ between runs (collection timing, WeakRef, FinalizationRegistry), as 19.5 says today.
- **C. Issue order inside a compiled loop-and-wait, arrival order elsewhere** (D144 as it stood, with the condvar mechanism). Cost: two orders; most real fan-outs read a body after the await, so most code gets arrival order.

Recommendation: **B**, since it is the only option that never hangs a program that Node runs to completion; A only if the user ranks determinism above that, with CV3 answered.

### CV3. The hang EL1 found (D226)

Under issue order (CV2 A) a program can hang where Node finishes: request 1 waits on a peer that answers only after request 2's continuation sends something, and request 2's continuation waits for request 1 to complete first. The compiler cannot rule this out when the peer is outside the process. Only matters if CV2 is A.

- **A. It is the semantics:** documented, and a program that needs another order must await in that order. Cost: a silent hang on valid programs that Node runs; D17's differential tests flag them; a known gap that needs the user's explicit OK (principles 3 and 5).
- **B. Detect it at run time:** when every pending operation is waiting and the oldest has not completed while younger ones have, resume the younger ones anyway (fall back to arrival order). Cost: the order then depends on timing again, only in that case; a repair step after the real mechanism (principle 2).
- **C. Reject at compile time** any fan-out whose continuations issue I/O before every earlier request has completed. Cost: rejects most real fan-outs (a fence, principle 3).

Recommendation: none of A to C is clean; if CV2 is A, **A** with the user's explicit OK, since B is a hidden repair and C a fence. Answering CV2 with B removes the question.

### CV4. Node's phase order under the condvar loop (D142, D226)

Node runs, per loop turn: `process.nextTick` callbacks and promise jobs after each callback, then timers, pending I/O callbacks, poll (I/O completions), `setImmediate` (check), close callbacks. D142 treats Node-fixed orders (same-deadline timers, nextTick before promise jobs) as sequential. Node's own tests check some of these relative orders (for example `setImmediate` against `setTimeout(0)` inside an I/O callback).

- **A. Keep Node's phases as a fixed sequence in each wake-up:** after waking, run expired timers, then completions, then immediates, then close callbacks, draining nextTick and promise jobs after each callback. Cost: the condvar loop carries Node's phase structure; Node's ordering tests pass.
- **B. One queue:** nextTick and promise jobs keep their ECMA-262 and Node order (D142), but timers, completions and immediates run in one order (by CV2's rule, timers by deadline). Cost: Node tests that check phase order fail and count as failures (D16 counts everything); programs that rely on `setImmediate` running after I/O callbacks behave differently.
- **C. Only what D142 fixes:** nextTick before promise jobs and same-deadline timers in creation order; everything else follows CV2. Cost: as B, with fewer guarantees written down.

Recommendation: **A**, so Node's test suite (the correctness requirement on the Node APIs we implement) keeps its expectations.

### CV5. Sources with no end, and timers, under the condvar loop (D226)

EL1's issue-all-then-wait form covers requests that complete once. Servers accepting connections, stdin, signals, child-process events, IPC messages and intervals produce events with no fixed count, and timers complete at a deadline rather than when issued.

- **A. Each source is an operation re-issued after every event:** an accept, a read or a signal wait is issued, completes once, and its continuation issues the next one; timers are operations completing at their deadline, and the sleep's timeout is the earliest deadline. Cost: one completion per event; the order between sources follows CV2.
- **B. Sources are registered once** and deliver events into the loop until closed; only one-shot requests use issue-then-wait. Cost: two kinds of completion in the interface.

Recommendation: **A**: one kind of operation in the interface, and every event still passes through the same wake-up.

### CV6. Does D133's race check change now that tsnc fixes the order? (D133, D142, D226)

docs/condvar.md: under a fixed order (CV2 A), tsnc's own runs never show a race as nondeterminism, but other implementations (Node) order the same program differently, which is what D142's "depends on the implementation" counts.

- **A. Unchanged:** D133 still proves commutativity under every implementation-dependent order; a racing program is a compile error even though tsnc's runs would be stable. Cost: none beyond today's plan.
- **B. Narrow it to the orders tsnc can produce:** with CV2 A that leaves only sources with no end (CV5) and timers. Cost: programs that race under Node compile under tsnc and behave differently from Node (D17 flags them); "proven freedom from races" then means freedom under tsnc only.

Recommendation: **A**, since D133's definition is about implementations, not about tsnc's own scheduler.

### EX1. May some externals be declared as not calling JS? (21.3)

From U1c and the IR agent. 21.3 declares externals as `{ sym; sig; mayThrow }   // napi_* and C++; all effects assumed`, and requires `invoke` exactly for `mayThrow || mayCallJs` callees. "All effects assumed" includes calling JS, so every external needs `invoke`, even a nounwind C function such as a D201 `c` intrinsic row (libuv, ICU, the shim).

- **A. Externals get the same effect fields as `RuntimeFn`** (`mayThrow`, `mayCallJs`, optionally `allocates`/`reads`/`writes`), dropping "all effects assumed"; `callRuntimeNT` becomes `callNT` naming either a runtime function or an external. `invoke` of an external with neither flag set is an L4 `callForm` error. Cost: one op renamed; externals' effects must be declared honestly (napi functions that call JS keep `mayCallJs`).
- **B. Keep externals as "all effects assumed", always `invoke`;** C functions that cannot throw or call JS are declared as `RuntimeFn` entries named by their C symbol. Cost: "runtime function" also covers plain C functions.
- **C. A separate `callExternalNT` op** alongside `callRuntimeNT`, plus A's effect fields. Cost: a near-duplicate op pair.

Recommendation: **A**.

### TP1. Should HIR require a tag proof before an unbox intrinsic? (L5)

From the U1c review. LIR's L5 requires an unbox (`unboxInt32`, `unboxF64`, `unboxBool`, `unboxRef`) to be preceded by a branch on a tag test proving the tag (and kind). HIR has no such rule, so runtime source can call an unbox intrinsic with no proof: it passes the HIR verifier and then fails L5 after lowering (a compiler bug under section 1). Until LW3/HB2 give runtime code a way to branch, unbox rows are a D126 error.

- **A. An H rule mirroring L5:** an unbox intrinsic must be dominated by a branch on the matching tag test, checked in HIR, so the mistake is reported against the runtime source. Cost: the proof analysis exists in both IRs.
- **B. Only L5:** a missing proof is reported after lowering, mapped back to the HIR call's span. Cost: the error surfaces one stage late, through lowering.
- **C. Unbox intrinsics take the tag test themselves** (a checked unbox that branches to a failure path). Cost: a different intrinsic shape; the check costs a branch at every unbox.

Recommendation: **A**, since the user writes HIR-level runtime code and principle 6 says catch it where it is written.

### LB1. How the LLVM bindings proof judges a leak (D19, D105)

From the `llvm-proof` review. The dispose-loop check allows 32 MiB of RSS growth over 5000 iterations, but the node-addon-api leak it was written to catch grew 18.0 MiB, so the check passes with the bug present. With the fix, a longer run steps up about 6 MiB between 5500 and 15500 iterations (allocator warm-up) and is then flat to 30500.

- **A. Bound the growth after warm-up:** run long enough (for example 30500 iterations), and require growth over the second half to stay under a small bound (for example 1 MiB). Cost: a longer proof run.
- **B. Fit a slope over the whole curve** and require it to be near zero. Cost: a statistical threshold to choose.
- **C. Count live LLVM objects** through the binding instead of RSS (no wrappers left after dispose and GC). Cost: needs a counting hook in the binding; RSS no longer measured.

Recommendation: **A**, plus C later when the binding can count.

### GL1. How the TypeScript fork learns a `.js` file's goal (D147, D174, D194)

From the D147 fork review: the fork still derives `.js`/`.cjs`/`.mjs` strictness from TypeScript's `externalModuleIndicator`, which reads `module`, `moduleResolution`, `moduleDetection` and `jsx`. Already settled: `.mjs` is Module, `.cjs` is CommonJS and sloppy, a `.js` file's goal comes from the nearest `package.json` `type` plus Node 26 syntax detection (D174), and `--goal` overrides (D194). tsnc already computes every goal; the open part is how the fork receives it.

- **A. A host-set goal:** a new `goal: "script" | "module" | "commonjs"` on `CreateSourceFileOptions`, stored on the SourceFile and the only input to strictness. With no host value, `.js`/`.jsx` are Script, `.mjs` Module, `.cjs` CommonJS. Cost: plain `tsc` users of the fork get sloppy `.js` unless they pass a goal; a small fork change.
- **A'. Reuse `impliedNodeFormat`** (ESNext means Module). Cost: TypeScript's program overwrites it from `moduleResolution` when the host doesn't set it, so tsconfig still leaks into strictness.
- **B. The fork implements Node's rules itself** (`package.json` `type` through TS's cache, plus syntax detection). Cost: duplicates goal.ts (D174), the two can drift, and Node logic sits in the binder.
- **C. Syntax only** (`isFileProbablyExternalModule`). Cost: wrong for `"type": "module"` files and modules without import/export; violates D174.

Recommendation: **A**: the host already computes the goal, the field matches D194's three values, and nothing in the fork reads tsconfig for strictness.

### LK1. How `link()` finds the linker when the triple spelling differs from the toolchain's (D65, D192)

From the U1h review. clang looks for `<triple>-ld`; with D65's `x86_64-w64-windows-gnu` it misses nix's `x86_64-w64-mingw32-ld` and falls back to the host's ELF ld. The cross test uses the mingw32 spelling to step around it. The wasi cross shell also puts lld on PATH to cover a nixpkgs wrapper gap.

- **A. Always link with lld** (`-fuse-ld=lld`), which handles ELF, COFF/MinGW, Mach-O and wasm: one linker, no prefix lookup, lld a declared toolchain dependency. Cost: a dependency on lld instead of the system ld.
- **B. Probe known aliases** of the normalised triple. Cost: an alias table (a special case).
- **C. An explicit linker field on `Toolchain`,** defaulting to clang's lookup. Cost: windows-gnu still fails unless the user sets it.

Recommendation: **A**; it also makes the wasi lld a real dependency rather than a workaround (otherwise a nixpkgs fork fix plus a backlog item, principle 8).

## Answered

The question texts, options and costs of these are in git history (this file before plan-d134). Each answer is a DESIGN.md record.

| Question | Answer |
| --- | --- |
| IG6. Static cells: the table and the realm's source | D150 |
| ST1. WeakRefs and FinalizationRegistry at the exit sweep | D151 |
| ST2. Realms created at run time | D152 |
| ST3. Which static cells the root walk scans | D146 |
| ST4. How static cells count as roots | D153 |
| ST5. Which image holds the realm | D154 |
| IG7. RC results of `select` and `intrinsic` | D155 |
| IG8. The text form | D156 |
| IG9. An intrinsic's `ref` in HIR | D157 |
| IG10. `for-in` and `empty` | D158 |
| IG11. Resume links on `newArray` and `intrinsic` | D159 |
| IG12. Which HIRₛ blocks start a fresh resume point | D160 |
| IG13. Points-to and the call graph | D161 |
| IG14. Raw-typed arithmetic in L11 | D162 |
| IA1. Ownership of `IntrinsicDef`, `MachineType`, `CellKind` | D163 |
| IA2. `lop` lowering variants | D164 |
| IA3. Intrinsic names | D165 |
| IA4. TS types in the declarations | D166 |
| IA5. References held through raw pointers | D167 |
| IA6. C calls | D168 |
| IA7. Where `liveCells()` is counted | D169 |
| SM1. SMT inside the slice or after it | D134 |
| RT1. A built-in reached before it lands | D135 |
| MOD1. Computed `require` and `import()` | D136 |
| LC1. `liveCells()` under Node | D170 |
| CS13. The RegExp engine | D171 |
| R1. Shape of the race analysis | D138 |
| R2. What counts as observable | D139 |
| R3. The soundness boundary | D140 |
| R4. Declaring an order | D141 (placement superseded by D134) |
| R5. Which orders count as possible | D142 |
| R6. Order-dependent constructs | D143 (definition: docs/ir.md section 25; open parts RC1 to RC3) |
| EL1. Deterministic scheduling instead of an event loop | D144; mechanism superseded by D226 (docs/condvar.md) |
| EE2. Span matching for TypeScript diagnostics | D172 |
| EE3. test262 tests for proposals | D145 |
| EE4. Early errors behind `import()` | D173 |
| EE5. A file's goal | D174 |
| EE6. Sloppy or strict for JS input | D147 |
| EE7. `await` in a class field initializer | D148 |
| EE8. Which Unicode data tsnc uses | D149 (the user may revisit it; see EI1) |
| MAC1. Minimum macOS version | D175 |
| NIX1. The patched LLVM in the flake | D176 |
| NIX2. LLVM targets | D177 |
| MERGE1. Merging `ir` before H18 and H19 | D137 |
| LK1. Who owns `main` | D178 |
| LK2. How the shim is built | D179 |
| LK3. The link-only test after U1e | D180 |
| LK4. Finding libuv | D181 |
| ST6. The remembered set: membership and removal | D183 |
| ST7. D150's `tsnc_staticroots` section beside D146's remembered set | D184 |
| RC1. What "handles both outcomes" requires (D143) | D186 |
| RC2. Which constructs D143's exception covers | D187 |
| RC3. The losing activities' later effects | D188 |
| EL2. In a compiled loop-and-wait, when completions become heap cells | D185 |
| EI1. Identifier and RegExp Unicode data when Intl is turned off | D182 |
| WIN1. Minimum Windows version for the shim's page mapping | D189 |
| WIN2. C runtime for the windows-gnu target | D190 |
| TGT1. wasi and bare-metal targets | D191 |
| XC1. How tsnc builds for a target other than the host | D192 |
| PG1. Unmapping a run that is already unmapped | D193 |
| EE9. How tsnc compiles a Script-goal file | D194 |
| IA8. Who owns the template LOp type and the op-variant enums (D163, D164) | D195 (docs/package-cycles.md; open parts CY1 to CY3) |
| IA9. Which conversion turns an `i64` into a `raw` pointer and back | D196 |
| IA10. How `i1` reads under "integers signed" (D166) | D197 |
| IA11. The TS value of a `js` operand in the Node build | D198 |
| IA12. `loadRef` and `storeRef` against one-op templates (D164, D167) and L16 | D199 |
| IA13. Which `ref` rows exist, and the TS spelling of `cell` (D157) | D200 |
| IA14. C rows: names, `size_t` and functions that do not return | D201 |
| EE10. How the early-error pass reaches ICU | D203 |
| RW1. How runtime code reaches a cell's header words (rcword) from a `ref` | D204 |
| CY1. How the bootstrap (`tsc -b`) builds a cycle of packages (D195) | D205 |
| CY2. How tsm builds a cycle of packages (D195) | D206 |
| CY3. What a cycle produces | D207 |
| RC4. What D186's explicit branch requires at a loser's point (D188) | D208 |
| PG2. Detecting an unmap of part of a run (D189, D193) | D209 |
| SH1. How "no partial unmap anywhere" (D189) is enforced | D210 (settled by D209) |
| LW1. The runtime ABI table's form (D122) | D211 |
| LW2. Generic entry to direct entry under D97 tail calls (D61) | D212 |
| LW3. Branching on a JS boolean in LIR | D213 |
| LW4. A function's code address in LIR (closures, 9.4) | D214 |
| MG2. Two open parts of 13.6's internal symbol grammar | D215 |
| SC1. Holes in static arrays (D150) | D216 |
| HB1. Machine constants and JS-to-machine conversions in runtime source | D217 |
| HB2. Branching on an `i1` in runtime code | D218 |
| HB3. Machine-typed function parameters and results in intrinsic modules | D219 |
| HB4. Self- and mutually recursive function declarations under flat closures (D52) | D220 |
| HB5. Which goal the U1 e2e programs compile under | D221 |
| SL1. Where script-level `let`/`const`/`class` bindings live | D222 |
| NM1. What `SourceFile.path` holds, and what the top-level function is named | D223 |
| HT1. Type hints for `{}`, `Object` and primitive-compatible interfaces (7.3) | D224 |
| PM1. A hand-written persistent map, or a package | D225 |
| LIB1. The I/O loop on wasi and bare metal (extends BM1) | D226 |
| BM1. libuv on bare metal (D191) | D226 |
| LB2. libuv on wasi (D191) | D226 |
