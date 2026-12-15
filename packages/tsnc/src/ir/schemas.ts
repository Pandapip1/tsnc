import { MAX_SITE, siteId } from "tsnc-intrinsics/rcword";
import type { SiteId } from "tsnc-intrinsics/rcword";
import { c, f, S } from "./codec.js";
import type { Sch, SumSch } from "./codec.js";
import { BIN_OPS } from "./hir.js";
import type { HOp0, HOpS, HTerm0, HTermS } from "./hir.js";
import type { LFuncKind, LOp, LTerm, LType } from "./lir.js";
import { CELL_KINDS, MACHINE_TYPES, TYPED_ELEMS, WELL_KNOWN_SYMBOLS } from "./tables.js";
import {
  assumptionId,
  bindingId,
  blockId,
  contractId,
  envLayoutId,
  fileId,
  frameStateId,
  funcId,
  icSiteId,
  intrinsicId,
  layoutId,
  privateNameId,
  resumeId,
  runtimeFnId,
  shapeId,
  staticCellId,
  valueId,
} from "./skeleton.js";

const V = S.id("%", valueId);
const B = S.id("b", blockId);
const shape = S.id("shape", shapeId);
const func = S.id("fn", funcId);
const fs = S.id("fs", frameStateId);
const span = S.span;
const str = S.str;
const bool = S.bool;
const int = S.int;

export const symbolSch = S.rec(f("mangled", S.text));
export const cellKind = S.enum(...CELL_KINDS);
export const machineType = S.enum(...MACHINE_TYPES);
export const typedElem = S.enum(...TYPED_ELEMS);
export const wellKnown = S.enum(...WELL_KNOWN_SYMBOLS);

export const propKey = S.sum("k", c("string", f("s", str)), c("symbol", f("wk", wellKnown)), c("private", f("name", S.id("pn", privateNameId))));

const protoRef = S.sum("k", c("null"), c("builtin", f("name", str)), c("staticObject", f("sym", symbolSch)), c("dynamic"));

export const shapeSch = S.rec(
  f("id", shape),
  f("kind", cellKind),
  f("proto", protoRef),
  f(
    "props",
    S.list(
      S.rec(
        f("key", propKey),
        f("slot", int),
        f("attrs", S.rec(f("writable", bool), f("enumerable", bool), f("configurable", bool), f("accessor", bool))),
      ),
    ),
  ),
  f("inlineSlots", int),
  f("extensible", bool),
  f("dictionary", bool),
  f("acyclic", bool),
  f("trace", S.rec(f("words", S.list(S.enum("value", "ref", "raw"))), f("tail", S.enum("none", "values", "raw")))),
  f(
    "origin",
    S.sum(
      "k",
      c("tsType", f("typeName", str), f("span", span)),
      c("literal", f("span", span)),
      c("transition", f("from", shape), f("key", str)),
      c("builtin", f("name", str)),
    ),
  ),
);

export const icSiteSch = S.rec(
  f("id", S.id("ic", icSiteId)),
  f("access", S.enum("get", "set", "has", "call", "construct", "define", "instanceof", "iterator")),
  f("key", S.opt(propKey)),
  f("capacity", S.nums(4)),
  f("span", span),
);

const bindingKind = S.enum("var", "let", "const", "class", "param", "function", "catchParam", "import", "callee");
const slotOr = <const W extends string>(word: W) => S.or(int, S.enum(word));

export const contractSch = S.rec(
  f("id", S.id("contract", contractId)),
  f("span", span),
  f("strict", bool),
  f(
    "scopes",
    S.list(
      S.rec(
        f("kind", S.enum("block", "function", "catch", "class", "module", "with", "varExtension")),
        f(
          "bindings",
          S.list(
            S.rec(
              f("name", str),
              f("binding", S.id("bind", bindingId)),
              f("kind", bindingKind),
              f("writable", bool),
              f("mayBeUninitialised", bool),
              f("slot", int),
              f("envSlot", S.opt(int)),
            ),
          ),
        ),
        f("dynSlot", S.opt(int)),
      ),
    ),
  ),
  f("thisSlot", slotOr("global")),
  f("newTargetSlot", slotOr("unavailable")),
  f("homeObjectSlot", slotOr("unavailable")),
  f("superCallAllowed", bool),
  f("argumentsAllowed", bool),
  f("privateNames", S.list(S.rec(f("name", str), f("id", S.id("pn", privateNameId)), f("brandSlot", int)))),
  f("varTarget", S.sum("k", c("varExtension", f("slot", int)), c("global"), c("own"))),
);

