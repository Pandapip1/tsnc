/*
How lowering HIR₀ to LIR-pre can break, and what this file checks:
- a lowering pattern produces LIR that the LIR verifier rejects (every lowered module must give no diagnostics);
- a generic op calls the wrong runtime function, passes its fields in the wrong order or form, or picks
  invoke where the declaration says the callee cannot throw or run JS (and the reverse);
- runtime functions interned twice, or in an order that depends on anything but first use;
- an invoke whose result is not the continuation block's first parameter;
- phis turned into block parameters with the wrong edge arguments, on back edges in particular;
- values or blocks numbered against the LIR rules (dense, ascending in block order, params first);
- constants encoded against section 3.1 (int32 versus double, -0, NaN, the immediates);
- a construct that is not implemented yet lowered silently instead of reported (D126), or a missing runtime
  function lowered into a call to nothing.
Each module is hand-written HIR₀ in the text form, checked with verifyHirModule first; the expected LIR is
hand-written text, compared as data after parsing.
*/
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CELL_KINDS, parseHir, parseLir, verifyHirModule, verifyLirModule } from "../src/ir/index.js";
import type { HFunc0, IntrinsicDef, IntrinsicId } from "../src/ir/index.js";
import { INTRINSICS as TABLE, INTRINSICS_BY_NAME } from "tsnc-intrinsics/table";
import { lowerModule } from "../src/lir-build/index.js";
import type { LowerError, RuntimeDecl } from "../src/lir-build/index.js";

const B = "(ty=value conv=borrowed)";
const RET = "ret=(ty=value conv=owned)";
const JS = "mayThrow=true mayCallJs=true allocates=true reads=true writes=true";
const PURE = "mayThrow=false mayCallJs=false allocates=false reads=false writes=false";

const RUNTIME_ROWS: Readonly<Record<string, string>> = {
  rt_add: `sig=(params=[${B}, ${B}] ${RET}) ${JS}`,
  rt_strictEq: `sig=(params=[${B}, ${B}] ${RET}) ${PURE}`,
  rt_getProp: `sig=(params=[${B}, ${B}] ${RET}) ${JS}`,
  rt_setProp: `sig=(params=[${B}, ${B}, ${B}, (ty=i1 conv=borrowed)] ret=none) ${JS}`,
  rt_call: `sig=(params=[${B}, ${B}, (ty=i32 conv=borrowed), ${B}, ${B}, ${B}, ${B}, (ty=value conv=owned)] ${RET}) ${JS}`,
  rt_globalLoad: `sig=(params=[${B}, (ty=i1 conv=borrowed)] ${RET}) ${JS}`,
  rt_globalStore: `sig=(params=[${B}, ${B}, (ty=i1 conv=borrowed)] ret=none) ${JS}`,
  rt_liveCells: `sig=(params=[] ret=(ty=i32 conv=owned)) ${PURE}`,
};

const declOf = (row: string): RuntimeDecl => {
  const { module } = parseLir(
    `lir strings [s"x"] files [] shapes [] icSites [] layouts [] staticCells [] runtimeFns [(id=rt0 name=s"x" ${row})] externals [] resumePoints []`,
  );
  const { id: _id, name: _name, ...decl } = module.runtimeFns[0]!;
  return decl;
};

const RUNTIME: ReadonlyMap<string, RuntimeDecl> = new Map(Object.entries(RUNTIME_ROWS).map(([name, row]) => [name, declOf(row)]));

const INTRINSICS: readonly IntrinsicDef[] = [
  {
    id: 0 as IntrinsicId,
    name: "add32",
    params: [
      { k: "machine", m: "i32" },
      { k: "machine", m: "i32" },
    ],
    result: { k: "machine", m: "i32" },
    effects: { throws: false, allocates: false, reads: false, writes: false },
    lower: { k: "llvm", name: "add" },
  },
  {
    id: 1 as IntrinsicId,
    name: "liveCells",
    params: [],
    result: { k: "machine", m: "i32" },
    effects: { throws: false, allocates: false, reads: true, writes: false },
    lower: { k: "runtime", name: "rt_liveCells" },
  },
  {
    id: 2 as IntrinsicId,
    name: "sample_c",
    params: [
      { k: "machine", m: "i32" },
      { k: "machine", m: "i32" },
    ],
    result: { k: "machine", m: "i32" },
    effects: { throws: false, allocates: false, reads: true, writes: true },
    lower: { k: "c", symbol: "sample_c" },
  },
  {
    id: 3 as IntrinsicId,
    name: "sample_exit",
    params: [{ k: "machine", m: "i32" }],
    result: { k: "never" },
    effects: { throws: false, allocates: false, reads: true, writes: true },
    lower: { k: "c", symbol: "sample_exit" },
  },
];

