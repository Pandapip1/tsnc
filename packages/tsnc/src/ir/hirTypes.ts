import type { ElemKind, HOp, HType, ObjFact, PrimSet, PropDef, StaticRef } from "./hir.js";
import { PRIM_EMPTY, PRIM_NONEMPTY, primSet } from "./hir.js";
import type { IntrinsicDef, MachineOrJs, MachineType } from "./tables.js";
import type { FuncId, ShapeId, ValueId } from "./skeleton.js";

export type Signature = { readonly params: readonly HType[]; readonly result: HType | null };
export type SigOf = (f: FuncId) => Signature | undefined;

const js = (prims: PrimSet, obj: ObjFact | null): HType => ({ k: "js", prims, obj });

export const ANY_OBJECT: ObjFact = { k: "anyObject" };
export const T_VALUE: HType = js(PRIM_NONEMPTY, ANY_OBJECT);
export const T_VALUE_OR_EMPTY: HType = js((PRIM_NONEMPTY | PRIM_EMPTY) as PrimSet, ANY_OBJECT);
export const T_BOOLEAN: HType = js(primSet(["boolean"]), null);
export const T_STRING: HType = js(primSet(["string"]), null);
export const T_INT32: HType = js(primSet(["int32"]), null);
export const T_DOUBLE: HType = js(primSet(["double"]), null);
export const T_NUMBER: HType = js(primSet(["int32", "double"]), null);
export const T_NUMERIC: HType = js(primSet(["int32", "double", "bigint"]), null);
export const T_BIGINT: HType = js(primSet(["bigint"]), null);
export const T_PROPERTY_KEY: HType = js(primSet(["string", "symbol"]), null);
export const T_OBJECT: HType = js(0 as PrimSet, ANY_OBJECT);
export const T_CALLABLE: HType = js(0 as PrimSet, { k: "callable" });
export const T_ARRAY: HType = js(0 as PrimSet, { k: "array" });
export const T_UNDEFINED: HType = js(primSet(["undefined"]), null);
export const T_NULL: HType = js(primSet(["null"]), null);
export const T_EMPTY: HType = js(PRIM_EMPTY, null);

export const hasEmpty = (t: HType): boolean => t.k === "js" && (t.prims & PRIM_EMPTY) !== 0;

const objSub = (a: ObjFact | null, b: ObjFact | null): boolean => {
  if (a === null) return true;
  if (b === null) return false;
  if (b.k === "anyObject") return true;
  switch (a.k) {
    case "anyObject":
      return false;
    case "callable":
    case "array":
      return b.k === a.k;
    case "typedArray":
      return b.k === "typedArray" && b.elem === a.elem;
    case "shapes":
      return b.k === "shapes" && a.shapes.every((s) => b.shapes.includes(s));
  }
};

export const isSubtype = (a: HType, b: HType): boolean => {
  switch (a.k) {
    case "js":
      return b.k === "js" && (a.prims & ~b.prims) === 0 && objSub(a.obj, b.obj);
    case "machine":
      return b.k === "machine" && b.m === a.m;
    case "env":
      return b.k === "env" && b.layout === a.layout;
    case "iterRecord":
      return b.k === "iterRecord" && b.async === a.async;
    case "cell":
      return b.k === "cell" && a.kinds.every((k) => b.kinds.includes(k));
    case "box":
    case "dynEnv":
    case "forInIter":
      return b.k === a.k;
  }
};

const sortedUnique = (xs: readonly number[]): boolean => xs.every((x, i) => i === 0 || x > xs[i - 1]!);

export const isValidType = (t: HType): boolean => {
  if (t.k === "cell") return t.kinds.length > 0;
  if (t.k !== "js") return true;
  return (t.prims !== 0 || t.obj !== null) && (t.obj?.k !== "shapes" || (t.obj.shapes.length >= 1 && sortedUnique(t.obj.shapes)));
};

const numberType = (bits: bigint): HType => {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, bits);
  const d = view.getFloat64(0);
  return Number.isInteger(d) && d >= -(2 ** 31) && d < 2 ** 31 && !Object.is(d, -0) ? T_INT32 : T_DOUBLE;
};

