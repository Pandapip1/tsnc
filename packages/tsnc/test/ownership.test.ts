/*
How Perceus insertion (section 10.3) can break, and what this file checks:
- an owned value leaked on some path, released twice, or released before a later use (each case must pass L13);
- a borrowed value (borrowed parameter, constant, box result, static cell, load) consumed without a retain;
- predecessors that disagree at a join, on loop back edges and critical edges in particular;
- an unwind edge or an exceptional exit that does not release what the function owns there;
- a load used after an instruction that may free it, in its own block or in a later one;
- a tail call whose owned arguments are not owned, or that leaves something owned behind (L10, D239);
- an owned value passed to a call both owned and borrowed, freed by the callee while still borrowed;
- drop-reuse pairing a release with an allocation of another layout, or a cell whose layout is not proven
  (reuse across blocks is question PC1; only same-block reuse is built and tested).
Each case is hand-written LIR-pre that passes verifyLir; the pass's output must pass every L rule, L13 included.
*/
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseLir, printLir, verifyLirCountedModule, verifyLirModule } from "../src/ir/index.js";
import type { IntrinsicDef, IntrinsicId, LModule, LOp, LTerm, VerifyContext } from "../src/ir/index.js";
import { perceusModule } from "../src/ownership/index.js";

const ctx: VerifyContext = { strings: ["f"], intrinsics: [] };
const B = "(ty=value conv=borrowed)";
const O = "(ty=value conv=owned)";
const RET = "ret=(ty=value conv=owned)";
const JS = "mayThrow=true mayCallJs=true allocates=true reads=true writes=true";
const PURE = "mayThrow=false mayCallJs=false allocates=false reads=false writes=false";
const BOX = "(ty=ref(kinds=[box]) conv=owned)";
const CELLS =
  "object, array, function, boundFunction, proxy, arguments, stringFlat8, stringFlat16, stringRope, symbol, bigint, box, env, dynEnv, generator, asyncFunction, promise, iterRecord, forInIter, arrayBuffer, typedArray, regexp, code, shape";
const CLOSURE = `(ty=ref(kinds=[${CELLS}]) conv=owned)`;

const header = `lir
strings [s"f"]
files [(id=file0 path=s"f" importsIntrinsics=false package=s"f" version=s"f")]
shapes []
icSites []
layouts [
  (id=layout0 kind=box fields=[(ty=value offset=16)] tail=none),
  (id=layout1 kind=env fields=[(ty=value offset=16), (ty=value offset=24)] tail=none),
  (id=layout2 kind=env fields=[(ty=ref(kinds=[${CELLS}]) offset=16)] tail=none)
]
staticCells [string(s=s"f")]
runtimeFns [
  (id=rt0 name=s"f" sig=(params=[${B}, ${B}] ${RET}) ${JS}),
  (id=rt1 name=s"f" sig=(params=[${O}] ${RET}) ${JS}),
  (id=rt2 name=s"f" sig=(params=[${B}] ${RET}) ${PURE}),
  (id=rt3 name=s"f" sig=(params=[${O}, ${B}] ${RET}) ${JS})
]
externals []
resumePoints []
`;

const sp = " @0:0..1";
const SIG_B = `sig=(params=[${B}] ${RET})`;
const SIG_O = `sig=(params=[${O}] ${RET})`;
const SIG_OO = `sig=(params=[${O}, ${O}] ${RET})`;
const SIG_BOX = `sig=(params=[${BOX}] ${RET})`;
const SIG_DIRECT = `sig=(params=[${CLOSURE}, ${O}, ${B}, ${O}] ${RET})`;
const SIG_GENERIC = `sig=(params=[${CLOSURE}, ${O}, ${B}, (ty=i32 conv=borrowed), ${O}, ${O}, ${O}, ${O}, ${O}] ${RET})`;

