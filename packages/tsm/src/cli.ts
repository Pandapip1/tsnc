import { err, ok, type Result } from "tsnc/result";
import type { Command, LibraryChoice, ProfileSelection } from "./args.js";
import { renderError, type IoError, type TsmError, type TsncResolveError } from "./errors.js";
import { parseManifest, type ManifestDocument } from "./manifest.js";
import { join } from "node:path";
import { directoryOf, planNewPackage, type NewPackagePlan } from "./new-package.js";
import { planBuild, planTests, type BuildPlan, type BuildUnit, type Sources } from "./plan.js";

export type ExitStatus =
  | { readonly kind: "exit"; readonly code: number }
  | { readonly kind: "signal"; readonly signal: NodeJS.Signals };

export type Invocation = { readonly command: Command; readonly packages: readonly string[] };

export type Io = {
  readonly invocation: (argv: readonly string[]) => Promise<Result<Invocation, TsmError>>;
  readonly readManifest: (dir: string) => Promise<Result<{ readonly path: string; readonly text: string }, IoError>>;
  readonly fileNames: (dir: string, unit: BuildUnit) => Promise<Result<readonly string[], TsmError>>;
  readonly sources: (dir: string) => Promise<Result<Sources, IoError>>;
  readonly listTests: (dir: string) => Promise<Result<readonly string[], IoError>>;
  readonly resolveTsnc: (dir: string) => Promise<Result<string, TsncResolveError>>;
  readonly tsncSpecifier: (projectDir: string) => Promise<Result<string, TsncResolveError>>;
  readonly createPackage: (plan: NewPackagePlan) => Promise<Result<null, IoError>>;
  readonly runNode: (script: string, args: readonly string[], cwd: string) => Promise<Result<ExitStatus, IoError>>;
  readonly runProgram: (program: string, args: readonly string[], cwd: string) => Promise<Result<ExitStatus, IoError>>;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
};

export const usage = `tsm: typescript manage

Usage: tsm <command> [options]

Commands:
  new <name>        create a package in a new directory (the part of <name> after any @scope/)
  build             build src/lib.ts as a library and src/main.ts as a binary into target/<profile>/
  run [-- args]     build the package and run its binary, passing args to it
  test [filter]     build each test/**/*.ts as a binary and run it; the exit status decides
  help              print this text

Options for build, run and test:
  --release             use the release profile
  --profile <name>      use the profile <name> from the "tsm" field
  --static              build the library as a static library
  and npm's own options for choosing packages: --prefix, -w/--workspace,
  --workspaces, --include-workspace-root
`;

const succeeded = (status: ExitStatus): boolean => status.kind === "exit" && status.code === 0;

const loadManifest = async (io: Io, dir: string): Promise<Result<ManifestDocument, TsmError>> => {
  const file = await io.readManifest(dir);
  if (file.kind === "err") return err({ kind: "io", error: file.error });
  const manifest = parseManifest(file.value.text);
  return manifest.kind === "err"
    ? err({ kind: "manifest", path: file.value.path, error: manifest.error })
    : ok(manifest.value);
};

type Built = { readonly status: ExitStatus; readonly plan: BuildPlan };

const buildUnits = async (
  io: Io,
  dir: string,
  units: readonly BuildUnit[],
): Promise<Result<ExitStatus, TsmError>> => {
  const tsnc = await io.resolveTsnc(dir);
  if (tsnc.kind === "err") return err({ kind: "tsnc", packageDir: dir, error: tsnc.error });
  for (const unit of units) {
    const ran = await io.runNode(tsnc.value, unit.tsncArgs, dir);
    if (ran.kind === "err") return err({ kind: "io", error: ran.error });
    if (!succeeded(ran.value)) return ok(ran.value);
  }
  return ok({ kind: "exit", code: 0 });
};

const buildPackage = async (
  io: Io,
  dir: string,
  profile: ProfileSelection,
  library: LibraryChoice,
): Promise<Result<Built, TsmError>> => {
  const manifest = await loadManifest(io, dir);
  if (manifest.kind === "err") return manifest;
  const sources = await io.sources(dir);
  if (sources.kind === "err") return err({ kind: "io", error: sources.error });
  const plan = planBuild(manifest.value, profile, library, sources.value);
  if (plan.kind === "err") return err({ kind: "plan", packageDir: dir, error: plan.error });
  const status = await buildUnits(io, dir, plan.value.units);
  return status.kind === "err" ? status : ok({ status: status.value, plan: plan.value });
};

const programOf = async (io: Io, dir: string, unit: BuildUnit): Promise<Result<string, TsmError>> => {
  const names = await io.fileNames(dir, unit);
  if (names.kind === "err") return names;
  const [file] = names.value;
  return file === undefined
    ? err({ kind: "plan", packageDir: dir, error: { kind: "no-output-name" } })
    : ok(join(unit.outDir, file));
};

