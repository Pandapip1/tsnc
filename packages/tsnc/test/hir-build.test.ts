/*
How the frontend to HIR₀ can break, and what this file checks:
- a supported program lowers to the wrong HIR (each program is compared with its full expected text form);
- the output is not valid HIR₀ (every built module must pass verifyHir with no diagnostics);
- let/const lose their SSA form at joins and loops (phis where values merge, none where they do not);
- strictness decides the wrong function kind or tail-call form (one source compiled under both rules);
- machine values from intrinsics reach JS operands, or JS values reach machine operands (D126 errors, not invalid HIR);
- an unsupported construct is silently dropped or lowered wrongly instead of the D126 error with its span;
- one error hides the others (every unsupported construct in a file is reported).
*/
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import ts from "typescript";
import { joinObj } from "../src/hir-build/hints.js";
import { buildHir } from "../src/hir-build/index.js";
import type { SourceKind } from "../src/hir-build/index.js";
import { intrinsicId, printHir, shapeId, verifyHirModule } from "../src/ir/index.js";
import type { IntrinsicDef } from "../src/ir/index.js";

const PURE = { throws: false, allocates: false, reads: false, writes: false };
const I32 = { k: "machine", m: "i32" } as const;

const INTRINSICS: readonly IntrinsicDef[] = [
  { id: intrinsicId(0), name: "zero32", params: [], result: I32, effects: PURE, lower: { k: "llvm", name: "zero32" } },
  { id: intrinsicId(1), name: "add32", params: [I32, I32], result: I32, effects: PURE, lower: { k: "llvm", name: "add32" } },
  { id: intrinsicId(2), name: "print32", params: [I32], result: null, effects: { ...PURE, writes: true }, lower: { k: "runtime", name: "print32" } },
  { id: intrinsicId(3), name: "lt32", params: [I32, I32], result: { k: "machine", m: "i1" }, effects: PURE, lower: { k: "llvm", name: "lt32" } },
];

const DECLARATIONS = `declare module "tsnc:intrinsics" {
  const machineBrand: unique symbol;
  export type i1 = number & { readonly [machineBrand]: "i1" };
  export type i32 = number & { readonly [machineBrand]: "i32" };
  export function zero32(): i32;
  export function add32(a0: i32, a1: i32): i32;
  export function print32(a0: i32): void;
  export function lt32(a0: i32, a1: i32): i1;
}
declare const console: { log(...args: unknown[]): void };
`;

const DIR = "/virtual";
const DECL_PATH = `${DIR}/env.d.ts`;
const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  lib: ["lib.es2022.d.ts"],
  types: [],
  strict: true,
  allowJs: true,
  noEmit: true,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
};

const libFiles = new Map<string, ts.SourceFile>();
const base = ts.createCompilerHost(OPTIONS, true);

const programOf = (files: ReadonlyMap<string, string>): ts.Program => {
  const host: ts.CompilerHost = {
    ...base,
    getCurrentDirectory: () => DIR,
    fileExists: (name) => files.has(name) || base.fileExists(name),
    readFile: (name) => files.get(name) ?? base.readFile(name),
    getSourceFile: (name, version) => {
      const text = files.get(name);
      if (text !== undefined) return ts.createSourceFile(name, text, version, true);
      const cached = libFiles.get(name);
      if (cached !== undefined) return cached;
      const loaded = base.getSourceFile(name, version);
      if (loaded !== undefined) libFiles.set(name, loaded);
      return loaded;
    },
  };
  return ts.createProgram({ rootNames: [...files.keys()], options: OPTIONS, host });
};

const SCRIPT: SourceKind = { goal: "script", strictness: "strict" };
const SLOPPY: SourceKind = { goal: "script", strictness: "spec" };
const MODULE: SourceKind = { goal: "module" };

const build = (source: string, kind: SourceKind, modulePath = "src/main.ts") => {
  const path = `${DIR}/${modulePath}`;
  const program = programOf(new Map([[path, source], [DECL_PATH, DECLARATIONS]]));
  const file = program.getSourceFile(path);
  assert.ok(file !== undefined);
  return { result: buildHir([{ file, modulePath, kind }], program.getTypeChecker(), INTRINSICS), program };
};

const typeErrors = (program: ts.Program): readonly string[] =>
  ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));

