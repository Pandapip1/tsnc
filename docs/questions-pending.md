# Questions pending

Open questions for the user. Each has options, their cost and a recommendation. Nothing in the Open section is decided.

Answered earlier and removed: CS1 to CS12, IG1 to IG5 and EE1 (DESIGN.md D115 to D132).

## Open

### TC3a. `newTarget` between the generic and direct entries (D249, D212)

D249 makes `f.generic`'s `newTarget` owned, while D212 gave `f.direct` a borrowed `newTarget`. Under D239 an owned value cannot pass into a borrowed parameter at a tail call, so every generic-to-direct tail call fails L10.

- **A. `f.direct`'s `newTarget` is owned too.** Cost: every direct call passes an owned `newTarget` (a retain where the caller keeps it; usually `undefined`, which costs nothing).
- **B. `f.generic` keeps `newTarget` borrowed** (an exception within D249). A JS tail call's `new.target` is always `undefined`, an immediate, so passing it through costs nothing. Cost: the generic entry's parameters are no longer uniformly owned.
- **C. D239 lets an owned value pass into a borrowed parameter.** Cost: the owned value is never released, a leak.

Recommendation: **B**.

### TC3b. The closure operand of a JS tail call (D249, D239)

The `jsGeneric` callee's closure stays borrowed in both entries (9.3), so `return f(n - 1)` with `f` loaded from a variable cannot be `musttail` under D239: the loaded closure is not one of the caller's own borrowed parameters.

- **A. The closure is owned in both entries,** and the callee releases it. Cost: a retain of the closure on every call through a closure, and a release in the callee.
- **B. Exempt the tail-call closure from D239,** with the callee keeping it alive. Cost: a special case in L10; something must still own the closure while the callee runs.

Recommendation: **A**.

### BI1. Generating `tsnc-intrinsics.d.ts` when intrinsics and runtime are one tsc project (FA4, D205)

FA4 has `packages/intrinsics` import the layout table from `packages/runtime`, and D205 builds a cycle as one tsc project. The declaration file that runtime source compiles against is generated from the intrinsics table, which is in the same project.

- **A. Commit the generated file** and diff-check it in `npm test`, as the census is checked. Cost: a generated file in git, and a regenerate step after table changes.
- **B. Generate it from the TS sources before `tsc -b`,** by running the generator under Node's type stripping. Cost: a build step before `tsc -b`, and the generator must not need compiled output.
- **C. Two tsc passes.** Cost: breaks FA4's single project.

Recommendation: **A**.

### PT2a. Which shim calls return the result enum, and how errno reaches JS errors (D272, D250)

- **A. Every shim call returns `tsm_result`** (`OK`, `NOT_MAPPED`, `OS`, `NO_PROGRESS`, `INVALID`), with the errno in an out parameter when it is `OS`. CV completions carry `(token, result, int64 value, int32 errno)`, so the runtime builds Node-style errors (`code`, `errno`, `syscall`) from them. Cost: an out parameter on every call.
- **B. The enum for page calls only;** the CV calls keep `-errno`. Cost: two error conventions in one shim (principle 7).
- **C. D272's three values only,** folding the other cases into `OS` plus errno. Cost: `NO_PROGRESS` and `INVALID` become errno values that do not mean that.

Recommendation: **A**.

### NIX3a. The dynamic linker for an unwrapped clang with a nix glibc sysroot (D275, NIX1)

An unwrapped clang links Linux executables with the conventional interpreter path (`/lib64/ld-linux-x86-64.so.2`), which does not exist on NixOS; the nix glibc's own loader must be named.

- **A. The Toolchain carries `interpreter`,** and `link()` passes `-Wl,--dynamic-linker=<path>`. Cost: one field per toolchain entry.
- **B. Derive it from the sysroot** (find `ld-linux-*.so.*` under it). Cost: a search by file-name pattern, which differs per architecture.
- **C. Link Linux executables statically.** Cost: against D22's shared libraries by default, and glibc does not support static linking well (NSS, `dlopen`).

Recommendation: **A**.

### PK1. The shape of the per-package check settings (D248)

D248 puts race-check, order-check and strict-race settings per package in the package.json `tsm` field, both checks on by default. Field names and form are open.

- **A. A `checks` object:** `"tsm": { "checks": { "races": true, "order": true, "strictRaces": false } }`, defaults as D248 says. Cost: three booleans, one of which (`strictRaces`) only means something when `races` is on.
- **B. A sum type per check:** `"tsm": { "checks": { "races": "off" | "on" | "strict", "order": "off" | "on" } }`. Cost: string values to validate; but strict-without-races cannot be written (principle 14).
- **C. In the profiles** (D34), so dev and release can differ. Cost: a package's rules then depend on the build profile, not only on the package.

