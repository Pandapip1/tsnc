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
  function lowered into a call to nothing;
- lowered LIR-pre that Perceus (10.3) cannot count: every lowered module that verifies also goes through
  perceusModule, and the result must pass verifyLirCounted (every L rule, the balance rule L13 included).
Each module is hand-written HIR₀ in the text form, checked with verifyHirModule first; the expected LIR is
hand-written text, compared as data after parsing.
*/
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CELL_KINDS, effectsOf, fileId, funcId, parseHir, parseLir, stringId, verifyHirModule, verifyLirCountedModule, verifyLirModule } from "../src/ir/index.js";
import type { IntrinsicDef, IntrinsicId, MachineOrJs, MachineType } from "../src/ir/index.js";
import { INTRINSICS as TABLE, INTRINSICS_BY_NAME } from "tsnc-intrinsics/table";
import { entrySymbol, lowerModule } from "../src/lir-build/index.js";
import { perceusModule } from "../src/ownership/index.js";
import type { LowerError, RuntimeRow } from "../src/lir-build/index.js";

const B = "(ty=value conv=borrowed)";
const O = "(ty=value conv=owned)";
const RET = "ret=(ty=value conv=owned)";
const JS = "mayThrow=true mayCallJs=true allocates=true reads=true writes=true";
const PURE = "mayThrow=false mayCallJs=false allocates=false reads=false writes=false";

const V = { k: "js" } as const;
const M = (m: MachineType): MachineOrJs => ({ k: "machine", m });
const JS_FX: RuntimeRow["effects"] = { throws: true, callsJs: true, allocates: true, reads: true, writes: true };
const PURE_FX: RuntimeRow["effects"] = { throws: false, callsJs: false, allocates: false, reads: false, writes: false };

const RUNTIME_ROWS: Readonly<Record<string, { readonly row: RuntimeRow; readonly lir: string }>> = {
  rt_add: { row: { params: [V, V], result: V, effects: JS_FX }, lir: `sig=(params=[${B}, ${B}] ${RET}) ${JS}` },
  rt_strictEq: { row: { params: [V, V], result: V, effects: PURE_FX }, lir: `sig=(params=[${B}, ${B}] ${RET}) ${PURE}` },
  rt_getProp: { row: { params: [V, V], result: V, effects: JS_FX }, lir: `sig=(params=[${B}, ${B}] ${RET}) ${JS}` },
  rt_setProp: {
    row: { params: [V, V, V, M("i1")], result: null, effects: JS_FX },
    lir: `sig=(params=[${B}, ${B}, ${B}, (ty=i1 conv=borrowed)] ret=none) ${JS}`,
  },
  rt_call: {
    row: { params: [V, V, M("i32"), V, V, V, V, { k: "owned", of: V }], result: V, effects: JS_FX },
    lir: `sig=(params=[${B}, ${B}, (ty=i32 conv=borrowed), ${B}, ${B}, ${B}, ${B}, (ty=value conv=owned)] ${RET}) ${JS}`,
  },
  rt_globalLoad: { row: { params: [V, M("i1")], result: V, effects: JS_FX }, lir: `sig=(params=[${B}, (ty=i1 conv=borrowed)] ${RET}) ${JS}` },
  rt_globalStore: {
    row: { params: [V, V, M("i1")], result: null, effects: JS_FX },
    lir: `sig=(params=[${B}, ${B}, (ty=i1 conv=borrowed)] ret=none) ${JS}`,
  },
  rt_liveCells: { row: { params: [], result: M("i32"), effects: PURE_FX }, lir: `sig=(params=[] ret=(ty=i32 conv=owned)) ${PURE}` },
};

const RUNTIME: ReadonlyMap<string, RuntimeRow> = new Map(Object.entries(RUNTIME_ROWS).map(([name, r]) => [name, r.row]));

