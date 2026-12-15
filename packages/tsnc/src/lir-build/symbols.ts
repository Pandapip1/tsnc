import type { FuncId, SourceFile, Symbol_ } from "../ir/index.js";

export type EntryKind = "direct" | "generic";

const utf8Length = (s: string): number => new TextEncoder().encode(s).length;

const withoutExtension = (path: string): string => {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  return dot > slash + 1 ? path.slice(0, dot) : path;
};

export const entrySymbol = (strings: readonly string[], file: SourceFile, name: string, entry: EntryKind, func: FuncId): Symbol_ => {
  const text = (id: number): string => {
    const s = strings[id];
    if (s === undefined) throw new Error(`lir-build internal error: string ${id} is outside the string table`);
    return s;
  };
  const parts = [text(file.package), ...withoutExtension(text(file.path)).split("/").filter((p) => p !== ""), `${name}.${entry}.${func}`];
  return { mangled: `_ZN${parts.map((p) => `${utf8Length(p)}${p}`).join("")}Ev` };
};
