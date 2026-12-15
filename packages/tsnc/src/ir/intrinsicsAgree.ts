import type {
  ConvOp as DefConvOp,
  FArithOp as DefFArithOp,
  FCmpOp as DefFCmpOp,
  FloatBits as DefFloatBits,
  IArithOp as DefIArithOp,
  ICmpOp as DefICmpOp,
  IntBits as DefIntBits,
  LopTemplate,
  LTypeTemplate,
  TagTest as DefTagTest,
} from "tsnc-intrinsics/def";
import type { ConvOp, FArithOp, FCmpOp, FloatBits, IArithOp, ICmpOp, IntBits, LOp, LType, TagTest } from "./lir.js";

type Holds<T extends true> = T;
export type Within<A, B> = [A] extends [B] ? true : false;
export type TemplateFor<K extends LopTemplate["op"]> = LopTemplate extends infer T
  ? T extends { readonly op: infer O }
    ? K extends O
      ? T
      : never
    : never
  : never;
export type SameKeys<K extends LopTemplate["op"]> =
  Within<keyof TemplateFor<K>, keyof Extract<LOp, { op: K }>> extends true
    ? Within<keyof Extract<LOp, { op: K }>, keyof TemplateFor<K>>
    : false;

export type IntrinsicListsAgree = [
  Holds<Within<DefIArithOp, IArithOp>>,
  Holds<Within<DefICmpOp, ICmpOp>>,
  Holds<Within<DefFArithOp, FArithOp>>,
  Holds<Within<DefFCmpOp, FCmpOp>>,
  Holds<Within<DefConvOp, ConvOp>>,
  Holds<Within<DefTagTest, TagTest>>,
  Holds<Within<DefIntBits, IntBits>>,
  Holds<Within<DefFloatBits, FloatBits>>,
  Holds<Within<LTypeTemplate, LType>>,
  Holds<Within<LopTemplate["op"], LOp["op"]>>,
  Holds<{ [K in LopTemplate["op"]]: SameKeys<K> }[LopTemplate["op"]]>,
];