const hirOf = (source: string, kind: SourceKind, modulePath?: string, typeChecked = true): string => {
  const { result, program } = build(source, kind, modulePath);
  if (typeChecked) assert.deepEqual(typeErrors(program), []);
  assert.equal(result.kind, "ok", result.kind === "err" ? result.error.map((d) => d.message).join("\n") : "");
  if (result.kind !== "ok") return "";
  assert.deepEqual(verifyHirModule(result.value.module, { strings: result.value.strings, intrinsics: INTRINSICS }), []);
  return printHir(result.value.strings, result.value.module);
};

const table = (name: string, rows: readonly string[]): string => (rows.length === 0 ? `${name} []\n` : `${name} [\n${rows.map((r) => `  ${r}`).join(",\n")}\n]\n`);

const expected = (strings: readonly string[], files: readonly string[], bindings: readonly string[], funcs: readonly string[]): string => {
  const head =
    "hir\n" +
    table("strings", strings.map((s) => `s${JSON.stringify(s)}`)) +
    table("files", files) +
    table("bindings", bindings) +
    "shapes []\nicSites []\nenvLayouts []\nevalContracts []\nassumptions []\nheapLocs []\n";
  const fns = funcs.map((f) => `\n${f}`).join("");
  return `${head}\ngeneric\n${fns}\nfuncs\n${fns}`;
};

const PARAMS = "%0: js(prims={} obj=callable), %1: value, %2: value";
const NUMBER = "hint=js(prims={int32,double} obj=none)";
const BOOLEAN = "hint=js(prims={boolean} obj=none)";
const STRING = "hint=js(prims={string} obj=none)";
const CALLABLE = "hint=js(prims={} obj=callable)";

