# Questions pending

Open questions for the user. Each has options, their cost and a recommendation. Nothing in the Open section is decided.

Answered earlier and removed: CS1 to CS12, IG1 to IG5 and EE1 (DESIGN.md D115 to D132).

## Open

### ST6. The remembered set: membership and removal

D146 adds a static cell to the remembered set on the first store of a heap reference into it (docs/ir.md 24.2). Two parts are open.

Part 1, how the barrier knows a cell is already in the set:
- **A. Reuse the header's `buffered` bit** (3.2, bit 1): static cells are never ORC candidates, so for them the bit is free. Cost: one bit with two meanings, told apart by the `static` bit, against principle 14 (exact types, no ambiguous fields).
- **B1. A bitmap over the image's list of writable static cells,** with the barrier finding a cell's position by binary search over the list's sorted addresses (static cells differ in size, so the position is not arithmetic on the address). Cost: O(log n) on every store of a heap reference into a static cell; the list must exist at run time (ST7 C).
- **B2. One bit per 8-byte word of each image's writable static section,** indexed by (address − section start) ÷ 8; the bit of a cell's first word is its membership. Cost: O(1), plus a range check to find which loaded image's section holds the address (few images); a bitmap of 1/64 of the section's size per image, which the root walk and the sweep scan for set bits, so they visit members in address order rather than the order added (docs/ir.md 24.3 changes to match). No list is needed, so ST7 A (drop the section) follows.
- **B3. The index kept in the static cell's own 36-bit count field,** which D153 leaves unused. Cost: O(1), but a field with two meanings (a count on heap cells, an index on static cells), the same principle-14 problem as A.
- **C. A hash set keyed by address.** Cost: a lookup on every store of a heap reference into a static cell.

Part 2, whether a cell leaves the set:
- **D. Never:** the set only grows, bounded by the number of writable static cells. Cost: every root walk and sweep scans every static cell that was ever written, including ones whose heap references are all gone.
- **E. The sweep removes a cell** in which it finds no heap reference after clearing dead edges. Cost: bookkeeping in the sweep; a cell written again is added again.

Recommendation: **B2 and E**. B2 is O(1) with one meaning per field (principle 14) and needs no list; E keeps the walk proportional to what currently holds heap references.

### ST7. D150's `tsnc_staticroots` section beside D146's remembered set

D150 (IG6 E) accepted a `tsnc_staticroots` section listing each image's writable static cells for the root walk; D146 (ST3 B) accepted a remembered set kept by the barrier for the same job. With the remembered set, the section has no reader in the root walk (docs/ir.md 24.3).

- **A. Drop the section.** The remembered set alone finds every static cell with a heap reference. Cost: none in the slice; a later use (an image-wide check, a debugger) would add it back.
- **B. Keep the section** for an image-wide check: at exit, a debug build verifies that every writable static cell holding a heap reference is in the remembered set. Cost: a section and a check whose only job is to test the barrier.
- **C. Keep the section as ST6's index** (the list ST6 B1 searches, or B3's indices refer to). Cost: a section whose only job is that index.

Recommendation: follows ST6. Under B2 (recommended there): **A**. Under B1: **C**. Under B3: **C** if the indices refer to the list, else **A**. Under ST6 A or C: **A**.

### RC1. What "handles both outcomes" requires (D143)

D143 allows `Promise.race`, timeouts and cancellation when the code handles both outcomes. docs/ir.md section 25 states what D143 settles: only the outcome of an order-dependent point may differ, and the code after the point is checked once per possible outcome, symbolically. What "handles" adds is open.

- **A. No outcome goes unhandled:** under every possible outcome, the code after the point completes without an unhandled rejection or an uncaught exception that the other outcomes do not also produce, and D138 holds under each outcome. Different states and outputs per outcome are allowed (a timeout may print "timed out"). Cost: a race whose loser rejects later with no handler is a compile error, which Node reports as an unhandled rejection anyway.
- **B. A plus an explicit branch on the outcome:** the outcome value must reach a test that distinguishes every outcome (a tagged result, `if (r === TIMEOUT)`). Cost: a syntactic requirement; code that treats both winners the same way is rejected unless it adds a branch it does not need.
- **C. Any use is handling:** no check beyond section 25.2. Cost: a race whose losing side rejects unobserved goes unnoticed until run time.

Recommendation: **A**.

### RC2. Which constructs D143's exception covers

D143 names `Promise.race`, timeouts and cancellation. docs/ir.md 25.1 counts a race (a timeout is a race with a timer) and the observation of a cancellation. The exception must not become a way around D133 for any read-write race.

