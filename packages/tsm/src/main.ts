#!/usr/bin/env node
import { spawn } from "node:child_process";
import { access, glob, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import Config from "@npmcli/config";
import Definition from "@npmcli/config/lib/definitions/definition.js";
import configDefinitions from "@npmcli/config/lib/definitions/index.js";
import { err, ok, type Result } from "tsnc/result";
import { commandFrom } from "./args.js";
import type { BuildUnit } from "./plan.js";
import { getWorkspaces } from "./vendor/npm-get-workspaces.js";
import { main, type ExitStatus, type Invocation, type Io } from "./cli.js";
import type { IoError, TsmError, TsncResolveError } from "./errors.js";
import { parseManifest } from "./manifest.js";

const ioErrorOf = (path: string, cause: unknown): IoError => {
  const code = typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
  switch (code) {
    case "ENOENT":
      return { kind: "not-found", path };
    case "EEXIST":
      return { kind: "already-exists", path };
    case "EACCES":
    case "EPERM":
      return { kind: "permission-denied", path };
    case "ENOTDIR":
      return { kind: "not-a-directory", path };
    default:
      throw cause;
  }
};

const attempt = async <T>(path: string, action: () => Promise<T>): Promise<Result<T, IoError>> => {
  try {
    return ok(await action());
  } catch (cause: unknown) {
    return err(ioErrorOf(path, cause));
  }
};

const readManifest = async (dir: string) => {
  const path = join(dir, "package.json");
  const text = await attempt(path, () => readFile(path, "utf8"));
  return text.kind === "ok" ? ok({ path, text: text.value }) : text;
};

const tsmDefinitions = {
  ...configDefinitions.definitions,
  release: new Definition("release", {
    default: false,
    type: Boolean,
    description: "Use the release profile.",
  }),
  static: new Definition("static", {
    default: false,
    type: Boolean,
    description: "Build the library as a static library.",
  }),
  profile: new Definition("profile", {
    default: null,
    type: [null, String],
    description: "Use the named profile from the tsm field of package.json.",
  }),
};

const selectPackages = async (config: Config): Promise<Result<readonly string[], TsmError>> => {
  const workspaces = config.get("workspaces");
  const filters = config.get("workspace");
  if (workspaces === false && filters.length > 0) {
    return err({ kind: "discovery", error: { kind: "workspaces", message: "Cannot use --no-workspaces and --workspace at the same time" } });
  }
  if (workspaces === false || (workspaces !== true && filters.length === 0)) return ok([config.localPrefix]);
  const prefixInsideCwd = relative(config.localPrefix, process.cwd()).startsWith("..");
  try {
    const found = await getWorkspaces(filters, {
      path: config.localPrefix,
      includeWorkspaceRoot: config.get("include-workspace-root"),
      relativeFrom: prefixInsideCwd ? config.localPrefix : process.cwd(),
    });
    return ok([...found.values()]);
  } catch (cause: unknown) {
    if (cause instanceof Error) return err({ kind: "discovery", error: { kind: "workspaces", message: cause.message } });
    throw cause;
  }
};

const invocation = async (argv: readonly string[]): Promise<Result<Invocation, TsmError>> => {
  const config = new Config({
    definitions: tsmDefinitions,
    shorthands: configDefinitions.shorthands,
    flatten: configDefinitions.flatten,
    nerfDarts: configDefinitions.nerfDarts,
    npmPath: dirname(import.meta.dirname),
    argv: ["node", "tsm", ...argv],
    cwd: process.cwd(),
  });
  await config.load();
  const { remain, original } = config.parsedArgv;
  const separator = original.indexOf("--");
  const forwarded = separator === -1 ? [] : original.slice(separator + 1);
  const command = commandFrom({
    positionals: remain.slice(0, remain.length - forwarded.length),
    forwarded,
    unknownFlags: config.getUnknownConfigs("cli").map((unknown) => unknown.key),
    help: config.get("usage"),
    release: config.get("release"),
    profile: config.get("profile"),
    staticLibrary: config.get("static"),
  });
  if (command.kind === "err") return err({ kind: "args", error: command.error });
  if (command.value.kind === "help" || command.value.kind === "new") {
    return ok({ command: command.value, packages: [] });
  }
  const packages = await selectPackages(config);
  return packages.kind === "err" ? packages : ok({ command: command.value, packages: packages.value });
};

const resolveTsncPackage = (dir: string): Result<string, TsncResolveError> => {
  try {
    return ok(createRequire(join(dir, "package.json")).resolve("tsnc/package.json"));
  } catch (cause: unknown) {
    const code = typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
    if (code === "MODULE_NOT_FOUND") return err({ kind: "not-installed", packageDir: dir });
    throw cause;
  }
};

const resolveTsnc = async (dir: string): Promise<Result<string, TsncResolveError>> => {
  const packageJson = resolveTsncPackage(dir);
  if (packageJson.kind === "err") return packageJson;
  const file = await attempt(packageJson.value, () => readFile(packageJson.value, "utf8"));
  if (file.kind === "err") return err({ kind: "io", error: file.error });
  const manifest = parseManifest(file.value);
  if (manifest.kind === "err") return err({ kind: "manifest", path: packageJson.value, error: manifest.error });
  const bin = manifest.value.manifest.get("bin");
  const entry = typeof bin === "string" ? undefined : bin?.["tsnc"];
  return entry === undefined ? err({ kind: "no-bin" }) : ok(join(dirname(packageJson.value), entry));
};

const tsncSpecifier = (projectDir: string): Promise<Result<string, TsncResolveError>> => {
  const packageJson = resolveTsncPackage(import.meta.dirname);
  return Promise.resolve(
    packageJson.kind === "err" ? packageJson : ok(`file:${relative(resolve(projectDir), dirname(packageJson.value))}`),
  );
};

const spawnCapture = (program: string, args: readonly string[], cwd: string): Promise<Result<{ readonly status: ExitStatus; readonly stdout: string }, IoError>> =>
  new Promise((done) => {
    const child = spawn(program, args, { cwd, stdio: ["inherit", "pipe", "inherit"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", (cause: unknown) => {
      done(err(ioErrorOf(program, cause)));
    });
    child.on("close", (code, signal) => {
      const stdout = Buffer.concat(chunks).toString("utf8");
      if (code !== null) done(ok({ status: { kind: "exit", code }, stdout }));
      else if (signal !== null) done(ok({ status: { kind: "signal", signal }, stdout }));
      else throw new Error("a child process ended with neither an exit code nor a signal");
    });
  });

const fileNames = async (dir: string, unit: BuildUnit): Promise<Result<readonly string[], TsmError>> => {
  const tsnc = await resolveTsnc(dir);
  if (tsnc.kind === "err") return err({ kind: "tsnc", packageDir: dir, error: tsnc.error });
  const printed = await spawnCapture(process.execPath, [tsnc.value, ...unit.printArgs], dir);
  if (printed.kind === "err") return err({ kind: "io", error: printed.error });
  const { status, stdout } = printed.value;
  return status.kind === "exit" && status.code === 0
    ? ok(stdout.split("\n").filter((line) => line !== ""))
    : err({ kind: "tsnc", packageDir: dir, error: { kind: "print-failed" } });
};

const spawnStatus = (program: string, args: readonly string[], cwd: string): Promise<Result<ExitStatus, IoError>> =>
  new Promise((done) => {
    const child = spawn(program, args, { cwd, stdio: "inherit" });
    child.on("error", (cause: unknown) => {
      done(err(ioErrorOf(program, cause)));
    });
    child.on("close", (code, signal) => {
      if (code !== null) done(ok({ kind: "exit", code }));
      else if (signal !== null) done(ok({ kind: "signal", signal }));
      else throw new Error("a child process ended with neither an exit code nor a signal");
    });
  });

const exists = async (path: string): Promise<boolean> => {
  const found = await attempt(path, () => access(path));
  return found.kind === "ok";
};

const sources = async (dir: string) =>
  ok({ library: await exists(join(dir, "src", "lib.ts")), binary: await exists(join(dir, "src", "main.ts")) });

const listTests = async (dir: string): Promise<Result<readonly string[], IoError>> => {
  const files: string[] = [];
  for await (const file of glob("test/**/*.ts", { cwd: dir })) {
    if (!file.endsWith(".d.ts")) files.push(file);
  }
  return ok(files.sort());
};

const io: Io = {
  invocation,
  fileNames,
  readManifest,
  sources,
  listTests,
  resolveTsnc,
  tsncSpecifier,
  createPackage: async (plan) => {
    const root = join(process.cwd(), plan.directory);
    const created = await attempt(root, () => mkdir(root));
    if (created.kind === "err") return created;
    for (const file of plan.files) {
      const path = join(root, file.path);
      const written = await attempt(path, async () => {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, file.contents, { flag: "wx" });
      });
      if (written.kind === "err") return written;
    }
    const initialised = await spawnStatus("git", ["init", "--quiet"], root);
    return initialised.kind === "err" ? initialised : ok(null);
  },
  runNode: (script, args, cwd) => spawnStatus(process.execPath, [script, ...args], cwd),
  runProgram: (program, args, cwd) => spawnStatus(resolve(cwd, program), args, cwd),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

const status = await main(process.argv.slice(2), io);
if (status.kind === "signal") process.kill(process.pid, status.signal);
else process.exitCode = status.code;
