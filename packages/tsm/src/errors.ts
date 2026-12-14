import type { ArgsError, CommandName } from "./args.js";
import type { JsonObjectError } from "./json.js";
import type { ManifestError } from "./manifest.js";
import type { PackageNameError } from "./new-package.js";
import type { PlanError } from "./plan.js";
import type { ProfileError, TsmFieldError } from "./profile.js";

export type IoError =
  | { readonly kind: "not-found"; readonly path: string }
  | { readonly kind: "already-exists"; readonly path: string }
  | { readonly kind: "permission-denied"; readonly path: string }
  | { readonly kind: "not-a-directory"; readonly path: string };

export type DiscoveryError =
  | { readonly kind: "io"; readonly error: IoError }
  | { readonly kind: "manifest"; readonly path: string; readonly error: ManifestError }
  | { readonly kind: "workspaces"; readonly message: string };

export type TsncResolveError =
  | { readonly kind: "not-installed"; readonly packageDir: string }
  | { readonly kind: "no-bin" }
  | { readonly kind: "print-failed" }
  | { readonly kind: "io"; readonly error: IoError }
  | { readonly kind: "manifest"; readonly path: string; readonly error: ManifestError };

export type TsmError =
  | { readonly kind: "args"; readonly error: ArgsError }
  | { readonly kind: "package-name"; readonly error: PackageNameError }
  | { readonly kind: "io"; readonly error: IoError }
  | { readonly kind: "discovery"; readonly error: DiscoveryError }
  | { readonly kind: "manifest"; readonly path: string; readonly error: ManifestError }
  | { readonly kind: "plan"; readonly packageDir: string; readonly error: PlanError }
  | { readonly kind: "tsnc"; readonly packageDir: string; readonly error: TsncResolveError };

const renderJsonError = (error: JsonObjectError): string => {
  switch (error.kind) {
    case "syntax":
      return `invalid JSON: ${error.message}`;
    case "not-an-object":
      return "the top level must be an object";
    case "format-missing":
      return "cannot read the indentation of the file";
  }
};

const renderTsmField = (error: TsmFieldError): string => {
  switch (error.kind) {
    case "not-an-object":
      return 'field "tsm" must be an object';
    case "invalid-profiles":
      return 'field "tsm.profile" must be an object of profiles';
    case "invalid-profile":
      return error.field === null
        ? `profile ${JSON.stringify(error.profile)} must be an object`
        : `profile ${JSON.stringify(error.profile)}: field ${JSON.stringify(error.field)} has the wrong shape`;
  }
};

const renderManifestError = (path: string, error: ManifestError): string => {
  switch (error.kind) {
    case "syntax":
    case "not-an-object":
    case "format-missing":
      return `${path}: ${renderJsonError(error)}`;
    case "invalid-field":
      return `${path}: field ${JSON.stringify(error.field)} has the wrong shape`;
    case "invalid-tsm":
      return `${path}: ${renderTsmField(error.error)}`;
  }
};

const renderCommand = (command: CommandName): string => command;

const renderArgsError = (error: ArgsError): string => {
  switch (error.kind) {
    case "no-command":
      return "no command given";
    case "unknown-command":
      return `unknown command ${JSON.stringify(error.command)}`;
    case "missing-argument":
      return `${renderCommand(error.command)} needs a ${error.argument}`;
    case "unexpected-argument":
      return `${renderCommand(error.command)}: unexpected argument ${JSON.stringify(error.argument)}`;
    case "unknown-flag":
      return `unknown flag --${error.flag}`;
    case "flag-not-for-command":
      return `${renderCommand(error.command)} always uses the dev profile and takes no --${error.flag}`;
    case "conflicting-profile":
      return `${renderCommand(error.command)}: --release and --profile cannot be combined`;
  }
};

const renderNameError = (error: PackageNameError): string => {
  switch (error.kind) {
    case "invalid":
      return `${JSON.stringify(error.name)} is not a valid package name: ${error.reasons.join("; ")}`;
  }
};

const renderIoError = (error: IoError): string => {
  switch (error.kind) {
    case "not-found":
      return `${error.path}: no such file or directory`;
    case "already-exists":
      return `${error.path}: already exists`;
    case "permission-denied":
      return `${error.path}: permission denied`;
    case "not-a-directory":
      return `${error.path}: not a directory`;
  }
};

const renderProfileError = (error: ProfileError): string => {
  switch (error.kind) {
    case "unknown-profile":
      return `unknown profile ${JSON.stringify(error.name)}`;
    case "inherits-cycle":
      return `profiles inherit in a cycle: ${error.chain.join(" -> ")}`;
    case "unknown-parent":
      return `profile ${JSON.stringify(error.profile)} inherits the unknown profile ${JSON.stringify(error.parent)}`;
    case "custom-profile-without-inherits":
      return `custom profile ${JSON.stringify(error.name)} needs an "inherits" field`;
    case "builtin-profile-inherits":
      return `profile ${JSON.stringify(error.name)} is built in and cannot inherit`;
  }
};

const renderPlanError = (error: PlanError): string => {
  switch (error.kind) {
    case "no-package-name":
      return 'package.json has no "name"';
    case "tsnc-not-a-dev-dependency":
      return 'package.json must list tsnc in "devDependencies"';
    case "no-targets":
      return "nothing to build: the package has neither src/lib.ts nor src/main.ts";
    case "no-binary":
      return "nothing to run: the package has no src/main.ts";
    case "no-output-name":
      return "tsnc named no output file";
    case "profile":
      return renderProfileError(error.error);
  }
};

const renderDiscoveryError = (error: DiscoveryError): string => {
  switch (error.kind) {
    case "io":
      return renderIoError(error.error);
    case "manifest":
      return renderManifestError(error.path, error.error);
    case "workspaces":
      return error.message;
  }
};

const renderTsncError = (error: TsncResolveError): string => {
  switch (error.kind) {
    case "not-installed":
      return `tsnc is not installed for ${error.packageDir}; run npm install there`;
    case "print-failed":
      return "tsnc could not name the output files";
    case "no-bin":
      return "the installed tsnc package has no tsnc binary";
    case "io":
      return renderIoError(error.error);
    case "manifest":
      return renderManifestError(error.path, error.error);
  }
};

export const renderError = (error: TsmError): string => {
  switch (error.kind) {
    case "args":
      return renderArgsError(error.error);
    case "package-name":
      return renderNameError(error.error);
    case "io":
      return renderIoError(error.error);
    case "discovery":
      return renderDiscoveryError(error.error);
    case "manifest":
      return renderManifestError(error.path, error.error);
    case "plan":
      return `${error.packageDir}: ${renderPlanError(error.error)}`;
    case "tsnc":
      return `${error.packageDir}: ${renderTsncError(error.error)}`;
  }
};