export const fromMachineOrJs = (t: MachineOrJs): HType =>
  t.k === "machine" ? { k: "machine", m: t.m } : t.k === "js" ? T_VALUE : { k: "cell", kinds: t.kinds };

export const resultType = (op: HOp, typeOf: (v: ValueId) => HType | undefined, intrinsics: readonly IntrinsicDef[], sigOf: SigOf): HType | null => {
  switch (op.op) {
    case "undefined":
      return T_UNDEFINED;
    case "null":
      return T_NULL;
    case "empty":
      return T_EMPTY;
    case "bool":
      return T_BOOLEAN;
    case "number":
      return numberType(op.bits);
    case "string":
      return T_STRING;
    case "bigint":
      return T_BIGINT;
    case "regexp":
      return T_OBJECT;
    case "templateObject":
      return T_ARRAY;
    case "unary":
      return op.o === "not" ? T_BOOLEAN : op.o === "typeof" ? T_STRING : T_NUMERIC;
    case "binary":
      return op.o === "===" || op.o === "!==" ? T_BOOLEAN : T_VALUE;
    case "toNumeric":
    case "inc":
    case "dec":
      return T_NUMERIC;
    case "toNumber":
      return T_NUMBER;
    case "toString":
      return T_STRING;
    case "toPropertyKey":
      return T_PROPERTY_KEY;
    case "toObject":
      return T_OBJECT;
    case "toBoolean":
    case "isEmpty":
    case "deleteProp":
    case "hasProp":
    case "privateHas":
    case "iterResultDone":
    case "cmpNum":
      return T_BOOLEAN;
    case "getProp":
    case "getSuper":
    case "privateGet":
    case "call":
    case "construct":
    case "superCall":
    case "maybeDirectEval":
    case "functionSelf":
    case "newTargetValue":
    case "homeObject":
    case "dynLookup":
    case "dynThis":
    case "dynTypeof":
    case "dynDelete":
    case "globalLoad":
    case "iterResultValue":
    case "slotLoad":
    case "elemLoad":
    case "callKnown":
    case "caught":
    case "resumed":
      return T_VALUE;
    case "setProp":
    case "defineProp":
    case "setSuper":
    case "privateSet":
    case "privateDefine":
    case "setPrototype":
    case "copyDataProperties":
    case "classCreate":
    case "boxStore":
    case "envStore":
    case "dynStore":
    case "globalStore":
    case "globalDeclare":
    case "globalLexStore":
    case "iterClose":
    case "iterCloseOnThrow":
    case "guardAssumption":
    case "slotStore":
    case "shapeTransition":
    case "elemStore":
    case "kill":
      return null;
    case "newObject":
    case "argumentsObject":
    case "importMeta":
    case "iterNext":
    case "dynamicImport":
      return T_OBJECT;
    case "newArray":
    case "newArraySpread":
    case "restArray":
      return T_ARRAY;
    case "intrinsic": {
      const def = intrinsics[op.id];
      return def === undefined || def.result === null || def.result.k === "never" ? null : fromMachineOrJs(def.result);
    }
    case "closure":
      return T_CALLABLE;
    case "callDirect": {
      const sig = sigOf(op.func);
      return sig === undefined ? T_VALUE : sig.result;
    }
    case "machineInt":
      return { k: "machine", m: op.m };
    case "boxNew":
      return { k: "box" };
    case "envNew":
      return { k: "env", layout: op.layout };
    case "dynEnvNew":
      return { k: "dynEnv" };
    case "boxLoad":
    case "envLoad":
    case "globalLexLoad":
    case "forInNext":
      return T_VALUE_OR_EMPTY;
    case "checkInit": {
      const t = typeOf(op.v);
      return t !== undefined && t.k === "js" ? js((t.prims & ~PRIM_EMPTY) as PrimSet, t.obj) : T_VALUE;
    }
    case "getIterator":
      return { k: "iterRecord", async: op.async };
    case "forInStart":
      return { k: "forInIter" };
    case "guardKind":
      return js(op.prims, op.obj);
    case "guardShape":
      return js(0 as PrimSet, { k: "shapes", shapes: op.shapes });
    case "i32":
      return T_INT32;
    case "f64":
      return T_DOUBLE;
    case "arrayLength":
    case "stringLength":
      return T_NUMBER;
    case "stringConcat":
      return T_STRING;
    case "materialize":
      return js(0 as PrimSet, { k: "shapes", shapes: [op.obj.shape] });
  }
};