const INTRINSICS: readonly IntrinsicDef[] = [
  {
    id: 0 as IntrinsicId,
    name: "add32",
    params: [
      { k: "machine", m: "i32" },
      { k: "machine", m: "i32" },
    ],
    result: { k: "machine", m: "i32" },
    effects: { throws: false, callsJs: false, allocates: false, reads: false, writes: false },
    lower: { k: "llvm", name: "add" },
  },
  {
    id: 1 as IntrinsicId,
    name: "liveCells",
    params: [],
    result: { k: "machine", m: "i32" },
    effects: { throws: false, callsJs: false, allocates: false, reads: true, writes: false },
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
    effects: { throws: false, callsJs: false, allocates: false, reads: true, writes: true },
    lower: { k: "c", symbol: "sample_c" },
  },
  {
    id: 3 as IntrinsicId,
    name: "sample_exit",
    params: [{ k: "machine", m: "i32" }],
    result: { k: "never" },
    effects: { throws: false, callsJs: false, allocates: false, reads: true, writes: true },
    lower: { k: "c", symbol: "sample_exit" },
  },
  {
    id: 4 as IntrinsicId,
    name: "sample_js",
    params: [{ k: "machine", m: "i32" }],
    result: { k: "machine", m: "i32" },
    effects: { throws: false, callsJs: true, allocates: false, reads: true, writes: true },
    lower: { k: "c", symbol: "sample_js" },
  },
];


const STRICT = "normal(strict=true thisMode=strict constructorKind=none)";
const CLOSURE_H = "js(prims={} obj=callable)";
const CLOSURE_L = `ref(kinds=[${CELL_KINDS.join(", ")}])`;

type FnOpts = { readonly restParam?: boolean; readonly captures?: string; readonly resumePoints?: string };

const hirParams = (params: number): string =>
  [`%0: ${CLOSURE_H}`, ...Array.from({ length: params - 1 }, (_, i) => `%${i + 1}: value`)].join(", ");

const hirFn = (id: number, kind: string, params: number, body: string, opts: FnOpts = {}): string => `
func fn${id} stage=generic name=s"f" kind=${kind} restParam=${opts.restParam ?? false} captures=[${opts.captures ?? ""}] span=@0:0..9 {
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
  funcs: readonly LirEntry[],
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
runtimeFns [${runtimeNames.map((n, i) => `(id=rt${i} name=s"${n}" ${RUNTIME_ROWS[n]!.lir})`).join(", ")}]
externals [${externals.join(", ")}]
resumePoints []
${funcs.map((e) => e.direct).join("")}${funcs.map((e) => genericFn(e, funcs.length)).join("")}`;

const mangled = (entry: string, id: number): string => `_ZN1f1f${`f.${entry}.${id}`.length}f.${entry}.${id}Ev`;

type LirEntry = { readonly id: number; readonly declared: number; readonly direct: string };

const genericFn = (e: LirEntry, count: number): string => {
  const id = count + e.id;
  const regs = (argc: number): string =>
    Array.from({ length: e.declared }, (_, i) => (i < argc ? `%${4 + i}` : "%9")).join(", ");
  const joined = Array.from({ length: e.declared }, (_, i) => `%${10 + i}`);
  const body =
    e.declared === 0
      ? `  tailCall callee=func(func=fn${e.id}) args=[%0, %1, %2]`
      : `  %9 = valueConst 10 @0:0..9
  switchInt %3 cases=[${Array.from({ length: e.declared }, (_, k) => `(v=${k} edge=b1(${regs(k)}))`).join(", ")}] dflt=b1(${regs(e.declared)})
b1(${joined.map((v) => `${v}: value`).join(", ")}): normal
  tailCall callee=func(func=fn${e.id}) args=[%0, %1, %2, ${joined.join(", ")}]`;
  return `
func fn${id} name=(mangled="${mangled("generic", id)}") linkage=internal sig=(params=[(ty=${CLOSURE_L} conv=owned), ${O}, ${B}, (ty=i32 conv=borrowed), ${O}, ${O}, ${O}, ${O}, ${O}] ret=(ty=value conv=owned)) kind=jsEntry(entry=generic(direct=fn${e.id})) span=@0:0..9 {
b0(%0: ${CLOSURE_L}, %1: value, %2: value, %3: i32, %4: value, %5: value, %6: value, %7: value, %8: value): normal
${body}
}
`;
};

const lirFn = (id: number, declared: number, body: string): LirEntry => ({
  id,
  declared,
  direct: `
func fn${id} name=(mangled="${mangled("direct", id)}") linkage=internal sig=(params=[${[
  `(ty=${CLOSURE_L} conv=owned)`,
  "(ty=value conv=owned)",
  "(ty=value conv=borrowed)",
  ...Array.from({ length: declared }, () => "(ty=value conv=owned)"),
].join(", ")}] ret=(ty=value conv=owned)) kind=jsEntry(entry=direct) span=@0:0..9 {
${body}
}
`,
});

