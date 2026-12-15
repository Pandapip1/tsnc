import ts from "typescript";
import type { CellKind } from "../ir/tables.js";
import { CELL_KINDS, MACHINE_TYPES } from "../ir/tables.js";
import type { Ty } from "./syntax.js";

export const INTRINSICS_MODULE = "tsnc:intrinsics";

const isIntrinsicsModule = (node: ts.Node | undefined): boolean =>
  node !== undefined && ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name) && node.name.text === INTRINSICS_MODULE;

const fromIntrinsics = (symbol: ts.Symbol): boolean => (symbol.declarations ?? []).some((d) => isIntrinsicsModule(d.parent.parent));

const cellKinds = (arg: ts.Type | undefined): readonly CellKind[] => {
  const parts = arg === undefined ? [] : arg.isUnion() ? arg.types : [arg];
  return CELL_KINDS.filter((k) => parts.some((p) => p.isStringLiteral() && p.value === k));
};

export const intrinsicTyOf = (type: ts.Type): Ty | null => {
  const alias = type.aliasSymbol;
  if (alias === undefined || !fromIntrinsics(alias)) return null;
  const m = MACHINE_TYPES.find((t) => t === alias.name);
  if (m !== undefined) return { k: "machine", m };
  if (alias.name !== "Cell") return null;
  const kinds = cellKinds(type.aliasTypeArguments?.[0]);
  return kinds.length === 0 ? null : { k: "cell", kinds };
};

export const tyOfType = (type: ts.Type): Ty => intrinsicTyOf(type) ?? { k: "js" };

const annotations = (fn: ts.FunctionDeclaration): readonly ts.TypeNode[] => [
  ...fn.parameters.flatMap((p) => (p.type === undefined ? [] : [p.type])),
  ...(fn.type === undefined ? [] : [fn.type]),
];

export const isDirectOnly = (checker: ts.TypeChecker, fn: ts.FunctionDeclaration): boolean =>
  annotations(fn).some((t) => intrinsicTyOf(checker.getTypeFromTypeNode(t)) !== null);

export const resultTyOf = (checker: ts.TypeChecker, fn: ts.FunctionDeclaration): Ty | null => {
  const signature = checker.getSignatureFromDeclaration(fn);
  const type = signature === undefined ? null : checker.getReturnTypeOfSignature(signature);
  if (type === null) return { k: "js" };
  return type.flags & (ts.TypeFlags.Void | ts.TypeFlags.Never | ts.TypeFlags.Undefined) ? null : tyOfType(type);
};

const insideOf = (outer: ts.Node, n: ts.Node): boolean => n.pos >= outer.pos && n.end <= outer.end;

const isAmbient = (d: ts.Declaration): boolean => d.getSourceFile().isDeclarationFile || (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient) !== 0;

const atScriptLevel = (d: ts.VariableDeclaration): boolean => ts.isVariableStatement(d.parent.parent) && ts.isSourceFile(d.parent.parent.parent);

const isVar = (d: ts.VariableDeclaration): boolean => (ts.getCombinedNodeFlags(d) & ts.NodeFlags.BlockScoped) === 0;

const varContainer = (d: ts.Node): ts.Node => (ts.isSourceFile(d) || ts.isFunctionLike(d) ? d : varContainer(d.parent));

const isGlobal = (d: ts.VariableDeclaration | ts.FunctionDeclaration): boolean =>
  ts.isFunctionDeclaration(d) ? ts.isSourceFile(d.parent) : isVar(d) ? ts.isSourceFile(varContainer(d.parent)) : atScriptLevel(d);

export type Captured = ts.VariableDeclaration | ts.ParameterDeclaration | ts.FunctionDeclaration;

const visitBody = (fn: ts.FunctionDeclaration, visit: (id: ts.Identifier) => void): void => {
  const walk = (n: ts.Node): void => {
    if (ts.isFunctionLike(n) || ts.isClassLike(n) || ts.isTypeNode(n)) return;
    if (ts.isIdentifier(n)) visit(n);
    ts.forEachChild(n, walk);
  };
  if (fn.body !== undefined) ts.forEachChild(fn.body, walk);
};

export const liftedCaptures = (
  checker: ts.TypeChecker,
  direct: readonly ts.FunctionDeclaration[],
  scriptLevelIsGlobal: boolean,
): ReadonlyMap<ts.FunctionDeclaration, readonly Captured[]> => {
  const directSet = new Set<ts.Node>(direct);
  const facts = direct.map((fn) => {
    const own = new Set<Captured>();
    const callees = new Set<ts.FunctionDeclaration>();
    visitBody(fn, (id) => {
      const d = checker.getSymbolAtLocation(id)?.declarations?.[0];
      if (d === undefined || insideOf(fn, d) || isAmbient(d)) return;
      if (ts.isFunctionDeclaration(d) && directSet.has(d)) callees.add(d);
      else if (ts.isParameter(d) || ((ts.isVariableDeclaration(d) || ts.isFunctionDeclaration(d)) && !(scriptLevelIsGlobal && isGlobal(d)))) own.add(d);
    });
    return [fn, { own, callees }] as const;
  });
  const factOf = new Map(facts);
  const closure = new Map(direct.map((fn) => [fn, new Set(factOf.get(fn)?.own)] as const));
  const grow = (): boolean =>
    direct
      .map((fn) => {
        const mine = closure.get(fn) ?? new Set<Captured>();
        const before = mine.size;
        (factOf.get(fn)?.callees ?? new Set<ts.FunctionDeclaration>()).forEach((callee) =>
          (closure.get(callee) ?? new Set<Captured>()).forEach((d) => {
            if (!insideOf(fn, d)) mine.add(d);
          }),
        );
        return mine.size !== before;
      })
      .some((changed) => changed);
  while (grow());
  return new Map(direct.map((fn) => [fn, [...(closure.get(fn) ?? [])].sort((a, b) => a.pos - b.pos)] as const));
};

export const directFunctions = (checker: ts.TypeChecker, file: ts.SourceFile): readonly ts.FunctionDeclaration[] => {
  const out: ts.FunctionDeclaration[] = [];
  const walk = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n) && n.body !== undefined && isDirectOnly(checker, n)) out.push(n);
    ts.forEachChild(n, walk);
  };
  walk(file);
  return out;
};