const symbolOf = (f: HFunc0, entry: string) => ({ mangled: `f${f.id}.${entry}` });

const STRICT = "normal(strict=true thisMode=strict constructorKind=none)";
const CLOSURE_H = "js(prims={} obj=callable)";
const CLOSURE_L = `ref(kinds=[${CELL_KINDS.join(", ")}])`;

type FnOpts = { readonly restParam?: boolean; readonly captures?: string; readonly resumePoints?: string };

const hirParams = (params: number): string =>
  [`%0: ${CLOSURE_H}`, ...Array.from({ length: params - 1 }, (_, i) => `%${i + 1}: value`)].join(", ");

const hirFn = (id: number, kind: string, params: number, body: string, opts: FnOpts = {}): string => `
func fn${id} stage=generic name=s"f" kind=${kind} restParam=${opts.restParam ?? false} captures=[${opts.captures ?? ""}] entries=both result=value span=@0:0..9 {
  params (${hirParams(params)})
  resumePoints [${opts.resumePoints ?? ""}]
${body}
}
`;

type ModuleOpts = { readonly bindings?: string; readonly current?: readonly string[] };

const hirModule = (
  funcs: readonly string[],
  importsIntrinsics = false,
  strings: readonly string[] = ["f"],
  opts: ModuleOpts = {},
): string => `hir
strings [${strings.map((s) => `s${JSON.stringify(s)}`).join(", ")}]
files [(id=file0 path=s"f" importsIntrinsics=${importsIntrinsics} package=s"f" version=s"f")]
bindings [${opts.bindings ?? ""}]
shapes []
icSites []
envLayouts []
evalContracts []
assumptions []
heapLocs []
generic
${funcs.join("")}
funcs
${(opts.current ?? funcs).join("")}`;

const lirModule = (
  runtimeNames: readonly string[],
  funcs: readonly string[],
  importsIntrinsics = false,
  strings: readonly string[] = ["f"],
  staticCells: readonly string[] = [],
  externals: readonly string[] = [],
): string => `lir
strings [${[...strings, ...runtimeNames].map((s) => `s${JSON.stringify(s)}`).join(", ")}]
files [(id=file0 path=s"f" importsIntrinsics=${importsIntrinsics} package=s"f" version=s"f")]
shapes []
icSites []
layouts []
staticCells [${staticCells.map((s) => `string(s=s${JSON.stringify(s)})`).join(", ")}]
runtimeFns [${runtimeNames.map((n, i) => `(id=rt${i} name=s"${n}" ${RUNTIME_ROWS[n]!})`).join(", ")}]
externals [${externals.join(", ")}]
resumePoints []
${funcs.join("")}`;

const lirFn = (id: number, declared: number, body: string): string => `
func fn${id} name=(mangled="f${id}.direct") linkage=internal sig=(params=[(ty=${CLOSURE_L} conv=borrowed), ${Array.from(
  { length: declared + 1 },
  () => "(ty=value conv=owned)",
).join(", ")}] ret=(ty=value conv=owned)) kind=jsEntry(generic=false) span=@0:0..9 {
${body}
}
`;

const prologue = (declared: number): string => {
  const params = [`%0: ${CLOSURE_L}`, ...Array.from({ length: declared + 1 }, (_, i) => `%${i + 1}: value`)];
  const n = params.length;
  return `b0(${params.join(", ")}): normal
  %${n} = boxRef %0 @0:0..9
  jump b1()`;
};

const int32 = (i: number): string => `${0xfffe_0000_0000_0000n | BigInt.asUintN(32, BigInt(i))}`;

const lower = (hir: string, runtime: ReadonlyMap<string, RuntimeDecl> = RUNTIME, intrinsics: readonly IntrinsicDef[] = INTRINSICS) => {
  const { strings, module } = parseHir(hir);
  assert.deepEqual(verifyHirModule(module, { strings, intrinsics }), []);
  return lowerModule({ strings, module, runtime, intrinsics, symbolOf });
};

