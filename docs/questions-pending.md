# Questions pending

Open questions for the user. Each has options, their cost and a recommendation. Nothing in the Open section is decided.

Answered earlier and removed: CS1 to CS12, IG1 to IG5 and EE1 (DESIGN.md D115 to D132).

## Open

### ST6. How the barrier knows a static cell is already in the remembered set

D146 adds a static cell to the remembered set on the first store of a heap reference into it (docs/ir.md 24.2). The barrier needs to know whether the cell is already there.

- **A. Reuse the header's `buffered` bit** (3.2, bit 1). Static cells are never ORC candidates, so for them the bit is free; it means "in the remembered set". Cost: one bit with two meanings, told apart by the `static` bit.
- **B. A separate set** (a hash set keyed by address, or an index into the image's list of writable static cells). Cost: a lookup on every store of a heap reference into a static cell.

Recommendation: **A**.

### ST7. D150's `tsnc_staticroots` section beside D146's remembered set

D150 (IG6 E) accepted a `tsnc_staticroots` section listing each image's writable static cells for the root walk; D146 (ST3 B) accepted a remembered set kept by the barrier for the same job. With the remembered set, the section has no reader in the root walk (docs/ir.md 24.3).

- **A. Drop the section.** The remembered set alone finds every static cell with a heap reference. Cost: none in the slice; a later use (an image-wide check, a debugger) would add it back.
- **B. Keep the section** for an image-wide check: at exit, a debug build verifies that every writable static cell holding a heap reference is in the remembered set. Cost: a section and a check whose only job is to test the barrier.
- **C. Keep the section as ST6's index** (ST6 B, the remembered set as a bitmap over the section's list). Cost: depends on ST6 B.

Recommendation: **A**.

### RC1. What "handles both outcomes" requires (D143)

D143 allows `Promise.race`, timeouts and cancellation when the code handles both outcomes. docs/ir.md section 25 states what follows from D133, D138 and D143 regardless: only the outcome of an order-dependent point may differ by order, the losers' later effects must still commute with what follows, and the code after the point is checked once per outcome. What "handles" adds is open.

- **A. No outcome goes unhandled:** under every possible outcome, the code after the point completes without an unhandled rejection or an uncaught exception that the other outcomes do not also produce, and D138 holds under each outcome. Different states and outputs per outcome are allowed (a timeout may print "timed out"). Cost: a race whose loser rejects later with no handler is a compile error, which is what Node reports as an unhandled rejection anyway.
- **B. A plus an explicit branch on the outcome:** the outcome value must reach a test that distinguishes every outcome (a tagged result, `if (r === TIMEOUT)`). Cost: a syntactic requirement; code that treats both winners the same way (`await Promise.race([a, b])` where both give the same kind of value) is rejected unless it adds a branch it does not need.
- **C. Any use is handling:** order-dependent points are allowed with no further check beyond section 25.2. Cost: a race whose losing side is never awaited and rejects goes unnoticed until run time.

Recommendation: **A**.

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

From the early-error pass, after D174 (Node's goal rules). Node never runs a classic Script: a file is ESM or CommonJS, and CommonJS is parsed as the body of Node's wrapper function (so top-level `return`, `new.target` and `arguments` are legal, and `import`, `export`, `import.meta` are errors). test262's non-module tests are Script goal, so under Node's rules alone a script test that checks a Script-goal error (top-level `return`, `new.target`) would be accepted as CommonJS. Six gap-check failures wait on this.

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
| R6. Order-dependent constructs | D143 (definition: docs/ir.md section 25 and RC1) |
| EL1. Deterministic scheduling instead of an event loop | D144 |
| EE2. Span matching for TypeScript diagnostics | D172 |
| EE3. test262 tests for proposals | D145 |
| EE4. Early errors behind `import()` | D173 |
| EE5. A file's goal | D174 |
| EE6. Sloppy or strict for JS input | D147 |
| EE7. `await` in a class field initializer | D148 |
| EE8. Which Unicode data tsnc uses | D149 (the user may revisit it) |
| MAC1. Minimum macOS version | D175 |
| NIX1. The patched LLVM in the flake | D176 |
| NIX2. LLVM targets | D177 |
| MERGE1. Merging `ir` before H18 and H19 | D137 |
| LK1. Who owns `main` | D178 |
| LK2. How the shim is built | D179 |
| LK3. The link-only test after U1e | D180 |
| LK4. Finding libuv | D181 |