export type Req =
  | { readonly k: "js"; readonly emptyOk: boolean }
  | { readonly k: "is"; readonly ty: HType }
  | { readonly k: "box" }
  | { readonly k: "env" }
  | { readonly k: "dynEnv" }
  | { readonly k: "scope" }
  | { readonly k: "iterRecord" }
  | { readonly k: "forInIter" }
  | { readonly k: "elems"; readonly kind: ElemKind }
  | { readonly k: "captured" }
  | { readonly k: "machine"; readonly m: MachineType }
  | { readonly k: "switchOn" }
  | { readonly k: "cond" }
  | { readonly k: "hasShape"; readonly shape: ShapeId };

export type Use = { readonly v: ValueId; readonly req: Req };

const J: Req = { k: "js", emptyOk: false };
const JE: Req = { k: "js", emptyOk: true };
const is = (ty: HType): Req => ({ k: "is", ty });
const shapeReq = (shape: ShapeId): Req => ({ k: "hasShape", shape });

const keyUses = (key: { readonly k: string; readonly v?: ValueId }): Use[] =>
  key.k === "value" && key.v !== undefined ? [{ v: key.v, req: J }] : [];

const argUses = (args: readonly { readonly v: ValueId }[]): Use[] => args.map((a) => ({ v: a.v, req: J }));

const reqOf = (t: HType): Req => (t.k === "js" ? J : t.k === "machine" ? { k: "machine", m: t.m } : is(t));

