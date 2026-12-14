# Questions pending

Open questions for the user. Each has options, their cost and a recommendation. Nothing here is decided.

Answered and removed: CS1 to CS12, IG1 to IG5 and EE1 (DESIGN.md D115 to D132).

## IR

### IG6. Static cells: the table, and how the realm gets into the image (reworked for D120)

`staticCell { sym }` (5.3) names a cell in the image, but `LModule` (21.1, and `lir.ts` at f3cd651) has no table saying what each symbol holds, so LLVM emission has nothing to emit. D120 puts the whole realm in the image as static cells, and section 24 of docs/ir.md now gives the rule for references from static cells to heap cells (they are heap edges, filtered by FR; static cells are roots of the full trace; the exit sweep clears them). That replaces the earlier recommendation that static cells point only at other static cells; it still holds in the image as built, since heap references appear only through run-time stores. Three things are open: the table's form, where the realm's contents come from, and how the runtime finds the mutable static cells for the root walk.

Table form:
- **A. One typed table.** `LModule.staticCells: StaticCell[]`, indexed by a new `StaticCellId`; `staticCell` takes `cell: StaticCellId`, and the symbol is derived at emission. `StaticCell` is a sum: `string`, `shape`, `templateObject`, `object` (shape plus initial slot values, each an immediate or a `StaticCellId`), `function` (shape, the runtime function it runs, initial slots), `array`. Cost: a new id type and a change to the op in 5.3.
- **B. Keyed by symbol.** `staticCell` keeps `sym`; the table maps symbols to contents. Cost: two names for one cell, checked to agree; a string inside the IR.