const lowered = (hir: string, intrinsics: readonly IntrinsicDef[]) => {
  const r = lower(hir, RUNTIME, intrinsics);
  assert.equal(r.kind, "ok", r.kind === "err" ? JSON.stringify(r.error) : "");
  if (r.kind !== "ok") throw new Error("not lowered");
  return { value: r.value, diagnostics: verifyLirModule(r.value.module, { strings: r.value.strings, intrinsics }) };
};

const lowersTo = (hir: string, lir: string, intrinsics: readonly IntrinsicDef[] = INTRINSICS): void => {
  const { value, diagnostics } = lowered(hir, intrinsics);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(value, parseLir(lir));
};

const intr = (name: string): string => `intr${INTRINSICS_BY_NAME.get(name)!.id}`;

const failsWith = (
  hir: string,
  errors: readonly LowerError[],
  runtime: ReadonlyMap<string, RuntimeDecl> = RUNTIME,
  intrinsics: readonly IntrinsicDef[] = INTRINSICS,
): void => {
  const r = lower(hir, runtime, intrinsics);
  assert.deepEqual(r, { kind: "err", error: errors });
};

describe("generic ops become runtime calls (9.1)", () => {
  test("a throwing op is an invoke whose result is the next block's first parameter; a pure one is callRuntimeNT", () => {
    lowersTo(
      hirModule([
        hirFn(
          0,
          "script",
          3,
          `b0: handler=none
  %3 = number 1 @0:0..1
  %4 = number 2 @0:4..5
  %5 = binary "+", %3, %4 @0:0..5
  %6 = binary "===", %5, %3 @0:0..9
  return %6`,
        ),
        hirFn(
          1,
          "script",
          3,
          `b0: handler=none
  %3 = number 1 @0:0..1
  %4 = binary "+", %3, %3 @0:0..3
  unreachable`,
        ),
      ]),
      lirModule(
        ["rt_add", "rt_strictEq"],
        [
          lirFn(
            0,
            0,
            `${prologue(0)}
b1(): normal
  %3 = valueConst ${int32(1)} @0:0..1
  %4 = valueConst ${int32(2)} @0:4..5
  invoke callee=runtime(fn=rt0) args=[%3, %4] normal=b2() unwind=none
b2(%5: value): normal
  %6 = callRuntimeNT rt1 args=[%5, %3] @0:0..9
  return %6`,
          ),
          lirFn(
            1,
            0,
            `${prologue(0)}
b1(): normal
  %3 = valueConst ${int32(1)} @0:0..1
  invoke callee=runtime(fn=rt0) args=[%3, %3] normal=b2() unwind=none
b2(%4: value): normal
  trap unreachable`,
          ),
        ],
      ),
    );
  });

  test("keys, booleans and call arguments are passed in field order and in the generic register convention", () => {
    lowersTo(
      hirModule([
        hirFn(
          0,
          STRICT,
          4,
          `b0: handler=none
  %4 = getProp %3 key=index(i=0) @0:1..2
  %5 = getProp %3 key=value(v=%4) @0:2..3
  setProp %3 key=index(i=1) val=%5 strict=true @0:3..4
  %6 = call %4, %3 args=[(v=%5 spread=false)] @0:4..5
  return %6`,
        ),
      ]),
      lirModule(
        ["rt_getProp", "rt_setProp", "rt_call"],
        [
          lirFn(
            0,
            1,
            `${prologue(1)}
b1(): normal
  %4 = valueConst ${int32(0)} @0:1..2
  invoke callee=runtime(fn=rt0) args=[%2, %4] normal=b2() unwind=none
b2(%5: value): normal
  invoke callee=runtime(fn=rt0) args=[%2, %5] normal=b3() unwind=none
b3(%6: value): normal
  %7 = valueConst ${int32(1)} @0:3..4
  %8 = int i1, 1 @0:3..4
  invoke callee=runtime(fn=rt1) args=[%2, %7, %6, %8] normal=b4() unwind=none
b4(): normal
  %9 = int i32, 1 @0:4..5
  %10 = valueConst 10 @0:4..5
  %11 = valueConst 10 @0:4..5
  %12 = valueConst 10 @0:4..5
  %13 = valueConst 10 @0:4..5
  invoke callee=runtime(fn=rt2) args=[%5, %2, %9, %6, %10, %11, %12, %13] normal=b5() unwind=none
b5(%14: value): normal
  return %14`,
          ),
        ],
      ),
    );
  });
});

