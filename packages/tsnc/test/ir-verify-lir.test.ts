/*
How the LIR verifier and the refcount-balance check can break, and what this file checks:
- a rule never fires (each rule has a minimal violating function that must produce that rule's diagnostic);
- a rule fires on valid IR (the valid fixtures, before and after refcounts, give no diagnostics);
- invoke results treated as defined in the calling block, or edges passing implicit arguments wrongly;
- the proven-tag dataflow accepting an unbox on a path where the tag was never tested;
- stack values escaping through stores, owned arguments or suspends;
- unwind structure that cannot map to both landing pads and funclets (L7, L8);
- the balance check missing a leak, a double consume, a disagreeing join, or a borrow used after the
  write that invalidates it, or flagging the correct retain-before-consume pattern;
- the verifier crashing on out-of-range ids instead of reporting them.
*/
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseLir, verifyLirCountedModule, verifyLirModule } from "../src/ir/index.js";
import type { IntrinsicDef, LirDiagnostic, LirRule, LirWhy } from "../src/ir/index.js";

const header = `lir
strings [s"f"]
files [(id=file0 path=s"f" importsIntrinsics=false)]
shapes []
icSites []
layouts [
  (id=layout0 kind=box fields=[(ty=value offset=16)] tail=none),
  (id=layout1 kind=stackObject fields=[(ty=value offset=0)] tail=none)
]
runtimeFns [
  (id=rt0 name=s"f" sig=(params=[(ty=value conv=borrowed), (ty=value conv=borrowed)] ret=(ty=value conv=owned)) mayThrow=true mayCallJs=true allocates=true reads=true writes=true),
  (id=rt1 name=s"f" sig=(params=[] ret=none) mayThrow=false mayCallJs=false allocates=false reads=false writes=false)
]
externals []
resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)])]
`;

const sp = " @0:0..1";
const SIG_B = "sig=(params=[(ty=value conv=borrowed)] ret=(ty=value conv=owned))";
const SIG_O = "sig=(params=[(ty=value conv=owned)] ret=(ty=value conv=owned))";
const SIG_TWIN = "sig=(params=[(ty=int(bits=32) conv=owned), (ty=value conv=owned)] ret=(ty=value conv=owned))";

const fn = (id: number, body: string, sig = SIG_B, kind = "jsEntry(generic=false)"): string => `
func fn${id} name=(mangled="f${id}") linkage=internal ${sig} kind=${kind} span=@0:0..1 {
${body}
}
`;

const twin = fn(1, `b0(%0: int(bits=32), %1: value): normal\n  return v=%1`, SIG_TWIN, "twin(of=fn0)");

const fib = fn(
  0,
  `b0(%0: value): normal
  %1 = tagTest a=%0 test=int32${sp}
  branch cond=%1 then=b1() else=b2() weight=elseCold
b1(): normal
  %2 = unboxInt32 a=%0${sp}
  %3 = boxInt32 a=%2${sp}
  return v=%3
b2(): normal
  %4 = retain a=%0${sp}
  %5 = int bits=32 v=0${sp}
  invoke callee=func(func=fn1) args=[%5, %4] normal=b3() unwind=none
b3(%6: value): normal
  return v=%6`,
);

const fibCounted = fn(
  0,
  `b0(%0: value): normal
  %1 = tagTest a=%0 test=int32${sp}
  branch cond=%1 then=b1() else=b2() weight=elseCold
b1(): normal
  %2 = unboxInt32 a=%0${sp}
  %3 = boxInt32 a=%2${sp}
  %4 = retain a=%3${sp}
  return v=%4
b2(): normal
  %5 = retain a=%0${sp}
  %6 = int bits=32 v=0${sp}
  invoke callee=func(func=fn1) args=[%6, %5] normal=b3() unwind=none
b3(%7: value): normal
  return v=%7`,
);

const boxed = fn(
  0,
  `b0(%0: value): normal
  %1 = loadShape a=%0${sp}
  %2 = retain a=%0${sp}
  %3 = alloc layout=layout0 shape=%1${sp}
  initField base=%3 layout=layout0 field=0 val=%2${sp}
  %4 = loadField base=%3 layout=layout0 field=0${sp}
  %5 = retain a=%4${sp}
  release a=%3${sp}
  invoke callee=runtime(fn=rt0) args=[%5, %0] normal=b1() unwind=b2
b1(%6: value): normal
  release a=%5${sp}
  return v=%6
b2(%7: exn): cleanup
  release a=%5${sp}
  resume e=%7`,
);

