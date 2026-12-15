export type NonBinaryProperty = "General_Category" | "Script" | "Script_Extensions";

export type UnicodeData = {
  readonly isUnicodeIDStart: (codePoint: number) => boolean;
  readonly isUnicodeIDContinue: (codePoint: number) => boolean;
  readonly isPropertyValue: (property: NonBinaryProperty, value: string) => boolean;
};

const idStart = /^\p{ID_Start}$/u;
const idContinue = /^\p{ID_Continue}$/u;
const propertyValueText = /^[A-Za-z0-9_]+$/;

const engineCompiles = (source: string): boolean => {
  try {
    new RegExp(source, "u");
    return true;
  } catch (failure) {
    if (failure instanceof SyntaxError) return false;
    throw failure;
  }
};

export const engineUnicodeData: UnicodeData = {
  isUnicodeIDStart: (codePoint) => idStart.test(String.fromCodePoint(codePoint)),
  isUnicodeIDContinue: (codePoint) => idContinue.test(String.fromCodePoint(codePoint)),
  isPropertyValue: (property, value) => propertyValueText.test(value) && engineCompiles(`\\p{${property}=${value}}`),
};