const prologue = (declared: number): string => {
  const params = [`%0: ${CLOSURE_L}`, ...Array.from({ length: declared + 2 }, (_, i) => `%${i + 1}: value`)];
  const n = params.length;
  return `b0(${params.join(", ")}): normal
  %${n} = boxRef %0 @0:0..9
  jump b1()`;
};

const int32 = (i: number): string => `${0xfffe_0000_0000_0000n | BigInt.asUintN(32, BigInt(i))}`;

const lower = (hir: string, runtime: ReadonlyMap<string, RuntimeRow> = RUNTIME, intrinsics: readonly IntrinsicDef[] = INTRINSICS) => {
  const { strings, module } = parseHir(hir);
  assert.deepEqual(verifyHirModule(module, { strings, intrinsics }), []);
  return lowerModule({ strings, module, runtime, intrinsics });
};

const lowered = (hir: string, intrinsics: readonly IntrinsicDef[]) => {
  const r = lower(hir, RUNTIME, intrinsics);
  assert.equal(r.kind, "ok", r.kind === "err" ? JSON.stringify(r.error) : "");
  if (r.kind !== "ok") throw new Error("not lowered");
  const ctx = { strings: r.value.strings, intrinsics };
  const diagnostics = verifyLirModule(r.value.module, ctx);
  if (diagnostics.length === 0) assert.deepEqual(verifyLirCountedModule(perceusModule(r.value.module, intrinsics), ctx), [], "Perceus output passes every L rule, L13 included");
  return { value: r.value, diagnostics };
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
  runtime: ReadonlyMap<string, RuntimeRow> = RUNTIME,
  intrinsics: readonly IntrinsicDef[] = INTRINSICS,
): void => {
  const r = lower(hir, runtime, intrinsics);
  assert.deepEqual(r, { kind: "err", error: errors });
};

describe("generic ops become runtime calls (9.1)", () => {
  test("a throwing op is an invoke whose result is the next block's first parameter; a pure one is callNT", () => {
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
  %7 = callNT callee=runtime(fn=rt1) args=[%6, %4] @0:0..9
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
  invoke callee=runtime(fn=rt0) args=[%3, %5] normal=b2() unwind=none
b2(%6: value): normal
  invoke callee=runtime(fn=rt0) args=[%3, %6] normal=b3() unwind=none
b3(%7: value): normal
  %8 = valueConst ${int32(1)} @0:3..4
  %9 = int i1, 1 @0:3..4
  invoke callee=runtime(fn=rt1) args=[%3, %8, %7, %9] normal=b4() unwind=none
b4(): normal
  %10 = int i32, 1 @0:4..5
  %11 = valueConst 10 @0:4..5
  %12 = valueConst 10 @0:4..5
  %13 = valueConst 10 @0:4..5
  %14 = valueConst 10 @0:4..5
  invoke callee=runtime(fn=rt2) args=[%6, %3, %10, %7, %11, %12, %13, %14] normal=b5() unwind=none
b5(%15: value): normal
  return %15`,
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
  %5 = valueConst ${int32(2147483647)} @0:1..2
  invoke callee=runtime(fn=rt0) args=[%3, %5] normal=b2() unwind=none
b2(%6: value): normal
  %7 = valueConst ${0x41e2_0000_0000_0000n} @0:2..3
  invoke callee=runtime(fn=rt0) args=[%3, %7] normal=b3() unwind=none
b3(%8: value): normal
  %9 = valueConst ${0x41f1_ffff_ffc0_0000n} @0:3..4
  invoke callee=runtime(fn=rt0) args=[%3, %9] normal=b4() unwind=none
b4(%10: value): normal
  return %10`,
          ),
        ],
      ),
    );
  });
});

