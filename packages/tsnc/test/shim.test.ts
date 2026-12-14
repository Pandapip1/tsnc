import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { clangDriver, hostTarget, parseTarget, type Target } from "../src/link/link.js";
import { buildC, condvarSource, condvarTests, pageSource, pageTests, tap, writeSources, writeTests } from "./shim-tests.js";

describe("target triples", () => {
  test("every OS with a page implementation is recognised, as LLVM spells it", () => {
    const os = (triple: string) => {
      const target = parseTarget(triple);
      return target.kind === "ok" ? target.value.os : null;
    };
    assert.equal(os("x86_64-unknown-linux-gnu"), "linux");
    assert.equal(os("x86_64-linux-gnu"), "linux");
    assert.equal(os("aarch64-unknown-linux-musl"), "linux");
    assert.equal(os("arm64-apple-darwin27.2.0"), "darwin");
    assert.equal(os("arm64-apple-macosx14.0.0"), "darwin");
    assert.equal(os("x86_64-unknown-freebsd14.1"), "freebsd");
    assert.equal(os("x86_64-pc-windows-msvc"), "windows");
    assert.equal(os("x86_64-w64-windows-gnu"), "windows");
    assert.equal(os("x86_64-w64-mingw32"), "windows");
    assert.equal(os("x86_64-pc-cygwin"), "windows");
    assert.equal(os("arm64-apple-ios17.0"), "ios");
    assert.equal(os("arm64-apple-tvos17.0"), "ios");
    assert.equal(os("arm64-apple-watchos10.0"), "ios");
    assert.equal(os("arm64-apple-xros1.0"), "ios");
    assert.equal(os("x86_64-unknown-netbsd10.0"), "netbsd");
    assert.equal(os("x86_64-unknown-openbsd7.6"), "openbsd");
    assert.equal(os("x86_64-unknown-dragonfly"), "dragonfly");
    assert.equal(os("x86_64-pc-solaris2.11"), "solaris");
    assert.equal(os("x86_64-unknown-illumos"), "solaris");
    assert.equal(os("wasm32-unknown-wasi"), "wasi");
    assert.equal(os("wasm32-wasip1"), "wasi");
    assert.equal(os("thumbv7em-none-eabi"), "baremetal");
    assert.equal(os("aarch64-unknown-none"), "baremetal");
  });

  test("every target names its default linker", () => {
    const linker = (triple: string) => {
      const target = parseTarget(triple);
      return target.kind === "ok" ? target.value.linker : null;
    };
    assert.deepEqual(linker("x86_64-w64-windows-gnu"), { kind: "program", name: "x86_64-w64-mingw32-ld" });
    assert.deepEqual(linker("aarch64-w64-windows-gnu"), { kind: "program", name: "aarch64-w64-mingw32-ld" });
    assert.deepEqual(linker("x86_64-pc-windows-msvc"), { kind: "lld" });
    assert.deepEqual(linker("wasm32-wasip1"), { kind: "lld" });
    assert.deepEqual(linker("thumbv7em-none-eabi"), { kind: "lld" });
    assert.deepEqual(linker("x86_64-unknown-linux-gnu"), { kind: "driver-default" });
    assert.deepEqual(linker("arm64-apple-darwin27.2.0"), { kind: "driver-default" });
  });

  test("an OS without a page implementation is an error naming the triple", () => {
    const target = parseTarget("x86_64-unknown-haiku");
    assert.equal(target.kind, "err");
    if (target.kind === "err") assert.match(target.error.message, /x86_64-unknown-haiku/);
  });
});

describe("C shim on the host", () => {
  let work = "";
  let target: Target | null = null;
  before(async () => {
    work = await mkdtemp(join(tmpdir(), "tsnc-shim-"));
    const host = await hostTarget(clangDriver);
    if (host.kind === "err") assert.fail(host.error.map((diagnostic) => diagnostic.message).join("\n"));
    target = host.value.value;
  });
  after(async () => {
    await rm(work, { recursive: true, force: true });
  });

  const run = (test: string, sources: readonly string[]): number => {
    assert.ok(target !== null);
    const binary = buildC({
      compiler: "cc",
      os: target.os,
      test,
      sources,
      flags: [],
      libs: [],
      output: join(work, test.replace(/\.c$/, "")),
    });
    const result = spawnSync(binary, [], { encoding: "utf8" });
    return tap(result.stdout, result.status, result.stderr);
  };

  test("page mapping: runs, alignment, whole-run unmap, refusals and failures", () => {
    assert.ok(target !== null);
    for (const name of pageTests[target.os]) run(name, pageSource(target.os));
  });

  test("condvar operations: read, write, accept, connect, timers and children complete in arrival order", () => {
    assert.ok(target !== null);
    for (const name of condvarTests[target.os]) run(name, condvarSource(target.os));
  });

  test("tsm_write through libc: whole, partial, beyond INT_MAX, errors and no progress", () => {
    assert.ok(target !== null);
    for (const name of writeTests[target.os]) run(name, writeSources(target.os));
  });
});
