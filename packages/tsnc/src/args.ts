import type { Goal } from "./goal.js";
import { parse } from "node:path";
import { parseArgs as parseNodeArgs } from "node:util";
import { targetOsOfTriple } from "./output-names.js";
import { err, ok, type Result } from "./result.js";

export type Emit = "llvm-ir" | "llvm-bc" | "asm" | "obj" | "link";
export type CrateType = "bin" | "dylib" | "staticlib";
export type OptLevel = "0" | "1" | "2" | "3" | "s" | "z";
export type DebugInfo = "0" | "1" | "2";
export type ErrorFormat = "human" | "json";

export type Invocation = {
  readonly input: string;
  readonly output: string | null;
  readonly target: string | null;
  readonly emit: readonly Emit[];
  readonly crateType: CrateType;
  readonly crateName: string;
  readonly outDir: string | null;
  readonly print: "file-names" | null;
  readonly optLevel: OptLevel;
  readonly debugInfo: DebugInfo;
  readonly intl: boolean;
  readonly errorFormat: ErrorFormat;
  readonly goal: Goal | null;
};

export type Command = { readonly kind: "help" } | { readonly kind: "compile"; readonly invocation: Invocation };

type RepeatedFlag = "-o" | "--target" | "--emit" | "--crate-type" | "--error-format" | "--crate-name" | "--out-dir" | "--print" | "--goal";

export type CodegenOption = "opt-level" | "debuginfo" | "intl";

export type ArgsError =
  | { readonly kind: "no-input" }
  | { readonly kind: "conflicting-output" }
  | { readonly kind: "invalid-print"; readonly value: string }
  | { readonly kind: "unsupported-target"; readonly triple: string }
  | { readonly kind: "multiple-inputs"; readonly first: string; readonly second: string }
  | { readonly kind: "repeated-flag"; readonly flag: RepeatedFlag }
  | { readonly kind: "usage"; readonly problem: "unknown-option" | "invalid-option-value"; readonly message: string }
  | { readonly kind: "invalid-emit"; readonly value: string }
  | { readonly kind: "invalid-crate-type"; readonly value: string }
  | { readonly kind: "invalid-error-format"; readonly value: string }
  | { readonly kind: "invalid-goal"; readonly value: string }
  | { readonly kind: "invalid-codegen-option"; readonly option: string }
  | { readonly kind: "invalid-codegen-value"; readonly option: CodegenOption; readonly value: string };


const emits: readonly Emit[] = ["llvm-ir", "llvm-bc", "asm", "obj", "link"];
const crateTypes: readonly CrateType[] = ["bin", "dylib", "staticlib"];
const optLevels: readonly OptLevel[] = ["0", "1", "2", "3", "s", "z"];
const debugInfos: readonly DebugInfo[] = ["0", "1", "2"];
const errorFormats: readonly ErrorFormat[] = ["human", "json"];
const goals: readonly Goal[] = ["script", "module", "commonjs"];

const oneOf = <T extends string>(values: readonly T[], value: string): T | null =>
  values.find((candidate) => candidate === value) ?? null;

type Settings = {
  readonly optLevel: OptLevel | null;
  readonly debugInfo: DebugInfo | null;
  readonly intl: boolean | null;
};

const applyCodegen = (settings: Settings, value: string): Result<Settings, ArgsError> => {
  const split = value.indexOf("=");
  const option = split === -1 ? value : value.slice(0, split);
  const setting = split === -1 ? "" : value.slice(split + 1);
  switch (option) {
    case "opt-level": {
      const level = oneOf(optLevels, setting);
      return level === null
        ? err({ kind: "invalid-codegen-value", option, value: setting })
        : ok({ ...settings, optLevel: level });
    }
    case "debuginfo": {
      const level = oneOf(debugInfos, setting);
      return level === null
        ? err({ kind: "invalid-codegen-value", option, value: setting })
        : ok({ ...settings, debugInfo: level });
    }
    case "intl": {
      const on = setting === "on" ? true : setting === "off" ? false : null;
      return on === null
        ? err({ kind: "invalid-codegen-value", option, value: setting })
        : ok({ ...settings, intl: on });
    }
    default:
      return err({ kind: "invalid-codegen-option", option });
  }
};

const parseEmit = (value: string): Result<readonly Emit[], ArgsError> => {
  const parsed = value.split(",").map((part) => ({ part, emit: oneOf(emits, part) }));
  const bad = parsed.find((entry) => entry.emit === null);
  return bad === undefined
    ? ok(parsed.flatMap((entry) => (entry.emit === null ? [] : [entry.emit])))
    : err({ kind: "invalid-emit", value: bad.part });
};

