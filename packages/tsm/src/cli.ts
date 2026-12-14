import { err, ok, type Result } from "tsnc/result";
import type { Command } from "./args.js";
import { renderError, type IoError, type TsmError, type TsncResolveError } from "./errors.js";
import { parseManifest, type ManifestDocument } from "./manifest.js";
import { planNewPackage, type NewPackagePlan } from "./new-package.js";
import { planBuild, type BuildPlan } from "./plan.js";
import { resolveProfile } from "./profile.js";

export type ExitStatus =
  | { readonly kind: "exit"; readonly code: number }
  | { readonly kind: "signal"; readonly signal: NodeJS.Signals };

export type Invocation = { readonly command: Command; readonly packages: readonly string[] };

export type Io = {
  readonly invocation: (argv: readonly string[]) => Promise<Result<Invocation, TsmError>>;
  readonly readManifest: (dir: string) => Promise<Result<{ readonly path: string; readonly text: string }, IoError>>;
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
  new <name>        create a package in a new directory <name>
  build             build the package
  run [-- args]     build the package and run it, passing args to it
  test [filter]     build and run the tests of the package
  help              print this text

Options for build, run and test:
  --release             use the release profile
  --profile <name>      use the profile <name> from the "tsm" field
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

const buildPackage = async (
  io: Io,
  dir: string,
  profile: Extract<Command, { readonly kind: "build" }>["profile"],
): Promise<Result<Built, TsmError>> => {
  const manifest = await loadManifest(io, dir);
  if (manifest.kind === "err") return manifest;
  const plan = planBuild(manifest.value, profile);
  if (plan.kind === "err") return err({ kind: "plan", packageDir: dir, error: plan.error });
  const tsnc = await io.resolveTsnc(dir);
  if (tsnc.kind === "err") return err({ kind: "tsnc", packageDir: dir, error: tsnc.error });
  const ran = await io.runNode(tsnc.value, plan.value.tsncArgs, dir);
  return ran.kind === "err" ? err({ kind: "io", error: ran.error }) : ok({ status: ran.value, plan: plan.value });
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
      const specifier = await io.tsncSpecifier(command.name);
      if (specifier.kind === "err") return err({ kind: "tsnc", packageDir: command.name, error: specifier.error });
      const plan = planNewPackage(command.name, specifier.value);
      if (plan.kind === "err") return err({ kind: "package-name", error: plan.error });
      const created = await io.createPackage(plan.value);
      if (created.kind === "err") return err({ kind: "io", error: created.error });
      io.stdout(`created package ${plan.value.directory}\n`);
      return ok({ kind: "exit", code: 0 });
    }
    case "build":
      return forEachPackage(packages, async (dir) => {
        const built = await buildPackage(io, dir, command.profile);
        return built.kind === "err" ? built : ok(built.value.status);
      });
    case "run":
      return forEachPackage(packages, async (dir) => {
        const built = await buildPackage(io, dir, command.profile);
        if (built.kind === "err") return built;
        if (!succeeded(built.value.status)) return ok(built.value.status);
        const ran = await io.runProgram(built.value.plan.output, command.args, dir);
        return ran.kind === "err" ? err({ kind: "io", error: ran.error }) : ok(ran.value);
      });
    case "test":
      return forEachPackage(packages, async (dir) => {
        const manifest = await loadManifest(io, dir);
        if (manifest.kind === "err") return manifest;
        const profile = resolveProfile(manifest.value.manifest.get("tsm"), "dev");
        if (profile.kind === "err") {
          return err({ kind: "plan", packageDir: dir, error: { kind: "profile", error: profile.error } });
        }
        return err({ kind: "tests-not-defined" });
      });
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
