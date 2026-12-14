import { Fields, guarded, type Schema, type WrongShape } from "./fields.js";
import {
  isBoolean,
  isJsonRecord,
  isString,
  isStringArray,
  isStringMap,
  parseJsonObject,
  stringifyJsonObject,
  type JsonFormat,
  type JsonObjectError,
  type JsonRecord,
  type JsonValue,
  type StringMap,
} from "./json.js";
import { isWorkspaces, type Workspaces } from "./manifest.js";
import { err, ok, type Result } from "tsnc/result";

export type LockPackageFields = {
  readonly name: string;
  readonly version: string;
  readonly resolved: string;
  readonly integrity: string;
  readonly deprecated: string;
  readonly link: boolean;
  readonly dev: boolean;
  readonly optional: boolean;
  readonly devOptional: boolean;
  readonly inBundle: boolean;
  readonly peer: boolean;
  readonly hasInstallScript: boolean;
  readonly dependencies: StringMap;
  readonly devDependencies: StringMap;
  readonly peerDependencies: StringMap;
  readonly optionalDependencies: StringMap;
  readonly bin: string | StringMap;
  readonly engines: StringMap | readonly string[];
  readonly workspaces: Workspaces;
  readonly cpu: readonly string[];
  readonly os: readonly string[];
};

export type LockPackageFieldName = keyof LockPackageFields;

export type LockPackage = Fields<LockPackageFields>;

export type LockPackages = { readonly [path: string]: LockPackage };

export type LockfileOptionalFields = {
  readonly name: string;
  readonly version: string;
  readonly requires: boolean;
};

export type LockfileHeld = "lockfileVersion" | "packages";

export type Lockfile = {
  readonly lockfileVersion: 3;
  readonly packages: LockPackages;
  readonly rest: Fields<LockfileOptionalFields, LockfileHeld>;
};

export type LockfileFieldName = keyof LockfileOptionalFields | LockfileHeld;

export type LockfileDocument = { readonly format: JsonFormat; readonly lockfile: Lockfile };

export type LockfileError =
  | JsonObjectError
  | { readonly kind: "missing-lockfile-version" }
  | { readonly kind: "unsupported-lockfile-version"; readonly found: JsonValue }
  | { readonly kind: "missing-packages" }
  | { readonly kind: "invalid-field"; readonly field: LockfileFieldName }
  | { readonly kind: "invalid-package"; readonly path: string; readonly field: LockPackageFieldName | null };


const isBin = (value: JsonValue): value is string | StringMap => isString(value) || isStringMap(value);

const isEngines = (value: JsonValue): value is StringMap | readonly string[] =>
  isStringMap(value) || isStringArray(value);

const packageSchema: Schema<LockPackageFields, WrongShape> = {
  name: guarded(isString),
  version: guarded(isString),
  resolved: guarded(isString),
  integrity: guarded(isString),
  deprecated: guarded(isString),
  link: guarded(isBoolean),
  dev: guarded(isBoolean),
  optional: guarded(isBoolean),
  devOptional: guarded(isBoolean),
  inBundle: guarded(isBoolean),
  peer: guarded(isBoolean),
  hasInstallScript: guarded(isBoolean),
  dependencies: guarded(isStringMap),
  devDependencies: guarded(isStringMap),
  peerDependencies: guarded(isStringMap),
  optionalDependencies: guarded(isStringMap),
  bin: guarded(isBin),
  engines: guarded(isEngines),
  workspaces: guarded(isWorkspaces),
  cpu: guarded(isStringArray),
  os: guarded(isStringArray),
};

type PackageError = { readonly path: string; readonly field: LockPackageFieldName | null };

const decodePackages = (value: JsonValue): Result<LockPackages, PackageError | null> => {
  if (!isJsonRecord(value)) return err(null);
  const packages: (readonly [string, LockPackage])[] = [];
  for (const [path, entry] of Object.entries(value)) {
    if (!isJsonRecord(entry)) return err({ path, field: null });
    const decoded = Fields.decode(packageSchema, entry);
    if (decoded.kind === "err") return err({ path, field: decoded.error.field });
    packages.push([path, decoded.value]);
  }
  return ok(Object.fromEntries(packages));
};

const encodePackages = (packages: LockPackages): JsonRecord =>
  Object.fromEntries(Object.entries(packages).map(([path, entry]) => [path, entry.encode(packageSchema, {})]));

const optionalSchema: Schema<LockfileOptionalFields, WrongShape> = {
  name: guarded(isString),
  version: guarded(isString),
  requires: guarded(isBoolean),
};

export const parseLockfile = (text: string): Result<LockfileDocument, LockfileError> => {
  const document = parseJsonObject(text);
  if (document.kind === "err") return document;
  const record = document.value.record;
  const rest = Fields.decodeHeld(optionalSchema, ["lockfileVersion", "packages"] as const, record);
  if (rest.kind === "err") {
    return err(
      rest.error.kind === "field"
        ? { kind: "invalid-field", field: rest.error.field }
        : rest.error.name === "lockfileVersion"
          ? { kind: "missing-lockfile-version" }
          : { kind: "missing-packages" },
    );
  }
  const version = record["lockfileVersion"] ?? null;
  if (version !== 3) return err({ kind: "unsupported-lockfile-version", found: version });
  const packages = decodePackages(record["packages"] ?? null);
  if (packages.kind === "err") {
    return err(
      packages.error === null
        ? { kind: "invalid-field", field: "packages" }
        : { kind: "invalid-package", path: packages.error.path, field: packages.error.field },
    );
  }
  return ok({
    format: document.value.format,
    lockfile: { lockfileVersion: version, packages: packages.value, rest: rest.value },
  });
};

export const serializeLockfile = (document: LockfileDocument): string =>
  stringifyJsonObject({
    format: document.format,
    record: document.lockfile.rest.encode(optionalSchema, {
      lockfileVersion: document.lockfile.lockfileVersion,
      packages: encodePackages(document.lockfile.packages),
    }),
  });
