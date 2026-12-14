import { PRIM_KINDS, primKinds, primSet } from "./hir.js";
import type { PrimKind, PrimSet } from "./hir.js";
import { blockId, fileId, stringId, valueId } from "./skeleton.js";
import type { BlockId, Span, StringId, ValueId } from "./skeleton.js";

export type Ctx = { readonly strings: readonly string[] };

export type Sch<T> = {
  readonly atomic?: boolean;
  readonly print: (v: T, c: Ctx) => string;
  readonly parse: (p: Parser) => T;
  readonly starts: (t: Tok) => boolean;
  readonly is: (v: unknown) => v is T;
};

export type Dep<T> = { readonly dep: (record: Readonly<Record<string, unknown>>) => Sch<T>; readonly atomic: true };

type AnySch = Sch<any>;
type AnyDep = Dep<any>;
export type Field = readonly [string, AnySch | AnyDep];
type FieldT<S> = S extends Sch<infer T> ? T : S extends Dep<infer T> ? T : never;
export type RecOf<F extends readonly Field[]> = { readonly [E in F[number] as E[0]]: FieldT<E[1]> };
export type Case = readonly [string, readonly Field[]];
export type SumOf<Tag extends string, C extends readonly Case[]> = {
  [E in C[number] as E[0]]: { readonly [P in Tag]: E[0] } & RecOf<E[1]>;
}[C[number][0]];
export type SchT<S> = S extends Sch<infer T> ? T : never;
export type SumSch<T> = Sch<T> & { readonly bare: Sch<T> };

const CANONICAL_NAN = 0x7ff8_0000_0000_0000n;

const f64FromBits = (bits: bigint): number => {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, BigInt.asUintN(64, bits));
  return view.getFloat64(0);
};
const bitsFromF64 = (d: number): bigint => {
  if (Number.isNaN(d)) return CANONICAL_NAN;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, d);
  return view.getBigUint64(0);
};

const CANONICAL_NAN32 = 0x7fc0_0000n;
const f32FromBits = (bits: bigint): number => {
  const view = new DataView(new ArrayBuffer(4));
  view.setUint32(0, Number(BigInt.asUintN(32, bits)));
  return view.getFloat32(0);
};
const bitsFromF32 = (d: number): bigint => {
  if (Number.isNaN(d)) return CANONICAL_NAN32;
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, d);
  return BigInt(view.getUint32(0));
};


const isObj = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

const fieldSch = (f: AnySch | AnyDep, record: Readonly<Record<string, unknown>>): AnySch => ("dep" in f ? f.dep(record) : f);

const printFieldList = (fields: readonly Field[], v: Readonly<Record<string, unknown>>, c: Ctx): string =>
  fields.map(([name, f]) => `${name}=${fieldSch(f, v).print(v[name], c)}`).join(" ");

const parseFieldList = (p: Parser, fields: readonly Field[], prior: Readonly<Record<string, unknown>> = {}): Record<string, unknown> => {
  const r: Record<string, unknown> = { ...prior };
  for (const [name, f] of fields) {
    p.word(name);
    p.punct("=");
    r[name] = fieldSch(f, r).parse(p);
  }
  return r;
};

const sch = <T>(s: Sch<T>): Sch<T> => s;

const positionalCount = (fields: readonly Field[]): number => {
  const k = fields.findIndex(([, fs]) => fs.atomic !== true);
  return k < 0 ? fields.length : k;
};

const parsePositional = (p: Parser, fields: readonly Field[]): Record<string, unknown> => {
  const k = positionalCount(fields);
  const r: Record<string, unknown> = {};
  fields.slice(0, k).forEach(([name, fs], i) => {
    const named = p.isWord(name) && p.isPunct("=", 1);
    if (i > 0 && !named) p.punct(",");
    if (named) {
      p.word(name);
      p.punct("=");
    }
    r[name] = fieldSch(fs, r).parse(p);
  });
  return { ...r, ...parseFieldList(p, fields.slice(k), r) };
};

const fromRecord = <T>(r: Record<string, unknown>): T => r as T;