const staticObject = S.sum("k", c("builtin", f("name", str)), c("image", f("sym", symbolSch)));

export const assumptionSch = S.rec(
  f("id", S.id("asm", assumptionId)),
  f(
    "fact",
    S.sum(
      "k",
      c("holderShape", f("holder", staticObject), f("shape", shape)),
      c("globalValue", f("name", str), f("closureOf", func)),
      c("builtinIntact", f("builtin", str)),
      c("varExtensionEmpty", f("site", S.id("contract", contractId))),
    ),
  ),
);

const allocSite = S.sum("k", c("inst", f("func", func), f("v", V)), c("builtin", f("name", str)), c("foreign"));

export const heapLocSch = S.sum(
  "k",
  c("prop", f("site", allocSite), f("key", propKey)),
  c("propAny", f("site", allocSite)),
  c("elem", f("site", allocSite)),
  c("box", f("site", allocSite)),
  c("capture", f("func", func), f("index", int)),
  c("moduleEnv", f("layout", S.id("envl", envLayoutId)), f("slot", int)),
  c("global", f("name", str)),
  c("globalAny"),
);


const objFact = S.sum(
  "k",
  c("anyObject"),
  c("callable"),
  c("shapes", f("shapes", S.list(shape))),
  c("array"),
  c("typedArray", f("elem", typedElem)),
);

export const hTypeSch = S.sum(
  "k",
  c("js", f("prims", S.prims), f("obj", S.opt(objFact))),
  c("machine", f("m", machineType)),
  c("box"),
  c("env", f("layout", S.id("envl", envLayoutId))),
  c("dynEnv"),
  c("iterRecord", f("async", bool)),
  c("forInIter"),
  c("cell", f("kinds", S.list(cellKind))),
);

const key = S.sum("k", c("name", f("s", str)), c("index", f("i", int)), c("symbol", f("wk", wellKnown)), c("value", f("v", V)));
const arg = S.rec(f("v", V), f("spread", bool));
const args = S.list(arg);
const propDef = S.sum(
  "k",
  c("data", f("val", V), f("writable", bool), f("enumerable", bool), f("configurable", bool)),
  c("accessor", f("get", S.opt(V)), f("set", S.opt(V)), f("enumerable", bool), f("configurable", bool)),
  c("method", f("fn", V), f("enumerable", bool)),
);
const staticRef = S.sum("k", c("box", f("box", V)), c("env", f("env", V), f("slot", int)), c("global"));
const asms = S.list(S.id("asm", assumptionId));
const elemKind = S.enum("packedInt32", "packedDouble", "packedValue", "holeyValue", ...TYPED_ELEMS);

const constCases = [
  c("undefined"),
  c("null"),
  c("empty"),
  c("bool", f("b", bool)),
  c("number", f("bits", S.f64bits)),
  c("string", f("s", str)),
] as const;
const constOp = S.sum("op", ...constCases);

const stateSlot = S.sum(
  "k",
  c("value", f("v", V)),
  c("virtual", f("obj", int)),
  c("const", f("c", constOp)),
  c("callResult"),
);
export const virtualObjectSch = S.rec(f("shape", shape), f("fields", S.list(stateSlot)));