describe("control flow", () => {
  test("a branch tests its boolean with the true tag test (D213); each edge passes its own phi values, also two edges to one block", () => {
    lowersTo(
      hirModule([
        hirFn(
          0,
          "script",
          3,
          `b0: handler=none
  %3 = bool true @0:1..2
  %4 = number 1 @0:2..3
  %5 = number 2 @0:3..4
  branch %3, b1, b2
b1: handler=none
  jump b3
b2: handler=none
  jump b3
b3: handler=none
  %6 = phi value [b1: %4, b2: %5]
  return %6`,
        ),
        hirFn(
          1,
          "script",
          3,
          `b0: handler=none
  %3 = bool false @0:1..2
  %4 = number 1 @0:2..3
  %5 = number 2 @0:3..4
  branch %3, b1, b1
b1: handler=none
  %6 = phi value [b0: %4, b0: %5]
  return %6`,
        ),
      ]),
      lirModule(
        [],
        [
          lirFn(
            0,
            0,
            `${prologue(0)}
b1(): normal
  %4 = valueConst 7 @0:1..2
  %5 = valueConst ${int32(1)} @0:2..3
  %6 = valueConst ${int32(2)} @0:3..4
  %7 = tagTest %4, true @0:0..9
  branch %7, b2(), b3(), none
b2(): normal
  jump b4(%5)
b3(): normal
  jump b4(%6)
b4(%8: value): normal
  return %8`,
          ),
          lirFn(
            1,
            0,
            `${prologue(0)}
b1(): normal
  %4 = valueConst 6 @0:1..2
  %5 = valueConst ${int32(1)} @0:2..3
  %6 = valueConst ${int32(2)} @0:3..4
  %7 = tagTest %4, true @0:0..9
  branch %7, b2(%5), b2(%6), none
b2(%8: value): normal
  return %8`,
          ),
        ],
      ),
    );
  });

  test("new.target is the direct entry's borrowed third parameter (D212)", () => {
    lowersTo(
      hirModule([hirFn(0, STRICT, 3, "b0: handler=none\n  return %2")]),
      lirModule(
        [],
        [
          lirFn(
            0,
            0,
            `${prologue(0)}
b1(): normal
  return %2`,
          ),
        ],
      ),
    );
  });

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
  %18 = callNT callee=runtime(fn=rt0) args=[] @0:4..5
  throw %6, none`,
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
  %4 = int i32, 6 @0:0..1
  %5 = int i32, 7 @0:0..1
  %6 = iarith add, %4, %5 @0:1..2
  %7 = icmp slt, %6, %5 @0:1..2
  %8 = conv sitofp, %6 to=f64 @0:2..3
  %9 = farith add, %8, %8 @0:2..3
  %10 = farith neg, %9, none @0:2..3
  %11 = fcmp oeq, %9, %10 @0:2..3
  %12 = int i64, 4096 @0:3..4
  %13 = conv intToPtr, %12 to=raw @0:3..4
  %14 = loadRaw %13, 0 ty=i32 @0:4..5
  storeRaw %13, 0, %14 @0:4..5
  %15 = loadRawOwned %13, 0 ty=ref(kinds=[object]) @0:5..6
  storeRawOwned %13, 0, %15 @0:5..6
  %16 = loadShape %15 @0:6..7
  %17 = boxRef %15 @0:6..7
  %18 = tagTest %17, int32 @0:7..8
  %19 = boxInt32 %6 @0:8..9
  %20 = boxBool %7 @0:8..9
  %21 = boxF64 %9 @0:8..9
  return %17`,
          ),
        ],
        true,
      ),
      TABLE,
    );
  });

  test("an unbox row is not yet implemented until a branch can supply its tag proof (D126, LW3)", () => {
    const span = (start: number, end: number): LowerError["span"] => ({ file: 0, start, end }) as LowerError["span"];
    failsWith(
      hirModule(
        [
          hirFn(
            0,
            "script",
            3,
            `b0: handler=none
  %3 = intrinsic ${intr("unboxInt32")} args=[%1] @0:1..2
  %4 = intrinsic ${intr("unboxF64")} args=[%1] @0:2..3
  %5 = intrinsic ${intr("unboxBool")} args=[%1] @0:3..4
  %6 = intrinsic ${intr("unboxRefObject")} args=[%1] @0:4..5
  return %1`,
          ),
        ],
        true,
      ),
      [
        { k: "notYetImplemented", construct: "unboxInt32 intrinsic", span: span(1, 2) },
        { k: "notYetImplemented", construct: "unboxF64 intrinsic", span: span(2, 3) },
        { k: "notYetImplemented", construct: "unboxBool intrinsic", span: span(3, 4) },
        { k: "notYetImplemented", construct: "unboxRef intrinsic", span: span(4, 5) },
      ],
      RUNTIME,
      TABLE,
    );
  });
});

