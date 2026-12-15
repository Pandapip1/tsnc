import { engineUnicodeData } from "./unicode.js";

export const isUnicodeIDStart = (codePoint: number): boolean => engineUnicodeData.isUnicodeIDStart(codePoint);

export const isUnicodeIDContinue = (codePoint: number): boolean => engineUnicodeData.isUnicodeIDContinue(codePoint);

export const isIdentifierStartChar = (codePoint: number): boolean => isUnicodeIDStart(codePoint) || codePoint === 0x24 || codePoint === 0x5f;

export const isIdentifierPartChar = (codePoint: number): boolean =>
  isUnicodeIDContinue(codePoint) || codePoint === 0x24 || codePoint === 0x200c || codePoint === 0x200d;