Recommendation: **B**.

### PK2. How a check that is off is reported (D248)

- **A. Silently:** a package with a check off builds with no message. Cost: a dependency can turn a check off unnoticed.
- **B. A note per build** naming each package whose checks are off (rustc-style `note` diagnostic, D33). Cost: one line per such package per build.
- **C. A field in tsm's build summary and lockfile,** so a change in a dependency's settings shows in review. Cost: lockfile format grows.

Recommendation: **B**.

### PK3. The checks in conformance runs (D248, D16)

test262 and Node's test suite compile each test as a program. Many tests race on purpose (for example `Promise.race` tests) or depend on key order.

- **A. Defaults on:** tests rejected by the race or order check count as failures (D16 counts everything). Cost: conformance numbers mix ECMA-262 conformance with tsnc's extra checks.
- **B. Checks off for the conformance harnesses' test packages,** with a separate count of how many tests each check would reject. Cost: two numbers per run.
- **C. Defaults on, and the harness reports check rejections as their own category.** Cost: a third result category beside pass and fail.

Recommendation: **B**.

### CV9. The shape of a helper subpackage (D251, D252, D185)

D251 and D252 route calls that cannot be nonblocking, and Windows I/O, through platform-specific helper subpackages implementing the D250 operation interface (docs/condvar.md).

- **A. C, with a fixed pool of OS threads** (pthreads on POSIX; on Windows, IOCP's own completion threads), posting each completion to `wait` through the shim's wake channel (a self-pipe on POSIX; `PostQueuedCompletionStatus` on Windows). Completion data stays in raw memory and crosses threads by handing over ownership of the buffer (D185). Cost: C threads in the shim's layer; a bounded pool can queue blocking calls behind each other.
- **B. TS on intrinsics,** calling the OS through `c` rows, with threads started through C calls. Cost: runtime code running on other threads, which the single-agent heap (3.2: counts are not atomic) forbids touching; it could only use raw memory.
- **C. C, one thread per blocking operation.** Cost: thread creation per call, unbounded threads under load.

Recommendation: **A**.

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
| ND1. Do spec-fixed incidental orders count as non-deterministic? (D246) | D247 |
| TC3. How JS-to-JS tail calls keep D97 under TC2 (D239) | D249 |
| CVI. The shim's C interface for the condvar loop (D226, D231, D235) | D250 |
| CV8. libc calls that block (D231) | D251 |
| CV7. How Windows implements the condvar interface (D226, D231) | D252 |
| WA1. wasm32 cannot follow D63 and D97 as written (llc 23.1.5) | D253 |
| GL1a. Who does Node's ESM syntax detection for a `.js` file with no package `type`? (D174, D230) | D254 |
| GL1b. How `--goal` reaches the fork (D194, D230) | D255 |
| GL1c. Does tsnc's goal.ts stay? (D174, D230) | D256 |
| RA2. How runtime rows express per-parameter ownership (D211, D61) | D258 |
| RA2b. What U1c does if RA2 is not answered soon | moot (D258) |
| HT2. The object hint for interface and class types until U3 (7.3, 4.1) | D259 |
| PC1. How far drop-reuse reaches (10.3, "on the same path") | D260 |
| PC2. Where copies for edge arguments go (10.3, 10.4) | D261 |
| XR1. Tuple elements that are RC types: 5.1 against L15 | D262 |
| RC5. The type of the rcword in D204 | D263 |
| EM1. CLI names for the stage outputs | D264 |
| EG1. When the e2e suite joins the merge gate (D202) | D265 |
| AB1. Where a cell's allocation-site id comes from (D88) | D266 |
| AB2. Allocation rows in the runtime ABI (D122, D211) | D267 |
| AB3. Barrier rows (19.3, always-on half) | D268 |
| AB4. The shape cell's byte layout and CellKind numbering (6.1, D122) | D269 |
| AB5. Count-overflow rows (D109) | D270 |
| PT1. The page table's data model (D121, D209) | D271 |
| PT2. The shim's error contract for page mapping | D272 |
| PT3. D193's OS query against D209's page table | D273 |
| PT4. Keeping `tsm_pages_map` and `tsm_pages_unmap` to the page table | D274 |
| NIX3. Linking executables for the host on NixOS | D275 |