const hOpCommonCases = [
  ...constCases,
  c("bigint", f("s", str)),
  c("regexp", f("pattern", str), f("flags", str)),
  c("templateObject", f("site", int), f("cooked", S.list(S.opt(str))), f("raw", S.list(str))),
  c("unary", f("o", S.enum("neg", "plus", "bitnot", "not", "typeof")), f("a", V)),
  c("binary", f("o", S.enum(...BIN_OPS)), f("a", V), f("b", V)),
  c("toNumeric", f("a", V)),
  c("toNumber", f("a", V)),
  c("toString", f("a", V)),
  c("toPropertyKey", f("a", V)),
  c("toObject", f("a", V)),
  c("toBoolean", f("a", V)),
  c("inc", f("a", V)),
  c("dec", f("a", V)),
  c("getProp", f("obj", V), f("key", key)),
  c("setProp", f("obj", V), f("key", key), f("val", V), f("strict", bool)),
  c("deleteProp", f("obj", V), f("key", key), f("strict", bool)),
  c("hasProp", f("obj", V), f("key", key)),
  c("defineProp", f("obj", V), f("key", key), f("def", propDef)),
  c("getSuper", f("home", V), f("receiver", V), f("key", key)),
  c("setSuper", f("home", V), f("receiver", V), f("key", key), f("val", V), f("strict", bool)),
  c("privateGet", f("obj", V), f("name", S.id("pn", privateNameId))),
  c("privateSet", f("obj", V), f("name", S.id("pn", privateNameId)), f("val", V)),
  c("privateHas", f("obj", V), f("name", S.id("pn", privateNameId))),
  c("privateDefine", f("obj", V), f("name", S.id("pn", privateNameId)), f("def", propDef)),
  c("setPrototype", f("obj", V), f("proto", V)),
  c("copyDataProperties", f("target", V), f("src", V), f("excluded", S.list(key))),
  c("newObject", f("proto", S.or(V, S.enum("objectPrototype", "null"))), f("predicted", S.opt(shape))),
  c("newArray", f("elems", S.list(S.or(S.enum("hole"), V)))),
  c("newArraySpread", f("before", S.list(S.or(S.enum("hole"), V))), f("spread", V), f("after", S.list(S.or(S.enum("hole"), arg)))),
  c("restArray", f("from", int)),
  c("argumentsObject", f("mapped", S.opt(S.list(S.id("bind", bindingId))))),
  c("call", f("callee", V), f("thisArg", V), f("args", args)),
  c("construct", f("callee", V), f("newTarget", V), f("args", args)),
  c("superCall", f("args", args)),
  c("maybeDirectEval", f("callee", V), f("args", args), f("contract", S.id("contract", contractId))),
  c("intrinsic", f("id", S.id("intr", intrinsicId)), f("args", S.list(V))),
  c("closure", f("func", func), f("captures", S.list(V)), f("home", S.opt(V))),
  c("classCreate", f("ctor", V), f("parent", S.or(V, S.enum("none", "null")))),
  c("functionSelf"),
  c("newTargetValue"),
  c("homeObject"),
  c("importMeta"),
  c("machineInt", f("m", S.enum("i1", "i8", "i16", "i32", "i64")), f("v", S.bigint)),
  c("boxNew", f("init", V), f("binding", S.id("bind", bindingId))),
  c("boxLoad", f("box", V)),
  c("boxStore", f("box", V), f("val", V)),
  c("envNew", f("layout", S.id("envl", envLayoutId)), f("parent", S.opt(V))),
  c("envLoad", f("env", V), f("slot", int)),
  c("envStore", f("env", V), f("slot", int), f("val", V)),
  c("checkInit", f("v", V), f("name", str)),
  c("dynEnvNew", f("kind", S.enum("with", "varExtension")), f("obj", S.opt(V)), f("outer", V)),
  c("dynLookup", f("scope", V), f("name", str), f("fallback", staticRef)),
  c("dynStore", f("scope", V), f("name", str), f("val", V), f("strict", bool), f("fallback", staticRef)),
  c("dynThis", f("scope", V), f("name", str), f("fallback", staticRef)),
  c("dynTypeof", f("scope", V), f("name", str), f("fallback", staticRef)),
  c("dynDelete", f("scope", V), f("name", str), f("fallback", staticRef)),
  c("globalLoad", f("name", str), f("typeofContext", bool)),
  c("globalStore", f("name", str), f("val", V), f("strict", bool)),
  c(
    "globalDeclare",
    f("decls", S.list(S.rec(f("name", str), f("kind", S.enum("var", "function", "let", "const", "class")), f("fn", S.opt(V))))),
  ),
  c("getIterator", f("obj", V), f("async", bool)),
  c("iterNext", f("rec", V), f("arg", S.opt(V))),
  c("iterResultDone", f("res", V)),
  c("iterResultValue", f("res", V)),
  c("iterClose", f("rec", V)),
  c("iterCloseOnThrow", f("rec", V)),
  c("forInStart", f("obj", V)),
  c("forInNext", f("it", V)),
  c("isEmpty", f("v", V)),
  c("dynamicImport", f("spec", V), f("options", S.opt(V))),
  c("f64", f("o", S.enum("add", "sub", "mul", "div", "mod", "pow")), f("a", V), f("b", V)),
  c("cmpNum", f("o", S.enum("eq", "ne", "lt", "le", "gt", "ge")), f("a", V), f("b", V)),
  c("slotLoad", f("obj", V), f("shape", shape), f("slot", int), f("assumes", asms)),
  c("slotStore", f("obj", V), f("shape", shape), f("slot", int), f("val", V)),
  c("shapeTransition", f("obj", V), f("from", shape), f("to", shape), f("val", V)),
  c("arrayLength", f("arr", V)),
  c("stringLength", f("s", V)),
  c("stringConcat", f("a", V), f("b", V)),
  c("callKnown", f("func", func), f("closure", V), f("thisArg", V), f("args", S.list(V)), f("assumes", asms)),
  c(
    "kill",
    f(
      "target",
      S.sum(
        "k",
        c("prop", f("obj", V), f("key", key)),
        c("elem", f("arr", V), f("index", V)),
        c("box", f("box", V)),
        c("env", f("env", V), f("slot", int)),
        c("capture", f("closure", V), f("index", int)),
        c("global", f("name", str)),
      ),
    ),
  ),
  c("caught"),
  c("resumed"),
] as const;

