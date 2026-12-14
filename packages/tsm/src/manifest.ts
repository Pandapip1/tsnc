import { Fields, guarded, type Schema, type WrongShape } from "./fields.js";
import {
  hasOptionalField,
  hasRequiredField,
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
import { tsmCodec, type TsmField, type TsmFieldError } from "./profile.js";
import { err, ok, type Result } from "./result.js";

export type ModuleType = "module" | "commonjs";

export type Exports =
  | null
  | string
  | readonly Exports[]
  | { readonly [key: string]: Exports };

export type Bin = string | StringMap;

export type LicenseObject = JsonRecord & { readonly type: string; readonly url?: string };
export type License = string | LicenseObject | readonly LicenseObject[];

export type WorkspacesObject = JsonRecord & {
  readonly packages?: readonly string[];
  readonly nohoist?: readonly string[];
};
export type Workspaces = readonly string[] | WorkspacesObject;

export type ManifestFields = {
  readonly name: string;
  readonly version: string;
  readonly private: boolean;
  readonly description: string;
  readonly main: string;
  readonly license: License;
  readonly exports: Exports;
  readonly bin: Bin;
  readonly scripts: StringMap;
  readonly dependencies: StringMap;
  readonly devDependencies: StringMap;
  readonly peerDependencies: StringMap;
  readonly optionalDependencies: StringMap;
  readonly workspaces: Workspaces;
  readonly type: ModuleType;
  readonly engines: StringMap;
  readonly files: readonly string[];
  readonly tsm: TsmField;
};

export type ManifestFieldName = keyof ManifestFields;

export type Manifest = Fields<ManifestFields>;

export type ManifestDocument = { readonly format: JsonFormat; readonly manifest: Manifest };

export type ManifestError =
  | JsonObjectError
  | { readonly kind: "invalid-field"; readonly field: ManifestFieldName }
  | { readonly kind: "invalid-tsm"; readonly error: TsmFieldError };

const isExports = (value: JsonValue): value is Exports =>
  value === null ||
  isString(value) ||
  (Array.isArray(value) && value.every(isExports)) ||
  (isJsonRecord(value) && Object.values(value).every(isExports));

const isBin = (value: JsonValue): value is Bin => isString(value) || isStringMap(value);

const isLicenseObject = (value: JsonValue): value is LicenseObject =>
  isJsonRecord(value) && hasRequiredField(value, "type", isString) && hasOptionalField(value, "url", isString);

const isLicense = (value: JsonValue): value is License =>
  isString(value) || isLicenseObject(value) || (Array.isArray(value) && value.every(isLicenseObject));

export const isWorkspaces = (value: JsonValue): value is Workspaces =>
  isStringArray(value) ||
  (isJsonRecord(value) &&
    hasOptionalField(value, "packages", isStringArray) &&
    hasOptionalField(value, "nohoist", isStringArray));

const isModuleType = (value: JsonValue): value is ModuleType =>
  value === "module" || value === "commonjs";

export const manifestSchema: Schema<ManifestFields, WrongShape | TsmFieldError> = {
  name: guarded(isString),
  version: guarded(isString),
  private: guarded(isBoolean),
  description: guarded(isString),
  main: guarded(isString),
  license: guarded(isLicense),
  exports: guarded(isExports),
  bin: guarded(isBin),
  scripts: guarded(isStringMap),
  dependencies: guarded(isStringMap),
  devDependencies: guarded(isStringMap),
  peerDependencies: guarded(isStringMap),
  optionalDependencies: guarded(isStringMap),
  workspaces: guarded(isWorkspaces),
  type: guarded(isModuleType),
  engines: guarded(isStringMap),
  files: guarded(isStringArray),
  tsm: tsmCodec,
};

export const parseManifest = (text: string): Result<ManifestDocument, ManifestError> => {
  const document = parseJsonObject(text);
  if (document.kind === "err") return document;
  const manifest = Fields.decode(manifestSchema, document.value.record);
  if (manifest.kind === "err") {
    const { field, error } = manifest.error;
    return err(error.kind === "wrong-shape" ? { kind: "invalid-field", field } : { kind: "invalid-tsm", error });
  }
  return ok({ format: document.value.format, manifest: manifest.value });
};

export const serializeManifest = (document: ManifestDocument): string =>
  stringifyJsonObject({ format: document.format, record: document.manifest.encode(manifestSchema, {}) });