describe("index keys are JS numbers (4.3, 3.1)", () => {
  test("indices at and above 2^31 are doubles, below are int32", () => {
    lowersTo(
      hirModule([
        hirFn(
          0,
          STRICT,
          4,
          `b0: handler=none
  %4 = getProp %3 key=index(i=2147483647) @0:1..2
  %5 = getProp %3 key=index(i=2147483648) @0:2..3
  %6 = getProp %3 key=index(i=4294967294) @0:3..4
  return %6`,
        ),
      ]),
      lirModule(
        ["rt_getProp"],
        [
          lirFn(
            0,
            1,
            `${prologue(1)}
b1(): normal
  %4 = valueConst ${int32(2147483647)} @0:1..2
  invoke callee=runtime(fn=rt0) args=[%2, %4] normal=b2() unwind=none
b2(%5: value): normal
  %6 = valueConst ${0x41e2_0000_0000_0000n} @0:2..3
  invoke callee=runtime(fn=rt0) args=[%2, %6] normal=b3() unwind=none
b3(%7: value): normal
  %8 = valueConst ${0x41f1_ffff_ffc0_0000n} @0:3..4
  invoke callee=runtime(fn=rt0) args=[%2, %8] normal=b4() unwind=none
b4(%9: value): normal
  return %9`,
          ),
        ],
      ),
    );
  });
});

describe("control flow", () => {
  test("a phi on a loop header becomes a block parameter fed by the back edge from the invoke's continuation", () => {
    lowersTo(
      hirModule([
        hirFn(
          0,
          "script",
          3,
          `b0: handler=none
  %3 = number 0 @0:0..1
  jump b1
b1: handler=none
  %4 = phi value [b0: %3, b1: %6]
  %5 = number 1 @0:1..2
  %6 = binary "+", %4, %5 @0:2..3
  jump b1`,
        ),
      ]),
      lirModule(
        ["rt_add"],
        [
          lirFn(
            0,
            0,
            `${prologue(0)}
b1(): normal
  %3 = valueConst ${int32(0)} @0:0..1
  jump b2(%3)
b2(%4: value): normal
  %5 = valueConst ${int32(1)} @0:1..2
  invoke callee=runtime(fn=rt0) args=[%4, %5] normal=b3() unwind=none
b3(%6: value): normal
  jump b2(%6)`,
          ),
        ],
      ),
    );
  });
});

describe("constants, isEmpty, machine integers and intrinsics", () => {
  test("constants follow section 3.1; isEmpty tests the empty tag; intrinsics lower by their table row", () => {
    lowersTo(
      hirModule(
        [
          hirFn(
            0,
            "script",
            3,
            `b0: handler=none
  %3 = undefined @0:0..1
  %4 = null @0:1..2
  %5 = bool true @0:2..3
  %6 = bool false @0:3..4
  %7 = number -0 @0:4..5
  %8 = number 1.5 @0:5..6
  %9 = number 2147483648 @0:6..7
  %10 = number -2147483648 @0:7..8
  %11 = number NaN @0:8..9
  %12 = empty @0:0..1
  %13 = isEmpty %12 @0:1..2
  %14 = machineInt i32, 7 @0:2..3
  %15 = intrinsic intr0 args=[%14, %14] @0:3..4
  %16 = intrinsic intr1 args=[] @0:4..5
  throw %5`,
          ),
        ],
        true,
      ),
      lirModule(
        ["rt_liveCells"],
        [
          lirFn(
            0,
            0,
            `${prologue(0)}
b1(): normal
  %3 = valueConst 10 @0:0..1
  %4 = valueConst 2 @0:1..2
  %5 = valueConst 7 @0:2..3
  %6 = valueConst 6 @0:3..4
  %7 = valueConst ${0x8002_0000_0000_0000n} @0:4..5
  %8 = valueConst ${0x3ffa_0000_0000_0000n} @0:5..6
  %9 = valueConst ${0x41e2_0000_0000_0000n} @0:6..7
  %10 = valueConst ${0xfffe_0000_8000_0000n} @0:7..8
  %11 = valueConst ${0x7ffa_0000_0000_0000n} @0:8..9
  %12 = valueConst 0 @0:0..1
  %13 = tagTest %12, empty @0:1..2
  %14 = boxBool %13 @0:1..2
  %15 = int i32, 7 @0:2..3
  %16 = intrinsic intr0 args=[%15, %15] @0:3..4
  %17 = callRuntimeNT rt0 args=[] @0:4..5
  throw %5, none`,
          ),
        ],
        true,
      ),
    );
  });
});

