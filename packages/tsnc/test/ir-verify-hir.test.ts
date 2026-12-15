/*
How the HIR verifier can break, and what this file checks:
- a rule never fires (each rule has a minimal violating function that must produce that rule's diagnostic);
- a rule fires on valid IR (every valid fixture must give no diagnostics at all);
- the wrong rule fires for a violation, hiding the real problem (each case checks rule and reason);
- dominance computed wrongly for loops, joins, handlers and suspension targets;
- exception edges treated like normal edges (handler values, H7);
- empty leaking into JS operands, or the allowed carriers (checkInit, boxes, forInNext tests) rejected;
- frame states checked against the wrong function or the wrong resume point;
- the verifier crashing on out-of-range ids instead of reporting them.
Diagnostics are compared as data, not as text.
*/
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { swap } from "./ir-swap.js";
import { assumptionId, fileId, icSiteId, parseHir, ParseError, privateNameId, shapeId, stringId, verifyHir, verifyHirModule } from "../src/ir/index.js";
import type { ArgIndex, LopTemplate } from "tsnc-intrinsics/def";
import type { HFunc0, HFuncS, HirDiagnostic, HirRule, HirWhy, HModule, IntrinsicDef, StateSlot, VerifyContext } from "../src/ir/index.js";

const parseIntrinsic = (): IntrinsicDef => ({
  id: 0 as IntrinsicDef["id"],
  name: "x",
  params: [],
  result: { k: "machine", m: "i32" },
  effects: { throws: false, allocates: false, reads: false, writes: false },
  lower: { k: "llvm", name: "x" },
});

const BOXED = '(id=bind0 name=s"x" kind=let home=box)';
const header = (importsIntrinsics = false, bindings = BOXED): string => `hir
strings [s"f", s"x"]
files [(id=file0 path=s"f" importsIntrinsics=${importsIntrinsics} package=s"f" version=s"x")]
bindings [${bindings}]
shapes [
  (id=shape0 kind=object proto=null props=[] inlineSlots=0 extensible=true dictionary=false acyclic=false trace=(words=[] tail=none) origin=builtin(name=s"f"))
]
icSites []
envLayouts [(id=envl0 slots=[(binding=bind0 name=s"x")])]
evalContracts [
  (id=contract0 span=@0:0..1 strict=false scopes=[(kind=function bindings=[(name=s"x" binding=bind0 kind=let writable=true mayBeUninitialised=true slot=0 envSlot=none)] dynSlot=none)] thisSlot=global newTargetSlot=unavailable homeObjectSlot=unavailable superCallAllowed=false argumentsAllowed=true privateNames=[] varTarget=own)
]
assumptions [(id=asm0 fact=builtinIntact(builtin=s"f"))]
heapLocs []
`;

const NORMAL = "normal(strict=true thisMode=strict constructorKind=none)";
const SLOPPY = "normal(strict=false thisMode=sloppy constructorKind=none)";

const genericTables = (resumePoints = ""): string => `  resumePoints [${resumePoints}]`;
const specTables = (frameStates: string, virtualObjects = ""): string => `  frameStates [${frameStates}]\n  virtualObjects [${virtualObjects}]`;

const fn = (id: number, kind: string, body: string, tables = genericTables(), stage = "generic", captures = ""): string => `
func fn${id} stage=${stage} name=s"f" kind=${kind} restParam=false captures=[${captures}] entries=both result=value span=@0:0..1 {
  params (%0: value, %1: value, %2: value, %3: value)
${tables}
${body}
}
`;

const sp = " @0:0..1";

const VALID: Record<string, string> = {
  branchAndPhi: fn(
    0,
    NORMAL,
    `b0: handler=none
  %4 = number 1${sp}
  %5 = binary "<", %3, %4${sp}
  %6 = toBoolean %5${sp}
  branch %6, b1, b2
b1: handler=none
  jump b2
b2: handler=none
  %7 = phi value [b0: %3, b1: %4]
  return %7`,
  ),
  loop: fn(
    0,
    NORMAL,
    `b0: handler=none
  jump b1
b1: handler=none
  %4 = phi value [b0: %1, b2: %6]
  %5 = toBoolean %4${sp}
  branch %5, b2, b3
b2: handler=none
  %6 = toNumber %4${sp}
  jump b1
b3: handler=none
  return %4`,
  ),
  tryCatch: fn(
    0,
    NORMAL,
    `b0: handler=none
  %4 = undefined${sp}
  jump b1
b1: handler=b2
  %5 = call %1, %4 args=[]${sp}
  return %5
b2: handler=none
  %6 = caught${sp}
  %7 = binary "+", %6, %4${sp}
  return %7`,
  ),
  generator: fn(
    0,
    "generator(strict=true async=false)",
    `b0: handler=none
  yield %1, b1, b2, b3
b1: handler=none
  %4 = resumed${sp}
  return %4
b2: handler=none
  %5 = resumed${sp}
  return %5
b3: handler=none
  %6 = resumed${sp}
  throw %6`,
  ),
  forInAndTdz: fn(
    0,
    NORMAL,
    `b0: handler=none
  %4 = forInStart %1${sp}
  %5 = empty${sp}
  %6 = boxNew %5, bind0${sp}
  jump b1
b1: handler=none
  %7 = forInNext %4${sp}
  %8 = isEmpty %7${sp}
  branch %8, b2, b3
b2: handler=none
  %9 = boxLoad %6${sp}
  %10 = checkInit %9, s"x"${sp}
  return %10
b3: handler=none
  boxStore %6, %7${sp}
  jump b1`,
  ),
  finallyTag: fn(
    0,
    NORMAL,
    `b0: handler=none
  %4 = machineInt i32, 1${sp}
  %5 = machineInt i32, 0${sp}
  switch %4 cases=[(lit=%5 edge=b1)] dflt=b2
b1: handler=none
  return %1
b2: handler=none
  throw %1`,
  ),
  tailCall: fn(
    0,
    NORMAL,
    `b0: handler=none
  tailCall %1, %2 args=[(v=%3 spread=false)]`,
  ),
};

const generic = fn(
  0,
  NORMAL,
  `b0: handler=none
  setProp %1 key=name(s=s"x") val=%3 strict=true${sp}
  %4 = number 1${sp}
  %5 = binary "+", %3, %4${sp}
  return %5`,
  genericTables("(id=r0 block=b0 after=0 live=[%3]), (id=r1 block=b0 after=1 live=[%3])"),
);

