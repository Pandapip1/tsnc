import type { ProfileSelection } from "./args.js";
import type { ManifestDocument } from "./manifest.js";
import { profileFlags, resolveProfile, type ProfileError } from "./profile.js";
import { err, ok, type Result } from "tsnc/result";

export type PlanError =
  | { readonly kind: "no-package-name" }
  | { readonly kind: "tsnc-not-a-dev-dependency" }
  | { readonly kind: "profile"; readonly error: ProfileError };

export type BuildPlan = {
  readonly tsncArgs: readonly string[];
  readonly output: string;
};

const profileName = (selection: ProfileSelection, fallback: "dev"): string => {
  switch (selection.kind) {
    case "default":
      return fallback;
    case "release":
      return "release";
    case "named":
      return selection.name;
  }
};

export const planBuild = (manifest: ManifestDocument, selection: ProfileSelection): Result<BuildPlan, PlanError> => {
  const name = manifest.manifest.get("name");
  if (name === undefined) return err({ kind: "no-package-name" });
  const devDependencies = manifest.manifest.get("devDependencies");
  if (devDependencies === undefined || !Object.hasOwn(devDependencies, "tsnc")) {
    return err({ kind: "tsnc-not-a-dev-dependency" });
  }
  const profile = resolveProfile(manifest.manifest.get("tsm"), profileName(selection, "dev"));
  if (profile.kind === "err") return err({ kind: "profile", error: profile.error });
  const output = `target/${profile.value.name}/${name}`;
  return ok({
    output,
    tsncArgs: [
      "src/main.ts",
      "-o",
      output,
      "--crate-type=bin",
      "--emit=link",
      ...profileFlags(profile.value),
    ],
  });
};
