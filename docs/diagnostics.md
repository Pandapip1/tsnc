# tsnc diagnostics (D33)

`tsnc --error-format=json` writes one JSON object per line to stderr. The schema is rustc's JSON diagnostic schema, plus two additions that rustc consumers ignore: an LSP range on every span and a `negative` field on every diagnostic. `--error-format=human` (the default) writes the `rendered` text of each diagnostic.

Every run that reports errors or warnings ends with one more diagnostic, with no code and no spans, as rustc does: `aborting due to N previous error(s); M warning(s) emitted`, or `M warning(s) emitted` when there are no errors. Exit status: 1 when diagnostics were reported, 2 for a command line error, 0 for help.

## Diagnostic

| field | type | meaning |
| --- | --- | --- |
| `$message_type` | `"diagnostic"` | always |
| `message` | string | first line of the TypeScript message |
| `code` | `{code: "TS2322", explanation: null}` or `null` | TypeScript error number with a `TS` prefix; `null` for tsnc's own diagnostics, including early errors |
| `level` | `"error"`, `"warning"`, `"note"`, `"help"` | TypeScript categories Error, Warning, Message, Suggestion; checker errors are `warning` unless fatal, see below |
| `spans` | array of span | primary location first; empty for diagnostics without a location |
| `children` | array of child | the rest of a TypeScript message chain as `note`s, then TypeScript related information |
| `rendered` | string | the human format, ending in a newline |
| `negative` | `{phase, type}` or `null` | what a test262 negative test needs, see below |

A child has `message`, `code` (`null`, or the TS code of a TypeScript diagnostic nested under an early error), `level`, `spans`, `children` (always empty) and `rendered` (`null`).

## Span

rustc fields: `file_name` (as given to tsnc), `byte_start` and `byte_end` (UTF-8 byte offsets, end exclusive), `line_start`, `line_end`, `column_start`, `column_end` (all 1-based; columns count Unicode scalar values; end exclusive), `is_primary`, `text` (the first line of the span as `{text, highlight_start, highlight_end}`, columns 1-based), and `label`, `suggested_replacement`, `suggestion_applicability`, `expansion` (always `null`).

Addition: `range`, an LSP range: `{start: {line, character}, end: {line, character}}`, `line` 0-based, `character` 0-based in UTF-16 code units, end exclusive.

## Which diagnostics are fatal (D70)

tsnc behaves like tsc:

- Syntax errors, tsconfig errors, compiler option errors and JS early errors (the table below) are `error` and stop compilation.
- All other checker errors (type errors) are `warning`. Compilation goes on, so the run ends with the code generation diagnostic.
- `noEmitOnError: true` in the tsconfig turns type errors into `error` and stops compilation before code generation. It is the only tsconfig option tsnc reads for this; every other option (`strict`, `skipLibCheck`, `target`, ...) only changes which diagnostics the TypeScript checker produces. `noEmit` is forced on, because tsnc never emits JavaScript.

## Early errors (D100, D132, D172)

tsnc has its own early-error pass, `packages/tsnc/src/early-errors/`, written against the ECMA-262 draft (tc39/ecma262 main, November 2026), Annex B included. It runs on every non-declaration source file once TypeScript has parsed the program without syntax errors. Its rules are grouped by spec clause:

| module | clauses |
| --- | --- |
| `lexical.ts` | identifier names, numeric and string literals, regular expression literals, template literals |
| `regexp/` | regular expression literals: IsValidRegularExpressionLiteral and ParsePattern (`index.ts`), the Pattern grammar of 22.2.1 with the Annex B.1.2 changes (`parser.ts`, parse tree in `syntax.ts`), the 22.2.1.1 and B.1.2 early errors by production (`early-errors.ts`), the static semantics they use (`static-semantics.ts`), the Unicode property tables of 22.2.2.9 (`properties.ts`) and IdentifierStartChar / IdentifierPartChar (`identifiers.ts`) |
| `expressions.ts` | identifiers, object initializer, left-hand-side expressions, `super`, meta properties, import calls, update, `delete`, `**`, `??`, assignment, destructuring assignment, `yield` and `await` |
| `statements.ts` | block, `let`/`const`/`using`, binding patterns, statement positions, `if` (with Annex B function clauses), loops, `for-in`/`for-of` (with Annex B initializers), `continue`, `break`, `return`, `with`, `switch`, labels, `try` (with Annex B catch `var`) |
| `functions.ts` | parameter lists, function, arrow, method, generator and async definitions, class definitions and static blocks |
| `modules.ts` | scripts, modules, imports, exports, import and export placement |
| `semantics.ts` | the syntax-directed operations the rules use (BoundNames, LexicallyDeclaredNames, VarDeclaredNames, AssignmentTargetType, PropName, ...) |
| `index.ts` | the walk, which carries the grammar parameters ([Yield], [Await], [Return]), strictness, labels and private names down the tree |