const i32Fields = [f("o", S.enum("add", "sub", "mul", "div", "mod", "and", "or", "xor", "shl", "sar", "shr")), f("a", V), f("b", V)] as const;

export const hOp0Sch: SumSch<HOp0> = S.sum("op", ...hOpCommonCases, c("i32", ...i32Fields, f("state", S.none)));

export const hOpSSch: SumSch<HOpS> = S.sum(
  "op",
  ...hOpCommonCases,
  c("i32", ...i32Fields, f("state", S.opt(fs))),
  c("guardKind", f("v", V), f("prims", S.prims), f("obj", S.opt(objFact)), f("state", fs)),
  c("guardShape", f("v", V), f("shapes", S.list(shape)), f("state", fs)),
  c("guardAssumption", f("a", S.id("asm", assumptionId)), f("state", fs)),
  c("elemLoad", f("arr", V), f("index", V), f("kind", elemKind), f("state", fs)),
  c("elemStore", f("arr", V), f("index", V), f("val", V), f("kind", elemKind), f("state", fs)),
  c("materialize", f("obj", virtualObjectSch)),
);

const hEdge = S.edge;
const hTermCases = [
  c("jump", f("edge", hEdge)),
  c("branch", f("cond", V), f("then", hEdge), f("else", hEdge)),
  c("switch", f("on", V), f("cases", S.list(S.rec(f("lit", V), f("edge", hEdge)))), f("dflt", hEdge)),
  c("return", f("v", V)),
  c("throw", f("v", V)),
  c("tailCall", f("callee", V), f("thisArg", V), f("args", args)),
  c("yield", f("v", V), f("next", B), f("ret", B), f("thr", B)),
  c("await", f("v", V), f("next", B), f("thr", B)),
  c("unreachable"),
] as const;

export const hTerm0Sch: SumSch<HTerm0> = S.sum("t", ...hTermCases);
export const hTermSSch: SumSch<HTermS> = S.sum("t", ...hTermCases, c("deopt", f("state", fs)));

export const funcKindSch = S.sum(
  "k",
  c("normal", f("strict", bool), f("thisMode", S.enum("lexical", "strict", "sloppy")), f("constructorKind", S.enum("none", "base", "derived"))),
  c("generator", f("strict", bool), f("async", bool)),
  c("async", f("strict", bool), f("arrow", bool)),
  c("module", f("topLevelAwait", bool)),
  c("script"),
  c("classFieldInit"),
  c("evalCode", f("contract", S.opt(S.id("contract", contractId))), f("strict", bool)),
);