- **A. Exactly what D143 names:** `Promise.race`, and cancellation through `AbortSignal` (`aborted`, the `abort` event, `throwIfAborted`). Cost: a hand-written cancellation flag and `Promise.any` are ordinary activities under D133 and D138, so they must commute.
- **B. A plus `Promise.any`,** which differs from `race` only in ignoring rejections. Cost: one more construct than D143 names.
- **C. A plus any flag the program designates as a cancellation channel** (for example a field of a declared type). Cost: a designation mechanism, close to the order declarations D141 rules out.
- **D. Any read of a location another activity may write.** Cost: overrides D133 for every read-write race; RC1 A would then legalise them all.

Recommendation: **A**; B only if the user wants `Promise.any` treated as a race.

### RC3. The losing activities' later effects

A race decides only which settlement is seen first. The losers keep running (JS cannot stop them) and their later effects land after the point. A common pattern is a timeout around a fetch that also fills a cache: when the timeout wins, the fetch still completes later and writes the cache while the code after the timeout may read or write it.

- **A. Losers' later effects must commute** with the code after the point, like any other pair (D138). Cost: rejects the timeout-plus-cache pattern and any loser that writes state the winner's path also touches.
- **B. A loser's later completion is itself an order-dependent point:** the order between its effects and the code after the race may differ, and the code is checked under each order, with RC1's handling required for each. Cost: more outcomes to check; programs may then differ in state by when the loser lands, which D143 allows only because the user approved races.
- **C. Losers' later effects are not checked.** Cost: any race whose loser writes shared state passes, which is a race D133 exists to reject.

Recommendation: **B**: it allows the common pattern while every difference still traces back to a race outcome the code handles.

### EL2. In a compiled loop-and-wait, when completions become heap cells

D144 compiles a fan-out to loop-and-wait where the deferred continuations do no I/O. During the wait, completions arrive in arrival order. docs/ir.md 19.5 promises reproducible collection inside such a region only if nothing allocates in arrival order during the wait.

- **A. As they arrive:** each completion is turned into its result cells (strings, buffers, objects) by the libuv callback when it arrives. Cost: allocation order inside the wait follows arrival order, so collection inside the region varies between runs; 19.5's region promise does not hold.
- **B. After the wait, in issue order:** completions are held outside the heap (libuv buffers, raw memory) until the wait ends, then turned into cells in issue order. Cost: completed data waits in raw memory for the slowest request; peak memory grows by the raw data held.

Recommendation: **B**, since it is what makes the region reproducible; with A, 19.5 drops the region promise.

### EI1. Identifier and RegExp Unicode data when Intl is turned off

D149 takes identifier (ID_Start, ID_Continue) and RegExp Unicode data from the system ICU. D21 makes Intl a compile option, on by default, with ICU the one sanctioned C dependency behind that option. With Intl off, D149 has no data source. This ties to the user's possible revisit of EE8 (D149).

- **A. ICU is always linked; Intl-off only hides the Intl API.** Cost: ICU stops being optional; D21's "Intl off" no longer removes the C dependency.
- **B. Intl off: non-ASCII identifiers and RegExp property escapes are an error** ("needs Unicode data; Intl was disabled at compile time"), as D21 does for Intl uses. Cost: valid programs fail with Intl off.
- **C. Revisit EE8 toward pinned UCD tables** (EE8 A) for identifiers and RegExp in every build; ICU serves only Intl. Cost: a second source of Unicode data beside ICU, which can disagree with Intl's ICU version.
- **D. Intl off: pinned UCD tables; Intl on: ICU.** Cost: two data sources and two behaviours depending on a build option (principle 7).

Recommendation: **C**, since it also removes D149's dependence on the host's ICU version; otherwise **A**.

### WIN1. Minimum Windows version for the shim's page mapping

From U1h (`u1h-shim-link` 4671aa5). Mapping aligned 64 KiB page runs that can be partly unmapped, as on Linux, macOS and FreeBSD, needs VirtualAlloc2 placeholders (Windows 10 1803 or later).

- **A. VirtualAlloc2 placeholders:** any page run can be unmapped page by page, the same on every OS. Cost: Windows 10 1803 or later.
- **B. Plain VirtualAlloc** (already 64 KiB aligned): a run must be released whole. Cost: the allocator's unmap contract becomes whole-run on every OS (one behaviour everywhere), or Windows differs.

Recommendation: **A**.

