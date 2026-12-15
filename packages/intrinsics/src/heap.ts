import { CELL_ALIGN, MIN_CELL, SimMemory } from "./memory.js";
import {
  decodeRcWord,
  decrement,
  encodeRcWord,
  fieldOf,
  increment,
  refCountOf,
  sideOf,
  type Excess,
  type RcWord,
  type RefCount,
} from "./rcword.js";

export const RCWORD_OFFSET = 0n;
export const SHAPE_OFFSET = 8n;
export const HEADER_BYTES = 16n;

const checkCell = (cell: bigint): bigint => {
  if (cell < MIN_CELL || cell % CELL_ALIGN !== 0n) throw new RangeError(`0x${cell.toString(16)} is not a cell address`);
  return cell;
};

export class SimHeap {
  readonly memory: SimMemory;
  #overflow = new Map<bigint, Excess>();

  constructor(memory: SimMemory) {
    this.memory = memory;
  }

  rcWord(cell: bigint): RcWord {
    return decodeRcWord(this.memory.load(checkCell(cell) + RCWORD_OFFSET, 8));
  }

  setRcWord(cell: bigint, word: RcWord): void {
    this.memory.store(checkCell(cell) + RCWORD_OFFSET, 8, encodeRcWord(word));
  }

  shape(cell: bigint): bigint {
    return this.memory.load(checkCell(cell) + SHAPE_OFFSET, 8);
  }

  setShape(cell: bigint, shape: bigint): void {
    this.memory.store(checkCell(cell) + SHAPE_OFFSET, 8, shape);
  }

  refCount(cell: bigint): RefCount {
    return refCountOf(this.rcWord(cell).count, this.#overflow.get(cell));
  }

  overflowEntries(): number {
    return this.#overflow.size;
  }

  retain(cell: bigint): void {
    if (!this.rcWord(cell).static) this.#setRefCount(cell, increment(this.refCount(cell)));
  }

  release(cell: bigint): void {
    if (!this.rcWord(cell).static) this.#setRefCount(cell, decrement(this.refCount(cell)));
  }

  #setRefCount(cell: bigint, rc: RefCount): void {
    this.setRcWord(cell, { ...this.rcWord(cell), count: fieldOf(rc) });
    const side = sideOf(rc);
    if (side === undefined) this.#overflow.delete(cell);
    else this.#overflow.set(cell, side);
  }
}
