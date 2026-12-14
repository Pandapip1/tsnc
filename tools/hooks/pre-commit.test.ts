import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const hook = join(repo, ".githooks", "pre-commit");

const scratch = (): { dir: string; log: string; env: NodeJS.ProcessEnv } => {
  const dir = mkdtempSync(join(tmpdir(), "tsnc-hook-"));
  const bin = join(dir, "bin");
  const log = join(dir, "npm.log");
  mkdirSync(bin);
  writeFileSync(join(bin, "npm"), `#!/bin/sh\necho "$@" >> "${log}"\n`);
  chmodSync(join(bin, "npm"), 0o755);
  const work = join(dir, "work");
  mkdirSync(work);
  const env = { ...process.env, PATH: `${bin}:${process.env["PATH"] ?? ""}`, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  execFileSync("git", ["init", "-q", work], { env });
  copyFileSync(hook, join(dir, "pre-commit"));
  chmodSync(join(dir, "pre-commit"), 0o755);
  return { dir, log, env };
};

const stageAndRun = (path: string): string[] => {
  const { dir, log, env } = scratch();
  try {
    const work = join(dir, "work");
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), "x\n");
    execFileSync("git", ["add", path], { cwd: work, env });
    execFileSync(join(dir, "pre-commit"), [], { cwd: work, env, stdio: ["ignore", "ignore", "ignore"] });
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("a staged package source runs the census check", () => {
  assert.deepEqual(stageAndRun("packages/tsnc/src/ir/hir.ts"), ["run -s build", "run -s census:check"]);
});

test("a staged package manifest runs the census check", () => {
  assert.deepEqual(stageAndRun("packages/tsm/package.json"), ["run -s build", "run -s census:check"]);
});

test("a staged census file runs the census check", () => {
  assert.deepEqual(stageAndRun("tools/lang-census/census.ts"), ["run -s build", "run -s census:check"]);
});

test("a staged doc does not run the census check", () => {
  assert.deepEqual(stageAndRun("docs/codegen-slice.md"), []);
});
