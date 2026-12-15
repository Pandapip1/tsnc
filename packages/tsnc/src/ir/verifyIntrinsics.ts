import { argIndex, paramConv } from "tsnc-intrinsics/def";
import type { ArgIndex, IntrinsicDef, IntrinsicId, LopTemplate } from "tsnc-intrinsics/def";

export const templateConsumes = (t: LopTemplate): readonly ArgIndex[] => {
  switch (t.op) {
    case "storeRawOwned":
      return [t.val];
    case "iarith":
    case "icmp":
    case "farith":
    case "fcmp":
    case "conv":
    case "loadRaw":
    case "storeRaw":
    case "loadRawOwned":
    case "boxInt32":
    case "boxF64":
    case "boxBool":
    case "boxRef":
    case "unboxInt32":
    case "unboxF64":
    case "unboxBool":
    case "loadShape":
    case "unboxRef":
    case "tagTest":
    case "kindTest":
      return [];
  }
};

export type IntrinsicRowProblem = {
  readonly id: IntrinsicId;
  readonly param: number;
  readonly why: "ownedNotConsumed" | "consumedNotOwned" | "ownedLlvm";
};

export const verifyIntrinsicRows = (defs: readonly IntrinsicDef[]): readonly IntrinsicRowProblem[] =>
  defs.flatMap((def) =>
    def.params.flatMap((p, param): IntrinsicRowProblem[] => {
      const owned = paramConv(p) === "owned";
      switch (def.lower.k) {
        case "lop": {
          const consumed = templateConsumes(def.lower.template).includes(argIndex(param));
          return owned === consumed ? [] : [{ id: def.id, param, why: owned ? "ownedNotConsumed" : "consumedNotOwned" }];
        }
        case "llvm":
          return owned ? [{ id: def.id, param, why: "ownedLlvm" }] : [];
        case "runtime":
        case "c":
          return [];
      }
    }),
  );