`--goal=script|module|commonjs` sets the goal of every file (D194); without it, each file's goal follows Node's rules (D174, `packages/tsnc/src/goal.ts`): `.mjs` and `.mts` files and files under a `"type": "module"` package.json are modules; `.cjs` and `.cts` files and files under `"type": "commonjs"` are CommonJS; other files are modules when they contain syntax that only ESM allows, as Node's syntax detection decides (import or export declarations, `import.meta`, top-level `await`, or a top-level `let`, `const` or `class` declaration of a CommonJS wrapper name: `require`, `module`, `exports`, `__filename`, `__dirname`), and CommonJS otherwise. tsnc gives TypeScript the same goal through `setExternalModuleIndicator`, so TypeScript's notion of module code matches. CommonJS code is checked as the body of Node's wrapper function `(exports, require, module, __filename, __dirname)`. Strictness follows the file kind (D147): `.ts`, `.mts` and `.cts` files are strict; JavaScript files follow the spec (module code, `"use strict"` directives, class bodies). No tsconfig option is read for either.

Each early error is an `error` with `code: null`, `negative: {"phase": "parse", "type": "SyntaxError"}`, and a first note naming its clause with a link to `https://tc39.es/ecma262/#<clause id>`. Regular expression literals are checked by the pass itself, never by the RegExp engine running tsnc: the flags by IsValidRegularExpressionLiteral, the pattern by ParsePattern with the Annex B grammar in non-Unicode mode (including the re-parse with [+NamedCaptureGroups] when the pattern has a group name). A pattern that does not match the grammar cites `sec-patterns` (u or v flag) or `sec-regular-expressions-patterns` (neither), an early error cites `sec-patterns-static-semantics-early-errors` or `sec-patterns-static-semantics-early-errors-annexb`, and `u` with `v` cites `sec-parsepattern`. The span of each is the offending part of the pattern.

The pass owns each early error (D132). A TypeScript diagnostic whose code is in the table below or is one of the ambiguous codes becomes a note under the innermost tsnc error whose span contains it (D172), keeping its TS code (`= note[TS1101]: ...` in the human format) instead of being reported on its own.

### Unicode data (EE8, D182, D203)

The Unicode data comes from the engine running tsnc, through one typed interface, `UnicodeData` in `regexp/unicode.ts`. Nothing is pinned or generated in the repository, and there is no addon or ICU binding:

- UnicodeIDStart and UnicodeIDContinue (identifier names with escapes, capture group names) are membership tests against `/^\p{ID_Start}$/u` and `/^\p{ID_Continue}$/u`.
- A General_Category, Script or Script_Extensions value (`\p{Name=Value}`, and a lone `\p{Value}` as a General_Category value) is valid when `\p{<canonical property name>=<value>}` compiles under `u`.
- Property names and their aliases are the spec's own tables (table-nonbinary-unicode-properties, table-binary-unicode-properties, table-binary-unicode-properties-of-strings), kept in `regexp/properties.ts`.

The grammar and every early-error rule are tsnc's own; only these answers come from the engine. Under Node (stage 1) the results depend on how that Node was built and on the ICU and Unicode version it carries (`process.versions.icu`, `process.versions.unicode`). Self-hosted, the same calls go to tsnc's runtime, so the results depend on the system ICU.

### Reproducing the RegExp results

Three tools in `tools/regexp-proof/` check the pattern checker after `npm run build`, run from the repository root against the test262 fork at 527ac46 (each tool prints the suite revision it ran against, and exits nonzero on any miss, false positive or disagreement):

- `node tools/regexp-proof/scan.ts <test262 checkout> [-v] [directories...]` runs the pass alone over test262's RegExp tests (default `test/built-ins/RegExp`, `test/language/literals/regexp` and their `test/annexB` counterparts) and counts negative tests it misses and valid tests it flags, separating tests TypeScript's parser already rejects (the CLI reports those as parse-phase SyntaxErrors); `-v` lists them. Result on Node 26.13 (ICU 78.3, Unicode 17): 2193 files; 380 negative, of which 19 TypeScript's parser rejects and 0 are missed; 1813 valid, 0 flagged.
- `node tools/regexp-proof/differential.ts <test262 checkout>` compares every distinct regular expression literal and string-literal `RegExp(...)` pattern in test262 with the verdict of the RegExp engine running the tool. Result on Node 26.13 (ICU 78.3, Unicode 17): 5749 patterns, all agree.
- `node tools/regexp-proof/fuzz.ts <count> <seed>` does the same for random patterns built from regex-significant pieces, each without flags and with `u` and `v`. Result for `1000000 1` on Node 26.13: 3,000,000 checks, no disagreement (44 s on edamame).

The engine running the tools is the reference for these checks. tsnc consults the engine only for the Unicode data above, never for the grammar or the early-error rules.

## Negative tests

`negative` is `null` unless the diagnostic is what a test262 negative test expects. `{"phase": "parse", "type": "SyntaxError"}` is given to every early error from the pass, to every syntax error from the TypeScript parser, and to every checker diagnostic in `packages/tsnc/src/negative-codes.ts`, one table keyed by TS code:

| TS code | meaning |
| --- | --- |
| 1013, 1014, 1048, 1054, 1186, 2462 | rest parameter or element not last, with a trailing comma or initializer; getter with parameters |
| 1100, 1101, 1102, 1210, 1212, 1213, 1214, 1215, 1262, 1346, 1347 | strict-mode rules: `with`, `delete x`, `eval`/`arguments`, reserved words, `"use strict"` with a non-simple parameter list |
| 1103, 1163, 1308, 1359, 2523 | `for await`, `return`, `yield` or `await` where they are not allowed |
| 1104, 1105, 1107, 1113, 1114, 1115, 1116 | `break`, `continue`, labels and `default` clauses |
| 1155, 1190, 1091, 1492 | missing or forbidden initializers in `const`, `for-of`, `for-in` and `using` declarations |
| 1198, 1199 | invalid Unicode escapes |
| 1121, 1487, 1488, 1489 | legacy octal and leading-zero literals and escapes in strict code (the TypeScript fork reports them only there) |
| 1232, 1258, 2528 | `import` or `export default` in the wrong place, more than one default export |
| 1325, 1358, 1450 | spread or extra arguments in dynamic import, tagged template in an optional chain |
| 1499, 1500, 1506, 1515, 1516, 1518, 1522, 1528, 1531, 1532 | regular expression syntax errors that do not depend on the Unicode data or the target |
| 1547, 1548 | `using` in a `case` clause |
| 2357, 2364, 2406, 2487, 2777, 2779 | invalid assignment, increment or `for-in`/`for-of` targets |
| 2392, 2660, 2804, 2815, 17012, 18006, 18011, 18012, 18016 | class and `super` rules, private names, `arguments` in a field, `new.foo` |
| 2480, 2492 | `let` as a name, catch parameter redeclared |

`{"phase": "resolution", "type": "SyntaxError"}` is given to TS2305, TS2307 and TS2792 (a module or a named export cannot be resolved).

All other diagnostics, including type errors, have `negative: null`.

Codes that also cover legal JavaScript are left out of the table: TS1108 (`return` outside a function, legal at the top of CommonJS code, D174), TS1117 (duplicate properties; only a duplicate `__proto__` is an error), TS2300 and TS2393 (duplicate identifiers and functions, legal for `var` and sloppy functions) and TS2451 (redeclared block-scoped variable, legal for Annex B block functions). The early-error pass decides these cases from the spec.

### Gap check

`node harness/test262/negative-gap.ts [--suite <test262 checkout>]` runs every test262 test with `negative.phase` parse or resolution through the tsnc frontend and fails if the result differs from `harness/test262/negative-gap.json`; `--update` rewrites the record. Tests run as JavaScript (D147): non-module variants as a `.js` file with `--goal=script`, in sloppy and strict mode (strict by a `"use strict"` prologue), module variants as a `.mjs` file with `--goal=module`, which also covers their fixtures (D194). The goal of the `.js` variants follows Node's rules (D174), which is open for test262's script tests (EE9). The tool loads no TypeScript lib files and sets no strictness option.

The record lists the negative variants tsnc still accepts (`gaps`, with the TS codes or `ES:<clause id>` they got), and fails when a variant reports a parse-phase table code with no tsnc early error containing it (`unownedTableCodes`, D132, D172). Accepted negatives that a user decision keeps are listed under `divergences` with that decision (D148: `await` in a class field initializer follows the spec; one staging test expects otherwise). The tool also runs the valid tests of `positives.directories` and records every one tsnc rejects (`falsePositives`), except valid tests of proposals listed under "Proposed language features" in test262's `features.txt`, which are correct rejections (`proposalRejections`, D145). It also records valid tests that report a code that covers legal JavaScript too (`ambiguousCodes`), and tests with invalid frontmatter (`invalidMetadata`). `decisions` states each decision the record depends on.

`sources` fingerprints the files that decide the result (the pass, the TS code table, the frontend, the diagnostic conversion, the gap tool) and the TypeScript version. It also records the test262 commit the run used. `harness/test262/negative-gap-record.test.ts`, part of `npm test`, recomputes the fingerprint with the test262 commit pinned by the submodule and fails when the committed record does not match, so the record cannot drift. The file list lives once, in `harness/test262/fingerprint.ts`.

On edamame the whole check runs as one qd job: `tools/qd/submit-tsnc-full.sh <job id> <worktree> <branch> <test262 checkout> <results dir>` queues `tools/qd/tsnc-full.sh`, which fetches the branch, builds, re-records the gap, runs the gap check and the full `npm test`, and leaves `negative-gap.json` and `npmtest.log` in the results directory.

An early error in a module reached only through `import()` is a warning with `negative: null` and a note that the module compiles to a stub whose import rejects with that SyntaxError (D173). Linking errors stay compile errors wherever the module is reached from.

## Human format

```
warning[TS2322]: Type 'string' is not assignable to type 'number'.
 --> src/main.ts:1:7
  |
1 | const n: number = 'no';
  |       ^

error: code generation is not implemented

error: aborting due to 1 previous error; 1 warning emitted
```