export const S = {
  int: sch<number>({
    atomic: true,
    print: (v: number) => String(v),
    parse: (p: Parser) => p.int(),
    starts: (t: Tok) => t.k === "num",
    is: (v: unknown): v is number => typeof v === "number",
  }),
  nums: <const N extends number>(...ns: readonly N[]): Sch<N> => ({
    atomic: true,
    print: (v) => String(v),
    parse: (p) => {
      const n = p.int();
      return ns.find((x) => x === n) ?? p.fail(`one of ${ns.join("|")}`);
    },
    starts: (t) => t.k === "num",
    is: (v): v is N => ns.some((x) => x === v),
  }),
  bigint: sch<bigint>({
    atomic: true,
    print: (v: bigint) => v.toString(),
    parse: (p: Parser) => {
      const t = p.next();
      if (t.k !== "num" || !/^-?\d+$/.test(t.s)) p.fail("an integer");
      return BigInt(t.s);
    },
    starts: (t: Tok) => t.k === "num",
    is: (v: unknown): v is bigint => typeof v === "bigint",
  }),
  bool: sch<boolean>({
    atomic: true,
    print: (v: boolean) => (v ? "true" : "false"),
    parse: (p: Parser) => {
      const w = p.word();
      if (w !== "true" && w !== "false") p.fail("true or false");
      return w === "true";
    },
    starts: (t: Tok) => t.k === "word" && (t.s === "true" || t.s === "false"),
    is: (v: unknown): v is boolean => typeof v === "boolean",
  }),
  enum: <const L extends string>(...of: readonly L[]): Sch<L> => ({
    atomic: true,
    print: (v) => (IDENT.test(v) ? v : JSON.stringify(v)),
    parse: (p) => {
      const t = p.next();
      return (t.k === "word" || t.k === "text" ? of.find((x) => x === t.s) : undefined) ?? p.fail(`one of ${of.join("|")}`);
    },
    starts: (t) => (t.k === "word" || t.k === "text") && of.some((x) => x === t.s),
    is: (v): v is L => of.some((x) => x === v),
  }),
  id: <B extends number>(prefix: string, mk: (n: number) => B): Sch<B> => ({
    atomic: true,
    print: (v) => (prefix === "%" ? `%${v}` : `${prefix}${v}`),
    parse: (p) => mk(p.id(prefix)),
    starts: (t) => idOf(t, prefix) !== null,
    is: (v): v is B => typeof v === "number",
  }),
  str: sch<StringId>({
    atomic: true,
    print: (v: StringId, c: Ctx) => {
      const s = c.strings[v];
      return s === undefined ? `str${v}` : `s${JSON.stringify(s)}`;
    },
    parse: (p: Parser) => {
      if (p.isId("str")) return stringId(p.id("str"));
      const s = p.sstr();
      const i = p.strings.indexOf(s);
      if (i < 0) p.fail(`an interned string ${JSON.stringify(s)}`);
      return stringId(i);
    },
    starts: (t: Tok) => t.k === "sstr" || idOf(t, "str") !== null,
    is: (v: unknown): v is StringId => typeof v === "number",
  }),
  text: sch<string>({
    atomic: true,
    print: (v: string) => JSON.stringify(v),
    parse: (p: Parser) => {
      const t = p.next();
      if (t.k !== "text") p.fail("a quoted text");
      return t.s;
    },
    starts: (t: Tok) => t.k === "text",
    is: (v: unknown): v is string => typeof v === "string",
  }),
  f64bits: sch<bigint>({
    atomic: true,
    print: (v: bigint) => {
      const d = f64FromBits(v);
      return Number.isNaN(d) ? "NaN" : Object.is(d, -0) ? "-0" : String(d);
    },
    parse: (p: Parser) => {
      const t = p.next();
      if (t.k === "word" && t.s === "NaN") return CANONICAL_NAN;
      if (t.k !== "num") p.fail("a number");
      return bitsFromF64(Number(t.s));
    },
    starts: (t: Tok) => t.k === "num" || (t.k === "word" && t.s === "NaN"),
    is: (v: unknown): v is bigint => typeof v === "bigint",
  }),
  f32bits: sch<bigint>({
    atomic: true,
    print: (v: bigint) => {
      const d = f32FromBits(v);
      if (Number.isNaN(d)) return "NaN";
      if (Object.is(d, -0)) return "-0";
      for (let k = 1; k <= 9; k++) {
        const t = Number(d.toPrecision(k));
        if (Math.fround(t) === d) return String(t);
      }
      return String(d);
    },
    parse: (p: Parser) => {
      const t = p.next();
      if (t.k === "word" && t.s === "NaN") return CANONICAL_NAN32;
      if (t.k !== "num") p.fail("a number");
      const d = Number(t.s);
      if (Math.fround(d) !== d) p.fail("a float32 value");
      return bitsFromF32(d);
    },
    starts: (t: Tok) => t.k === "num" || (t.k === "word" && t.s === "NaN"),
    is: (v: unknown): v is bigint => typeof v === "bigint",
  }),
  prims: sch<PrimSet>({
    print: (v: PrimSet) => `{${primKinds(v).join(",")}}`,
    parse: (p: Parser) => {
      p.punct("{");
      const kinds: PrimKind[] = [];
      while (!p.isPunct("}")) {
        const w = p.word();
        const k = PRIM_KINDS.find((x) => x === w);
        if (k === undefined) p.fail("a primitive kind");
        kinds.push(k);
        if (!p.isPunct("}")) p.punct(",");
      }
      p.punct("}");
      return primSet(kinds);
    },
    starts: (t: Tok) => t.k === "punct" && t.s === "{",
    is: (v: unknown): v is PrimSet => typeof v === "number",
  }),
  span: sch<Span>({
    print: (v: Span) => `@${v.file}:${v.start}..${v.end}`,
    parse: (p: Parser): Span => {
      p.punct("@");
      const file = fileId(p.int());
      p.punct(":");
      const start = p.int();
      p.punct(".");
      p.punct(".");
      const end = p.int();
      return { file, start, end };
    },
    starts: (t: Tok) => t.k === "punct" && t.s === "@",
    is: (v: unknown): v is Span => isObj(v),
  }),
  none: sch<null>({
    atomic: true,
    print: () => "none",
    parse: (p: Parser) => {
      p.word("none");
      return null;
    },
    starts: (t: Tok) => t.k === "word" && t.s === "none",
    is: (v: unknown): v is null => v === null,
  }),
  opt: <T>(of: Sch<T>): Sch<T | null> => ({
    atomic: of.atomic === true,
    print: (v, c) => (v === null ? "none" : of.print(v, c)),
    parse: (p) => {
      if (p.isWord("none") && !of.starts(p.peek())) {
        p.word("none");
        return null;
      }
      return of.parse(p);
    },
    starts: (t) => (t.k === "word" && t.s === "none") || of.starts(t),
    is: (v): v is T | null => v === null || of.is(v),
  }),
  list: <T>(of: Sch<T>): Sch<readonly T[]> => ({
    print: (v, c) => `[${v.map((x) => of.print(x, c)).join(", ")}]`,
    parse: (p) => {
      p.punct("[");
      const xs: T[] = [];
      while (!p.isPunct("]")) {
        xs.push(of.parse(p));
        if (!p.isPunct("]")) p.punct(",");
      }
      p.punct("]");
      return xs;
    },
    starts: (t) => t.k === "punct" && t.s === "[",
    is: (v): v is readonly T[] => Array.isArray(v),
  }),
  rec: <const F extends readonly Field[]>(...fields: F): Sch<RecOf<F>> => ({
    print: (v, c) => `(${printFieldList(fields, v, c)})`,
    parse: (p) => {
      p.punct("(");
      const r = parseFieldList(p, fields);
      p.punct(")");
      return fromRecord<RecOf<F>>(r);
    },
    starts: (t) => t.k === "punct" && t.s === "(",
    is: (v): v is RecOf<F> => isObj(v),
  }),
  sum: <const Tag extends string, const C extends readonly Case[]>(tag: Tag, ...cases: C): SumSch<SumOf<Tag, C>> => {
    const printWith = (v: SumOf<Tag, C>, c: Ctx, open: string, close: string): string => {
      if (!isObj(v)) throw new ParseError("a sum value must be an object");
      const name = v[tag];
      const fields = cases.find(([n]) => n === name)?.[1] ?? [];
      return fields.length === 0 ? String(name) : `${String(name)}${open}${printFieldList(fields, v, c)}${close}`;
    };
    const printBare = (v: SumOf<Tag, C>, c: Ctx): string => {
      if (!isObj(v)) throw new ParseError("a sum value must be an object");
      const name = v[tag];
      const fields = cases.find(([n]) => n === name)?.[1] ?? [];
      const k = positionalCount(fields);
      const positional = fields.slice(0, k).map(([fname, fs]) => fieldSch(fs, v).print(v[fname], c));
      const named = printFieldList(fields.slice(k), v, c);
      return [String(name), positional.join(", "), named].filter((x) => x !== "").join(" ");
    };
    const parseWith = (p: Parser, bare: boolean): SumOf<Tag, C> => {
      const name = p.word();
      const hit = cases.find(([n]) => n === name) ?? p.fail(`a ${tag} tag`);
      if (hit[1].length === 0) return fromRecord<SumOf<Tag, C>>({ [tag]: name });
      if (!bare) p.punct("(");
      const r = { [tag]: name, ...(bare ? parsePositional(p, hit[1]) : parseFieldList(p, hit[1])) };
      if (!bare) p.punct(")");
      return fromRecord<SumOf<Tag, C>>(r);
    };
    const starts = (t: Tok): boolean => t.k === "word" && cases.some(([n]) => n === t.s);
    const is = (v: unknown): v is SumOf<Tag, C> => isObj(v) && cases.some(([n]) => n === v[tag]);
    return {
      print: (v, c) => printWith(v, c, "(", ")"),
      parse: (p) => parseWith(p, false),
      starts,
      is,
      bare: { print: printBare, parse: (p) => parseWith(p, true), starts, is },
    };
  },
  or: <A, B>(a: Sch<A>, b: Sch<B>): Sch<A | B> => ({
    atomic: a.atomic === true && b.atomic === true,
    print: (v, c) => {
      if (a.is(v)) return a.print(v, c);
      if (b.is(v)) return b.print(v, c);
      throw new ParseError("value fits neither alternative");
    },
    parse: (p) => (a.starts(p.peek()) ? a.parse(p) : b.parse(p)),
    starts: (t) => a.starts(t) || b.starts(t),
    is: (v): v is A | B => a.is(v) || b.is(v),
  }),
  lazy: <T>(get: () => Sch<T>): Sch<T> => ({
    print: (v, c) => get().print(v, c),
    parse: (p) => get().parse(p),
    starts: (t) => get().starts(t),
    is: (v): v is T => get().is(v),
  }),
  dep: <T>(dep: (record: Readonly<Record<string, unknown>>) => Sch<T>): Dep<T> => ({ dep, atomic: true }),
  edge: sch<{ readonly to: BlockId }>({
    atomic: true,
    print: (v: { readonly to: BlockId }) => `b${v.to}`,
    parse: (p: Parser) => ({ to: blockId(p.id("b")) }),
    starts: (t: Tok) => idOf(t, "b") !== null,
    is: (v: unknown): v is { readonly to: BlockId } => isObj(v),
  }),
  edgeArgs: sch<{ readonly to: BlockId; readonly args: readonly ValueId[] }>({
    atomic: true,
    print: (v: { readonly to: BlockId; readonly args: readonly ValueId[] }) => `b${v.to}(${v.args.map((a) => `%${a}`).join(", ")})`,
    parse: (p: Parser) => {
      const to = blockId(p.id("b"));
      p.punct("(");
      const args: ValueId[] = [];
      while (!p.isPunct(")")) {
        args.push(valueId(p.id("%")));
        if (!p.isPunct(")")) p.punct(",");
      }
      p.punct(")");
      return { to, args };
    },
    starts: (t: Tok) => idOf(t, "b") !== null,
    is: (v: unknown): v is { readonly to: BlockId; readonly args: readonly ValueId[] } => isObj(v),
  }),
};

