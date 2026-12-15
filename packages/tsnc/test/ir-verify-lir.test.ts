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
import { swap } from "./ir-swap.js";
import { fileId, icSiteId, intrinsicId, parseLir, ParseError, shapeId, stringId, verifyLirCountedModule, verifyLirModule } from "../src/ir/index.js";
import type { IntrinsicDef, LirDiagnostic, LirRule, LirWhy, VerifyContext } from "../src/ir/index.js";

const lctx = (intrinsics: readonly IntrinsicDef[]): VerifyContext => ({ strings: ["f"], intrinsics });

const header = `lir
strings [s"f"]
files [(id=file0 path=s"f" importsIntrinsics=false package=s"f" version=s"f")]
shapes []
icSites []
layouts [
  (id=layout0 kind=box fields=[(ty=value offset=16)] tail=none),
  (id=layout1 kind=stackObject fields=[(ty=value offset=0)] tail=none)
]
staticCells []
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
const SIG_TWIN = "sig=(params=[(ty=i32 conv=owned), (ty=value conv=owned)] ret=(ty=value conv=owned))";

const fn = (id: number, body: string, sig = SIG_B, kind = "jsEntry(entry=direct)"): string => `
func fn${id} name=(mangled="f${id}") linkage=internal ${sig} kind=${kind} span=@0:0..1 {
${body}
}
`;

const twin = fn(1, `b0(%0: i32, %1: value): normal\n  return %1`, SIG_TWIN, "twin(of=fn0)");

const fib = fn(
  0,
  `b0(%0: value): normal
  %1 = tagTest %0, int32${sp}
  branch %1, b1(), b2(), elseCold
b1(): normal
  %2 = unboxInt32 %0${sp}
  %3 = boxInt32 %2${sp}
  return %3
b2(): normal
  %4 = retain %0${sp}
  %5 = int i32, 0${sp}
  invoke callee=func(func=fn1) args=[%5, %4] normal=b3() unwind=none
b3(%6: value): normal
  return %6`,
);

const fibCounted = fn(
  0,
  `b0(%0: value): normal
  %1 = tagTest %0, int32${sp}
  branch %1, b1(), b2(), elseCold
b1(): normal
  %2 = unboxInt32 %0${sp}
  %3 = boxInt32 %2${sp}
  %4 = retain %3${sp}
  return %4
b2(): normal
  %5 = retain %0${sp}
  %6 = int i32, 0${sp}
  invoke callee=func(func=fn1) args=[%6, %5] normal=b3() unwind=none
b3(%7: value): normal
  return %7`,
);

const boxed = fn(
  0,
  `b0(%0: value): normal
  %1 = loadShape %0${sp}
  %2 = retain %0${sp}
  %3 = alloc layout0, %1${sp}
  initField %3, layout0, 0, %2${sp}
  %4 = loadField %3, layout0, 0${sp}
  %5 = retain %4${sp}
  release %3${sp}
  invoke callee=runtime(fn=rt0) args=[%5, %0] normal=b1() unwind=b2
b1(%6: value): normal
  release %5${sp}
  return %6
b2(%7: exn): cleanup
  release %5${sp}
  resume %7`,
);

const catching = fn(
  0,
  `b0(%0: value): normal
  invoke callee=runtime(fn=rt0) args=[%0, %0] normal=b1() unwind=b2
b1(%1: value): normal
  return %1
b2(%2: exn): catch
  %3 = exnValue %2${sp}
  catchRet b3(%3)
b3(%4: value): normal
  return %4`,
);

const coroutine = fn(
  0,
  `b0(%0: value): normal
  suspend false, b1, b2
b1(): normal
  %1 = retain %0${sp}
  return %1
