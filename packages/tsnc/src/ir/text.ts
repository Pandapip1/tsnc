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
  envLayoutSch,
  icSiteSch,
  layoutSch,
  lFuncKindSch,
  lOpSch,
  lSigSch,
  lTermSch,
  lTypeSch,
  resumeLinkSch,
  resumeSigSch,
  resumePointSch,
  runtimeFnSch,
  sourceFileSch,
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

export type WithStrings<M> = { readonly strings: readonly string[]; readonly module: M };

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

const printHFunc = (f: HFunc, c: Ctx): string => {
  const lines: string[] = [];
  lines.push(
    `func fn${f.id} stage=${f.stage} name=${print(S.str, f.name, c)} kind=${print(funcKindSch, f.kind, c)} restParam=${f.restParam} captures=${print(S.list(S.id("bind")), f.captures, c)} span=${print(S.span, f.span, c)} {`,
  );
  lines.push(`  params (${f.params.map((p) => `%${p.id}: ${print(hType, p.ty, c)}`).join(", ")})`);
  const sub = (name: string, sch: Sch, rows: readonly unknown[]): void => {
    if (rows.length === 0) lines.push(`  ${name} []`);
    else lines.push(`  ${name} [`, ...rows.map((r, i) => `    ${print(sch, r, c)}${i < rows.length - 1 ? "," : ""}`), "  ]");
  };
  if (f.stage === "generic") sub("resumePoints", resumePointSch, f.resumePoints);
  else {
    sub("frameStates", frameStateSch, f.frameStates);
    sub("virtualObjects", virtualObjectSch, f.virtualObjects);
  }
  f.graph.blocks.forEach((b, i) => {
    const entry = "entry" in b.extra ? ` entry=${print(resumeLinkSch, b.extra.entry, c)}` : "";
    lines.push(`b${i}: handler=${b.extra.handler === null ? "none" : `b${b.extra.handler}`}${entry}`);
    for (const phi of b.join)
      lines.push(`  %${phi.id} = phi ${print(hType, phi.ty, c)} [${phi.incoming.map((x) => `b${x.from}: %${x.v}`).join(", ")}]`);
    for (const inst of b.insts) lines.push(`  ${printHInst(inst, c)}`);
    lines.push(`  ${opLine(hTermSch, b.term, c)}`);
  });
  lines.push("}");
  return lines.join("\n") + "\n";
};

const printHInst = (inst: HInst, c: Ctx): string =>
  `${inst.result === null ? "" : `%${inst.result} = `}${opLine(hOpSch, inst.op, c)}` +
  `${inst.hint === null ? "" : ` hint=${print(hType, inst.hint, c)}`}` +
  `${"after" in inst && inst.after !== null ? ` after=${print(resumeLinkSch, inst.after, c)}` : ""} ${print(S.span, inst.span, c)}`;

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
  const generic: unknown[] = [];
  while (!p.isWord("funcs")) generic.push(parseHFunc(p));
  p.word("funcs");
  const funcs: unknown[] = [];
  while (!p.done()) funcs.push(parseHFunc(p));
  const module = { files, bindings, shapes, icSites, envLayouts, evalContracts, assumptions, heapLocs, generic, funcs } as unknown as HModule;
  return { strings, module };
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
    ["stage", S.enum("generic", "speculated")],
    ["name", S.str],
    ["kind", funcKindSch],
    ["restParam", S.bool],
    ["captures", S.list(S.id("bind"))],
    ["span", S.span],
  ]);
  p.punct("{");
  p.word("params");
  const params = parseParams(p, hType);
  const stageTables =
    head["stage"] === "generic"
      ? { resumePoints: parseTable(p, "resumePoints", resumePointSch) }
      : { frameStates: parseTable(p, "frameStates", frameStateSch), virtualObjects: parseTable(p, "virtualObjects", virtualObjectSch) };
  const speculated = head["stage"] === "speculated";
  const blocks: unknown[] = [];
  while (!p.isPunct("}")) {
    const b = p.id("b");
    if (b !== blocks.length) p.fail(`block b${blocks.length}`);
    p.punct(":");
    p.word("handler");
    p.punct("=");
    const handler = p.value(S.opt(S.id("b")));
    let extra: Record<string, unknown> = { handler };
    if (speculated) {
      p.word("entry");
      p.punct("=");
      extra = { handler, entry: p.value(resumeLinkSch) };
    }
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
        insts.push(parseHInstRest(p, result, speculated));
      } else if (atWordIn(p, H_TERMS)) term = parseOpLine(p, hTermSch);
      else insts.push(parseHInstRest(p, null, speculated));
    }
    blocks.push({ join, insts, term: term as HTerm, extra });
  }
  p.punct("}");
  const { stage, ...rest } = head;
  return { stage, id, ...rest, params, graph: { blocks }, ...stageTables };
};