const fn = (id: number, body: string, sig: string, kind = "jsEntry(entry=direct)"): string =>
  `\nfunc fn${id} name=(mangled="f${id}") linkage=internal ${sig} kind=${kind} span=@0:0..1 {\n${body}\n}\n`;

const intrinsicHeader = header.replace("importsIntrinsics=false", "importsIntrinsics=true");

const LOAD_RCWORD: IntrinsicDef = {
  id: 0 as IntrinsicId,
  name: "loadRcword",
  params: [{ k: "ref", kinds: ["box"] }],
  result: { k: "machine", m: "i64" },
  effects: { throws: false, callsJs: false, allocates: false, reads: true, writes: false },
  lower: { k: "llvm", name: "loadRcword" },
};
const CONSUME_BOX: IntrinsicDef = {
  id: 1 as IntrinsicId,
  name: "consumeBox",
  params: [{ k: "owned", of: { k: "ref", kinds: ["box"] } }],
  result: null,
  effects: { throws: false, callsJs: false, allocates: false, reads: false, writes: true },
  lower: { k: "llvm", name: "consumeBox" },
};
const intrinsicCtx: VerifyContext = { strings: ["f"], intrinsics: [LOAD_RCWORD, CONSUME_BOX] };

const countedIn = (head: string, c: VerifyContext, funcs: readonly string[]): LModule => {
  const pre = parseLir(head + funcs.join("")).module;
  assert.deepStrictEqual(verifyLirModule(pre, c), [], "the fixture is valid LIR-pre");
  const out = perceusModule(pre, c.intrinsics);
  assert.deepStrictEqual(verifyLirCountedModule(out, c), [], printLir(c.strings, out));
  return out;
};
const counted = (...funcs: string[]): LModule => countedIn(header, ctx, funcs);
const countedIntrinsic = (...funcs: string[]): LModule => countedIn(intrinsicHeader, intrinsicCtx, funcs);

const ops = (m: LModule, f = 0): readonly LOp[] => m.funcs[f]!.graph.blocks.flatMap((b) => b.insts.map((i) => i.op));
const terms = (m: LModule, f = 0): readonly LTerm[] => m.funcs[f]!.graph.blocks.map((b) => b.term);
const count = (m: LModule, op: LOp["op"], f = 0): number => ops(m, f).filter((o) => o.op === op).length;