describe("frontend to HIR₀", () => {
  test("the U1 skeleton program", () => {
    const source = 'console.log(1 + 2);\nconsole.log("a" + "b");\n';
    assert.equal(
      hirOf(source, SCRIPT),
      expected(
        ["src/main.ts", "console", "log", "a", "b"],
        ['(id=file0 path=s"src/main.ts" importsIntrinsics=false)'],
        [],
        [
          `func fn0 stage=generic name=s"src/main.ts" kind=script restParam=false captures=[] span=@0:0..44 {
  params (${PARAMS})
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b0 after=1 live=[]),
    (id=r2 block=b0 after=2 live=[%3]),
    (id=r3 block=b0 after=3 live=[%3, %4]),
    (id=r4 block=b0 after=6 live=[%3, %4, %7]),
    (id=r5 block=b0 after=7 live=[]),
    (id=r6 block=b0 after=8 live=[%9]),
    (id=r7 block=b0 after=9 live=[%9, %10]),
    (id=r8 block=b0 after=12 live=[%9, %10, %13]),
    (id=r9 block=b0 after=13 live=[])
  ]
b0: handler=none
  globalDeclare decls=[] @0:0..44
  %3 = globalLoad s"console", false @0:0..7
  %4 = getProp %3 key=name(s=s"log") ${CALLABLE} @0:0..11
  %5 = number 1 @0:12..13
  %6 = number 2 @0:16..17
  %7 = binary "+", %5, %6 ${NUMBER} @0:12..17
  %8 = call %4, %3 args=[(v=%7 spread=false)] @0:0..18
  %9 = globalLoad s"console", false @0:20..27
  %10 = getProp %9 key=name(s=s"log") ${CALLABLE} @0:20..31
  %11 = string s"a" @0:32..35
  %12 = string s"b" @0:38..41
  %13 = binary "+", %11, %12 ${STRING} @0:32..41
  %14 = call %10, %9 args=[(v=%13 spread=false)] @0:20..42
  %15 = undefined @0:0..44
  return %15
}
`,
        ],
      ),
    );
  });

  test("a while loop gives its variable a phi and a parameter none", () => {
    const source = "function count(n: number) {\n  let i = 0;\n  while (i < n) {\n    i = i + 1;\n  }\n  return i;\n}\ncount(3);\n";
    assert.equal(
      hirOf(source, SCRIPT),
      expected(
        ["src/main.ts", "count", "n", "i"],
        ['(id=file0 path=s"src/main.ts" importsIntrinsics=false)'],
        ['(id=bind0 name=s"count" kind=function home=global)', '(id=bind1 name=s"n" kind=param home=ssa)', '(id=bind2 name=s"i" kind=let home=ssa)'],
        [
          `func fn0 stage=generic name=s"src/main.ts" kind=script restParam=false captures=[] span=@0:0..102 {
  params (${PARAMS})
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b0 after=2 live=[]),
    (id=r2 block=b0 after=3 live=[%4]),
    (id=r3 block=b0 after=6 live=[])
  ]
b0: handler=none
  %3 = closure fn1 captures=[] home=none @0:0..91
  globalDeclare decls=[(name=s"count" kind=function fn=%3)] @0:0..102
  %4 = globalLoad s"count", false ${CALLABLE} @0:92..97
  %5 = number 3 @0:98..99
  %6 = undefined @0:92..100
  %7 = call %4, %6 args=[(v=%5 spread=false)] ${NUMBER} @0:92..100
  %8 = undefined @0:0..102
  return %8
}
`,
          `func fn1 stage=generic name=s"count" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[] span=@0:0..91 {
  params (${PARAMS}, %3: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[%3]),
    (id=r1 block=b1 after=0 live=[%3, %5]),
    (id=r2 block=b1 after=1 live=[%3, %5, %6]),
    (id=r3 block=b2 after=2 live=[%3, %9])
  ]
b0: handler=none
  %4 = number 0 @0:38..39
  jump b1
b1: handler=none
  %5 = phi value [b0: %4, b2: %9]
  %6 = binary "<", %5, %3 ${BOOLEAN} @0:50..55
  %7 = toBoolean %6 @0:50..55
  branch %7, b2, b3
b2: handler=none
  %8 = number 1 @0:71..72
  %9 = binary "+", %5, %8 ${NUMBER} @0:67..72
  jump b1
b3: handler=none
  return %5
}
`,
        ],
      ),
    );
  });

  const CALLS = "function id(a) {\n  return a;\n}\nfunction call(b) {\n  return id(b);\n}\ncall(1);\n";
  const callsTop = `func fn0 stage=generic name=s"src/main.js" kind=script restParam=false captures=[] span=@0:0..77 {
  params (${PARAMS})
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b0 after=3 live=[]),
    (id=r2 block=b0 after=4 live=[%5]),
    (id=r3 block=b0 after=7 live=[])
  ]
b0: handler=none
  %3 = closure fn1 captures=[] home=none @0:0..30
  %4 = closure fn2 captures=[] home=none @0:31..67
  globalDeclare decls=[(name=s"id" kind=function fn=%3), (name=s"call" kind=function fn=%4)] @0:0..77
  %5 = globalLoad s"call", false ${CALLABLE} @0:68..72
  %6 = number 1 @0:73..74
  %7 = undefined @0:68..75
  %8 = call %5, %7 args=[(v=%6 spread=false)] @0:68..75
  %9 = undefined @0:0..77
  return %9
}
`;
  const callsTables = [
    ["src/main.js", "id", "call", "a", "b"],
    ['(id=file0 path=s"src/main.js" importsIntrinsics=false)'],
    [
      '(id=bind0 name=s"id" kind=function home=global)',
      '(id=bind1 name=s"call" kind=function home=global)',
      '(id=bind2 name=s"a" kind=param home=ssa)',
      '(id=bind3 name=s"b" kind=param home=ssa)',
    ],
  ] as const;
  const idFunc = (strict: boolean): string => `func fn1 stage=generic name=s"id" kind=normal(strict=${strict} thisMode=${strict ? "strict" : "sloppy"} constructorKind=base) restParam=false captures=[] span=@0:0..30 {
  params (${PARAMS}, %3: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[%3])
  ]
b0: handler=none
  return %3
}
`;

  test("a call in tail position of strict code is a tailCall terminator", () => {
    assert.equal(
      hirOf(CALLS, SCRIPT, "src/main.js"),
      expected(...callsTables, [
        callsTop,
        idFunc(true),
        `func fn2 stage=generic name=s"call" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[] span=@0:31..67 {
  params (${PARAMS}, %3: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[%3]),
    (id=r1 block=b0 after=1 live=[%3, %4])
  ]
b0: handler=none
  %4 = globalLoad s"id", false ${CALLABLE} @0:59..61
  %5 = undefined @0:59..64
  tailCall %4, %5 args=[(v=%3 spread=false)]
}
`,
      ]),
    );
  });

  test("the same call in sloppy code is a call and a return", () => {
    assert.equal(
      hirOf(CALLS, SLOPPY, "src/main.js"),
      expected(...callsTables, [
        callsTop,
        idFunc(false),
        `func fn2 stage=generic name=s"call" kind=normal(strict=false thisMode=sloppy constructorKind=base) restParam=false captures=[] span=@0:31..67 {
  params (${PARAMS}, %3: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[%3]),
    (id=r1 block=b0 after=1 live=[%3, %4]),
    (id=r2 block=b0 after=3 live=[%6])
  ]
b0: handler=none
  %4 = globalLoad s"id", false ${CALLABLE} @0:59..61
  %5 = undefined @0:59..64
  %6 = call %4, %5 args=[(v=%3 spread=false)] @0:59..64
  return %6
}
`,
      ]),
    );
  });

  test("intrinsic imports lower to intrinsic ops and machine values join in machine phis", () => {
    const source =
      'import { add32, print32, zero32 } from "tsnc:intrinsics";\nlet x = zero32();\nfor (let i = 0; i < 3; i = i + 1) {\n  x = add32(x, x);\n}\nprint32(x);\n';
    assert.equal(
      hirOf(source, MODULE),
      expected(
        ["src/main.ts", "x", "i"],
        ['(id=file0 path=s"src/main.ts" importsIntrinsics=true)'],
        ['(id=bind0 name=s"x" kind=let home=ssa)', '(id=bind1 name=s"i" kind=let home=ssa)'],
        [
          `func fn0 stage=generic name=s"src/main.ts" kind=module(topLevelAwait=false) restParam=false captures=[] span=@0:0..145 {
  params (${PARAMS})
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b1 after=0 live=[%5, %6]),
    (id=r2 block=b1 after=2 live=[%5, %6, %8]),
    (id=r3 block=b3 after=1 live=[]),
    (id=r4 block=b4 after=2 live=[%10, %14])
  ]
b0: handler=none
  %3 = intrinsic intr0 args=[] @0:66..74
  %4 = number 0 @0:89..90
  jump b1
b1: handler=none
  %5 = phi value [b0: %4, b4: %14]
  %6 = phi machine(m=i32) [b0: %3, b4: %10]
  %7 = number 3 @0:96..97
  %8 = binary "<", %5, %7 ${BOOLEAN} @0:92..97
  %9 = toBoolean %8 @0:92..97
  branch %9, b2, b3
b2: handler=none
  %10 = intrinsic intr1 args=[%6, %6] @0:118..129
  jump b4
b3: handler=none
  intrinsic intr2 args=[%6] @0:133..143
  %11 = undefined @0:133..143
  %12 = undefined @0:0..145
  return %12
b4: handler=none
  %13 = number 1 @0:107..108
  %14 = binary "+", %5, %13 ${NUMBER} @0:103..108
  jump b1
}
`,
        ],
      ),
    );
  });

  test("if without else joins in a phi; a loop with break and continue; code after return makes no blocks", () => {
    const source =
      "function f(c: boolean) {\n  let v = 1;\n  if (c) {\n    v = 2;\n  }\n  for (;;) {\n    if (c) break;\n    continue;\n  }\n  return v;\n  v = 3;\n}\nf(true);\n";
    assert.equal(
      hirOf(source, SCRIPT, "src/main.ts", false),
      expected(
        ["src/main.ts", "f", "c", "v"],
        ['(id=file0 path=s"src/main.ts" importsIntrinsics=false)'],
        ['(id=bind0 name=s"f" kind=function home=global)', '(id=bind1 name=s"c" kind=param home=ssa)', '(id=bind2 name=s"v" kind=let home=ssa)'],
        [
          `func fn0 stage=generic name=s"src/main.ts" kind=script restParam=false captures=[] span=@0:0..145 {
  params (${PARAMS})
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b0 after=2 live=[]),
    (id=r2 block=b0 after=3 live=[%4]),
    (id=r3 block=b0 after=6 live=[])
  ]
b0: handler=none
  %3 = closure fn1 captures=[] home=none @0:0..135
  globalDeclare decls=[(name=s"f" kind=function fn=%3)] @0:0..145
  %4 = globalLoad s"f", false ${CALLABLE} @0:136..137
  %5 = bool true @0:138..142
  %6 = undefined @0:136..143
  %7 = call %4, %6 args=[(v=%5 spread=false)] ${NUMBER} @0:136..143
  %8 = undefined @0:0..145
  return %8
}
`,
          `func fn1 stage=generic name=s"f" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[] span=@0:0..135 {
  params (${PARAMS}, %3: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[%3]),
    (id=r1 block=b3 after=0 live=[%3, %7])
  ]
b0: handler=none
  %4 = number 1 @0:35..36
  %5 = toBoolean %3 @0:44..45
  branch %5, b1, b2
b1: handler=none
  %6 = number 2 @0:57..58
  jump b2
b2: handler=none
  %7 = phi value [b0: %4, b1: %6]
  jump b3
b3: handler=none
  %8 = toBoolean %3 @0:85..86
  branch %8, b4, b5
b4: handler=none
  jump b6
b5: handler=none
  jump b3
b6: handler=none
  return %7
}
`,
        ],
      ),
    );
  });

  test("type-only exports lower to nothing", () => {
    const { result } = build("export interface I {\n  a: number;\n}\nexport type T = number;\nconsole.log(1);\n", MODULE);
    assert.equal(result.kind, "ok");
    if (result.kind !== "ok") return;
    assert.deepEqual(verifyHirModule(result.value.module, { strings: result.value.strings, intrinsics: INTRINSICS }), []);
    assert.deepEqual(
      result.value.module.generic.flatMap((f) => f.graph.blocks.flatMap((b) => b.insts.map((i) => i.op.op))),
      ["globalLoad", "getProp", "number", "call", "undefined"],
    );
  });
});

