import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { plain, type Diagnostic } from "../diagnostic.js";
import { err, ok, type Result } from "../result.js";

const execFileAsync = promisify(execFile);

export type PageOs =
  | "linux"
  | "darwin"
  | "ios"
  | "freebsd"
  | "netbsd"
  | "openbsd"
  | "dragonfly"
  | "solaris"
  | "windows"
  | "wasi"
  | "baremetal";

export type Linker =
  | { readonly kind: "driver-default" }
  | { readonly kind: "lld" }
  | { readonly kind: "program"; readonly name: string };

export type Target = { readonly triple: string; readonly os: PageOs; readonly linker: Linker };

const driverDefault: Linker = { kind: "driver-default" };
const lld: Linker = { kind: "lld" };

export const defaultLinkers: { readonly [os in PageOs]: (arch: string, triple: string) => Linker } = {
  linux: () => driverDefault,
  darwin: () => driverDefault,
  ios: () => driverDefault,
  freebsd: () => driverDefault,
  netbsd: () => driverDefault,
  openbsd: () => driverDefault,
  dragonfly: () => driverDefault,
  solaris: () => driverDefault,
  windows: (arch, triple) =>
    triple.split("-").some((part) => part.startsWith("msvc")) ? lld : { kind: "program", name: `${arch}-w64-mingw32-ld` },
  wasi: () => lld,
  baremetal: () => lld,
};

type LinkerPassing = "ld-path" | "fuse-ld-absolute";

const linkerPassing: { readonly [os in PageOs]: LinkerPassing } = {
  linux: "ld-path",
  darwin: "ld-path",
  ios: "ld-path",
  freebsd: "ld-path",
  netbsd: "ld-path",
  openbsd: "ld-path",
  dragonfly: "ld-path",
  solaris: "ld-path",
  windows: "ld-path",
  wasi: "fuse-ld-absolute",
  baremetal: "ld-path",
};

const executable = async (path: string): Promise<boolean> =>
  access(path, constants.X_OK).then(
    () => true,
    () => false,
  );

const programPath = async (name: string): Promise<Tooled<string>> => {
  if (name.includes("/")) return ok({ value: name, diagnostics: [] });
  for (const directory of (process.env["PATH"] ?? "").split(delimiter).filter((entry) => entry !== "")) {
    const candidate = join(directory, name);
    if (await executable(candidate)) return ok({ value: candidate, diagnostics: [] });
  }
  return err([plain("error", `linker ${name} is not on PATH`)]);
};

export const linkerFlags = async (linker: Linker, os: PageOs): Promise<Tooled<readonly string[]>> => {
  switch (linker.kind) {
    case "driver-default":
      return ok({ value: [], diagnostics: [] });
    case "lld":
      return ok({ value: ["-fuse-ld=lld"], diagnostics: [] });
    case "program":
      return linkerPassing[os] === "ld-path"
        ? ok({ value: [`--ld-path=${linker.name}`], diagnostics: [] })
        : then(await programPath(linker.name), async (path) => ok({ value: [`-fuse-ld=${path}`], diagnostics: [] }));
  }
};

export const pageSources: { readonly [os in PageOs]: readonly string[] } = {
  linux: ["pages_posix.c"],
  darwin: ["pages_darwin.c"],
  ios: ["pages_posix.c"],
  freebsd: ["pages_freebsd.c"],
  netbsd: ["pages_posix.c"],
  openbsd: ["pages_posix.c"],
  dragonfly: ["pages_posix.c"],
  solaris: ["pages_posix.c"],
  windows: ["pages_windows.c"],
  wasi: ["pages_arena.c", "arena_wasi.c"],
  baremetal: ["pages_arena.c", "arena_baremetal.c"],
};

const osNames: readonly (readonly [string, PageOs])[] = [
  ["linux", "linux"],
  ["darwin", "darwin"],
  ["macos", "darwin"],
  ["ios", "ios"],
  ["tvos", "ios"],
  ["watchos", "ios"],
  ["xros", "ios"],
  ["freebsd", "freebsd"],
  ["netbsd", "netbsd"],
  ["openbsd", "openbsd"],
  ["dragonfly", "dragonfly"],
  ["solaris", "solaris"],
  ["illumos", "solaris"],
  ["windows", "windows"],
  ["win32", "windows"],
  ["mingw32", "windows"],
  ["cygwin", "windows"],
  ["wasi", "wasi"],
  ["none", "baremetal"],
];

const osOf = (component: string): PageOs | undefined =>
  osNames.find(([name]) => component.startsWith(name))?.[1];

export const parseTarget = (triple: string): Result<Target, Diagnostic> => {
  const os = triple
    .split("-")
    .slice(1)
    .map(osOf)
    .find((found) => found !== undefined);
  return os === undefined
    ? err(plain("error", `the C shim has no page mapping for the OS of target ${triple}`))
    : ok({ triple, os, linker: defaultLinkers[os](triple.split("-")[0] ?? "", triple) });
};

export const shimRoot = join(import.meta.dirname, "..", "..", "..", "..", "runtime", "shim");

export const ioSources: { readonly [os in PageOs]: readonly string[] } = {
  linux: ["io_posix.c"],
  darwin: ["io_posix.c"],
  ios: ["io_posix.c"],
  freebsd: ["io_posix.c"],
  netbsd: ["io_posix.c"],
  openbsd: ["io_posix.c"],
  dragonfly: ["io_posix.c"],
  solaris: ["io_posix.c"],
  windows: ["io_windows.c", "os_error_windows.c"],
  wasi: ["io_posix.c"],
  baremetal: ["io_posix.c"],
};