const usageErrorOf = (cause: unknown): ArgsError => {
  const code = typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
  const message = cause instanceof Error ? cause.message : "";
  switch (code) {
    case "ERR_PARSE_ARGS_UNKNOWN_OPTION":
      return { kind: "usage", problem: "unknown-option", message };
    case "ERR_PARSE_ARGS_INVALID_OPTION_VALUE":
      return { kind: "usage", problem: "invalid-option-value", message };
    default:
      throw cause;
  }
};

export const parseArgs = (argv: readonly string[]): Result<Command, ArgsError> => {
  try {
    const { values, positionals } = parseNodeArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        output: { type: "string", short: "o", multiple: true },
        target: { type: "string", multiple: true },
        emit: { type: "string", multiple: true },
        "crate-type": { type: "string", multiple: true },
        "error-format": { type: "string", multiple: true },
        "crate-name": { type: "string", multiple: true },
        "out-dir": { type: "string", multiple: true },
        print: { type: "string", multiple: true },
        goal: { type: "string", multiple: true },
        codegen: { type: "string", short: "C", multiple: true },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help === true) return ok({ kind: "help" });
    const once = (flag: RepeatedFlag, given: readonly string[] | undefined): Result<string | undefined, ArgsError> =>
      given !== undefined && given.length > 1 ? err({ kind: "repeated-flag", flag }) : ok(given?.[0]);
    const output = once("-o", values.output);
    if (output.kind === "err") return output;
    const target = once("--target", values.target);
    if (target.kind === "err") return target;
    const emitValue = once("--emit", values.emit);
    if (emitValue.kind === "err") return emitValue;
    const crateTypeValue = once("--crate-type", values["crate-type"]);
    if (crateTypeValue.kind === "err") return crateTypeValue;
    const errorFormatValue = once("--error-format", values["error-format"]);
    if (errorFormatValue.kind === "err") return errorFormatValue;
    const crateNameValue = once("--crate-name", values["crate-name"]);
    if (crateNameValue.kind === "err") return crateNameValue;
    const outDirValue = once("--out-dir", values["out-dir"]);
    if (outDirValue.kind === "err") return outDirValue;
    const printValue = once("--print", values.print);
    if (printValue.kind === "err") return printValue;
    const goalValue = once("--goal", values.goal);
    if (goalValue.kind === "err") return goalValue;
    const goal = goalValue.value === undefined ? null : oneOf(goals, goalValue.value);
    if (goalValue.value !== undefined && goal === null) return err({ kind: "invalid-goal", value: goalValue.value });
    if (output.value !== undefined && outDirValue.value !== undefined) return err({ kind: "conflicting-output" });
    if (printValue.value !== undefined && printValue.value !== "file-names") {
      return err({ kind: "invalid-print", value: printValue.value });
    }
    if (target.value !== undefined && targetOsOfTriple(target.value) === null) {
      return err({ kind: "unsupported-target", triple: target.value });
    }
    const [first, second] = positionals;
    if (first === undefined) return err({ kind: "no-input" });
    if (second !== undefined) return err({ kind: "multiple-inputs", first, second });

    const emit = emitValue.value === undefined ? ok<readonly Emit[]>(["link"]) : parseEmit(emitValue.value);
    if (emit.kind === "err") return emit;
    const crateType = crateTypeValue.value === undefined ? "bin" : oneOf(crateTypes, crateTypeValue.value);
    if (crateType === null) return err({ kind: "invalid-crate-type", value: crateTypeValue.value ?? "" });
    const errorFormat = errorFormatValue.value === undefined ? "human" : oneOf(errorFormats, errorFormatValue.value);
    if (errorFormat === null) return err({ kind: "invalid-error-format", value: errorFormatValue.value ?? "" });
    let settings: Settings = { optLevel: null, debugInfo: null, intl: null };
    for (const option of values.codegen ?? []) {
      const next = applyCodegen(settings, option);
      if (next.kind === "err") return next;
      settings = next.value;
    }
    return ok({
      kind: "compile",
      invocation: {
        input: first,
        output: output.value ?? null,
        target: target.value ?? null,
        emit: emit.value,
        crateType,
        crateName: crateNameValue.value ?? parse(first).name,
        outDir: outDirValue.value ?? null,
        print: printValue.value === undefined ? null : "file-names",
        optLevel: settings.optLevel ?? "0",
        debugInfo: settings.debugInfo ?? "0",
        intl: settings.intl ?? true,
        errorFormat,
        goal,
      },
    });
  } catch (cause: unknown) {
    return err(usageErrorOf(cause));
  }
};
