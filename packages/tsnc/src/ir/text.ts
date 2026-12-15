import { lex, Parser, S } from "./codec.js";
import type { Ctx, Sch, Tok } from "./codec.js";
import type { HBlock0, HBlockS, HFunc, HFunc0, HFuncS, HInst0, HInstS, HModule, HType } from "./hir.js";
import { makeInstS, PRIM_EMPTY, PRIM_NONEMPTY } from "./hir.js";
import { T_VALUE, T_VALUE_OR_EMPTY } from "./hirTypes.js";
import type { LBlock, LFunc, LInst, LModule, LType } from "./lir.js";
import {
  assumptionSch,
  bindingSch,
  blockOriginSch,
  blockKindSch,
  contractSch,
  envLayoutSch,
  externalSch,
  frameStateSch,
  funcKindSch,
  heapLocSch,
  hOp0Sch,
  hOpSSch,
  hTerm0Sch,
  hTermSSch,
  hTypeSch,
  icSiteSch,
  layoutSch,
  lFuncKindSch,
  lOpSch,
  lSigSch,
  lTermSch,
  lTypeSch,
  resumeLinkSch,
  resumePointSch,
  resumeSigSch,
  runtimeFnSch,
  shapeSch,
  sourceFileSch,
  staticCellSch,
  symbolSch,
  virtualObjectSch,
} from "./schemas.js";
import { bindingId, blockId, funcId, valueId } from "./skeleton.js";
import type { BlockId, Param, Phi, ValueId } from "./skeleton.js";

export type WithStrings<M> = { readonly strings: readonly string[]; readonly module: M };

const isTop = (t: HType, prims: number): boolean => t.k === "js" && t.prims === prims && t.obj?.k === "anyObject";

const hType: Sch<HType> = {
  print: (v, c) => (isTop(v, PRIM_NONEMPTY) ? "value" : isTop(v, PRIM_NONEMPTY | PRIM_EMPTY) ? "valueOrEmpty" : hTypeSch.print(v, c)),
  parse: (p) => {
    if (p.isWord("value")) {
      p.word();
      return T_VALUE;
    }
    if (p.isWord("valueOrEmpty")) {
      p.word();
      return T_VALUE_OR_EMPTY;
    }
    return hTypeSch.parse(p);
  },
  starts: (t) => (t.k === "word" && (t.s === "value" || t.s === "valueOrEmpty")) || hTypeSch.starts(t),
  is: (v): v is HType => hTypeSch.is(v),
};

const captureList = S.list(S.id("bind", bindingId));
const funcResult = S.opt(hType);
const handlerSch = S.opt(S.id("b", blockId));

const table = <T>(name: string, sch: Sch<T>, rows: readonly T[], c: Ctx, indent = ""): string =>
  rows.length === 0
    ? `${indent}${name} []\n`
    : `${indent}${name} [\n${rows.map((r) => `${indent}  ${sch.print(r, c)}`).join(",\n")}\n${indent}]\n`;
const parseTable = <T>(p: Parser, name: string, sch: Sch<T>): readonly T[] => {
  p.word(name);
  return S.list(sch).parse(p);
};

const stringsTable = (strings: readonly string[]): string =>
  strings.length === 0 ? "strings []\n" : `strings [\n${strings.map((s) => `  s${JSON.stringify(s)}`).join(",\n")}\n]\n`;
const parseStrings = (p: Parser): readonly string[] => {
  p.word("strings");
  p.punct("[");
  const xs: string[] = [];
  while (!p.isPunct("]")) {
    xs.push(p.sstr());
    if (!p.isPunct("]")) p.punct(",");
  }
  p.punct("]");
  return xs;
};

const parseParams = <T>(p: Parser, ty: Sch<T>): Param<T>[] => {
  p.punct("(");
  const params: Param<T>[] = [];
  while (!p.isPunct(")")) {
    const id = valueId(p.id("%"));
    p.punct(":");
    params.push({ id, ty: ty.parse(p) });
    if (!p.isPunct(")")) p.punct(",");
  }
  p.punct(")");
  return params;
};

const field = <T>(p: Parser, name: string, sch: Sch<T>): T => {
  p.word(name);
  p.punct("=");
  return sch.parse(p);
};

const optionalField = <T>(p: Parser, name: string, sch: Sch<T>): T | null => (p.isWord(name) ? field(p, name, sch) : null);

