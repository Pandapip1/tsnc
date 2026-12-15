export type Bytes = 1 | 2 | 4 | 8;

export const PAGE_BYTES = 0x1_0000n;
export const REGION_ALIGN = PAGE_BYTES;
export const CELL_ALIGN = 16n;
export const MIN_CELL = 0x10n;

type Region = { readonly base: bigint; readonly view: DataView };

const limitOf = (bytes: Bytes): bigint => 1n << BigInt(bytes * 8);

const alignUp = (n: bigint, to: bigint): bigint => ((n + to - 1n) / to) * to;

export const f64Bits = (d: number): bigint => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, d, true);
  return view.getBigUint64(0, true);
};

export const bitsF64 = (bits: bigint): number => {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, bits, true);
  return view.getFloat64(0, true);
};

export const f32Bits = (f: number): bigint => {
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, f, true);
  return BigInt(view.getUint32(0, true));
};

export const bitsF32 = (bits: bigint): number => {
  const view = new DataView(new ArrayBuffer(4));
  view.setUint32(0, Number(bits), true);
  return view.getFloat32(0, true);
};

export class SimMemory {
  #regions: Region[] = [];
  #next: bigint = REGION_ALIGN;

  map(size: number): bigint {
    if (!Number.isInteger(size) || size <= 0) throw new RangeError(`cannot map ${size} bytes`);
    const base = this.#next;
    this.#regions.push({ base, view: new DataView(new ArrayBuffer(size)) });
    this.#next = alignUp(base + BigInt(size), REGION_ALIGN) + REGION_ALIGN;
    return base;
  }

  unmapRange(start: bigint, length: bigint): void {
    const end = start + length;
    this.#regions = this.#regions.flatMap((r) => {
      const rEnd = r.base + BigInt(r.view.byteLength);
      if (rEnd <= start || r.base >= end) return [r];
      const piece = (from: bigint, to: bigint): Region[] =>
        from < to ? [{ base: from, view: new DataView(r.view.buffer, r.view.byteOffset + Number(from - r.base), Number(to - from)) }] : [];
      return [...piece(r.base, start < r.base ? r.base : start), ...piece(end > rEnd ? rEnd : end, rEnd)];
    });
  }

  unmap(base: bigint): void {
    const index = this.#regions.findIndex((r) => r.base === base);
    if (index < 0) throw new RangeError(`no region mapped at 0x${base.toString(16)}`);
    this.#regions.splice(index, 1);
  }

  load(addr: bigint, bytes: Bytes): bigint {
    const [view, offset] = this.#locate(addr, bytes);
    switch (bytes) {
      case 1:
        return BigInt(view.getUint8(offset));
      case 2:
        return BigInt(view.getUint16(offset, true));
      case 4:
        return BigInt(view.getUint32(offset, true));
      case 8:
        return view.getBigUint64(offset, true);
    }
  }

  store(addr: bigint, bytes: Bytes, bits: bigint): void {
    if (bits < 0n || bits >= limitOf(bytes)) throw new RangeError(`${bits} does not fit in ${bytes} bytes`);
    const [view, offset] = this.#locate(addr, bytes);
    switch (bytes) {
      case 1:
        return view.setUint8(offset, Number(bits));
      case 2:
        return view.setUint16(offset, Number(bits), true);
      case 4:
        return view.setUint32(offset, Number(bits), true);
      case 8:
        return view.setBigUint64(offset, bits, true);
    }
  }

  #locate(addr: bigint, bytes: Bytes): readonly [DataView, number] {
    const region = this.#regions.find((r) => addr >= r.base && addr + BigInt(bytes) <= r.base + BigInt(r.view.byteLength));
    if (region === undefined) throw new RangeError(`unmapped access of ${bytes} bytes at 0x${addr.toString(16)}`);
    return [region.view, Number(addr - region.base)];
  }
}