export const frameStateSch = S.rec(f("id", fs), f("func", func), f("resume", S.id("r", resumeId)), f("slots", S.list(stateSlot)), f("outer", S.opt(fs)));
export const resumePointSch = S.rec(f("id", S.id("r", resumeId)), f("block", B), f("after", int), f("live", S.list(V)));
export const bindingSch = S.rec(
  f("id", S.id("bind", bindingId)),
  f("name", str),
  f("kind", bindingKind),
  f(
    "home",
    S.sum(
      "k",
      c("ssa"),
      c("box"),
      c("captured", f("index", int)),
      c("env", f("layout", S.id("envl", envLayoutId)), f("slot", int)),
      c("global"),
    ),
  ),
);

const INT_BITS = [1, 8, 16, 32, 64] as const;
const FLOAT_BITS = [32, 64] as const;
const widthSch = <const N extends number>(prefix: string, widths: readonly N[]): Sch<N> => ({
  atomic: true,
  print: (v) => `${prefix}${v}`,
  parse: (p) => {
    const w = p.word();
    return widths.find((n) => `${prefix}${n}` === w) ?? p.fail(`one of ${widths.map((n) => `${prefix}${n}`).join("|")}`);
  },
  starts: (t) => t.k === "word" && widths.some((n) => `${prefix}${n}` === t.s),
  is: (v): v is N => widths.some((n) => n === v),
});
const intBits = widthSch("i", INT_BITS);
const floatBits = widthSch("f", FLOAT_BITS);

const lTypeLong: Sch<LType> = S.sum(
  "k",
  c("int", f("bits", S.nums(1, 8, 16, 32, 64))),
  c("float", f("bits", S.nums(32, 64))),
  c("value"),
  c("ref", f("kinds", S.list(cellKind))),
  c("stack", f("layout", S.id("layout", layoutId))),
  c("raw"),
  c("exn"),
  c("tuple", f("elems", S.list(S.lazy(() => lTypeSch)))),
);

export const lTypeSch: Sch<LType> = {
  print: (v, c) => (v.k === "int" ? intBits.print(v.bits, c) : v.k === "float" ? floatBits.print(v.bits, c) : lTypeLong.print(v, c)),
  parse: (p) => {
    const t = p.peek();
    if (intBits.starts(t)) return { k: "int", bits: intBits.parse(p) };
    if (floatBits.starts(t)) return { k: "float", bits: floatBits.parse(p) };
    if (p.isWord("int") || p.isWord("float")) p.fail("a short width spelling such as i32 or f64");
    return lTypeLong.parse(p);
  },
  starts: (t) => intBits.starts(t) || floatBits.starts(t) || lTypeLong.starts(t),
  is: (v): v is LType => lTypeLong.is(v),
};

export const LOP_NAMES = [
  "int", "float", "valueConst", "staticCell", "iarith", "iarithOvf", "extract", "icmp", "farith", "fcmp", "conv", "select",
  "boxInt32", "boxF64", "boxBool", "boxRef", "unboxInt32", "unboxF64", "unboxBool", "unboxRef", "tagTest", "kindTest",
  "loadField", "storeField", "initField", "loadSlot", "storeSlot", "loadShape", "loadRaw", "storeRaw", "loadRawOwned", "storeRawOwned", "icRead", "clearField",
  "clearSlot", "alloc", "allocVar", "allocStack", "funcAddr", "retain", "release", "releaseReuse", "allocReuse", "callNT",
  "intrinsic", "coroResume", "coroDone", "coroPromise", "exnValue",
] as const;

const layout = S.id("layout", layoutId);
const site: Sch<SiteId> = {
  atomic: true,
  print: (v) => String(v),
  parse: (p) => {
    const n = p.int();
    return Number.isInteger(n) && n >= 0 && n <= MAX_SITE ? siteId(n) : p.fail(`an allocation-site id in 0..${MAX_SITE}`);
  },
  starts: (t) => t.k === "num",
  is: (v): v is SiteId => typeof v === "number",
};

const ntCallee = S.sum("k", c("runtime", f("fn", S.id("rt", runtimeFnId))), c("external", f("sym", symbolSch)));