describe("C intrinsics are External calls (D168)", () => {
  test("a C row that cannot throw or call JS is a callNT, one that can is an invoke (EX1); one External per symbol; never ends in a trap (D201)", () => {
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
  %5 = intrinsic intr4 args=[%4] @0:3..4
  %6 = intrinsic intr2 args=[%5, %3] @0:4..5
  intrinsic intr3 args=[%6] @0:5..6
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
  %4 = int i32, 1 @0:1..2
  %5 = callNT callee=external(sym=(mangled="sample_c")) args=[%4, %4] @0:2..3
  invoke callee=external(sym=(mangled="sample_js")) args=[%5] normal=b2() unwind=none
b2(%6: i32): normal
  %7 = callNT callee=external(sym=(mangled="sample_c")) args=[%6, %4] @0:4..5
  callNT callee=external(sym=(mangled="sample_exit")) args=[%7] @0:5..6
  trap unreachable`,
          ),
        ],
        true,
        ["f"],
        [],
        [
          '(sym=(mangled="sample_c") sig=(params=[CI, CI] ret=(ty=i32 conv=owned)) mayThrow=false mayCallJs=false allocates=false reads=true writes=true)',
          '(sym=(mangled="sample_js") sig=(params=[CI] ret=(ty=i32 conv=owned)) mayThrow=false mayCallJs=true allocates=false reads=true writes=true)',
          '(sym=(mangled="sample_exit") sig=(params=[CI] ret=none) mayThrow=false mayCallJs=false allocates=false reads=true writes=true)',
        ].map((x) => x.replaceAll("CI", "(ty=i32 conv=borrowed)")),
      ),
    );
  });
});

describe("symbols (13.6, D215)", () => {
  test("package, path parts without the extension, name, entry and FuncId, parameters v", () => {
    const strings = ["pkg", "lib/core/main.ts", "1.0.0", "dir.v2/mod"];
    const file = (path: number) => ({ id: fileId(0), path: stringId(path), importsIntrinsics: false, package: stringId(0), version: stringId(2) });
    assert.equal(entrySymbol(strings, file(1), "fib", "direct", funcId(3)).mangled, "_ZN3pkg3lib4core4main12fib.direct.3Ev");
    assert.equal(entrySymbol(strings, file(3), "g", "generic", funcId(12)).mangled, "_ZN3pkg6dir.v23mod12g.generic.12Ev");
    assert.equal(entrySymbol(strings, file(1), "\u03c0", "direct", funcId(0)).mangled, "_ZN3pkg3lib4core4main11\u03c0.direct.0Ev");
  });

  test("two same-named functions in one file get distinct symbols for both entries", () => {
    const r = lower(hirModule([hirFn(0, "script", 3, "b0: handler=none\n  return %1"), hirFn(1, "script", 3, "b0: handler=none\n  return %1")]));
    assert.equal(r.kind, "ok");
    if (r.kind !== "ok") return;
    assert.deepEqual(
      r.value.module.funcs.map((f) => f.name.mangled),
      ["_ZN1f1f10f.direct.0Ev", "_ZN1f1f10f.direct.1Ev", "_ZN1f1f11f.generic.2Ev", "_ZN1f1f11f.generic.3Ev"],
    );
  });
});

describe("callsJs (EX1)", () => {
  test("a row's callsJs is HIR effect J, and only then", () => {
    const fx = (name: string) => effectsOf({ op: "intrinsic", id: INTRINSICS.find((d) => d.name === name)!.id, args: [] }, INTRINSICS);
    assert.equal(fx("sample_js").callsJs, true);
    assert.equal(fx("sample_c").callsJs, false);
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
func fn0 stage=speculated name=s"f" kind=${STRICT} restParam=false captures=[] span=@0:0..9 {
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
    { name: "more than 4 parameters in the generic entry", hir: one(STRICT, RET1, 8), errors: [nyi("more than 4 parameters")] },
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
    noResult.set("rt_add", { params: [V, V], result: null, effects: JS_FX });
    failsWith(
      one("script", `b0: handler=none\n  %3 = number 1 @0:1..2\n  %4 = binary "+", %3, %3 @0:2..3\n  return %4`),
      [{ k: "runtimeResult", name: "rt_add", span: at(2, 3) }],
      noResult,
    );
  });

  test("well-known symbol keys are not yet implemented (D126)", () => {
    failsWith(
      hirModule(
        [
          hirFn(
            0,
            "script",
            3,
            `b0: handler=none
  %3 = getProp %1 key=symbol(wk=iterator) @0:1..2
  return %3`,
          ),
        ],
      ),
      [{ k: "notYetImplemented", construct: "well-known symbol key", span: at(1, 2) }],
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
