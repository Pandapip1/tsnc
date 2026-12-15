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
import { intrinsicId, PRIM_NONEMPTY, printHir, shapeId, verifyHirModule } from "../src/ir/index.js";
import type { IntrinsicDef } from "../src/ir/index.js";
import type { ArgIndex } from "tsnc-intrinsics/def";

const PURE = { throws: false, allocates: false, reads: false, writes: false };
const I32 = { k: "machine", m: "i32" } as const;
const JS = { k: "js" } as const;
const argIndex = (i: number) => i as ArgIndex;

const INTRINSICS: readonly IntrinsicDef[] = [
  { id: intrinsicId(0), name: "zero32", params: [], result: I32, effects: PURE, lower: { k: "llvm", name: "zero32" } },
  { id: intrinsicId(1), name: "add32", params: [I32, I32], result: I32, effects: PURE, lower: { k: "llvm", name: "add32" } },
  { id: intrinsicId(2), name: "print32", params: [I32], result: null, effects: { ...PURE, writes: true }, lower: { k: "runtime", name: "print32" } },
  { id: intrinsicId(3), name: "lt32", params: [I32, I32], result: { k: "machine", m: "i1" }, effects: PURE, lower: { k: "llvm", name: "lt32" } },
  { id: intrinsicId(4), name: "isInt32", params: [JS], result: { k: "machine", m: "i1" }, effects: PURE, lower: { k: "lop", template: { op: "tagTest", a: argIndex(0), test: "int32" } } },
  { id: intrinsicId(5), name: "unboxInt32", params: [JS], result: I32, effects: PURE, lower: { k: "lop", template: { op: "unboxInt32", a: argIndex(0) } } },
  { id: intrinsicId(6), name: "abort", params: [], result: { k: "never" }, effects: { ...PURE, throws: true }, lower: { k: "c", symbol: "abort" } },
];

const DECLARATIONS = `declare module "tsnc:intrinsics" {
  const machineBrand: unique symbol;
  export type i1 = number & { readonly [machineBrand]: "i1" };
  export type i8 = number & { readonly [machineBrand]: "i8" };
  export type i32 = number & { readonly [machineBrand]: "i32" };
  export function zero32(): i32;
  export function add32(a0: i32, a1: i32): i32;
  export function print32(a0: i32): void;
  export function lt32(a0: i32, a1: i32): i1;
  export function isInt32(a0: unknown): i1;
  export function unboxInt32(a0: unknown): i32;
  export function abort(): never;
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
const COMMONJS: SourceKind = { goal: "commonjs", strictness: "spec" };
const STRICT_COMMONJS: SourceKind = { goal: "commonjs", strictness: "strict" };

const build = (source: string, kind: SourceKind, modulePath = "src/main.ts") => {
  const path = `${DIR}/${modulePath}`;
  const program = programOf(new Map([[path, source], [DECL_PATH, DECLARATIONS]]));
  const file = program.getSourceFile(path);
  assert.ok(file !== undefined);
  return { result: buildHir([{ file, path: modulePath, package: "app", version: "1.0.0", kind }], program.getTypeChecker(), INTRINSICS), program };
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
const CALLABLE = "hint=js(prims={} obj=callable)";

describe("frontend to HIR₀", () => {
  test("the U1 skeleton program under the CommonJS goal is the body of Node's wrapper function (D221)", () => {
    assert.equal(
      hirOf("console.log(1 + 2);\nconsole.log(\"a\" + \"b\");\n", COMMONJS),
      expected(
        ["src/main.ts", "app", "1.0.0", "exports", "require", "module", "__filename", "__dirname", "", "console", "log", "a", "b"],
        ["(id=file0 path=s\"src/main.ts\" importsIntrinsics=false package=s\"app\" version=s\"1.0.0\")"],
        ["(id=bind0 name=s\"exports\" kind=param home=ssa)", "(id=bind1 name=s\"require\" kind=param home=ssa)", "(id=bind2 name=s\"module\" kind=param home=ssa)", "(id=bind3 name=s\"__filename\" kind=param home=ssa)", "(id=bind4 name=s\"__dirname\" kind=param home=ssa)"],
        [
          `func fn0 stage=generic name=s"" kind=normal(strict=false thisMode=sloppy constructorKind=base) restParam=false captures=[] entries=both result=value span=@0:0..44 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value, %3: value, %4: value, %5: value, %6: value, %7: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b0 after=1 live=[%8]),
    (id=r2 block=b0 after=2 live=[%8, %9]),
    (id=r3 block=b0 after=5 live=[%8, %9, %12]),
    (id=r4 block=b0 after=6 live=[]),
    (id=r5 block=b0 after=7 live=[%14]),
    (id=r6 block=b0 after=8 live=[%14, %15]),
    (id=r7 block=b0 after=11 live=[%14, %15, %18]),
    (id=r8 block=b0 after=12 live=[])
  ]