describe("Perceus: straight-line code and early exits", () => {
  test("an unused owned parameter is released; a borrowed constant is retained before it is returned", () => {
    const m = counted(fn(0, `b0(%0: value): normal\n  %1 = valueConst 10${sp}\n  return %1`, SIG_O));
    assert.equal(count(m, "release"), 1);
    assert.equal(count(m, "retain"), 1);
  });
  test("a borrowed parameter returned is retained, never released", () => {
    const m = counted(fn(0, `b0(%0: value): normal\n  return %0`, SIG_B));
    assert.equal(count(m, "retain"), 1);
    assert.equal(count(m, "release"), 0);
  });
  test("an owned parameter returned twice over two paths moves on each, with no count change", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: value, %1: value): normal
  %2 = tagTest %0, int32${sp}
  branch %2, b1(), b2(), none
b1(): normal
  return %0
b2(): normal
  return %1`,
        SIG_OO,
      ),
    );
    assert.equal(count(m, "retain"), 0);
    assert.equal(count(m, "release"), 2);
  });
  test("an early return releases everything else the function owns on that path", () => {
    counted(
      fn(
        0,
        `b0(%0: value, %1: value): normal
  %2 = callNT callee=runtime(fn=rt2) args=[%0]${sp}
  %3 = tagTest %2, undefined${sp}
  branch %3, b1(), b2(), none
b1(): normal
  %4 = valueConst 10${sp}
  return %4
b2(): normal
  invoke callee=runtime(fn=rt0) args=[%1, %2] normal=b3() unwind=none
b3(%5: value): normal
  return %0`,
        SIG_OO,
      ),
    );
  });
  test("a static string cell passed to an owned parameter is retained (D150, D153)", () => {
    const m = counted(fn(0, `b0(%0: value): normal\n  %1 = staticCell static0${sp}\n  invoke callee=runtime(fn=rt1) args=[%1] normal=b1() unwind=none\nb1(%2: value): normal\n  return %2`, SIG_B));
    assert.equal(count(m, "retain"), 1);
  });
});

describe("Perceus: borrowed producers (D131, D150, D167, D204)", () => {
  test("a box result is a static borrow, retained before a consuming use (D131)", () => {
    const m = counted(fn(0, `b0(%0: value): normal\n  %1 = int i32, 7${sp}\n  %2 = boxInt32 %1${sp}\n  invoke callee=runtime(fn=rt1) args=[%2] normal=b1() unwind=none\nb1(%3: value): normal\n  return %3`, SIG_B));
    assert.equal(count(m, "retain"), 1);
    assert.equal(count(m, "release"), 0);
  });
  test("loadRawOwned gives an owned reference and storeRawOwned consumes one (D167)", () => {
    const m = countedIntrinsic(
      fn(
        0,
        `b0(%0: ref(kinds=[box])): normal
  %1 = loadShape %0${sp}
  %2 = loadRawOwned %1, 0 ty=value${sp}
  %3 = valueConst 10${sp}
  storeRawOwned %1, 8, %3${sp}
  storeRawOwned %1, 16, %2${sp}
  %4 = boxRef %0${sp}
  return %4`,
        SIG_BOX,
      ),
    );
    assert.equal(count(m, "retain"), 1);
    assert.equal(count(m, "release"), 0);
  });
  test("a header intrinsic borrows its ref operand, which is released after its last use (D204)", () => {
    const m = countedIntrinsic(fn(0, `b0(%0: ref(kinds=[box])): normal\n  %1 = intrinsic intr0 args=[%0]${sp}\n  %2 = valueConst 10${sp}\n  return %2`, SIG_BOX));
    assert.deepStrictEqual(
      ops(m).map((o) => o.op),
      ["intrinsic", "release", "valueConst", "retain"],
    );
  });
});

describe("Perceus: intrinsic arguments at owned-marked params (RA2)", () => {
  test("an owned value moves into an owned-marked intrinsic param; a borrowed one is retained first", () => {
    const BOX_B = "(ty=ref(kinds=[box]) conv=borrowed)";
    const moved = countedIntrinsic(fn(0, `b0(%0: ref(kinds=[box])): normal\n  intrinsic intr1 args=[%0]${sp}\n  %1 = valueConst 10${sp}\n  return %1`, SIG_BOX));
    assert.deepStrictEqual(ops(moved).map((o) => o.op), ["intrinsic", "valueConst", "retain"]);
    const retained = countedIntrinsic(fn(0, `b0(%0: ref(kinds=[box])): normal\n  intrinsic intr1 args=[%0]${sp}\n  %1 = valueConst 10${sp}\n  return %1`, `sig=(params=[${BOX_B}] ${RET})`));
    assert.deepStrictEqual(ops(retained).map((o) => o.op), ["retain", "intrinsic", "valueConst", "retain"]);
  });
});

describe("Perceus: joins, loops and block parameters", () => {
  test("a loop whose header joins the entry edge and a back edge, with an owned accumulator", () => {
    counted(
      fn(
        0,
        `b0(%0: value, %1: value): normal
  jump b1(%1)
b1(%2: value): normal
  %3 = callNT callee=runtime(fn=rt2) args=[%2]${sp}
  %4 = tagTest %3, undefined${sp}
  branch %4, b2(), b4(), none
b2(): normal
  invoke callee=runtime(fn=rt0) args=[%2, %0] normal=b3() unwind=none
b3(%5: value): normal
  jump b1(%5)
b4(): normal
  return %2`,
        SIG_OO,
      ),
    );
  });
  test("a value live into one successor and dead in another is dropped on the edge where it dies", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: value, %1: value): normal
  %2 = tagTest %0, int32${sp}
  branch %2, b1(), b2(), none
b1(): normal
  jump b3(%1)
b2(): normal
  jump b3(%0)
b3(%3: value): normal
  return %3`,
        SIG_OO,
      ),
    );
    assert.equal(count(m, "retain"), 0);
    assert.equal(count(m, "release"), 2);
  });
  test("a critical edge that must drop a value gets its own block", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: value, %1: value): normal
  %2 = tagTest %0, int32${sp}
  branch %2, b2(%1), b1(), none
