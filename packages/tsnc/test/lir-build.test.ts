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
];

const symbolOf = (f: HFunc0, entry: string) => ({ mangled: `f${f.id}.${entry}` });

const STRICT = "normal(strict=true thisMode=strict constructorKind=none)";
const CLOSURE_H = "js(prims={} obj=callable)";
const CLOSURE_L = `ref(kinds=[${CELL_KINDS.join(", ")}])`;

const hirFn = (id: number, kind: string, params: number, body: string): string => `
func fn${id} stage=generic name=s"f" kind=${kind} restParam=false captures=[] span=@0:0..9 {
  params (${[`%0: ${CLOSURE_H}`, ...Array.from({ length: params - 1 }, (_, i) => `%${i + 1}: value`)].join(", ")})
  resumePoints []
${body}
}
`;

const hirModule = (funcs: readonly string[], importsIntrinsics = false, strings: readonly string[] = ["f"]): string => `hir
strings [${strings.map((s) => `s${JSON.stringify(s)}`).join(", ")}]
files [(id=file0 path=s"f" importsIntrinsics=${importsIntrinsics} package=s"f" version=s"f")]
bindings []
shapes []
icSites []
envLayouts []
evalContracts []
assumptions []
heapLocs []
generic
${funcs.join("")}
funcs
${funcs.join("")}`;

const lirModule = (
  runtimeNames: readonly string[],
  funcs: readonly string[],
  importsIntrinsics = false,
  strings: readonly string[] = ["f"],
  staticCells: readonly string[] = [],
): string => `lir
strings [${[...strings, ...runtimeNames].map((s) => `s${JSON.stringify(s)}`).join(", ")}]
files [(id=file0 path=s"f" importsIntrinsics=${importsIntrinsics} package=s"f" version=s"f")]
shapes []
icSites []
layouts []
staticCells [${staticCells.map((s) => `string(s=s${JSON.stringify(s)})`).join(", ")}]
runtimeFns [${runtimeNames.map((n, i) => `(id=rt${i} name=s"${n}" ${RUNTIME_ROWS[n]!})`).join(", ")}]
externals []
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
  %${n + 1} = valueConst 10 @0:0..9
  jump b1()`;
};

const int32 = (i: number): string => `${0xfffe_0000_0000_0000n | BigInt.asUintN(32, BigInt(i))}`;

const lower = (hir: string, runtime: ReadonlyMap<string, RuntimeDecl> = RUNTIME) => {
  const { strings, module } = parseHir(hir);
  assert.deepEqual(verifyHirModule(module, { strings, intrinsics: INTRINSICS }), []);
  return lowerModule({ strings, module, runtime, intrinsics: INTRINSICS, symbolOf });
};

const lowersTo = (hir: string, lir: string): void => {
  const r = lower(hir);
  assert.equal(r.kind, "ok", r.kind === "err" ? JSON.stringify(r.error) : "");
  if (r.kind !== "ok") return;
  assert.deepEqual(verifyLirModule(r.value.module, { strings: r.value.strings, intrinsics: INTRINSICS }), []);
  assert.deepEqual(r.value, parseLir(lir));
};

