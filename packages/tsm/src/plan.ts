import { err, ok, type Result } from "tsnc/result";
import type { ProfileSelection } from "./args.js";
import type { ManifestDocument } from "./manifest.js";
import { profileFlags, resolveProfile, type ProfileError, type ResolvedProfile } from "./profile.js";

export type PlanError =
  | { readonly kind: "no-package-name" }
  | { readonly kind: "tsnc-not-a-dev-dependency" }
  | { readonly kind: "no-targets" }
  | { readonly kind: "no-binary" }
  | { readonly kind: "several-binaries"; readonly names: readonly string[] }
  | { readonly kind: "no-output-name" }
  | { readonly kind: "profile"; readonly error: ProfileError };

export type CrateType = "bin" | "dylib";

export type BuildUnit = {
  readonly crateType: CrateType;
  readonly outDir: string;
  readonly tsncArgs: readonly string[];
  readonly printArgs: readonly string[];
};

export type Executable = { readonly name: string; readonly unit: BuildUnit };

export type BuildPlan = {
  readonly units: readonly BuildUnit[];
  readonly executables: readonly Executable[];
};

export type TestPlan = {
  readonly tests: readonly { readonly input: string; readonly unit: BuildUnit }[];
};

const profileName = (selection: ProfileSelection): string => {
  switch (selection.kind) {
    case "default":
      return "dev";
    case "release":
      return "release";
    case "named":
      return selection.name;
  }
};

const unscoped = (name: string): string => name.slice(name.lastIndexOf("/") + 1);

type Prepared = { readonly name: string; readonly profile: ResolvedProfile };

const prepare = (manifest: ManifestDocument, selection: ProfileSelection): Result<Prepared, PlanError> => {
  const name = manifest.manifest.get("name");
  if (name === undefined) return err({ kind: "no-package-name" });
  const devDependencies = manifest.manifest.get("devDependencies");
  if (devDependencies === undefined || !Object.hasOwn(devDependencies, "tsnc")) {
    return err({ kind: "tsnc-not-a-dev-dependency" });
  }
  const profile = resolveProfile(manifest.manifest.get("tsm"), profileName(selection));
  return profile.kind === "err" ? err({ kind: "profile", error: profile.error }) : ok({ name, profile: profile.value });
};

const unitOf = (
  input: string,
  crateName: string,
  outDir: string,
  crateType: CrateType,
  profile: ResolvedProfile,
): BuildUnit => {
  const where = [input, "--crate-name", crateName, "--out-dir", outDir, `--crate-type=${crateType}`];
  return {
    crateType,
    outDir,
    tsncArgs: [...where, "--emit=link", ...profileFlags(profile)],
    printArgs: [...where, "--print=file-names"],
  };
};

export const planBuild = (manifest: ManifestDocument, selection: ProfileSelection): Result<BuildPlan, PlanError> => {
  const prepared = prepare(manifest, selection);
  if (prepared.kind === "err") return prepared;
  const { name, profile } = prepared.value;
  const outDir = `target/${profile.name}`;
  const main = manifest.manifest.get("main");
  const bin = manifest.manifest.get("bin");
  const library = main === undefined ? [] : [unitOf(main, unscoped(name), outDir, "dylib", profile)];
  const executables: readonly Executable[] =
    bin === undefined
      ? []
      : typeof bin === "string"
        ? [{ name: unscoped(name), unit: unitOf(bin, unscoped(name), outDir, "bin", profile) }]
        : Object.entries(bin).map(([command, source]) => ({
            name: command,
            unit: unitOf(source, command, outDir, "bin", profile),
          }));
  const units = [...library, ...executables.map((executable) => executable.unit)];
  return units.length === 0 ? err({ kind: "no-targets" }) : ok({ units, executables });
};

export const planTests = (
  manifest: ManifestDocument,
  selection: ProfileSelection,
  files: readonly string[],
): Result<TestPlan, PlanError> => {
  const prepared = prepare(manifest, selection);
  if (prepared.kind === "err") return prepared;
  const { profile } = prepared.value;
  return ok({
    tests: files.map((input) => {
      const directory = input.slice(0, Math.max(0, input.lastIndexOf("/")));
      const crateName = input.slice(input.lastIndexOf("/") + 1).replace(/\.ts$/, "");
      return { input, unit: unitOf(input, crateName, `target/${profile.name}/${directory}`, "bin", profile) };
    }),
  });
};
