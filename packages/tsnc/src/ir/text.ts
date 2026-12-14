import { lex, Parser, print, printFields, S } from "./codec.js";
import type { Ctx, Fields, Sch } from "./codec.js";
import type { HFunc, HInst, HModule, HTerm, HType } from "./hir.js";
import { PRIM_NONEMPTY, PRIM_EMPTY } from "./hir.js";
import type { LFunc, LInst, LModule } from "./lir.js";
import {
  assumptionSch,
  bindingSch,
  blockKindSch,
  contractSch,
  externalSch,
  frameStateSch,
  funcKindSch,
  heapLocSch,
  hOpSch,
  hTermSch,
  hTypeSch,
  icSiteSch,
  intrinsicSch,
  layoutSch,
  lFuncKindSch,
  LOP_NAMES,
  lOpSch,
  lSigSch,
  lTermSch,
  lTypeSch,
  resumePointSch,
  runtimeFnSch,
  shapeSch,
  symbolSch,
  virtualObjectSch,
} from "./schemas.js";

const isTop = (t: HType, prims: number): boolean => t.k === "js" && t.prims === prims && t.obj?.k === "anyObject";

const hType: Sch = {
  t: "custom",
  print: (v, c) => {
    const t = v as HType;
    if (isTop(t, PRIM_NONEMPTY)) return "value";
    if (isTop(t, PRIM_NONEMPTY | PRIM_EMPTY)) return "valueOrEmpty";
    return print(hTypeSch, t, c);
  },
  parse: (p) => {
    if (p.isWord("value")) {
      p.word();
      return { k: "js", prims: PRIM_NONEMPTY, obj: { k: "anyObject" } };
    }
    if (p.isWord("valueOrEmpty")) {
      p.word();
      return { k: "js", prims: PRIM_NONEMPTY | PRIM_EMPTY, obj: { k: "anyObject" } };
    }
    return p.value(hTypeSch);
  },
  starts: () => true,
};

const intrinsic = intrinsicSch(LOP_NAMES);
const table = (name: string, sch: Sch, rows: readonly unknown[], c: Ctx): string =>
  rows.length === 0 ? `${name} []\n` : `${name} [\n${rows.map((r) => `  ${print(sch, r, c)}`).join(",\n")}\n]\n`;
const parseTable = <T>(p: Parser, name: string, sch: Sch): T[] => {
  p.word(name);
  return p.value(S.list(sch)) as T[];
};

const stringsTable = (strings: readonly string[]): string =>
  strings.length === 0 ? "strings []\n" : `strings [\n${strings.map((s) => `  s${JSON.stringify(s)}`).join(",\n")}\n]\n`;
