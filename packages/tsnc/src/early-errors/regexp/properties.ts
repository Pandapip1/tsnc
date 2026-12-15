import { engineUnicodeData, type NonBinaryProperty } from "./unicode.js";

export type { NonBinaryProperty } from "./unicode.js";

type PropertyRow<Canonical extends string> = { readonly canonical: Canonical; readonly names: readonly string[] };

export const nonBinaryProperties: readonly PropertyRow<NonBinaryProperty>[] = [
  { canonical: "General_Category", names: ["General_Category", "gc"] },
  { canonical: "Script", names: ["Script", "sc"] },
  { canonical: "Script_Extensions", names: ["Script_Extensions", "scx"] },
];

export const binaryProperties: readonly PropertyRow<string>[] = [
  { canonical: "ASCII", names: ["ASCII"] },
  { canonical: "ASCII_Hex_Digit", names: ["ASCII_Hex_Digit", "AHex"] },
  { canonical: "Alphabetic", names: ["Alphabetic", "Alpha"] },
  { canonical: "Any", names: ["Any"] },
  { canonical: "Assigned", names: ["Assigned"] },
  { canonical: "Bidi_Control", names: ["Bidi_Control", "Bidi_C"] },
  { canonical: "Bidi_Mirrored", names: ["Bidi_Mirrored", "Bidi_M"] },
  { canonical: "Case_Ignorable", names: ["Case_Ignorable", "CI"] },
  { canonical: "Cased", names: ["Cased"] },
  { canonical: "Changes_When_Casefolded", names: ["Changes_When_Casefolded", "CWCF"] },
  { canonical: "Changes_When_Casemapped", names: ["Changes_When_Casemapped", "CWCM"] },
  { canonical: "Changes_When_Lowercased", names: ["Changes_When_Lowercased", "CWL"] },
  { canonical: "Changes_When_NFKC_Casefolded", names: ["Changes_When_NFKC_Casefolded", "CWKCF"] },
  { canonical: "Changes_When_Titlecased", names: ["Changes_When_Titlecased", "CWT"] },
  { canonical: "Changes_When_Uppercased", names: ["Changes_When_Uppercased", "CWU"] },
  { canonical: "Dash", names: ["Dash"] },
  { canonical: "Default_Ignorable_Code_Point", names: ["Default_Ignorable_Code_Point", "DI"] },
  { canonical: "Deprecated", names: ["Deprecated", "Dep"] },
  { canonical: "Diacritic", names: ["Diacritic", "Dia"] },
  { canonical: "Emoji", names: ["Emoji"] },
  { canonical: "Emoji_Component", names: ["Emoji_Component", "EComp"] },
  { canonical: "Emoji_Modifier", names: ["Emoji_Modifier", "EMod"] },
  { canonical: "Emoji_Modifier_Base", names: ["Emoji_Modifier_Base", "EBase"] },
  { canonical: "Emoji_Presentation", names: ["Emoji_Presentation", "EPres"] },
  { canonical: "Extended_Pictographic", names: ["Extended_Pictographic", "ExtPict"] },
  { canonical: "Extender", names: ["Extender", "Ext"] },
  { canonical: "Grapheme_Base", names: ["Grapheme_Base", "Gr_Base"] },
  { canonical: "Grapheme_Extend", names: ["Grapheme_Extend", "Gr_Ext"] },
  { canonical: "Hex_Digit", names: ["Hex_Digit", "Hex"] },
  { canonical: "IDS_Binary_Operator", names: ["IDS_Binary_Operator", "IDSB"] },
  { canonical: "IDS_Trinary_Operator", names: ["IDS_Trinary_Operator", "IDST"] },
  { canonical: "ID_Continue", names: ["ID_Continue", "IDC"] },
  { canonical: "ID_Start", names: ["ID_Start", "IDS"] },
  { canonical: "Ideographic", names: ["Ideographic", "Ideo"] },
  { canonical: "Join_Control", names: ["Join_Control", "Join_C"] },
  { canonical: "Logical_Order_Exception", names: ["Logical_Order_Exception", "LOE"] },
  { canonical: "Lowercase", names: ["Lowercase", "Lower"] },
  { canonical: "Math", names: ["Math"] },
  { canonical: "Noncharacter_Code_Point", names: ["Noncharacter_Code_Point", "NChar"] },
  { canonical: "Pattern_Syntax", names: ["Pattern_Syntax", "Pat_Syn"] },
  { canonical: "Pattern_White_Space", names: ["Pattern_White_Space", "Pat_WS"] },
  { canonical: "Quotation_Mark", names: ["Quotation_Mark", "QMark"] },
  { canonical: "Radical", names: ["Radical"] },
  { canonical: "Regional_Indicator", names: ["Regional_Indicator", "RI"] },
  { canonical: "Sentence_Terminal", names: ["Sentence_Terminal", "STerm"] },
  { canonical: "Soft_Dotted", names: ["Soft_Dotted", "SD"] },
  { canonical: "Terminal_Punctuation", names: ["Terminal_Punctuation", "Term"] },
  { canonical: "Unified_Ideograph", names: ["Unified_Ideograph", "UIdeo"] },
  { canonical: "Uppercase", names: ["Uppercase", "Upper"] },
  { canonical: "Variation_Selector", names: ["Variation_Selector", "VS"] },
  { canonical: "White_Space", names: ["White_Space", "space"] },
  { canonical: "XID_Continue", names: ["XID_Continue", "XIDC"] },
  { canonical: "XID_Start", names: ["XID_Start", "XIDS"] },
];

export const binaryPropertiesOfStrings: readonly string[] = [
  "Basic_Emoji",
  "Emoji_Keycap_Sequence",
  "RGI_Emoji_Modifier_Sequence",
  "RGI_Emoji_Flag_Sequence",
  "RGI_Emoji_Tag_Sequence",
  "RGI_Emoji_ZWJ_Sequence",
  "RGI_Emoji",
];

const binaryNames: ReadonlySet<string> = new Set(binaryProperties.flatMap((row) => row.names));

const stringPropertyNames: ReadonlySet<string> = new Set(binaryPropertiesOfStrings);

export const nonBinaryPropertyNamed = (name: string): NonBinaryProperty | null =>
  nonBinaryProperties.find((row) => row.names.includes(name))?.canonical ?? null;

export const isPropertyValue = (property: NonBinaryProperty, value: string): boolean => engineUnicodeData.isPropertyValue(property, value);

export type LoneProperty = "general-category-value" | "binary-property" | "binary-property-of-strings" | "unknown";

export const loneProperty = (text: string): LoneProperty =>
  isPropertyValue("General_Category", text)
    ? "general-category-value"
    : binaryNames.has(text)
      ? "binary-property"
      : stringPropertyNames.has(text)
        ? "binary-property-of-strings"
        : "unknown";
