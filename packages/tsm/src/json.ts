import parseJsonEvenBetter from "json-parse-even-better-errors";
import { err, ok, type Result } from "tsnc/result";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type JsonRecord = { readonly [key: string]: JsonValue };

export type JsonFormat = { readonly indent: string; readonly newline: string };

export type JsonObjectDocument = { readonly format: JsonFormat; readonly record: JsonRecord };

export type JsonObjectError =
  | { readonly kind: "syntax"; readonly message: string }
  | { readonly kind: "not-an-object" }
  | { readonly kind: "format-missing" };

const indentKey = Symbol.for("indent");
const newlineKey = Symbol.for("newline");

export const isJsonRecord = (value: JsonValue): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parse = (text: string): Result<JsonValue, JsonObjectError> => {
  try {
    return ok(parseJsonEvenBetter(text));
  } catch (cause: unknown) {
    if (cause instanceof parseJsonEvenBetter.JSONParseError) {
      return err({ kind: "syntax", message: cause.message });
    }
    throw cause;
  }
};

export const parseJsonObject = (text: string): Result<JsonObjectDocument, JsonObjectError> => {
  const parsed = parse(text);
  if (parsed.kind === "err") return parsed;
  const record = parsed.value;
  if (!isJsonRecord(record)) return err({ kind: "not-an-object" });
  const indent: unknown = Reflect.get(record, indentKey);
  const newline: unknown = Reflect.get(record, newlineKey);
  if (typeof indent !== "string" || typeof newline !== "string") return err({ kind: "format-missing" });
  return ok({ format: { indent, newline }, record });
};

export const stringifyJsonObject = (document: JsonObjectDocument): string =>
  JSON.stringify(document.record, null, document.format.indent).replaceAll("\n", document.format.newline) +
  document.format.newline;

export const isString = (value: JsonValue): value is string => typeof value === "string";
export const isBoolean = (value: JsonValue): value is boolean => typeof value === "boolean";

export const isStringArray = (value: JsonValue): value is readonly string[] =>
  Array.isArray(value) && value.every(isString);

export type StringMap = { readonly [key: string]: string };

export const isStringMap = (value: JsonValue): value is StringMap =>
  isJsonRecord(value) && Object.values(value).every(isString);

export const hasOptionalField = <R extends JsonRecord, K extends string, V extends JsonValue>(
  record: R,
  name: K,
  accepts: (value: JsonValue) => value is V,
): record is R & { readonly [P in K]?: V } => {
  const value = record[name];
  return !Object.hasOwn(record, name) || (value !== undefined && accepts(value));
};

export const hasRequiredField = <R extends JsonRecord, K extends string, V extends JsonValue>(
  record: R,
  name: K,
  accepts: (value: JsonValue) => value is V,
): record is R & { readonly [P in K]: V } => {
  const value = record[name];
  return Object.hasOwn(record, name) && value !== undefined && accepts(value);
};