export const operandUses = (op: HOp, intrinsics: readonly IntrinsicDef[], sigOf: SigOf): readonly Use[] => {
  switch (op.op) {
    case "undefined":
    case "null":
    case "empty":
    case "bool":
    case "number":
    case "string":
    case "bigint":
    case "regexp":
    case "templateObject":
    case "restArray":
    case "argumentsObject":
    case "superCall":
    case "functionSelf":
    case "newTargetValue":
    case "homeObject":
    case "importMeta":
    case "globalLoad":
    case "guardAssumption":
    case "caught":
    case "resumed":
    case "machineInt":
    case "globalLexLoad":
      return op.op === "superCall" ? argUses(op.args) : [];
    case "unary":
    case "toNumeric":
    case "toNumber":
    case "toString":
    case "toPropertyKey":
    case "toObject":
    case "toBoolean":
      return [{ v: op.a, req: J }];
    case "binary":
      return [
        { v: op.a, req: J },
        { v: op.b, req: J },
      ];
    case "inc":
    case "dec":
      return [{ v: op.a, req: is(T_NUMERIC) }];
    case "getProp":
    case "deleteProp":
    case "hasProp":
      return [{ v: op.obj, req: J }, ...keyUses(op.key)];
    case "setProp":
      return [{ v: op.obj, req: J }, ...keyUses(op.key), { v: op.val, req: J }];
    case "defineProp":
      return [{ v: op.obj, req: J }, ...keyUses(op.key), ...propDefUses(op.def)];
    case "getSuper":
      return [{ v: op.home, req: J }, { v: op.receiver, req: J }, ...keyUses(op.key)];
    case "setSuper":
      return [{ v: op.home, req: J }, { v: op.receiver, req: J }, ...keyUses(op.key), { v: op.val, req: J }];
    case "privateGet":
    case "privateHas":
      return [{ v: op.obj, req: J }];
    case "privateSet":
      return [{ v: op.obj, req: J }, { v: op.val, req: J }];
    case "privateDefine":
      return [{ v: op.obj, req: J }, ...propDefUses(op.def)];
    case "setPrototype":
      return [{ v: op.obj, req: J }, { v: op.proto, req: J }];
    case "copyDataProperties":
      return [{ v: op.target, req: J }, { v: op.src, req: J }, ...op.excluded.flatMap(keyUses)];
    case "newObject":
      return typeof op.proto === "number" ? [{ v: op.proto, req: J }] : [];
    case "newArray":
      return op.elems.flatMap((e) => (e === "hole" ? [] : [{ v: e, req: J }]));
    case "newArraySpread":
      return [
        ...op.before.flatMap((e) => (e === "hole" ? [] : [{ v: e, req: J }])),
        { v: op.spread, req: J },
        ...op.after.flatMap((e) => (e === "hole" ? [] : [{ v: e.v, req: J }])),
      ];
    case "call":
      return [{ v: op.callee, req: J }, { v: op.thisArg, req: J }, ...argUses(op.args)];
    case "construct":
      return [{ v: op.callee, req: J }, { v: op.newTarget, req: J }, ...argUses(op.args)];
    case "maybeDirectEval":
      return [{ v: op.callee, req: J }, ...argUses(op.args)];
    case "intrinsic": {
      const def = intrinsics[op.id];
      return op.args.map((v, i) => {
        const p = def?.params[i];
        return { v, req: p === undefined || p.k === "js" ? J : p.k === "machine" ? { k: "machine", m: p.m } : is({ k: "cell", kinds: p.kinds }) };
      });
    }
    case "closure":
      return [
        ...op.captures.map((v) => ({ v, req: { k: "captured" } as const })),
        ...(op.home === null ? [] : [{ v: op.home, req: J }]),
      ];
    case "classCreate":
      return [{ v: op.ctor, req: J }, ...(typeof op.parent === "number" ? [{ v: op.parent, req: J }] : [])];
    case "boxNew":
      return [{ v: op.init, req: JE }];
    case "boxLoad":
      return [{ v: op.box, req: { k: "box" } }];
    case "boxStore":
      return [{ v: op.box, req: { k: "box" } }, { v: op.val, req: JE }];
    case "envNew":
      return op.parent === null ? [] : [{ v: op.parent, req: { k: "env" } }];
    case "envLoad":
      return [{ v: op.env, req: { k: "env" } }];
    case "envStore":
      return [{ v: op.env, req: { k: "env" } }, { v: op.val, req: JE }];
    case "checkInit":
      return [{ v: op.v, req: JE }];
    case "dynEnvNew":
      return [...(op.obj === null ? [] : [{ v: op.obj, req: J }]), { v: op.outer, req: { k: "scope" } }];
    case "dynLookup":
    case "dynThis":
    case "dynTypeof":
    case "dynDelete":
      return [{ v: op.scope, req: { k: "dynEnv" } }, ...staticRefUses(op.fallback)];
    case "dynStore":
      return [{ v: op.scope, req: { k: "dynEnv" } }, { v: op.val, req: J }, ...staticRefUses(op.fallback)];
    case "globalStore":
    case "globalLexStore":
      return [{ v: op.val, req: J }];
    case "globalDeclare":
      return op.decls.flatMap((d) => (d.fn === null ? [] : [{ v: d.fn, req: J }]));
    case "getIterator":
    case "forInStart":
      return [{ v: op.obj, req: J }];
    case "iterNext":
      return [{ v: op.rec, req: { k: "iterRecord" } }, ...(op.arg === null ? [] : [{ v: op.arg, req: J }])];
    case "iterResultDone":
    case "iterResultValue":
      return [{ v: op.res, req: J }];
    case "iterClose":
    case "iterCloseOnThrow":
      return [{ v: op.rec, req: { k: "iterRecord" } }];
    case "forInNext":
      return [{ v: op.it, req: { k: "forInIter" } }];
    case "isEmpty":
      return [{ v: op.v, req: JE }];
    case "dynamicImport":
      return [{ v: op.spec, req: J }, ...(op.options === null ? [] : [{ v: op.options, req: J }])];
    case "guardKind":
    case "guardShape":
      return [{ v: op.v, req: J }];
    case "i32":
      return [{ v: op.a, req: is(T_INT32) }, { v: op.b, req: is(T_INT32) }];
    case "f64":
    case "cmpNum":
      return [{ v: op.a, req: is(T_NUMBER) }, { v: op.b, req: is(T_NUMBER) }];
    case "slotLoad":
      return [{ v: op.obj, req: shapeReq(op.shape) }];
    case "slotStore":
      return [{ v: op.obj, req: shapeReq(op.shape) }, { v: op.val, req: J }];
    case "shapeTransition":
      return [{ v: op.obj, req: shapeReq(op.from) }, { v: op.val, req: J }];
    case "elemLoad":
      return [{ v: op.arr, req: { k: "elems", kind: op.kind } }, { v: op.index, req: is(T_INT32) }];
    case "elemStore":
      return [{ v: op.arr, req: { k: "elems", kind: op.kind } }, { v: op.index, req: is(T_INT32) }, { v: op.val, req: J }];
    case "arrayLength":
      return [{ v: op.arr, req: is(T_ARRAY) }];
    case "stringLength":
      return [{ v: op.s, req: is(T_STRING) }];
    case "stringConcat":
      return [{ v: op.a, req: is(T_STRING) }, { v: op.b, req: is(T_STRING) }];
    case "callKnown":
      return [{ v: op.closure, req: J }, { v: op.thisArg, req: J }, ...op.args.map((v) => ({ v, req: J }))];
    case "callDirect": {
      const params = sigOf(op.func)?.params ?? [];
      return op.args.map((v, i) => {
        const p = params[i];
        return { v, req: p === undefined ? J : reqOf(p) };
      });
    }
    case "kill": {
      const t = op.target;
      switch (t.k) {
        case "prop":
          return [{ v: t.obj, req: J }, ...keyUses(t.key)];
        case "elem":
          return [{ v: t.arr, req: J }, { v: t.index, req: J }];
        case "box":
          return [{ v: t.box, req: { k: "box" } }];
        case "env":
          return [{ v: t.env, req: { k: "env" } }];
        case "capture":
          return [{ v: t.closure, req: J }];
        case "global":
          return [];
      }
      break;
    }
    case "materialize":
      return [];
  }
};

