import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { parseManifest } from "../src/manifest.js";
import assert from "node:assert/strict";

const tsm = join(import.meta.dirname, "..", "src", "main.js");
const tsnc = dirname(createRequire(import.meta.url).resolve("tsnc/package.json"));
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");

const run = (cwd: string, args: readonly string[]) => {
  const result = spawnSync(process.execPath, [tsm, ...args], { cwd, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

const recorder = `console.log(JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));\n`;

const useRecorder = async (project: string): Promise<void> => {
  const dir = join(project, "node_modules", "tsnc");
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "tsnc", version: "0.1.0", bin: { tsnc: "bin.js" } }));
  await writeFile(join(dir, "bin.js"), recorder);
};

const linkRealTsnc = async (project: string): Promise<void> => {
  await mkdir(join(project, "node_modules"), { recursive: true });
  await symlink(tsnc, join(project, "node_modules", "tsnc"));
};

const recorded = (stdout: string): { cwd: string; args: readonly string[] } => {
  const parsed: unknown = JSON.parse(stdout);
  assert.ok(typeof parsed === "object" && parsed !== null && "cwd" in parsed && "args" in parsed);
  assert.ok(typeof parsed.cwd === "string" && Array.isArray(parsed.args));
  return { cwd: parsed.cwd, args: parsed.args.map(String) };
};