describe("hint object facts join", () => {
  test("shapes take the union, sorted", () => {
    assert.deepEqual(
      joinObj({ k: "shapes", shapes: [shapeId(3), shapeId(1)] }, { k: "shapes", shapes: [shapeId(2), shapeId(3)] }),
      { k: "shapes", shapes: [shapeId(1), shapeId(2), shapeId(3)] },
    );
  });
  test("typed arrays keep a shared element kind", () => {
    assert.deepEqual(joinObj({ k: "typedArray", elem: "u8" }, { k: "typedArray", elem: "u8" }), { k: "typedArray", elem: "u8" });
  });
  test("typed arrays with different element kinds become anyObject", () => {
    assert.deepEqual(joinObj({ k: "typedArray", elem: "u8" }, { k: "typedArray", elem: "f64" }), { k: "anyObject" });
  });
  test("different facts become anyObject and null is the identity", () => {
    assert.deepEqual(joinObj({ k: "callable" }, { k: "array" }), { k: "anyObject" });
    assert.deepEqual(joinObj(null, { k: "array" }), { k: "array" });
    assert.deepEqual(joinObj({ k: "callable" }, null), { k: "callable" });
  });
});

describe("object hints the checker cannot prove are never primitives", () => {
  const hintsOf = (source: string): readonly (string | null)[] => {
    const { result } = build(source, SCRIPT);
    assert.equal(result.kind, "ok");
    if (result.kind !== "ok") return [];
    return result.value.module.generic.flatMap((f) =>
      f.graph.blocks.flatMap((b) => b.insts.flatMap((i) => (i.op.op === "globalLoad" ? [i.hint === null ? null : JSON.stringify(i.hint)] : []))),
    );
  };
  test("plain object, {}, Object and interface types get no hint; callables, arrays, object and unions with null do", () => {
    assert.deepEqual(
      hintsOf(
        "declare const p: { a: number };\ndeclare const e: {};\ndeclare const o: Object;\ninterface L { length: number }\ndeclare const l: L;\n" +
          "declare const f: () => void;\ndeclare const a: number[];\ndeclare const n: object;\ndeclare const u: number[] | null;\n" +
          "p;\ne;\no;\nl;\nf;\na;\nn;\nu;\n",
      ),
      [
        null,
        null,
        null,
        null,
        JSON.stringify({ k: "js", prims: 0, obj: { k: "callable" } }),
        JSON.stringify({ k: "js", prims: 0, obj: { k: "array" } }),
        JSON.stringify({ k: "js", prims: 0, obj: { k: "anyObject" } }),
        JSON.stringify({ k: "js", prims: 2, obj: { k: "array" } }),
      ],
    );
  });
});