describe("lop intrinsics fill their template (D164)", () => {
  test("every template kind of the real table becomes its LIR op with the call's operands", () => {
    lowersTo(
      hirModule(
        [
          hirFn(
            0,
            "script",
            3,
            `b0: handler=none
  %3 = machineInt i32, 6 @0:0..1
  %4 = machineInt i32, 7 @0:0..1
  %5 = intrinsic ${intr("add32")} args=[%3, %4] @0:1..2
  %6 = intrinsic ${intr("slt32")} args=[%5, %4] @0:1..2
  %7 = intrinsic ${intr("sitofpI32ToF64")} args=[%5] @0:2..3
  %8 = intrinsic ${intr("fadd64")} args=[%7, %7] @0:2..3
  %9 = intrinsic ${intr("fneg64")} args=[%8] @0:2..3
  %10 = intrinsic ${intr("foeq64")} args=[%8, %9] @0:2..3
  %11 = machineInt i64, 4096 @0:3..4
  %12 = intrinsic ${intr("intToPtrI64ToPtr")} args=[%11] @0:3..4
  %13 = intrinsic ${intr("load32")} args=[%12] @0:4..5
  intrinsic ${intr("store32")} args=[%12, %13] @0:4..5
  %14 = intrinsic ${intr("loadRefObject")} args=[%12] @0:5..6
  intrinsic ${intr("storeRefObject")} args=[%12, %14] @0:5..6
  %15 = intrinsic ${intr("loadShapeObject")} args=[%14] @0:6..7
  %16 = intrinsic ${intr("boxRefObject")} args=[%14] @0:6..7
  %17 = intrinsic ${intr("isInt32")} args=[%16] @0:7..8
  %18 = intrinsic ${intr("boxInt32")} args=[%5] @0:8..9
  %19 = intrinsic ${intr("boxBool")} args=[%6] @0:8..9
  %20 = intrinsic ${intr("boxF64")} args=[%8] @0:8..9
  return %16`,
          ),
        ],
        true,
      ),
      lirModule(
        [],
        [
          lirFn(
            0,
            0,
            `${prologue(0)}
b1(): normal
  %3 = int i32, 6 @0:0..1
  %4 = int i32, 7 @0:0..1
  %5 = iarith add, %3, %4 @0:1..2
  %6 = icmp slt, %5, %4 @0:1..2
  %7 = conv sitofp, %5 to=f64 @0:2..3
  %8 = farith add, %7, %7 @0:2..3
  %9 = farith neg, %8, none @0:2..3
  %10 = fcmp oeq, %8, %9 @0:2..3
  %11 = int i64, 4096 @0:3..4
  %12 = conv intToPtr, %11 to=raw @0:3..4
  %13 = loadRaw %12, 0 ty=i32 @0:4..5
  storeRaw %12, 0, %13 @0:4..5
  %14 = loadRawOwned %12, 0 ty=ref(kinds=[object]) @0:5..6
  storeRawOwned %12, 0, %14 @0:5..6
  %15 = loadShape %14 @0:6..7
  %16 = boxRef %14 @0:6..7
  %17 = tagTest %16, int32 @0:7..8
  %18 = boxInt32 %5 @0:8..9
  %19 = boxBool %6 @0:8..9
  %20 = boxF64 %8 @0:8..9
  return %16`,
          ),
        ],
        true,
      ),
      TABLE,
    );
  });

  test("an unbox row under its tag test's branch (D228) is not yet implemented here (D126)", () => {
    const span = (start: number, end: number): LowerError["span"] => ({ file: 0, start, end }) as LowerError["span"];
    failsWith(
      hirModule(
        [
          hirFn(
            0,
            "script",
            3,
            `b0: handler=none
  %3 = intrinsic ${intr("isInt32")} args=[%1] @0:0..1
  branch %3, b1, b2
b1: handler=none
  %4 = intrinsic ${intr("unboxInt32")} args=[%1] @0:1..2
  %5 = intrinsic ${intr("unboxF64")} args=[%1] @0:2..3
  return %1
b2: handler=none
  %6 = intrinsic ${intr("isBool")} args=[%1] @0:3..4
  branch %6, b3, b4
b3: handler=none
  %7 = intrinsic ${intr("unboxBool")} args=[%1] @0:4..5
  return %1
b4: handler=none
  return %1`,
          ),
        ],
        true,
      ),
      [
        { k: "notYetImplemented", construct: "branch", span: span(0, 9) },
        { k: "notYetImplemented", construct: "unboxInt32 intrinsic", span: span(1, 2) },
        { k: "notYetImplemented", construct: "unboxF64 intrinsic", span: span(2, 3) },
        { k: "notYetImplemented", construct: "branch", span: span(0, 9) },
        { k: "notYetImplemented", construct: "unboxBool intrinsic", span: span(4, 5) },
      ],
      RUNTIME,
      TABLE,
    );
  });
});

