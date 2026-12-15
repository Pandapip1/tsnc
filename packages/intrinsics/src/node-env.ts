import { SimHeap } from "./heap.js";
import { PAGE_BYTES, SimMemory } from "./memory.js";
import { NODE_TEST_RUNTIME, nodeIntrinsics, type NodeFn } from "./node.js";
import { INTRINSICS } from "./table.js";

const EINVAL = 22;
const SIZE_MAX = (1n << 64n) - 1n;
const WORD_BYTES = 8;

export type ShimCall = { readonly symbol: string; readonly args: readonly unknown[] };

export class SimExit extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`tsm_exit(${status})`);
    this.status = status;
  }
}

export class SimShim {
  readonly calls: ShimCall[] = [];
  readonly output = new Map<number, number[]>();
  readonly #memory: SimMemory;

  constructor(memory: SimMemory) {
    this.#memory = memory;
  }

  functions(): ReadonlyMap<string, NodeFn> {
    return new Map<string, NodeFn>([
      ["tsm_pages_map", (count) => this.#record("tsm_pages_map", [count], () => this.#map(count as bigint))],
      ["tsm_pages_unmap", (base, count) => this.#record("tsm_pages_unmap", [base, count], () => this.#unmap(base as bigint, count as bigint))],
      ["tsm_write", (fd, data, length, written) => this.#record("tsm_write", [fd, data, length, written], () => this.#write(fd as number, data as bigint, length as bigint, written as bigint))],
      ["tsm_exit", (status) => this.#record("tsm_exit", [status], () => {
        throw new SimExit(status as number);
      })],
    ]);
  }

  #record<T>(symbol: string, args: readonly unknown[], run: () => T): T {
    this.calls.push({ symbol, args });
    return run();
  }

  #map(count: bigint): bigint {
    if (!fits(count)) return 0n;
    try {
      return this.#memory.map(Number(BigInt.asUintN(64, count) * PAGE_BYTES));
    } catch (e) {
      if (e instanceof RangeError) return 0n;
      throw e;
    }
  }

  #unmap(base: bigint, count: bigint): number {
    if (!fits(count) || base % PAGE_BYTES !== 0n) return -EINVAL;
    this.#memory.unmapRange(base, BigInt.asUintN(64, count) * PAGE_BYTES);
    return 0;
  }

  #write(fd: number, data: bigint, length: bigint, written: bigint): number {
    const bytes = Array.from({ length: Number(length) }, (_, i) => Number(this.#memory.load(data + BigInt(i), 1)));
    this.output.set(fd, [...(this.output.get(fd) ?? []), ...bytes]);
    this.#memory.store(written, WORD_BYTES, length);
    return 0;
  }
}

const fits = (count: bigint): boolean => {
  const n = BigInt.asUintN(64, count);
  return n > 0n && n <= (SIZE_MAX - PAGE_BYTES) / PAGE_BYTES;
};

const missing = (symbol: string): NodeFn => () => {
  throw new Error(`no Node implementation for C function ${symbol}`);
};

export type NodeBuild = {
  readonly heap: SimHeap;
  readonly shim: SimShim;
  readonly intrinsics: ReadonlyMap<string, NodeFn>;
};

export const nodeBuild = (): NodeBuild => {
  const heap = new SimHeap(new SimMemory());
  const shim = new SimShim(heap.memory);
  const implemented = shim.functions();
  const c = new Map(INTRINSICS.flatMap((d) => (d.lower.k === "c" ? [[d.lower.symbol, implemented.get(d.lower.symbol) ?? missing(d.lower.symbol)] as const] : [])));
  return { heap, shim, intrinsics: nodeIntrinsics(INTRINSICS, { heap, runtime: NODE_TEST_RUNTIME, c, llvm: new Map() }) };
};

export const NODE_BUILD: NodeBuild = nodeBuild();