b1(): normal
  jump b2(%0)
b2(%3: value): normal
  return %3`,
        SIG_OO,
      ),
    );
    assert.ok(m.funcs[0]!.graph.blocks.length > 3);
  });
  test("one value passed twice on one edge, and a borrowed constant as an edge argument, are retained", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: value): normal
  %1 = valueConst 10${sp}
  jump b1(%0, %0, %1)
b1(%2: value, %3: value, %4: value): normal
  invoke callee=runtime(fn=rt0) args=[%2, %3] normal=b2() unwind=none
b2(%5: value): normal
  return %5`,
        SIG_O,
      ),
    );
    assert.equal(count(m, "retain"), 2);
  });
  test("a switch with two cases to one block passes each edge its own arguments", () => {
    counted(
      fn(
        0,
        `b0(%0: value, %1: value): normal
  %2 = int i32, 0${sp}
  switchInt %2 cases=[(v=0 edge=b1(%0)), (v=1 edge=b1(%1))] dflt=b2()
b1(%3: value): normal
  return %3
b2(): normal
  return %1`,
        SIG_OO,
      ),
    );
  });
});

describe("Perceus: calls", () => {
  test("an invoke's normal edge into a join that must drop a value gets an edge block carrying the result", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: value, %1: value): normal
  %2 = tagTest %0, int32${sp}
  branch %2, b1(), b2(), none
b1(): normal
  invoke callee=runtime(fn=rt0) args=[%0, %1] normal=b3() unwind=none
b2(): normal
  jump b3(%0)
b3(%3: value): normal
  return %3`,
        SIG_OO,
      ),
    );
    const blocks = m.funcs[0]!.graph.blocks;
    assert.ok(blocks.slice(4).some((b) => b.extra.k === "normal" && b.join.length === 1 && b.term.t === "jump" && b.term.edge.to === 3 && b.term.edge.args[0] === b.join[0]!.id));
  });
  test("an owned argument still used after the call is retained; a borrowed argument at its last use is released after the call", () => {
    counted(
      fn(
        0,
        `b0(%0: value, %1: value): normal
  invoke callee=runtime(fn=rt1) args=[%0] normal=b1() unwind=none
b1(%2: value): normal
  invoke callee=runtime(fn=rt0) args=[%0, %1] normal=b2() unwind=none
b2(%3: value): normal
  return %2`,
        SIG_OO,
      ),
    );
  });
  test("a value passed both owned and borrowed to one call stays alive across it", () => {
    const m = counted(fn(0, `b0(%0: value): normal\n  invoke callee=runtime(fn=rt3) args=[%0, %0] normal=b1() unwind=none\nb1(%1: value): normal\n  return %1`, SIG_O));
    assert.equal(count(m, "retain"), 1);
  });
  test("a nounwind call that consumes nothing borrows its operand", () => {
    const m = counted(fn(0, `b0(%0: value): normal\n  %1 = callNT callee=runtime(fn=rt2) args=[%0]${sp}\n  return %1`, SIG_O));
    assert.equal(count(m, "retain"), 0);
    assert.equal(count(m, "release"), 1);
  });
});

describe("Perceus: tail calls (D97, D212, D239)", () => {
  test("a generic entry tail-calls its own direct entry: owned registers move, borrowed ones pass through, unused owned ones are released (TC3)", () => {
    const direct = fn(0, `b0(%0: ref(kinds=[${CELLS}]), %1: value, %2: value, %3: value): normal\n  return %3`, SIG_DIRECT);
    const generic = fn(
      1,
      `b0(%0: ref(kinds=[${CELLS}]), %1: value, %2: value, %3: i32, %4: value, %5: value, %6: value, %7: value, %8: value): normal
  tailCall callee=func(func=fn0) args=[%0, %1, %2, %4]`,
      SIG_GENERIC,
      "jsEntry(entry=generic(direct=fn0))",
    );
    const m = counted(direct, generic);
    const t = terms(m, 1).find((x) => x.t === "tailCall");
    assert.ok(t !== undefined, "the call stays a tail call");
    assert.equal(count(m, "retain", 1), 0);
    assert.equal(count(m, "release", 1), 4);
  });
  test("a tail call through the caller's owned closure moves it and consumes computed owned arguments, retaining borrowed ones (TC3a)", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: ref(kinds=[${CELLS}]), %1: value, %2: value, %3: i32, %4: value, %5: value, %6: value, %7: value, %8: value): normal
  %9 = valueConst 10${sp}
  %10 = callNT callee=runtime(fn=rt2) args=[%4]${sp}
  tailCall callee=jsGeneric(closure=%0) args=[%1, %2, %3, %10, %5, %6, %7, %9]`,
        SIG_GENERIC,
        "jsEntry(entry=generic(direct=fn1))",
      ),
      fn(1, `b0(%0: ref(kinds=[${CELLS}]), %1: value, %2: value, %3: value): normal\n  return %3`, SIG_DIRECT),
    );
    assert.ok(terms(m).some((x) => x.t === "tailCall"));
    assert.equal(count(m, "retain"), 1);
    assert.equal(count(m, "release"), 2);
  });
});