const propDefUses = (def: PropDef): Use[] => {
  switch (def.k) {
    case "data":
      return [{ v: def.val, req: J }];
    case "accessor":
      return [...(def.get === null ? [] : [{ v: def.get, req: J }]), ...(def.set === null ? [] : [{ v: def.set, req: J }])];
    case "method":
      return [{ v: def.fn, req: J }];
  }
};

const staticRefUses = (r: StaticRef): Use[] =>
  r.k === "box" ? [{ v: r.box, req: { k: "box" } }] : r.k === "env" ? [{ v: r.env, req: { k: "env" } }] : [];

const ARRAY_KINDS: readonly ElemKind[] = ["packedInt32", "packedDouble", "packedValue", "holeyValue"];

export const satisfies = (t: HType, req: Req): boolean => {
  switch (req.k) {
    case "js":
      return t.k === "js";
    case "is":
      return isSubtype(t, req.ty);
    case "box":
    case "dynEnv":
    case "iterRecord":
    case "forInIter":
    case "env":
      return t.k === req.k;
    case "scope":
      return t.k === "env" || t.k === "dynEnv";
    case "captured":
      return t.k === "js" || t.k === "box";
    case "elems":
      return (
        t.k === "js" &&
        t.prims === 0 &&
        (ARRAY_KINDS.includes(req.kind) ? t.obj?.k === "array" : t.obj?.k === "typedArray" && t.obj.elem === req.kind)
      );
    case "machine":
      return t.k === "machine" && t.m === req.m;
    case "switchOn":
      return t.k === "js" || (t.k === "machine" && t.m === "i32");
    case "cond":
      return isSubtype(t, T_BOOLEAN) || (t.k === "machine" && t.m === "i1");
    case "hasShape":
      return t.k === "js" && t.obj?.k === "shapes" && t.obj.shapes.includes(req.shape);
  }
};