const H_TERMS = hTermSch.t === "sum" ? hTermSch.cases.map(([n]) => n) : [];
const atWordIn = (p: Parser, words: readonly string[]): boolean => {
  const t = p.peek();
  return t.k === "word" && words.includes(t.s);
};

const parseHInstRest = (p: Parser, result: number | null, speculated: boolean): unknown => {
  const op = parseOpLine(p, hOpSch);
  let hint: unknown = null;
  let after: unknown = undefined;
  if (p.isWord("hint")) {
    p.word("hint");
    p.punct("=");
    hint = p.value(hType);
  }
  if (p.isWord("after")) {
    p.word("after");
    p.punct("=");
    after = p.value(resumeLinkSch);
  }
  const span = p.value(S.span);
  if (after === undefined) return { result, span, hint, op, ...(speculated && AFTER_NULLABLE.includes(op["op"] as string) ? { after: null } : {}) };
  return { result, span, hint, after, op };
};

const AFTER_NULLABLE: readonly string[] = ["newArray", "intrinsic"];

export const printLir = (strings: readonly string[], m: LModule): string => {
  const c: Ctx = { strings };
  const head =
    "lir\n" +
    stringsTable(strings) +
    table("files", sourceFileSch, m.files, c) +
    table("shapes", shapeSch, m.shapes, c) +
    table("icSites", icSiteSch, m.icSites, c) +
    table("layouts", layoutSch, m.layouts, c) +
    table("runtimeFns", runtimeFnSch, m.runtimeFns, c) +
    table("externals", externalSch, m.externals, c) +
    table("resumePoints", resumeSigSch, m.resumePoints, c);
  return head + m.funcs.map((f) => "\n" + printLFunc(f, c)).join("");
};

const printLFunc = (f: LFunc, c: Ctx): string => {
  const lines: string[] = [];
  lines.push(
    `func fn${f.id} name=${print(symbolSch, f.name, c)} linkage=${f.linkage} sig=${print(lSigSch, f.sig, c)} kind=${print(lFuncKindSch, f.kind, c)} span=${print(S.span, f.span, c)} {`,
  );
  f.graph.blocks.forEach((b, i) => {
    lines.push(`b${i}(${b.join.map((p) => `%${p.id}: ${print(lTypeSch, p.ty, c)}`).join(", ")}): ${print(blockKindSch, b.extra, c)}`);
    for (const inst of b.insts) lines.push(`  ${printLInst(inst, c)}`);
    lines.push(`  ${opLine(lTermSch, b.term, c)}`);
  });
  lines.push("}");
  return lines.join("\n") + "\n";
};

const printLInst = (inst: LInst, c: Ctx): string =>
  `${inst.result === null ? "" : `%${inst.result} = `}${opLine(lOpSch, inst.op, c)} ${print(S.span, inst.span, c)}`;

const L_TERMS = lTermSch.t === "sum" ? lTermSch.cases.map(([n]) => n) : [];

export const parseLir = (text: string): WithStrings<LModule> => {
  const p = new Parser(lex(text), []);
  p.word("lir");
  const strings = parseStrings(p);
  p.strings = strings;
  const files = parseTable(p, "files", sourceFileSch);
  const shapes = parseTable(p, "shapes", shapeSch);
  const icSites = parseTable(p, "icSites", icSiteSch);
  const layouts = parseTable(p, "layouts", layoutSch);
  const runtimeFns = parseTable(p, "runtimeFns", runtimeFnSch);
  const externals = parseTable(p, "externals", externalSch);
  const resumePoints = parseTable(p, "resumePoints", resumeSigSch);
  const funcs: unknown[] = [];
  while (!p.done()) funcs.push(parseLFunc(p));
  const module = { files, shapes, icSites, layouts, runtimeFns, externals, resumePoints, funcs } as unknown as LModule;
  return { strings, module };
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
      if (atWordIn(p, L_TERMS)) {
        term = parseOpLine(p, lTermSch);
        continue;
      }
      let result: number | null = null;
      if (p.isId("%")) {
        result = p.id("%");
        p.punct("=");
      }
      const op = parseOpLine(p, lOpSch);
      insts.push({ result, span: p.value(S.span), op });
    }
    blocks.push({ join, insts, term, extra });
  }
  p.punct("}");
  return { id, ...head, graph: { blocks } };
};