describe("direct-only functions (D219)", () => {
  test("a function with only a direct entry is not yet implemented here, before its parameters are read (D126)", () => {
    failsWith(
      hirModule(
        [
          `
func fn0 stage=generic name=s"f" kind=${STRICT} restParam=false captures=[] entries=direct result=machine(m=i32) span=@0:0..9 {
  params (%0: machine(m=i32))
  resumePoints []
b0: handler=none
  return %0
}
`,
        ],
        true,
      ),
      [{ k: "notYetImplemented", construct: "direct-only function", span: { file: 0, start: 0, end: 9 } as LowerError["span"] }],
    );
  });
});

describe("C intrinsics are External calls (D168)", () => {
  test("each C row becomes an invoke of one External per symbol; a never-returning one ends in a trap (D201)", () => {
    lowersTo(
      hirModule(
        [
          hirFn(
            0,
            "script",
            3,
            `b0: handler=none
  %3 = machineInt i32, 1 @0:1..2
  %4 = intrinsic intr2 args=[%3, %3] @0:2..3
  %5 = intrinsic intr2 args=[%4, %3] @0:3..4
  intrinsic intr3 args=[%5] @0:4..5
  unreachable`,
          ),
        ],
        true,
      ),
      lirModule(
        [],
        [
          lirFn(
            0,
            0,
            `${prologue(0)}
b1(): normal
  %3 = int i32, 1 @0:1..2
  invoke callee=external(sym=(mangled="sample_c")) args=[%3, %3] normal=b2() unwind=none
b2(%4: i32): normal
  invoke callee=external(sym=(mangled="sample_c")) args=[%4, %3] normal=b3() unwind=none
b3(%5: i32): normal
  invoke callee=external(sym=(mangled="sample_exit")) args=[%5] normal=b4() unwind=none
b4(): normal
  trap unreachable`,
          ),
        ],
        true,
        ["f"],
        [],
        [
          '(sym=(mangled="sample_c") sig=(params=[(ty=i32 conv=borrowed), (ty=i32 conv=borrowed)] ret=(ty=i32 conv=owned)) mayThrow=false)',
          '(sym=(mangled="sample_exit") sig=(params=[(ty=i32 conv=borrowed)] ret=none) mayThrow=false)',
        ],
      ),
    );
  });
});