type Expectation = { readonly message: string; readonly text: string };

const errorsOf = (source: string, kind: SourceKind, modulePath?: string): readonly Expectation[] => {
  const { result } = build(source, kind, modulePath);
  assert.equal(result.kind, "err");
  if (result.kind !== "err") return [];
  return result.error.map((d) => {
    const span = d.spans[0];
    assert.ok(span !== undefined);
    return { message: d.message, text: source.slice(span.byte_start, span.byte_end) };
  });
};

const nyi = (construct: string, text: string): Expectation => ({ message: `not yet implemented: ${construct}`, text });

describe("constructs outside the U1 subset are D126 errors", () => {
  const cases: readonly (readonly [string, string, SourceKind, readonly Expectation[]])[] = [
    ["var", "var x = 1;\n", SCRIPT, [nyi("var declaration", "var x = 1")]],
    ["script-level let and const", "let x = 1;\nconst y = 2;\n", SCRIPT, [nyi("script-level lexical binding", "x = 1"), nyi("script-level lexical binding", "y = 2")]],
    [
      "a JS parameter passed to a machine operand (HB3)",
      'import { add32 } from "tsnc:intrinsics";\nimport type { i32 } from "tsnc:intrinsics";\nfunction f(x: i32) {\n  return add32(x, x);\n}\n',
      MODULE,
      [nyi("conversion from a JS value to i32", "x"), nyi("conversion from a JS value to i32", "x"), nyi("conversion from i32 to a JS value", "add32(x, x)")],
    ],
    ["module-level self-recursion (HB4)", "function f(n: number): number {\n  return f(n);\n}\n", MODULE, [nyi("closure capture of f", "f")]],
    ["class", "class A {}\n", SCRIPT, [nyi("class declaration", "class A {}")]],
    ["arrow function", "const f = () => 1;\n", MODULE, [nyi("arrow function", "() => 1")]],
    ["object literal", "const o = {};\n", MODULE, [nyi("object literal expression", "{}")]],
    ["array literal", "const a = [1];\n", MODULE, [nyi("array literal expression", "[1]")]],
    ["template", "const s = `t`;\n", MODULE, [nyi("no substitution template literal", "`t`")]],
    ["increment", "let n = 0;\nn++;\n", MODULE, [nyi("increment", "n++")]],
    ["logical and", "const b = true && false;\n", MODULE, [nyi("&& operator", "&&")]],
    ["property assignment", "const g = globalThis;\ng.x = 1;\n", MODULE, [nyi("property assignment", "g.x")]],
    ["this", "function f() {\n  return this;\n}\n", SLOPPY, [nyi("this", "this")]],
    ["arguments", "function f() {\n  return arguments;\n}\n", SLOPPY, [nyi("arguments object", "arguments")]],
    ["closure capture", "function f() {\n  let y = 1;\n  function g() {\n    return y;\n  }\n  return g();\n}\n", SCRIPT, [nyi("closure capture of y", "y")]],
    ["labelled loop", "a: while (true) {\n  break a;\n}\n", SCRIPT, [nyi("labeled statement", "a: while (true) {\n  break a;\n}")]],
    ["CommonJS", "console.log(1);\n", { goal: "commonjs", strictness: "strict" }, [nyi("CommonJS module", "console.log(1);\n")]],
    ["machine operand from a JS value", 'import { add32, zero32 } from "tsnc:intrinsics";\nimport type { i32 } from "tsnc:intrinsics";\nadd32(zero32(), 1 as i32);\n', MODULE, [nyi("conversion from a JS value to i32", "1 as i32")]],
    ["machine condition", 'import { lt32, zero32 } from "tsnc:intrinsics";\nif (lt32(zero32(), zero32())) {\n}\n', MODULE, [nyi("conversion from i1 to a JS value", "lt32(zero32(), zero32())")]],
    ["machine value into a JS call", 'import { zero32 } from "tsnc:intrinsics";\nconsole.log(zero32());\n', MODULE, [nyi("conversion from i32 to a JS value", "zero32()")]],
    ["intrinsic as a value", 'import { zero32 } from "tsnc:intrinsics";\nconst f = zero32;\n', MODULE, [nyi("intrinsic used as a value", "zero32")]],
    [
      "every error in a file",
      "var a = 1;\nconsole.log(a);\nclass B {}\nlet c = [a];\n",
      SCRIPT,
      [nyi("var declaration", "var a = 1"), nyi("class declaration", "class B {}"), nyi("script-level lexical binding", "c = [a]"), nyi("array literal expression", "[a]")],
    ],
  ];
  for (const [name, source, kind, want] of cases) test(name, () => assert.deepEqual(errorsOf(source, kind), want));

  test("a read before initialisation in a JS file", () => {
    assert.deepEqual(errorsOf("{\n  y;\n  let y = 1;\n}\n", SLOPPY, "src/main.js"), [nyi("read of y before its initialisation", "y")]);
  });
});
