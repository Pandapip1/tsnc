# tsnc diagnostics (D33)

`tsnc --error-format=json` writes one JSON object per line to stderr. The schema is rustc's JSON diagnostic schema, plus two additions that rustc consumers ignore: an LSP range on every span and a `negative` field on every diagnostic. `--error-format=human` (the default) writes the `rendered` text of each diagnostic.

Every run that fails ends with one more diagnostic, `aborting due to N previous error(s)`, with no code and no spans, as rustc does. Exit status: 1 when diagnostics were reported, 2 for a command line error, 0 for help.

## Diagnostic

| field | type | meaning |
| --- | --- | --- |
| `$message_type` | `"diagnostic"` | always |
| `message` | string | first line of the TypeScript message |
| `code` | `{code: "TS2322", explanation: null}` or `null` | TypeScript error number with a `TS` prefix; `null` for tsnc's own diagnostics |
| `level` | `"error"`, `"warning"`, `"note"`, `"help"` | TypeScript categories Error, Warning, Message, Suggestion |
| `spans` | array of span | primary location first; empty for diagnostics without a location |
| `children` | array of child | the rest of a TypeScript message chain as `note`s, then TypeScript related information |
| `rendered` | string | the human format, ending in a newline |
| `negative` | `{phase, type}` or `null` | what a test262 negative test needs, see below |

A child has `message`, `code` (`null`), `level`, `spans`, `children` (always empty) and `rendered` (`null`).

## Span

rustc fields: `file_name` (as given to tsnc), `byte_start` and `byte_end` (UTF-8 byte offsets, end exclusive), `line_start`, `line_end`, `column_start`, `column_end` (all 1-based; columns count Unicode scalar values; end exclusive), `is_primary`, `text` (the first line of the span as `{text, highlight_start, highlight_end}`, columns 1-based), and `label`, `suggested_replacement`, `suggestion_applicability`, `expansion` (always `null`).

Addition: `range`, an LSP range: `{start: {line, character}, end: {line, character}}`, `line` 0-based, `character` 0-based in UTF-16 code units, end exclusive.

## Negative tests

`negative` is `null` unless the diagnostic is what a test262 negative test expects:

- `{"phase": "parse", "type": "SyntaxError"}` for every syntax error reported by the TypeScript parser.
- `{"phase": "resolution", "type": "SyntaxError"}` for TS2305, TS2307 and TS2792 (a module or a named export cannot be resolved).

All other diagnostics, including type errors, have `negative: null`. How the checker's early errors map to test262 phases is not decided.

## Human format

```
error[TS2322]: Type 'string' is not assignable to type 'number'.
 --> src/main.ts:1:7
  |
1 | const n: number = 'no';
  |       ^

error: aborting due to 1 previous error
```
