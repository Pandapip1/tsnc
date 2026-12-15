import ts from "typescript";
import { internal } from "./internal.js";

export const siblingReferences = (
  checker: ts.TypeChecker,
  fns: readonly ts.FunctionDeclaration[],
): ReadonlyMap<ts.FunctionDeclaration, readonly ts.FunctionDeclaration[]> => {
  const siblings = new Set<ts.Node>(fns);
  const referencedBy = (fn: ts.FunctionDeclaration): readonly ts.FunctionDeclaration[] => {
    const found = new Set<ts.FunctionDeclaration>();
    const visit = (n: ts.Node): void => {
      if (ts.isFunctionLike(n) || ts.isClassLike(n) || ts.isTypeNode(n)) return;
      if (ts.isIdentifier(n)) {
        const target = checker.getSymbolAtLocation(n)?.declarations?.find((d) => siblings.has(d));
        if (target !== undefined && ts.isFunctionDeclaration(target)) found.add(target);
      }
      ts.forEachChild(n, visit);
    };
    if (fn.body !== undefined) ts.forEachChild(fn.body, visit);
    return fns.filter((f) => found.has(f));
  };
  return new Map(fns.map((fn) => [fn, referencedBy(fn)] as const));
};

export const onCycles = <N>(nodes: readonly N[], succ: (n: N) => readonly N[]): ReadonlySet<N> => {
  const index = new Map<N, number>();
  const low = new Map<N, number>();
  const stack: N[] = [];
  const onStack = new Set<N>();
  const out = new Set<N>();
  const at = (m: ReadonlyMap<N, number>, n: N): number => m.get(n) ?? internal("node without a Tarjan index");
  const visit = (v: N): void => {
    index.set(v, index.size);
    low.set(v, at(index, v));
    stack.push(v);
    onStack.add(v);
    succ(v).forEach((w) => {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(at(low, v), at(low, w)));
      } else if (onStack.has(w)) low.set(v, Math.min(at(low, v), at(index, w)));
    });
    if (at(low, v) !== at(index, v)) return;
    const component: N[] = [];
    for (let w = stack.pop(); w !== undefined; w = w === v ? undefined : stack.pop()) {
      onStack.delete(w);
      component.push(w);
    }
    if (component.length > 1 || succ(v).includes(v)) component.forEach((w) => out.add(w));
  };
  nodes.forEach((n) => {
    if (!index.has(n)) visit(n);
  });
  return out;
};