const catching = fn(
  0,
  `b0(%0: value): normal
  invoke callee=runtime(fn=rt0) args=[%0, %0] normal=b1() unwind=b2
b1(%1: value): normal
  return v=%1
b2(%2: exn): catch
  %3 = exnValue e=%2${sp}
  catchRet edge=b3(%3)
b3(%4: value): normal
  return v=%4`,
);

const coroutine = fn(
  0,
  `b0(%0: value): normal
  suspend final=false resume=b1 destroy=b2
b1(): normal
  %1 = retain a=%0${sp}
  return v=%1
b2(): normal
  %2 = retain a=%0${sp}
  return v=%2`,
  SIG_B,
  "coroutine(promise=layout0)",
);

const CELLS = "object, array, function, boundFunction, proxy, arguments, stringFlat8, stringFlat16, stringRope, symbol, bigint, box, env, dynEnv, generator, asyncFunction, promise, iterRecord, forInIter, arrayBuffer, typedArray, regexp, code, shape";

const lir = (...funcs: string[]): string => header + funcs.join("");
const pre = (...funcs: string[]): readonly LirDiagnostic[] => verifyLirModule(parseLir(lir(...funcs)).module, []);
const counted = (...funcs: string[]): readonly LirDiagnostic[] => verifyLirCountedModule(parseLir(lir(...funcs)).module, []);

const expectRule = <R extends LirRule>(diags: readonly LirDiagnostic[], rule: R, why: LirWhy[R]): void => {
  assert.ok(
    diags.some((d) => d.rule === rule && d.why === why),
    `expected ${rule} ${why}, got ${JSON.stringify(diags.map((d) => `${d.rule} ${d.why}`))}`,
  );
};

describe("LIR verifier: valid IR passes", () => {
  const cases: Record<string, readonly [readonly string[], readonly string[]]> = {
    fib: [[fib, twin], [fibCounted, twin]],
    boxed: [[boxed], [boxed]],
    catching: [[catching], [catching]],
    coroutine: [[coroutine], [coroutine]],
  };
  for (const [name, [preFuncs, countedFuncs]] of Object.entries(cases)) {
    test(`${name}, before refcounts`, () => assert.deepStrictEqual(pre(...preFuncs), []));
    test(`${name}, with the balance check`, () => assert.deepStrictEqual(counted(...countedFuncs), []));
  }
  test("fibCounted, the fib fixture with the retain D131 asks for, passes before refcounts too", () => {
    assert.deepStrictEqual(pre(fibCounted, twin), []);
  });
});

const one = (body: string, sig = SIG_B, kind = "jsEntry(generic=false)"): string => fn(0, body, sig, kind);