### WIN2. C runtime for the windows-gnu target

D65's windows-gnu target links through mingw-w64. nixpkgs offers mingw with msvcrt (`mingw-msvcrt-x86_64`, used by the U1h cross tests) or with UCRT.

- **A. msvcrt.** Cost: the legacy runtime; weaker C99/UTF-8 support.
- **B. UCRT,** the runtime Windows 10+ ships and MSVC uses. Cost: needs Windows 10 or the UCRT redistributable (matches WIN1 A anyway).

Recommendation: **B**, so both Windows targets share one C runtime.

### TGT1. wasi and bare-metal targets

From U1h (`u1h-shim-link` 53c730f). The shim has page mapping for Linux, macOS, FreeBSD, NetBSD, OpenBSD and Windows (run or compiled as recorded in docs/shim.md); other Apple OSes, DragonFly, illumos and Cygwin are in progress or not yet built. wasi and bare metal have no page mapping.

- **A. Extend D126's not-yet-implemented exception to targets:** the link step fails with "not yet implemented: page mapping for <triple>" until implemented. Cost: the exception grows.
- **B. Implement now:** wasi via `memory.grow` (cannot unmap, so a free list under `tsm_pages_unmap`); bare metal via a linker-provided heap region and the same free list. Cost: a second allocator under the runtime's, and libuv has no bare-metal port.

Recommendation: **A**, until a target outside the first-tested set is scheduled.

### XC1. How tsnc builds for a target other than the host

From U1h. `link()` now uses only the toolchain's own target. Interacts with MAC1 and NIX1.

- **A. One clang driver with `--target=<triple>` and `--sysroot`:** needs a sysroot and libuv per target.
- **B. A per-target toolchain from nix (`pkgsCross.<target>`):** consistent libraries, but only on hosts with nix; some cross sets are broken today (OpenBSD link, Cygwin).
- **C. tsnc emits objects for any triple through LLVM; only the final link uses a target toolchain found by A or B.**

Recommendation: **C, with A as the default toolchain lookup**; MAC1's deployment target becomes one driver flag.

### PG1. Unmapping a run that is already unmapped

From U1h. Linux, the BSDs and macOS return 0; Windows returns -EINVAL.

- **A. An error (-EINVAL) everywhere:** the shim asks the OS first (msync ENOMEM, mach_vm_region, VirtualQuery). Cost: one extra system call per unmap; unmaps are rare.
- **B. Success everywhere:** hides double frees.
- **C. A caller error with undefined behaviour,** untested; only the runtime's page table guards it.

Recommendation: **A** (principle 6).

### EE9. How tsnc compiles a Script-goal file

