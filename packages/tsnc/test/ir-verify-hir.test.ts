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
import { parseHir, verifyHir, verifyHirModule } from "../src/ir/index.js";
import type { HFunc0, HirDiagnostic, HirRule, HirWhy, HModule, IntrinsicDef } from "../src/ir/index.js";

const parseIntrinsic = (): IntrinsicDef => ({
  id: 0 as IntrinsicDef["id"],
  name: 1 as IntrinsicDef["name"],
  params: [],
  result: { k: "machine", m: "i32" },
  effects: { throws: false, allocates: false, reads: false, writes: false },
  lower: { k: "llvm", name: "x" },
});

const header = (importsIntrinsics = false): string => `hir
strings [s"f", s"x"]
files [(id=file0 path=s"f" importsIntrinsics=${importsIntrinsics})]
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

const genericTables = (resumePoints = "", bindings = ""): string => `  resumePoints [${resumePoints}]\n  bindings [${bindings}]`;
const specTables = (frameStates: string, virtualObjects = "", bindings = ""): string =>
  `  frameStates [${frameStates}]\n  virtualObjects [${virtualObjects}]\n  bindings [${bindings}]`;

const fn = (id: number, kind: string, body: string, tables = genericTables(), stage = "generic", captures = ""): string => `
func fn${id} stage=${stage} name=s"f" kind=${kind} restParam=false captures=[${captures}] span=@0:0..1 {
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
  %4 = number bits=1${sp}
  %5 = binary o="<" a=%3 b=%4${sp}
  %6 = toBoolean a=%5${sp}
  branch cond=%6 then=b1 else=b2
b1: handler=none
  jump edge=b2
b2: handler=none
  %7 = phi value [b0: %3, b1: %4]
  return v=%7`,
  ),
  loop: fn(
    0,
    NORMAL,
    `b0: handler=none
  jump edge=b1
b1: handler=none
  %4 = phi value [b0: %1, b2: %6]
  %5 = toBoolean a=%4${sp}
  branch cond=%5 then=b2 else=b3
b2: handler=none
  %6 = toNumber a=%4${sp}
  jump edge=b1
b3: handler=none
  return v=%4`,
  ),
  tryCatch: fn(
    0,
    NORMAL,
    `b0: handler=none
  %4 = undefined${sp}
  jump edge=b1
b1: handler=b2
  %5 = call callee=%1 thisArg=%4 args=[]${sp}
  return v=%5
b2: handler=none
  %6 = caught${sp}
  %7 = binary o="+" a=%6 b=%4${sp}
  return v=%7`,
  ),
  generator: fn(
    0,
    "generator(strict=true async=false)",
    `b0: handler=none
  yield v=%1 next=b1 ret=b2 thr=b3
b1: handler=none
  %4 = resumed${sp}
  return v=%4
b2: handler=none
  %5 = resumed${sp}
  return v=%5
b3: handler=none
  %6 = resumed${sp}
  throw v=%6`,
  ),
  forInAndTdz: fn(
    0,
    NORMAL,
    `b0: handler=none
  %4 = forInStart obj=%1${sp}
  %5 = empty${sp}
  %6 = boxNew init=%5 binding=bind0${sp}
  jump edge=b1
b1: handler=none
  %7 = forInNext it=%4${sp}
  %8 = binary o="===" a=%7 b=%5${sp}
  branch cond=%8 then=b2 else=b3
b2: handler=none
  %9 = boxLoad box=%6${sp}
  %10 = checkInit v=%9 name=s"x"${sp}
  return v=%10
b3: handler=none
  boxStore box=%6 val=%7${sp}
  jump edge=b1`,
    genericTables("", "(id=bind0 name=s\"x\" kind=let home=box)"),
  ),
  finallyTag: fn(
    0,
    NORMAL,
    `b0: handler=none
  %4 = machineInt m=i32 v=1${sp}
  %5 = machineInt m=i32 v=0${sp}
  switch on=%4 cases=[(lit=%5 edge=b1)] dflt=b2
b1: handler=none
  return v=%1
b2: handler=none
  throw v=%1`,
  ),
  tailCall: fn(
    0,
    NORMAL,
    `b0: handler=none
  tailCall callee=%1 thisArg=%2 args=[(v=%3 spread=false)]`,
  ),
};

const generic = fn(
  0,
  NORMAL,
  `b0: handler=none
  setProp obj=%1 key=name(s=s"x") val=%3 strict=true${sp}
  %4 = number bits=1${sp}
  %5 = binary o="+" a=%3 b=%4${sp}
  return v=%5`,
  genericTables("(id=r0 block=b0 after=1 live=[%3])"),
);

const speculated = (body: string, states = "(id=fs0 func=fn0 resume=r0 slots=[value(v=%3)] outer=none)", virtuals = ""): string =>
  fn(0, NORMAL, body, specTables(states, virtuals), "speculated");

const VALID_SPECULATED = speculated(
  `b0: handler=none
  setProp obj=%1 key=name(s=s"x") val=%3 strict=true after=(func=fn0 resume=r0)${sp}
  %4 = guardKind v=%3 prims={int32} obj=none state=fs0${sp}
  %5 = number bits=1${sp}
  %6 = i32 o=add a=%4 b=%5 state=fs0${sp}
  return v=%6`,
);

const moduleText = (funcs: readonly string[], importsIntrinsics = false): string =>
  header(importsIntrinsics) + "generic\n" + funcs.join("") + "funcs\n" + funcs.join("");
const moduleOf = (...funcs: string[]): HModule => parseHir(moduleText(funcs));

const diagnose = (text: string, intrinsics: readonly IntrinsicDef[] = [], importsIntrinsics = false): readonly HirDiagnostic[] =>
  verifyHirModule(parseHir(moduleText([text], importsIntrinsics)), intrinsics);
const diagnoseSpeculated = (text: string): readonly HirDiagnostic[] => {
  const m = moduleOf(generic);
  const f = parseHir(header() + "generic\nfuncs\n" + text).funcs[0]!;
  return verifyHir(m, f, []);
};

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
    const text = VALID["branchAndPhi"]!.replace("%4 = number", "%9 = number");
    expectRule(diagnose(text), "H1", "order");
  });
  test("H1 table id differs from its index", () => {
    expectRule(diagnoseSpeculated(VALID_SPECULATED.replace("(id=fs0", "(id=fs3")), "H1", "tableId");
  });
  test("H2 use of an undefined value", () => {
    expectRule(diagnose(body(`b0: handler=none\n  return v=%42`)), "H2", "undefined");
  });
  test("H2 use not dominated by its definition", () => {
    const text = body(`b0: handler=none
  %4 = toBoolean a=%1${sp}
  branch cond=%4 then=b1 else=b2
b1: handler=none
  %5 = toNumber a=%1${sp}
  jump edge=b2
b2: handler=none
  return v=%5`);
    expectRule(diagnose(text), "H2", "notDominated");
  });
  test("H3 phi with the wrong number of incoming values", () => {
    expectRule(diagnose(VALID["branchAndPhi"]!.replace("[b0: %3, b1: %4]", "[b0: %3]")), "H3", "incomingCount");
  });
  test("H3 phi incoming out of predecessor order", () => {
    expectRule(diagnose(VALID["branchAndPhi"]!.replace("[b0: %3, b1: %4]", "[b1: %4, b0: %3]")), "H3", "incomingFrom");
  });
  test("H3 incoming value not a subtype of the phi type", () => {
    expectRule(diagnose(VALID["branchAndPhi"]!.replace("phi value", "phi js(prims={int32} obj=none)")), "H3", "incomingType");
  });
  test("H3 phi in a block with one predecessor", () => {
    const text = body(`b0: handler=none
  jump edge=b1
b1: handler=none
  %4 = phi value [b0: %1]
  return v=%4`);
    expectRule(diagnose(text), "H3", "singlePred");
  });
  test("H4 operand of the wrong type", () => {
    expectRule(diagnose(body(`b0: handler=none\n  %4 = inc a=%1${sp}\n  return v=%4`)), "H4", "operandType");
  });
  test("H4 result where the op has none", () => {
    expectRule(diagnose(body(`b0: handler=none\n  %4 = boxStore box=%1 val=%1${sp}\n  return v=%1`)), "H4", "resultPresence");
  });
  test("H4 reference to a missing table entry", () => {
    expectRule(diagnoseSpeculated(speculated(`b0: handler=none\n  %4 = guardShape v=%3 shapes=[shape7] state=fs0${sp}\n  return v=%3`)), "H4", "badRef");
  });
  test("H5 branch on a non-boolean", () => {
    expectRule(diagnose(body(`b0: handler=none\n  branch cond=%1 then=b1 else=b1\nb1: handler=none\n  return v=%1`)), "H5", "condType");
  });
  test("H5 switch case that is not a constant", () => {
    expectRule(diagnose(body(`b0: handler=none\n  switch on=%1 cases=[(lit=%2 edge=b1)] dflt=b1\nb1: handler=none\n  return v=%1`)), "H5", "caseNotConst");
  });
  test("H5 duplicate switch cases", () => {
    const text = body(`b0: handler=none
  %4 = number bits=1${sp}
  %5 = number bits=1${sp}
  switch on=%1 cases=[(lit=%4 edge=b1), (lit=%5 edge=b1)] dflt=b1
b1: handler=none
  return v=%1`);
    expectRule(diagnose(text), "H5", "caseDuplicate");
  });
  test("H6 handler that does not start with caught", () => {
    expectRule(diagnose(VALID["tryCatch"]!.replace("%6 = caught", "%6 = undefined")), "H6", "handlerStart");
  });
  test("H6 handler reached by a normal edge", () => {
    expectRule(diagnose(VALID["tryCatch"]!.replace("return v=%5", "jump edge=b2")), "H6", "handlerNormalEdge");
  });
  test("H6 caught outside a handler", () => {
    expectRule(diagnose(body(`b0: handler=none\n  %4 = caught${sp}\n  return v=%4`)), "H6", "caughtElsewhere");
  });
  test("H6 handler is the entry block", () => {
    expectRule(diagnose(body(`b0: handler=b0\n  %4 = caught${sp}\n  return v=%4`)), "H6", "handlerIsEntry");
  });
  test("H7 handler uses a value defined inside the protected block", () => {
    expectRule(diagnose(VALID["tryCatch"]!.replace("%7 = binary o=\"+\" a=%6 b=%4", "%7 = binary o=\"+\" a=%6 b=%5")), "H7", "handlerSees");
  });
  test("H8 yield outside a generator", () => {
    expectRule(diagnose(VALID["generator"]!.replace("generator(strict=true async=false)", NORMAL)), "H8", "yieldKind");
  });
  test("H8 await outside an async function", () => {
    expectRule(diagnose(body(`b0: handler=none\n  await v=%1 next=b1 thr=b1\nb1: handler=none\n  %4 = resumed${sp}\n  return v=%4`)), "H8", "awaitKind");
  });
  test("H8 suspension target without resumed", () => {
    expectRule(diagnose(VALID["generator"]!.replace("%4 = resumed", "%4 = undefined")), "H8", "targetStart");
  });
  test("H8 resumed outside a suspension target", () => {
    expectRule(diagnose(body(`b0: handler=none\n  %4 = resumed${sp}\n  return v=%4`)), "H8", "resumedElsewhere");
  });
  test("H9 tail call in sloppy code", () => {
    expectRule(diagnose(VALID["tailCall"]!.replace(NORMAL, SLOPPY)), "H9", "tailCallKind");
  });
  test("H9 tail call inside a try region", () => {
    const text = body(`b0: handler=none
  jump edge=b1
b1: handler=b2
  tailCall callee=%1 thisArg=%2 args=[]
b2: handler=none
  %4 = caught${sp}
  throw v=%4`);
    expectRule(diagnose(text), "H9", "tailCallHandler");
  });
  test("H10 guard in a function that has resume points", () => {
    const text = generic.replace("  %4 = number bits=1", `  guardAssumption a=asm0 state=fs0${sp}\n  %4 = number bits=1`);
    expectRule(verifyHirModule(moduleOf(text), []), "H10", "bothStages");
  });
  test("H11 frame state slot count differs from the resume point", () => {
    expectRule(diagnoseSpeculated(VALID_SPECULATED.replace("slots=[value(v=%3)]", "slots=[]")), "H11", "slotCount");
  });
  test("H11 guard names a missing frame state", () => {
    expectRule(diagnoseSpeculated(VALID_SPECULATED.replace("i32 o=add a=%4 b=%5 state=fs0", "i32 o=add a=%4 b=%5 state=fs4")), "H11", "badState");
  });
  test("H11 frame state slot not available at the guard", () => {
    expectRule(diagnoseSpeculated(VALID_SPECULATED.replace("slots=[value(v=%3)]", "slots=[value(v=%6)]")), "H11", "slotUnavailable");
  });
  test("H11 frame state names a missing resume point", () => {
    expectRule(diagnoseSpeculated(VALID_SPECULATED.replace("resume=r0", "resume=r5")), "H11", "badResume");
  });
  test("H12 cyclic outer chain", () => {
    const states = "(id=fs0 func=fn0 resume=r0 slots=[value(v=%3)] outer=fs1), (id=fs1 func=fn0 resume=r0 slots=[callResult] outer=fs0)";
    expectRule(diagnoseSpeculated(speculated(`b0: handler=none\n  deopt state=fs0`, states)), "H12", "outerCycle");
  });
  test("H12 outermost frame of another function", () => {
    const states = "(id=fs0 func=fn1 resume=r0 slots=[value(v=%3)] outer=none)";
    expectRule(diagnoseSpeculated(speculated(`b0: handler=none\n  deopt state=fs0`, states)), "H12", "outerFunc");
  });
  test("H12 callResult in the innermost frame", () => {
    const states = "(id=fs0 func=fn0 resume=r0 slots=[callResult] outer=none)";
    expectRule(diagnoseSpeculated(speculated(`b0: handler=none\n  deopt state=fs0`, states)), "H12", "callResultCount");
  });
  test("H12 outer frame not resuming right after a call", () => {
    const states = "(id=fs0 func=fn0 resume=r0 slots=[value(v=%3)] outer=fs1), (id=fs1 func=fn0 resume=r0 slots=[callResult] outer=none)";
    expectRule(diagnoseSpeculated(speculated(`b0: handler=none\n  deopt state=fs0`, states)), "H12", "outerResume");
  });
  test("H13 machine value flowing into a JS op", () => {
    const intr = parseIntrinsic();
    const text = body(`b0: handler=none\n  %4 = intrinsic id=intr0 args=[]${sp}\n  %5 = toBoolean a=%4${sp}\n  return v=%1`);
    expectRule(diagnose(text, [intr], true), "H13", "machineIntoJs");
  });
  test("H13 machine value outside an intrinsic-using module", () => {
    const text = body(`b0: handler=none\n  %4 = machineInt m=i64 v=3${sp}\n  %5 = toBoolean a=%4${sp}\n  return v=%1`);
    expectRule(diagnose(text), "H13", "notIntrinsicModule");
  });
  test("H14 boxed binding whose home is ssa", () => {
    const text = fn(0, NORMAL, `b0: handler=none\n  %4 = boxNew init=%1 binding=bind0${sp}\n  return v=%1`, genericTables("", "(id=bind0 name=s\"x\" kind=let home=ssa)"));
    expectRule(diagnose(text), "H14", "ssaBoxed");
  });
  test("H14 contract naming a binding that is not boxed", () => {
    const text = fn(
      0,
      SLOPPY,
      `b0: handler=none\n  %4 = maybeDirectEval callee=%1 args=[] contract=contract0${sp}\n  return v=%4`,
      genericTables("(id=r0 block=b0 after=1 live=[])", "(id=bind0 name=s\"x\" kind=let home=captured(index=0))"),
    );
    expectRule(diagnose(text), "H14", "contractHome");
  });
  test("H15 closure with the wrong number of captures", () => {
    const text = fn(0, NORMAL, `b0: handler=none\n  %4 = closure func=fn0 captures=[%1] home=none${sp}\n  return v=%4`);
    expectRule(diagnose(text), "H15", "captureCount");
  });
  test("H11 W or J instruction without its resume link", () => {
    expectRule(diagnoseSpeculated(VALID_SPECULATED.replace(" after=(func=fn0 resume=r0)", "")), "H11", "afterLink");
  });
  test("H11 guard naming a state other than the current resume point", () => {
    const states = "(id=fs0 func=fn0 resume=r0 slots=[value(v=%3)] outer=none), (id=fs1 func=fn0 resume=r1 slots=[] outer=none)";
    const g = fn(
      0,
      NORMAL,
      `b0: handler=none\n  setProp obj=%1 key=name(s=s"x") val=%3 strict=true${sp}\n  setProp obj=%1 key=name(s=s"x") val=%3 strict=true${sp}\n  return v=%3`,
      genericTables("(id=r0 block=b0 after=1 live=[%3]), (id=r1 block=b0 after=2 live=[])"),
    );
    const spec = fn(
      0,
      NORMAL,
      `b0: handler=none
  setProp obj=%1 key=name(s=s"x") val=%3 strict=true after=(func=fn0 resume=r1)${sp}
  %4 = guardKind v=%3 prims={int32} obj=none state=fs0${sp}
  return v=%4`,
      specTables(states),
      "speculated",
    );
    const m = parseHir(moduleText([g]));
    const f = parseHir(header() + "generic\nfuncs\n" + spec).funcs[0]!;
    expectRule(verifyHir(m, f, []), "H11", "notCurrent");
  });
  test("H20 NaN constant that is not the canonical NaN", () => {
    const m = moduleOf(body(`b0: handler=none\n  %4 = number bits=NaN${sp}\n  return v=%4`));
    const f = m.generic[0]!;
    const blk = f.graph.blocks[0]!;
    const inst = blk.insts[0]!;
    const bad: HFunc0 = {
      ...f,
      graph: { blocks: [{ ...blk, insts: [{ ...inst, op: { op: "number", bits: 0x7ff8_0000_0000_0001n } }] }] },
    };
    expectRule(verifyHir({ ...m, generic: [bad], funcs: [bad] }, bad, []), "H20", "nanNotCanonical");
  });
  test("H15 closure of a missing function", () => {
    expectRule(diagnose(body(`b0: handler=none\n  %4 = closure func=fn9 captures=[] home=none${sp}\n  return v=%4`)), "H15", "badFunc");
  });
  test("H16 unreachable block", () => {
    expectRule(diagnose(body(`b0: handler=none\n  return v=%1\nb1: handler=none\n  return v=%1`)), "H16", "unreachable");
  });
  test("H16 edge to a missing block", () => {
    expectRule(diagnose(body(`b0: handler=none\n  jump edge=b7`)), "H16", "badBlock");
  });
  test("H17 possibly-empty value used by a JS op", () => {
    const text = fn(0, NORMAL, `b0: handler=none
  %4 = empty${sp}
  %5 = boxNew init=%4 binding=bind0${sp}
  %6 = boxLoad box=%5${sp}
  %7 = binary o="+" a=%6 b=%1${sp}
  return v=%7`, genericTables("", "(id=bind0 name=s\"x\" kind=let home=box)"));
    expectRule(diagnose(text), "H17", "emptyOperand");
  });
});