const failsWith = (hir: string, errors: readonly LowerError[], runtime: ReadonlyMap<string, RuntimeDecl> = RUNTIME): void => {
  const r = lower(hir, runtime);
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
  %4 = valueConst ${int32(1)} @0:0..1
  %5 = valueConst ${int32(2)} @0:4..5
  invoke callee=runtime(fn=rt0) args=[%4, %5] normal=b2() unwind=none
b2(%6: value): normal
  %7 = callRuntimeNT rt1 args=[%6, %4] @0:0..9
  return %7`,
          ),
          lirFn(
            1,
            0,
            `${prologue(0)}
b1(): normal
  %4 = valueConst ${int32(1)} @0:0..1
  invoke callee=runtime(fn=rt0) args=[%4, %4] normal=b2() unwind=none
b2(%5: value): normal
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
  %5 = valueConst ${int32(0)} @0:1..2
  invoke callee=runtime(fn=rt0) args=[%2, %5] normal=b2() unwind=none
b2(%6: value): normal
  invoke callee=runtime(fn=rt0) args=[%2, %6] normal=b3() unwind=none
b3(%7: value): normal
  %8 = valueConst ${int32(1)} @0:3..4
  %9 = int i1, 1 @0:3..4
  invoke callee=runtime(fn=rt1) args=[%2, %8, %7, %9] normal=b4() unwind=none
b4(): normal
  %10 = int i32, 1 @0:4..5
  %11 = valueConst 10 @0:4..5
  %12 = valueConst 10 @0:4..5
  %13 = valueConst 10 @0:4..5
  %14 = valueConst 10 @0:4..5
  invoke callee=runtime(fn=rt2) args=[%6, %2, %10, %7, %11, %12, %13, %14] normal=b5() unwind=none
b5(%15: value): normal
  return %15`,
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
  %4 = valueConst ${int32(0)} @0:0..1
  jump b2(%4)
b2(%5: value): normal
  %6 = valueConst ${int32(1)} @0:1..2
  invoke callee=runtime(fn=rt0) args=[%5, %6] normal=b3() unwind=none
b3(%7: value): normal
  jump b2(%7)`,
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
  %4 = valueConst 10 @0:0..1
  %5 = valueConst 2 @0:1..2
  %6 = valueConst 7 @0:2..3
  %7 = valueConst 6 @0:3..4
  %8 = valueConst ${0x8002_0000_0000_0000n} @0:4..5
  %9 = valueConst ${0x3ffa_0000_0000_0000n} @0:5..6
  %10 = valueConst ${0x41e2_0000_0000_0000n} @0:6..7
  %11 = valueConst ${0xfffe_0000_8000_0000n} @0:7..8
  %12 = valueConst ${0x7ffa_0000_0000_0000n} @0:8..9
  %13 = valueConst 0 @0:0..1
  %14 = tagTest %13, empty @0:1..2
  %15 = boxBool %14 @0:1..2
  %16 = int i32, 7 @0:2..3
  %17 = intrinsic intr0 args=[%16, %16] @0:3..4
  %18 = callRuntimeNT rt0 args=[] @0:4..5
  throw %6, none`,
          ),
        ],
        true,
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
  %4 = staticCell static0 @0:0..1
  %5 = int i1, 0 @0:0..1
  invoke callee=runtime(fn=rt0) args=[%4, %5] normal=b2() unwind=none
b2(%6: value): normal
  %7 = staticCell static1 @0:1..2
  invoke callee=runtime(fn=rt1) args=[%6, %7] normal=b3() unwind=none
b3(%8: value): normal
  %9 = valueConst ${int32(1)} @0:2..3
  %10 = valueConst ${int32(2)} @0:3..4
  invoke callee=runtime(fn=rt2) args=[%9, %10] normal=b4() unwind=none
b4(%11: value): normal
  %12 = int i32, 1 @0:0..5
  %13 = valueConst 10 @0:0..5
  %14 = valueConst 10 @0:0..5
  %15 = valueConst 10 @0:0..5
  %16 = valueConst 10 @0:0..5
  invoke callee=runtime(fn=rt3) args=[%8, %6, %12, %11, %13, %14, %15, %16] normal=b5() unwind=none
b5(%17: value): normal
  %18 = staticCell static2 @0:5..6
  %19 = staticCell static3 @0:6..7
  invoke callee=runtime(fn=rt2) args=[%18, %19] normal=b6() unwind=none
b6(%20: value): normal
  %21 = staticCell static2 @0:7..8
  %22 = staticCell static1 @0:8..9
  %23 = int i1, 1 @0:8..9
  invoke callee=runtime(fn=rt4) args=[%22, %20, %23] normal=b7() unwind=none
b7(): normal
  return %21`,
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