From the early-error pass, after D174 (Node's goal rules). Node never runs a classic Script: a file is ESM or CommonJS, and CommonJS is parsed as the body of Node's wrapper function (so top-level `return`, `new.target` and `arguments` are legal, and `import`, `export`, `import.meta` are errors). test262's non-module tests are Script goal, so under Node's rules alone a script test that checks a Script-goal error (top-level `return`, `new.target`) would be accepted as CommonJS. Forty gap-check failures wait on this: 34 script-goal tests, and 6 module-linking tests whose imported `_FIXTURE.js` files have no ESM syntax, so Node's rules make them CommonJS (the harness must give test262 fixtures the Module goal too).

- **A. A goal option on the tsnc command line,** `--goal=script|module|commonjs`, defaulting to Node's rules; the test262 harness passes `script`. Cost: one more option, used only by the harness and embedders.
- **B. A file extension meaning Script** (for example `.script.js`). Cost: an invented convention Node does not have.
- **C. Compile test262 script tests as CommonJS.** Cost: wrong outcomes for exactly the tests that check Script-goal errors.

Recommendation: **A**.

### IA8. Who owns the template LOp type and the op-variant enums (D163, D164)

From U1a. D163 puts `IntrinsicDef` in `packages/intrinsics` (tsnc imports it); D164 makes a `lop` lowering hold a template LOp. So `packages/intrinsics` cannot import tsnc's `LOp` without a cycle.

- **A. `packages/intrinsics` owns `LopTemplate`:** a closed union of the LIR ops intrinsics lower to (`iarith`, `icmp`, `farith`, `fcmp`, `conv`, `loadRaw`, `storeRaw`) with operand fields as argument indices, plus the variant enums they use (`IArithOp`, `ICmpOp`, `FArithOp`, `FCmpOp`, `ConvOp`, `IntBits`, `FloatBits`). tsnc's `LOp` imports the enums, and tsnc checks at compile time that every filled-in `LopTemplate` is assignable to `LOp`. The template's type fields use a structural subset of `LType` (`int`, `float`, `raw`, later `ref` for `loadRef`). Cost: the variant enums move out of tsnc.
- **B. A type parameter `IntrinsicDef<T>`:** intrinsics declares its rows with its own string-literal unions; tsnc instantiates `T` from `LOp` with a `satisfies` check. Cost: the enum lists exist twice, kept in step only by that check.
- **C. `LOp` and every LIR type it uses move to `packages/intrinsics`.** Cost: the LIR op type leaves the compiler package.

Recommendation: **A**: one source for each enum, and tsnc still owns `LOp`.

### IA9. Which conversion turns an `i64` into a `raw` pointer and back

From U1a (`u1a-intrinsics` 0851560). D162 allows `conv` to and from `raw` in intrinsic modules, but LIR's `conv` ops (5.3) have no pointer-integer conversion; the U1a draft uses `bitcast`, which LLVM does not allow between an integer and a pointer.

- **A. Two new `conv` ops, `ptrToInt` and `intToPtr`,** lowered to LLVM `ptrtoint` and `inttoptr`, allowed only between `raw` and `int 64` in intrinsic modules (L11, D162). Cost: two ops added to 5.3 and their typing rules.
- **B. `bitcast` between `raw` and `int 64`,** lowered to `ptrtoint`/`inttoptr` when the kinds differ. Cost: one op with two lowerings depending on operand kinds (principle 14).

Recommendation: **A**.

### IA10. How `i1` reads under "integers signed" (D166)

D166 makes integers signed. As a signed 1-bit integer, true is -1; as a truth value, it is 1.

- **A. `i1` is 0 or 1 in TS,** as LLVM's `zext` and JS booleans read it; the signed rule applies from `i8` up. Cost: an exception to D166's wording for one width.
- **B. `i1` is 0 or -1,** following the signed rule. Cost: every comparison result reads as -1 in TS code, unlike any boolean.

Recommendation: **A**.

### IA11. The TS value of a `js` operand in the Node build

Section 14.1 already settles that the Node build implements every intrinsic on a simulated heap, so a `js` value there is a D30 encoding over simulated cells. What is open is how that encoding is held as a TS value. D166 declares `js` as `unknown` in the generated declarations, so runtime code never inspects it directly.

- **A. A `bigint` holding the 64-bit D30 encoding.** Cost: bigint arithmetic in the Node build for every tag test and box/unbox; values are compared with `===` on bigints, which is exact.
- **B. A frozen wrapper object** `{ bits: bigint }`. Cost: an allocation per value in the Node build, and identity comparison breaks unless every value is interned.
- **C. Two `number`s** (high and low 32 bits) in a tuple. Cost: an allocation per value and two-part comparisons.

Recommendation: **A**.

### IA12. `loadRef` and `storeRef` against one-op templates (D164, D167) and L16

D167: `loadRef` is `loadRaw` then `retain` (owned), and `storeRef` consumes its reference. D164: a `lop` lowering holds one template LOp. `loadRef` therefore needs two ops, and `storeRef` has no op at all: L16 says `storeRaw` never stores an RC value, because references enter and leave the heap only through barriered stores. The template's type subset also needs `ref` (D157).

- **A. Two new LIR ops for intrinsic modules only:** `loadRawOwned` (a `loadRaw` whose RC result is owned, so Perceus and the balance rule count it) and `storeRawOwned` (consumes an RC value into raw memory). L16 is read with "heap" meaning cells, as 19.1 defines heap counts (references held in heap cells): memory that is not a cell (C memory, libuv handles, handle-scope lists) is outside the heap, so storing a counted reference there needs no barrier, and the reference counts as held from outside the heap, like a frame's (19.1 roots). The precondition, that the address is not inside a cell, is unchecked: `raw` is untyped, so it rests on the runtime's code. Cost: two ops and an L16 reading whose precondition no verifier checks.
- **B. Template sequences:** a `lop` lowering holds a list of template LOps (`loadRaw` then `retain`). `storeRef` still needs A's `storeRawOwned`, with the same reading of L16. Cost: sequences in templates, and the same unchecked precondition.

A box-cell scheme (the raw memory holding a counted box's address) is not an option: putting the box's address into raw memory needs either an op that turns an owned `ref` into `raw` without releasing it (an exception to L13, since the owned count disappears from `Own`), and getting the box back needs `raw` to `ref` (forbidden by L15) or an RC-typed `loadRaw` of a reference never stored through an RC op. It moves the exception instead of removing it.

Recommendation: **A**, with its unchecked precondition stated in L16.

### IA13. Which `ref` rows exist, and the TS spelling of `cell` (D157)

Rows such as `boxRef`, `unboxRef`, `kindTest` and `loadShape` take or return a `ref` with a kinds list (5.1). D165 makes one row per op and width; nothing says what varies for kinds.

- **A. One row per op and kinds list the runtime uses,** generated from a list of kinds sets (`unboxRefString`, `unboxRefObject`), with `Cell<K>` in TS as an opaque branded type over a union of `CellKind` literals. Cost: the kinds sets are listed by hand in the table's source.
- **B. One generic row per op** with the kinds taken from the TS type argument at each call (`unboxRef<"stringFlat8" | "stringFlat16">(v)`). Cost: the frontend reads type arguments as semantics in intrinsic modules, and the table no longer lists every row.

Recommendation: **A**, which keeps D165's one-row-per-variant shape.

### IA14. C rows: names, `size_t` and functions that do not return

D168 lowers a C call through `{k: "c", symbol}`. Three parts are open.

- Names: **A.** the row is named after the C symbol (`tsm_exit`, `uv_run`); **B.** a TS-style name mapped to the symbol. Cost of B: a second name per function.
- `size_t`: **C.** always `i64`, with 32-bit targets zero-extending as D104 does for addresses; **D.** a target-sized `usize` machine type. Cost of D: a machine type whose width depends on the target; cost of C: conversions at every C call on 32-bit targets.
- Functions that do not return (`tsm_exit`): **E.** a result kind `never`, lowered to the call followed by `unreachable` (a LIR `trap` terminator after it); **F.** no result, and the code after the call stays reachable. Cost of F: the verifier and Perceus see paths that never run, and must release values on them.

Recommendation: **A, C and E**.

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
| EL1. Deterministic scheduling instead of an event loop | D144 |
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

### EE10. How the early-error pass reaches the system ICU (D182) — answered: A (D203)

D182 puts identifier and RegExp Unicode data on the system ICU, always linked. The pass needs: whether a code point is ID_Start or ID_Continue; whether a name is a valid Unicode property, General_Category value or Script/Script_Extensions value; which binary properties of strings exist. It must work under Node (bootstrap) and self-hosted.

- **A. Ask the engine running tsnc:** under Node, `/\p{ID_Start}/u` tests and whether `\p{Name=Value}` compiles; self-hosted, tsnc's own runtime on the linked ICU. Cost: under Node the data is whatever ICU that Node was built with (system ICU only with `--with-intl=system-icu`); it uses the host RegExp engine as a data source.
- **B. A small Node-API binding to libicu** (pkg-config icu-uc, as Intl links), calling u_hasBinaryProperty, u_getPropertyEnum, u_getPropertyValueEnum, u_stringHasBinaryProperty, used under Node; self-hosted, the same calls are intrinsics into the linked ICU. Cost: an addon to build and ship for the bootstrap, and intrinsic signatures.
- **C. Decode ICU's data files (icudt*.dat) ourselves** under both. Cost: depends on ICU's internal format.

Recommendation: **B**: always the system ICU, the same path as Intl, independent of how Node was built.

### RW1. How runtime code reaches a cell's header words (rcword) from a `ref`

From U1a. The runtime's retain/release slow paths, overflow side table (D109) and collector read and write a cell's rcword (3.2). Header access other than the shape needs the cell's address as `raw`, but there is no op from `ref` to `raw` (L15 forbids the reverse; D199 covers raw memory that is not a cell).

- **A. A new intrinsic-only op `cellAddress(ref): raw`** that borrows its operand; the raw address is valid while the borrow is. Cost: a ref-to-raw escape hatch, checked only by the borrow rule (L13).
- **B. The slow paths and the collector work only on `raw` addresses** handed out by the allocator and the root walk; runtime code never converts a `ref`. Cost: the LIR retain/release lowering must pass the slow path a raw address (the lowering, not runtime code, does the conversion), and every runtime entry that needs the header takes `raw`, not `ref`.
- **C. Header access intrinsics take `ref` directly** (`loadRcword(ref)`, `storeRcword(ref, raw)`), lowered to fixed-offset loads and stores. Cost: one intrinsic per header word, no general address.

Recommendation: **C**: no general ref-to-raw conversion exists, the header layout (3.2) is fixed, and each access stays typed.