b0: handler=none
  %8 = globalLoad s"console", false hint=js(prims={} obj=anyObject) @0:0..7
  %9 = getProp %8 key=name(s=s"log") hint=js(prims={} obj=callable) @0:0..11
  %10 = number 1 @0:12..13
  %11 = number 2 @0:16..17
  %12 = binary "+", %10, %11 hint=js(prims={int32,double} obj=none) @0:12..17
  %13 = call %9, %8 args=[(v=%12 spread=false)] @0:0..18
  %14 = globalLoad s"console", false hint=js(prims={} obj=anyObject) @0:20..27
  %15 = getProp %14 key=name(s=s"log") hint=js(prims={} obj=callable) @0:20..31
  %16 = string s"a" @0:32..35
  %17 = string s"b" @0:38..41
  %18 = binary "+", %16, %17 hint=js(prims={string} obj=none) @0:32..41
  %19 = call %15, %14 args=[(v=%18 spread=false)] @0:20..42
  %20 = undefined @0:0..44
  return %20
}
`,
        ],
      ),
    );
  });

  test("the U1 skeleton program as a script", () => {
    assert.equal(
      hirOf("console.log(1 + 2);\nconsole.log(\"a\" + \"b\");\n", SCRIPT),
      expected(
        ["src/main.ts", "app", "1.0.0", "", "console", "log", "a", "b"],
        ["(id=file0 path=s\"src/main.ts\" importsIntrinsics=false package=s\"app\" version=s\"1.0.0\")"],
        [],
        [
          `func fn0 stage=generic name=s"" kind=script restParam=false captures=[] entries=both result=value span=@0:0..44 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value)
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
  %3 = globalLoad s"console", false hint=js(prims={} obj=anyObject) @0:0..7
  %4 = getProp %3 key=name(s=s"log") hint=js(prims={} obj=callable) @0:0..11
  %5 = number 1 @0:12..13
  %6 = number 2 @0:16..17
  %7 = binary "+", %5, %6 hint=js(prims={int32,double} obj=none) @0:12..17
  %8 = call %4, %3 args=[(v=%7 spread=false)] @0:0..18
  %9 = globalLoad s"console", false hint=js(prims={} obj=anyObject) @0:20..27
  %10 = getProp %9 key=name(s=s"log") hint=js(prims={} obj=callable) @0:20..31
  %11 = string s"a" @0:32..35
  %12 = string s"b" @0:38..41
  %13 = binary "+", %11, %12 hint=js(prims={string} obj=none) @0:32..41
  %14 = call %10, %9 args=[(v=%13 spread=false)] @0:20..42
  %15 = undefined @0:0..44
  return %15
}
`,
        ],
      ),
    );
  });

  test("CommonJS reads its wrapper parameters and may return at the top level (D221)", () => {
    assert.equal(
      hirOf("console.log(__filename, module);\nif (exports) {\n  return;\n}\nconsole.log(require);\n", STRICT_COMMONJS, "src/main.js", false),
      expected(
        ["src/main.js", "app", "1.0.0", "exports", "require", "module", "__filename", "__dirname", "", "console", "log"],
        ["(id=file0 path=s\"src/main.js\" importsIntrinsics=false package=s\"app\" version=s\"1.0.0\")"],
        ["(id=bind0 name=s\"exports\" kind=param home=ssa)", "(id=bind1 name=s\"require\" kind=param home=ssa)", "(id=bind2 name=s\"module\" kind=param home=ssa)", "(id=bind3 name=s\"__filename\" kind=param home=ssa)", "(id=bind4 name=s\"__dirname\" kind=param home=ssa)"],
        [
          `func fn0 stage=generic name=s"" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[] entries=both result=value span=@0:0..82 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value, %3: value, %4: value, %5: value, %6: value, %7: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[%3, %4, %5, %6]),
    (id=r1 block=b0 after=1 live=[%3, %4, %5, %6, %8]),
    (id=r2 block=b0 after=2 live=[%3, %4, %5, %6, %8, %9]),
    (id=r3 block=b0 after=3 live=[%3, %4]),
    (id=r4 block=b2 after=1 live=[%4, %13]),
    (id=r5 block=b2 after=2 live=[%4, %13, %14]),
    (id=r6 block=b2 after=3 live=[])
  ]
b0: handler=none
  %8 = globalLoad s"console", false hint=js(prims={} obj=anyObject) @0:0..7
  %9 = getProp %8 key=name(s=s"log") hint=js(prims={} obj=callable) @0:0..11
  %10 = call %9, %8 args=[(v=%6 spread=false), (v=%5 spread=false)] @0:0..31
  %11 = toBoolean %3 @0:37..44
  branch %11, b1, b2
b1: handler=none
  %12 = undefined @0:50..57
  return %12
b2: handler=none
  %13 = globalLoad s"console", false hint=js(prims={} obj=anyObject) @0:60..67
  %14 = getProp %13 key=name(s=s"log") hint=js(prims={} obj=callable) @0:60..71
  %15 = call %14, %13 args=[(v=%4 spread=false)] @0:60..80
  %16 = undefined @0:0..82
  return %16
}
`,
        ],
      ),
    );
  });

  test("script-level let and const live in the global lexical environment with TDZ checks (D222)", () => {
    assert.equal(
      hirOf("let x = 1;\nconst y = 2;\nx = x + y;\nfunction f() {\n  x += 1;\n  return x;\n}\nconsole.log(typeof x, f());\n", SCRIPT),
      expected(
        ["src/main.ts", "app", "1.0.0", "x", "y", "f", "", "console", "log"],
        ["(id=file0 path=s\"src/main.ts\" importsIntrinsics=false package=s\"app\" version=s\"1.0.0\")"],
        ["(id=bind0 name=s\"x\" kind=let home=globalLexical)", "(id=bind1 name=s\"y\" kind=const home=globalLexical)", "(id=bind2 name=s\"f\" kind=function home=global)"],
        [
          `func fn0 stage=generic name=s"" kind=script restParam=false captures=[] entries=both result=value span=@0:0..102 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b0 after=2 live=[]),
    (id=r2 block=b0 after=4 live=[]),
    (id=r3 block=b0 after=6 live=[]),
    (id=r4 block=b0 after=11 live=[%10]),
    (id=r5 block=b0 after=14 live=[]),
    (id=r6 block=b0 after=15 live=[%13]),
    (id=r7 block=b0 after=16 live=[%13, %14]),
    (id=r8 block=b0 after=20 live=[%13, %14, %17, %18]),
    (id=r9 block=b0 after=22 live=[%13, %14, %17, %20]),
    (id=r10 block=b0 after=23 live=[])
  ]
