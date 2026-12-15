# Questions pending

Open questions for the user. Each has options, their cost and a recommendation. Nothing in the Open section is decided.

Answered earlier and removed: CS1 to CS12, IG1 to IG5 and EE1 (DESIGN.md D115 to D132).

## Open

### LE1a. Visibility of exported symbols in LLVM (13.6, D154)

- **A. Default visibility.** Cost: exported symbols can be preempted on ELF unless protected.
- **B. Hidden.** Cost: libraries cannot import the executable's realm and runtime symbols, which D154 requires.

Recommendation: **A**, because D154 libraries import the executable's realm symbols.

### FA2. Flat string layouts (D12, D244)

- **A. `length i32` plus an `i8` (Latin-1) or `i16` (UTF-16) tail;** no hash until U3 needs one. Cost: strings are limited to 2^31 - 1 code units, while the spec allows up to 2^53 - 1 (engines limit far lower in practice).
- **B. A plus `hash i32`.** Cost: four bytes per string before anything uses them.
- **C. `length i64`.** Cost: four more bytes per string for lengths no engine reaches.

Recommendation: **A**, noting the spec's 2^53 - 1 limit.

### FA3. Tails whose elements are RC types (D244, L16)

D244 adds `loadElem` and `storeElem` for variable tails. Array and slot-array tails hold `value` elements, which L16 requires to go through barriered stores.

- **A. A separate barriered pair** `loadElemRc` / `storeElemRc`. Cost: two more ops.
- **B. One pair, barriered by element type,** with L16 listing `storeElem` among the barriered stores. Cost: the op's lowering depends on the tail's element type.
- **C. Machine-typed tails only until U6** (arrays). Cost: slot arrays (U3) and arrays wait.

Recommendation: **B**.

### RS2. Initialisers of module machine `let` (D242)

D242 makes a module-level machine-typed `let` a static data word in the image.

- **A. Only machine constants** (`machineInt`, float constants) as initialisers; anything else is an error. Cost: runtime state that needs a computed start value is set by an init function.
- **B. Zeroed in the image, with the initialiser run at module start.** Cost: module start-up code in the runtime, and an ordering question between modules.
- **C. No initialiser at all; always zero.** Cost: every non-zero start value needs code.

Recommendation: **A**.

### RS3. Module machine `const` (D242)

- **A. Inlined as `machineInt` at each use,** with no storage. Cost: none; a constant has no address.
- **B. A read-only static word.** Cost: a load per use for a value known at compile time.
- **C. Constants only through functions.** Cost: a call per use.

Recommendation: **A**.

### RS4. Static word types (D242)

`ref` and `js` are excluded either way: a static word holding a counted reference would be a heap reference outside the barrier (24.2).

- **A. `i1` to `i64`, `f32`, `f64` and `ptr`.** Cost: per-type load and store lowering.
- **B. `i64` and `ptr` only.** Cost: smaller values are widened and narrowed by hand in runtime source.

Recommendation: **A**.

### ND1. Do spec-fixed incidental orders count as non-deterministic? (D246)

ECMA-262 fixes ordinary-object key order (integer keys ascending, then insertion order) and Map and Set order (insertion). A program whose output depends on them is deterministic on every engine, but its result can change when an unrelated edit changes insertion order. The user's example, "iterating across an object's keys in a non-commutative way", reads either way.

- **A. No:** only orders the spec leaves to the implementation or environment count, as D142 says for D133. Cost: a result that depends on insertion order passes, even when that order is accidental.
- **B. Yes:** any result that depends on an iteration order (even a spec-fixed one) is flagged unless the use is commutative (proven by the solver). Cost: many correct programs are flagged (`JSON.stringify` of an object, printing `Object.keys`), and tsnc's own source would need changes to pass.
- **C. Only key order of ordinary objects is flagged;** Map and Set order is treated as intended. Cost: a distinction the spec does not make.

Recommendation: **A**, matching D142; the coordinator is asking the user now.

### ND2. Clock and randomness (D246)

`Math.random`, `Date.now`, `new Date()` and `performance.now` return values from the environment.