const withEntries = (body: string, entry = "(func=fn0 resume=r0)"): string =>
  swap(body, /^(b\d+: handler=\S+)$/gm, `$1 entry=${entry} origin=none`);
const speculated = (body: string, states = "(id=fs0 func=fn0 resume=r1 slots=[value(v=%3)] outer=none)", virtuals = ""): string =>
  fn(0, NORMAL, withEntries(body), specTables(states, virtuals), "speculated");

const VALID_SPECULATED = speculated(
  `b0: handler=none
  setProp %1 key=name(s=s"x") val=%3 strict=true after=(func=fn0 resume=r1)${sp}
  %4 = guardKind %3 prims={int32} obj=none state=fs0${sp}
  %5 = number 1${sp}
  %6 = i32 add, %4, %5, fs0${sp}
  return %6`,
);

const moduleText = (funcs: readonly string[], importsIntrinsics = false): string =>
  header(importsIntrinsics) + "generic\n" + funcs.join("") + "funcs\n" + funcs.join("");
const moduleOf = (...funcs: string[]): HModule => parseHir(moduleText(funcs)).module;
const STRINGS = ["f", "x"];
const ctx = (intrinsics: readonly IntrinsicDef[] = []): VerifyContext => ({ strings: STRINGS, intrinsics });

const diagnose = (
  text: string,
  opts: { readonly intrinsics?: readonly IntrinsicDef[]; readonly importsIntrinsics?: boolean; readonly bindings?: string } = {},
): readonly HirDiagnostic[] => {
  const t = header(opts.importsIntrinsics ?? false, opts.bindings ?? BOXED) + "generic\n" + text + "funcs\n" + text;
  return verifyHirModule(parseHir(t).module, ctx(opts.intrinsics ?? []));
};
const speculatedAgainst = (genericText: string, specText: string): readonly HirDiagnostic[] => {
  const m = moduleOf(genericText);
  const f = parseHir(header() + "generic\nfuncs\n" + specText).module.funcs[0]!;
  return verifyHir(m, f, ctx());
};
const diagnoseSpeculated = (text: string): readonly HirDiagnostic[] => speculatedAgainst(generic, text);

const expectRule = <R extends HirRule>(diags: readonly HirDiagnostic[], rule: R, why: HirWhy[R]): void => {
  assert.ok(
    diags.some((d) => d.rule === rule && d.why === why),
    `expected ${rule} ${why}, got ${JSON.stringify(diags.map((d) => `${d.rule} ${d.why}`))}`,
  );
};

const body = (b: string, kind = NORMAL): string => fn(0, kind, b);

describe("HIR verifier: valid IR passes", () => {
  for (const [name, text] of Object.entries(VALID))
    test(name, () => {
      assert.deepStrictEqual(diagnose(text), []);
    });
  test("HIR0 with resume points", () => {
    assert.deepStrictEqual(diagnose(generic), []);
  });
  test("speculated HIR against its generic twin", () => {
    assert.deepStrictEqual(diagnoseSpeculated(VALID_SPECULATED), []);
  });
});