b0: handler=none
  %3 = closure fn1 captures=[] home=none @0:35..73
  globalDeclare decls=[(name=s"x" kind=let fn=none), (name=s"y" kind=const fn=none), (name=s"f" kind=function fn=%3)] @0:0..102
  %4 = number 1 @0:8..9
  globalLexStore bind0, %4 @0:4..9
  %5 = number 2 @0:21..22
  globalLexStore bind1, %5 @0:17..22
  %6 = globalLexLoad bind0 hint=js(prims={int32,double} obj=none) @0:28..29
  %7 = checkInit %6, s"x" hint=js(prims={int32,double} obj=none) @0:28..29
  %8 = globalLexLoad bind1 hint=js(prims={int32} obj=none) @0:32..33
  %9 = checkInit %8, s"y" hint=js(prims={int32} obj=none) @0:32..33
  %10 = binary "+", %7, %9 hint=js(prims={int32,double} obj=none) @0:28..33
  %11 = globalLexLoad bind0 hint=js(prims={int32,double} obj=none) @0:24..33
  %12 = checkInit %11, s"x" hint=js(prims={int32,double} obj=none) @0:24..33
  globalLexStore bind0, %10 @0:24..33
  %13 = globalLoad s"console", false hint=js(prims={} obj=anyObject) @0:74..81
  %14 = getProp %13 key=name(s=s"log") hint=js(prims={} obj=callable) @0:74..85
  %15 = globalLexLoad bind0 hint=js(prims={int32,double} obj=none) @0:93..94
  %16 = checkInit %15, s"x" hint=js(prims={int32,double} obj=none) @0:93..94
  %17 = unary typeof, %16 hint=js(prims={string} obj=none) @0:86..94
  %18 = globalLoad s"f", false hint=js(prims={} obj=callable) @0:96..97
  %19 = undefined @0:96..99
  %20 = call %18, %19 args=[] hint=js(prims={int32,double} obj=none) @0:96..99
  %21 = call %14, %13 args=[(v=%17 spread=false), (v=%20 spread=false)] @0:74..100
  %22 = undefined @0:0..102
  return %22
}
`,
          `func fn1 stage=generic name=s"f" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[] entries=both result=value span=@0:35..73 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b0 after=4 live=[%6]),
    (id=r2 block=b0 after=7 live=[])
  ]
b0: handler=none
  %3 = globalLexLoad bind0 hint=js(prims={int32,double} obj=none) @0:52..53
  %4 = checkInit %3, s"x" hint=js(prims={int32,double} obj=none) @0:52..53
  %5 = number 1 @0:57..58
  %6 = binary "+", %4, %5 hint=js(prims={int32,double} obj=none) @0:52..58
  %7 = globalLexLoad bind0 hint=js(prims={int32,double} obj=none) @0:52..58
  %8 = checkInit %7, s"x" hint=js(prims={int32,double} obj=none) @0:52..58
  globalLexStore bind0, %6 @0:52..58
  %9 = globalLexLoad bind0 hint=js(prims={int32,double} obj=none) @0:69..70
  %10 = checkInit %9, s"x" hint=js(prims={int32,double} obj=none) @0:69..70
  return %10
}
`,
        ],
      ),
    );
  });

  test("self- and mutually recursive functions are boxed, and every function naming them captures the box (D220)", () => {
    assert.equal(
      hirOf("function f(n: number): number {\n  if (n < 1) return 0;\n  return f(n - 1);\n}\nfunction a(n: number): number {\n  return b(n);\n}\nfunction b(n: number): number {\n  return a(n);\n}\nfunction c() {\n  return a(1);\n}\nc();\n", MODULE),
      expected(
        ["src/main.ts", "app", "1.0.0", "f", "a", "b", "c", "n", ""],
        ["(id=file0 path=s\"src/main.ts\" importsIntrinsics=false package=s\"app\" version=s\"1.0.0\")"],
        ["(id=bind0 name=s\"f\" kind=function home=box)", "(id=bind1 name=s\"a\" kind=function home=box)", "(id=bind2 name=s\"b\" kind=function home=box)", "(id=bind3 name=s\"c\" kind=function home=ssa)", "(id=bind4 name=s\"n\" kind=param home=ssa)", "(id=bind5 name=s\"n\" kind=param home=ssa)", "(id=bind6 name=s\"n\" kind=param home=ssa)"],
        [
          `func fn0 stage=generic name=s"" kind=module(topLevelAwait=false) restParam=false captures=[] entries=both result=value span=@0:0..211 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b0 after=8 live=[%6, %8]),
    (id=r2 block=b0 after=10 live=[%6, %8]),
    (id=r3 block=b0 after=12 live=[%6]),
    (id=r4 block=b0 after=15 live=[])
  ]
