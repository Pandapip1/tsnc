/*
How the persistent map and list can break, and what this file checks:
- an insert or a replacement loses or shadows a key (every state is compared with a native Map built the same way);
- an older version changes when a newer one is made (each kept version is checked again at the end);
- the tree loses its AVL balance, so lookups stop being logarithmic (|h(left) - h(right)| <= 1 and stored heights checked after every insert);
- keys fall out of order (an in-order walk must give the sorted keys);
- the list reverses wrongly (toArray gives insertion order).
*/
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cons, get, insert, toArray, type List, type PMap } from "../src/hir-build/persistent.js";

const random = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
};

const height = <V>(t: PMap<V>): number => (t === null ? 0 : t.height);

const checkBalance = <V>(t: PMap<V>): void => {
  if (t === null) return;
  assert.ok(Math.abs(height(t.left) - height(t.right)) <= 1, `unbalanced at ${t.key}`);
  assert.equal(t.height, 1 + Math.max(height(t.left), height(t.right)), `wrong height at ${t.key}`);
  checkBalance(t.left);
  checkBalance(t.right);
};

const inOrder = <V>(t: PMap<V>): readonly string[] => (t === null ? [] : [...inOrder(t.left), t.key, ...inOrder(t.right)]);

const sameAs = (t: PMap<number>, expected: ReadonlyMap<string, number>): void => {
  assert.deepEqual(inOrder(t), [...expected.keys()].sort());
  for (const [k, v] of expected) assert.equal(get(t, k), v);
};

describe("persistent AVL map", () => {
  test("random inserts and replacements match a native Map, stay balanced and sorted", () => {
    const next = random(12345);
    const versions: { readonly tree: PMap<number>; readonly snapshot: ReadonlyMap<string, number> }[] = [];
    let tree: PMap<number> = null;
    const expected = new Map<string, number>();
    for (let i = 0; i < 2000; i++) {
      const key = `k${next() % 600}`;
      const value = next();
      tree = insert(tree, key, value);
      expected.set(key, value);
      checkBalance(tree);
      if (i % 250 === 0) versions.push({ tree, snapshot: new Map(expected) });
    }
    sameAs(tree, expected);
    assert.equal(get(tree, "absent"), undefined);
    for (const v of versions) sameAs(v.tree, v.snapshot);
  });

  test("ascending and descending inserts stay balanced", () => {
    const keys = Array.from({ length: 1024 }, (_, i) => String(i).padStart(5, "0"));
    for (const order of [keys, [...keys].reverse()]) {
      const tree = order.reduce((t: PMap<number>, k, i) => {
        const t2 = insert(t, k, i);
        checkBalance(t2);
        return t2;
      }, null);
      assert.deepEqual(inOrder(tree), keys);
      assert.ok(height(tree) <= Math.floor(1.4405 * Math.log2(keys.length + 2) - 0.3277));
    }
  });
});

describe("persistent list", () => {
  test("toArray gives insertion order and leaves the list intact", () => {
    const list = [1, 2, 3].reduce((l: List<number>, x) => cons(x, l), null);
    assert.deepEqual(toArray(list), [1, 2, 3]);
    assert.deepEqual(toArray(list), [1, 2, 3]);
    assert.deepEqual(toArray<number>(null), []);
  });
});