export const lOpSch: SumSch<LOp> = S.sum(
  "op",
  c("int", f("bits", intBits), f("v", S.bigint)),
  c("float", f("bits", floatBits), f("raw", S.dep((r) => (r["bits"] === 32 ? S.f32bits : S.f64bits)))),
  c("valueConst", f("raw", S.bigint)),
  c("staticCell", f("cell", S.id("static", staticCellId))),
  c("iarith", f("o", S.enum("add", "sub", "mul", "sdiv", "udiv", "srem", "urem", "and", "or", "xor", "shl", "ashr", "lshr")), f("a", V), f("b", V)),
  c("iarithOvf", f("o", S.enum("sadd", "ssub", "smul")), f("a", V), f("b", V)),
  c("extract", f("t", V), f("index", int)),
  c("icmp", f("o", S.enum("eq", "ne", "slt", "sle", "sgt", "sge", "ult", "ule", "ugt", "uge")), f("a", V), f("b", V)),
  c("farith", f("o", S.enum("add", "sub", "mul", "div", "rem", "neg")), f("a", V), f("b", S.opt(V))),
  c("fcmp", f("o", S.enum("oeq", "one", "olt", "ole", "ogt", "oge", "ueq", "une", "uno")), f("a", V), f("b", V)),
  c("conv", f("o", S.enum("zext", "sext", "trunc", "sitofp", "uitofp", "fptosi", "fpext", "fptrunc", "bitcast", "toInt32", "ptrToInt", "intToPtr")), f("a", V), f("to", lTypeSch)),
  c("select", f("c", V), f("a", V), f("b", V)),
  c("boxInt32", f("a", V)),
  c("boxF64", f("a", V)),
  c("boxBool", f("a", V)),
  c("boxRef", f("a", V)),
  c("unboxInt32", f("a", V)),
  c("unboxF64", f("a", V)),
  c("unboxBool", f("a", V)),
  c("unboxRef", f("a", V), f("kinds", S.list(cellKind))),
  c("tagTest", f("a", V), f("test", S.enum("int32", "double", "number", "cell", "undefined", "null", "undefinedOrNull", "bool", "true", "empty"))),
  c("kindTest", f("a", V), f("kinds", S.list(cellKind))),
  c("loadField", f("base", V), f("layout", layout), f("field", int)),
  c("storeField", f("base", V), f("layout", layout), f("field", int), f("val", V)),
  c("initField", f("base", V), f("layout", layout), f("field", int), f("val", V)),
  c("loadSlot", f("obj", V), f("slot", V)),
  c("storeSlot", f("obj", V), f("slot", V), f("val", V)),
  c("loadShape", f("a", V)),
  c("loadRaw", f("ptr", V), f("offset", int), f("ty", lTypeSch)),
  c("storeRaw", f("ptr", V), f("offset", int), f("val", V)),
  c("loadRawOwned", f("ptr", V), f("offset", int), f("ty", lTypeSch)),
  c("storeRawOwned", f("ptr", V), f("offset", int), f("val", V)),
  c("icRead", f("site", S.id("ic", icSiteId)), f("entry", int), f("field", S.enum("shape", "slot", "holder", "accessor"))),
  c("clearField", f("base", V), f("layout", layout), f("field", int)),
  c("clearSlot", f("obj", V), f("slot", V)),
  c("alloc", f("layout", layout), f("shape", V), f("site", site)),
  c("allocVar", f("layout", layout), f("shape", V), f("extra", V), f("site", site)),
  c("allocStack", f("layout", layout)),
  c("funcAddr", f("func", func)),
  c("retain", f("a", V)),
  c("release", f("a", V)),
  c("releaseReuse", f("a", V), f("layout", layout)),
  c("allocReuse", f("mem", V), f("layout", layout), f("shape", V), f("site", site)),
  c("callNT", f("callee", ntCallee), f("args", S.list(V))),
  c("intrinsic", f("id", S.id("intr", intrinsicId)), f("args", S.list(V))),
  c("coroResume", f("h", V)),
  c("coroDone", f("h", V)),
  c("coroPromise", f("h", V)),
  c("exnValue", f("e", V)),
);

