export type Fields = readonly (readonly [string, Sch])[];

export type Sch =
  | { readonly t: "int" }
  | { readonly t: "bigint" }
  | { readonly t: "bool" }
  | { readonly t: "enum"; readonly of: readonly string[] }
  | { readonly t: "id"; readonly p: string }
  | { readonly t: "str" }
  | { readonly t: "text" }
  | { readonly t: "f64bits" }
  | { readonly t: "f32bits" }
  | { readonly t: "prims" }
  | { readonly t: "span" }
  | { readonly t: "lit"; readonly v: number }
  | { readonly t: "opt"; readonly of: Sch }
  | { readonly t: "list"; readonly of: Sch }
  | { readonly t: "rec"; readonly f: Fields }
  | { readonly t: "sum"; readonly tag: string; readonly cases: readonly (readonly [string, Fields])[] }
  | { readonly t: "or"; readonly of: readonly Sch[] }
  | { readonly t: "edge"; readonly args: boolean }
  | { readonly t: "lazy"; readonly get: () => Sch }
  | { readonly t: "dep"; readonly get: (record: Readonly<Record<string, unknown>>) => Sch }
  | { readonly t: "custom"; readonly print: (v: unknown, c: Ctx) => string; readonly parse: (p: Parser) => unknown; readonly starts: (tok: Tok) => boolean };

export const S = {
  int: { t: "int" } as Sch,
  bigint: { t: "bigint" } as Sch,
  bool: { t: "bool" } as Sch,
  str: { t: "str" } as Sch,
  text: { t: "text" } as Sch,
  f64bits: { t: "f64bits" } as Sch,
  f32bits: { t: "f32bits" } as Sch,
  prims: { t: "prims" } as Sch,
  span: { t: "span" } as Sch,
  enum: (...of: string[]): Sch => ({ t: "enum", of }),
  id: (p: string): Sch => ({ t: "id", p }),
  lit: (v: number): Sch => ({ t: "lit", v }),
  opt: (of: Sch): Sch => ({ t: "opt", of }),
  list: (of: Sch): Sch => ({ t: "list", of }),
  rec: (...f: (readonly [string, Sch])[]): Sch => ({ t: "rec", f }),
  sum: (tag: string, ...cases: (readonly [string, Fields])[]): Sch => ({ t: "sum", tag, cases }),
  or: (...of: Sch[]): Sch => ({ t: "or", of }),
  edge: (args: boolean): Sch => ({ t: "edge", args }),
  lazy: (get: () => Sch): Sch => ({ t: "lazy", get }),
};

export type Ctx = { readonly strings: readonly string[] };

export const PRIM_NAMES = ["undefined", "null", "boolean", "int32", "double", "string", "symbol", "bigint", "empty"] as const;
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

const field = (v: unknown, name: string): unknown => (v as Record<string, unknown>)[name];

export const print = (sch: Sch, v: unknown, c: Ctx): string => {
  switch (sch.t) {
    case "int":
    case "lit":
      return String(v as number);
    case "bigint":
      return (v as bigint).toString();
    case "bool":
      return v ? "true" : "false";
    case "enum":
      return /^[A-Za-z_][A-Za-z0-9_]*$/.test(v as string) ? (v as string) : JSON.stringify(v);
    case "id":
      return sch.p === "%" ? `%${v as number}` : `${sch.p}${v as number}`;
    case "str": {
      const s = c.strings[v as number];
      return s === undefined ? `str${v as number}` : `s${JSON.stringify(s)}`;
    }
    case "text":
      return JSON.stringify(v as string);
    case "f64bits": {
      const d = f64FromBits(v as bigint);
      return Number.isNaN(d) ? "NaN" : Object.is(d, -0) ? "-0" : String(d);
    }
    case "prims": {
      const set = v as number;
      return `{${PRIM_NAMES.filter((_, i) => (set & (1 << i)) !== 0).join(",")}}`;
    }
    case "span": {
      const s = v as { file: number; start: number; end: number };
      return `@${s.file}:${s.start}..${s.end}`;
    }
    case "opt":
      return v === null ? "none" : print(sch.of, v, c);
    case "list":
      return `[${(v as readonly unknown[]).map((x) => print(sch.of, x, c)).join(", ")}]`;
    case "rec":
      return `(${printFields(sch.f, v, c)})`;
    case "sum": {
      const tag = field(v, sch.tag) as string;
      const fields = sch.cases.find(([name]) => name === tag)?.[1] ?? [];
      return fields.length === 0 ? tag : `${tag}(${printFields(fields, v, c)})`;
    }
    case "or": {
      const alt = sch.of.find((a) => fits(a, v)) ?? sch.of[0]!;
      return print(alt, v, c);
    }
    case "edge": {
      const e = v as { to: number; args?: readonly number[] };
      return sch.args ? `b${e.to}(${(e.args ?? []).map((a) => `%${a}`).join(", ")})` : `b${e.to}`;
    }
    case "lazy":
      return print(sch.get(), v, c);
    case "dep":
      return print(sch.get({}), v, c);
    case "f32bits": {
      const d = f32FromBits(v as bigint);
      if (Number.isNaN(d)) return "NaN";
      if (Object.is(d, -0)) return "-0";
      for (let p = 1; p <= 9; p++) {
        const t = d.toPrecision(p);
        if (Math.fround(Number(t)) === d) return String(Number(t));
      }
      return String(d);
    }
    case "custom":
      return sch.print(v, c);
  }
};

