import type { CrateType } from "./args.js";

export type TargetOs = "windows" | "macos" | "linux";

export const targetOsOfTriple = (triple: string): TargetOs | null => {
  if (triple.includes("windows")) return "windows";
  if (triple.includes("apple") || triple.includes("darwin")) return "macos";
  if (triple.includes("linux")) return "linux";
  return null;
};

export const hostOs = (platform: NodeJS.Platform): TargetOs | null => {
  switch (platform) {
    case "win32":
      return "windows";
    case "darwin":
      return "macos";
    case "linux":
      return "linux";
    default:
      return null;
  }
};

const dylibNames = (crateName: string, os: TargetOs): readonly string[] =>
  os === "windows"
    ? [`${crateName}.dll`, `${crateName}.dll.lib`]
    : os === "macos"
      ? [`lib${crateName}.dylib`]
      : [`lib${crateName}.so`];

export const outputFileNames = (crateType: CrateType, crateName: string, os: TargetOs): readonly string[] => {
  switch (crateType) {
    case "bin":
      return [os === "windows" ? `${crateName}.exe` : crateName];
    case "dylib":
      return dylibNames(crateName, os);
    case "staticlib":
      return [os === "windows" ? `${crateName}.lib` : `lib${crateName}.a`];
  }
};
