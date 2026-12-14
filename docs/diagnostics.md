# tsnc diagnostics (D33)

`tsnc --error-format=json` writes one JSON object per line to stderr. The schema is rustc's JSON diagnostic schema, plus two additions that rustc consumers ignore: an LSP range on every span and a `negative` field on every diagnostic. `--error-format=human` (the default) writes the `rendered` text of each diagnostic.

Every run that reports errors or warnings ends with one more diagnostic, with no code and no spans, as rustc does: `aborting due to N previous error(s); M warning(s) emitted`, or `M warning(s) emitted` when there are no errors. Exit status: 1 when diagnostics were reported, 2 for a command line error, 0 for help.

## Diagnostic

| field | type | meaning |
| --- | --- | --- |
| `$message_type` | `"diagnostic"` | always |
| `message` | string | first line of the TypeScript message |
| `code` | `{code: "TS2322", explanation: null}` or `null` | TypeScript error number with a `TS` prefix; `null` for tsnc's own diagnostics |
| `level` | `"error"`, `"warning"`, `"note"`, `"help"` | TypeScript categories Error, Warning, Message, Suggestion; checker errors are `warning` unless fatal, see below |
| `spans` | array of span | primary location first; empty for diagnostics without a location |
| `children` | array of child | the rest of a TypeScript message chain as `note`s, then TypeScript related information |
| `rendered` | string | the human format, ending in a newline |
| `negative` | `{phase, type}` or `null` | what a test262 negative test needs, see below |

A child has `message`, `code` (`null`), `level`, `spans`, `children` (always empty) and `rendered` (`null`).

## Span

rustc fields: `file_name` (as given to tsnc), `byte_start` and `byte_end` (UTF-8 byte offsets, end exclusive), `line_start`, `line_end`, `column_start`, `column_end` (all 1-based; columns count Unicode scalar values; end exclusive), `is_primary`, `text` (the first line of the span as `{text, highlight_start, highlight_end}`, columns 1-based), and `label`, `suggested_replacement`, `suggestion_applicability`, `expansion` (always `null`).

Addition: `range`, an LSP range: `{start: {line, character}, end: {line, character}}`, `line` 0-based, `character` 0-based in UTF-16 code units, end exclusive.

## Which diagnostics are fatal (D70)

tsnc behaves like tsc:

- Syntax errors, tsconfig errors, compiler option errors and JS early errors (the table below) are `error` and stop compilation.
- All other checker errors (type errors) are `warning`. Compilation goes on, so the run ends with the code generation diagnostic.
- `noEmitOnError: true` in the tsconfig turns type errors into `error` and stops compilation before code generation. It is the only tsconfig option tsnc reads for this; every other option (`strict`, `skipLibCheck`, `target`, ...) only changes which diagnostics the TypeScript checker produces. `noEmit` is forced on, because tsnc never emits JavaScript.

## Negative tests

`negative` is `null` unless the diagnostic is what a test262 negative test expects. `{"phase": "parse", "type": "SyntaxError"}` is given to every syntax error from the TypeScript parser and to every checker diagnostic in `packages/tsnc/src/early-errors.ts`, one table keyed by TS code:

| TS code | meaning |
| --- | --- |
| 1013, 1014, 1048, 1054, 1186, 2462 | rest parameter or element not last, with a trailing comma or initializer; getter with parameters |
| 1100, 1101, 1102, 1210, 1212, 1213, 1214, 1215, 1262, 1346, 1347 | strict-mode rules: `with`, `delete x`, `eval`/`arguments`, reserved words, `"use strict"` with a non-simple parameter list |
| 1103, 1108, 1163, 1308, 1359, 2523 | `for await`, `return`, `yield` or `await` where they are not allowed |
| 1104, 1105, 1107, 1113, 1114, 1115, 1116 | `break`, `continue`, labels and `default` clauses |
| 1155, 1190, 1091, 1492 | missing or forbidden initializers in `const`, `for-of`, `for-in` and `using` declarations |
| 1198, 1199 | invalid Unicode escapes |
| 1232, 1258, 2528 | `import` or `export default` in the wrong place, more than one default export |
| 1325, 1358, 1450 | spread or extra arguments in dynamic import, tagged template in an optional chain |
| 1499, 1500, 1506, 1515, 1516, 1518, 1522, 1528, 1531, 1532 | regular expression syntax errors that do not depend on the Unicode data or the target |
| 1547, 1548 | `using` in a `case` clause |
| 2357, 2364, 2406, 2487, 2777, 2779 | invalid assignment, increment or `for-in`/`for-of` targets |
| 2392, 2660, 2804, 2815, 17012, 18006, 18011, 18012, 18016 | class and `super` rules, private names, `arguments` in a field, `new.foo` |
| 2480, 2492 | `let` as a name, catch parameter redeclared |

`{"phase": "resolution", "type": "SyntaxError"}` is given to TS2305, TS2307 and TS2792 (a module or a named export cannot be resolved).

All other diagnostics, including type errors, have `negative: null`.

Codes that also cover legal JavaScript are left out of the table on purpose: TS1117 (duplicate properties; only a duplicate `__proto__` is an error), TS2300 and TS2393 (duplicate identifiers and functions, legal for `var` and sloppy functions) and TS2451 (redeclared block-scoped variable, legal for Annex B block functions). Whether to tell these apart with our own check is an open question.

### Gap check

`node harness/test262/negative-gap.ts [--suite <test262 checkout>]` runs every test262 test with `negative.phase` parse or resolution through the tsnc frontend, in sloppy and strict mode (module tests as modules), and fails if the result differs from `harness/test262/negative-gap.json`. That file records the tests tsnc still accepts, with the TS codes reported for them. `--update` rewrites it. The tool loads no TypeScript lib files and sets `alwaysStrict: false` (with `ignoreDeprecations: "6.0"`, since TypeScript 6.0 deprecates sloppy mode) so that sloppy tests really run sloppy. It also runs the valid tests of the directories listed in `positives.directories` and records every one that tsnc rejects (`falsePositives`, mostly TypeScript parser limits such as TS1260 and TS1005) and every one that reports a code that also covers legal JavaScript (`ambiguousCodes`). Tests whose frontmatter is invalid (the harness runner calls this `invalid-metadata`) are listed under `invalidMetadata`.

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