describe("strings through static cells (D150)", () => {
  test("string constants, property names and global names share one string cell per distinct string", () => {
    const strings = ["f", "console", "log", "a", "b"];
    lowersTo(
      hirModule(
        [
          hirFn(
            0,
            "script",
            3,
            `b0: handler=none
  %3 = globalLoad s"console", false @0:0..1
  %4 = getProp %3 key=name(s=s"log") @0:1..2
  %5 = number 1 @0:2..3
  %6 = number 2 @0:3..4
  %7 = binary "+", %5, %6 @0:2..4
  %8 = call %4, %3 args=[(v=%7 spread=false)] @0:0..5
  %9 = string s"a" @0:5..6
  %10 = string s"b" @0:6..7
  %11 = binary "+", %9, %10 @0:5..7
  %12 = string s"a" @0:7..8
  globalStore s"log", %11, true @0:8..9
  return %12`,
          ),
        ],
        false,
        strings,
      ),
      lirModule(
        ["rt_globalLoad", "rt_getProp", "rt_add", "rt_call", "rt_globalStore"],
        [
          lirFn(
            0,
            0,
            `${prologue(0)}
b1(): normal
  %3 = staticCell static0 @0:0..1
  %4 = int i1, 0 @0:0..1
  invoke callee=runtime(fn=rt0) args=[%3, %4] normal=b2() unwind=none
b2(%5: value): normal
  %6 = staticCell static1 @0:1..2
  invoke callee=runtime(fn=rt1) args=[%5, %6] normal=b3() unwind=none
b3(%7: value): normal
  %8 = valueConst ${int32(1)} @0:2..3
  %9 = valueConst ${int32(2)} @0:3..4
  invoke callee=runtime(fn=rt2) args=[%8, %9] normal=b4() unwind=none
b4(%10: value): normal
  %11 = int i32, 1 @0:0..5
  %12 = valueConst 10 @0:0..5
  %13 = valueConst 10 @0:0..5
  %14 = valueConst 10 @0:0..5
  %15 = valueConst 10 @0:0..5
  invoke callee=runtime(fn=rt3) args=[%7, %5, %11, %10, %12, %13, %14, %15] normal=b5() unwind=none
b5(%16: value): normal
  %17 = staticCell static2 @0:5..6
  %18 = staticCell static3 @0:6..7
  invoke callee=runtime(fn=rt2) args=[%17, %18] normal=b6() unwind=none
b6(%19: value): normal
  %20 = staticCell static2 @0:7..8
  %21 = staticCell static1 @0:8..9
  %22 = int i1, 1 @0:8..9
  invoke callee=runtime(fn=rt4) args=[%21, %19, %22] normal=b7() unwind=none
b7(): normal
  return %20`,
          ),
        ],
        false,
        strings,
        ["console", "log", "a", "b"],
      ),
    );
  });
});

