import { Fields, guarded, type Codec, type Schema, type WrongShape } from "./fields.js";
import { isBoolean, isJsonRecord, isString, type JsonRecord, type JsonValue } from "./json.js";
import { err, ok, type Result } from "tsnc/result";

export type OptLevel = 0 | 1 | 2 | 3 | "s" | "z";
export type DebugLevel = boolean | 0 | 1 | 2;
export type Library = "shared" | "static";

export type ProfileFields = {
  readonly inherits: string;
  readonly "opt-level": OptLevel;
  readonly debug: DebugLevel;
  readonly intl: boolean;
  readonly library: Library;
};

export type ProfileFieldName = keyof ProfileFields;

export type Profile = Fields<ProfileFields>;

export type Profiles = { readonly [name: string]: Profile };

export type TsmFields = { readonly profile: Profiles };

export type TsmField = Fields<TsmFields>;

export type TsmFieldError =
  | { readonly kind: "not-an-object" }
  | { readonly kind: "invalid-profiles" }
  | { readonly kind: "invalid-profile"; readonly profile: string; readonly field: ProfileFieldName | null };

const isOptLevel = (value: JsonValue): value is OptLevel =>
  value === 0 || value === 1 || value === 2 || value === 3 || value === "s" || value === "z";

const isLibrary = (value: JsonValue): value is Library => value === "shared" || value === "static";

const isDebugLevel = (value: JsonValue): value is DebugLevel =>
  isBoolean(value) || value === 0 || value === 1 || value === 2;

export const profileSchema: Schema<ProfileFields, WrongShape> = {
  inherits: guarded(isString),
  "opt-level": guarded(isOptLevel),
  debug: guarded(isDebugLevel),
  intl: guarded(isBoolean),
  library: guarded(isLibrary),
};

type ProfilesError = Extract<TsmFieldError, { readonly kind: "invalid-profiles" | "invalid-profile" }>;

const decodeProfiles = (value: JsonValue): Result<Profiles, ProfilesError> => {
  if (!isJsonRecord(value)) return err({ kind: "invalid-profiles" });
  const profiles: (readonly [string, Profile])[] = [];
  for (const [name, entry] of Object.entries(value)) {
    if (!isJsonRecord(entry)) return err({ kind: "invalid-profile", profile: name, field: null });
    const decoded = Fields.decode(profileSchema, entry);
    if (decoded.kind === "err") return err({ kind: "invalid-profile", profile: name, field: decoded.error.field });
    profiles.push([name, decoded.value]);
  }
  return ok(Object.fromEntries(profiles));
};

const encodeProfiles = (profiles: Profiles): JsonRecord =>
  Object.fromEntries(Object.entries(profiles).map(([name, profile]) => [name, profile.encode(profileSchema, {})]));

const profilesCodec: Codec<Profiles, ProfilesError> = { decode: decodeProfiles, encode: encodeProfiles };

export const tsmSchema: Schema<TsmFields, ProfilesError> = { profile: profilesCodec };

export const tsmCodec: Codec<TsmField, TsmFieldError> = {
  decode: (value) => {
    if (!isJsonRecord(value)) return err({ kind: "not-an-object" });
    const decoded = Fields.decode(tsmSchema, value);
    return decoded.kind === "err" ? err(decoded.error.error) : ok(decoded.value);
  },
  encode: (field) => field.encode(tsmSchema, {}),
};

export type ResolvedProfile = {
  readonly name: string;
  readonly optLevel: OptLevel;
  readonly debug: 0 | 1 | 2;
  readonly intl: boolean;
  readonly library: Library;
};

export type ProfileError =
  | { readonly kind: "unknown-profile"; readonly name: string }
  | { readonly kind: "inherits-cycle"; readonly chain: readonly string[] }
  | { readonly kind: "unknown-parent"; readonly profile: string; readonly parent: string }
  | { readonly kind: "custom-profile-without-inherits"; readonly name: string }
  | { readonly kind: "builtin-profile-inherits"; readonly name: string };

type Settings = {
  readonly optLevel: OptLevel;
  readonly debug: DebugLevel;
  readonly intl: boolean;
  readonly library: Library;
};

const builtins = {
  dev: { optLevel: 0, debug: true, intl: true, library: "shared" },
  release: { optLevel: 3, debug: false, intl: true, library: "shared" },
} as const satisfies { readonly [name: string]: Settings };

const builtinOf = (name: string): Settings | undefined =>
  Object.entries(builtins).find(([builtin]) => builtin === name)?.[1];

const debugNumber = (debug: DebugLevel): 0 | 1 | 2 => (debug === true ? 2 : debug === false ? 0 : debug);

const settingsOf = (profile: Profile | undefined, base: Settings): Settings => ({
  optLevel: profile?.get("opt-level") ?? base.optLevel,
  debug: profile?.get("debug") ?? base.debug,
  intl: profile?.get("intl") ?? base.intl,
  library: profile?.get("library") ?? base.library,
});

export const resolveProfile = (field: TsmField | undefined, name: string): Result<ResolvedProfile, ProfileError> => {
  const profiles: Profiles = field?.get("profile") ?? {};
  const resolve = (current: string, chain: readonly string[]): Result<Settings, ProfileError> => {
    if (chain.includes(current)) return err({ kind: "inherits-cycle", chain: [...chain, current] });
    const declared = Object.hasOwn(profiles, current) ? profiles[current] : undefined;
    const builtin = builtinOf(current);
    if (builtin !== undefined) {
      return declared?.get("inherits") === undefined
        ? ok(settingsOf(declared, builtin))
        : err({ kind: "builtin-profile-inherits", name: current });
    }
    if (declared === undefined) return err({ kind: "unknown-profile", name: current });
    const parent = declared.get("inherits");
    if (parent === undefined) return err({ kind: "custom-profile-without-inherits", name: current });
    if (!Object.hasOwn(profiles, parent) && builtinOf(parent) === undefined) {
      return err({ kind: "unknown-parent", profile: current, parent });
    }
    const base = resolve(parent, [...chain, current]);
    return base.kind === "err" ? base : ok(settingsOf(declared, base.value));
  };
  const settings = resolve(name, []);
  return settings.kind === "err"
    ? settings
    : ok({ name, optLevel: settings.value.optLevel, debug: debugNumber(settings.value.debug), intl: settings.value.intl, library: settings.value.library });
};

export const profileFlags = (profile: ResolvedProfile): readonly string[] => [
  "-C",
  `opt-level=${profile.optLevel}`,
  "-C",
  `debuginfo=${profile.debug}`,
  "-C",
  `intl=${profile.intl ? "on" : "off"}`,
];

const profileOf = (settings: Settings): Profile =>
  Fields.empty<ProfileFields>()
    .with("opt-level", settings.optLevel)
    .with("debug", settings.debug)
    .with("intl", settings.intl)
    .with("library", settings.library);

export const defaultTsmField: TsmField = Fields.empty<TsmFields>().with("profile", {
  dev: profileOf(builtins.dev),
  release: profileOf(builtins.release),
});