describe("tsm CLI", () => {
  let scratch = "";
  before(async () => {
    scratch = await realpath(await mkdtemp(join(tmpdir(), "tsm-test-")));
  });
  after(async () => {
    await rm(scratch, { recursive: true, force: true });
  });

  test("new creates the full project, which tsc type-checks and git tracks", async () => {
    const created = run(scratch, ["new", "hello"]);
    assert.equal(created.status, 0, created.stderr);
    const root = join(scratch, "hello");
    const text = await readFile(join(root, "package.json"), "utf8");
    const parsed = parseManifest(text);
    assert.equal(parsed.kind, "ok");
    const specifier = parsed.kind === "ok" ? parsed.value.manifest.get("devDependencies")?.["tsnc"] : undefined;
    assert.ok(specifier !== undefined);
    const manifest: unknown = JSON.parse(text);
    assert.deepEqual(manifest, {
      name: "hello",
      version: "0.1.0",
      type: "module",
      devDependencies: { tsnc: specifier },
      tsm: {
        profile: {
          dev: { "opt-level": 0, debug: true, intl: true },
          release: { "opt-level": 3, debug: false, intl: true },
        },
      },
    });
    assert.match(specifier, /^file:/);
    assert.equal(await realpath(resolve(root, specifier.slice("file:".length))), await realpath(tsnc));
    assert.equal(await readFile(join(root, ".gitignore"), "utf8"), "node_modules/\ntarget/\n");
    assert.ok(existsSync(join(root, ".git")));
    const checked = spawnSync(process.execPath, [tsc, "-p", root, "--noEmit"], { encoding: "utf8" });
    assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  });

  test("new refuses an existing directory and invalid names", async () => {
    await mkdir(join(scratch, "taken"));
    await writeFile(join(scratch, "taken", "keep.txt"), "keep");
    const taken = run(scratch, ["new", "taken"]);
    assert.equal(taken.status, 1);
    assert.match(taken.stderr, /already exists/);
    assert.equal(await readFile(join(scratch, "taken", "keep.txt"), "utf8"), "keep");
    for (const name of ["Upper", "has space", ".hidden", "node_modules", "@scope/name"]) {
      const result = run(scratch, ["new", name]);
      assert.equal(result.status, 1, name);
      assert.match(result.stderr, /package name|reserved|scoped/, name);
    }
  });

  test("build reaches tsnc, which reports that code generation is not implemented", async () => {
    assert.equal(run(scratch, ["new", "real"]).status, 0);
    const project = join(scratch, "real");
    await linkRealTsnc(project);
    for (const args of [["build"], ["build", "--release"], ["run", "--", "a"]]) {
      const result = run(project, args);
      assert.equal(result.status, 1, args.join(" "));
      assert.match(result.stderr, /error: code generation is not implemented/, args.join(" "));
    }
  });

  test("profile selection passes the right flags to tsnc", async () => {
    assert.equal(run(scratch, ["new", "profiles"]).status, 0);
    const project = join(scratch, "profiles");
    await useRecorder(project);
    const manifest: Record<string, unknown> = JSON.parse(await readFile(join(project, "package.json"), "utf8"));
    await writeFile(
      join(project, "package.json"),
      JSON.stringify({
        ...manifest,
        tsm: {
          profile: {
            dev: { "opt-level": 1 },
            release: { debug: 1, intl: false },
            fast: { inherits: "release", "opt-level": "s" },
            faster: { inherits: "fast", debug: false },
          },
        },
      }),
    );
    const flags = (profile: readonly string[]) => {
      const result = run(project, ["build", ...profile]);
      assert.equal(result.status, 0, result.stderr);
      return recorded(result.stdout).args;
    };
    assert.deepEqual(flags([]), ["src/main.ts", "-o", "target/dev/profiles", "--crate-type=bin", "--emit=link", "-C", "opt-level=1", "-C", "debuginfo=2", "-C", "intl=on"]);
    assert.deepEqual(flags(["--release"]), ["src/main.ts", "-o", "target/release/profiles", "--crate-type=bin", "--emit=link", "-C", "opt-level=3", "-C", "debuginfo=1", "-C", "intl=off"]);
    assert.deepEqual(flags(["--profile", "fast"]), ["src/main.ts", "-o", "target/fast/profiles", "--crate-type=bin", "--emit=link", "-C", "opt-level=s", "-C", "debuginfo=1", "-C", "intl=off"]);
    assert.deepEqual(flags(["--profile=faster"]), ["src/main.ts", "-o", "target/faster/profiles", "--crate-type=bin", "--emit=link", "-C", "opt-level=s", "-C", "debuginfo=0", "-C", "intl=off"]);
  });

  test("profile errors are typed", async () => {
    const project = join(scratch, "profiles");
    const bad = (tsmField: unknown): string => {
      return JSON.stringify({ name: "profiles", devDependencies: { tsnc: "*" }, tsm: tsmField });
    };
    const cases: readonly (readonly [unknown, readonly string[], RegExp])[] = [
      [{ profile: { a: { inherits: "b" }, b: { inherits: "a" } } }, ["--profile", "a"], /inherit in a cycle: a -> b -> a/],
      [{ profile: { a: { inherits: "nope" } } }, ["--profile", "a"], /inherits the unknown profile "nope"/],
      [{ profile: { a: {} } }, ["--profile", "a"], /custom profile "a" needs an "inherits" field/],
      [{ profile: { dev: { inherits: "release" } } }, [], /built in and cannot inherit/],
      [{}, ["--profile", "missing"], /unknown profile "missing"/],
      [{ profile: { dev: { "opt-level": 9 } } }, [], /profile "dev": field "opt-level" has the wrong shape/],
      [{ profile: 1 }, [], /"tsm.profile" must be an object/],
      [1, [], /field "tsm" must be an object/],
    ];
    for (const [field, args, pattern] of cases) {
      await writeFile(join(project, "package.json"), bad(field));
      const result = run(project, ["build", ...args]);
      assert.equal(result.status, 1, JSON.stringify(field));
      assert.match(result.stderr, pattern, JSON.stringify(field));
    }
    const conflict = run(project, ["build", "--release", "--profile", "x"]);
    assert.equal(conflict.status, 2);
  });

  test("a project without a tsnc devDependency, or without tsnc installed, is a typed error", async () => {
    const project = join(scratch, "plain");
    await mkdir(project);
    await writeFile(join(project, "package.json"), JSON.stringify({ name: "plain" }));
    const missing = run(project, ["build"]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /must list tsnc in "devDependencies"/);
    await writeFile(join(project, "package.json"), JSON.stringify({ name: "plain", devDependencies: { tsnc: "*" } }));
    const uninstalled = run(project, ["build"]);
    assert.equal(uninstalled.status, 1);
    assert.match(uninstalled.stderr, /tsnc is not installed/);
  });

  test("test is not defined yet", async () => {
    const project = join(scratch, "profiles");
    await writeFile(join(project, "package.json"), JSON.stringify({ name: "profiles", devDependencies: { tsnc: "*" } }));
    const result = run(project, ["test"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /tsm test is not defined yet/);
  });

  test("npm's discovery: workspaces, --workspace, --prefix", async () => {
    const root = join(scratch, "mono");
    await mkdir(root);
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "mono", private: true, workspaces: ["packages/*"] }));
    for (const member of ["a", "b"]) {
      const dir = join(root, "packages", member);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: member, devDependencies: { tsnc: "*" } }));
    }
    await useRecorder(root);
    const named = run(root, ["build", "--workspace", "b"]);
    assert.equal(named.status, 0, named.stderr);
    assert.equal(recorded(named.stdout).cwd, join(root, "packages", "b"));

    const both = run(root, ["build", "-w", "a", "-w", "packages/b"]);
    assert.equal(both.status, 0, both.stderr);
    assert.deepEqual(
      both.stdout.trim().split("\n").map((line) => recorded(line).cwd),
      [join(root, "packages", "a"), join(root, "packages", "b")],
    );

    const inside = run(join(root, "packages", "a"), ["build"]);
    assert.equal(inside.status, 0, inside.stderr);
    assert.equal(recorded(inside.stdout).cwd, join(root, "packages", "a"));

    const prefixed = run(scratch, ["build", "--prefix", join(root, "packages", "b")]);
    assert.equal(prefixed.status, 0, prefixed.stderr);
    assert.equal(recorded(prefixed.stdout).cwd, join(root, "packages", "b"));

    const parent = run(root, ["build", "-w", "packages"]);
    assert.equal(parent.status, 0, parent.stderr);
    assert.deepEqual(
      parent.stdout.trim().split("\n").map((line) => recorded(line).cwd),
      [join(root, "packages", "a"), join(root, "packages", "b")],
    );

    const all = run(root, ["build", "--workspaces"]);
    assert.equal(all.status, 0, all.stderr);
    assert.equal(all.stdout.trim().split("\n").length, 2);

    const withRoot = run(root, ["build", "--workspace", "a", "--include-workspace-root"]);
    assert.equal(withRoot.status, 1);
    assert.match(withRoot.stderr, /mono.*must list tsnc|must list tsnc/);

    const contradictory = run(root, ["build", "--no-workspaces", "-w", "a"]);
    assert.equal(contradictory.status, 1);
    assert.match(contradictory.stderr, /Cannot use --no-workspaces and --workspace at the same time/);

    const unknown = run(root, ["build", "--workspace", "zzz"]);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /No workspaces found/);
  });

  test("a signal that kills tsnc is passed on to the caller", async () => {
    assert.equal(run(scratch, ["new", "killed"]).status, 0);
    const project = join(scratch, "killed");
    await useRecorder(project);
    await writeFile(join(project, "node_modules", "tsnc", "bin.js"), 'process.kill(process.pid, "SIGTERM");\n');
    const result = spawnSync(process.execPath, [tsm, "build"], { cwd: project, encoding: "utf8" });
    assert.equal(result.status, null);
    assert.equal(result.signal, "SIGTERM");
  });

  test("argument errors exit with status 2; help succeeds", () => {
    for (const args of [[], ["frobnicate"], ["new"], ["new", "a", "b"], ["build", "--nope"], ["build", "x"], ["test", "a", "b"], ["run", "x"], ["build", "--release", "--nope"]]) {
      const result = run(scratch, args);
      assert.equal(result.status, 2, args.join(" "));
      assert.match(result.stderr, /Usage: tsm/, args.join(" "));
    }
    for (const flag of ["help", "--help", "-h"]) {
      const result = run(scratch, [flag]);
      assert.equal(result.status, 0);
      assert.match(result.stdout, /Usage: tsm/);
    }
  });
});