b0: handler=none
  %3 = empty @0:0..211
  %4 = boxNew %3, bind0 @0:0..211
  %5 = empty @0:0..211
  %6 = boxNew %5, bind1 @0:0..211
  %7 = empty @0:0..211
  %8 = boxNew %7, bind2 @0:0..211
  %9 = closure fn1 captures=[%4] home=none @0:0..75
  boxStore %4, %9 @0:0..75
  %10 = closure fn2 captures=[%8] home=none @0:76..124
  boxStore %6, %10 @0:76..124
  %11 = closure fn3 captures=[%6] home=none @0:125..173
  boxStore %8, %11 @0:125..173
  %12 = closure fn4 captures=[%6] home=none @0:174..205
  %13 = undefined @0:206..209
  %14 = call %12, %13 args=[] hint=js(prims={int32,double} obj=none) @0:206..209
  %15 = undefined @0:0..211
  return %15
}
`,
          `func fn1 stage=generic name=s"f" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[bind0] entries=both result=value span=@0:0..75 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value, %3: box, %4: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[%3, %4]),
    (id=r1 block=b0 after=2 live=[%3, %4, %6]),
    (id=r2 block=b2 after=4 live=[%10, %12])
  ]
b0: handler=none
  %5 = number 1 @0:42..43
  %6 = binary "<", %4, %5 hint=js(prims={boolean} obj=none) @0:38..43
  %7 = toBoolean %6 @0:38..43
  branch %7, b1, b2
b1: handler=none
  %8 = number 0 @0:52..53
  return %8
b2: handler=none
  %9 = boxLoad %3 hint=js(prims={} obj=callable) @0:64..65
  %10 = checkInit %9, s"f" hint=js(prims={} obj=callable) @0:64..65
  %11 = number 1 @0:70..71
  %12 = binary "-", %4, %11 hint=js(prims={int32,double} obj=none) @0:66..71
  %13 = undefined @0:64..72
  tailCall %10, %13 args=[(v=%12 spread=false)]
}
`,
          `func fn2 stage=generic name=s"a" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[bind2] entries=both result=value span=@0:76..124 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value, %3: box, %4: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[%3, %4])
  ]
b0: handler=none
  %5 = boxLoad %3 hint=js(prims={} obj=callable) @0:117..118
  %6 = checkInit %5, s"b" hint=js(prims={} obj=callable) @0:117..118
  %7 = undefined @0:117..121
  tailCall %6, %7 args=[(v=%4 spread=false)]
}
`,
          `func fn3 stage=generic name=s"b" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[bind1] entries=both result=value span=@0:125..173 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value, %3: box, %4: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[%3, %4])
  ]
b0: handler=none
  %5 = boxLoad %3 hint=js(prims={} obj=callable) @0:166..167
  %6 = checkInit %5, s"a" hint=js(prims={} obj=callable) @0:166..167
  %7 = undefined @0:166..170
  tailCall %6, %7 args=[(v=%4 spread=false)]
}
`,
          `func fn4 stage=generic name=s"c" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[bind1] entries=both result=value span=@0:174..205 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value, %3: box)
  resumePoints [
    (id=r0 block=b0 after=0 live=[%3])
  ]
b0: handler=none
  %4 = boxLoad %3 hint=js(prims={} obj=callable) @0:198..199
  %5 = checkInit %4, s"a" hint=js(prims={} obj=callable) @0:198..199
  %6 = number 1 @0:200..201
  %7 = undefined @0:198..202
  tailCall %5, %7 args=[(v=%6 spread=false)]
}
`,
        ],
      ),
    );
  });

  test("a machine i1 condition is the branch condition itself (D218)", () => {
    assert.equal(
      hirOf("import { lt32, print32, zero32 } from \"tsnc:intrinsics\";\nwhile (lt32(zero32(), zero32())) {\n  print32(zero32());\n}\n", MODULE),
      expected(
        ["src/main.ts", "app", "1.0.0", ""],
        ["(id=file0 path=s\"src/main.ts\" importsIntrinsics=true package=s\"app\" version=s\"1.0.0\")"],
        [],
        [
          `func fn0 stage=generic name=s"" kind=module(topLevelAwait=false) restParam=false captures=[] entries=both result=value span=@0:0..115 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b1 after=0 live=[]),
    (id=r2 block=b2 after=2 live=[])
  ]
b0: handler=none
  jump b1
b1: handler=none
  %3 = intrinsic intr0 args=[] @0:69..77
  %4 = intrinsic intr0 args=[] @0:79..87
  %5 = intrinsic intr3 args=[%3, %4] @0:64..88
  branch %5, b2, b3
b2: handler=none
  %6 = intrinsic intr0 args=[] @0:102..110
  intrinsic intr2 args=[%6] @0:94..111
  %7 = undefined @0:94..111
  jump b1
b3: handler=none
  %8 = undefined @0:0..115
  return %8
}
`,
        ],
      ),
    );
  });

  test("checker-typed literals become machineInt constants (D217)", () => {
    assert.equal(
      hirOf("import { add32, print32 } from \"tsnc:intrinsics\";\nimport type { i8, i32 } from \"tsnc:intrinsics\";\nprint32(add32(5 as i32, -1 as i32));\nconst k = 127 as i8;\n", MODULE),
      expected(
        ["src/main.ts", "app", "1.0.0", "k", ""],
        ["(id=file0 path=s\"src/main.ts\" importsIntrinsics=true package=s\"app\" version=s\"1.0.0\")"],
        ["(id=bind0 name=s\"k\" kind=const home=ssa)"],
        [
          `func fn0 stage=generic name=s"" kind=module(topLevelAwait=false) restParam=false captures=[] entries=both result=value span=@0:0..156 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b0 after=4 live=[])
  ]