- **A. Flag every use.** Cost: every timestamp and random value is flagged, including logging and timing code.
- **B. Flag only where the value reaches output or a decision** (a branch, a key, stored state), as data-flow from the source. Cost: the analysis tracks these values; logging a timestamp is still output and is flagged.
- **C. Treat them as explicit inputs** of the program, like stdin: never flagged. Cost: the check says nothing about them.

Recommendation: **B**.

### ND3. Sort comparators (D246)

`Array.prototype.sort` with a comparator that is not a consistent total order gives an implementation-defined order.

- **A. Prove the comparator consistent** (the solver shows it is a total preorder over the values it can see); flag when the proof fails or is unknown (D82). Cost: solver work per comparator; common comparators (`(a, b) => a - b` on numbers, string comparisons) prove easily.
- **B. Flag only comparators proven inconsistent.** Cost: unknown comparators pass, which is not sound.
- **C. Flag every `sort` with a comparator that is not one of a list of known shapes.** Cost: a list of patterns (principle 1).

Recommendation: **A**.

### ND4. Locale-dependent behaviour (D246)

`Intl`, `localeCompare` and `toLocaleString` depend on the locale and the ICU version (D182, D203).

- **A. Non-deterministic:** flagged wherever the result reaches output or a decision (as ND2 B). Cost: every locale-aware formatting is flagged, including TypeScript's own `Intl.Collator` use in the self-host set.
- **B. Deterministic given the locale as an explicit input** (the locale is part of the program's input, like stdin). Cost: results still differ across ICU versions (D182), which the check then ignores.
- **C. Deterministic given the locale and the ICU version** (both inputs). Cost: as B, with the ICU version named as an input.

Recommendation: **C**, consistent with D182's recorded host dependence.

### ND5. `for-in` over an object changed during the loop (D246)

- **A. Statically, from effects:** flag a `for-in` whose body (or anything it calls) may add or delete properties of the enumerated object, by points-to (D161); a proven-absent mutation passes. Cost: imprecise points-to flags some loops that never mutate.
- **B. A compile error whenever the absence of mutation is not proven.** Cost: the same check as A, stated as an error rather than a flag (see ND7).
- **C. Fix the order in tsnc** (added properties never visited), and treat it as deterministic. Cost: deterministic in tsnc but different from other engines, which R5 counts as implementation-dependent.

Recommendation: **A**.

### ND6. Implementation-defined results tsnc fixes (D246, D142)

`Date.parse` for non-ISO strings, `Error.prototype.stack`, built-in `Function.prototype.toString` and some number formatting are implementation-defined: tsnc gives one answer, other engines give others.

- **A. Flag them where they reach output or a decision,** since they depend on the implementation (R5's rule). Cost: stack traces in logs and `Date.parse` of common non-ISO formats are flagged.
- **B. Deterministic,** because tsnc's answer is fixed. Cost: programs that behave differently under Node pass the check.

Recommendation: **A**, following D142's "depends on the implementation".

### ND7. What "flag" means for D246

D133 makes an unproven race a compile error. D246 says "flag".

- **A. A compile error,** as D133, with a diagnostic naming the source and where it reaches output. Cost: tsnc's own source and npm dependencies must pass; programs that log timestamps fail to compile unless ND2 exempts them.
- **B. A warning** (D70's level for type errors), fatal only when the project asks. Cost: non-determinism can ship unnoticed.
- **C. An error by default, with a per-site acknowledgement** in the source (a comment or a call that marks the use as intended). Cost: an escape hatch, which D141 ruled out for races.

Recommendation: **A**, a compile error as D133. D246 extends D133, whose words were "If we can't prove no races, compile error"; a warning would undercut that.

### CVI. The shim's C interface for the condvar loop (D226, D231, D235)

D226 puts one condvar interface in the shim, implemented with libc on POSIX (D231) and, per CV7, possibly IOCP on Windows. Its C shape is not decided.

- **A. Readiness:** `watch(fd, events)`, `timer(deadline)`, `cancel(token)`, `wait()` returning ready tokens; the runtime does the reads and writes. Recommended by U1h: it keeps the shim OS glue only (D210). Cost: regular files are always ready under `poll`, so file I/O rests on CV8's answer; readiness does not map onto IOCP, which reports completions.
- **A'. As A, but `wait(timeout_ns)` takes the timeout directly** and there are no timer tokens; the runtime keeps its own timer heap. Cost: as A, with timers moved into runtime code.
- **B. Operations:** `read`, `write`, `accept`, `connect`, `timer`, `child`, each issued with its buffer or arguments, then `wait()` returning completions. Cost: the shim does the I/O calls and holds buffers in raw memory (D185); it matches D235's wording (one-shot operations, re-issued) and IOCP's completion model directly.

The lead leans toward B; U1h recommends A. Recommendation left to the user between **A** (shim stays thinner) and **B** (one model on every OS, including IOCP).

### NIX3. Linking executables for the host on NixOS

On NixOS there is no global `/usr/lib` or `/lib`: the C runtime, crt files and libraries live in the nix store, and the system `c++` driver finds them only through nix's wrapper environment. tsnc's link step (U1h, D118) must find them the same way on NixOS and elsewhere.

- **A. One mechanism: a nix host sysroot.** The flake provides the host toolchain's sysroot (libc, crt, compiler runtime) as a path, and `link()` uses it exactly as it uses a cross sysroot (D192), on NixOS and on other hosts alike. Cost: the flake carries a host sysroot; links outside the dev shell need the path passed in.
- **B. Rely on nix's cc-wrapper environment** (`NIX_CFLAGS_COMPILE`, `NIX_LDFLAGS`) when running inside `nix develop`. Cost: links work only inside the dev shell, and the environment is implicit.
- **C. Detect NixOS and add its paths.** Cost: a platform branch in shared code (principle 7) and a special case for one distribution.

Recommendation: **A**.

### XR1. Tuple elements that are RC types: 5.1 against L15

5.1 says a `tuple`'s elements "are unowned, never tuples" (D48), so a tuple cannot carry a counted reference. L15's list of producers of RC types includes "`extract` of an RC element", which presumes one can. The two rules contradict each other.

- **A. Follow 5.1:** tuple elements are never RC types; L15 drops "`extract` of an RC element", and the verifier rejects a tuple type with a `value` or `ref` element. Cost: a future multi-result op that returns a reference must return it some other way (a second result through a block parameter, or a separate op).
- **B. Follow L15:** tuple elements may be RC types, with ownership rules for `extract` (owned once, the tuple consumed) added to 10.3 and 10.4. Cost: ownership through tuples in Perceus and the balance rule, for no op that needs it today (`iarithOvf` returns integers only).

Recommendation: **A**.

### PT1. The page table's data model (D121, D209)

From U1f (`u1f-pages`). The runtime's page table checks every unmap (D209) and owns which page runs are mapped.

- **A. An open-addressing hash** from page address to run. Cost: a second structure for the per-page side tables of 19.x.
- **B. A sorted array** of runs. Cost: lookups by binary search, inserts move entries.
- **C. A radix page map** that also holds the 19.x per-page side tables (heap counts, trace states) and serves RW2's `cellPage`. Cost: the largest structure of the three, but the only one that serves all three uses.

Recommendation: **C**.

### PT2. The shim's error contract for page mapping

- **A. NULL or `-errno`,** as today. Cost: errno values differ per OS, so callers see OS-specific numbers.
- **B. A `TSM_OK` / `TSM_ERROR_NOT_MAPPED` / `TSM_ERROR_OS` enum.** Cost: OS detail is lost unless logged.
- **C. `void` unmap that aborts on failure.** Cost: no recovery is possible.

Recommendation: **B**, one contract on every OS (principle 7).

### PT3. D193's OS query against D209's page table

D193 detects an unmap of an unmapped run by asking the OS first; D209 has the runtime's page table check every unmap before calling the shim.

- **A. Both checks.** Cost: a system call per unmap that D209 already makes redundant.
- **B. D209 replaces the OS query;** the shim no longer queries. Cost: callers outside the runtime are unchecked (there are none).
- **C. The OS query as a debug-only assertion.** Cost: a build switch (principle 4).

Recommendation: **B**.

### PT4. Keeping `tsm_pages_map` and `tsm_pages_unmap` to the page table

Only the page table should call the shim's mapping functions, or D209's check can be bypassed.

- **A. A `restrictedTo` field on `c` rows,** naming the modules allowed to call them, checked in HIR. Cost: one field and one check.
- **B. An import lint.** Cost: a separate tool, and a lint can be skipped.
- **C. No intrinsic rows for them;** only a private function in the page table calls the shim. Cost: the page table needs its own C-call path outside the rows.

Recommendation: **A**.

### PC1. How far drop-reuse reaches (10.3, "on the same path")

From U1d. 10.3 turns a `release` of a unique cell followed, "on the same path", by an `alloc` of the same layout into `releaseReuse` plus `allocReuse`.

- **A. Within one block for U1;** path-wide reuse comes with U8's optimising passes. Cost: fewer reuses until U8.
- **B. Path-wide now:** the reuse token flows through block parameters along a path. Cost: more Perceus machinery in U1, and tokens in block signatures.

Recommendation: **A**.

### PC2. Where copies for edge arguments go (10.3, 10.4)

From U1d. When a value passed as an edge argument is still needed elsewhere, Perceus must retain a copy for the edge.

- **A. Retain in the predecessor,** before the branch. Cost: on the edge not taken, the copy is retained and then released.
- **B. An edge block** that holds the retain for that edge only. Cost: one more block per such edge.

Recommendation: **A**.

### HT2. The object hint for interface and class types until U3 (7.3, 4.1)

From U1b. 7.3 maps interface and class types to `obj: shapes [predicted]`, but shape prediction is U3's, and 4.1 requires `shapes` to have at least one entry.

- **A. `obj: anyObject` until U3,** plus 4.1's `array` and `callable` facts where the TS type says so, with a line added to 7.3. Cost: no shape fast path until U3.
- **B. Allow `shapes: []`.** Cost: breaks 4.1's non-empty rule, which the verifier checks.
- **C. No hint for these types until U3.** Cost: loses the "is an object" fact that later passes could use.
- **D. `anyObject` for arrays and functions too,** without 4.1's `array` and `callable` facts. Cost: drops facts the checker does know.

Recommendation: **A**.

### RA2. How runtime rows express per-parameter ownership (D211, D61)

From U1c. D211 writes runtime ABI rows in the intrinsics vocabulary (`MachineOrJs`), which has no ownership mark. Most runtime parameters are borrowed, but `rt_call`'s `rest` is owned (D61, 9.3).

- **A. An owned/borrowed mark on `MachineOrJs` parameters.** Cost: the intrinsics vocabulary grows a field that intrinsic rows mostly leave at its default.
- **B. A separate ownership list beside each runtime row.** Cost: a second list per row kept in step with the parameters.
- **C. Every runtime parameter borrowed;** the runtime retains what it keeps. Cost: breaks D61's owned `rest`, and adds a retain inside the runtime where the caller already owns the value.

Recommendation: **A**.

### RA2b. What U1c does if RA2 is not answered soon

- **A. Hold the U1c landing** until RA2 is answered. Cost: U1c's follow-ups wait.
- **B. Make `call` a D126 error** until then. Cost: a regression of a working construct; needs the user's explicit OK.
- **C. Keep the pre-D211 `rt_call` row** until RA2. Cost: one row outside D211's vocabulary for a while.

Recommendation: **A**.

### TC3. How JS-to-JS tail calls keep D97 under TC2 (D239)

From U1c. The generic entry takes `this`, `newTarget` and `a0` to `a3` borrowed (9.3, D61). Under TC2 (D239) a tail call may pass to a borrowed parameter only one of the caller's own borrowed parameters, passed through. So `return f(n - 1)` cannot be `musttail` (its argument is a new owned value), and neither can a plain call whose `this` and `newTarget` are a fresh `undefined`. Lowering these as "invoke, then return" would be a fallback, which D97 forbids.

- **A. The generic convention takes `this`, `newTarget` and `a0` to `a3` owned,** and the callee releases them. Cost: every call through a closure transfers ownership (a retain where the caller keeps the value); the callee's releases move into the generic entry.
- **B. A second generic entry with owned parameters,** used only as the target of tail calls. Cost: a third JS entry per function, and closures carry two code pointers.
- **C. Accept calls that are not proper tail calls** where TC2 forbids `musttail`. Cost: unbounded tail recursion fails (D97); a fence that needs the user's explicit OK.

Recommendation: **A**.

### RC5. The type of the rcword in D204

D204 says `storeRcword(ref, raw)`. U1f built `loadRcword(ref): i64` and `storeRcword(ref, i64)`, because the rcword is an integer bit field (count, site id, flags; 3.2) and `raw` is an address.

- **A. Correct D204 to `i64`.** Cost: a change to the recorded decision's wording.
- **B. Keep `raw`.** Cost: the rcword's bit operations need a conversion from `raw` to an integer at every use (D196's `ptrToInt`), on a word that is not an address.

Recommendation: **A**.

### EG1. When the e2e suite joins the merge gate (D202)

The merge gate runs `npm test`. U1i's e2e programs fail until every stage exists (today 0 of 6 run natively; 6 of 6 under Node).

- **A. Join the gate now.** Cost: nothing lands until the whole pipeline works.
- **B. Keep it out of the gate,** record its pass counts in STATUS.md at each landing, and add it to the gate once every stage exists. Cost: regressions in the e2e counts are visible but not blocking until then.
- **C. Gate on no regression in the per-stage counts.** Cost: a stored baseline of expected failures, close to a known-failure list (principle 3).

Recommendation: **B**.

### EM1. CLI names for the stage outputs

The U1i e2e runner asks tsnc for each stage's output with `--emit=hir`, `--emit=lir` and `--emit=perceus`, so a failure can name its stage.

- **A. Keep those names** as tsnc's `--emit` values (rustc-style flags, D33). Cost: three emit kinds to keep stable for tools.
- **B. No emit flags for stages:** the failing stage comes from a field on the JSON diagnostic (D33). Cost: the runner cannot ask for an intermediate output when nothing failed.

Recommendation: **A**.

### WA1. wasm32 cannot follow D63 and D97 as written (llc 23.1.5)

From U1e. x86_64 Linux, aarch64 Linux and windows-gnu are fine. On wasm32:
- `addrspace(1)` is wasm's global-variable address space ("unlowerable store to the wasm_var address space").
- With another address-space number and `p:64` in the datalayout, the wasm backend still lowers the pointer to i32, so `value` is not 64-bit (D31).
- wasm rejects `tailcc`, and `ccc` with `musttail` needs matching prototypes, so D212 and D238's generic-to-direct tail calls fail.

- **A. LLVM fork work (the D113 pattern):** 64-bit pointers in a tsnc address space on wasm, and `tailcc` on wasm. Cost: backend work in the fork, upstreamable.
- **B. `value` and `ref` are i64 everywhere,** with `inttoptr` at each access. Cost: drops D63's pointer typing (and with it the frame-map tracking of D29, which keys on the address space); wasm tail calls are still blocked.
- **C. Keep D63 with an address-space number no backend in tsnc's target set uses;** wasm waits on A. Cost: wasm is not usable until the fork work lands.

Recommendation: **C plus A**.

### AB1. Where a cell's allocation-site id comes from (D88)

D88 packs a 24-bit allocation-site id into the rcword; nothing says where emission gets it.

- **A. A `site` field on LIR `alloc`, `allocVar` and `allocReuse`** (a module `AllocSiteId`), passed to `rt_alloc` as an `i32`. Cost: one field on three ops and a module table of sites.
- **B. Derive it from the shape.** Cost: wrong; one shape has many allocation sites, and 19.4 maps each site's fields to heap locations.

Recommendation: **A**.

### AB2. Allocation rows in the runtime ABI (D122, D211)

- **A.** `rt_alloc(bytes i64, shape ptr, site i32) -> ref owned` sets the rcword to count 1 plus the site; `rt_allocVar` has the same signature, with emission computing the bytes. `releaseReuse` becomes an inline uniqueness test plus `rt_releaseReuse(ref owned, bytes i64) -> ptr`, which returns null when the cell is not unique. Cost: emission computes sizes from layouts at compile time.
- **B. Pass a `LayoutId`;** the runtime reads the layout table at run time. Cost: an image table and a lookup on every allocation.

Recommendation: **A**.

### AB3. Barrier rows (19.3, always-on half)

- **A. One `rt_barrier(old js, new js)`;** emission skips the call when both values are statically non-cells. The marking halves sit inside it and are off in U1. Cost: a call per store of a possible cell.
- **B. `rt_heapCountAdd` and `rt_heapCountSub`,** two calls per `storeField`. Cost: twice the calls; the marking halves need a third place.

Recommendation: **A**.

### AB4. The shape cell's byte layout and CellKind numbering (6.1, D122)

A data model, so the user's decision. The shape is a cell (3.2) read by generated code and by the runtime.

- **A (proposed).** The kind number is the index in `CELL_KINDS`, stored as `i8`. The shape body, in order: `kind i8`, `flags i8` (acyclic, extensible, dictionary), `inlineSlots u16`, cell size `u32`, `proto` (value), `props` and `transitions` (ref), and the trace layout as a raw pointer to a static word list. It lives in the runtime layout table (D122); how runtime source reaches it is FA1. Cost: kind numbers change whenever `CELL_KINDS` is reordered, so the list is append-only.
- **B. Explicit kind numbers** assigned in the layout table instead of list positions. Cost: a number column kept by hand; reordering the list is then free.
- **C. The trace layout inline in the shape** (a trailing word list instead of a pointer). Cost: shapes vary in size, so shape cells need a tail (`allocVar`); one less indirection when the collector scans a cell.
- **D. Separate cells for props and transitions per shape** (as proposed) **or one combined table** keyed by property. Cost of combining: lookups and transitions share one structure, which the weak transition entries (D79) complicate.

Recommendation: **A**.

### AB5. Count-overflow rows (D109)

D109 moves the excess of a saturated 36-bit count into a side table keyed by the cell; decrements drain it first.

- **A (proposed).** `rt_rcOverflowInc(ref)` and `rt_rcOverflowDec(ref) -> i1` (true when the count reaches zero), called by the inline retain and release paths when the count field is saturated. Cost: one test of the saturated value in each fast path.
- **B. One `rt_rcSlow(ref, delta i32) -> i1`** covering overflow, underflow to zero and the static bit. Cost: one row, but a switch inside on every slow call.
- **C. Overflow handled inside `rt_retainSlow`/`rt_releaseSlow`,** the general slow paths the fast path already calls. Cost: no dedicated rows; the general slow paths test for saturation themselves.

Recommendation: **A**.

### GL1a. Who does Node's ESM syntax detection for a `.js` file with no package `type`? (D174, D230)

From the TypeScript fork agent. D230 has the fork read the nearest `package.json` `type`; D174 adds Node 26's syntax detection when there is none.

- **a. The fork does it,** and tsnc's `hasModuleSyntax` is deleted. Cost: Node's detection rules live in the fork's binder.
- **b. Nobody:** no `type` means CommonJS. Cost: breaks D174.
- **c. tsnc detects and tells the fork.** Cost: the goal logic lives in two places.

Recommendation: **a**.

### GL1b. How `--goal` reaches the fork (D194, D230)

- **a. A new host-set `goal: "script" | "module" | "commonjs"` on `CreateSourceFileOptions`,** which wins over `package.json` and detection. Cost: a small fork API addition.
- **b. Keep overriding `externalModuleIndicator`.** Cost: it cannot tell Script from CommonJS.
- **c. Fake a `package.json` `type`.** Cost: cannot express Script; a hidden workaround (principle 2).

Recommendation: **a**.

### GL1c. Does tsnc's goal.ts stay? (D174, D230)

- **a. The fork is the single source:** `file.goal` is read by the binder's strictness, by emit and by tsnc. Cost: tsnc depends on a fork field.
- **b. Both compute the goal, and a test checks they agree.** Cost: two implementations kept in step.
- **c. goal.ts calls an exported `ts.getSourceFileGoal`.** Cost: a wrapper with no logic of its own.

Recommendation: **a**.

### CV7. How Windows implements the condvar interface (D226, D231)

D231 says plain libc under the interface on hosted OSes. On Windows the C runtime (msvcrt for windows-gnu, D190; the MSVC runtime for windows-msvc, D65) has no `poll`, and its file, pipe and console handles cannot be waited on through libc; Winsock's `WSAPoll` covers sockets only. libc alone cannot implement the interface there (docs/condvar.md).

- **A. I/O completion ports** (`CreateIoCompletionPort`, overlapped `ReadFile`/`WriteFile`/`WSARecv`, `GetQueuedCompletionStatusEx` as the sleep with the earliest timer as its timeout). Cost: Win32 calls, not libc; but it is Windows' own completion model, which matches "issue, then sleep until a completion" exactly, and it covers files, pipes and sockets alike.
- **B. `WaitForMultipleObjects` over event handles** of overlapped operations. Cost: at most 64 handles per wait, so many pending operations need several waits or threads.
- **C. `WSAPoll` for sockets, and blocking calls for files, pipes and the console** (as CV8 does for regular files on POSIX). Cost: pipes and the console block the whole program; child-process pipes can deadlock against the child.
- **D. Async I/O unsupported on Windows** until a Win32 layer is approved. Cost: a fence (principle 3) on one of the first-tested targets.

Recommendation: **A**, as the Windows implementation behind the same interface (principle 7: one abstraction, one implementation per platform).

### CV8. libc calls that block (D231)

Under libc, `poll` reports regular files always ready, and `getaddrinfo` has no nonblocking form. Node runs both on libuv's threadpool, so they never stall the program.

- **A. Call them at issue time, blocking:** the operation completes before control returns. Cost: a slow disk, a network file system or a slow DNS server stalls the whole program for that call; results are the same, only timing differs from Node.
- **B. A small pool of helper threads (pthreads, part of libc)** that runs blocking calls and wakes the sleep through the self-pipe. Cost: threads in the shim, a cross-thread handoff of completions (raw memory only, D185), and no threads on wasi or bare metal, so a second path there.
- **C. `io_uring` on Linux** for files, A elsewhere. Cost: a Linux-only path beside libc (principle 7), and not libc.

Recommendation: **A**, which is what "libc" gives; B if real programs stall.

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
| EX1. May some externals be declared as not calling JS? (21.3) | D227 |
| TP1. Should HIR require a tag proof before an unbox intrinsic? (L5) | D228 |
| LB1. How the LLVM bindings proof judges a leak (D19, D105) | D229 |
| GL1. How the TypeScript fork learns a `.js` file's goal (D147, D174, D194) | D230 (fit with D174 and D194 still being settled) |
| LK1. How `link()` finds the linker when the triple spelling differs from the toolchain's (D65, D192) | D237 |
| CV1. What sits under the condvar interface on hosted OSes (D226) | D231 |
| CV2. In what order woken completions resume their continuations (D226) | D232 |
| CV3. The hang EL1 found (D226) | D233 (not needed) |
| CV4. Node's phase order under the condvar loop (D142, D226) | D234 |
| CV5. Sources with no end, and timers, under the condvar loop (D226) | D235 |
| CV6. Does D133's race check change now that tsnc fixes the order? (D133, D142, D226) | D236 |
| TC1. The generic entry's link to its direct entry | D238 |
| TC2. Borrowed arguments at tail calls | D239 |
| MS1. Machine signatures in HIR (D219) | D240 |
| NC1. A nested direct-only function that captures (fence, MS1) | D241 |
| RS1. Where runtime machine state lives | D242 |
| RW2. Cell identity and page (D204) | D243 |
| FA1. Cell body and tail access, and allocation | D244 |
| NB1. Running runtime source under Node for tests (14.1, D198) | D245 |