describe("what does not lower yet is reported, never lowered silently", () => {
  const span = { file: 0, start: 0, end: 9 } as LowerError["span"];
  const at = (start: number, end: number): LowerError["span"] => ({ ...span, start, end });


  const RET1 = "b0: handler=none\n  return %1";
  const one = (kind: string, body = RET1, params = 3, opts: FnOpts = {}): string => hirModule([hirFn(0, kind, params, body, opts)]);
  const nyi = (construct: string, where: LowerError["span"] = span): LowerError => ({ k: "notYetImplemented", construct, span: where });
  const CASES: readonly { readonly name: string; readonly hir: string; readonly errors: readonly LowerError[] }[] = [
    { name: "generator function", hir: one("generator(strict=true async=false)"), errors: [nyi("generator function")] },
    { name: "async generator function", hir: one("generator(strict=true async=true)"), errors: [nyi("async generator function")] },
    { name: "async function", hir: one("async(strict=true arrow=false)"), errors: [nyi("async function")] },
    { name: "class field initialiser", hir: one("classFieldInit"), errors: [nyi("class field initialiser")] },
    { name: "eval code", hir: one("evalCode(contract=none strict=true)"), errors: [nyi("eval code")] },
    { name: "top-level await", hir: one("module(topLevelAwait=true)"), errors: [nyi("top-level await")] },
    {
      name: "closure captures",
      hir: hirModule([hirFn(0, STRICT, 4, "b0: handler=none\n  return %3", { captures: "bind0" })], false, ["f"], {
        bindings: '(id=bind0 name=s"f" kind=let home=captured(index=0))',
      }),
      errors: [nyi("closure captures")],
    },
    { name: "rest parameter", hir: one(STRICT, "b0: handler=none\n  return %3", 4, { restParam: true }), errors: [nyi("rest parameter")] },
    { name: "new.target read in the body", hir: one(STRICT, "b0: handler=none\n  return %2"), errors: [nyi("new.target in the direct entry")] },
    {
      name: "exception handler and caught",
      hir: one(
        STRICT,
        `b0: handler=none
  %3 = undefined @0:1..2
  jump b1
b1: handler=b2
  %4 = call %1, %3 args=[] @0:2..3
  return %4
b2: handler=none
  %5 = caught @0:3..4
  return %5`,
      ),
      errors: [nyi("exception handler"), nyi("caught", at(3, 4))],
    },
    {
      name: "speculated function",
      hir: hirModule([hirFn(0, STRICT, 3, RET1, { resumePoints: "(id=r0 block=b0 after=0 live=[])" })], false, ["f"], {
        current: [
          `
func fn0 stage=speculated name=s"f" kind=${STRICT} restParam=false captures=[] entries=both result=value span=@0:0..9 {
  params (${hirParams(3)})
  frameStates []
  virtualObjects []
b0: handler=none entry=(func=fn0 resume=r0) origin=none
  return %1
}
`,
        ],
      }),
      errors: [nyi("speculated function")],
    },
    {
      name: "spread arguments",
      hir: one("script", "b0: handler=none\n  %3 = call %1, %1 args=[(v=%1 spread=true)] @0:1..2\n  return %3"),
      errors: [nyi("spread arguments", at(1, 2))],
    },
    {
      name: "switch",
      hir: one(
        "script",
        "b0: handler=none\n  %3 = number 1 @0:1..2\n  %4 = number 2 @0:2..3\n  switch %3 cases=[(lit=%4 edge=b1)] dflt=b2\nb1: handler=none\n  return %3\nb2: handler=none\n  return %4",
      ),
      errors: [nyi("switch")],
    },
    { name: "tail call", hir: one(STRICT, "b0: handler=none\n  tailCall %1, %1 args=[]"), errors: [nyi("tailCall")] },
    {
      name: "yield and resumed",
      hir: one(
        "generator(strict=true async=false)",
        `b0: handler=none
  yield %1, b1, b2, b3
b1: handler=none
  %3 = resumed @0:1..2
  return %3
b2: handler=none
  %4 = resumed @0:2..3
  return %4
b3: handler=none
  %5 = resumed @0:3..4
  throw %5`,
      ),
      errors: [nyi("generator function"), nyi("yield"), nyi("resumed", at(1, 2)), nyi("resumed", at(2, 3)), nyi("resumed", at(3, 4))],
    },
    {
      name: "await and resumed",
      hir: one(
        "async(strict=true arrow=false)",
        `b0: handler=none
  await %1, b1, b2
b1: handler=none
  %3 = resumed @0:1..2
  return %3
b2: handler=none
  %4 = resumed @0:2..3
  throw %4`,
      ),
      errors: [nyi("async function"), nyi("await"), nyi("resumed", at(1, 2)), nyi("resumed", at(2, 3))],
    },
    {
      name: "an op with no lowering yet (closure)",
      hir: hirModule([hirFn(0, "script", 3, "b0: handler=none\n  %3 = closure fn1 captures=[] home=none @0:1..2\n  return %3"), hirFn(1, STRICT, 3, RET1)]),
      errors: [nyi("closure", at(1, 2))],
    },
  ];
  for (const c of CASES) test(`${c.name} is not yet implemented (D126)`, () => failsWith(c.hir, c.errors));

  test("a runtime function declared without a result for an op that has one is reported", () => {
    const noResult = new Map(RUNTIME);
    noResult.set("rt_add", declOf(`sig=(params=[${B}, ${B}] ret=none) ${JS}`));
    failsWith(
      one("script", `b0: handler=none\n  %3 = number 1 @0:1..2\n  %4 = binary "+", %3, %3 @0:2..3\n  return %4`),
      [{ k: "runtimeResult", name: "rt_add", span: at(2, 3) }],
      noResult,
    );
  });

  test("well-known symbol keys and branches are not yet implemented (D126)", () => {
    failsWith(
      hirModule(
        [
          hirFn(
            0,
            "script",
            3,
            `b0: handler=none
  %3 = getProp %1 key=symbol(wk=iterator) @0:1..2
  %4 = bool true @0:2..3
  branch %4, b1, b2
b1: handler=none
  return %3
b2: handler=none
  return %4`,
          ),
        ],
      ),
      [
        { k: "notYetImplemented", construct: "well-known symbol key", span: at(1, 2) },
        { k: "notYetImplemented", construct: "branch", span },
      ],
    );
  });

  test("a call with more arguments than registers is not yet implemented; a missing runtime function is reported", () => {
    failsWith(
      hirModule([
        hirFn(
          0,
          "script",
          3,
          `b0: handler=none
  %3 = call %1, %1 args=[(v=%1 spread=false), (v=%1 spread=false), (v=%1 spread=false), (v=%1 spread=false), (v=%1 spread=false)] @0:1..2
  %4 = binary "-", %1, %1 @0:2..3
  return %4`,
        ),
      ]),
      [
        { k: "notYetImplemented", construct: "more than 4 call arguments", span: at(1, 2) },
        { k: "runtimeMissing", name: "rt_sub", span: at(2, 3) },
      ],
    );
  });
});