export const f = <const K extends string, T>(k: K, s: Sch<T> | Dep<T>): readonly [K, Sch<T> | Dep<T>] => [k, s];
export const c = <const N extends string, const F extends readonly Field[]>(name: N, ...fields: F): readonly [N, F] => [name, fields];

export const printFields = printFieldList;
export const parseFields = parseFieldList;

export type Tok =
  | { readonly k: "word"; readonly s: string }
  | { readonly k: "num"; readonly s: string }
  | { readonly k: "pct"; readonly n: number }
  | { readonly k: "sstr"; readonly s: string }
  | { readonly k: "text"; readonly s: string }
  | { readonly k: "punct"; readonly s: string }
  | { readonly k: "eof" };

export class ParseError extends Error {}

const STRING_RE = /"(?:[^"\\\n]|\\.)*"/y;

const jsonString = (s: string, at: number): string => {
  try {
    return JSON.parse(s) as string;
  } catch {
    throw new ParseError(`bad string at ${at}`);
  }
};
const NUM_RE = /-?(?:Infinity|\d+(?:\.\d+)?(?:e[+-]?\d+)?)/y;
const WORD_RE = /[A-Za-z_][A-Za-z0-9_]*/y;

export const lex = (text: string): Tok[] => {
  const toks: Tok[] = [];
  let i = 0;
  const at = (re: RegExp): string | null => {
    re.lastIndex = i;
    const m = re.exec(text);
    return m === null ? null : m[0];
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === " " || ch === "\n" || ch === "\t" || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "%") {
      const m = /%(\d+)/y;
      m.lastIndex = i;
      const r = m.exec(text);
      if (r === null) throw new ParseError(`bad value id at ${i}`);
      toks.push({ k: "pct", n: Number(r[1]) });
      i += r[0].length;
      continue;
    }
    if (ch === "s" && text[i + 1] === '"') {
      i += 1;
      const s = at(STRING_RE);
      if (s === null) throw new ParseError(`bad string at ${i}`);
      toks.push({ k: "sstr", s: jsonString(s, i) });
      i += s.length;
      continue;
    }
    if (ch === '"') {
      const s = at(STRING_RE);
      if (s === null) throw new ParseError(`bad string at ${i}`);
      toks.push({ k: "text", s: jsonString(s, i) });
      i += s.length;
      continue;
    }
    const num = at(NUM_RE);
    if (num !== null) {
      toks.push({ k: "num", s: num });
      i += num.length;
      continue;
    }
    const word = at(WORD_RE);
    if (word !== null) {
      toks.push({ k: "word", s: word });
      i += word.length;
      continue;
    }
    if ("()[]{}=,:;@.".includes(ch)) {
      toks.push({ k: "punct", s: ch });
      i += 1;
      continue;
    }
    throw new ParseError(`unexpected ${JSON.stringify(ch)} at ${i}`);
  }
  toks.push({ k: "eof" });
  return toks;
};

