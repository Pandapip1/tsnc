import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_COUNT,
  MAX_SITE,
  count,
  decodeRcWord,
  decrement,
  encodeRcWord,
  excess,
  increment,
  refCountOf,
  siteId,
  totalOf,
  type RcWord,
} from "../src/rcword.js";

const word = (w: Partial<RcWord>): RcWord => ({
  count: count(0n),
  site: siteId(0),
  colour: "black",
  buffered: false,
  static: false,
  ...w,
});

describe("rcword layout (section 3.2, D88)", () => {
  test("count occupies bits 63..28", () => {
    assert.equal(encodeRcWord(word({ count: count(1n) })), 1n << 28n);
    assert.equal(encodeRcWord(word({ count: count(MAX_COUNT) })), 0xffff_ffff_f000_0000n);
  });

  test("allocation-site id occupies bits 27..4", () => {
    assert.equal(encodeRcWord(word({ site: siteId(1) })), 0x10n);
    assert.equal(encodeRcWord(word({ site: siteId(MAX_SITE) })), 0x0fff_fff0n);
    assert.equal(MAX_SITE, 0xff_ffff);
  });

  test("colour occupies bits 3..2 in ORC order", () => {
    assert.deepEqual(
      (["black", "grey", "white", "purple"] as const).map((colour) => encodeRcWord(word({ colour }))),
      [0x0n, 0x4n, 0x8n, 0xcn],
    );
  });

  test("buffered is bit 1 and static is bit 0", () => {
    assert.equal(encodeRcWord(word({ buffered: true })), 0x2n);
    assert.equal(encodeRcWord(word({ static: true })), 0x1n);
  });

  test("every field packs together and decodes back", () => {
    const w = word({ count: count(0x9_8765_4321n), site: siteId(0xab_cdef), colour: "white", buffered: true, static: true });
    assert.equal(encodeRcWord(w), 0x9876_5432_1abc_def_bn);
    assert.deepEqual(decodeRcWord(0x9876_5432_1abc_def_bn), w);
  });

  test("out-of-range fields are rejected", () => {
    assert.throws(() => count(MAX_COUNT + 1n), RangeError);
    assert.throws(() => count(-1n), RangeError);
    assert.throws(() => siteId(MAX_SITE + 1), RangeError);
    assert.throws(() => siteId(1.5), RangeError);
    assert.throws(() => decodeRcWord(1n << 64n), RangeError);
  });
});

describe("count overflow (D109)", () => {
  test("a saturated count spills into the side table", () => {
    assert.deepEqual(increment({ k: "inline", count: count(MAX_COUNT) }), { k: "overflowed", excess: excess(1n) });
    assert.deepEqual(increment({ k: "overflowed", excess: excess(4n) }), { k: "overflowed", excess: excess(5n) });
  });

  test("decrements drain the side table first", () => {
    assert.deepEqual(decrement({ k: "overflowed", excess: excess(2n) }), { k: "overflowed", excess: excess(1n) });
    assert.deepEqual(decrement({ k: "overflowed", excess: excess(1n) }), { k: "inline", count: count(MAX_COUNT) });
  });

  test("the total is the field plus the excess", () => {
    assert.equal(totalOf({ k: "overflowed", excess: excess(3n) }), MAX_COUNT + 3n);
  });

  test("an excess beside an unsaturated field is rejected", () => {
    assert.throws(() => refCountOf(count(5n), excess(1n)), RangeError);
  });

  test("decrementing zero is rejected", () => {
    assert.throws(() => decrement({ k: "inline", count: count(0n) }), RangeError);
  });
});