describe("Perceus: closures at generic calls (TC3a)", () => {
  test("a closure loaded from an environment is a borrow, retained before the jsGeneric invoke that consumes it", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: ref(kinds=[env])): normal
  %1 = loadField %0, layout2, 0${sp}
  %2 = valueConst 10${sp}
  %3 = int i32, 0${sp}
  invoke callee=jsGeneric(closure=%1) args=[%2, %2, %3, %2, %2, %2, %2, %2] normal=b1() unwind=none
b1(%4: value): normal
  return %4`,
        `sig=(params=[(ty=ref(kinds=[env]) conv=owned)] ${RET})`,
      ),
    );
    const inv = terms(m).find((t) => t.t === "invoke");
    assert.ok(inv?.t === "invoke" && inv.callee.k === "jsGeneric");
    const closure = inv.callee.closure;
    const insts = m.funcs[0]!.graph.blocks[0]!.insts;
    const load = insts.find((i) => i.op.op === "loadField")!.result;
    assert.ok(insts.some((i) => i.result === closure && i.op.op === "retain" && i.op.a === load));
  });
});

describe("Perceus: exceptions", () => {
  test("an invoke that may throw out of the function gets a cleanup releasing what is owned there", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: value, %1: value): normal
  invoke callee=runtime(fn=rt0) args=[%0, %0] normal=b1() unwind=none
b1(%2: value): normal
  invoke callee=runtime(fn=rt0) args=[%1, %2] normal=b2() unwind=none
b2(%3: value): normal
  return %3`,
        SIG_OO,
      ),
    );
    assert.ok(m.funcs[0]!.graph.blocks.some((b) => b.extra.k === "cleanup" && b.term.t === "resume"));
  });
  test("two invokes and a throw unwind to one catch block; each unwind edge releases what it owns", () => {
    counted(
      fn(
        0,
        `b0(%0: value, %1: value): normal
  invoke callee=runtime(fn=rt0) args=[%0, %0] normal=b1() unwind=b5
b1(%2: value): normal
  invoke callee=runtime(fn=rt0) args=[%1, %2] normal=b2() unwind=b5
b2(%3: value): normal
  %4 = tagTest %3, undefined${sp}
  branch %4, b3(), b4(), none
b3(): normal
  throw %3, b5
b4(): normal
  jump b6(%3)
b5(%5: exn): catch
  %6 = exnValue %5${sp}
  catchRet b6(%6)
b6(%7: value): normal
  invoke callee=runtime(fn=rt0) args=[%7, %0] normal=b7() unwind=none
b7(%8: value): normal
  return %8`,
        SIG_OO,
      ),
    );
  });
  test("a cleanup block jumps to a catch block that has two incoming edges; the handler jump needs no edge block", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: value, %1: value): normal
  invoke callee=runtime(fn=rt0) args=[%0, %0] normal=b1() unwind=b3