Where the realm's contents come from:
- **C. A declarative realm table in `packages/runtime`** (typed TS, like D122's tables): each built-in object with its prototype, properties, attributes and the runtime function behind each built-in function. The compiler turns it into `StaticCell`s. Cost: the realm is described twice in spirit (the table and the code behind each function), and the table must follow ECMA-262's property lists exactly; a test compares it with the spec's property tables.
- **D. A snapshot:** the runtime's realm-building code runs at compile time on the simulated heap (section 14.1), and the resulting cells are written into the image. Cost: the compiler runs runtime code; the simulated heap must match the real layouts bit for bit; the snapshot is only as deterministic as that run.

Finding mutable static cells:
- **E. A run-time section** `tsnc_staticroots` (C-identifier name, found as in section 13.5) listing the address of every mutable static cell in image order; the root walk scans it in order. Cost: one more section per image.
- **F. All mutable static cells contiguous** in one writable section, walked cell by cell using each cell's shape for its size. Cost: section placement must keep them together; walking needs every static cell's size from its shape.

Recommendation: **A, C and E**.

### ST1. WeakRefs and FinalizationRegistry at the exit sweep

Section 24.4: the exit sweep frees every heap cell held only by the realm. Section 19.2 clears WeakRefs to freed cells and queues FinalizationRegistry jobs at the end of every sweep. Node does not run FinalizationRegistry callbacks when the process exits.

- **A. Clear WeakRefs, drop the jobs** at the exit sweep, as Node behaves. Cost: none visible; registered cleanups never run at exit.
- **B. Run the queued jobs, then collect again** until nothing new is queued. Cost: code runs after the program's end, unlike Node, and may allocate; the exit may loop.

Recommendation: **A**.

### ST2. Realms created at run time

D120 puts the realm in the image. `$262.createRealm()` (test262) and ShadowRealm need new realms while the program runs.

- **A. Clone the image's realm** into heap cells when a realm is created: same contents, ordinary counted cells, freed like any data. Cost: a deep copy of the realm per created realm; two representations of realm objects (static and heap) that all built-in code must handle, which it already must, since user code stores heap objects next to built-ins.
- **B. Build it from the same declarative table** (IG6 C) at run time. Cost: a second path that turns the table into cells, beside the compiler's.

Recommendation: **A**.

### IG7. L15 rejects RC results from `select` and `intrinsic`

L15 (5.7) lists the only producers of RC types; `select` is not listed, and `intrinsic` is covered only if "call results" includes it. Section 21.11 does not mention either. At f3cd651, `verifyLir.ts` takes the list literally (`RC_PRODUCERS` has neither `select` nor `intrinsic`), so both are L15 errors. But `balance.ts` at the same commit gives `select` an `alias` result (borrows both operands) and every `intrinsic` result `owned`. The verifier and the balance check disagree, and the doc settles neither.

`select`:
- **A. Allowed; the result is a borrow of both operands,** valid while both are owned or valid borrows; Perceus keeps both operands alive until the result's last use, and a consuming use gets a `retain`. Cost: a borrow with two sources in 10.3 and 10.4.
- **B. Forbidden on RC types** (L4): lowering writes a branch with an owned block parameter instead, and LLVM turns it back into a `select` after retains and releases fold. Cost: more blocks in LIR.

`intrinsic`:
- **C. Never an RC result in LIR.** An intrinsic whose result is `js` or `ref` lowers, at HIR to LIR, to the LIR op or runtime call that produces it (`loadRaw` then `retain` for a reference held through a raw pointer, section 14.1; `callRuntimeNT`/`invoke` for runtime lowerings), so L15 stays exact and no op turns a raw word into a reference. Cost: such intrinsics need a `lop` or `runtime` lowering, never `llvm`.
- **D. Allowed, with a declared convention:** `IntrinsicDef.result` gains `conv: "owned" | "borrowed"`, L15 lists `intrinsic`, and L15's "no op turns a `raw` or integer into a `ref` or `value`" gets an exception for intrinsics (only in intrinsic modules, L11). Cost: an exception to the rule that makes interior pointers impossible (D104).

Recommendation: **B** and **C**. Both keep L15's list exact and need no new ownership kinds; the branch's `alias` and `owned` cases in `balance.ts` go away.


### IG8. The text form in the code differs from sections 4.9 and 5.8

At f3cd651 the printer and parser are generated from one schema per op: every field prints by name in type-definition order, for example `%5 = binary o="<" a=%3 b=%4 hint=js(prims={boolean} obj=none) @0:3..10` and `int(bits=32)`. Sections 4.9 and 5.8 specify a hand-written syntax: `cmpNum lt %4, %5`, `i32`, `func @f #3 normal(strict, thisMode=strict, ctor=none) (...)`, `fs0 = f#3@r2 [%3]`, `value borrowed`. Both forms round-trip; they are different languages.

- **A. Change the doc to the schema form.** Sections 4.9 and 5.8 describe the generic rule (field names, order, value syntax) and their examples are regenerated by the printer. Cost: longer lines; reviewers read `int(bits=32)` instead of `i32`.
- **B. Change the code to the doc's syntax:** a hand-written printer and parser per op and per type. Cost: about 200 ops and types written twice (print and parse), each a place for round-trip bugs that the schema form cannot have.
- **C. Schema form with short spellings:** keep the generated codec, but the schema declares a short spelling for types and for positional fields (`i32`, `binary < %3, %4`), and the doc is updated to whatever the schema prints. Cost: the schema language grows positional fields and aliases.

Recommendation: **C**. It keeps round-trip by construction and gives reviewers the short forms. The doc examples are regenerated from the printer either way.

### IG9. How an intrinsic's `ref` operand or result is typed in HIR

`MachineOrJs` (14.1) has `{ k: "ref"; kinds: CellKind[] }`. At f3cd651, `fromMachineOrJs` (hirTypes.ts, line 76) maps every `ref` to `T_OBJECT`, a JS object of any kind. The doc does not say how a `ref` is typed in HIR. `CellKind` includes kinds that are not JS objects: strings (`stringFlat8`, `stringFlat16`, `stringRope`), `symbol`, `bigint`, and internal kinds (`box`, `env`, `shape`, `code`, `iterRecord`, ...). Typing a string cell as an object is wrong, and internal kinds have no JS type at all.

- **A. Map by kind to JS types:** object kinds to `anyObject` (`function` to `callable`, `array` to `array`), string kinds to `{string}`, `symbol` to `{symbol}`, `bigint` to `{bigint}`; an intrinsic whose `ref` lists an internal kind is invalid. Cost: runtime code cannot pass shapes, boxes or envs through intrinsics as typed cells; it must use `raw`.
- **B. A new HIR type `{ k: "cell"; kinds: CellKind[] }`** for intrinsic code only (H13, like `machine`), lowered to LIR `ref` with the same kinds. A `cell` of JS kinds converts to a JS value by an explicit intrinsic. Cost: one more HType variant and its subtyping rules.
- **C. Keep `T_OBJECT` and restrict `ref` in intrinsics to object kinds.** Cost: no typed string or internal-cell intrinsics; runtime string code works on `raw`.

Recommendation: **B**. The runtime needs counted references to internal cells (shapes, boxes, envs) in typed form; `raw` would hide them from Perceus (section 14.1).

## Slice

### CS13. The RegExp engine

The census finds 403 regexp literals in the self-host set (U11). ECMA-262 defines RegExp matching as backtracking semantics; how it is implemented is open.

- **A. A compiler from pattern to bytecode plus one backtracking interpreter** in the TS runtime, used for literals and for `new RegExp` alike. Cost: interpreted matching is slower than native code.
- **B. Literals compiled ahead of time** to native code through tsnc (the pattern becomes HIR), dynamic patterns through A's interpreter. Cost: two engines that must agree on every pattern.
- **C. Literals ahead of time, dynamic patterns JIT-compiled** through the same pattern-to-HIR compiler and ORC (D45). Cost: dynamic patterns need the JIT in libtsm, which lands with eval, after the slice.

Recommendation: **A** for the slice: one engine, one behaviour. C can replace it later as one engine compiled two ways.

## Races (D133)

D133: every pair of concurrently pending async activities must commute (same state and same observable behaviour in every order the scheduler allows), or compilation fails with a diagnostic naming both activities and the object. The read-write question is dropped: under commutativity a read whose result depends on another activity's write counts exactly when it changes state or output (D133). Two edge cases that commutativity alone does not settle remain, as R5 and R6.

How much of tsnc's own source this touches (tools/lang-census, a rough over-count of writes to shared state inside async functions, ignoring whether two of them can run at once): tsm 16 async functions, none writing shared state; tsm's npm dependencies 80, of which 25 write shared state (100 writes); TypeScript 5, of which 4 (5 writes); the compiler none; the harness (not in the self-host set) 18, of which 4 (8 writes). So about 29 async functions and 105 writes in the self-host set need a proof or a change, nearly all in npm dependencies.

### R1. Shape of the analysis

Parts that every option shares: activities are the code between suspension points (async function segments between `await`s, promise reactions, callbacks, timer and I/O handlers); a may-happen-in-parallel relation over them is built from the job graph (an activity started after another's result is awaited is ordered after it); each activity's read and write footprint comes from points-to and the heap locations of section 16; pairs with disjoint footprints, and no shared observable channel (R2), commute without further work.

For pairs whose footprints overlap:
- **A. A fixed list of commutative update forms:** increments and decrements by constants with no read of the value in between, insertion into a Set or Map whose iteration order no future read observes (FR, section 16.3), writes of the same value, `min`/`max` updates, bitwise or/and. Anything else is an error. Cost: a list of special patterns (principle 1); real code that commutes for other reasons fails.
- **B. A general proof:** encode both orders of the two activities' overlapping effects symbolically and ask the solver (D78) whether the resulting states and the observable outputs are equal, under the deterministic budget (D82, D94); `unknown` is a compile error. Increments, unordered set insertion and same-value writes are proven by this, not listed. Cost: solver time per overlapping pair; more compile errors when the budget runs out; needs theories for the heap (arrays over locations) beyond D93's strings and regexes.
- **C. B for the order of the whole set of pending activities** rather than pairwise. Cost: exponential in the number of activities; pairwise commutativity already implies every order is equal when each pair commutes on every reachable state.

Recommendation: **B**. It is the general mechanism; A would be a list of instances.

### R2. What counts as observable

Each channel is either observable (an order difference there is a race) or not.

- **A. What leaves the process, per channel, plus the final state:** the byte sequence on stdout, on stderr, written to each file, and sent on each connection, each separately; the exit status; the program's state when it goes idle. Not observable: interleaving between different channels (stdout against a file), timing, and the order of collector work (finalizer callbacks are activities themselves, so their own writes are checked like any other). Cost: two activities each printing a line race unless their lines are equal; programs that log from concurrent tasks fail.
- **B. A, but console output is not observable.** Cost: stdout order differs from run to run without an error; D17's differential tests then see nondeterministic output.
- **C. A, plus the relative order across channels.** Cost: almost every concurrent program that writes a file and logs fails.

Recommendation: **A**.

### R3. The soundness boundary

What tsnc cannot see at compile time:

- **Eval (D45, D82).** An eval site whose input is bounded (D72, D78) has a known footprint. An unbounded site may read and write everything in its contract and every global.
  - **A.** An unbounded eval site inside an activity writes its whole contract and `globalAny`; any concurrent activity touching those is a compile error. Cost: unbounded eval in async code mostly fails to compile.
  - **B.** Check at JIT time: the JIT runs the analysis on the eval'd code against the program's recorded activity summaries and throws if it races. Cost: a run-time error, not the compile error D133 asks for.
- **C++ hosts calling exports (D24, D39).** The host calls exported functions at event-loop turn boundaries, in an order tsnc cannot see.
  - **C.** Each export is an activity that may run at any turn boundary, concurrent with every pending activity and with every other export, and must commute with them. Cost: exports that share state with pending async work fail.
  - **D.** The host's call order is the host's responsibility; exports are not checked against each other. Cost: not a proof.
- **Node-API addons (D9, D80).** Addons rebuilt from source have their effects read from bitcode (D80); binary-only addons may write everything reachable from their arguments and globals; threadsafe-function callbacks are activities.
  - **E.** Use D80's narrowed effects; binary-only addons write everything they can reach. Cost: binary-only addons used from concurrent code fail to compile.

Recommendation: **A, C and E**. Each keeps the proof sound; the cost is compile errors where tsnc cannot see.

### R4. Declaring an order, and where the analysis sits in the plan

Order:
- **A. No declarations.** Order comes only from the program: awaiting one activity before starting another (`await a(); await b();`) already makes them sequential, so they are never concurrent. Note: a lock or queue does not help under D133, because it removes interleaving but leaves the arrival order, and with it the outcome, to the scheduler. Cost: none in the language; code that needs a fixed order must await in sequence.
- **B. An ordered queue primitive** in `tsnc:sync` whose operations run in program order of enqueueing, which the analysis knows. Cost: a new library primitive; only helps when the enqueue order is itself fixed.
- **C. An assertion that the order does not matter** (an escape hatch). Cost: not a proof; contradicts D133's "if we can't prove, compile error".

Placement (tsnc's own source must pass, D115):
- **D. A slice unit after future reads (U7) and coroutines,** before self-hosting; from then on the check runs on tsnc's own source in CI. Cost: self-hosting waits for the solver integration (D78) and the analysis.
- **E. After the slice.** Cost: the self-hosted compiler is not checked; contradicts D133's "tsnc's own source must pass it".

Recommendation: **A and D**.

### R5. Which orders count as possible

ECMA-262 fixes the order of promise jobs: two async functions that never wait on I/O or timers interleave the same way on every conforming engine. Only I/O completions, timers with different deadlines and host events have an order that depends on the implementation or the environment.

- **A. Only implementation-dependent orders count.** Activities whose order the spec fixes (microtask order, same-deadline timers in creation order, as Node runs them) are sequential, not concurrent. Cost: code that is correct only because of spec job order passes, even if a later edit to an unrelated await would reorder it.
- **B. Every pair not ordered by an await or data dependency counts,** even when the spec fixes their order. Cost: more compile errors; `Promise.all` over pure computations must commute.

Recommendation: **A**. It matches the user's "depending on the implementation".

### R6. Constructs that are order-dependent by design

`Promise.race`, `Promise.any`, a timeout racing an operation, and cancellation flags (one task sets `cancelled = true`, another checks it) exist to observe which activity finished first. Under D133 their outcome is not commutative whenever it changes state or output.

- **A. They are races like anything else:** compile error when the winner affects state or output. Cost: timeouts and cancellation cannot be written in a program tsnc accepts, unless the outcome is the same either way.
- **B. The winner's identity is allowed to differ** when the program handles both outcomes, as an exception to D133. Cost: an exception to the requirement; the analysis must decide what "handles both outcomes" means.

Recommendation: **A**, since D133 has no exception; the user may want B for timeouts.

## Event loop

### EL1. Deterministic scheduling instead of an event loop (user idea, to evaluate)

The user: "Consider also not using a 'true' event loop and instead for things that return a promise because they are actually async-able (like http), we instead make a condvar (or equivalent), then move on. If we have no more work to do, we sleep until the condvar wakes us up. For example, sending off a bunch of http requests at the same time could simply be compiled deterministically as 'send off all the http requests then while at least one isn't done, sleep', rather than as an event loop."

**How it pairs with D133.** D133 proves that concurrent activities commute. Once they do, every order gives the same state and output, so the compiler may pick one fixed order and the program becomes deterministic by construction. Real I/O then decides only when a wait ends, never what runs next.

**What it must still match:**
- **ECMA-262 job order.** Promise reactions run in FIFO order of enqueueing, and test262 observes it (logs from interleaved `then` chains). That order is fixed by the spec, so it is not a choice the schedule can make (R5 A treats spec-fixed orders as sequential). Every option keeps the spec's job queue; only the order in which I/O completions enter it is free.
- **Node's phases.** `process.nextTick` before promise jobs, then timers, I/O callbacks, `setImmediate`, close callbacks; Node's test suite checks these relative orders. A fixed schedule must be one that Node could produce. Node itself is not deterministic in places (`setTimeout(0)` against `setImmediate` in the main module), so a fixed pick is allowed there.
- **libuv** (the current decision) stays as the I/O layer in every option: it issues the requests, owns the sockets, files, timers and child processes, and a "sleep until the condvar wakes us" is `uv_run` with `UV_RUN_ONCE` until the awaited request completes. Nothing replaces libuv; what changes is who decides which completion JS sees next.
- **Code the compiler cannot see** (eval'd code, D45; C++ hosts calling exports, D39) creates promises, timers and requests at run time, so its schedule cannot be fixed at compile time.
- **A dynamic number of tasks is covered** (user: "promise.all on an array.map async sending off http requests still can be compiled to a single loop + wait"). `Promise.all(arr.map(async x => fetch(x)))` compiles to a loop that issues every request, then one wait until all of them have completed; the continuations then run in a fixed order (array order), which D133's commutativity makes safe. The same holds for any fan-out whose tasks are all started before the first wait, however many there are.
- **What that pattern does not cover**, and what the scheduler does for each:
  - *Tasks spawned from inside continuations* (a crawler that fetches a page and then fetches its links). The set of tasks grows while others are pending. The scheduler keeps a queue of pending requests in issue order; each continuation runs when its request completes and it is the oldest pending one, and any requests it starts join the end of the queue. The order is fixed by the program and its inputs, not by timing.
  - *Servers and other unbounded sources* (accepting connections, reading stdin, signals). The events are external input with no end. The scheduler handles them in the order they arrive at the process, which is input, not a scheduling choice; each handler must commute with every other pending activity (D133). Determinism means the same input sequence gives the same run.
  - *Timers whose delays depend on data.* Timers fire in deadline order, then creation order for equal deadlines, as Node does; the deadlines come from the clock, so this order is input like an arrival.
  - *Code the compiler cannot see* (eval, C++ hosts): its tasks enter the same queue at run time, in issue order.

Options:
- **A. Full static scheduling.** The compiler emits loops of issues followed by waits, as in the `Promise.all` case above, for every async pattern. This now reaches every fan-out and fan-in, of fixed or dynamic size. Cost: it still cannot express spawning from continuations, servers, data-dependent timers, eval or C++ hosts as code fixed at compile time; those would be compile errors (a fence against valid programs, D16 and D45). Continuations run only after the wait, in a fixed order, so request 1's continuation does not start while request 3 is still pending even if 1 finished first (latency, never output).
- **B. One deterministic scheduler, specialised where the schedule is known.** The runtime has one scheduler: the spec's job queue, Node's phases, and I/O completions delivered in issue order (not arrival order); when nothing is runnable it sleeps in libuv until the next completion in that order arrives. Where the compiler can compute the scheduler's behaviour at compile time (every fan-out started before its first wait, fixed or dynamic in size, such as `Promise.all` over `map`), it partially evaluates the same scheduler into A's loop-and-wait code; that is the scheduler's own behaviour inlined, not a second mechanism, so spawning from continuations, servers, data-dependent timers, eval and hosts use the same scheduler unspecialised, with the behaviour listed above. Cost: head-of-line delay as in A (results are delivered in issue order); a scheduler unlike Node's in timing (never in output, given D133); the specialisation is a compiler pass to build and verify.
- **C. Keep the event loop.** libuv delivers completions in arrival order, as Node does. Cost: runs differ from each other in schedule, though not in output once D133 holds; everything that depends on the schedule (below) is no longer reproducible.

Interaction with the memory machinery:

| | A | B | C |
| --- | --- | --- | --- |
| Leak census (D119) | unchanged: runs after the last wait | unchanged: runs when the scheduler is idle | unchanged: runs when the loop is idle |
| Cycle collection at turn boundaries (D124) | no turns exist; each wait becomes the boundary | each scheduler step is a turn boundary, in a fixed order | turn boundaries follow arrival order |
| `liveCells()` timing (D92, 19.5) | deterministic | deterministic: the same program and inputs collect at the same points | varies with I/O timing, so a test that checks `liveCells()` across async work can flake |

Recommendation: **B**, which is A wherever A applies. With dynamic fan-out covered, most async code in the self-host set compiles to A's loop-and-wait form. The same scheduler, unspecialised, covers what A cannot fix at compile time (spawning from continuations, servers, data-dependent timers, eval, hosts) without a compile error. Every run is deterministic for the same inputs, libuv stays, and the collector's timing (19.5) is reproducible for async programs too. It needs D133 (R1) first, and it decides the shape of U13's job queue.