const testPackage = async (
  io: Io,
  dir: string,
  filter: string | null,
): Promise<Result<ExitStatus, TsmError>> => {
  const manifest = await loadManifest(io, dir);
  if (manifest.kind === "err") return manifest;
  const listed = await io.listTests(dir);
  if (listed.kind === "err") return err({ kind: "io", error: listed.error });
  const plan = planTests(manifest.value, listed.value.filter((file) => filter === null || file.includes(filter)));
  if (plan.kind === "err") return err({ kind: "plan", packageDir: dir, error: plan.error });
  const built = await buildUnits(io, dir, plan.value.tests.map((test) => test.unit));
  if (built.kind === "err" || !succeeded(built.value)) return built;
  io.stdout(`running ${plan.value.tests.length} test${plan.value.tests.length === 1 ? "" : "s"}\n`);
  let failed = 0;
  for (const test of plan.value.tests) {
    const program = await programOf(io, dir, test.unit);
    if (program.kind === "err") return program;
    const ran = await io.runProgram(program.value, [], dir);
    if (ran.kind === "err") return err({ kind: "io", error: ran.error });
    const passed = succeeded(ran.value);
    failed += passed ? 0 : 1;
    io.stdout(`test ${test.input} ... ${passed ? "ok" : ran.value.kind === "signal" ? `FAILED (${ran.value.signal})` : "FAILED"}\n`);
  }
  io.stdout(`\ntest result: ${failed === 0 ? "ok" : "FAILED"}. ${plan.value.tests.length - failed} passed; ${failed} failed\n`);
  return ok({ kind: "exit", code: failed === 0 ? 0 : 1 });
};

const forEachPackage = async (
  packages: readonly string[],
  action: (dir: string) => Promise<Result<ExitStatus, TsmError>>,
): Promise<Result<ExitStatus, TsmError>> => {
  for (const dir of packages) {
    const outcome = await action(dir);
    if (outcome.kind === "err" || !succeeded(outcome.value)) return outcome;
  }
  return ok({ kind: "exit", code: 0 });
};

const execute = async (invocation: Invocation, io: Io): Promise<Result<ExitStatus, TsmError>> => {
  const { command, packages } = invocation;
  switch (command.kind) {
    case "help":
      io.stdout(usage);
      return ok({ kind: "exit", code: 0 });
    case "new": {
      const directory = directoryOf(command.name);
      const specifier = await io.tsncSpecifier(directory);
      if (specifier.kind === "err") return err({ kind: "tsnc", packageDir: directory, error: specifier.error });
      const plan = planNewPackage(command.name, specifier.value);
      if (plan.kind === "err") return err({ kind: "package-name", error: plan.error });
      const created = await io.createPackage(plan.value);
      if (created.kind === "err") return err({ kind: "io", error: created.error });
      io.stdout(`created package ${plan.value.directory}\n`);
      return ok({ kind: "exit", code: 0 });
    }
    case "build":
      return forEachPackage(packages, async (dir) => {
        const built = await buildPackage(io, dir, command.profile, command.library);
        return built.kind === "err" ? built : ok(built.value.status);
      });
    case "run":
      return forEachPackage(packages, async (dir) => {
        const built = await buildPackage(io, dir, command.profile, command.library);
        if (built.kind === "err") return built;
        if (!succeeded(built.value.status)) return ok(built.value.status);
        const binary = built.value.plan.binary;
        if (binary === null) return err({ kind: "plan", packageDir: dir, error: { kind: "no-binary" } });
        const program = await programOf(io, dir, binary);
        if (program.kind === "err") return program;
        const ran = await io.runProgram(program.value, command.args, dir);
        return ran.kind === "err" ? err({ kind: "io", error: ran.error }) : ok(ran.value);
      });
    case "test":
      return forEachPackage(packages, (dir) => testPackage(io, dir, command.filter));
  }
};

export const main = async (argv: readonly string[], io: Io): Promise<ExitStatus> => {
  const invocation = await io.invocation(argv);
  if (invocation.kind === "err") {
    const isUsage = invocation.error.kind === "args";
    io.stderr(`tsm: ${renderError(invocation.error)}\n${isUsage ? `\n${usage}` : ""}`);
    return { kind: "exit", code: isUsage ? 2 : 1 };
  }
  const outcome = await execute(invocation.value, io);
  if (outcome.kind === "ok") return outcome.value;
  io.stderr(`tsm: ${renderError(outcome.error)}\n`);
  return { kind: "exit", code: 1 };
};
