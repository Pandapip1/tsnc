import type { ArgIndex, LopTemplate } from "tsnc-intrinsics/def";
import type { LOp, ValueId } from "../ir/index.js";

export const fillLop = (template: LopTemplate, args: readonly ValueId[]): LOp => {
  const v = (i: ArgIndex): ValueId => {
    const arg = args[i];
    if (arg === undefined) throw new Error(`lir-build internal error: template argument ${i} of ${args.length}`);
    return arg;
  };
  switch (template.op) {
    case "iarith":
    case "icmp":
    case "fcmp":
      return { ...template, a: v(template.a), b: v(template.b) };
    case "farith":
      return { ...template, a: v(template.a), b: template.b === null ? null : v(template.b) };
    case "conv":
    case "boxInt32":
    case "boxF64":
    case "boxBool":
    case "boxRef":
    case "unboxInt32":
    case "unboxF64":
    case "unboxBool":
    case "loadShape":
    case "loadRcword":
    case "cellPage":
    case "cellKey":
    case "retireCell":
    case "unboxRef":
    case "tagTest":
      return { ...template, a: v(template.a) };
    case "loadRaw":
    case "loadRawOwned":
      return { ...template, ptr: v(template.ptr) };
    case "storeRaw":
    case "storeRawOwned":
      return { ...template, ptr: v(template.ptr), val: v(template.val) };
    case "storeRcword":
      return { ...template, a: v(template.a), val: v(template.val) };
  }
};