b1(%2: value): normal
  invoke callee=runtime(fn=rt0) args=[%1, %2] normal=b2() unwind=b4
b2(%3: value): normal
  return %3
b3(%4: exn): cleanup
  %5 = callNT callee=runtime(fn=rt2) args=[%1]${sp}
  jump b4(%4)
b4(%6: exn): catch
  %7 = exnValue %6${sp}
  catchRet b5(%7)
b5(%8: value): normal
  return %8`,
        SIG_OO,
      ),
    );
    const blocks = m.funcs[0]!.graph.blocks;
    const jump = blocks[3]!.term;
    assert.ok(jump.t === "jump" && jump.edge.to === 4, "the cleanup jumps straight to the catch block");
  });
  test("a handler with an extra parameter, reached by two cleanup jumps, gets a cleanup edge block that drops a load's base", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: ref(kinds=[box]), %1: value): normal
  invoke callee=runtime(fn=rt0) args=[%1, %1] normal=b1() unwind=b3
b1(%2: value): normal
  invoke callee=runtime(fn=rt0) args=[%2, %1] normal=b2() unwind=b4
b2(%3: value): normal
  return %3
b3(%4: exn): cleanup
  %5 = loadField %0, layout0, 0${sp}
  jump b5(%4, %5)
b4(%6: exn): cleanup
  %7 = valueConst 10${sp}
  jump b5(%6, %7)
b5(%8: exn, %9: value): catch
  %10 = exnValue %8${sp}
  catchRet b6(%9)
b6(%11: value): normal
  return %11`,
        `sig=(params=[${BOX}, ${O}] ${RET})`,
      ),
    );
    const blocks = m.funcs[0]!.graph.blocks;
    const edge = blocks.slice(7).find((b) => b.extra.k === "cleanup" && b.join.length === 2 && b.term.t === "jump" && b.term.edge.to === 5);
    assert.ok(edge !== undefined, "the jump from b3 goes through a cleanup edge block carrying both handler params");
    assert.ok(edge.insts.some((i) => i.op.op === "release"));
  });
  test("an invoke unwinding to an existing cleanup block that rethrows", () => {
    counted(
      fn(
        0,
        `b0(%0: value, %1: value): normal
  invoke callee=runtime(fn=rt1) args=[%0] normal=b1() unwind=b3
b1(%2: value): normal
  invoke callee=runtime(fn=rt0) args=[%2, %1] normal=b2() unwind=b3
b2(%3: value): normal
  return %3
b3(%4: exn): cleanup
  resume %4`,
        SIG_OO,
      ),
    );
  });
});