const at = (p: Parser, starts: (t: Tok) => boolean): boolean => starts(p.peek());

const tableLines = (text: string): string[] => text.trimEnd().split("\n");

const printPhi = (phi: Phi<HType>, c: Ctx): string =>
  `  %${phi.id} = phi ${hType.print(phi.ty, c)} [${phi.incoming.map((x) => `b${x.from}: %${x.v}`).join(", ")}]`;

const printHint = (hint: HType | null, c: Ctx): string => (hint === null ? "" : ` hint=${hType.print(hint, c)}`);
const printResult = (r: ValueId | null): string => (r === null ? "" : `%${r} = `);
const printHandler = (h: BlockId | null): string => (h === null ? "none" : `b${h}`);

const printHFunc = (f: HFunc, c: Ctx): string => {
  const lines: string[] = [
    `func fn${f.id} stage=${f.stage} name=${S.str.print(f.name, c)} kind=${funcKindSch.print(f.kind, c)} restParam=${f.restParam} captures=${captureList.print(f.captures, c)} entries=${f.entries} result=${funcResult.print(f.result, c)} span=${S.span.print(f.span, c)} {`,
    `  params (${f.params.map((p) => `%${p.id}: ${hType.print(p.ty, c)}`).join(", ")})`,
  ];
  if (f.stage === "generic") {
    lines.push(...tableLines(table("resumePoints", resumePointSch, f.resumePoints, c, "  ")));
    f.graph.blocks.forEach((b, i) => {
      lines.push(`b${i}: handler=${printHandler(b.extra.handler)}`);
      lines.push(...b.join.map((phi) => printPhi(phi, c)));
      lines.push(
        ...b.insts.map((inst) => `  ${printResult(inst.result)}${hOp0Sch.bare.print(inst.op, c)}${printHint(inst.hint, c)} ${S.span.print(inst.span, c)}`),
      );
      lines.push(`  ${hTerm0Sch.bare.print(b.term, c)}`);
    });
  } else {
    lines.push(...tableLines(table("frameStates", frameStateSch, f.frameStates, c, "  ")));
    lines.push(...tableLines(table("virtualObjects", virtualObjectSch, f.virtualObjects, c, "  ")));
    f.graph.blocks.forEach((b, i) => {
      lines.push(
        `b${i}: handler=${printHandler(b.extra.handler)} entry=${resumeLinkSch.print(b.extra.entry, c)} origin=${blockOriginSch.print(b.extra.origin, c)}`,
      );
      lines.push(...b.join.map((phi) => printPhi(phi, c)));
      lines.push(
        ...b.insts.map((inst) => {
          const after = "after" in inst && inst.after !== null ? ` after=${resumeLinkSch.print(inst.after, c)}` : "";
          return `  ${printResult(inst.result)}${hOpSSch.bare.print(inst.op, c)}${printHint(inst.hint, c)}${after} ${S.span.print(inst.span, c)}`;
        }),
      );
      lines.push(`  ${hTermSSch.bare.print(b.term, c)}`);
    });
  }
  lines.push("}");
  return lines.join("\n") + "\n";
};

export const printHir = (strings: readonly string[], m: HModule): string => {
  const c: Ctx = { strings };
  const head =
    "hir\n" +
    stringsTable(strings) +
    table("files", sourceFileSch, m.files, c) +
    table("bindings", bindingSch, m.bindings, c) +
    table("shapes", shapeSch, m.shapes, c) +
    table("icSites", icSiteSch, m.icSites, c) +
    table("envLayouts", envLayoutSch, m.envLayouts, c) +
    table("evalContracts", contractSch, m.evalContracts, c) +
    table("assumptions", assumptionSch, m.assumptions, c) +
    table("heapLocs", heapLocSch, m.heapLocs, c);
  return (
    head +
    "\ngeneric\n" +
    m.generic.map((f) => "\n" + printHFunc(f, c)).join("") +
    "\nfuncs\n" +
    m.funcs.map((f) => "\n" + printHFunc(f, c)).join("")
  );
};