export const printFields = (fields: Fields, v: unknown, c: Ctx): string =>
  fields.map(([name, s]) => `${name}=${print(s.t === "dep" ? s.get(v as Record<string, unknown>) : s, field(v, name), c)}`).join(" ");

const fits = (sch: Sch, v: unknown): boolean => {
  switch (sch.t) {
    case "enum":
      return typeof v === "string" && sch.of.includes(v);
    case "id":
    case "int":
      return typeof v === "number";
    default:
      return true;
  }
};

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

  value(sch: Sch): unknown {
    switch (sch.t) {
      case "int":
        return this.int();
      case "lit": {
        const n = this.int();
        if (n !== sch.v) this.fail(String(sch.v));
        return n;
      }
      case "bigint": {
        const t = this.next();
        if (t.k !== "num" || !/^-?\d+$/.test(t.s)) this.fail("an integer");
        return BigInt(t.s);
      }
      case "bool": {
        const w = this.word();
        if (w !== "true" && w !== "false") this.fail("true or false");
        return w === "true";
      }
      case "enum": {
        const t = this.next();
        if ((t.k !== "word" && t.k !== "text") || !sch.of.includes(t.s)) this.fail(`one of ${sch.of.join("|")}`);
        return t.s;
      }
      case "id":
        return this.id(sch.p);
      case "str": {
        if (this.isId("str")) return this.id("str");
        const s = this.sstr();
        const i = this.strings.indexOf(s);
        if (i < 0) this.fail(`an interned string ${JSON.stringify(s)}`);
        return i;
      }
      case "text": {
        const t = this.next();
        if (t.k !== "text") this.fail("a quoted text");
        return t.s;
      }
      case "f64bits": {
        const t = this.next();
        if (t.k === "word" && t.s === "NaN") return CANONICAL_NAN;
        if (t.k !== "num") this.fail("a number");
        return bitsFromF64(Number(t.s));
      }
      case "prims": {
        this.punct("{");
        let set = 0;
        while (!this.isPunct("}")) {
          const w = this.word();
          const i = PRIM_NAMES.indexOf(w as (typeof PRIM_NAMES)[number]);
          if (i < 0) this.fail("a primitive kind");
          set |= 1 << i;
          if (!this.isPunct("}")) this.punct(",");
        }
        this.punct("}");
        return set;
      }
      case "span": {
        this.punct("@");
        const file = this.int();
        this.punct(":");
        const start = this.int();
        this.punct(".");
        this.punct(".");
        const end = this.int();
        return { file, start, end };
      }
      case "opt":
        if (this.isWord("none") && !(sch.of.t === "enum" && sch.of.of.includes("none"))) {
          this.pos += 1;
          return null;
        }
        return this.value(sch.of);
      case "list": {
        this.punct("[");
        const xs: unknown[] = [];
        while (!this.isPunct("]")) {
          xs.push(this.value(sch.of));
          if (!this.isPunct("]")) this.punct(",");
        }
        this.punct("]");
        return xs;
      }
      case "rec": {
        this.punct("(");
        const r = this.fields(sch.f);
        this.punct(")");
        return r;
      }
      case "sum": {
        const tag = this.word();
        const c = sch.cases.find(([name]) => name === tag);
        if (c === undefined) this.fail(`a ${sch.tag} tag`);
        if (c[1].length === 0) return { [sch.tag]: tag };
        this.punct("(");
        const r = { [sch.tag]: tag, ...this.fields(c[1]) };
        this.punct(")");
        return r;
      }
      case "or": {
        const alt = sch.of.find((a) => this.starts(a));
        if (alt === undefined) this.fail("one of the alternatives");
        return this.value(alt);
      }
      case "edge": {
        const to = this.id("b");
        if (!sch.args) return { to };
        this.punct("(");
        const args: number[] = [];
        while (!this.isPunct(")")) {
          args.push(this.id("%"));
          if (!this.isPunct(")")) this.punct(",");
        }
        this.punct(")");
        return { to, args };
      }
      case "lazy":
        return this.value(sch.get());
      case "dep":
        return this.value(sch.get({}));
      case "f32bits": {
        const t = this.next();
        if (t.k === "word" && t.s === "NaN") return CANONICAL_NAN32;
        if (t.k !== "num") this.fail("a number");
        const d = Number(t.s);
        if (Math.fround(d) !== d && !Number.isNaN(d)) this.fail("a float32 value");
        return bitsFromF32(d);
      }
      case "custom":
        return sch.parse(this);
    }
  }

  fields(fields: Fields): Record<string, unknown> {
    const r: Record<string, unknown> = {};
    for (const [name, s] of fields) {
      this.word(name);
      this.punct("=");
      r[name] = this.value(s.t === "dep" ? s.get(r) : s);
    }
    return r;
  }

  starts(sch: Sch): boolean {
    const t = this.peek();
    switch (sch.t) {
      case "id":
        return idOf(t, sch.p) !== null;
      case "enum":
        return (t.k === "word" || t.k === "text") && sch.of.includes(t.s);
      case "int":
        return t.k === "num";
      case "custom":
        return sch.starts(t);
      default:
        return true;
    }
  }
}
