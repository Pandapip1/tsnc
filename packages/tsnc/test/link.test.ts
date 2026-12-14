import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { clangDriver, hostTarget, link, parseTarget, type Linker } from "../src/link/link.js";
import { greeting, pageBytes, program, report } from "./program.js";
import type { Diagnostic } from "../src/diagnostic.js";

describe("link step", () => {
  let work = "";
  before(async () => {
    work = await mkdtemp(join(tmpdir(), "tsnc-link-"));
  });
  after(async () => {
    await rm(work, { recursive: true, force: true });
  });

  const host = async () => {
    const found = await hostTarget(clangDriver);
    if (found.kind === "err") assert.fail(found.error.map((diagnostic) => diagnostic.message).join("\n"));
    return found.value.value;
  };

  const build = async (
    name: string,
    survivors: number,
    linker: Linker | null = null,
  ): Promise<{ readonly executable: string; readonly diagnostics: readonly Diagnostic[] }> => {
    const source = join(work, `${name}.ll`);
    const object = join(work, `${name}.o`);
    await writeFile(source, program(survivors));
    const compiled = spawnSync("llc", ["-filetype=obj", "-relocation-model=pic", source, "-o", object], {
      encoding: "utf8",
    });
    assert.equal(compiled.status, 0, compiled.stderr);
    const output = join(work, name);
    const linked = await link({ driver: clangDriver, target: await host(), sysroot: null, linker, workDir: work, object, output });
    if (linked.kind === "err") assert.fail(linked.error.map((diagnostic) => diagnostic.message).join("\n"));
    return { executable: linked.value.value, diagnostics: linked.value.diagnostics };
  };

  test("an executable linked with the shim writes stdout and exits 0", async () => {
    const built = await build("clean", 0);
    assert.deepEqual(built.diagnostics, []);
    const run = spawnSync(built.executable, [], { encoding: "utf8", maxBuffer: 1 << 20 });
    assert.equal(run.stderr, "");
    assert.equal(run.stdout, greeting + "x".repeat(pageBytes));
    assert.equal(run.status, 0);
  });

  test("the exit-70 path writes to stderr and exits with status 70", async () => {
    const run = spawnSync((await build("leak", 1)).executable, [], { encoding: "utf8", maxBuffer: 1 << 20 });
    assert.equal(run.stderr, report);
    assert.equal(run.stdout, greeting + "x".repeat(pageBytes));
    assert.equal(run.status, 70);
  });

  test("warnings a tool prints on success reach tsnc's diagnostics", async () => {
    const real = spawnSync("sh", ["-c", "command -v clang++"], { encoding: "utf8" }).stdout.trim();
    assert.notEqual(real, "");
    const bin = join(work, "bin");
    await mkdir(bin);
    const wrapper = join(bin, "clang++");
    await writeFile(wrapper, `#!/usr/bin/env sh\necho "ld: warning: from the test driver" >&2\nexec ${real} "$@"\n`);
    await chmod(wrapper, 0o755);
    const path = process.env["PATH"];
    process.env["PATH"] = `${bin}:${path ?? ""}`;
    try {
      const built = await build("warned", 0);
      const warnings = built.diagnostics.filter((diagnostic) => diagnostic.level === "warning");
      assert.equal(warnings.length, 1);
      for (const warning of warnings) assert.match(warning.message, /ld: warning: from the test driver/);
    } finally {
      process.env["PATH"] = path ?? "";
    }
  });

  test("a target that is not the host needs a sysroot; nothing is compiled or linked without one", async () => {
    const target = parseTarget("x86_64-w64-windows-gnu");
    assert.ok(target.kind === "ok");
    const bin = process.env["TSNC_UNWRAPPED_CLANG_BIN"];
    assert.ok(bin !== undefined && bin !== "", "TSNC_UNWRAPPED_CLANG_BIN is set by the dev shell");
    const linked = await link({
      driver: { c: join(bin, "clang"), cxx: join(bin, "clang++") },
      target: target.value,
      sysroot: null,
      linker: null,
      workDir: work,
      object: "unused.o",
      output: "unused",
    });
    assert.equal(linked.kind, "err");
    if (linked.kind === "err") {
      assert.equal(linked.error.length, 1);
      assert.equal(linked.error[0]?.level, "error");
      assert.match(linked.error[0]?.message ?? "", /x86_64-w64-windows-gnu is not the host .*needs a sysroot/);
    }
  });

  test("a linker named for the link overrides the target's default linker", async () => {
    const real = spawnSync("clang", ["-print-prog-name=ld"], { encoding: "utf8" }).stdout.trim();
    assert.notEqual(real, "");
    const bin = join(work, "linker");
    await mkdir(bin);
    const wrapper = join(bin, "ld-override");
    await writeFile(wrapper, `#!/usr/bin/env sh\necho "override linker ran" >&2\nexec ${real} "$@"\n`);
    await chmod(wrapper, 0o755);
    const built = await build("override", 0, { kind: "program", name: wrapper });
    assert.equal(built.diagnostics.length, 1);
    assert.match(built.diagnostics[0]?.message ?? "", /override linker ran/);
    const run = spawnSync(built.executable, [], { encoding: "utf8", maxBuffer: 1 << 20 });
    assert.equal(run.status, 0);
  });
});