b2(): normal
  %2 = retain %0${sp}
  return %2`,
  SIG_B,
  "coroutine(promise=layout0)",
);

const CELLS = "object, array, function, boundFunction, proxy, arguments, stringFlat8, stringFlat16, stringRope, symbol, bigint, box, env, dynEnv, generator, asyncFunction, promise, iterRecord, forInIter, arrayBuffer, typedArray, regexp, code, shape";

const lir = (...funcs: string[]): string => header + funcs.join("");
const pre = (...funcs: string[]): readonly LirDiagnostic[] => verifyLirModule(parseLir(lir(...funcs)).module, lctx([]));
const counted = (...funcs: string[]): readonly LirDiagnostic[] => verifyLirCountedModule(parseLir(lir(...funcs)).module, lctx([]));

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

const one = (body: string, sig = SIG_B, kind = "jsEntry(entry=direct)"): string => fn(0, body, sig, kind);

describe("LIR verifier: each rule rejects a minimal violation", () => {
  test("L1 ids out of order", () => {
    expectRule(pre(swap(fib, "%1 = tagTest", "%7 = tagTest"), twin), "L1", "order");
  });
  test("L1 entry params differ from the signature", () => {
    expectRule(pre(one(`b0(%0: raw): normal\n  trap internal`)), "L1", "entryParams");
  });
  test("L2 use of an undefined value", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  return %9`)), "L2", "undefined");
  });
  test("L2 use not dominated", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest %0, int32${sp}
  branch %1, b1(), b2(), none
b1(): normal
  %2 = retain %0${sp}
  jump b2()
b2(): normal
  return %2`);
    expectRule(pre(text), "L2", "notDominated");
  });
  test("L3 invoke whose normal block lacks the result parameter", () => {
    const text = one(`b0(%0: value): normal
  invoke callee=runtime(fn=rt0) args=[%0, %0] normal=b1() unwind=none
b1(): normal
  trap internal`);
    expectRule(pre(text), "L3", "argCount");
  });
  test("L3 wrong number of edge arguments", () => {
    expectRule(pre(swap(catching, "catchRet b3(%3)", "catchRet b3()")), "L3", "argCount");
  });
  test("L3 edge argument of the wrong type", () => {
    const text = one(`b0(%0: value): normal
  %1 = int i32, 1${sp}
  jump b1(%1)
b1(%2: value): normal
  return %2`);
    expectRule(pre(text), "L3", "argType");
  });
  test("L3a tuple used outside extract", () => {
    const text = one(`b0(%0: value): normal
  %1 = int i32, 1${sp}
  %2 = iarithOvf sadd, %1, %1${sp}
  %3 = iarith add, %2, %1${sp}
  return %0`);
    expectRule(pre(text), "L3a", "tupleUse");
  });
  test("L3a extract index out of range", () => {
    const text = one(`b0(%0: value): normal
  %1 = int i32, 1${sp}
  %2 = iarithOvf sadd, %1, %1${sp}
  %3 = extract %2, 2${sp}
  return %0`);
    expectRule(pre(text), "L3a", "extractIndex");
  });
  test("L4 operand of the wrong type", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = iarith add, %0, %0${sp}\n  return %0`)), "L4", "operandType");
  });
  test("L4 result where the op has none", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = retain %0${sp}\n  %2 = release %1${sp}\n  return %0`)), "L4", "resultPresence");
  });
  test("L4 reference to a missing layout", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = allocStack layout9${sp}\n  return %0`)), "L4", "badRef");
  });
  test("L4 call with the wrong argument count", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  invoke callee=runtime(fn=rt0) args=[%0] normal=b1() unwind=none\nb1(%1: value): normal\n  return %1`)), "L4", "operandCount");
  });
  test("L5 a true tag test proves bool on its then edge only (D213)", () => {
    const text = (unboxIn: string) =>
      one(`b0(%0: value): normal
  %1 = tagTest %0, true${sp}
  branch %1, b1(), b2(), none
b1(): normal
${unboxIn === "b1" ? `  %2 = unboxBool %0${sp}\n  %3 = boxBool %2${sp}\n  return %3` : "  return %0"}
b2(): normal
${unboxIn === "b2" ? `  %2 = unboxBool %0${sp}\n  %3 = boxBool %2${sp}\n  return %3` : "  return %0"}`);
    assert.deepStrictEqual(pre(text("b1")), []);
    expectRule(pre(text("b2")), "L5", "unproven");
  });
  test("L4 funcAddr names an existing function and gives raw (D214)", () => {
    const text = (f: string) => one(`b0(%0: value): normal\n  %1 = funcAddr ${f}${sp}\n  return %0`);
    assert.deepStrictEqual(pre(text("fn0")), []);
    expectRule(pre(text("fn9")), "L4", "badRef");
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = funcAddr fn0${sp}\n  return %1`)), "L4", "operandType");
  });
  test("L5 unbox without a tag test", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = unboxInt32 %0${sp}\n  return %0`)), "L5", "unproven");
  });
  test("L5 unbox after a test on another path only", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest %0, int32${sp}
  branch %1, b1(), b2(), none
b1(): normal
  jump b2()
b2(): normal
  %2 = unboxInt32 %0${sp}
  return %0`);
    expectRule(pre(text), "L5", "unproven");
  });
  test("L6 stack value stored to the heap", () => {
    const text = one(`b0(%0: value): normal
  %1 = allocStack layout1${sp}
  %2 = loadShape %0${sp}
  %3 = alloc layout0, %2${sp}
  storeRaw %2, 0, %1${sp}
  release %3${sp}
  return %0`);
    expectRule(pre(text), "L6", "stackEscapes");
  });
  test("L6 stack value live across a suspend", () => {
    const text = fn(
      0,
      `b0(%0: value): normal
  %1 = allocStack layout1${sp}
  suspend false, b1, b2
b1(): normal
  %2 = loadField %1, layout1, 0${sp}
  %3 = retain %0${sp}
  return %3
b2(): normal
  %4 = retain %0${sp}
  return %4`,
      SIG_B,
      "coroutine(promise=layout0)",
    );
    expectRule(pre(text), "L6", "stackAcrossSuspend");
  });
  test("L7 unwind edge into a normal block", () => {
    expectRule(pre(swap(catching, "b2(%2: exn): catch", "b2(%2: exn): normal")), "L7", "unwindTarget");
  });
  test("L7 catch block without an exn param", () => {
    expectRule(pre(swap(catching, "b2(%2: exn): catch", "b2(%2: value): catch")), "L7", "exnParam");
  });
  test("L7 cleanup that does not end in resume", () => {
    expectRule(pre(swap(boxed, "resume %7", "trap internal")), "L7", "cleanupExit");
  });
  test("L7 catch that leaves without catchRet", () => {
    expectRule(pre(swap(catching, "catchRet b3(%3)", "return %3")), "L7", "catchExit");
  });
  test("L7 exnValue in a normal block", () => {
    expectRule(pre(swap(catching, "b2(%2: exn): catch", "b2(%2: exn): cleanup")), "L7", "cleanupExit");
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = exnValue %0${sp}\n  return %0`)), "L7", "exnValueInNormal");
  });
  test("L7 entry block that is a handler", () => {
    expectRule(pre(one(`b0(%0: value): cleanup\n  resume %0`)), "L7", "entry");
  });
  test("L8 suspend inside a handler", () => {
    const text = fn(
      0,
      `b0(%0: value): normal
  invoke callee=runtime(fn=rt0) args=[%0, %0] normal=b1() unwind=b2
b1(%1: value): normal
  return %1
b2(%2: exn): cleanup
  suspend false, b3, b3
b3(): normal
  trap internal`,
      SIG_B,
      "coroutine(promise=layout0)",
    );
    expectRule(pre(text), "L8", "suspendInHandler");
  });
  test("L9 suspend outside a coroutine", () => {
    expectRule(pre(swap(coroutine, "coroutine(promise=layout0)", "plain")), "L9", "suspendOutsideCoroutine");
  });
  test("L10 tail call with a borrowed argument", () => {
    const text = one(`b0(%0: value): normal\n  tailCall callee=func(func=fn1) args=[%0]`);
    const generic = fn(1, `b0(%0: value): normal\n  return %0`, SIG_O, "jsEntry(entry=generic(direct=fn0))");
    expectRule(counted(text, generic), "L10", "ownedArgs");
  });
  test("L10 tail call to an entry that is not generic", () => {
    const text = one(`b0(%0: value): normal\n  %1 = retain %0${sp}\n  tailCall callee=func(func=fn1) args=[%1]`);
    expectRule(pre(text, fn(1, `b0(%0: value): normal\n  return %0`, SIG_O, "plain")), "L10", "notGenericCallee");
  });
  test("L10 tail call from a function that is not a JS entry", () => {
    const text = one(`b0(%0: value): normal\n  %1 = retain %0${sp}\n  tailCall callee=jsGeneric(closure=%0) args=[%1]`, SIG_B, "plain");
    expectRule(pre(text), "L10", "callerNotJsEntry");
  });
  test("L12 resume entry called outside a cold block", () => {
    const text = one(`b0(%0: value): normal\n  %1 = retain %0${sp}\n  %2 = int i32, 0${sp}\n  invoke callee=func(func=fn1) args=[%2, %1] normal=b1() unwind=none\nb1(%3: value): normal\n  return %3`);
    expectRule(pre(text, twin), "L12", "twinCaller");
  });
  test("L12 resume entry with a borrowed param", () => {
    expectRule(pre(fib, swap(twin, "(ty=value conv=owned)] ret", "(ty=value conv=borrowed)] ret")), "L12", "twinParams");
  });
  test("L13 consuming a borrowed value", () => {
    expectRule(counted(one(`b0(%0: value): normal\n  release %0${sp}\n  %1 = valueConst 10${sp}\n  return %1`)), "L13", "consumedNotOwned");
  });
  test("L13 owned value leaked at return", () => {
    expectRule(counted(one(`b0(%0: value): normal\n  %1 = retain %0${sp}\n  %2 = retain %0${sp}\n  return %1`)), "L13", "leakAtExit");
  });
  test("L13 leak on the exceptional exit of an invoke", () => {
    expectRule(counted(swap(boxed, "unwind=b2", "unwind=none")), "L13", "leakAtExit");
  });
  test("L13 predecessors disagree at a join", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest %0, int32${sp}
  %2 = retain %0${sp}
  branch %1, b1(), b2(), none
b1(): normal
  release %2${sp}
  jump b2()
b2(): normal
  %3 = valueConst 10${sp}
  return %3`);
    expectRule(counted(text), "L13", "joinMismatch");
  });
  test("L13 borrowed load used after a store may have freed it", () => {
    const text = one(`b0(%0: value): normal
  %1 = loadShape %0${sp}
  %2 = retain %0${sp}
  %3 = alloc layout0, %1${sp}
  initField %3, layout0, 0, %2${sp}
  %4 = loadField %3, layout0, 0${sp}
  %5 = valueConst 10${sp}
  storeField %3, layout0, 0, %5${sp}
  %6 = retain %4${sp}
  release %3${sp}
  return %6`);
    assert.deepStrictEqual(pre(text), []);
    expectRule(counted(text), "L13", "retainInvalid");
  });
  test("L13 borrow used after the call that may free it", () => {
    const text = one(`b0(%0: value): normal
  %1 = loadShape %0${sp}
  %2 = retain %0${sp}
  %3 = alloc layout0, %1${sp}
  initField %3, layout0, 0, %2${sp}
  %4 = loadField %3, layout0, 0${sp}
  invoke callee=runtime(fn=rt0) args=[%0, %0] normal=b1() unwind=none
b1(%5: value): normal
  invoke callee=runtime(fn=rt0) args=[%4, %5] normal=b2() unwind=none
b2(%6: value): normal
  release %5${sp}
  release %3${sp}
  return %6`);
    expectRule(counted(text), "L13", "borrowInvalid");
  });
  test("L4 invoke of a runtime function that cannot throw or call JS", () => {
    const text = one(`b0(%0: value): normal\n  invoke callee=runtime(fn=rt1) args=[] normal=b1() unwind=none\nb1(): normal\n  %1 = retain %0${sp}\n  return %1`);
    expectRule(pre(text), "L4", "callForm");
  });
  test("L13 an intrinsic argument at an owned-marked param is consumed, at an unmarked one borrowed (RA2)", () => {
    const row = (owned: boolean): IntrinsicDef => ({
      id: intrinsicId(0),
      name: "x",
      params: [owned ? { k: "owned", of: { k: "js" } } : { k: "js" }],
      result: { k: "machine", m: "i32" },
      effects: { throws: false, callsJs: false, allocates: false, reads: false, writes: false },
      lower: { k: "llvm", name: "x" },
    });
    const l13 = (body: string, owned: boolean) =>
      verifyLirCountedModule(parseLir(lir(one(body))).module, lctx([row(owned)]))
        .filter((d) => d.rule === "L13")
        .map((d) => d.why);
    const retained = `b0(%0: value): normal\n  %1 = retain %0${sp}\n  %2 = intrinsic intr0 args=[%1]${sp}\n  %3 = valueConst 10${sp}\n  %4 = retain %3${sp}\n  return %4`;
    const passed = `b0(%0: value): normal\n  %1 = intrinsic intr0 args=[%0]${sp}\n  %2 = valueConst 10${sp}\n  %3 = retain %2${sp}\n  return %3`;
    assert.deepStrictEqual(l13(retained, true), []);
    assert.deepStrictEqual(l13(retained, false), ["leakAtExit"]);
    assert.deepStrictEqual(l13(passed, false), []);
    assert.deepStrictEqual(l13(passed, true), ["consumedNotOwned"]);
  });
  test("L4 an intrinsic op whose row may call JS is rejected (EX1)", () => {
    const row = (callsJs: boolean): IntrinsicDef => ({
      id: intrinsicId(0),
      name: "x",
      params: [],
      result: { k: "machine", m: "i32" },
      effects: { throws: false, callsJs, allocates: false, reads: false, writes: false },
      lower: { k: "llvm", name: "x" },
    });
    const text = one(`b0(%0: value): normal\n  %1 = intrinsic intr0 args=[]${sp}\n  return %0`);
    const diags = (callsJs: boolean) => verifyLirModule(parseLir(lir(text)).module, lctx([row(callsJs)]));
    expectRule(diags(true), "L4", "badRef");
    assert.ok(!diags(false).some((d) => d.rule === "L4"));
  });
  test("L3a a tuple type never has an RC or tuple element, wherever it appears (XR1)", () => {
    const where = (diags: readonly LirDiagnostic[]) =>
      diags.filter((d) => d.rule === "L3a" && d.why === "tupleElem").map((d) => (d.at.k === "module" ? d.at.table : d.at.where.k));
    const ext = (ret: string) =>
      `externals [(sym=(mangled="t") sig=(params=[] ret=(ty=${ret} conv=owned)) mayThrow=false mayCallJs=false allocates=false reads=false writes=false)]`;
    const call = one(`b0(%0: value): normal\n  %1 = callNT callee=external(sym=(mangled="t")) args=[]${sp}\n  return %0`);
    const check = (ret: string) => verifyLirModule(parseLir(swap(lir(call), "externals []", ext(ret))).module, lctx([]));
    assert.deepStrictEqual(where(check("tuple(elems=[i32, i1])")), []);
    assert.deepStrictEqual(where(check("tuple(elems=[i32, value])")), ["externals", "inst"]);
    const param = one(`b0(%0: value): normal\n  return %0\nb1(%1: tuple(elems=[ref(kinds=[object])])): normal\n  return %0`);
    assert.deepStrictEqual(where(pre(param)), ["join"]);
    const sig = one(`b0(%0: value, %1: tuple(elems=[value])): normal\n  return %0`, "sig=(params=[(ty=value conv=borrowed), (ty=tuple(elems=[value]) conv=borrowed)] ret=(ty=value conv=owned))");
    assert.ok(where(pre(sig)).includes("func"));
  });
  test("L4 callNT of a runtime function that may throw", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = callNT callee=runtime(fn=rt0) args=[%0, %0]${sp}\n  return %1`)), "L4", "callForm");
  });
  test("L4 an external that cannot throw or call JS is called with callNT, never invoke (EX1)", () => {
    const ext = (mayCallJs: boolean) =>
      `externals [(sym=(mangled="c0") sig=(params=[] ret=none) mayThrow=false mayCallJs=${mayCallJs} allocates=false reads=true writes=true)]`;
    const call = one(`b0(%0: value): normal\n  callNT callee=external(sym=(mangled="c0")) args=[]${sp}\n  return %0`);
    const inv = one(`b0(%0: value): normal\n  invoke callee=external(sym=(mangled="c0")) args=[] normal=b1() unwind=none\nb1(): normal\n  return %0`);
    const check = (text: string, mayCallJs: boolean) => verifyLirModule(parseLir(swap(lir(text), "externals []", ext(mayCallJs))).module, lctx([]));
    assert.deepStrictEqual(check(call, false), []);
    expectRule(check(inv, false), "L4", "callForm");
    assert.deepStrictEqual(check(inv, true), []);
    expectRule(check(call, true), "L4", "callForm");
  });
  test("L10 a generic entry tail-calls its own direct entry with borrowed parameters passed through (TC1, TC2)", () => {
    const direct = (id: number) => fn(id, `b0(%0: value): normal\n  %1 = retain %0${sp}\n  return %1`);
    const generic = (body: string, kind = "jsEntry(entry=generic(direct=fn0))") => fn(1, body, SIG_B, kind);
    const own = generic(`b0(%0: value): normal\n  tailCall callee=func(func=fn0) args=[%0]`);
    assert.deepStrictEqual(pre(direct(0), own), []);
    assert.deepStrictEqual(counted(direct(0), own), []);
    expectRule(pre(direct(0), generic(`b0(%0: value): normal\n  %1 = valueConst 10${sp}\n  tailCall callee=func(func=fn0) args=[%1]`)), "L10", "borrowedNotPassedThrough");
    expectRule(pre(direct(0), generic(`b0(%0: value): normal\n  tailCall callee=func(func=fn2) args=[%0]`), direct(2)), "L10", "notGenericCallee");
    expectRule(pre(direct(0), generic(`b0(%0: value): normal\n  %1 = retain %0${sp}\n  return %1`, "jsEntry(entry=generic(direct=fn1))")), "L10", "badDirect");
  });
  test("L11 raw memory access outside an intrinsic-using module", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = loadShape %0${sp}\n  %2 = loadRaw %1, 0 ty=i64${sp}\n  %3 = retain %0${sp}\n  return %3`)), "L11", "notIntrinsicModule");
  });
  test("L14 float constant with a non-canonical NaN", () => {
    const m = parseLir(lir(one(`b0(%0: value): normal\n  %1 = float f64, NaN${sp}\n  %2 = retain %0${sp}\n  return %2`))).module;
    assert.deepStrictEqual(verifyLirModule(m, lctx([])), []);
    const f = m.funcs[0]!;
    const blk = f.graph.blocks[0]!;
    const bad = { ...f, graph: { blocks: [{ ...blk, insts: [{ ...blk.insts[0]!, op: { op: "float" as const, bits: 64 as const, raw: 0x7ff8_0000_0000_0001n } }, blk.insts[1]!] }] } };
    expectRule(verifyLirModule({ ...m, funcs: [bad] }, lctx([])), "L14", "nanNotCanonical");
  });
  test("L15 RC value produced by an op that is not a reference producer", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest %0, int32${sp}
  %2 = retain %0${sp}
  %3 = retain %0${sp}
  %4 = select %1, %2, %3${sp}
  release %3${sp}
  return %2`);
    expectRule(pre(text), "L15", "rcProducer");
  });
  test("L16 reference stored with storeRaw", () => {
    const text = one(`b0(%0: value): normal\n  %1 = loadShape %0${sp}\n  storeRaw %1, 0, %0${sp}\n  %2 = retain %0${sp}\n  return %2`);
    expectRule(pre(text), "L16", "storeRawRc");
  });
  test("L13 returning a boxed immediate without a retain (D131)", () => {
    expectRule(counted(fib, twin), "L13", "consumedNotOwned");
  });
  test("L12 twin params differ from the union of its resume points", () => {
    const wrong = fn(1, `b0(%0: i32, %1: value, %2: value): normal\n  return %1`, "sig=(params=[(ty=i32 conv=owned), (ty=value conv=owned), (ty=value conv=owned)] ret=(ty=value conv=owned))", "twin(of=fn0)");
    expectRule(pre(fib, wrong), "L12", "twinParams");
  });
  test("L12 twin called with a resume id that has no resume point", () => {
    expectRule(pre(swap(fib, "%5 = int i32, 0", "%5 = int i32, 7"), twin), "L12", "twinResume");
  });
  test("L12 unused twin slot not filled with undefined", () => {
    const sigs = "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)]), (func=fn0 resume=r1 live=[])]";
    const text = swap(header, "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)])]", sigs) + swap(fib, "%5 = int i32, 0", "%5 = int i32, 1") + twin;
    expectRule(verifyLirModule(parseLir(text).module, lctx([])), "L12", "twinUnusedSlot");
    const filled = swap(text, `  %4 = retain %0${sp}`, `  %4 = valueConst 10${sp}`);
    assert.deepStrictEqual(
      verifyLirModule(parseLir(filled).module, lctx([])).filter((d) => d.rule === "L12"),
      [],
    );
  });
  test("L12 resume points out of order: reported once, at the module", () => {
    const sigs = "resumePoints [(func=fn0 resume=r1 live=[]), (func=fn0 resume=r0 live=[(v=%0 ty=value)])]";
    const text = swap(header, "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)])]", sigs) + fib + twin;
    const diags = verifyLirModule(parseLir(text).module, lctx([])).filter((d) => d.why === "resumeSigOrder");
    assert.deepStrictEqual(diags, [{ rule: "L12", why: "resumeSigOrder", at: { k: "module", table: "resumePoints", index: 1 }, values: [] }]);
    assert.deepStrictEqual(verifyLirCountedModule(parseLir(text).module, lctx([])).filter((d) => d.why === "resumeSigOrder").length, 1);
  });
  test("L12 resume table checked in a module with no functions", () => {
    const sigs = "resumePoints [(func=fn0 resume=r1 live=[]), (func=fn0 resume=r0 live=[])]";
    const m = parseLir(swap(header, "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)])]", sigs)).module;
    assert.deepStrictEqual(m.funcs.length, 0);
    assert.deepStrictEqual(verifyLirModule(m, lctx([])).map((d) => d.why), ["resumeSigOrder"]);
    assert.deepStrictEqual(verifyLirModule(parseLir(header).module, lctx([])), []);
  });
  test("L12 one value given two types in the resume table: reported once, at the module", () => {
    const sigs = "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)]), (func=fn0 resume=r1 live=[(v=%0 ty=raw)])]";
    const text = swap(header, "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)])]", sigs) + fib + twin;
    const diags = verifyLirModule(parseLir(text).module, lctx([])).filter((d) => d.why === "resumeSigConflict");
    assert.deepStrictEqual(diags, [{ rule: "L12", why: "resumeSigConflict", at: { k: "module", table: "resumePoints", index: 1 }, values: [0] }]);
  });
  test("L12 a resume-table conflict does not hide independent twin errors", () => {
    const sigs = "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)]), (func=fn0 resume=r1 live=[(v=%0 ty=raw)])]";
    const borrowedTwin = swap(twin, "(ty=value conv=owned)] ret", "(ty=value conv=borrowed)] ret");
    const text = swap(header, "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)])]", sigs) + swap(fib, "%5 = int i32, 0", "%5 = int i32, 7") + borrowedTwin;
    const whys = verifyLirModule(parseLir(text).module, lctx([])).filter((d) => d.rule === "L12").map((d) => d.why);
    assert.ok(whys.includes("resumeSigConflict"));
    assert.ok(whys.includes("twinParams"));
    assert.ok(whys.includes("twinResume"));
  });
  test("L12 a valid resume id under a conflicting table skips only the union comparison", () => {
    const sigs =
      "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)]), (func=fn0 resume=r1 live=[(v=%0 ty=raw)]), (func=fn0 resume=r2 live=[])]";
    const text = swap(header, "resumePoints [(func=fn0 resume=r0 live=[(v=%0 ty=value)])]", sigs) + swap(fib, "%5 = int i32, 0", "%5 = int i32, 2") + twin;
    const whys = verifyLirModule(parseLir(text).module, lctx([])).filter((d) => d.rule === "L12").map((d) => d.why);
    assert.ok(whys.includes("resumeSigConflict"));
    assert.ok(!whys.includes("twinUnusedSlot"));
    assert.ok(!whys.includes("twinResume"));
    const consistent = swap(text, "(func=fn0 resume=r1 live=[(v=%0 ty=raw)])", "(func=fn0 resume=r1 live=[(v=%0 ty=value)])");
    assert.ok(verifyLirModule(parseLir(consistent).module, lctx([])).some((d) => d.why === "twinUnusedSlot"));
  });
  test("L5 unboxRef with kinds that no kindTest proved", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest %0, cell${sp}
  branch %1, b1(), b2(), none
b1(): normal
  %2 = unboxRef %0 kinds=[box]${sp}
  %3 = retain %0${sp}
  return %3
b2(): normal
  %4 = retain %0${sp}
  return %4`);
    expectRule(pre(text), "L5", "kindUnproven");
  });
  test("L5 kindTest proves the kinds of a later unboxRef", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest %0, cell${sp}
  branch %1, b1(), b3(), none
b1(): normal
  %2 = unboxRef %0 kinds=[${CELLS}]${sp}
  %3 = kindTest %2 kinds=[box]${sp}
  branch %3, b2(), b3(), none
b2(): normal
  %4 = unboxRef %0 kinds=[box]${sp}
  jump b3()
b3(): normal
  %5 = retain %0${sp}
  return %5`);
    assert.deepStrictEqual(pre(text), []);
  });
  test("L7 catchRet outside a catch block", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  catchRet b1()\nb1(): normal\n  %1 = retain %0${sp}\n  return %1`)), "L7", "catchRetOutside");
  });
  test("L7 resume outside a cleanup block", () => {
    expectRule(pre(swap(catching, "catchRet b3(%3)", "resume %2")), "L7", "resumeOutside");
  });
  test("L8 tail call inside a handler", () => {
    const text = fn(
      0,
      `b0(%0: value): normal
  invoke callee=runtime(fn=rt0) args=[%0, %0] normal=b1() unwind=b2
b1(%1: value): normal
  return %1
b2(%2: exn): cleanup
  jump b3(%2)
b3(%3: exn): cleanup
  tailCall callee=jsGeneric(closure=%0) args=[]`,
    );
    expectRule(pre(text), "L8", "tailCallInHandler");
  });
  test("L11 raw conversion outside an intrinsic-using module", () => {
    expectRule(pre(one(`b0(%0: value): normal\n  %1 = loadShape %0${sp}\n  %2 = conv ptrToInt, %1 to=i64${sp}\n  %3 = retain %0${sp}\n  return %3`)), "L11", "notIntrinsicModule");
  });
  test("L4 generic call through a closure that is not a ref", () => {
    const text = one(`b0(%0: value): normal
  %1 = int i32, 0${sp}
  invoke callee=jsGeneric(closure=%0) args=[%0, %0, %1, %0, %0, %0, %0, %0] normal=b1() unwind=none
b1(%2: value): normal
  return %2`);
    expectRule(pre(text), "L4", "operandType");
  });
  test("L13 load borrow invalidated inside a loop is caught without iteration", () => {
    const text = one(`b0(%0: value): normal
  %1 = loadShape %0${sp}
  %2 = retain %0${sp}
  %3 = alloc layout0, %1${sp}
  initField %3, layout0, 0, %2${sp}
  %4 = loadField %3, layout0, 0${sp}
  jump b1()
b1(): normal
  %5 = retain %4${sp}
  release %5${sp}
  %6 = valueConst 10${sp}
  storeField %3, layout0, 0, %6${sp}
  %7 = tagTest %0, int32${sp}
  branch %7, b1(), b2(), none
b2(): normal
  release %3${sp}
  %8 = retain %0${sp}
  return %8`);
    expectRule(counted(text), "L13", "borrowInvalid");
  });
  test("L4 a select of references is a type error (D155)", () => {
    const text = one(`b0(%0: value): normal
  %1 = tagTest %0, int32${sp}
  %2 = select %1, %0, %0${sp}
  %3 = retain %0${sp}
  return %3`);
    expectRule(pre(text), "L4", "operandType");
  });
  test("L13 a loadRaw reference is a borrow invalidated by stores", () => {
    const text = one(`b0(%0: value): normal
  %1 = loadShape %0${sp}
  %2 = loadRaw %1, 0 ty=value${sp}
  %3 = retain %2${sp}
  release %3${sp}
  storeRaw %1, 8, %1${sp}
  %4 = retain %2${sp}
  return %4`);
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
      effects: { throws: false, callsJs: false, allocates: false, reads: false, writes: false },
      lower: { k: "llvm" as const, name: "x" },
    };
    const text = one(`b0(%0: value): normal
  %1 = intrinsic intr0 args=[]${sp}
  %2 = boxRef %1${sp}
  return %2`);
    expectRule(verifyLirCountedModule(parseLir(lir(text)).module, lctx([intr])), "L13", "consumedNotOwned");
  });
  test("L4 select needs an i1 condition and operands of one type", () => {
    const ok = one(`b0(%0: value): normal
  %1 = int i1, 1${sp}
  %2 = int i32, 1${sp}
  %3 = int i32, 2${sp}
  %4 = select %1, %2, %3${sp}
  %5 = retain %0${sp}
  return %5`);
    assert.deepStrictEqual(pre(ok), []);
    expectRule(pre(swap(ok, "%4 = select %1", "%4 = select %2")), "L4", "operandType");
    expectRule(pre(swap(ok, "%3 = int i32, 2", "%3 = int i64, 2")), "L4", "operandType");
  });
  test("L13 an alias of a load invalidated inside a loop is caught too", () => {
    const loop = (use: string): string =>
      one(`b0(%0: value): normal
  %1 = loadShape %0${sp}
  %2 = retain %0${sp}
  %3 = alloc layout0, %1${sp}
  initField %3, layout0, 0, %2${sp}
  %4 = loadField %3, layout0, 0${sp}
  %5 = tagTest %4, cell${sp}
  branch %5, b1(), b3(), none
b1(): normal
  %6 = unboxRef %4 kinds=[${CELLS}]${sp}
  jump b2()
b2(): normal
  ${use}
  %8 = alloc layout0, %1${sp}
  release %8${sp}
  %9 = tagTest %0, int32${sp}
  branch %9, b2(), b3(), none
b3(): normal
  release %3${sp}
  %10 = retain %0${sp}
  return %10`);
    const viaLoad = counted(loop(`%7 = retain %4${sp}\n  release %7${sp}`));
    expectRule(viaLoad, "L13", "borrowInvalid");
    const viaAlias = counted(loop(`%7 = kindTest %6 kinds=[box]${sp}`));
    expectRule(viaAlias, "L13", "borrowInvalid");
  });
  test("L4 an intrinsic with a reference result is a type error (D155)", () => {
    const def = (result: IntrinsicDef["result"]): IntrinsicDef => ({
      id: 0 as IntrinsicDef["id"],
      name: "x",
      params: [],
      result,
      effects: { throws: false, callsJs: false, allocates: false, reads: false, writes: false },
      lower: { k: "llvm", name: "x" },
    });
    const text = one(`b0(%0: value): normal\n  %1 = intrinsic intr0 args=[]${sp}\n  %2 = retain %0${sp}\n  return %2`);
    const m = parseLir(lir(text)).module;
    expectRule(verifyLirModule(m, lctx([def({ k: "js" })])), "L4", "rcResult");
    expectRule(verifyLirModule(m, lctx([def({ k: "ref", kinds: ["box"] })])), "L4", "rcResult");
    assert.ok(!verifyLirModule(m, lctx([def({ k: "machine", m: "i64" })])).some((d) => d.why === "rcResult"));
  });
  test("L11 a conv to or from raw is raw arithmetic, allowed only in intrinsic-using modules (D162)", () => {
    const toRaw = one(`b0(%0: value): normal\n  %1 = int i64, 16${sp}\n  %2 = conv intToPtr, %1 to=raw${sp}\n  %3 = retain %0${sp}\n  return %3`);
    const fromRaw = one(`b0(%0: value): normal\n  %1 = loadShape %0${sp}\n  %2 = conv ptrToInt, %1 to=i64${sp}\n  %3 = retain %0${sp}\n  return %3`);
    const intToInt = one(`b0(%0: value): normal\n  %1 = int i32, 16${sp}\n  %2 = conv zext, %1 to=i64${sp}\n  %3 = retain %0${sp}\n  return %3`);
    expectRule(pre(toRaw), "L11", "notIntrinsicModule");
    expectRule(pre(fromRaw), "L11", "notIntrinsicModule");
    assert.deepStrictEqual(pre(intToInt), []);
    const intrinsicModule = (text: string) =>
      verifyLirModule(parseLir(swap(lir(text), "importsIntrinsics=false", "importsIntrinsics=true")).module, lctx([]));
    assert.deepStrictEqual(intrinsicModule(toRaw), []);
    assert.deepStrictEqual(intrinsicModule(fromRaw), []);
  });
  test("L4 bitcast never takes or makes raw; ptrToInt and intToPtr are 64-bit (D196)", () => {
    const intrinsicModule = (text: string) =>
      verifyLirModule(parseLir(swap(lir(text), "importsIntrinsics=false", "importsIntrinsics=true")).module, lctx([]));
    const conv = (body: string, next: number) =>
      one(`b0(%0: value): normal\n  %1 = loadShape %0${sp}\n${body}\n  %${next} = retain %0${sp}\n  return %${next}`);
    expectRule(intrinsicModule(conv(`  %2 = conv bitcast, %1 to=i64${sp}`, 3)), "L4", "operandType");
    expectRule(intrinsicModule(conv(`  %2 = int i64, 8${sp}\n  %3 = conv bitcast, %2 to=raw${sp}`, 4)), "L4", "badRef");
    expectRule(intrinsicModule(conv(`  %2 = conv ptrToInt, %1 to=i32${sp}`, 3)), "L4", "badRef");
    expectRule(intrinsicModule(conv(`  %2 = int i32, 8${sp}\n  %3 = conv intToPtr, %2 to=raw${sp}`, 4)), "L4", "operandType");
    assert.deepStrictEqual(intrinsicModule(conv(`  %2 = conv ptrToInt, %1 to=i64${sp}\n  %3 = conv intToPtr, %2 to=raw${sp}`, 4)), []);
  });
  test("L4 integer constants and switch cases fit their width: i1 is 0 or 1, i8 and up are signed (D166, D197)", () => {
    const k = (bits: number, v: string) => one(`b0(%0: value): normal\n  %1 = int i${bits}, ${v}${sp}\n  %2 = retain %0${sp}\n  return %2`);
    const cases: readonly (readonly [number, readonly string[], readonly string[]])[] = [
      [1, ["0", "1"], ["2", "-1"]],
      [8, ["-128", "127"], ["128", "255", "-129", "300"]],
      [16, ["-32768", "32767"], ["32768", "65535", "-32769"]],
      [32, ["-2147483648", "2147483647"], ["2147483648", "4294967295", "-2147483649"]],
      [64, ["-9223372036854775808", "9223372036854775807"], ["9223372036854775808", "18446744073709551615", "-9223372036854775809"]],
    ];
    for (const [bits, good, bad] of cases) {
      for (const v of good) assert.deepStrictEqual(pre(k(bits, v)), [], `i${bits} ${v}`);
      for (const v of bad) expectRule(pre(k(bits, v)), "L4", "constRange");
    }
    const sw = (bits: number, c: string) =>
      one(`b0(%0: value): normal
  %1 = int i${bits}, 1${sp}
  switchInt %1 cases=[(v=${c} edge=b1())] dflt=b1()
b1(): normal
  %2 = retain %0${sp}
  return %2`);
    assert.deepStrictEqual(pre(sw(1, "0")), []);
    expectRule(pre(sw(1, "2")), "L4", "constRange");
    assert.deepStrictEqual(pre(sw(8, "-128")), []);
    expectRule(pre(sw(8, "255")), "L4", "constRange");
    expectRule(pre(sw(32, "4294967295")), "L4", "constRange");
  });
  test("loadRawOwned and storeRawOwned: intrinsic code only, RC-typed, owned in the balance check (D199)", () => {
    const im = (text: string, check = verifyLirCountedModule) =>
      check(parseLir(swap(lir(text), "importsIntrinsics=false", "importsIntrinsics=true")).module, lctx([]));
    const roundTrip = one(`b0(%0: value): normal
  %1 = loadShape %0${sp}
  %2 = loadRawOwned %1, 0 ty=value${sp}
  storeRawOwned %1, 8, %2${sp}
  %3 = retain %0${sp}
  return %3`);
    assert.deepStrictEqual(im(roundTrip), []);
    expectRule(pre(roundTrip), "L11", "notIntrinsicModule");
    expectRule(im(swap(roundTrip, `  storeRawOwned %1, 8, %2${sp}\n`, "")), "L13", "leakAtExit");
    expectRule(im(swap(roundTrip, `  storeRawOwned %1, 8, %2${sp}\n`, `  storeRawOwned %1, 8, %0${sp}\n  release %2${sp}\n`)), "L13", "consumedNotOwned");
    expectRule(im(swap(roundTrip, "loadRawOwned %1, 0 ty=value", "loadRawOwned %1, 0 ty=i64"), verifyLirModule), "L4", "badRef");
    const intVal = one(`b0(%0: value): normal
  %1 = loadShape %0${sp}
  %2 = int i64, 1${sp}
  storeRawOwned %1, 8, %2${sp}
  %3 = retain %0${sp}
  return %3`);
    expectRule(im(intVal, verifyLirModule), "L4", "operandType");
  });
  test("L4 a never intrinsic has no result and ends its block before trap (D201)", () => {
    const never: IntrinsicDef = {
      id: 0 as IntrinsicDef["id"],
      name: "abort",
      params: [],
      result: { k: "never" },
      effects: { throws: false, callsJs: false, allocates: false, reads: false, writes: false },
      lower: { k: "llvm", name: "x" },
    };
    const im = (text: string) => verifyLirModule(parseLir(swap(lir(text), "importsIntrinsics=false", "importsIntrinsics=true")).module, lctx([never]));
    const ok = one(`b0(%0: value): normal\n  intrinsic intr0 args=[]${sp}\n  trap internal`);
    assert.deepStrictEqual(im(ok), []);
    expectRule(im(swap(ok, "  intrinsic intr0", "  %1 = intrinsic intr0")), "L4", "resultPresence");
    expectRule(im(swap(ok, "  trap internal", `  %1 = retain %0${sp}\n  return %1`)), "L4", "neverFollow");
  });
  test("L17 the static-cell table is checked once per module (D150)", () => {
    const cells = (table: string) => verifyLirModule(parseLir(swap(header, "staticCells []", `staticCells [${table}]`)).module, lctx([]));
    assert.deepStrictEqual(cells('string(s=s"f"), templateObject(cooked=[string(cell=static0), undefined] raw=[static0])'), []);
    assert.throws(() => cells('string(s=s"f"), templateObject(cooked=[immediate(raw=6)] raw=[])'), ParseError);
    const only = (table: string) => cells(table).map((d) => [d.rule, d.why, d.at.k === "module" ? d.at.index : -1]);
    assert.deepStrictEqual(only('shape(shape=shape0), templateObject(cooked=[string(cell=static0)] raw=[])'), [["L17", "badRef", 0], ["L17", "notString", 1]]);
    assert.deepStrictEqual(only('string(s=s"f"), string(s=s"f")'), [["L17", "duplicateString", 1]]);
    assert.deepStrictEqual(only("shape(shape=shape3)"), [["L17", "badRef", 0]]);
    assert.deepStrictEqual(only('string(s=s"f"), templateObject(cooked=[string(cell=static5)] raw=[])'), [["L17", "badRef", 1]]);
    const outOfTable = parseLir(swap(header, "staticCells []", 'staticCells [string(s=s"f")]')).module;
    const badString = { ...outOfTable, staticCells: [{ k: "string" as const, s: stringId(4) }] };
    assert.deepStrictEqual(
      verifyLirModule(badString, lctx([])).map((d) => [d.rule, d.why, d.at.k === "module" ? d.at.table : ""]),
      [["L18", "badString", "staticCells"]],
    );
    assert.deepStrictEqual(only("templateObject(cooked=[] raw=[static1]), templateObject(cooked=[] raw=[])"), [["L17", "notString", 0]]);
    const withShape = (table: string) =>
      verifyLirModule(parseLir(
          swap(
            swap(header, "staticCells []", `staticCells [${table}]`),
            "shapes []",
            "shapes [(id=shape0 kind=object proto=null props=[] inlineSlots=0 extensible=true dictionary=false acyclic=false trace=(words=[] tail=none) origin=builtin(name=s\"f\"))]",
          ),
        ).module, lctx([])).map((d) => [d.rule, d.why]);
    assert.deepStrictEqual(withShape("function(shape=shape0 runs=rt0 slots=[immediate(raw=10)])"), []);
    assert.deepStrictEqual(withShape("function(shape=shape0 runs=rt9 slots=[])"), [["L17", "badRef"]]);
    const D = 1n << 49n;
    const valid = [0x2n, 0x6n, 0x7n, 0xan, 0xfffe_0000_0000_0005n, 0xfffe_0000_ffff_ffffn, 0x3ff0_0000_0000_0000n + D, 0x7ff8_0000_0000_0000n + D, D];
    const invalid = [0x0n, 0x4n, 4096n, 0xfff2_0000_0000_0001n, 0xfffd_ffff_ffff_ffffn, 0xfffe_0001_0000_0000n, 0xffff_ffff_ffff_ffffn, 0x7ff8_0000_0000_0001n + D, 0x7ff0_0000_0000_0001n + D];
    for (const raw of valid) assert.deepStrictEqual(withShape(`object(shape=shape0 slots=[immediate(raw=${raw})])`), [], `valid ${raw.toString(16)}`);
    for (const raw of invalid)
      assert.deepStrictEqual(withShape(`object(shape=shape0 slots=[immediate(raw=${raw})])`), [["L17", "notImmediate"]], `invalid ${raw.toString(16)}`);
    assert.deepStrictEqual(withShape("array(shape=shape0 elems=[cell(cell=static4)])"), [["L17", "badRef"]]);
    assert.deepStrictEqual(withShape("array(shape=shape0 elems=[immediate(raw=0), immediate(raw=10), immediate(raw=0)])"), []);
    assert.deepStrictEqual(withShape("object(shape=shape0 slots=[immediate(raw=0)])"), [["L17", "notImmediate"]]);
    assert.deepStrictEqual(withShape("function(shape=shape0 runs=rt0 slots=[immediate(raw=0)])"), [["L17", "notImmediate"]]);
    assert.deepStrictEqual(withShape("array(shape=shape0 elems=[immediate(raw=4)])"), [["L17", "notImmediate"]]);
  });
  test("L4 a staticCell op names an existing entry (D150)", () => {
    const text = one(`b0(%0: value): normal\n  %1 = staticCell static0${sp}\n  %2 = retain %1${sp}\n  return %2`);
    const m = (table: string) => parseLir(swap(lir(text), "staticCells []", `staticCells [${table}]`)).module;
    assert.deepStrictEqual(verifyLirModule(m('string(s=s"f")'), lctx([])), []);
    expectRule(verifyLirModule(parseLir(lir(text)).module, lctx([])), "L4", "badRef");
  });
  test("L18 every StringId in the LIR tables is in the string table (D128)", () => {
    const base = parseLir(lir(one(`b0(%0: value): normal\n  %1 = retain %0${sp}\n  return %1`))).module;
    const bad = stringId(9);
    const tables = (m: typeof base) => verifyLirModule(m, lctx([])).filter((d) => d.rule === "L18").map((d) => (d.at.k === "module" ? d.at.table : ""));
    assert.deepStrictEqual(tables(base), []);
    const file = base.files[0]!;
    assert.deepStrictEqual(tables({ ...base, files: [{ ...file, path: bad }] }), ["files"]);
    assert.deepStrictEqual(tables({ ...base, files: [{ ...file, package: bad }] }), ["files"]);
    assert.deepStrictEqual(tables({ ...base, files: [{ ...file, version: bad }] }), ["files"]);
    assert.deepStrictEqual(tables({ ...base, runtimeFns: [{ ...base.runtimeFns[0]!, name: bad }] }), ["runtimeFns"]);
    const shape = {
      id: shapeId(0),
      kind: "object" as const,
      proto: { k: "builtin" as const, name: stringId(0) },
      props: [],
      inlineSlots: 0,
      extensible: true,
      dictionary: false,
      acyclic: false,
      trace: { words: [], tail: "none" as const },
      origin: { k: "builtin" as const, name: stringId(0) },
    };
    assert.deepStrictEqual(tables({ ...base, shapes: [shape] }), []);
    assert.deepStrictEqual(tables({ ...base, shapes: [{ ...shape, proto: { k: "builtin", name: bad } }] }), ["shapes"]);
    assert.deepStrictEqual(tables({ ...base, shapes: [{ ...shape, origin: { k: "builtin", name: bad } }] }), ["shapes"]);
    const prop = { key: { k: "string" as const, s: bad }, slot: 0, attrs: { writable: true, enumerable: true, configurable: true, accessor: false } };
    assert.deepStrictEqual(tables({ ...base, shapes: [{ ...shape, props: [prop] }] }), ["shapes"]);
    const ic = { id: icSiteId(0), access: "get" as const, key: { k: "string" as const, s: bad }, capacity: 4 as const, span: { file: fileId(0), start: 0, end: 1 } };
    assert.deepStrictEqual(tables({ ...base, icSites: [ic] }), ["icSites"]);
  });
});