const parsePhis = (p: Parser): Phi<HType>[] => {
  const join: Phi<HType>[] = [];
  while (p.isId("%") && p.isWord("phi", 2)) {
    const id = valueId(p.id("%"));
    p.punct("=");
    p.word("phi");
    const ty = hType.parse(p);
    p.punct("[");
    const incoming: { from: BlockId; v: ValueId }[] = [];
    while (!p.isPunct("]")) {
      const from = blockId(p.id("b"));
      p.punct(":");
      incoming.push({ from, v: valueId(p.id("%")) });
      if (!p.isPunct("]")) p.punct(",");
    }
    p.punct("]");
    join.push({ id, ty, incoming });
  }
  return join;
};

const parseResult = (p: Parser): ValueId | null => {
  if (!p.isId("%")) return null;
  const r = valueId(p.id("%"));
  p.punct("=");
  return r;
};

const parseBlockHead = (p: Parser, index: number): BlockId | null => {
  const b = p.id("b");
  if (b !== index) p.fail(`block b${index}`);
  p.punct(":");
  return field(p, "handler", handlerSch);
};

const parseHFunc = (p: Parser): HFunc => {
  p.word("func");
  const id = funcId(p.id("fn"));
  const stage = field(p, "stage", S.enum("generic", "speculated"));
  const name = field(p, "name", S.str);
  const kind = field(p, "kind", funcKindSch);
  const restParam = field(p, "restParam", S.bool);
  const captures = field(p, "captures", captureList);
  const entries = field(p, "entries", S.enum("both", "direct"));
  const result = field(p, "result", funcResult);
  const span = field(p, "span", S.span);
  p.punct("{");
  p.word("params");
  const params = parseParams(p, hType);
  const base = { id, name, kind, params, restParam, captures, entries, result, span };
  if (stage === "generic") {
    const resumePoints = parseTable(p, "resumePoints", resumePointSch);
    const blocks: HBlock0[] = [];
    while (!p.isPunct("}")) {
      const handler = parseBlockHead(p, blocks.length);
      const join = parsePhis(p);
      const insts: HInst0[] = [];
      while (!at(p, hTerm0Sch.bare.starts)) {
        const result = parseResult(p);
        const op = hOp0Sch.bare.parse(p);
        const hint = optionalField(p, "hint", hType);
        insts.push({ result, op, hint, span: S.span.parse(p) });
      }
      blocks.push({ join, insts, term: hTerm0Sch.bare.parse(p), extra: { handler } });
    }
    p.punct("}");
    const f: HFunc0 = { stage, ...base, graph: { blocks }, resumePoints };
    return f;
  }
  const frameStates = parseTable(p, "frameStates", frameStateSch);
  const virtualObjects = parseTable(p, "virtualObjects", virtualObjectSch);
  const blocks: HBlockS[] = [];
  while (!p.isPunct("}")) {
    const handler = parseBlockHead(p, blocks.length);
    const entry = field(p, "entry", resumeLinkSch);
    const origin = field(p, "origin", blockOriginSch);
    const join = parsePhis(p);
    const insts: HInstS[] = [];
    while (!at(p, hTermSSch.bare.starts)) {
      const result = parseResult(p);
      const op = hOpSSch.bare.parse(p);
      const hint = optionalField(p, "hint", hType);
      const after = optionalField(p, "after", resumeLinkSch);
      const inst = makeInstS({ result, hint, span: S.span.parse(p) }, op, after);
      insts.push(inst ?? p.fail(after === null ? `a resume link on ${op.op}` : `no resume link on ${op.op}`));
    }
    blocks.push({ join, insts, term: hTermSSch.bare.parse(p), extra: { handler, entry, origin } });
  }
  p.punct("}");
  const f: HFuncS = { stage, ...base, graph: { blocks }, frameStates, virtualObjects };
  return f;
};

export const parseHir = (text: string): WithStrings<HModule> => {
  const p = new Parser(lex(text), []);
  p.word("hir");
  const strings = parseStrings(p);
  p.strings = strings;
  const files = parseTable(p, "files", sourceFileSch);
  const bindings = parseTable(p, "bindings", bindingSch);
  const shapes = parseTable(p, "shapes", shapeSch);
  const icSites = parseTable(p, "icSites", icSiteSch);
  const envLayouts = parseTable(p, "envLayouts", envLayoutSch);
  const evalContracts = parseTable(p, "evalContracts", contractSch);
  const assumptions = parseTable(p, "assumptions", assumptionSch);
  const heapLocs = parseTable(p, "heapLocs", heapLocSch);
  p.word("generic");
  const generic: HFunc0[] = [];
  while (!p.isWord("funcs")) {
    const fn = parseHFunc(p);
    generic.push(fn.stage === "generic" ? fn : p.fail("a generic function in the generic section"));
  }
  p.word("funcs");
  const funcs: HFunc[] = [];
  while (!p.done()) funcs.push(parseHFunc(p));
  return { strings, module: { files, bindings, shapes, icSites, envLayouts, evalContracts, assumptions, heapLocs, generic, funcs } };
};