const parseStrings = (p: Parser): string[] => {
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

const casesWithout = (sch: Sch, tag: string, drop: string): Sch => {
  if (sch.t !== "sum") return sch;
  return { ...sch, cases: sch.cases.map(([name, fields]) => [name, name === tag ? fields.filter(([n]) => n !== drop) : fields] as const) };
};

const opLine = (sch: Sch, v: unknown, c: Ctx): string => {
  if (sch.t !== "sum") return print(sch, v, c);
  const tag = (v as Record<string, unknown>)[sch.tag] as string;
  const fields: Fields = sch.cases.find(([n]) => n === tag)?.[1] ?? [];
  return fields.length === 0 ? tag : `${tag} ${printFields(fields, v, c)}`;
};
const parseOpLine = (p: Parser, sch: Sch): Record<string, unknown> => {
  if (sch.t !== "sum") throw new Error("op schema must be a sum");
  const tag = p.word();
  const fields = sch.cases.find(([n]) => n === tag)?.[1];
  if (fields === undefined) p.fail(`an op name, not ${tag}`);
  return { [sch.tag]: tag, ...p.fields(fields) };
};

export const printHir = (m: HModule): string => {
  const c: Ctx = { strings: m.strings };
  const head =
    "hir\n" +
    stringsTable(m.strings) +
    table("shapes", shapeSch, m.shapes, c) +
    table("icSites", icSiteSch, m.icSites, c) +
    table("evalContracts", contractSch, m.evalContracts, c) +
    table("assumptions", assumptionSch, m.assumptions, c) +
    table("heapLocs", heapLocSch, m.heapLocs, c) +
    table("intrinsics", intrinsic, m.intrinsics, c);
  return head + m.funcs.map((f) => "\n" + printHFunc(f, c)).join("");
};

const printHFunc = (f: HFunc, c: Ctx): string => {
  const lines: string[] = [];
  lines.push(
    `func fn${f.id} name=${print(S.str, f.name, c)} kind=${print(funcKindSch, f.kind, c)} restParam=${f.restParam} span=${print(S.span, f.span, c)} {`,
  );
  lines.push(`  params (${f.params.map((p) => `%${p.id}: ${print(hType, p.ty, c)}`).join(", ")})`);
  const sub = (name: string, sch: Sch, rows: readonly unknown[]): void => {
    if (rows.length === 0) lines.push(`  ${name} []`);
    else lines.push(`  ${name} [`, ...rows.map((r, i) => `    ${print(sch, r, c)}${i < rows.length - 1 ? "," : ""}`), "  ]");
  };
  sub("frameStates", frameStateSch, f.frameStates);
  sub("virtualObjects", virtualObjectSch, f.virtualObjects);
  sub("resumePoints", resumePointSch, f.resumePoints);
  sub("bindings", bindingSch, f.bindings);
  f.graph.blocks.forEach((b, i) => {
    lines.push(`b${i}: handler=${b.extra.handler === null ? "none" : `b${b.extra.handler}`}`);
    for (const phi of b.join)
      lines.push(`  %${phi.id} = phi ${print(hType, phi.ty, c)} [${phi.incoming.map((x) => `b${x.from}: %${x.v}`).join(", ")}]`);
    for (const inst of b.insts) lines.push(`  ${printHInst(inst, c)}`);
    lines.push(`  ${opLine(hTermSch, b.term, c)}`);
  });
  lines.push("}");
  return lines.join("\n") + "\n";
};

const printHInst = (inst: HInst, c: Ctx): string =>
  `${inst.result === null ? "" : `%${inst.result} = `}${opLine(hOpSch, inst.op, c)}${inst.hint === null ? "" : ` hint=${print(hType, inst.hint, c)}`} ; ${print(S.span, inst.span, c)}`;

export const parseHir = (text: string): HModule => {
  const p = new Parser(lex(text), []);
  p.word("hir");
  const strings = parseStrings(p);
  p.strings = strings;
  const shapes = parseTable(p, "shapes", shapeSch);
  const icSites = parseTable(p, "icSites", icSiteSch);
  const evalContracts = parseTable(p, "evalContracts", contractSch);
  const assumptions = parseTable(p, "assumptions", assumptionSch);
  const heapLocs = parseTable(p, "heapLocs", heapLocSch);
  const intrinsics = parseTable(p, "intrinsics", intrinsic);
  const funcs: unknown[] = [];
  while (!p.done()) funcs.push(parseHFunc(p));
  return { strings, shapes, icSites, evalContracts, assumptions, heapLocs, intrinsics, funcs } as unknown as HModule;
};

const parseParams = (p: Parser, ty: Sch): { id: number; ty: unknown }[] => {
  p.punct("(");
  const params: { id: number; ty: unknown }[] = [];
  while (!p.isPunct(")")) {
    const id = p.id("%");
    p.punct(":");
    params.push({ id, ty: p.value(ty) });
    if (!p.isPunct(")")) p.punct(",");
  }
  p.punct(")");
  return params;
};

const parseHFunc = (p: Parser): unknown => {
  p.word("func");
  const id = p.id("fn");
  const head = p.fields([
    ["name", S.str],
    ["kind", funcKindSch],
    ["restParam", S.bool],
    ["span", S.span],
  ]);
  p.punct("{");
  p.word("params");
  const params = parseParams(p, hType);
  const frameStates = parseTable(p, "frameStates", frameStateSch);
  const virtualObjects = parseTable(p, "virtualObjects", virtualObjectSch);
  const resumePoints = parseTable(p, "resumePoints", resumePointSch);
  const bindings = parseTable(p, "bindings", bindingSch);
  const blocks: unknown[] = [];
  while (!p.isPunct("}")) {
    const b = p.id("b");
    if (b !== blocks.length) p.fail(`block b${blocks.length}`);
    p.punct(":");
    p.word("handler");
    p.punct("=");
    const handler = p.value(S.opt(S.id("b")));
    const join: unknown[] = [];
    const insts: unknown[] = [];
    while (p.isId("%") && p.isWord("phi", 2)) {
      const pid = p.id("%");
      p.punct("=");
      p.word("phi");
      const ty = p.value(hType);
      p.punct("[");
      const incoming: unknown[] = [];
      while (!p.isPunct("]")) {
        const from = p.id("b");
        p.punct(":");
        incoming.push({ from, v: p.id("%") });
        if (!p.isPunct("]")) p.punct(",");
      }
      p.punct("]");
      join.push({ id: pid, ty, incoming });
    }
    let term: unknown = null;
    while (term === null) {
      if (p.isId("%")) {
        const result = p.id("%");
        p.punct("=");
        insts.push(parseHInstRest(p, result));
      } else if (atWordIn(p, H_TERMS)) {
        term = parseOpLine(p, hTermSch);
      } else insts.push(parseHInstRest(p, null));
    }
    blocks.push({ join, insts, term: term as HTerm, extra: { handler } });
  }
  p.punct("}");
  return { id, ...head, params, graph: { blocks }, frameStates, virtualObjects, resumePoints, bindings };
};

const H_TERMS = hTermSch.t === "sum" ? hTermSch.cases.map(([n]) => n) : [];
const atWordIn = (p: Parser, words: readonly string[]): boolean => {
  const t = p.peek();
  return t.k === "word" && words.includes(t.s);
};

const parseHInstRest = (p: Parser, result: number | null): unknown => {
  const op = parseOpLine(p, hOpSch);
  let hint: unknown = null;
  if (p.isWord("hint")) {
    p.word("hint");
    p.punct("=");
    hint = p.value(hType);
  }
  p.punct(";");
  const span = p.value(S.span);
  return { result, span, hint, op };
};

export const printLir = (m: LModule): string => {
  const c: Ctx = { strings: m.strings };
  const head =
    "lir\n" +
    stringsTable(m.strings) +
    table("shapes", shapeSch, m.shapes, c) +
    table("icSites", icSiteSch, m.icSites, c) +
    table("layouts", layoutSch, m.layouts, c) +
    table("runtimeFns", runtimeFnSch, m.runtimeFns, c) +
    table("externals", externalSch, m.externals, c) +
    table("intrinsics", intrinsic, m.intrinsics, c);
  return head + m.funcs.map((f) => "\n" + printLFunc(f, c)).join("");
};

const lTermNoResult = casesWithout(lTermSch, "invoke", "result");

const printLFunc = (f: LFunc, c: Ctx): string => {
  const lines: string[] = [];
  lines.push(
    `func fn${f.id} name=${print(symbolSch, f.name, c)} linkage=${f.linkage} sig=${print(lSigSch, f.sig, c)} kind=${print(lFuncKindSch, f.kind, c)} span=${print(S.span, f.span, c)} {`,
  );
  f.graph.blocks.forEach((b, i) => {
    lines.push(`b${i}(${b.join.map((p) => `%${p.id}: ${print(lTypeSch, p.ty, c)}`).join(", ")}): ${print(blockKindSch, b.extra, c)}`);
    for (const inst of b.insts) lines.push(`  ${printLInst(inst, c)}`);
    const t = b.term;
    const prefix = t.t === "invoke" && t.result !== null ? `%${t.result} = ` : "";
    lines.push(`  ${prefix}${opLine(lTermNoResult, t, c)}`);
  });
  lines.push("}");
  return lines.join("\n") + "\n";
};

const printLInst = (inst: LInst, c: Ctx): string =>
  `${inst.result === null ? "" : `%${inst.result} = `}${opLine(lOpSch, inst.op, c)} ; ${print(S.span, inst.span, c)}`;

const L_TERMS = lTermSch.t === "sum" ? lTermSch.cases.map(([n]) => n) : [];

export const parseLir = (text: string): LModule => {
  const p = new Parser(lex(text), []);
  p.word("lir");
  const strings = parseStrings(p);
  p.strings = strings;
  const shapes = parseTable(p, "shapes", shapeSch);
  const icSites = parseTable(p, "icSites", icSiteSch);
  const layouts = parseTable(p, "layouts", layoutSch);
  const runtimeFns = parseTable(p, "runtimeFns", runtimeFnSch);
  const externals = parseTable(p, "externals", externalSch);
  const intrinsics = parseTable(p, "intrinsics", intrinsic);
  const funcs: unknown[] = [];
  while (!p.done()) funcs.push(parseLFunc(p));
  return { strings, shapes, icSites, layouts, runtimeFns, externals, intrinsics, funcs } as unknown as LModule;
};

const parseLFunc = (p: Parser): unknown => {
  p.word("func");
  const id = p.id("fn");
  const head = p.fields([
    ["name", symbolSch],
    ["linkage", S.enum("internal", "export", "exportC", "exportCxx")],
    ["sig", lSigSch],
    ["kind", lFuncKindSch],
    ["span", S.span],
  ]);
  p.punct("{");
  const blocks: unknown[] = [];
  while (!p.isPunct("}")) {
    const b = p.id("b");
    if (b !== blocks.length) p.fail(`block b${blocks.length}`);
    const join = parseParams(p, lTypeSch);
    p.punct(":");
    const extra = p.value(blockKindSch);
    const insts: unknown[] = [];
    let term: unknown = null;
    while (term === null) {
      let result: number | null = null;
      if (p.isId("%")) {
        result = p.id("%");
        p.punct("=");
      }
      if (atWordIn(p, L_TERMS)) {
        const parsed = parseOpLine(p, lTermNoResult);
        if (parsed["t"] !== "invoke" && result !== null) p.fail("an invoke after a result");
        term = parsed["t"] === "invoke" ? { t: "invoke", result, ...withoutTag(parsed) } : parsed;
        continue;
      }
      const op = parseOpLine(p, lOpSch);
      p.punct(";");
      insts.push({ result, span: p.value(S.span), op });
    }
    blocks.push({ join, insts, term, extra });
  }
  p.punct("}");
  return { id, ...head, graph: { blocks } };
};

const withoutTag = (r: Record<string, unknown>): Record<string, unknown> => {
  const { t: _t, ...rest } = r;
  return rest;
};