export type HeapPart = "o" | "e" | "x" | "*";
export type Effects = {
  readonly throws: boolean;
  readonly callsJs: boolean;
  readonly allocates: boolean;
  readonly reads: HeapPart | null;
  readonly writes: HeapPart | null;
  readonly deopts: boolean;
};

const fx = (letters: string, reads: HeapPart | null = null, writes: HeapPart | null = null): Effects => ({
  throws: letters.includes("T") || letters.includes("J"),
  callsJs: letters.includes("J"),
  allocates: letters.includes("A") || letters.includes("J"),
  reads: letters.includes("J") ? "*" : reads,
  writes: letters.includes("J") ? "*" : writes,
  deopts: letters.includes("D"),
});

const PURE = fx("");
const FULL = fx("TJA");

export const effectsOf = (op: HOp, intrinsics: readonly IntrinsicDef[]): Effects => {
  switch (op.op) {
    case "undefined":
    case "null":
    case "empty":
    case "bool":
    case "number":
    case "string":
    case "toBoolean":
    case "functionSelf":
    case "newTargetValue":
    case "homeObject":
    case "f64":
    case "cmpNum":
    case "caught":
    case "resumed":
    case "machineInt":
    case "isEmpty":
      return PURE;
    case "unary":
      return op.o === "not" || op.o === "typeof" ? PURE : FULL;
    case "binary":
      return op.o === "===" || op.o === "!==" ? PURE : FULL;
    case "bigint":
    case "regexp":
    case "templateObject":
    case "closure":
    case "boxNew":
    case "envNew":
    case "dynEnvNew":
    case "stringConcat":
    case "materialize":
    case "importMeta":
      return fx("A");
    case "inc":
    case "dec":
      return fx("A");
    case "toObject":
      return fx("TA");
    case "newObject":
    case "restArray":
    case "argumentsObject":
      return fx("A", "e");
    case "newArray":
      return fx("A", "e");
    case "newArraySpread":
      return FULL;
    case "toNumeric":
    case "toNumber":
    case "toString":
    case "toPropertyKey":
    case "getProp":
    case "getSuper":
    case "privateGet":
    case "setProp":
    case "setSuper":
    case "deleteProp":
    case "defineProp":
    case "setPrototype":
    case "hasProp":
    case "privateSet":
    case "privateDefine":
    case "privateHas":
    case "copyDataProperties":
    case "call":
    case "construct":
    case "superCall":
    case "maybeDirectEval":
    case "classCreate":
    case "dynLookup":
    case "dynStore":
    case "dynThis":
    case "dynTypeof":
    case "dynDelete":
    case "globalLoad":
    case "globalStore":
    case "globalDeclare":
    case "getIterator":
    case "iterNext":
    case "iterClose":
    case "iterCloseOnThrow":
    case "iterResultDone":
    case "iterResultValue":
    case "forInStart":
    case "forInNext":
    case "callKnown":
    case "callDirect":
      return FULL;
    case "dynamicImport":
      return fx("A", "*", "*");
    case "intrinsic": {
      const def = intrinsics[op.id];
      if (def === undefined) return FULL;
      return {
        throws: def.effects.throws,
        callsJs: false,
        allocates: def.effects.allocates,
        reads: def.effects.reads ? "*" : null,
        writes: def.effects.writes ? "*" : null,
        deopts: false,
      };
    }
    case "boxLoad":
    case "envLoad":
    case "globalLexLoad":
      return fx("", "e");
    case "boxStore":
    case "envStore":
    case "globalLexStore":
      return fx("", null, "e");
    case "checkInit":
      return fx("T");
    case "guardKind":
    case "guardShape":
    case "guardAssumption":
      return fx("D", "o");
    case "i32":
      return op.state === null ? PURE : fx("D");
    case "slotLoad":
    case "arrayLength":
    case "stringLength":
      return fx("", "o");
    case "slotStore":
    case "shapeTransition":
      return fx("A", "o", "o");
    case "elemLoad":
    case "elemStore":
      return fx("AD", "x", "x");
    case "kill": {
      const k = op.target.k;
      return fx("", null, k === "elem" ? "x" : k === "box" || k === "env" || k === "capture" ? "e" : "o");
    }
  }
};