b0: handler=none
  %3 = machineInt i32, 5 @0:112..113
  %4 = machineInt i32, -1 @0:122..124
  %5 = intrinsic intr1 args=[%3, %4] @0:106..132
  intrinsic intr2 args=[%5] @0:98..133
  %6 = undefined @0:98..133
  %7 = machineInt i8, 127 @0:145..148
  %8 = undefined @0:0..156
  return %8
}
`,
        ],
      ),
    );
  });

  test("direct-only functions get machine signatures, call each other with callDirect and take the bindings they read as leading parameters (D219, NC1)", () => {
    assert.equal(
      hirOf("import { add32, print32, zero32 } from \"tsnc:intrinsics\";\nimport type { i32 } from \"tsnc:intrinsics\";\nconst base = 3 as i32;\nfunction twice(x: i32): i32 {\n  return add32(x, x);\n}\nfunction plusBase(x: i32): i32 {\n  return add32(twice(x), base);\n}\nfunction report(x: i32): void {\n  print32(plusBase(x));\n}\nreport(zero32());\n", MODULE),
      expected(
        ["src/main.ts", "app", "1.0.0", "base", "twice", "plusBase", "report", "x", ""],
        ["(id=file0 path=s\"src/main.ts\" importsIntrinsics=true package=s\"app\" version=s\"1.0.0\")"],
        ["(id=bind0 name=s\"base\" kind=const home=ssa)", "(id=bind1 name=s\"twice\" kind=function home=ssa)", "(id=bind2 name=s\"plusBase\" kind=function home=ssa)", "(id=bind3 name=s\"report\" kind=function home=ssa)", "(id=bind4 name=s\"x\" kind=param home=ssa)", "(id=bind5 name=s\"x\" kind=param home=ssa)", "(id=bind6 name=s\"x\" kind=param home=ssa)"],
        [
          `func fn0 stage=generic name=s"" kind=module(topLevelAwait=false) restParam=false captures=[] entries=both result=value span=@0:0..322 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b0 after=3 live=[])
  ]
b0: handler=none
  %3 = machineInt i32, 3 @0:115..116
  %4 = intrinsic intr0 args=[] @0:311..319
  callDirect fn3 args=[%3, %4] @0:304..320
  %5 = undefined @0:304..320
  %6 = undefined @0:0..322
  return %6
}
`,
          `func fn1 stage=generic name=s"twice" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[] entries=direct result=machine(m=i32) span=@0:125..178 {
  params (%0: machine(m=i32))
  resumePoints [
    (id=r0 block=b0 after=0 live=[%0])
  ]
b0: handler=none
  %1 = intrinsic intr1 args=[%0, %0] @0:164..175
  return %1
}
`,
          `func fn2 stage=generic name=s"plusBase" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[bind0] entries=direct result=machine(m=i32) span=@0:179..245 {
  params (%0: machine(m=i32), %1: machine(m=i32))
  resumePoints [
    (id=r0 block=b0 after=0 live=[%0, %1]),
    (id=r1 block=b0 after=1 live=[%0, %2])
  ]
b0: handler=none
  %2 = callDirect fn1 args=[%1] @0:227..235
  %3 = intrinsic intr1 args=[%2, %0] @0:221..242
  return %3
}
`,
          `func fn3 stage=generic name=s"report" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[bind0] entries=direct result=none span=@0:246..303 {
  params (%0: machine(m=i32), %1: machine(m=i32))
  resumePoints [
    (id=r0 block=b0 after=0 live=[%0, %1]),
    (id=r1 block=b0 after=1 live=[%2]),
    (id=r2 block=b0 after=2 live=[])
  ]
b0: handler=none
  %2 = callDirect fn2 args=[%0, %1] @0:288..299
  intrinsic intr2 args=[%2] @0:280..300
  %3 = undefined @0:280..300
  %4 = undefined @0:246..303
  return %4
}
`,
        ],
      ),
    );
  });

  test("a recursive direct-only function calls itself with callDirect and needs no box (D219)", () => {
    assert.equal(
      hirOf("import { add32, lt32, zero32 } from \"tsnc:intrinsics\";\nimport type { i32 } from \"tsnc:intrinsics\";\nfunction down(n: i32): i32 {\n  if (lt32(n, zero32())) return n;\n  return down(add32(n, -1 as i32));\n}\ndown(zero32());\n", MODULE),
      expected(
        ["src/main.ts", "app", "1.0.0", "down", "n", ""],
        ["(id=file0 path=s\"src/main.ts\" importsIntrinsics=true package=s\"app\" version=s\"1.0.0\")"],
        ["(id=bind0 name=s\"down\" kind=function home=ssa)", "(id=bind1 name=s\"n\" kind=param home=ssa)"],
        [
          `func fn0 stage=generic name=s"" kind=module(topLevelAwait=false) restParam=false captures=[] entries=both result=value span=@0:0..217 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b0 after=2 live=[])
  ]