describe("HIR verifier: each rule rejects a minimal violation", () => {
  test("H1 ids out of order", () => {
    const text = swap(VALID["branchAndPhi"]!, "%4 = number", "%9 = number");
    expectRule(diagnose(text), "H1", "order");
  });
  test("H1 table id differs from its index", () => {
    expectRule(diagnoseSpeculated(swap(VALID_SPECULATED, "(id=fs0", "(id=fs3")), "H1", "tableId");
  });
  test("H2 use of an undefined value", () => {
    expectRule(diagnose(body(`b0: handler=none\n  return %42`)), "H2", "undefined");
  });
  test("H2 use not dominated by its definition", () => {
    const text = body(`b0: handler=none
  %4 = toBoolean %1${sp}
  branch %4, b1, b2
b1: handler=none
  %5 = toNumber %1${sp}
  jump b2
b2: handler=none
  return %5`);
    expectRule(diagnose(text), "H2", "notDominated");
  });
  test("H3 phi with the wrong number of incoming values", () => {
    expectRule(diagnose(swap(VALID["branchAndPhi"]!, "[b0: %3, b1: %4]", "[b0: %3]")), "H3", "incomingCount");
  });
  test("H3 phi incoming out of predecessor order", () => {
    expectRule(diagnose(swap(VALID["branchAndPhi"]!, "[b0: %3, b1: %4]", "[b1: %4, b0: %3]")), "H3", "incomingFrom");
  });
  test("H3 incoming value not a subtype of the phi type", () => {
    expectRule(diagnose(swap(VALID["branchAndPhi"]!, "phi value", "phi js(prims={int32} obj=none)")), "H3", "incomingType");
  });
  test("H3 phi in a block with one predecessor", () => {
    const text = body(`b0: handler=none
  jump b1
b1: handler=none
  %4 = phi value [b0: %1]
  return %4`);
    expectRule(diagnose(text), "H3", "singlePred");
  });
  test("H4 operand of the wrong type", () => {
    expectRule(diagnose(body(`b0: handler=none\n  %4 = inc %1${sp}\n  return %4`)), "H4", "operandType");
  });
  test("H4 result where the op has none", () => {
    expectRule(diagnose(body(`b0: handler=none\n  %4 = boxStore %1, %1${sp}\n  return %1`)), "H4", "resultPresence");
  });
  test("H4 reference to a missing table entry", () => {
    expectRule(diagnoseSpeculated(speculated(`b0: handler=none\n  %4 = guardShape %3 shapes=[shape7] state=fs0${sp}\n  return %3`)), "H4", "badRef");
  });
  test("H5 branch on a non-boolean", () => {
    expectRule(diagnose(body(`b0: handler=none\n  branch %1, b1, b1\nb1: handler=none\n  return %1`)), "H5", "condType");
  });
  test("H5 switch case that is not a constant", () => {
    expectRule(diagnose(body(`b0: handler=none\n  switch %1 cases=[(lit=%2 edge=b1)] dflt=b1\nb1: handler=none\n  return %1`)), "H5", "caseNotConst");
  });
  test("H5 duplicate switch cases", () => {
    const text = body(`b0: handler=none
  %4 = number 1${sp}
  %5 = number 1${sp}
  switch %1 cases=[(lit=%4 edge=b1), (lit=%5 edge=b1)] dflt=b1
b1: handler=none
  return %1`);
    expectRule(diagnose(text), "H5", "caseDuplicate");
  });
  test("H6 handler that does not start with caught", () => {
    expectRule(diagnose(swap(VALID["tryCatch"]!, "%6 = caught", "%6 = undefined")), "H6", "handlerStart");
  });
  test("H6 handler reached by a normal edge", () => {
    expectRule(diagnose(swap(VALID["tryCatch"]!, "return %5", "jump b2")), "H6", "handlerNormalEdge");
  });
  test("H6 caught outside a handler", () => {
    expectRule(diagnose(body(`b0: handler=none\n  %4 = caught${sp}\n  return %4`)), "H6", "caughtElsewhere");
  });
  test("H6 handler is the entry block", () => {
    expectRule(diagnose(body(`b0: handler=b0\n  %4 = caught${sp}\n  return %4`)), "H6", "handlerIsEntry");
  });
  test("H7 handler uses a value defined inside the protected block", () => {
    expectRule(diagnose(swap(VALID["tryCatch"]!, '%7 = binary "+", %6, %4', '%7 = binary "+", %6, %5')), "H7", "handlerSees");
  });
  test("H8 yield outside a generator", () => {
    expectRule(diagnose(swap(VALID["generator"]!, "generator(strict=true async=false)", NORMAL)), "H8", "yieldKind");
  });
  test("H8 await outside an async function", () => {
    expectRule(diagnose(body(`b0: handler=none\n  await %1, b1, b1\nb1: handler=none\n  %4 = resumed${sp}\n  return %4`)), "H8", "awaitKind");
  });
  test("H8 suspension target without resumed", () => {
    expectRule(diagnose(swap(VALID["generator"]!, "%4 = resumed", "%4 = undefined")), "H8", "targetStart");
  });
  test("H8 resumed outside a suspension target", () => {
    expectRule(diagnose(body(`b0: handler=none\n  %4 = resumed${sp}\n  return %4`)), "H8", "resumedElsewhere");
  });
  test("H9 tail call in sloppy code", () => {
    expectRule(diagnose(swap(VALID["tailCall"]!, NORMAL, SLOPPY)), "H9", "tailCallKind");
  });
  test("H9 tail call inside a try region", () => {
    const text = body(`b0: handler=none
  jump b1
b1: handler=b2
  tailCall %1, %2 args=[]
b2: handler=none
  %4 = caught${sp}
  throw %4`);
    expectRule(diagnose(text), "H9", "tailCallHandler");
  });
  test("H10 is a type fact: the parser rejects HIRs-only ops and terminators in HIR0", () => {
    assert.throws(() => moduleOf(swap(generic, "  %4 = number 1", `  guardAssumption asm0, fs0${sp}\n  %4 = number 1`)), ParseError);
    assert.throws(() => moduleOf(body(`b0: handler=none\n  deopt fs0`)), ParseError);
    assert.throws(() => moduleOf(body(`b0: handler=none\n  %4 = i32 add, %1, %1, fs0${sp}\n  return %1`)), ParseError);
    assert.throws(() => moduleOf(body(`b0: handler=none entry=(func=fn0 resume=r0)\n  return %1`)), ParseError);
  });
  test("H11 frame state slot count differs from the resume point", () => {
    expectRule(diagnoseSpeculated(swap(VALID_SPECULATED, "slots=[value(v=%3)]", "slots=[]")), "H11", "slotCount");
  });
  test("H11 guard names a missing frame state", () => {
    expectRule(diagnoseSpeculated(swap(VALID_SPECULATED, "i32 add, %4, %5, fs0", "i32 add, %4, %5, fs4")), "H11", "badState");
  });
  test("H11 frame state slot not available at the guard", () => {
    expectRule(diagnoseSpeculated(swap(VALID_SPECULATED, "slots=[value(v=%3)]", "slots=[value(v=%6)]")), "H11", "slotUnavailable");
  });
  test("H11 frame state names a missing resume point", () => {
    expectRule(diagnoseSpeculated(swap(VALID_SPECULATED, "resume=r1 slots", "resume=r5 slots")), "H11", "badResume");
  });
  test("H12 cyclic outer chain", () => {
    const states = "(id=fs0 func=fn0 resume=r0 slots=[value(v=%3)] outer=fs1), (id=fs1 func=fn0 resume=r0 slots=[callResult] outer=fs0)";
    expectRule(diagnoseSpeculated(speculated(`b0: handler=none\n  deopt fs0`, states)), "H12", "outerCycle");
  });
  test("H12 outermost frame of another function", () => {
    const states = "(id=fs0 func=fn1 resume=r0 slots=[value(v=%3)] outer=none)";
    expectRule(diagnoseSpeculated(speculated(`b0: handler=none\n  deopt fs0`, states)), "H12", "outerFunc");
  });
  test("H12 callResult in the innermost frame", () => {
    const states = "(id=fs0 func=fn0 resume=r0 slots=[callResult] outer=none)";
    expectRule(diagnoseSpeculated(speculated(`b0: handler=none\n  deopt fs0`, states)), "H12", "callResultCount");
  });
  test("H12 outer frame not resuming right after a call", () => {
    const states = "(id=fs0 func=fn0 resume=r0 slots=[value(v=%3)] outer=fs1), (id=fs1 func=fn0 resume=r0 slots=[callResult] outer=none)";
    expectRule(diagnoseSpeculated(speculated(`b0: handler=none\n  deopt fs0`, states)), "H12", "outerResume");
  });
  test("H13 machine value flowing into a JS op", () => {
    const intr = parseIntrinsic();
    const text = body(`b0: handler=none\n  %4 = intrinsic intr0 args=[]${sp}\n  %5 = toBoolean %4${sp}\n  return %1`);
    expectRule(diagnose(text, { intrinsics: [intr], importsIntrinsics: true }), "H13", "machineIntoJs");
  });
  test("H13 machine value outside an intrinsic-using module", () => {
    const text = body(`b0: handler=none\n  %4 = machineInt i64, 3${sp}\n  %5 = toBoolean %4${sp}\n  return %1`);
    expectRule(diagnose(text), "H13", "notIntrinsicModule");
  });
  test("H13 cell values stay in intrinsic code (D157)", () => {
    const def = (id: number, params: IntrinsicDef["params"], result: IntrinsicDef["result"]): IntrinsicDef => ({
      id: id as IntrinsicDef["id"],
      name: `i${id}`,
      params,
      result,
      effects: { throws: false, allocates: false, reads: false, writes: false },
      lower: { k: "llvm", name: "x" },
    });
    const intrinsics = [def(0, [], { k: "ref", kinds: ["box"] }), def(1, [{ k: "ref", kinds: ["box", "env"] }], null)];
    const ok = body(`b0: handler=none\n  %4 = intrinsic intr0 args=[]${sp}\n  intrinsic intr1 args=[%4]${sp}\n  return %1`);
    assert.deepStrictEqual(diagnose(ok, { intrinsics, importsIntrinsics: true }), []);
    expectRule(diagnose(ok, { intrinsics }), "H13", "notIntrinsicModule");
    const intoJs = body(`b0: handler=none\n  %4 = intrinsic intr0 args=[]${sp}\n  %5 = toBoolean %4${sp}\n  return %1`);
    expectRule(diagnose(intoJs, { intrinsics, importsIntrinsics: true }), "H13", "cellIntoJs");
    const valueForCell = body(`b0: handler=none\n  intrinsic intr1 args=[%1]${sp}\n  return %1`);
    expectRule(diagnose(valueForCell, { intrinsics, importsIntrinsics: true }), "H4", "operandType");
    const narrower = [def(0, [], { k: "ref", kinds: ["box", "env", "dynEnv"] }), def(1, [{ k: "ref", kinds: ["box", "env"] }], null)];
    expectRule(diagnose(ok, { intrinsics: narrower, importsIntrinsics: true }), "H4", "operandType");
  });
  test("H13 a cell may flow through a phi but not into a typed op (D157)", () => {
    const def = (id: number, params: IntrinsicDef["params"], result: IntrinsicDef["result"]): IntrinsicDef => ({
      id: id as IntrinsicDef["id"],
      name: `i${id}`,
      params,
      result,
      effects: { throws: false, allocates: false, reads: false, writes: false },
      lower: { k: "llvm", name: "x" },
    });
    const intrinsics = [def(0, [], { k: "ref", kinds: ["box"] }), def(1, [{ k: "ref", kinds: ["box"] }], null)];
    const phi = body(`b0: handler=none
  %4 = intrinsic intr0 args=[%1]${sp}
  %5 = toBoolean %1${sp}
  branch %5, b1, b2
b1: handler=none
  jump b2
b2: handler=none
  %6 = phi cell(kinds=[box]) [b0: %4, b1: %4]
  intrinsic intr1 args=[%6]${sp}
  return %1`);
    assert.deepStrictEqual(diagnose(swap(phi, "intrinsic intr0 args=[%1]", "intrinsic intr0 args=[]"), { intrinsics, importsIntrinsics: true }), []);
    const typed = body(`b0: handler=none\n  %4 = intrinsic intr0 args=[]${sp}\n  %5 = inc %4${sp}\n  return %1`);
    expectRule(diagnose(typed, { intrinsics, importsIntrinsics: true }), "H13", "cellIntoJs");
    assert.ok(!diagnose(typed, { intrinsics, importsIntrinsics: true }).some((d) => d.rule === "H4"));
  });
  test("H4 machine constants fit their width: i1 is 0 or 1, i8 and up are signed (D166, D197)", () => {
    const k = (m: string, v: string) => body(`b0: handler=none\n  %4 = machineInt ${m}, ${v}${sp}\n  return %1`);
    const opts = { importsIntrinsics: true };
    const cases: readonly (readonly [string, readonly string[], readonly string[]])[] = [
      ["i1", ["0", "1"], ["2", "-1"]],
      ["i8", ["-128", "127"], ["128", "255", "-129"]],
      ["i16", ["-32768", "32767"], ["32768", "-32769"]],
      ["i32", ["-2147483648", "2147483647"], ["2147483648", "-2147483649"]],
      ["i64", ["-9223372036854775808", "9223372036854775807"], ["9223372036854775808", "-9223372036854775809"]],
    ];
    for (const [m, good, bad] of cases) {
      for (const v of good) assert.ok(!diagnose(k(m, v), opts).some((d) => d.rule === "H4"), `${m} ${v}`);
      for (const v of bad) expectRule(diagnose(k(m, v), opts), "H4", "constRange");
    }
  });
  test("H4 a never intrinsic has no result and ends its block before unreachable (D201)", () => {
    const never: IntrinsicDef = {
      id: 0 as IntrinsicDef["id"],
      name: "abort",
      params: [],
      result: { k: "never" },
      effects: { throws: false, allocates: false, reads: false, writes: false },
      lower: { k: "llvm", name: "x" },
    };
    const opts = { intrinsics: [never], importsIntrinsics: true };
    const ok = body(`b0: handler=none\n  intrinsic intr0 args=[]${sp}\n  unreachable`);
    assert.deepStrictEqual(diagnose(ok, opts), []);
    expectRule(diagnose(swap(ok, "  intrinsic intr0", "  %4 = intrinsic intr0"), opts), "H4", "resultPresence");
    expectRule(diagnose(swap(ok, "  unreachable", "  return %1"), opts), "H4", "neverFollow");
    expectRule(diagnose(swap(ok, `  unreachable`, `  %4 = undefined${sp}\n  unreachable`), opts), "H4", "neverFollow");
  });
  test("H21 every StringId in the HIR tables and functions is in the string table (D128)", () => {
    const m = moduleOf(VALID["branchAndPhi"]!);
    const bad = stringId(9);
    const tables = (mm: HModule) =>
      verifyHirModule(mm, ctx())
        .filter((d) => d.rule === "H21")
        .map((d) => (d.at.k === "module" ? `${d.at.table}${d.at.index}` : `func:${d.at.where.k}`));
    assert.deepStrictEqual(tables(m), []);
    const file = m.files[0]!;
    assert.deepStrictEqual(tables({ ...m, files: [{ ...file, path: bad }] }), ["files0"]);
    assert.deepStrictEqual(tables({ ...m, files: [{ ...file, package: bad }] }), ["files0"]);
    assert.deepStrictEqual(tables({ ...m, files: [{ ...file, version: bad }] }), ["files0"]);
    assert.deepStrictEqual(tables({ ...m, bindings: [{ ...m.bindings[0]!, name: bad }] }), ["bindings0"]);
    const shape = m.shapes[0]!;
    assert.deepStrictEqual(tables({ ...m, shapes: [{ ...shape, origin: { k: "builtin", name: bad } }] }), ["shapes0"]);
    assert.deepStrictEqual(tables({ ...m, shapes: [{ ...shape, proto: { k: "builtin", name: bad } }] }), ["shapes0"]);
    const span = { file: fileId(0), start: 0, end: 1 };
    assert.deepStrictEqual(tables({ ...m, icSites: [{ id: icSiteId(0), access: "get", key: { k: "string", s: bad }, capacity: 4, span }] }), ["icSites0"]);
    const env = m.envLayouts[0]!;
    assert.deepStrictEqual(tables({ ...m, envLayouts: [{ ...env, slots: [{ ...env.slots[0]!, name: bad }] }] }), ["envLayouts0"]);
    const contract = m.evalContracts[0]!;
    const scope = contract.scopes[0]!;
    assert.deepStrictEqual(
      tables({ ...m, evalContracts: [{ ...contract, scopes: [{ ...scope, bindings: [{ ...scope.bindings[0]!, name: bad }] }] }] }),
      ["evalContracts0"],
    );
    assert.deepStrictEqual(
      tables({ ...m, evalContracts: [{ ...contract, privateNames: [{ name: bad, id: privateNameId(0), brandSlot: 0 }] }] }),
      ["evalContracts0"],
    );
    assert.deepStrictEqual(tables({ ...m, assumptions: [{ id: assumptionId(0), fact: { k: "builtinIntact", builtin: bad } }] }), ["assumptions0"]);
    assert.deepStrictEqual(tables({ ...m, heapLocs: [{ k: "global", name: bad }] }), ["heapLocs0"]);
    assert.deepStrictEqual(tables({ ...m, heapLocs: [{ k: "propAny", site: { k: "builtin", name: bad } }] }), ["heapLocs0"]);
    const f = m.generic[0]!;
    const renamed = { ...f, name: bad };
    assert.deepStrictEqual(tables({ ...m, generic: [renamed], funcs: [renamed] }), ["func:func"]);
    const blk = f.graph.blocks[0]!;
    const op = { ...blk, insts: [{ ...blk.insts[0]!, op: { op: "string" as const, s: bad } }, ...blk.insts.slice(1)] };
    const withOp = { ...f, graph: { blocks: [op, ...f.graph.blocks.slice(1)] } };
    assert.deepStrictEqual(tables({ ...m, generic: [withOp], funcs: [withOp] }), ["func:inst"]);
    const spec = moduleOf(generic);
    const sf = parseHir(header() + "generic\nfuncs\n" + VALID_SPECULATED).module.funcs[0]!;
    if (sf.stage !== "speculated") throw new Error("expected a speculated function");
    const badState = { ...sf, frameStates: [{ ...sf.frameStates[0]!, slots: [{ k: "const" as const, c: { op: "string" as const, s: bad } }] }] };
    assert.ok(verifyHir(spec, badState, ctx()).some((d) => d.rule === "H21" && d.at.k === "func" && d.at.where.k === "frameState"));
  });
  test("H20 and H21 walk a materialize's fields", () => {
    const spec = moduleOf(generic);
    const sf = parseHir(header() + "generic\nfuncs\n" + VALID_SPECULATED).module.funcs[0]!;
    if (sf.stage !== "speculated") throw new Error("expected a speculated function");
    const withFields = (fields: readonly StateSlot[]): HFuncS => {
      const blk = sf.graph.blocks[0]!;
      const insts = blk.insts.map((inst) =>
        inst.op.op === "number" ? { ...inst, op: { op: "materialize" as const, obj: { shape: shapeId(0), fields } } } : inst,
      );
      return { ...sf, graph: { blocks: [{ ...blk, insts }] } };
    };
    const rules = (f: HFuncS) => verifyHir(spec, f, ctx()).map((d) => `${d.rule} ${d.why}`);
    const fine = rules(withFields([{ k: "const", c: { op: "string", s: stringId(1) } }, { k: "const", c: { op: "number", bits: 0x7ff8_0000_0000_0000n } }]));
    assert.ok(!fine.includes("H21 badString") && !fine.includes("H20 nanNotCanonical"));
    assert.ok(rules(withFields([{ k: "const", c: { op: "string", s: stringId(9) } }])).includes("H21 badString"));
    assert.ok(rules(withFields([{ k: "const", c: { op: "number", bits: 0x7ff8_0000_0000_0001n } }])).includes("H20 nanNotCanonical"));
  });
  test("H14 boxed binding whose home is ssa", () => {
    const text = body(`b0: handler=none\n  %4 = boxNew %1, bind0${sp}\n  return %1`);
    expectRule(diagnose(text, { bindings: '(id=bind0 name=s"x" kind=let home=ssa)' }), "H14", "ssaBoxed");
  });
  test("H22 an unbox intrinsic needs a dominating branch on its tag test (TP1)", () => {
    const a0 = 0 as ArgIndex;
    const row = (id: number, result: IntrinsicDef["result"], template: LopTemplate): IntrinsicDef => ({
      id: id as IntrinsicDef["id"],
      name: `i${id}`,
      params: [{ k: "js" }],
      result,
      effects: { throws: false, allocates: false, reads: false, writes: false },
      lower: { k: "lop", template },
    });
    const intrinsics = [
      row(0, { k: "machine", m: "i1" }, { op: "tagTest", a: a0, test: "int32" }),
      row(1, { k: "machine", m: "i32" }, { op: "unboxInt32", a: a0 }),
      row(2, { k: "machine", m: "f64" }, { op: "unboxF64", a: a0 }),
      row(3, { k: "ref", kinds: ["object"] }, { op: "unboxRef", a: a0, kinds: ["object"] }),
    ];
    const opts = { intrinsics, importsIntrinsics: true };
    const proven = body(`b0: handler=none
  %4 = intrinsic intr0 args=[%3]${sp}
  branch %4, b1, b2
b1: handler=none
  %5 = intrinsic intr1 args=[%3]${sp}
  %6 = intrinsic intr2 args=[%3]${sp}
  return %1
b2: handler=none
  return %2`);
    assert.deepStrictEqual(diagnose(proven, opts), []);
    expectRule(diagnose(swap(proven, "branch %4, b1, b2", "branch %4, b2, b1"), opts), "H22", "unproven");
    expectRule(diagnose(swap(proven, "args=[%3]" + sp + "\n  branch", "args=[%2]" + sp + "\n  branch"), opts), "H22", "unproven");
    const ref = swap(proven, "intrinsic intr2 args=[%3]", "intrinsic intr3 args=[%3]");
    expectRule(diagnose(ref, opts), "H22", "unproven");
    expectRule(diagnose(ref, opts), "H22", "kindUnproven");
  });
  test("H22 at a join the proof must hold on every incoming path (D228)", () => {
    const row = (id: number, result: IntrinsicDef["result"], template: LopTemplate): IntrinsicDef => ({
      id: id as IntrinsicDef["id"],
      name: `i${id}`,
      params: [{ k: "js" }],
      result,
      effects: { throws: false, allocates: false, reads: false, writes: false },
      lower: { k: "lop", template },
    });
    const a0 = 0 as ArgIndex;
    const opts = {
      intrinsics: [row(0, { k: "machine", m: "i1" }, { op: "tagTest", a: a0, test: "int32" }), row(1, { k: "machine", m: "i32" }, { op: "unboxInt32", a: a0 })],
      importsIntrinsics: true,
    };
    const partial = body(`b0: handler=none
  %4 = intrinsic intr0 args=[%3]${sp}
  branch %4, b1, b2
b1: handler=none
  jump b3
b2: handler=none
  jump b3
b3: handler=none
  %5 = intrinsic intr1 args=[%3]${sp}
  return %1`);
    expectRule(diagnose(partial, opts), "H22", "unproven");
    const both = body(`b0: handler=none
  %4 = intrinsic intr0 args=[%3]${sp}
  branch %4, b1, b4
b1: handler=none
  %5 = intrinsic intr0 args=[%2]${sp}
  branch %5, b2, b3
b2: handler=none
  jump b3
b3: handler=none
  %6 = intrinsic intr1 args=[%3]${sp}
  return %1
b4: handler=none
  return %1`);
    assert.deepStrictEqual(diagnose(both, opts), []);
  });
  test("direct-only functions: callDirect, H15, H4 and H23 (D219)", () => {
    const direct = (id: number, result: string, b: string, kind = NORMAL): string => `
func fn${id} stage=generic name=s"f" kind=${kind} restParam=false captures=[] entries=direct result=${result} span=@0:0..1 {
  params (%0: machine(m=i32), %1: value)
  resumePoints []
${b}
}
`;
    const add = direct(1, "machine(m=i32)", `b0: handler=none
  %2 = callDirect fn1 args=[%0, %1]${sp}
  return %2`);
    const caller = body(`b0: handler=none
  %4 = machineInt i32, 7${sp}
  %5 = callDirect fn1 args=[%4, %3]${sp}
  return %1`);
    const opts = { importsIntrinsics: true };
    assert.deepStrictEqual(diagnose(caller + add, opts), []);
    expectRule(diagnose(caller + add), "H23", "directOutsideIntrinsics");
    expectRule(diagnose(swap(caller, "callDirect fn1 args=[%4, %3]", "callDirect fn1 args=[%4]") + add, opts), "H4", "argCount");
    expectRule(diagnose(swap(caller, "callDirect fn1 args=[%4, %3]", "callDirect fn1 args=[%3, %3]") + add, opts), "H4", "operandType");
    expectRule(diagnose(swap(caller, "%5 = callDirect", "callDirect") + add, opts), "H4", "resultPresence");
    expectRule(diagnose(swap(caller, "callDirect fn1", "callDirect fn0") + add, opts), "H15", "callDirectOfBoth");
    expectRule(diagnose(swap(caller, "%5 = callDirect fn1 args=[%4, %3]", "%5 = closure fn1 captures=[] home=none") + add, opts), "H15", "closureOfDirect");
    expectRule(diagnose(caller + swap(add, "return %2", "return %1"), opts), "H4", "operandType");
    const voidFn = direct(1, "none", `b0: handler=none
  %2 = undefined${sp}
  return %2`);
    assert.deepStrictEqual(diagnose(swap(caller, "%5 = callDirect", "callDirect") + voidFn, opts), []);
    expectRule(diagnose(swap(caller, "%5 = callDirect", "callDirect") + swap(voidFn, "return %2", "return %1"), opts), "H4", "operandType");
    expectRule(diagnose(caller + direct(1, "machine(m=i32)", `b0: handler=none
  %2 = callDirect fn1 args=[%0, %1]${sp}
  return %2`, "script"), opts), "H23", "directKind");
    expectRule(diagnose(swap(caller, "entries=both result=value", "entries=both result=machine(m=i32)") + add, opts), "H23", "bothSignature");
    const boxParam = swap(add, "params (%0: machine(m=i32), %1: value)", "params (%0: machine(m=i32), %1: box)");
    expectRule(diagnose(caller + boxParam, opts), "H23", "directSignature");
    expectRule(diagnose(caller + swap(add, "entries=direct result=machine(m=i32)", "entries=direct result=box"), opts), "H23", "directSignature");
    expectRule(diagnose(caller + swap(add, "entries=direct result=machine(m=i32)", "entries=direct result=forInIter"), opts), "H23", "directSignature");
  });
  test("H14 global lexical ops name a binding whose home is globalLexical (D222)", () => {
    const LEXICAL = '(id=bind0 name=s"x" kind=let home=globalLexical)';
    const text = body(`b0: handler=none
  %4 = number 1${sp}
  globalLexStore bind0, %4${sp}
  %5 = globalLexLoad bind0${sp}
  %6 = checkInit %5, s"x"${sp}
  return %6`);
    assert.deepStrictEqual(diagnose(text, { bindings: LEXICAL }), []);
    expectRule(diagnose(text), "H14", "lexicalHome");
    expectRule(diagnose(swap(text, "  %6 = checkInit %5, s\"x\"" + sp + "\n  return %6", "  return %5"), { bindings: LEXICAL }), "H17", "emptyOperand");
    expectRule(diagnose(swap(text, "globalLexLoad bind0", "globalLexLoad bind7"), { bindings: LEXICAL }), "H4", "badRef");
  });
  test("H5 branch on a machine i1 only in an intrinsic-using module (D218)", () => {
    const text = body(`b0: handler=none
  %4 = machineInt i1, 1${sp}
  branch %4, b1, b2
b1: handler=none
  return %1
b2: handler=none
  return %2`);
    assert.deepStrictEqual(diagnose(text, { importsIntrinsics: true }), []);
    expectRule(diagnose(text), "H5", "condType");
    expectRule(diagnose(text), "H13", "notIntrinsicModule");
    const wide = swap(text, "machineInt i1, 1", "machineInt i32, 1");
    expectRule(diagnose(wide, { importsIntrinsics: true }), "H5", "condType");
  });
  test("H14 contract naming a binding that is not boxed", () => {
    const text = fn(
      0,
      SLOPPY,
      `b0: handler=none\n  %4 = maybeDirectEval %1 args=[] contract=contract0${sp}\n  return %4`,
      genericTables("(id=r0 block=b0 after=1 live=[])"),
    );
    expectRule(diagnose(text, { bindings: '(id=bind0 name=s"x" kind=let home=captured(index=0))' }), "H14", "contractHome");
  });
  test("H15 closure with the wrong number of captures", () => {
    const text = fn(0, NORMAL, `b0: handler=none\n  %4 = closure fn0 captures=[%1] home=none${sp}\n  return %4`);
    expectRule(diagnose(text), "H15", "captureCount");
  });
  test("H11 resume links are typed: W or J without a link and pure ops with one do not parse", () => {
    assert.throws(() => diagnoseSpeculated(swap(VALID_SPECULATED, " after=(func=fn0 resume=r1)", "")), ParseError);
    assert.throws(() => diagnoseSpeculated(swap(VALID_SPECULATED, "%5 = number 1", "%5 = number 1 after=(func=fn0 resume=r1)")), ParseError);
  });
  test("H11 newArray is pure and newArraySpread needs its resume link, by type (D159)", () => {
    const pure = swap(swap(VALID_SPECULATED, "%5 = number 1", "%5 = newArray elems=[%3, hole]"), 
      "  %6 = i32 add, %4, %5, fs0",
      "  %6 = i32 add, %4, %4, fs0",
    );
    assert.deepStrictEqual(diagnoseSpeculated(pure), []);
    assert.throws(() => diagnoseSpeculated(swap(pure, "newArray elems=[%3, hole]", "newArray elems=[%3, hole] after=(func=fn0 resume=r1)")), ParseError);
    assert.throws(() => diagnoseSpeculated(swap(pure, "newArray elems=[%3, hole]", "newArraySpread before=[] spread=%3 after=[]")), ParseError);
    assert.throws(
      () => diagnoseSpeculated(swap(pure, "newArray elems=[%3, hole]", "newArraySpread before=[%3] after=[] after=(func=fn0 resume=r1)")),
      ParseError,
    );
    assert.deepStrictEqual(
      diagnoseSpeculated(swap(pure, "newArray elems=[%3, hole]", "newArraySpread before=[] spread=%3 after=[hole] after=(func=fn0 resume=r1)")),
      [],
    );
    assert.throws(() => diagnoseSpeculated(swap(pure, "newArray elems=[%3, hole]", "newArray elems=[(v=%3 spread=true)]")), ParseError);
  });
  test("H11 an intrinsic that writes needs its resume link", () => {
    const writer: IntrinsicDef = {
      id: 0 as IntrinsicDef["id"],
      name: "x",
      params: [],
      result: null,
      effects: { throws: false, allocates: false, reads: false, writes: true },
      lower: { k: "llvm", name: "x" },
    };
    const text = swap(VALID_SPECULATED, "  %5 = number 1", `  intrinsic intr0 args=[]${sp}\n  %5 = number 1`);
    const m = moduleOf(generic);
    const f = parseHir(header() + "generic\nfuncs\n" + text).module.funcs[0]!;
    expectRule(verifyHir(m, f, { strings: STRINGS, intrinsics: [writer] }), "H11", "afterLink");
  });
  test("H11 guard naming a state other than the current resume point", () => {
    expectRule(diagnoseSpeculated(swap(VALID_SPECULATED, "resume=r1 slots=[value(v=%3)]", "resume=r0 slots=[value(v=%3)]")), "H11", "notCurrent");
  });
  test("H11 entry block not linked to the entry resume point", () => {
    const text = swap(VALID_SPECULATED, "b0: handler=none entry=(func=fn0 resume=r0) origin=none", "b0: handler=none entry=(func=fn0 resume=r1) origin=none");
    expectRule(diagnoseSpeculated(text), "H11", "entryPoint");
  });
  test("H11 predecessors disagree with a block's entry point", () => {
    const g = fn(
      0,
      NORMAL,
      `b0: handler=none
  %4 = toBoolean %1${sp}
  branch %4, b1, b2
b1: handler=none
  setProp %1 key=name(s=s"x") val=%3 strict=true${sp}
  jump b2
b2: handler=none
  return %3`,
      genericTables("(id=r0 block=b0 after=0 live=[%3]), (id=r1 block=b1 after=1 live=[%3])"),
    );
    const spec = fn(
      0,
      NORMAL,
      `b0: handler=none entry=(func=fn0 resume=r0) origin=none
  %4 = toBoolean %1${sp}
  branch %4, b1, b2
b1: handler=none entry=(func=fn0 resume=r0) origin=none
  setProp %1 key=name(s=s"x") val=%3 strict=true after=(func=fn0 resume=r1)${sp}
  jump b2
b2: handler=none entry=(func=fn0 resume=r1) origin=none
  %5 = guardKind %3 prims={int32} obj=none state=fs0${sp}
  return %5`,
      specTables("(id=fs0 func=fn0 resume=r1 slots=[value(v=%3)] outer=none)"),
      "speculated",
    );
    assert.deepStrictEqual(diagnose(g), []);
    expectRule(speculatedAgainst(g, spec), "H11", "joinDisagree");
    const otherEntry = swap(spec, "b2: handler=none entry=(func=fn0 resume=r1) origin=none", "b2: handler=none entry=(func=fn0 resume=r0) origin=none");
    expectRule(speculatedAgainst(g, otherEntry), "H11", "joinDisagree");
  });
  test("H11 a fresh resume point at a block start needs the matching block map entry (D160)", () => {
    const g = fn(
      0,
      NORMAL,
      `b0: handler=none
  jump b1
b1: handler=none
  setProp %1 key=name(s=s"x") val=%3 strict=true${sp}
  %4 = toBoolean %1${sp}
  branch %4, b1, b2
b2: handler=none
  return %3`,
      genericTables("(id=r0 block=b0 after=0 live=[%3]), (id=r1 block=b1 after=0 live=[%3]), (id=r2 block=b1 after=1 live=[%3])"),
    );
    const spec = (origin1: string): string =>
      fn(
        0,
        NORMAL,
        `b0: handler=none entry=(func=fn0 resume=r0) origin=(func=fn0 block=b0)
  jump b1
b1: handler=none entry=(func=fn0 resume=r1) origin=${origin1}
  setProp %1 key=name(s=s"x") val=%3 strict=true after=(func=fn0 resume=r2)${sp}
  %4 = toBoolean %1${sp}
  branch %4, b1, b2
b2: handler=none entry=(func=fn0 resume=r2) origin=(func=fn0 block=b2)
  return %3`,
        specTables(""),
        "speculated",
      );
    assert.deepStrictEqual(diagnose(g), []);
    assert.deepStrictEqual(speculatedAgainst(g, spec("(func=fn0 block=b1)")), []);
    expectRule(speculatedAgainst(g, spec("none")), "H11", "joinDisagree");
    expectRule(speculatedAgainst(g, spec("(func=fn0 block=b2)")), "H11", "joinDisagree");
    expectRule(speculatedAgainst(g, spec("(func=fn0 block=b9)")), "H11", "badOrigin");
  });
  test("H11 frame state with a missing virtual object", () => {
    const text = speculated(`b0: handler=none\n  deopt fs0`, "(id=fs0 func=fn0 resume=r0 slots=[virtual(obj=3)] outer=none)");
    expectRule(diagnoseSpeculated(text), "H11", "badVirtual");
  });
  test("H20 NaN constant that is not the canonical NaN", () => {
    const m = moduleOf(body(`b0: handler=none\n  %4 = number NaN${sp}\n  return %4`));
    const f = m.generic[0]!;
    const blk = f.graph.blocks[0]!;
    const inst = blk.insts[0]!;
    const bad: HFunc0 = {
      ...f,
      graph: { blocks: [{ ...blk, insts: [{ ...inst, op: { op: "number", bits: 0x7ff8_0000_0000_0001n } }] }] },
    };
    assert.deepStrictEqual(verifyHir(m, f, ctx()), []);
    expectRule(verifyHir({ ...m, generic: [bad], funcs: [bad] }, bad, ctx()), "H20", "nanNotCanonical");
  });
  test("H4 invalid type in a guard", () => {
    expectRule(diagnoseSpeculated(swap(VALID_SPECULATED, "prims={int32} obj=none", "prims={} obj=none")), "H4", "badType");
  });
  test("H6 handler with phis", () => {
    const text = body(`b0: handler=none
  jump b1
b1: handler=b2
  %4 = call %1, %2 args=[]${sp}
  return %4
b2: handler=none
  %5 = phi value [b1: %1]
  %6 = caught${sp}
  throw %6`);
    expectRule(diagnose(text), "H6", "handlerPhis");
  });
  test("H8 suspension target with phis", () => {
    const text = swap(VALID["generator"]!, "b1: handler=none\n  %4 = resumed", "b1: handler=none\n  %7 = phi value [b0: %1]\n  %4 = resumed");
    expectRule(diagnose(text), "H8", "targetPhis");
  });
  test("H8 suspension target that is also a handler", () => {
    const text = swap(VALID["generator"]!, "b0: handler=none\n  yield", "b0: handler=b3\n  yield");
    expectRule(diagnose(text), "H8", "targetIsHandler");
  });
  test("H14 contract binding at global home is accepted", () => {
    const text = fn(
      0,
      SLOPPY,
      `b0: handler=none\n  %4 = maybeDirectEval %1 args=[] contract=contract0${sp}\n  return %4`,
      genericTables("(id=r0 block=b0 after=1 live=[])"),
    );
    assert.deepStrictEqual(diagnose(text, { bindings: '(id=bind0 name=s"x" kind=var home=global)' }), []);
    expectRule(diagnose(text, { bindings: '(id=bind0 name=s"x" kind=var home=ssa)' }), "H14", "contractHome");
  });
  test("H4 isEmpty takes a JS value, not a box", () => {
    const text = body(`b0: handler=none
  %4 = empty${sp}
  %5 = boxNew %4, bind0${sp}
  %6 = isEmpty %5${sp}
  return %1`);
    expectRule(diagnose(text), "H4", "operandType");
  });
  test("H17 isEmpty may take the empty constant; a JS op may not", () => {
    const ok = body(`b0: handler=none
  %4 = empty${sp}
  %5 = isEmpty %4${sp}
  return %1`);
    assert.deepStrictEqual(diagnose(ok), []);
    expectRule(diagnose(swap(ok, "%5 = isEmpty %4", "%5 = toBoolean %4")), "H17", "emptyOperand");
  });
  test("H17 forInNext value used by any consumer is allowed, other empty values are not", () => {
    const text = body(`b0: handler=none
  %4 = forInStart %1${sp}
  %5 = forInNext %4${sp}
  %6 = toBoolean %5${sp}
  %7 = empty${sp}
  %8 = binary "===", %5, %7${sp}
  return %1`);
    const diags = diagnose(text);
    assert.deepStrictEqual(
      diags.filter((d) => d.rule === "H17").map((d) => d.values),
      [[7]],
    );
  });
  test("H4 slot access on a shapes fact that does not contain the shape", () => {
    const text = speculated(`b0: handler=none
  %4 = guardShape %3 shapes=[shape0] state=fs0${sp}
  %5 = slotLoad %4, shape1, 0 assumes=[]${sp}
  return %5`, "(id=fs0 func=fn0 resume=r0 slots=[value(v=%3)] outer=none)");
    expectRule(diagnoseSpeculated(text), "H4", "operandType");
  });
  test("H15 closure of a missing function", () => {
    expectRule(diagnose(body(`b0: handler=none\n  %4 = closure fn9 captures=[] home=none${sp}\n  return %4`)), "H15", "badFunc");
  });
  test("H16 unreachable block", () => {
    expectRule(diagnose(body(`b0: handler=none\n  return %1\nb1: handler=none\n  return %1`)), "H16", "unreachable");
  });
  test("H16 edge to a missing block", () => {
    expectRule(diagnose(body(`b0: handler=none\n  jump b7`)), "H16", "badBlock");
  });
  test("H17 possibly-empty value used by a JS op", () => {
    const text = fn(0, NORMAL, `b0: handler=none
  %4 = empty${sp}
  %5 = boxNew %4, bind0${sp}
  %6 = boxLoad %5${sp}
  %7 = binary "+", %6, %1${sp}
  return %7`);
    expectRule(diagnose(text), "H17", "emptyOperand");
  });
});
