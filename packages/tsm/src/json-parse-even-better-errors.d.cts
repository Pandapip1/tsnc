declare module "json-parse-even-better-errors" {
  type JsonValue =
    | null
    | boolean
    | number
    | string
    | readonly JsonValue[]
    | { readonly [key: string]: JsonValue };

  class JSONParseError extends SyntaxError {
    readonly code: "EJSONPARSE";
    readonly position: number;
  }

  function parseJson(text: string): JsonValue;
  namespace parseJson {
    export { JSONParseError };
  }
  export = parseJson;
}
