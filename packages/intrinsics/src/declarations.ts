import { CELL_KINDS, MACHINE_TYPES, paramType, type IntrinsicDef, type IntrinsicResult, type MachineOrJs, type MachineType } from "./def.js";

export const MODULE_NAME = "tsnc:intrinsics";

const carrier = (t: MachineType): "number" | "bigint" => (t === "i64" || t === "ptr" ? "bigint" : "number");

const tsType = (t: MachineOrJs): string => {
  switch (t.k) {
    case "machine":
      return t.m;
    case "js":
      return "unknown";
    case "ref":
      return `Cell<${t.kinds.map((k) => JSON.stringify(k)).join(" | ")}>`;
  }
};

const resultType = (r: IntrinsicResult): string => (r === null ? "void" : r.k === "never" ? "never" : tsType(r));

const signature = (def: IntrinsicDef): string =>
  `  export function ${def.name}(${def.params.map((p, i) => `a${i}: ${tsType(paramType(p))}`).join(", ")}): ${resultType(def.result)};`;

export const declarationFile = (table: readonly IntrinsicDef[]): string =>
  [
    `declare module ${JSON.stringify(MODULE_NAME)} {`,
    "  const machineBrand: unique symbol;",
    "  const cellBrand: unique symbol;",
    ...MACHINE_TYPES.map((t) => `  export type ${t} = ${carrier(t)} & { readonly [machineBrand]: ${JSON.stringify(t)} };`),
    `  export type CellKind = ${CELL_KINDS.map((k) => JSON.stringify(k)).join(" | ")};`,
    "  export type Cell<K extends CellKind> = { readonly [cellBrand]: K };",
    ...table.map(signature),
    "}",
    "",
  ].join("\n");
