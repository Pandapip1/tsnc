import { err, ok, type Result } from "tsnc/result";

export type ProfileSelection =
  | { readonly kind: "default" }
  | { readonly kind: "release" }
  | { readonly kind: "named"; readonly name: string };

export type LibraryChoice = { readonly kind: "profile" } | { readonly kind: "static" };

export type CommandName = "new" | "build" | "run" | "test";

export type Command =
  | { readonly kind: "help" }
  | { readonly kind: "new"; readonly name: string }
  | { readonly kind: "build"; readonly profile: ProfileSelection; readonly library: LibraryChoice }
  | {
      readonly kind: "run";
      readonly profile: ProfileSelection;
      readonly library: LibraryChoice;
      readonly args: readonly string[];
    }
  | { readonly kind: "test"; readonly filter: string | null };

export type ArgsError =
  | { readonly kind: "no-command" }
  | { readonly kind: "unknown-command"; readonly command: string }
  | { readonly kind: "missing-argument"; readonly command: "new"; readonly argument: "name" }
  | { readonly kind: "unexpected-argument"; readonly command: CommandName; readonly argument: string }
  | { readonly kind: "unknown-flag"; readonly flag: string }
  | { readonly kind: "flag-not-for-command"; readonly command: "test"; readonly flag: "release" | "profile" | "static" }
  | { readonly kind: "conflicting-profile"; readonly command: CommandName };

export type ParsedArgs = {
  readonly positionals: readonly string[];
  readonly forwarded: readonly string[];
  readonly unknownFlags: readonly string[];
  readonly help: boolean;
  readonly release: boolean;
  readonly profile: string | null;
  readonly staticLibrary: boolean;
};

const profileOf = (command: CommandName, parsed: ParsedArgs): Result<ProfileSelection, ArgsError> => {
  if (parsed.release && parsed.profile !== null) return err({ kind: "conflicting-profile", command });
  return ok(
    parsed.release
      ? { kind: "release" }
      : parsed.profile === null
        ? { kind: "default" }
        : { kind: "named", name: parsed.profile },
  );
};

export const commandFrom = (parsed: ParsedArgs): Result<Command, ArgsError> => {
  const [unknownFlag] = parsed.unknownFlags;
  if (unknownFlag !== undefined) return err({ kind: "unknown-flag", flag: unknownFlag });
  const [command, first, second] = parsed.positionals;
  if (parsed.help || command === "help") return ok({ kind: "help" });
  switch (command) {
    case undefined:
      return err({ kind: "no-command" });
    case "new":
      if (first === undefined) return err({ kind: "missing-argument", command: "new", argument: "name" });
      if (second !== undefined) return err({ kind: "unexpected-argument", command: "new", argument: second });
      return ok({ kind: "new", name: first });
    case "build":
    case "run":
    case "test": {
      const library: LibraryChoice = parsed.staticLibrary ? { kind: "static" } : { kind: "profile" };
      if (command === "test") {
        if (parsed.release) return err({ kind: "flag-not-for-command", command, flag: "release" });
        if (parsed.profile !== null) return err({ kind: "flag-not-for-command", command, flag: "profile" });
        if (parsed.staticLibrary) return err({ kind: "flag-not-for-command", command, flag: "static" });
        if (second !== undefined) return err({ kind: "unexpected-argument", command, argument: second });
        if (parsed.forwarded.length > 0) {
          return err({ kind: "unexpected-argument", command, argument: parsed.forwarded.join(" ") });
        }
        return ok({ kind: "test", filter: first ?? null });
      }
      if (first !== undefined) return err({ kind: "unexpected-argument", command, argument: first });
      const profile = profileOf(command, parsed);
      if (profile.kind === "err") return profile;
      if (command === "build") {
        return parsed.forwarded.length > 0
          ? err({ kind: "unexpected-argument", command, argument: parsed.forwarded.join(" ") })
          : ok({ kind: "build", profile: profile.value, library });
      }
      return ok({ kind: "run", profile: profile.value, library, args: parsed.forwarded });
    }
    default:
      return err({ kind: "unknown-command", command });
  }
};