describe("Perceus: borrowed loads and heap stores", () => {
  const BOXSHAPE = `%1 = loadShape %0${sp}`;
  test("a load used before any write stays a borrow; a load used after an allocation is retained right after the load", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: ref(kinds=[box])): normal
  ${BOXSHAPE}
  %2 = loadField %0, layout0, 0${sp}
  %3 = callNT callee=runtime(fn=rt2) args=[%2]${sp}
  %4 = loadField %0, layout0, 0${sp}
  %5 = alloc layout0, %1${sp}
  initField %5, layout0, 0, %4${sp}
  %6 = boxRef %5${sp}
  invoke callee=runtime(fn=rt0) args=[%6, %3] normal=b1() unwind=none
b1(%7: value): normal
  return %7`,
        SIG_BOX,
      ),
    );
    const after = ops(m).flatMap((o, i, all) => (o.op === "loadField" ? [all[i + 1]!.op] : []));
    assert.deepStrictEqual(after, ["callNT", "retain"]);
  });
  test("a load used after a store to its field is retained right after the load", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: ref(kinds=[box])): normal
  %1 = loadField %0, layout0, 0${sp}
  %2 = valueConst 10${sp}
  storeField %0, layout0, 0, %2${sp}
  invoke callee=runtime(fn=rt0) args=[%1, %1] normal=b1() unwind=none
b1(%3: value): normal
  return %3`,
        SIG_BOX,
      ),
    );
    assert.deepStrictEqual(ops(m).slice(0, 2).map((o) => o.op), ["loadField", "retain"]);
  });
  test("a load used in a later block is retained after the load", () => {
    counted(
      fn(
        0,
        `b0(%0: ref(kinds=[box])): normal
  %1 = loadField %0, layout0, 0${sp}
  %2 = tagTest %1, int32${sp}
  branch %2, b1(), b2(), none
b1(): normal
  return %1
b2(): normal
  %3 = valueConst 10${sp}
  return %3`,
        SIG_BOX,
      ),
    );
  });
  test("a store consumes its value; storing a cell into itself keeps the base alive across the store", () => {
    counted(
      fn(
        0,
        `b0(%0: ref(kinds=[box])): normal
  %1 = loadShape %0${sp}
  %2 = alloc layout0, %1${sp}
  %3 = boxRef %2${sp}
  initField %2, layout0, 0, %3${sp}
  %4 = valueConst 10${sp}
  storeField %0, layout0, 0, %4${sp}
  %5 = boxRef %0${sp}
  return %5`,
        SIG_BOX,
      ),
    );
  });
});

describe("Perceus: drop-reuse (10.3)", () => {
  test("a released cell of a known layout followed by an allocation of that layout becomes releaseReuse and allocReuse", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: ref(kinds=[box])): normal
  %1 = loadShape %0${sp}
  %2 = alloc layout0, %1${sp}
  %3 = valueConst 10${sp}
  initField %2, layout0, 0, %3${sp}
  %4 = callNT callee=runtime(fn=rt2) args=[%3]${sp}
  %5 = alloc layout0, %1${sp}
  initField %5, layout0, 0, %4${sp}
  %6 = boxRef %5${sp}
  return %6`,
        SIG_BOX,
      ),
    );
    assert.equal(count(m, "releaseReuse"), 1);
    assert.equal(count(m, "allocReuse"), 1);
  });
  test("no reuse for a released cell whose layout is not proven by its origin", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: ref(kinds=[box])): normal
  %1 = loadShape %0${sp}
  %2 = alloc layout0, %1${sp}
  %3 = valueConst 10${sp}
  initField %2, layout0, 0, %3${sp}
  %4 = boxRef %2${sp}
  return %4`,
        SIG_BOX,
      ),
    );
    assert.equal(count(m, "releaseReuse"), 0);
    assert.equal(count(m, "release"), 1);
  });
  test("no reuse across layouts", () => {
    const m = counted(
      fn(
        0,
        `b0(%0: ref(kinds=[box])): normal
  %1 = loadShape %0${sp}
  %2 = valueConst 10${sp}
  %3 = alloc layout1, %1${sp}
  initField %3, layout1, 0, %2${sp}
  initField %3, layout1, 1, %2${sp}
  %4 = alloc layout0, %1${sp}
  initField %4, layout0, 0, %2${sp}
  %5 = boxRef %4${sp}
  return %5`,
        SIG_BOX,
      ),
    );
    assert.equal(count(m, "releaseReuse"), 0);
    assert.equal(count(m, "release"), 2);
  });
});
