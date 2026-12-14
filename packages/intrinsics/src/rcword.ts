declare const countBrand: unique symbol;
declare const siteBrand: unique symbol;
declare const excessBrand: unique symbol;

export type Count = bigint & { readonly [countBrand]: never };
export type SiteId = number & { readonly [siteBrand]: never };
export type Excess = bigint & { readonly [excessBrand]: never };

export const COUNT_BITS = 36n;
export const SITE_BITS = 24n;
export const MAX_COUNT = (1n << COUNT_BITS) - 1n;
export const MAX_SITE = (1 << Number(SITE_BITS)) - 1;

const COUNT_SHIFT = 28n;
const SITE_SHIFT = 4n;
const COLOUR_SHIFT = 2n;
const BUFFERED_SHIFT = 1n;
const STATIC_SHIFT = 0n;
const WORD_LIMIT = 1n << 64n;

export const COLOURS = ["black", "grey", "white", "purple"] as const;
export type Colour = (typeof COLOURS)[number];

export type RcWord = {
  readonly count: Count;
  readonly site: SiteId;
  readonly colour: Colour;
  readonly buffered: boolean;
  readonly static: boolean;
};

export type RefCount =
  | { readonly k: "inline"; readonly count: Count }
  | { readonly k: "overflowed"; readonly excess: Excess };

export const count = (n: bigint): Count => {
  if (n < 0n || n > MAX_COUNT) throw new RangeError(`refcount ${n} outside 0..${MAX_COUNT}`);
  return n as Count;
};

export const siteId = (n: number): SiteId => {
  if (!Number.isInteger(n) || n < 0 || n > MAX_SITE) throw new RangeError(`allocation-site id ${n} outside 0..${MAX_SITE}`);
  return n as SiteId;
};

export const excess = (n: bigint): Excess => {
  if (n < 1n) throw new RangeError(`count excess ${n} is not positive`);
  return n as Excess;
};

const bit = (b: boolean, shift: bigint): bigint => (b ? 1n : 0n) << shift;

export const encodeRcWord = (w: RcWord): bigint =>
  (BigInt(w.count) << COUNT_SHIFT) |
  (BigInt(w.site) << SITE_SHIFT) |
  (BigInt(COLOURS.indexOf(w.colour)) << COLOUR_SHIFT) |
  bit(w.buffered, BUFFERED_SHIFT) |
  bit(w.static, STATIC_SHIFT);

export const decodeRcWord = (bits: bigint): RcWord => {
  if (bits < 0n || bits >= WORD_LIMIT) throw new RangeError(`rcword ${bits} is not a 64-bit word`);
  return {
    count: count(bits >> COUNT_SHIFT),
    site: siteId(Number((bits >> SITE_SHIFT) & BigInt(MAX_SITE))),
    colour: COLOURS[Number((bits >> COLOUR_SHIFT) & 3n)]!,
    buffered: ((bits >> BUFFERED_SHIFT) & 1n) === 1n,
    static: ((bits >> STATIC_SHIFT) & 1n) === 1n,
  };
};

export const refCountOf = (field: Count, side: Excess | undefined): RefCount => {
  if (side === undefined) return { k: "inline", count: field };
  if (field !== MAX_COUNT) throw new RangeError(`side-table excess ${side} beside an unsaturated count ${field}`);
  return { k: "overflowed", excess: side };
};

export const fieldOf = (rc: RefCount): Count => (rc.k === "inline" ? rc.count : count(MAX_COUNT));

export const sideOf = (rc: RefCount): Excess | undefined => (rc.k === "inline" ? undefined : rc.excess);

export const totalOf = (rc: RefCount): bigint => (rc.k === "inline" ? rc.count : MAX_COUNT + rc.excess);

export const increment = (rc: RefCount): RefCount => {
  switch (rc.k) {
    case "inline":
      return rc.count === MAX_COUNT ? { k: "overflowed", excess: excess(1n) } : { k: "inline", count: count(rc.count + 1n) };
    case "overflowed":
      return { k: "overflowed", excess: excess(rc.excess + 1n) };
  }
};

export const decrement = (rc: RefCount): RefCount => {
  switch (rc.k) {
    case "inline":
      if (rc.count === 0n) throw new RangeError("refcount decremented below zero");
      return { k: "inline", count: count(rc.count - 1n) };
    case "overflowed":
      return rc.excess === 1n ? { k: "inline", count: count(MAX_COUNT) } : { k: "overflowed", excess: excess(rc.excess - 1n) };
  }
};