const lEdge = S.edgeArgs;
const callee = S.sum(
  "k",
  c("func", f("func", func)),
  c("runtime", f("fn", S.id("rt", runtimeFnId))),
  c("jsGeneric", f("closure", V)),
  c("external", f("sym", symbolSch)),
);
export const lTermSch: SumSch<LTerm> = S.sum(
  "t",
  c("jump", f("edge", lEdge)),
  c("branch", f("cond", V), f("then", lEdge), f("else", lEdge), f("weight", S.enum("none", "thenCold", "elseCold"))),
  c("switchInt", f("on", V), f("cases", S.list(S.rec(f("v", S.bigint), f("edge", lEdge)))), f("dflt", lEdge)),
  c("invoke", f("callee", callee), f("args", S.list(V)), f("normal", lEdge), f("unwind", S.opt(B))),
  c("tailCall", f("callee", callee), f("args", S.list(V))),
  c("return", f("v", S.opt(V))),
  c("throw", f("v", V), f("unwind", S.opt(B))),
  c("resume", f("e", V)),
  c("catchRet", f("edge", lEdge)),
  c("suspend", f("final", bool), f("resume", B), f("destroy", B)),
  c("trap", f("reason", S.enum("unreachable", "internal"))),
);

export const lSigSch = S.rec(
  f("params", S.list(S.rec(f("ty", lTypeSch), f("conv", S.enum("owned", "borrowed"))))),
  f("ret", S.opt(S.rec(f("ty", lTypeSch), f("conv", S.enum("owned"))))),
);

export const lFuncKindSch: SumSch<LFuncKind> = S.sum(
  "k",
  c("plain"),
  c("jsEntry", f("entry", S.sum("k", c("direct"), c("generic", f("direct", func))))),
  c("coroutine", f("promise", layout)),
  c("twin", f("of", func)),
  c("cxxExport", f("of", func)),
);

export const blockKindSch = S.sum("k", c("normal"), c("cleanup"), c("catch"));

export const sourceFileSch = S.rec(
  f("id", S.id("file", fileId)),
  f("path", str),
  f("importsIntrinsics", bool),
  f("package", str),
  f("version", str),
);
export const envLayoutSch = S.rec(f("id", S.id("envl", envLayoutId)), f("slots", S.list(S.rec(f("binding", S.id("bind", bindingId)), f("name", str)))));
export const blockOriginSch = S.opt(S.rec(f("func", S.id("fn", funcId)), f("block", S.id("b", blockId))));
export const resumeLinkSch = S.rec(f("func", func), f("resume", S.id("r", resumeId)));

export const layoutSch = S.rec(
  f("id", layout),
  f("kind", S.enum(...CELL_KINDS, "stackObject")),
  f("fields", S.list(S.rec(f("ty", lTypeSch), f("offset", int)))),
  f("tail", S.sum("k", c("none"), c("array", f("elem", lTypeSch), f("lengthField", int)))),
);
const staticSlot = S.sum("k", c("immediate", f("raw", S.bigint)), c("cell", f("cell", S.id("static", staticCellId))));
const staticCellRef = S.id("static", staticCellId);
export const staticCellSch = S.sum(
  "k",
  c("string", f("s", str)),
  c("shape", f("shape", shape)),
  c("templateObject", f("cooked", S.list(S.sum("k", c("string", f("cell", staticCellRef)), c("undefined")))), f("raw", S.list(staticCellRef))),
  c("object", f("shape", shape), f("slots", S.list(staticSlot))),
  c("function", f("shape", shape), f("runs", S.id("rt", runtimeFnId)), f("slots", S.list(staticSlot))),
  c("array", f("shape", shape), f("elems", S.list(staticSlot))),
);
export const runtimeFnSch = S.rec(
  f("id", S.id("rt", runtimeFnId)),
  f("name", str),
  f("sig", lSigSch),
  f("mayThrow", bool),
  f("mayCallJs", bool),
  f("allocates", bool),
  f("reads", bool),
  f("writes", bool),
);
export const resumeSigSch = S.rec(f("func", func), f("resume", S.id("r", resumeId)), f("live", S.list(S.rec(f("v", V), f("ty", lTypeSch)))));
export const externalSch = S.rec(
  f("sym", symbolSch),
  f("sig", lSigSch),
  f("mayThrow", bool),
  f("mayCallJs", bool),
  f("allocates", bool),
  f("reads", bool),
  f("writes", bool),
);
