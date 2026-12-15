import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "../src/node-hooks.js";
import { NODE_BUILD, SimExit } from "../src/node-env.js";
import { PAGE_BYTES } from "../src/memory.js";
import { INTRINSICS } from "../src/table.js";

const RUNTIME = `import { add32, store64, load64, tsm_pages_map, tsm_pages_unmap, tsm_write, tsm_exit, store8, liveCells } from "tsnc:intrinsics";
export const sum = (a, b) => add32(a, b);
export const roundTrip = () => {
  const base = tsm_pages_map(2n);
  store64(base, 42n);
  const back = load64(base);
  return { base, back, unmapped: tsm_pages_unmap(base, 2n), again: tsm_pages_unmap(base, 2n) };
};
export const hello = () => {
  const base = tsm_pages_map(1n);
  store8(base, 104);
  store8(base + 1n, 105);
  const status = tsm_write(1, base, 2n, base + 8n);
  return { status, written: load64(base + 8n) };
};
export const die = (status) => tsm_exit(status);
export const live = () => liveCells();
`;

const importRuntime = async (): Promise<Record<string, (...args: unknown[]) => unknown>> => {
  const dir = await mkdtemp(join(tmpdir(), "tsnc-node-hooks-"));
  try {
    const file = join(dir, "runtime.mjs");
    await writeFile(file, RUNTIME);
    return (await import(pathToFileURL(file).href)) as Record<string, (...args: unknown[]) => unknown>;
  } finally {
    await rm(dir, { recursive: true });
  }
};

describe("runtime source under Node (NB1)", () => {
  test("tsnc:intrinsics resolves to a module exporting every row of the table", async () => {
    const module = (await import("tsnc:intrinsics" as string)) as Record<string, unknown>;
    assert.deepEqual(Object.keys(module).sort(), INTRINSICS.map((d) => d.name).sort());
    assert.ok(Object.values(module).every((f) => typeof f === "function"));
  });

  test("runtime source calls the Node implementations on one simulated heap and shim", async () => {
    const rt = await importRuntime();
    assert.equal(rt["sum"]!(2, 3), 5);
    const before = NODE_BUILD.shim.calls.length;
    const r = rt["roundTrip"]!() as { base: bigint; back: bigint; unmapped: number; again: number };
    assert.equal(r.base % PAGE_BYTES, 0n);
    assert.equal(r.back, 42n);
    assert.equal(r.unmapped, 0);
    assert.equal(r.again, 0);
    assert.deepEqual(
      NODE_BUILD.shim.calls.slice(before).map((c) => c.symbol),
      ["tsm_pages_map", "tsm_pages_unmap", "tsm_pages_unmap"],
    );
    assert.deepEqual(rt["hello"]!(), { status: 0, written: 2n });
    assert.deepEqual(NODE_BUILD.shim.output.get(1), [104, 105]);
    assert.equal(rt["live"]!(), 0n);
    assert.throws(() => rt["die"]!(3), (e: unknown) => e instanceof SimExit && e.status === 3);
  });

  test("the simulated shim does what u1h's POSIX shim does, call for call (D210, D273)", () => {
    const map = NODE_BUILD.intrinsics.get("tsm_pages_map")!;
    const unmap = NODE_BUILD.intrinsics.get("tsm_pages_unmap")!;
    const load64 = NODE_BUILD.intrinsics.get("load64")!;
    assert.equal(map(0n), 0n);
    assert.equal(map(-1n), 0n);
    const base = map(2n) as bigint;
    assert.equal(unmap(base + 8n, 1n), -22);
    assert.equal(unmap(base, 0n), -22);
    assert.equal(unmap(base + PAGE_BYTES, 1n), 0);
    assert.equal(load64(base), 0n);
    assert.throws(() => load64(base + PAGE_BYTES), /unmapped access/);
    assert.equal(unmap(base, 2n), 0);
    assert.equal(unmap(base, 2n), 0);
    assert.throws(() => load64(base), /unmapped access/);
  });
});
