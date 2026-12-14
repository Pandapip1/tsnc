import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { cFlags, link, parseTarget, shimRoot } from "../src/link/link.js";
import { greeting, pageBytes, program, report } from "./program.js";
import { buildC, condvarSource, condvarTests, pageSource, pageTests, platformSources, tap, writeSources, writeTests } from "./shim-tests.js";

const unwrapped = () => ({
  c: join(required("TSNC_CROSS_CLANG_BIN"), "clang"),
  cxx: join(required("TSNC_CROSS_CLANG_BIN"), "clang++"),
});

const required = (name: string): string => {
  const value = process.env[name];
  assert.ok(value !== undefined && value !== "", `${name} is set by the cross dev shell`);
  return value;
};

describe("C shim cross-compiled", () => {
  let work = "";
  before(async () => {
    work = await mkdtemp(join(tmpdir(), "tsnc-cross-"));
  });
  after(async () => {
    await rm(work, { recursive: true, force: true });
  });

  test("Windows x86_64 (mingw): every shim source compiles, page and write tests run under wine", () => {
    const run = (name: string, sources: readonly string[]): number => {
      const binary = buildC({
        compiler: required("TSNC_MINGW_CC"),
        os: "windows",
        test: name,
        sources,
        flags: [],
        libs: [`-L${required("TSNC_MINGW_LIB")}`],
        output: join(work, `${name.replace(/\.c$/, "")}.exe`),
      });
      const result = spawnSync(required("TSNC_WINE"), [binary], {
        encoding: "utf8",
        env: { ...process.env, WINEPREFIX: join(work, "wine"), WINEDEBUG: "-all", WINEPATH: required("TSNC_MINGW_DLLS") },
      });
      return tap(result.stdout, result.status, result.stderr);
    };
    for (const name of pageTests.windows) run(name, pageSource("windows"));
    for (const name of writeTests.windows) run(name, writeSources("windows"));
  });

  const linkedOnly = [
    { name: "FreeBSD", os: "freebsd", compiler: "TSNC_FREEBSD_CC", marker: "FreeBSD" },
    { name: "NetBSD", os: "netbsd", compiler: "TSNC_NETBSD_CC", marker: "NetBSD" },
  ] as const;

  for (const target of linkedOnly) {
    test(`${target.name} x86_64: the page and condvar tests compile and link (not run)`, async () => {
      const compiler = required(target.compiler);
      for (const [name, sources] of [
        ...pageTests[target.os].map((name) => [name, pageSource(target.os)] as const),
        ...condvarTests[target.os].map((name) => [name, condvarSource(target.os)] as const),
      ]) {
        const binary = buildC({
          compiler,
          os: target.os,
          test: name,
          sources,
          flags: [],
          libs: [],
          output: join(work, `${name.replace(/\.c$/, "")}.${target.name}`),
        });
        const image = await readFile(binary);
        assert.ok(image.includes(target.marker), `${binary} is a ${target.name} executable`);
      }
    });
  }

  test("OpenBSD x86_64: the page and condvar tests compile (not linked: nixpkgs' OpenBSD wrapper cannot find compiler_rt)", () => {
    const compiler = required("TSNC_OPENBSD_CC");
    for (const source of [
      ...[...pageTests.openbsd, ...condvarTests.openbsd, platformSources.openbsd].map((name) => join(shimRoot, "test", name)),
      ...[...pageSource("openbsd"), ...condvarSource("openbsd")].map((name) => join(shimRoot, "src", name)),
    ]) {
      const args = [...cFlags, "-I", join(shimRoot, "include"), "-c", source, "-o", join(work, "openbsd.o")];
      const result = spawnSync(compiler, args, { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, "");
    }
  });
  test("wasi (wasm32): page and arena tests run under wasmtime", () => {
    for (const name of pageTests.wasi) {
      const binary = buildC({
        compiler: required("TSNC_WASI_CC"),
        os: "wasi",
        test: name,
        sources: pageSource("wasi"),
        flags: [],
        libs: [`-fuse-ld=${required("TSNC_LLD_BIN")}/wasm-ld`],
        output: join(work, `${name.replace(/\.c$/, "")}.wasm`),
      });
      const result = spawnSync(required("TSNC_WASMTIME"), ["run", binary], { encoding: "utf8" });
      tap(result.stdout, result.status, result.stderr);
    }
  });

  const heapBytes = 1280 * 1024 * 1024;

  test("bare metal, hosted on Linux x86_64: page and arena tests run on a linker-provided heap", () => {
    for (const name of pageTests.baremetal) {
      const binary = buildC({
        compiler: "cc",
        os: "baremetal",
        test: name,
        sources: pageSource("baremetal"),
        flags: [`-DTSM_TEST_HEAP_BYTES=${heapBytes}`, join(shimRoot, "test", "heap_hosted.c")],
        libs: [`-Wl,--defsym=tsm_heap_end=tsm_heap_start+${heapBytes}`],
        output: join(work, `${name.replace(/\.c$/, "")}.hosted`),
      });
      const result = spawnSync(binary, [], { encoding: "utf8" });
      tap(result.stdout, result.status, result.stderr);
    }
  });

  test("bare metal, arm-none-eabi: page and arena tests compile and link (not run)", async () => {
    const small = 4 * 1024 * 1024;
    for (const name of pageTests.baremetal) {
      const binary = buildC({
        compiler: required("TSNC_ARM_NONE_CC"),
        os: "baremetal",
        test: name,
        sources: pageSource("baremetal"),
        flags: [`-DTSM_TEST_HEAP_BYTES=${small}`, join(shimRoot, "test", "heap_hosted.c")],
        libs: ["--specs=rdimon.specs", `-Wl,--defsym=tsm_heap_end=tsm_heap_start+${small}`],
        output: join(work, `${name.replace(/\.c$/, "")}.arm`),
      });
      const image = await readFile(binary);
      assert.equal(image.subarray(0, 4).toString("latin1"), "\x7fELF");
      assert.equal(image.readUInt16LE(18), 40);
    }
  });

  test("link() for x86_64-w64-windows-gnu through clang --target and --sysroot; the program runs under wine", async () => {
    const target = parseTarget("x86_64-w64-windows-gnu");
    assert.ok(target.kind === "ok");
    const path = process.env["PATH"] ?? "";
    process.env["PATH"] = `${required("TSNC_MINGW_BINUTILS_BIN")}:${path}`;
    try {
      for (const [survivors, status, stderr] of [
        [0, 0, ""],
        [1, 70, report],
      ] as const) {
        const source = join(work, `windows-${survivors}.ll`);
        const object = join(work, `windows-${survivors}.obj`);
        await writeFile(source, program(survivors));
        const compiled = spawnSync(
          "llc",
          ["-mtriple=x86_64-w64-windows-gnu", "-filetype=obj", source, "-o", object],
          { encoding: "utf8" },
        );
        assert.equal(compiled.status, 0, compiled.stderr);
        const output = join(work, `windows-${survivors}.exe`);
        const linked = await link({
          driver: unwrapped(),
          target: target.value,
          sysroot: required("TSNC_MINGW_SYSROOT"),
          linker: null,
          workDir: work,
          object,
          output,
        });
        if (linked.kind === "err") assert.fail(linked.error.map((diagnostic) => diagnostic.message).join("\n"));
        assert.deepEqual(linked.value.diagnostics, []);
        const run = spawnSync(required("TSNC_WINE"), [output], {
          encoding: "utf8",
          maxBuffer: 1 << 20,
          env: { ...process.env, WINEPREFIX: join(work, "wine"), WINEDEBUG: "-all", WINEPATH: required("TSNC_MINGW_DLLS") },
        });
        assert.equal(run.stdout, greeting + "x".repeat(pageBytes));
        assert.equal(run.stderr, stderr);
        assert.equal(run.status, status);
      }
    } finally {
      process.env["PATH"] = path;
    }
  });
  test("link() for wasm32-unknown-wasip1 with an overriding linker; the program runs under wasmtime", async () => {
    const target = parseTarget("wasm32-unknown-wasip1");
    assert.ok(target.kind === "ok");
    const wrapper = join(work, "wasm-ld-override");
    await writeFile(
      wrapper,
      `#!/usr/bin/env sh\necho "override wasm linker ran" >&2\nexec ${required("TSNC_LLD_BIN")}/wasm-ld "$@"\n`,
    );
    await chmod(wrapper, 0o755);
    for (const [survivors, status, stderr] of [
      [0, 0, ""],
      [1, 70, report],
    ] as const) {
      const source = join(work, `wasi-${survivors}.ll`);
      const object = join(work, `wasi-${survivors}.o`);
      await writeFile(source, program(survivors, "__main_argc_argv", "i32"));
      const compiled = spawnSync("llc", ["-mtriple=wasm32-unknown-wasip1", "-filetype=obj", source, "-o", object], {
        encoding: "utf8",
      });
      assert.equal(compiled.status, 0, compiled.stderr);
      const output = join(work, `wasi-${survivors}.wasm`);
      const linked = await link({
        driver: { c: required("TSNC_WASI_CC"), cxx: required("TSNC_WASI_CXX") },
        target: target.value,
        sysroot: required("TSNC_WASI_SYSROOT"),
        linker: { kind: "program", name: wrapper },
        workDir: work,
        object,
        output,
      });
      if (linked.kind === "err") assert.fail(linked.error.map((diagnostic) => diagnostic.message).join("\n"));
      assert.equal(linked.value.diagnostics.length, 1);
      assert.match(linked.value.diagnostics[0]?.message ?? "", /override wasm linker ran/);
      const run = spawnSync(required("TSNC_WASMTIME"), ["run", output], { encoding: "utf8", maxBuffer: 1 << 20 });
      assert.equal(run.stdout, greeting + "x".repeat(pageBytes), `status ${run.status}, stderr ${run.stderr}`);
      assert.equal(run.stderr, stderr);
      assert.equal(run.status, status);
    }
  });
});