const idOf = (tok: Tok, p: string): number | null => {
  if (p === "%") return tok.k === "pct" ? tok.n : null;
  if (tok.k !== "word" || !tok.s.startsWith(p)) return null;
  const rest = tok.s.slice(p.length);
  return /^\d+$/.test(rest) ? Number(rest) : null;
};

export class Parser {
  private pos = 0;
  constructor(
    private readonly toks: readonly Tok[],
    public strings: readonly string[],
  ) {}

  peek(offset = 0): Tok {
    return this.toks[Math.min(this.pos + offset, this.toks.length - 1)]!;
  }
  next(): Tok {
    const t = this.peek();
    this.pos += 1;
    return t;
  }
  fail(what: string): never {
    throw new ParseError(`expected ${what}, found ${JSON.stringify(this.peek())} at token ${this.pos}`);
  }
  isPunct(s: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t.k === "punct" && t.s === s;
  }
  isWord(s: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t.k === "word" && t.s === s;
  }
  punct(s: string): void {
    if (!this.isPunct(s)) this.fail(`"${s}"`);
    this.pos += 1;
  }
  word(s?: string): string {
    const t = this.peek();
    if (t.k !== "word" || (s !== undefined && t.s !== s)) this.fail(s === undefined ? "a word" : `"${s}"`);
    this.pos += 1;
    return t.s;
  }
  int(): number {
    const t = this.next();
    if (t.k !== "num" || !/^-?\d+$/.test(t.s)) this.fail("an integer");
    return Number(t.s);
  }
  id(p: string): number {
    const n = idOf(this.peek(), p);
    if (n === null) this.fail(`an id with prefix ${p}`);
    this.pos += 1;
    return n;
  }
  isId(p: string, offset = 0): boolean {
    return idOf(this.peek(offset), p) !== null;
  }
  sstr(): string {
    const t = this.next();
    if (t.k !== "sstr") this.fail("a string");
    return t.s;
  }
  done(): boolean {
    return this.peek().k === "eof";
  }
}
