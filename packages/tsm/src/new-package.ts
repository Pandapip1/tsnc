import validateNpmPackageName from "validate-npm-package-name";
import { Fields } from "./fields.js";
import { serializeManifest, type Manifest, type ManifestFields } from "./manifest.js";
import { defaultTsmField } from "./profile.js";
import { err, ok, type Result } from "tsnc/result";

export type PackageNameError = {
  readonly kind: "invalid";
  readonly name: string;
  readonly reasons: readonly string[];
};

export const directoryOf = (name: string): string => name.slice(name.lastIndexOf("/") + 1);

export type NewFile = { readonly path: string; readonly contents: string };

export type NewPackagePlan = {
  readonly directory: string;
  readonly files: readonly NewFile[];
};

const tsconfig = {
  compilerOptions: {
    target: "es2025",
    module: "nodenext",
    strict: true,
  },
  include: ["src"],
};

const validate = (name: string): Result<string, PackageNameError> => {
  const verdict = validateNpmPackageName(name);
  return verdict.validForNewPackages
    ? ok(name)
    : err({ kind: "invalid", name, reasons: [...(verdict.errors ?? []), ...(verdict.warnings ?? [])] });
};

const manifestFor = (name: string, tsncSpecifier: string): Manifest =>
  Fields.empty<ManifestFields>()
    .with("name", name)
    .with("version", "0.1.0")
    .with("type", "module")
    .with("bin", { [directoryOf(name)]: "src/main.ts" })
    .with("devDependencies", { tsnc: tsncSpecifier })
    .with("tsm", defaultTsmField);

export const planNewPackage = (name: string, tsncSpecifier: string): Result<NewPackagePlan, PackageNameError> => {
  const valid = validate(name);
  if (valid.kind === "err") return valid;
  const manifest = serializeManifest({
    format: { indent: "  ", newline: "\n" },
    manifest: manifestFor(valid.value, tsncSpecifier),
  });
  return ok({
    directory: directoryOf(valid.value),
    files: [
      { path: "package.json", contents: manifest },
      { path: "src/main.ts", contents: 'console.log("Hello, world!");\n' },
      { path: "tsconfig.json", contents: `${JSON.stringify(tsconfig, null, 2)}\n` },
      { path: ".gitignore", contents: "node_modules/\ntarget/\n" },
    ],
  });
};
