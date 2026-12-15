import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SimHeap } from "../src/heap.js";
import { REGION_ALIGN, SimMemory, bitsF32, bitsF64, f32Bits, f64Bits } from "../src/memory.js";
import { MAX_COUNT, count, siteId } from "../src/rcword.js";

describe("simulated memory", () => {
  test("regions are aligned and separated by unmapped gaps", () => {
    const mem = new SimMemory();
    const a = mem.map(16);
    const b = mem.map(16);
    assert.equal(a % REGION_ALIGN, 0n);
    assert.equal(b % REGION_ALIGN, 0n);
    assert.ok(b - a > REGION_ALIGN);
    assert.throws(() => mem.load(a + 16n, 1), RangeError);
  });

  test("stores are little-endian", () => {
    const mem = new SimMemory();
    const p = mem.map(16);
    mem.store(p, 8, 0x0102_0304_0506_0708n);
    assert.equal(mem.load(p, 1), 0x08n);
    assert.equal(mem.load(p, 2), 0x0708n);
    assert.equal(mem.load(p + 4n, 4), 0x0102_0304n);
  });

  test("accesses straddling the region end or outside any region are rejected", () => {
    const mem = new SimMemory();
    const p = mem.map(16);
    assert.throws(() => mem.load(p + 12n, 8), RangeError);
    assert.throws(() => mem.load(0n, 1), RangeError);
    mem.unmap(p);
    assert.throws(() => mem.load(p, 1), RangeError);
  });

  test("unmapRange removes exactly the range, splitting regions and ignoring what is not mapped", () => {
    const mem = new SimMemory();
    const p = mem.map(48);
    mem.store(p, 8, 1n);
    mem.store(p + 40n, 8, 3n);
    mem.unmapRange(p + 16n, 16n);
    assert.equal(mem.load(p, 8), 1n);
    assert.equal(mem.load(p + 40n, 8), 3n);
    assert.throws(() => mem.load(p + 16n, 1), RangeError);
    assert.throws(() => mem.load(p + 12n, 8), RangeError);
    mem.unmapRange(p, 48n);
    mem.unmapRange(p, 48n);
    assert.throws(() => mem.load(p, 1), RangeError);
  });

  test("stores of values wider than the access are rejected", () => {
    const mem = new SimMemory();
    const p = mem.map(16);
    assert.throws(() => mem.store(p, 1, 0x100n), RangeError);
    assert.throws(() => mem.store(p, 8, -1n), RangeError);
  });

  test("float bit patterns round-trip", () => {
    assert.equal(f64Bits(1), 0x3ff0_0000_0000_0000n);
    assert.equal(bitsF64(0x3ff0_0000_0000_0000n), 1);
    assert.equal(f32Bits(1), 0x3f80_0000n);
    assert.equal(bitsF32(0x3f80_0000n), 1);
  });
});

describe("simulated cell header", () => {
  const fresh = () => {
    const heap = new SimHeap(new SimMemory());
    const cell = heap.memory.map(64);
    heap.setRcWord(cell, { count: count(1n), site: siteId(0x12_3456), colour: "black", buffered: false, static: false });
    return { heap, cell };
  };

  test("the rcword is the first word and the shape the second", () => {
    const { heap, cell } = fresh();
    heap.setShape(cell, 0xdead_beef_0n);
    assert.equal(heap.memory.load(cell, 8), (1n << 28n) | (0x12_3456n << 4n));
    assert.equal(heap.memory.load(cell + 8n, 8), 0xdead_beef_0n);
    assert.equal(heap.shape(cell), 0xdead_beef_0n);
  });

  test("misaligned and null cell addresses are rejected", () => {
    const { heap, cell } = fresh();
    assert.throws(() => heap.rcWord(cell + 8n), RangeError);
    assert.throws(() => heap.rcWord(0n), RangeError);
  });

  test("retain and release change only the count bits", () => {
    const { heap, cell } = fresh();
    heap.retain(cell);
    assert.equal(heap.rcWord(cell).count, 2n);
    assert.equal(heap.rcWord(cell).site, 0x12_3456);
    heap.release(cell);
    heap.release(cell);
    assert.deepEqual(heap.refCount(cell), { k: "inline", count: 0n });
    assert.throws(() => heap.release(cell), RangeError);
  });

  test("a count past 36 bits moves to the side table and drains from it first", () => {
    const { heap, cell } = fresh();
    heap.setRcWord(cell, { ...heap.rcWord(cell), count: count(MAX_COUNT - 1n) });
    heap.retain(cell);
    assert.equal(heap.overflowEntries(), 0);
    heap.retain(cell);
    heap.retain(cell);
    assert.deepEqual(heap.refCount(cell), { k: "overflowed", excess: 2n });
    assert.equal(heap.rcWord(cell).count, MAX_COUNT);
    assert.equal(heap.rcWord(cell).site, 0x12_3456);
    assert.equal(heap.overflowEntries(), 1);
    heap.release(cell);
    heap.release(cell);
    assert.deepEqual(heap.refCount(cell), { k: "inline", count: MAX_COUNT });
    assert.equal(heap.overflowEntries(), 0);
    heap.release(cell);
    assert.equal(heap.rcWord(cell).count, MAX_COUNT - 1n);
  });
});

describe("static cells (D153)", () => {
  test("retain and release leave a static cell's count alone", () => {
    const heap = new SimHeap(new SimMemory());
    const cell = heap.memory.map(16);
    heap.setRcWord(cell, { count: count(0n), site: siteId(0), colour: "black", buffered: false, static: true });
    heap.retain(cell);
    heap.release(cell);
    heap.release(cell);
    assert.deepEqual(heap.refCount(cell), { k: "inline", count: 0n });
  });
});