export const condvarSources: { readonly [os in PageOs]: readonly string[] | null } = {
  linux: ["cv_posix.c"],
  darwin: ["cv_posix.c"],
  ios: ["cv_posix.c"],
  freebsd: ["cv_posix.c"],
  netbsd: ["cv_posix.c"],
  openbsd: ["cv_posix.c"],
  dragonfly: ["cv_posix.c"],
  solaris: ["cv_posix.c"],
  windows: null,
  wasi: null,
  baremetal: null,
};

export const hasCondvar = (target: Target): boolean => condvarSources[target.os] !== null;

const commonSources = ["exit.c"] as const;

export const cFlags = ["-std=gnu11", "-Wall", "-Wextra", "-Werror", "-O2"] as const;

export type Tooled<T> = Result<
  { readonly value: T; readonly diagnostics: readonly Diagnostic[] },
  readonly Diagnostic[]
>;

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;

const reported = (command: string, args: readonly string[], stderr: string): string =>
  `${[command, ...args].join(" ")}\n${stderr.trimEnd()}`;

const tool = async (
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<Tooled<string>> => {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      encoding: "utf8",
      maxBuffer: 16 << 20,
      env: { ...process.env, ...env },
    });
    const diagnostics = stderr.trim() === "" ? [] : [plain("warning", reported(command, args, stderr))];
    return ok({ value: stdout, diagnostics });
  } catch (error: unknown) {
    const stderr = field(error, "stderr");
    const text = typeof stderr === "string" && stderr.trim() !== "" ? stderr : String(field(error, "message"));
    return err([plain("error", reported(command, args, text))]);
  }
};

const then = async <A, B>(
  first: Tooled<A>,
  next: (value: A) => Promise<Tooled<B>>,
): Promise<Tooled<B>> => {
  if (first.kind === "err") return first;
  const second = await next(first.value.value);
  return second.kind === "err"
    ? err([...first.value.diagnostics, ...second.error])
    : ok({ value: second.value.value, diagnostics: [...first.value.diagnostics, ...second.value.diagnostics] });
};

export type Driver = { readonly c: string; readonly cxx: string };

export const clangDriver: Driver = { c: "clang", cxx: "clang++" };

export type Toolchain = {
  readonly driver: Driver;
  readonly target: Target;
  readonly sysroot: string | null;
};

const driverFlags = (toolchain: Toolchain): readonly string[] => [
  `--target=${toolchain.target.triple}`,
  ...(toolchain.sysroot === null ? [] : [`--sysroot=${toolchain.sysroot}`]),
];

const normalized = async (driver: Driver, args: readonly string[]): Promise<Tooled<string>> =>
  then(await tool(driver.c, [...args, "-print-target-triple"]), async (text) =>
    ok({ value: text.trim(), diagnostics: [] }),
  );

const hostOrSysroot = async (toolchain: Toolchain): Promise<Tooled<Toolchain>> =>
  toolchain.sysroot !== null
    ? ok({ value: toolchain, diagnostics: [] })
    : then(await normalized(toolchain.driver, []), async (host) =>
        then(await normalized(toolchain.driver, [`--target=${toolchain.target.triple}`]), async (target) =>
          target === host
            ? ok({ value: toolchain, diagnostics: [] })
            : err([
                plain(
                  "error",
                  `target ${toolchain.target.triple} is not the host (${host}): linking for it needs a sysroot`,
                ),
              ]),
        ),
      );

export const hostTarget = async (driver: Driver): Promise<Tooled<Target>> =>
  then(await tool(driver.c, ["-dumpmachine"]), async (text) => {
    const target = parseTarget(text.trim());
    return target.kind === "err" ? err([target.error]) : ok({ value: target.value, diagnostics: [] });
  });

export const shimSources = (target: Target): readonly string[] =>
  [...pageSources[target.os], ...ioSources[target.os], ...(condvarSources[target.os] ?? []), ...commonSources].map(
    (name) => join(shimRoot, "src", name),
  );

export type CompileCInput = {
  readonly compiler: string;
  readonly source: string;
  readonly output: string;
  readonly flags: readonly string[];
};

export const compileC = async (input: CompileCInput): Promise<Tooled<string>> =>
  then(
    await tool(input.compiler, [
      ...cFlags,
      "-I",
      join(shimRoot, "include"),
      ...input.flags,
      "-c",
      input.source,
      "-o",
      input.output,
    ]),
    async () => ok({ value: input.output, diagnostics: [] }),
  );

const compileShim = async (toolchain: Toolchain, workDir: string): Promise<Tooled<readonly string[]>> => {
  let compiled: Tooled<readonly string[]> = ok({ value: [], diagnostics: [] });
  for (const [index, source] of shimSources(toolchain.target).entries()) {
    compiled = await then(compiled, async (objects) =>
      then(
        await compileC({
          compiler: toolchain.driver.c,
          source,
          output: join(workDir, `shim-${index}.o`),
          flags: driverFlags(toolchain),
        }),
        async (object) => ok({ value: [...objects, object], diagnostics: [] }),
      ),
    );
  }
  return compiled;
};

export type LinkInput = Toolchain & {
  readonly linker: Linker | null;
  readonly workDir: string;
  readonly object: string;
  readonly output: string;
};

const linkFor = async (input: LinkInput): Promise<Tooled<string>> =>
  then(await linkerFlags(input.linker ?? input.target.linker, input.target.os), async (flags) =>
    then(await compileShim(input, input.workDir), async (shim) =>
      then(
        await tool(input.driver.cxx, [...driverFlags(input), ...flags, input.object, ...shim, "-o", input.output]),
        async () => ok({ value: input.output, diagnostics: [] }),
      ),
    ),
  );

export const link = async (input: LinkInput): Promise<Tooled<string>> =>
  then(await hostOrSysroot(input), async () => linkFor(input));
