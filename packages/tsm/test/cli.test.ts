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

const nameOf = `
const argument = (flag) => process.argv[process.argv.indexOf(flag) + 1];
const crateName = argument("--crate-name");
const crateType = process.argv.find((arg) => arg.startsWith("--crate-type=")).slice("--crate-type=".length);
const fileName = crateType === "bin" ? crateName : crateType === "dylib" ? "lib" + crateName + ".so" : "lib" + crateName + ".a";
`;

const recorder = `${nameOf}
if (process.argv.includes("--print=file-names")) console.log(fileName);
else console.log(JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));
`;

const useRecorder = async (project: string): Promise<void> => {
  const dir = join(project, "node_modules", "tsnc");
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "tsnc", version: "0.1.0", bin: { tsnc: "bin.js" } }));
  await writeFile(join(dir, "bin.js"), recorder);
};

const compilerStandIn = `${nameOf}
const fs = require("node:fs");
const path = require("node:path");
if (process.argv.includes("--print=file-names")) {
  console.log(fileName);
} else {
  console.log(JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));
  const outDir = argument("--out-dir");
  fs.mkdirSync(outDir, { recursive: true });
  const code = fs.readFileSync(process.argv[2], "utf8").includes("fail") ? 1 : 0;
  fs.writeFileSync(path.join(outDir, fileName), "#!/bin/sh\\nexit " + code + "\\n", { mode: 0o755 });
}
`;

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
      bin: { hello: "src/main.ts" },
      devDependencies: { tsnc: specifier },
      tsm: {
        profile: {
          dev: { "opt-level": 0, debug: true, intl: true, },
          release: { "opt-level": 3, debug: false, intl: true, },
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
    for (const name of ["Upper", "has space", ".hidden", "node_modules", "@scope"]) {
      const result = run(scratch, ["new", name]);
      assert.equal(result.status, 1, name);
      assert.match(result.stderr, /not a valid package name/, name);
    }
  });

  test("new @scope/name creates the directory name with the full name in package.json", async () => {
    const created = run(scratch, ["new", "@acme/widget"]);
    assert.equal(created.status, 0, created.stderr);
    const parsed = parseManifest(await readFile(join(scratch, "widget", "package.json"), "utf8"));
    assert.equal(parsed.kind, "ok");
    assert.equal(parsed.kind === "ok" ? parsed.value.manifest.get("name") : undefined, "@acme/widget");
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
    assert.deepEqual(flags([]), ["src/main.ts", "--crate-name", "profiles", "--out-dir", "target/dev", "--crate-type=bin", "--emit=link", "-C", "opt-level=1", "-C", "debuginfo=2", "-C", "intl=on"]);
    assert.deepEqual(flags(["--release"]), ["src/main.ts", "--crate-name", "profiles", "--out-dir", "target/release", "--crate-type=bin", "--emit=link", "-C", "opt-level=3", "-C", "debuginfo=1", "-C", "intl=off"]);
    assert.deepEqual(flags(["--profile", "fast"]), ["src/main.ts", "--crate-name", "profiles", "--out-dir", "target/fast", "--crate-type=bin", "--emit=link", "-C", "opt-level=s", "-C", "debuginfo=1", "-C", "intl=off"]);
    assert.deepEqual(flags(["--profile=faster"]), ["src/main.ts", "--crate-name", "profiles", "--out-dir", "target/faster", "--crate-type=bin", "--emit=link", "-C", "opt-level=s", "-C", "debuginfo=0", "-C", "intl=off"]);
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
    await mkdir(join(project, "src"));
    await writeFile(join(project, "src", "main.ts"), "export {};\n");
    await writeFile(join(project, "package.json"), JSON.stringify({ name: "plain" }));
    const missing = run(project, ["build"]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /must list tsnc in "devDependencies"/);
    await writeFile(join(project, "package.json"), JSON.stringify({ name: "plain", bin: "src/main.ts", devDependencies: { tsnc: "*" } }));
    const uninstalled = run(project, ["build"]);
    assert.equal(uninstalled.status, 1);
    assert.match(uninstalled.stderr, /tsnc is not installed/);
  });

  test("build compiles the package as a library and each bin entry as an executable; run needs exactly one", async () => {
    assert.equal(run(scratch, ["new", "both"]).status, 0);
    const project = join(scratch, "both");
    await useRecorder(project);
    const manifest: Record<string, unknown> = JSON.parse(await readFile(join(project, "package.json"), "utf8"));
    const write = (fields: Record<string, unknown>) =>
      writeFile(join(project, "package.json"), JSON.stringify({ ...manifest, ...fields }));
    const units = (args: readonly string[]) => {
      const result = run(project, ["build", ...args]);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim().split("\n").map((line) => recorded(line).args.slice(0, 6));
    };
    assert.deepEqual(units([]), [["src/main.ts", "--crate-name", "both", "--out-dir", "target/dev", "--crate-type=bin"]]);

    await write({ main: "src/lib.ts" });
    assert.deepEqual(units([]), [
      ["src/lib.ts", "--crate-name", "both", "--out-dir", "target/dev", "--crate-type=dylib"],
      ["src/main.ts", "--crate-name", "both", "--out-dir", "target/dev", "--crate-type=bin"],
    ]);
    assert.deepEqual(units(["--release"]).map((unit) => unit[4]), ["target/release", "target/release"]);

    await write({ main: "src/lib.ts", bin: { one: "src/one.ts", two: "src/two.ts" } });
    assert.deepEqual(units([]).map((unit) => unit.slice(0, 2).concat(unit[5] ?? "")), [
      ["src/lib.ts", "--crate-name", "--crate-type=dylib"],
      ["src/one.ts", "--crate-name", "--crate-type=bin"],
      ["src/two.ts", "--crate-name", "--crate-type=bin"],
    ]);
    const several = run(project, ["run"]);
    assert.equal(several.status, 1);
    assert.match(several.stderr, /several executables, tsm run cannot choose: one, two/);

    await write({ main: "src/lib.ts", bin: undefined });
    assert.deepEqual(units([]).map((unit) => unit[5]), ["--crate-type=dylib"]);
    const noBinary = run(project, ["run"]);
    assert.equal(noBinary.status, 1);
    assert.match(noBinary.stderr, /nothing to run: package\.json has no "bin"/);

    await write({ bin: undefined });
    const none = run(project, ["build"]);
    assert.equal(none.status, 1);
    assert.match(none.stderr, /neither "main" nor "bin"/);
  });

  test("test builds each test/**/*.ts as a binary in the dev profile, runs it, and the exit status decides", async () => {
    assert.equal(run(scratch, ["new", "tested"]).status, 0);
    const project = join(scratch, "tested");
    const dir = join(project, "node_modules", "tsnc");
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "tsnc", version: "0.1.0", bin: { tsnc: "bin.js" } }));
    await writeFile(join(dir, "bin.js"), compilerStandIn);
    await mkdir(join(project, "test", "sub"), { recursive: true });
    await writeFile(join(project, "test", "a.ts"), "pass\n");
    await writeFile(join(project, "test", "sub", "b.ts"), "pass\n");
    await writeFile(join(project, "test", "types.d.ts"), "export declare const x: number;\n");

    const passing = run(project, ["test"]);
    assert.equal(passing.status, 0, passing.stderr);
    assert.match(passing.stdout, /running 2 tests\ntest test\/a\.ts \.\.\. ok\ntest test\/sub\/b\.ts \.\.\. ok\n\ntest result: ok\. 2 passed; 0 failed\n/);
    const builds = passing.stdout.split("\n").filter((line) => line.startsWith("{")).map((line) => recorded(line).args);
    assert.deepEqual(builds[0]?.slice(0, 7), ["test/a.ts", "--crate-name", "a", "--out-dir", "target/dev/test", "--crate-type=bin", "--emit=link"]);
    assert.deepEqual(builds[1]?.slice(0, 5), ["test/sub/b.ts", "--crate-name", "b", "--out-dir", "target/dev/test/sub"]);

    await writeFile(join(project, "test", "c.ts"), "fail\n");
    const failing = run(project, ["test"]);
    assert.equal(failing.status, 1);
    assert.match(failing.stdout, /test test\/c\.ts \.\.\. FAILED\n/);
    assert.match(failing.stdout, /test result: FAILED\. 2 passed; 1 failed\n/);

    const filtered = run(project, ["test", "sub"]);
    assert.equal(filtered.status, 0, filtered.stderr);
    assert.match(filtered.stdout, /running 1 test\ntest test\/sub\/b\.ts \.\.\. ok\n/);

    const release = run(project, ["test", "--release", "sub"]);
    assert.equal(release.status, 0, release.stderr);
    assert.deepEqual(recorded(release.stdout.split("\n").filter((line) => line.startsWith("{"))[0] ?? "").args.slice(0, 5), ["test/sub/b.ts", "--crate-name", "b", "--out-dir", "target/release/test/sub"]);
    const profiled = run(project, ["test", "--profile", "missing"]);
    assert.equal(profiled.status, 1);
    assert.match(profiled.stderr, /unknown profile "missing"/);

    await rm(join(project, "test"), { recursive: true });
    const empty = run(project, ["test"]);
    assert.equal(empty.status, 0, empty.stderr);
    assert.match(empty.stdout, /running 0 tests\n\ntest result: ok\. 0 passed; 0 failed\n/);
  });

  test("test reaches the real tsnc", async () => {
    assert.equal(run(scratch, ["new", "realtests"]).status, 0);
    const project = join(scratch, "realtests");
    await linkRealTsnc(project);
    await mkdir(join(project, "test"));
    await writeFile(join(project, "test", "a.ts"), "export {};\n");
    const result = run(project, ["test"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /error: code generation is not implemented/);
  });

  test("npm's discovery: workspaces, --workspace, --prefix", async () => {
    const root = join(scratch, "mono");
    await mkdir(root);
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "mono", private: true, workspaces: ["packages/*"] }));
    for (const member of ["a", "b"]) {
      const dir = join(root, "packages", member);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: member, bin: "src/main.ts", devDependencies: { tsnc: "*" } }));
      await mkdir(join(dir, "src"));
      await writeFile(join(dir, "src", "main.ts"), "export {};\n");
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