const printLInst = (inst: LInst, c: Ctx): string =>
  `${printResult(inst.result)}${lOpSch.bare.print(inst.op, c)} ${S.span.print(inst.span, c)}`;

const printLFunc = (f: LFunc, c: Ctx): string => {
  const lines: string[] = [
    `func fn${f.id} name=${symbolSch.print(f.name, c)} linkage=${f.linkage} sig=${lSigSch.print(f.sig, c)} kind=${lFuncKindSch.print(f.kind, c)} span=${S.span.print(f.span, c)} {`,
  ];
  f.graph.blocks.forEach((b, i) => {
    lines.push(`b${i}(${b.join.map((p) => `%${p.id}: ${lTypeSch.print(p.ty, c)}`).join(", ")}): ${blockKindSch.print(b.extra, c)}`);
    lines.push(...b.insts.map((inst) => `  ${printLInst(inst, c)}`));
    lines.push(`  ${lTermSch.bare.print(b.term, c)}`);
  });
  lines.push("}");
  return lines.join("\n") + "\n";
};

export const printLir = (strings: readonly string[], m: LModule): string => {
  const c: Ctx = { strings };
  const head =
    "lir\n" +
    stringsTable(strings) +
    table("files", sourceFileSch, m.files, c) +
    table("shapes", shapeSch, m.shapes, c) +
    table("icSites", icSiteSch, m.icSites, c) +
    table("layouts", layoutSch, m.layouts, c) +
    table("staticCells", staticCellSch, m.staticCells, c) +
    table("runtimeFns", runtimeFnSch, m.runtimeFns, c) +
    table("externals", externalSch, m.externals, c) +
    table("resumePoints", resumeSigSch, m.resumePoints, c);
  return head + m.funcs.map((f) => "\n" + printLFunc(f, c)).join("");
};

const parseLFunc = (p: Parser): LFunc => {
  p.word("func");
  const id = funcId(p.id("fn"));
  const name = field(p, "name", symbolSch);
  const linkage = field(p, "linkage", S.enum("internal", "export", "exportC", "exportCxx"));
  const sig = field(p, "sig", lSigSch);
  const kind = field(p, "kind", lFuncKindSch);
  const span = field(p, "span", S.span);
  p.punct("{");
  const blocks: LBlock[] = [];
  while (!p.isPunct("}")) {
    const b = p.id("b");
    if (b !== blocks.length) p.fail(`block b${blocks.length}`);
    const join = parseParams<LType>(p, lTypeSch);
    p.punct(":");
    const extra = blockKindSch.parse(p);
    const insts: LInst[] = [];
    while (!at(p, lTermSch.bare.starts)) {
      const result = parseResult(p);
      const op = lOpSch.bare.parse(p);
      insts.push({ result, span: S.span.parse(p), op });
    }
    blocks.push({ join, insts, term: lTermSch.bare.parse(p), extra });
  }
  p.punct("}");
  return { id, name, linkage, sig, kind, graph: { blocks }, span };
};

export const parseLir = (text: string): WithStrings<LModule> => {
  const p = new Parser(lex(text), []);
  p.word("lir");
  const strings = parseStrings(p);
  p.strings = strings;
  const files = parseTable(p, "files", sourceFileSch);
  const shapes = parseTable(p, "shapes", shapeSch);
  const icSites = parseTable(p, "icSites", icSiteSch);
  const layouts = parseTable(p, "layouts", layoutSch);
  const staticCells = parseTable(p, "staticCells", staticCellSch);
  const runtimeFns = parseTable(p, "runtimeFns", runtimeFnSch);
  const externals = parseTable(p, "externals", externalSch);
  const resumePoints = parseTable(p, "resumePoints", resumeSigSch);
  const funcs: LFunc[] = [];
  while (!p.done()) funcs.push(parseLFunc(p));
  return { strings, module: { files, shapes, icSites, layouts, staticCells, runtimeFns, externals, resumePoints, funcs } };
};
