export type List<T> = { readonly head: T; readonly tail: List<T> } | null;

export const cons = <T>(head: T, tail: List<T>): List<T> => ({ head, tail });

export const toArray = <T>(list: List<T>): readonly T[] => {
  const out: T[] = [];
  for (let l = list; l !== null; l = l.tail) out.push(l.head);
  return out.reverse();
};

export type PMap<V> = {
  readonly key: string;
  readonly value: V;
  readonly left: PMap<V>;
  readonly right: PMap<V>;
  readonly height: number;
} | null;

const height = <V>(t: PMap<V>): number => (t === null ? 0 : t.height);

const node = <V>(key: string, value: V, left: PMap<V>, right: PMap<V>): PMap<V> => ({
  key,
  value,
  left,
  right,
  height: 1 + Math.max(height(left), height(right)),
});

const balance = <V>(key: string, value: V, left: PMap<V>, right: PMap<V>): PMap<V> => {
  if (left !== null && height(left) > height(right) + 1) {
    const lr = left.right;
    if (height(left.left) >= height(lr) || lr === null) return node(left.key, left.value, left.left, node(key, value, lr, right));
    return node(lr.key, lr.value, node(left.key, left.value, left.left, lr.left), node(key, value, lr.right, right));
  }
  if (right !== null && height(right) > height(left) + 1) {
    const rl = right.left;
    if (height(right.right) >= height(rl) || rl === null) return node(right.key, right.value, node(key, value, left, rl), right.right);
    return node(rl.key, rl.value, node(key, value, left, rl.left), node(right.key, right.value, rl.right, right.right));
  }
  return node(key, value, left, right);
};

export const insert = <V>(t: PMap<V>, key: string, value: V): PMap<V> => {
  if (t === null) return node(key, value, null, null);
  if (key < t.key) return balance(t.key, t.value, insert(t.left, key, value), t.right);
  if (key > t.key) return balance(t.key, t.value, t.left, insert(t.right, key, value));
  return node(key, value, t.left, t.right);
};

export const get = <V>(t: PMap<V>, key: string): V | undefined => {
  if (t === null) return undefined;
  if (key < t.key) return get(t.left, key);
  if (key > t.key) return get(t.right, key);
  return t.value;
};