b0: handler=none
  %3 = intrinsic intr0 args=[] @0:206..214
  %4 = callDirect fn1 args=[%3] @0:201..215
  %5 = undefined @0:0..217
  return %5
}
`,
          `func fn1 stage=generic name=s"down" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[] entries=direct result=machine(m=i32) span=@0:99..200 {
  params (%0: machine(m=i32))
  resumePoints [
    (id=r0 block=b0 after=0 live=[%0]),
    (id=r1 block=b2 after=3 live=[%5])
  ]
b0: handler=none
  %1 = intrinsic intr0 args=[] @0:142..150
  %2 = intrinsic intr3 args=[%0, %1] @0:134..151
  branch %2, b1, b2
b1: handler=none
  return %0
b2: handler=none
  %3 = machineInt i32, -1 @0:186..188
  %4 = intrinsic intr1 args=[%0, %3] @0:177..196
  %5 = callDirect fn1 args=[%4] @0:172..197
  return %5
}
`,
        ],
      ),
    );
  });

  test("a nested direct-only function takes its enclosing function's parameter as a lifted parameter (NC1)", () => {
    assert.equal(
      hirOf("import { add32, print32 } from \"tsnc:intrinsics\";\nimport type { i32 } from \"tsnc:intrinsics\";\nfunction outer(y: i32): void {\n  function inner(x: i32): i32 {\n    return add32(x, y);\n  }\n  print32(inner(y));\n}\nouter(1 as i32);\n", MODULE),
      expected(
        ["src/main.ts", "app", "1.0.0", "outer", "y", "inner", "x", ""],
        ["(id=file0 path=s\"src/main.ts\" importsIntrinsics=true package=s\"app\" version=s\"1.0.0\")"],
        ["(id=bind0 name=s\"outer\" kind=function home=ssa)", "(id=bind1 name=s\"y\" kind=param home=ssa)", "(id=bind2 name=s\"inner\" kind=function home=ssa)", "(id=bind3 name=s\"x\" kind=param home=ssa)"],
        [
          `func fn0 stage=generic name=s"" kind=module(topLevelAwait=false) restParam=false captures=[] entries=both result=value span=@0:0..225 {
  params (%0: js(prims={} obj=callable), %1: value, %2: value)
  resumePoints [
    (id=r0 block=b0 after=0 live=[]),
    (id=r1 block=b0 after=2 live=[])
  ]
b0: handler=none
  %3 = machineInt i32, 1 @0:214..215
  callDirect fn1 args=[%3] @0:208..223
  %4 = undefined @0:208..223
  %5 = undefined @0:0..225
  return %5
}
`,
          `func fn1 stage=generic name=s"outer" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[] entries=direct result=none span=@0:94..207 {
  params (%0: machine(m=i32))
  resumePoints [
    (id=r0 block=b0 after=0 live=[%0]),
    (id=r1 block=b0 after=1 live=[%1]),
    (id=r2 block=b0 after=2 live=[])
  ]
b0: handler=none
  %1 = callDirect fn2 args=[%0, %0] @0:195..203
  intrinsic intr2 args=[%1] @0:187..204
  %2 = undefined @0:187..204
  %3 = undefined @0:94..207
  return %3
}
`,
          `func fn2 stage=generic name=s"inner" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[bind1] entries=direct result=machine(m=i32) span=@0:127..184 {
  params (%0: machine(m=i32), %1: machine(m=i32))
  resumePoints [
    (id=r0 block=b0 after=0 live=[%0, %1])
  ]
b0: handler=none
  %2 = intrinsic intr1 args=[%1, %0] @0:168..179
  return %2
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
        ["src/main.ts", "app", "1.0.0", "count", "n", "i", ""],
        ['(id=file0 path=s"src/main.ts" importsIntrinsics=false package=s"app" version=s"1.0.0")'],
        ['(id=bind0 name=s"count" kind=function home=global)', '(id=bind1 name=s"n" kind=param home=ssa)', '(id=bind2 name=s"i" kind=let home=ssa)'],
        [
          `func fn0 stage=generic name=s"" kind=script restParam=false captures=[] entries=both result=value span=@0:0..102 {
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
          `func fn1 stage=generic name=s"count" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[] entries=both result=value span=@0:0..91 {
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
  const callsTop = `func fn0 stage=generic name=s"" kind=script restParam=false captures=[] entries=both result=value span=@0:0..77 {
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
    ["src/main.js", "app", "1.0.0", "id", "call", "a", "b", ""],
    ['(id=file0 path=s"src/main.js" importsIntrinsics=false package=s"app" version=s"1.0.0")'],
    [
      '(id=bind0 name=s"id" kind=function home=global)',
      '(id=bind1 name=s"call" kind=function home=global)',
      '(id=bind2 name=s"a" kind=param home=ssa)',
      '(id=bind3 name=s"b" kind=param home=ssa)',
    ],
  ] as const;
  const idFunc = (strict: boolean): string => `func fn1 stage=generic name=s"id" kind=normal(strict=${strict} thisMode=${strict ? "strict" : "sloppy"} constructorKind=base) restParam=false captures=[] entries=both result=value span=@0:0..30 {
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
        `func fn2 stage=generic name=s"call" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[] entries=both result=value span=@0:31..67 {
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
        `func fn2 stage=generic name=s"call" kind=normal(strict=false thisMode=sloppy constructorKind=base) restParam=false captures=[] entries=both result=value span=@0:31..67 {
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
        ["src/main.ts", "app", "1.0.0", "x", "i", ""],
        ['(id=file0 path=s"src/main.ts" importsIntrinsics=true package=s"app" version=s"1.0.0")'],
        ['(id=bind0 name=s"x" kind=let home=ssa)', '(id=bind1 name=s"i" kind=let home=ssa)'],
        [
          `func fn0 stage=generic name=s"" kind=module(topLevelAwait=false) restParam=false captures=[] entries=both result=value span=@0:0..145 {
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
        ["src/main.ts", "app", "1.0.0", "f", "c", "v", ""],
        ['(id=file0 path=s"src/main.ts" importsIntrinsics=false package=s"app" version=s"1.0.0")'],
        ['(id=bind0 name=s"f" kind=function home=global)', '(id=bind1 name=s"c" kind=param home=ssa)', '(id=bind2 name=s"v" kind=let home=ssa)'],
        [
          `func fn0 stage=generic name=s"" kind=script restParam=false captures=[] entries=both result=value span=@0:0..145 {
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
          `func fn1 stage=generic name=s"f" kind=normal(strict=true thisMode=strict constructorKind=base) restParam=false captures=[] entries=both result=value span=@0:0..135 {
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

  test("an unbox needs the tag test's branch, and an intrinsic that does not return ends its block (D228, D218)", () => {
    const source =
      'import { isInt32, print32, unboxInt32, abort } from "tsnc:intrinsics";\nfunction f(x: unknown) {\n  if (isInt32(x)) {\n    print32(unboxInt32(x));\n  }\n  abort();\n}\nf(1);\n';
    const verified = (text: string) => {
      const { result } = build(text, MODULE);
      assert.equal(result.kind, "ok");
      if (result.kind !== "ok") return [];
      return verifyHirModule(result.value.module, { strings: result.value.strings, intrinsics: INTRINSICS }).map((d) => `${d.rule} ${d.why}`);
    };
    assert.deepEqual(verified(source), []);
    assert.deepEqual(verified(source.replace("  abort();", "  print32(unboxInt32(x));\n  abort();")), ["H22 unproven"]);
  });

  const verified = (source: string, kind: SourceKind) => {
    const { result } = build(source, kind);
    assert.equal(result.kind, "ok", result.kind === "err" ? result.error.map((d) => d.message).join("\n") : "");
    if (result.kind !== "ok") throw new Error("not built");
    assert.deepEqual(verifyHirModule(result.value.module, { strings: result.value.strings, intrinsics: INTRINSICS }), []);
    const { module, strings } = result.value;
    const named = (name: string) => module.generic.find((f) => strings[f.name] === name) ?? assert.fail(`no function ${name}`);
    const binding = (name: string) => module.bindings.find((b) => strings[b.name] === name) ?? assert.fail(`no binding ${name}`);
    const insts = (name: string) => named(name).graph.blocks.flatMap((b) => b.insts);
    const def = (name: string, v: number) => insts(name).find((i) => i.result === v)?.op ?? assert.fail(`no definition of %${v}`);
    return { named, binding, insts, def, strings };
  };

  test("a direct-only function takes a sibling JS function it calls as a lifted value parameter (D241)", () => {
    const m = verified(
      'import { print32 } from "tsnc:intrinsics";\nimport type { i32 } from "tsnc:intrinsics";\nfunction hello() {\n  console.log("hi");\n}\nfunction run(x: i32): void {\n  hello();\n  print32(x);\n}\nrun(1 as i32);\n',
      MODULE,
    );
    const run = m.named("run");
    assert.equal(run.entries, "direct");
    assert.deepEqual(run.captures, [m.binding("hello").id]);
    assert.deepEqual(run.params.map((p) => p.ty.k), ["js", "machine"]);
    const call = m.insts("").find((i) => i.op.op === "callDirect")?.op ?? assert.fail("no callDirect");
    assert.ok(call.op === "callDirect");
    const closure = m.def("", call.args[0] ?? assert.fail("no lifted argument"));
    assert.ok(closure.op === "closure" && closure.func === m.named("hello").id);
  });

  test("under the CommonJS goal a top-level var is a wrapper local, lifted with its value at each call (D221, D241)", () => {
    const m = verified(
      'import { print32 } from "tsnc:intrinsics";\nimport type { i32 } from "tsnc:intrinsics";\nvar greeting = "hi";\nfunction say(x: i32): void {\n  console.log(greeting);\n  print32(x);\n}\nsay(1 as i32);\ngreeting = "bye";\nsay(2 as i32);\n',
      COMMONJS,
    );
    const greeting = m.binding("greeting");
    assert.equal(greeting.kind, "var");
    assert.deepEqual(greeting.home, { k: "ssa" });
    assert.deepEqual(m.named("say").captures, [greeting.id]);
    const passed = m
      .insts("")
      .flatMap((i) => (i.op.op === "callDirect" ? [i.op.args[0] ?? assert.fail("no lifted argument")] : []))
      .map((v) => m.def("", v))
      .map((op) => (op.op === "string" ? m.strings[op.s] : op.op));
    assert.deepEqual(passed, ["hi", "bye"]);
  });

  test("a var inside a block belongs to its function and starts undefined", () => {
    const m = verified("function f(c: boolean) {\n  if (c) {\n    var v = 1;\n  }\n  return v;\n}\nf(true);\n", SCRIPT);
    assert.equal(m.binding("v").kind, "var");
    assert.deepEqual(m.binding("v").home, { k: "ssa" });
    const f = m.named("f");
    const join = f.graph.blocks.flatMap((b) => b.join);
    assert.equal(join.length, 1);
    const ops = (join[0]?.incoming ?? []).map((x) => m.def("f", x.v).op);
    assert.deepEqual(ops.sort(), ["number", "undefined"]);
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

describe("object hints from the checker (7.3)", () => {
  const PRIMITIVE_OR_OBJECT = JSON.stringify({ k: "js", prims: PRIM_NONEMPTY, obj: { k: "anyObject" } });
  const ANY_OBJECT = JSON.stringify({ k: "js", prims: 0, obj: { k: "anyObject" } });
  const hintsOf = (source: string): readonly (string | null)[] => {
    const { result } = build(source, SCRIPT);
    assert.equal(result.kind, "ok");
    if (result.kind !== "ok") return [];
    return result.value.module.generic.flatMap((f) =>
      f.graph.blocks.flatMap((b) => b.insts.flatMap((i) => (i.op.op === "globalLoad" ? [i.hint === null ? null : JSON.stringify(i.hint)] : []))),
    );
  };
  test("{}, Object and primitive-compatible interfaces hint primitive or object (D224); other interface and class types anyObject, arrays array and functions callable (HT2)", () => {
    assert.deepEqual(
      hintsOf(
        "declare const p: { a: number };\ndeclare const e: {};\ndeclare const o: Object;\ninterface L { length: number }\ndeclare const l: L;\n" +
          "declare const f: () => void;\ndeclare const a: number[];\ndeclare const n: object;\ndeclare const u: number[] | null;\n" +
          "interface I { a: number }\ndeclare const i: I;\ndeclare class K { k: string }\ndeclare const c: K;\n" +
          "p;\ne;\no;\nl;\nf;\na;\nn;\nu;\ni;\nc;\n",
      ),
      [
        ANY_OBJECT,
        PRIMITIVE_OR_OBJECT,
        PRIMITIVE_OR_OBJECT,
        PRIMITIVE_OR_OBJECT,
        JSON.stringify({ k: "js", prims: 0, obj: { k: "callable" } }),
        JSON.stringify({ k: "js", prims: 0, obj: { k: "array" } }),
        JSON.stringify({ k: "js", prims: 0, obj: { k: "anyObject" } }),
        JSON.stringify({ k: "js", prims: 2, obj: { k: "array" } }),
        ANY_OBJECT,
        ANY_OBJECT,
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
    ["a script-level var is a global property", "var x = 1;\n", SCRIPT, [nyi("script-level var declaration", "var x = 1")]],
    [
      "a JS parameter of a JS function passed to a machine operand",
      'import { add32 } from "tsnc:intrinsics";\nfunction f(x: number) {\n  return add32(x, x);\n}\n',
      MODULE,
      [nyi("conversion from a JS value to i32", "x"), nyi("conversion from a JS value to i32", "x"), nyi("conversion from i32 to a JS value", "add32(x, x)")],
    ],
    [
      "a direct-only function is not a JS value, and its lifted parameters are not assignable (D219, NC1)",
      'import { add32 } from "tsnc:intrinsics";\nimport type { i32 } from "tsnc:intrinsics";\nfunction outer(y: i32): void {\n  function inner(x: i32): i32 {\n    y = x;\n    return add32(x, y);\n  }\n  inner(y);\n}\nconst f = outer;\n',
      MODULE,
      [nyi("assignment to y, which a direct-only function captures", "y"), { message: "outer has a machine signature, so it is not a JS value", text: "outer" }],
    ],
    ["a sibling function named but not on a cycle", "function h() {\n  return 1;\n}\nfunction g() {\n  return h();\n}\ng();\n", MODULE, [nyi("closure capture of h", "h")]],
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
    ["machine operand from a JS value", 'import { add32, zero32 } from "tsnc:intrinsics";\nimport type { i32 } from "tsnc:intrinsics";\nconst n = 1;\nadd32(zero32(), n as i32);\n', MODULE, [nyi("conversion from a JS value to i32", "n as i32")]],
    ["machine condition wider than i1", 'import { zero32 } from "tsnc:intrinsics";\nif (zero32()) {\n}\n', MODULE, [nyi("conversion from i32 to a JS value", "zero32()")]],
    [
      "machine literals that do not fit their type (D217)",
      'import type { i8, i32 } from "tsnc:intrinsics";\nconst a = 300 as i8;\nconst b = 1.5 as i32;\n',
      MODULE,
      [{ message: "300 is not an i8 value", text: "300" }, { message: "1.5 is not an i32 value", text: "1.5" }],
    ],
    ["an intrinsic that does not return, used as a value", 'import { abort } from "tsnc:intrinsics";\nconst z = abort();\n', MODULE, [nyi("abort used as a value, which does not return", "abort()")]],
    ["machine value into a JS call", 'import { zero32 } from "tsnc:intrinsics";\nconsole.log(zero32());\n', MODULE, [nyi("conversion from i32 to a JS value", "zero32()")]],
    ["intrinsic as a value", 'import { zero32 } from "tsnc:intrinsics";\nconst f = zero32;\n', MODULE, [nyi("intrinsic used as a value", "zero32")]],
    [
      "every error in a file",
      "var a = 1;\nconsole.log(a);\nclass B {}\nlet c = [a];\n",
      SCRIPT,
      [nyi("script-level var declaration", "var a = 1"), nyi("class declaration", "class B {}"), nyi("array literal expression", "[a]")],
    ],
  ];
  for (const [name, source, kind, want] of cases) test(name, () => assert.deepEqual(errorsOf(source, kind), want));

  test("a read before initialisation in a JS file", () => {
    assert.deepEqual(errorsOf("{\n  y;\n  let y = 1;\n}\n", SLOPPY, "src/main.js"), [nyi("read of y before its initialisation", "y")]);
  });
});