describe("LIR verifier: each rule rejects a minimal violation", () => {
  test("L1 ids out of order", () => {
    expectRule(pre(fib.replace("%1 = tagTest", "%7 = tagTest"), twin), "L1", "order");
  });
  test("L1 entry params differ from the signature", () => {
    expectRule(pre(one(`b0(%0: raw): normal\n  trap reason=internal`)), "L1", "entryParams");
  });
  test("L2 use of an undefined value", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  return v=%9`)), "L2", "undefined");
  });
  test("L2 use not dominated", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest a=%0 test=int32${sp}
  branch cond=%1 then=b1() else=b2() weight=none
b1(): normal
  %2 = retain a=%0${sp}
  jump edge=b2()
b2(): normal
  return v=%2`);
    expectRule(pre(text), "L2", "notDominated");
  });
  test("L3 invoke whose normal block lacks the result parameter", () => {
    const text = one(`b0(%0: value): normal
  invoke callee=runtime(fn=rt0) args=[%0, %0] normal=b1() unwind=none
b1(): normal
  trap reason=internal`);
    expectRule(pre(text), "L3", "argCount");
  });
  test("L3 wrong number of edge arguments", () => {
    expectRule(pre(catching.replace("catchRet edge=b3(%3)", "catchRet edge=b3()")), "L3", "argCount");
  });
  test("L3 edge argument of the wrong type", () => {
    const text = one(`b0(%0: value): normal
  %1 = int bits=32 v=1${sp}
  jump edge=b1(%1)
b1(%2: value): normal
  return v=%2`);
    expectRule(pre(text), "L3", "argType");
  });
  test("L3a tuple used outside extract", () => {
    const text = one(`b0(%0: value): normal
  %1 = int bits=32 v=1${sp}
  %2 = iarithOvf o=sadd a=%1 b=%1${sp}
  %3 = iarith o=add a=%2 b=%1${sp}
  return v=%0`);
    expectRule(pre(text), "L3a", "tupleUse");
  });
  test("L3a extract index out of range", () => {
    const text = one(`b0(%0: value): normal
  %1 = int bits=32 v=1${sp}
  %2 = iarithOvf o=sadd a=%1 b=%1${sp}
  %3 = extract t=%2 index=2${sp}
  return v=%0`);
    expectRule(pre(text), "L3a", "extractIndex");
  });
  test("L4 operand of the wrong type", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = iarith o=add a=%0 b=%0${sp}\n  return v=%0`)), "L4", "operandType");
  });
  test("L4 result where the op has none", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = retain a=%0${sp}\n  %2 = release a=%1${sp}\n  return v=%0`)), "L4", "resultPresence");
  });
  test("L4 reference to a missing layout", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = allocStack layout=layout9${sp}\n  return v=%0`)), "L4", "badRef");
  });
  test("L4 call with the wrong argument count", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  invoke callee=runtime(fn=rt0) args=[%0] normal=b1() unwind=none\nb1(%1: value): normal\n  return v=%1`)), "L4", "operandCount");
  });
  test("L5 unbox without a tag test", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = unboxInt32 a=%0${sp}\n  return v=%0`)), "L5", "unproven");
  });
  test("L5 unbox after a test on another path only", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest a=%0 test=int32${sp}
  branch cond=%1 then=b1() else=b2() weight=none
b1(): normal
  jump edge=b2()
b2(): normal
  %2 = unboxInt32 a=%0${sp}
  return v=%0`);
    expectRule(pre(text), "L5", "unproven");
  });
  test("L6 stack value stored to the heap", () => {
    const text = one(`b0(%0: value): normal
  %1 = allocStack layout=layout1${sp}
  %2 = loadShape a=%0${sp}
  %3 = alloc layout=layout0 shape=%2${sp}
  storeRaw ptr=%2 offset=0 val=%1${sp}
  release a=%3${sp}
  return v=%0`);
    expectRule(pre(text), "L6", "stackEscapes");
  });
  test("L6 stack value live across a suspend", () => {
    const text = fn(
      0,
      `b0(%0: value): normal
  %1 = allocStack layout=layout1${sp}
  suspend final=false resume=b1 destroy=b2
b1(): normal
  %2 = loadField base=%1 layout=layout1 field=0${sp}
  %3 = retain a=%0${sp}
  return v=%3
b2(): normal
  %4 = retain a=%0${sp}
  return v=%4`,
      SIG_B,
      "coroutine(promise=layout0)",
    );
    expectRule(pre(text), "L6", "stackAcrossSuspend");
  });
  test("L7 unwind edge into a normal block", () => {
    expectRule(pre(catching.replace("b2(%2: exn): catch", "b2(%2: exn): normal")), "L7", "unwindTarget");
  });
  test("L7 catch block without an exn param", () => {
    expectRule(pre(catching.replace("b2(%2: exn): catch", "b2(%2: value): catch")), "L7", "exnParam");
  });
  test("L7 cleanup that does not end in resume", () => {
    expectRule(pre(boxed.replace("resume e=%7", "trap reason=internal")), "L7", "cleanupExit");
  });
  test("L7 catch that leaves without catchRet", () => {
    expectRule(pre(catching.replace("catchRet edge=b3(%3)", "return v=%3")), "L7", "catchExit");
  });
  test("L7 exnValue in a normal block", () => {
    expectRule(pre(catching.replace("b2(%2: exn): catch", "b2(%2: exn): cleanup")), "L7", "cleanupExit");
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = exnValue e=%0${sp}\n  return v=%0`)), "L7", "exnValueInNormal");
  });
  test("L7 entry block that is a handler", () => {
    expectRule(pre(one(`b0(%0: value): cleanup\n  resume e=%0`)), "L7", "entry");
  });
  test("L8 suspend inside a handler", () => {
    const text = fn(
      0,
      `b0(%0: value): normal
  invoke callee=runtime(fn=rt0) args=[%0, %0] normal=b1() unwind=b2
b1(%1: value): normal
  return v=%1
b2(%2: exn): cleanup
  suspend final=false resume=b3 destroy=b3
b3(): normal
  trap reason=internal`,
      SIG_B,
      "coroutine(promise=layout0)",
    );
    expectRule(pre(text), "L8", "suspendInHandler");
  });
  test("L9 suspend outside a coroutine", () => {
    expectRule(pre(coroutine.replace("coroutine(promise=layout0)", "plain")), "L9", "suspendOutsideCoroutine");
  });
  test("L10 tail call with a borrowed argument", () => {
    const text = one(`b0(%0: value): normal\n  tailCall callee=func(func=fn1) args=[%0]`);
    const generic = fn(1, `b0(%0: value): normal\n  return v=%0`, SIG_O, "jsEntry(generic=true)");
    expectRule(counted(text, generic), "L10", "ownedArgs");
  });
  test("L10 tail call to an entry that is not generic", () => {
    const text = one(`b0(%0: value): normal\n  %1 = retain a=%0${sp}\n  tailCall callee=func(func=fn1) args=[%1]`);
    expectRule(pre(text, fn(1, `b0(%0: value): normal\n  return v=%0`, SIG_O, "plain")), "L10", "notGenericCallee");
  });
  test("L10 tail call from a function that is not a JS entry", () => {
    const text = one(`b0(%0: value): normal\n  %1 = retain a=%0${sp}\n  tailCall callee=jsGeneric(closure=%0) args=[%1]`, SIG_B, "plain");
    expectRule(pre(text), "L10", "callerNotJsEntry");
  });
  test("L12 resume entry called outside a cold block", () => {
    const text = one(`b0(%0: value): normal\n  %1 = retain a=%0${sp}\n  %2 = int bits=32 v=0${sp}\n  invoke callee=func(func=fn1) args=[%2, %1] normal=b1() unwind=none\nb1(%3: value): normal\n  return v=%3`);
    expectRule(pre(text, twin), "L12", "twinCaller");
  });
  test("L12 resume entry with a borrowed param", () => {
    expectRule(pre(fib, twin.replace("(ty=value conv=owned)] ret", "(ty=value conv=borrowed)] ret")), "L12", "twinParams");
  });
  test("L13 consuming a borrowed value", () => {
    expectRule(counted(one(`b0(%0: value): normal\n  release a=%0${sp}\n  %1 = valueConst raw=10${sp}\n  return v=%1`)), "L13", "consumedNotOwned");
  });
  test("L13 owned value leaked at return", () => {
    expectRule(counted(one(`b0(%0: value): normal\n  %1 = retain a=%0${sp}\n  %2 = retain a=%0${sp}\n  return v=%1`)), "L13", "leakAtExit");
  });
  test("L13 leak on the exceptional exit of an invoke", () => {
    expectRule(counted(boxed.replace("unwind=b2", "unwind=none")), "L13", "leakAtExit");
  });
  test("L13 predecessors disagree at a join", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest a=%0 test=int32${sp}
  %2 = retain a=%0${sp}
  branch cond=%1 then=b1() else=b2() weight=none
b1(): normal
  release a=%2${sp}
  jump edge=b2()
b2(): normal
  %3 = valueConst raw=10${sp}
  return v=%3`);
    expectRule(counted(text), "L13", "joinMismatch");
  });
  test("L13 borrowed load used after a store may have freed it", () => {
    const text = one(`b0(%0: value): normal
  %1 = loadShape a=%0${sp}
  %2 = retain a=%0${sp}
  %3 = alloc layout=layout0 shape=%1${sp}
  initField base=%3 layout=layout0 field=0 val=%2${sp}
  %4 = loadField base=%3 layout=layout0 field=0${sp}
  %5 = valueConst raw=10${sp}
  storeField base=%3 layout=layout0 field=0 val=%5${sp}
  %6 = retain a=%4${sp}
  release a=%3${sp}
  return v=%6`);
    assert.deepStrictEqual(pre(text), []);
    expectRule(counted(text), "L13", "retainInvalid");
  });
  test("L13 borrow used after the call that may free it", () => {
    const text = one(`b0(%0: value): normal
  %1 = loadShape a=%0${sp}
  %2 = retain a=%0${sp}
  %3 = alloc layout=layout0 shape=%1${sp}
  initField base=%3 layout=layout0 field=0 val=%2${sp}
  %4 = loadField base=%3 layout=layout0 field=0${sp}
  invoke callee=runtime(fn=rt0) args=[%0, %0] normal=b1() unwind=none
b1(%5: value): normal
  invoke callee=runtime(fn=rt0) args=[%4, %5] normal=b2() unwind=none
b2(%6: value): normal
  release a=%5${sp}
  release a=%3${sp}
  return v=%6`);
    expectRule(counted(text), "L13", "borrowInvalid");
  });
  test("L4 invoke of a runtime function that cannot throw or call JS", () => {
    const text = one(`b0(%0: value): normal\n  invoke callee=runtime(fn=rt1) args=[] normal=b1() unwind=none\nb1(): normal\n  %1 = retain a=%0${sp}\n  return v=%1`);
    expectRule(pre(text), "L4", "callForm");
  });
  test("L4 callRuntimeNT of a runtime function that may throw", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = callRuntimeNT fn=rt0 args=[%0, %0]${sp}\n  return v=%1`)), "L4", "callForm");
  });
  test("L11 raw memory access outside an intrinsic-using module", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = loadShape a=%0${sp}\n  %2 = loadRaw ptr=%1 offset=0 ty=int(bits=64)${sp}\n  %3 = retain a=%0${sp}\n  return v=%3`)), "L11", "notIntrinsicModule");
  });
  test("L14 float constant with a non-canonical NaN", () => {
    const m = parseLir(lir(one(`b0(%0: value): normal\n  %1 = float bits=64 raw=NaN${sp}\n  %2 = retain a=%0${sp}\n  return v=%2`))).module;
    assert.deepStrictEqual(verifyLirModule(m, []), []);
    const f = m.funcs[0]!;
    const blk = f.graph.blocks[0]!;
    const bad = { ...f, graph: { blocks: [{ ...blk, insts: [{ ...blk.insts[0]!, op: { op: "float" as const, bits: 64 as const, raw: 0x7ff8_0000_0000_0001n } }, blk.insts[1]!] }] } };
    expectRule(verifyLirModule({ ...m, funcs: [bad] }, []), "L14", "nanNotCanonical");
  });
  test("L15 RC value produced by an op that is not a reference producer", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest a=%0 test=int32${sp}
  %2 = retain a=%0${sp}
  %3 = retain a=%0${sp}
  %4 = select c=%1 a=%2 b=%3${sp}
  release a=%3${sp}
  return v=%2`);
    expectRule(pre(text), "L15", "rcProducer");
  });
  test("L16 reference stored with storeRaw", () => {
    const text = one(`b0(%0: value): normal\n  %1 = loadShape a=%0${sp}\n  storeRaw ptr=%1 offset=0 val=%0${sp}\n  %2 = retain a=%0${sp}\n  return v=%2`);
    expectRule(pre(text), "L16", "storeRawRc");
  });
  test("L13 returning a boxed immediate without a retain (D131)", () => {
    expectRule(counted(fib, twin), "L13", "consumedNotOwned");
  });
  test("L12 twin params differ from the union of its resume points", () => {
    const wrong = fn(1, `b0(%0: int(bits=32), %1: value, %2: value): normal\n  return v=%1`, "sig=(params=[(ty=int(bits=32) conv=owned), (ty=value conv=owned), (ty=value conv=owned)] ret=(ty=value conv=owned))", "twin(of=fn0)");
    expectRule(pre(fib, wrong), "L12", "twinParams");
  });
  test("L12 twin called with a resume id that has no resume point", () => {
    expectRule(pre(fib.replace("%5 = int bits=32 v=0", "%5 = int bits=32 v=7"), twin), "L12", "twinResume");
  });
  test("L12 unused twin slot not filled with undefined", () => {
    const sigs = "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)]), (func=fn0 resume=r1 live=[])]";
    const text = header.replace("resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)])]", sigs) + fib.replace("%5 = int bits=32 v=0", "%5 = int bits=32 v=1") + twin;
    expectRule(verifyLirModule(parseLir(text).module, []), "L12", "twinUnusedSlot");
    const filled = text.replace(`  %4 = retain a=%0${sp}`, `  %4 = valueConst raw=10${sp}`);
    assert.deepStrictEqual(
      verifyLirModule(parseLir(filled).module, []).filter((d) => d.rule === "L12"),
      [],
    );
  });
  test("L12 resume points out of order: reported once, at the module", () => {
    const sigs = "resumePoints [(func=fn0 resume=r1 live=[]), (func=fn0 resume=r0 live=[(v=%0 ty=value)])]";
    const text = header.replace("resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)])]", sigs) + fib + twin;
    const diags = verifyLirModule(parseLir(text).module, []).filter((d) => d.why === "resumeSigOrder");
    assert.deepStrictEqual(diags, [{ rule: "L12", why: "resumeSigOrder", at: { k: "module", table: "resumePoints", index: 1 }, values: [] }]);
    assert.deepStrictEqual(verifyLirCountedModule(parseLir(text).module, []).filter((d) => d.why === "resumeSigOrder").length, 1);
  });
  test("L12 resume table checked in a module with no functions", () => {
    const sigs = "resumePoints [(func=fn0 resume=r1 live=[]), (func=fn0 resume=r0 live=[])]";
    const m = parseLir(header.replace("resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)])]", sigs)).module;
    assert.deepStrictEqual(m.funcs.length, 0);
    assert.deepStrictEqual(verifyLirModule(m, []).map((d) => d.why), ["resumeSigOrder"]);
    assert.deepStrictEqual(verifyLirModule(parseLir(header).module, []), []);
  });
  test("L12 one value given two types in the resume table: reported once, at the module", () => {
    const sigs = "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)]), (func=fn0 resume=r1 live=[(v=%0 ty=raw)])]";
    const text = header.replace("resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)])]", sigs) + fib + twin;
    const diags = verifyLirModule(parseLir(text).module, []).filter((d) => d.why === "resumeSigConflict");
    assert.deepStrictEqual(diags, [{ rule: "L12", why: "resumeSigConflict", at: { k: "module", table: "resumePoints", index: 1 }, values: [0] }]);
  });
  test("L12 a resume-table conflict does not hide independent twin errors", () => {
    const sigs = "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)]), (func=fn0 resume=r1 live=[(v=%0 ty=raw)])]";
    const borrowedTwin = twin.replace("(ty=value conv=owned)] ret", "(ty=value conv=borrowed)] ret");
    const text = header.replace("resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)])]", sigs) + fib.replace("%5 = int bits=32 v=0", "%5 = int bits=32 v=7") + borrowedTwin;
    const whys = verifyLirModule(parseLir(text).module, []).filter((d) => d.rule === "L12").map((d) => d.why);
    assert.ok(whys.includes("resumeSigConflict"));
    assert.ok(whys.includes("twinParams"));
    assert.ok(whys.includes("twinResume"));
  });
  test("L12 a valid resume id under a conflicting table skips only the union comparison", () => {
    const sigs =
      "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)]), (func=fn0 resume=r1 live=[(v=%0 ty=raw)]), (func=fn0 resume=r2 live=[])]";
    const text = header.replace("resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)])]", sigs) + fib.replace("%5 = int bits=32 v=0", "%5 = int bits=32 v=2") + twin;
    const whys = verifyLirModule(parseLir(text).module, []).filter((d) => d.rule === "L12").map((d) => d.why);
    assert.ok(whys.includes("resumeSigConflict"));
    assert.ok(!whys.includes("twinUnusedSlot"));
    assert.ok(!whys.includes("twinResume"));
    const consistent = text.replace("(func=fn0 resume=r1 live=[(v=%0 ty=raw)])", "(func=fn0 resume=r1 live=[(v=%0 ty=value)])");
    assert.ok(verifyLirModule(parseLir(consistent).module, []).some((d) => d.why === "twinUnusedSlot"));
  });
  test("L5 unboxRef with kinds that no kindTest proved", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest a=%0 test=cell${sp}
  branch cond=%1 then=b1() else=b2() weight=none
b1(): normal
  %2 = unboxRef a=%0 kinds=[box]${sp}
  %3 = retain a=%0${sp}
  return v=%3
b2(): normal
  %4 = retain a=%0${sp}
  return v=%4`);
    expectRule(pre(text), "L5", "kindUnproven");
  });
  test("L5 kindTest proves the kinds of a later unboxRef", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest a=%0 test=cell${sp}
  branch cond=%1 then=b1() else=b3() weight=none
b1(): normal
  %2 = unboxRef a=%0 kinds=[${CELLS}]${sp}
  %3 = kindTest a=%2 kinds=[box]${sp}
  branch cond=%3 then=b2() else=b3() weight=none
b2(): normal
  %4 = unboxRef a=%0 kinds=[box]${sp}
  jump edge=b3()
b3(): normal
  %5 = retain a=%0${sp}
  return v=%5`);
    assert.deepStrictEqual(pre(text), []);
  });
  test("L7 catchRet outside a catch block", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  catchRet edge=b1()\nb1(): normal\n  %1 = retain a=%0${sp}\n  return v=%1`)), "L7", "catchRetOutside");
  });
  test("L7 resume outside a cleanup block", () => {
    expectRule(pre(catching.replace("catchRet edge=b3(%3)", "resume e=%2")), "L7", "resumeOutside");
  });
  test("L8 tail call inside a handler", () => {
    const text = fn(
      0,
      `b0(%0: value): normal
  invoke callee=runtime(fn=rt0) args=[%0, %0] normal=b1() unwind=b2
b1(%1: value): normal
  return v=%1
b2(%2: exn): cleanup
  jump edge=b3(%2)
b3(%3: exn): cleanup
  tailCall callee=jsGeneric(closure=%0) args=[]`,
    );
    expectRule(pre(text), "L8", "tailCallInHandler");
  });
  test("L11 raw conversion outside an intrinsic-using module", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = loadShape a=%0${sp}\n  %2 = conv o=bitcast a=%1 to=int(bits=64)${sp}\n  %3 = retain a=%0${sp}\n  return v=%3`)), "L11", "notIntrinsicModule");
  });
  test("L4 generic call through a closure that is not a ref", () => {
    const text = one(`b0(%0: value): normal
  %1 = int bits=32 v=0${sp}
  invoke callee=jsGeneric(closure=%0) args=[%0, %0, %1, %0, %0, %0, %0, %0] normal=b1() unwind=none
b1(%2: value): normal
  return v=%2`);
    expectRule(pre(text), "L4", "operandType");
  });
  test("L13 load borrow invalidated inside a loop is caught without iteration", () => {
    const text = one(`b0(%0: value): normal
  %1 = loadShape a=%0${sp}
  %2 = retain a=%0${sp}
  %3 = alloc layout=layout0 shape=%1${sp}
  initField base=%3 layout=layout0 field=0 val=%2${sp}
  %4 = loadField base=%3 layout=layout0 field=0${sp}
  jump edge=b1()
b1(): normal
  %5 = retain a=%4${sp}
  release a=%5${sp}
  %6 = valueConst raw=10${sp}
  storeField base=%3 layout=layout0 field=0 val=%6${sp}
  %7 = tagTest a=%0 test=int32${sp}
  branch cond=%7 then=b1() else=b2() weight=none
b2(): normal
  release a=%3${sp}
  %8 = retain a=%0${sp}
  return v=%8`);
    expectRule(counted(text), "L13", "borrowInvalid");
  });
  test("L4 a select of references is a type error (D155)", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest a=%0 test=int32${sp}
  %2 = select c=%1 a=%0 b=%0${sp}
  %3 = retain a=%0${sp}
  return v=%3`);
    expectRule(pre(text), "L4", "operandType");
  });
  test("L13 a loadRaw reference is a borrow invalidated by stores", () => {
    const text = one(`b0(%0: value): normal
  %1 = loadShape a=%0${sp}
  %2 = loadRaw ptr=%1 offset=0 ty=value${sp}
  %3 = retain a=%2${sp}
  release a=%3${sp}
  storeRaw ptr=%1 offset=8 val=%1${sp}
  %4 = retain a=%2${sp}
  return v=%4`);
    const diags = counted(text);
    assert.ok(!diags.some((d) => d.rule === "L13" && d.at.k === "func" && d.at.where.k === "inst" && d.at.where.index === 2));
    expectRule(diags, "L13", "retainInvalid");
  });
  test("L13 an intrinsic's reference result is neither owned nor borrowed", () => {
    const intr = {
      id: 0 as never,
      name: "x",
      params: [],
      result: { k: "ref" as const, kinds: ["box" as const] },
      effects: { throws: false, allocates: false, reads: false, writes: false },
      lower: { k: "llvm" as const, name: "x" },
    };
    const text = one(`b0(%0: value): normal
  %1 = intrinsic id=intr0 args=[]${sp}
  %2 = boxRef a=%1${sp}
  return v=%2`);
    expectRule(verifyLirCountedModule(parseLir(lir(text)).module, [intr]), "L13", "consumedNotOwned");
  });
  test("L4 select needs an i1 condition and operands of one type", () => {
    const ok = one(`b0(%0: value): normal
  %1 = int bits=1 v=1${sp}
  %2 = int bits=32 v=1${sp}
  %3 = int bits=32 v=2${sp}
  %4 = select c=%1 a=%2 b=%3${sp}
  %5 = retain a=%0${sp}
  return v=%5`);
    assert.deepStrictEqual(pre(ok), []);
    expectRule(pre(ok.replace("%4 = select c=%1", "%4 = select c=%2")), "L4", "operandType");
    expectRule(pre(ok.replace("%3 = int bits=32 v=2", "%3 = int bits=64 v=2")), "L4", "operandType");
  });
  test("L13 an alias of a load invalidated inside a loop is caught too", () => {
    const loop = (use: string): string =>
      one(`b0(%0: value): normal
  %1 = loadShape a=%0${sp}
  %2 = retain a=%0${sp}
  %3 = alloc layout=layout0 shape=%1${sp}
  initField base=%3 layout=layout0 field=0 val=%2${sp}
  %4 = loadField base=%3 layout=layout0 field=0${sp}
  %5 = tagTest a=%4 test=cell${sp}
  branch cond=%5 then=b1() else=b3() weight=none
b1(): normal
  %6 = unboxRef a=%4 kinds=[${CELLS}]${sp}
  jump edge=b2()
b2(): normal
  ${use}
  %8 = alloc layout=layout0 shape=%1${sp}
  release a=%8${sp}
  %9 = tagTest a=%0 test=int32${sp}
  branch cond=%9 then=b2() else=b3() weight=none
b3(): normal
  release a=%3${sp}
  %10 = retain a=%0${sp}
  return v=%10`);
    const viaLoad = counted(loop(`%7 = retain a=%4${sp}\n  release a=%7${sp}`));
    expectRule(viaLoad, "L13", "borrowInvalid");
    const viaAlias = counted(loop(`%7 = kindTest a=%6 kinds=[box]${sp}`));
    expectRule(viaAlias, "L13", "borrowInvalid");
  });
  test("L4 an intrinsic with a reference result is a type error (D155)", () => {
    const def = (result: IntrinsicDef["result"]): IntrinsicDef => ({
      id: 0 as IntrinsicDef["id"],
      name: "x",
      params: [],
      result,
      effects: { throws: false, allocates: false, reads: false, writes: false },
      lower: { k: "llvm", name: "x" },
    });
    const text = one(`b0(%0: value): normal\n  %1 = intrinsic id=intr0 args=[]${sp}\n  %2 = retain a=%0${sp}\n  return v=%2`);
    const m = parseLir(lir(text)).module;
    expectRule(verifyLirModule(m, [def({ k: "js" })]), "L4", "rcResult");
    expectRule(verifyLirModule(m, [def({ k: "ref", kinds: ["box"] })]), "L4", "rcResult");
    assert.ok(!verifyLirModule(m, [def({ k: "machine", m: "i64" })]).some((d) => d.why === "rcResult"));
  });
  test("L11 a conv to or from raw is raw arithmetic, allowed only in intrinsic-using modules (D162)", () => {
    const toRaw = one(`b0(%0: value): normal\n  %1 = int bits=64 v=16${sp}\n  %2 = conv o=bitcast a=%1 to=raw${sp}\n  %3 = retain a=%0${sp}\n  return v=%3`);
    const fromRaw = one(`b0(%0: value): normal\n  %1 = loadShape a=%0${sp}\n  %2 = conv o=bitcast a=%1 to=int(bits=64)${sp}\n  %3 = retain a=%0${sp}\n  return v=%3`);
    const intToInt = one(`b0(%0: value): normal\n  %1 = int bits=32 v=16${sp}\n  %2 = conv o=zext a=%1 to=int(bits=64)${sp}\n  %3 = retain a=%0${sp}\n  return v=%3`);
    expectRule(pre(toRaw), "L11", "notIntrinsicModule");
    expectRule(pre(fromRaw), "L11", "notIntrinsicModule");
    assert.deepStrictEqual(pre(intToInt), []);
    const intrinsicModule = (text: string) =>
      verifyLirModule(parseLir(lir(text).replace("importsIntrinsics=false", "importsIntrinsics=true")).module, []);
    assert.deepStrictEqual(intrinsicModule(toRaw), []);
    assert.deepStrictEqual(intrinsicModule(fromRaw), []);
  });
});
