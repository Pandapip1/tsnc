import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { buildC, pageSource, pageTests } from "./shim-tests.js";

const xcode = (args: readonly string[]) => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name !== "DEVELOPER_DIR" && name !== "SDKROOT"),
  );
  return spawnSync("/usr/bin/xcrun", args, { encoding: "utf8", env });
};

const targets = [
  { sdk: "iphoneos", triple: "arm64-apple-ios17.0", cpu: 0x0100000c, magic: 0xfeedfacf },
  { sdk: "appletvos", triple: "arm64-apple-tvos17.0", cpu: 0x0100000c, magic: 0xfeedfacf },
  { sdk: "watchos", triple: "arm64_32-apple-watchos10.0", cpu: 0x0200000c, magic: 0xfeedface },
  { sdk: "xros", triple: "arm64-apple-xros1.0", cpu: 0x0100000c, magic: 0xfeedfacf },
] as const;

describe("C shim for Apple's embedded OSes, built on a macOS host", () => {
  let work = "";
  before(async () => {
    work = await mkdtemp(join(tmpdir(), "tsnc-apple-"));
  });
  after(async () => {
    await rm(work, { recursive: true, force: true });
  });

  for (const target of targets) {
    test(`${target.triple}: the page tests compile and link against the ${target.sdk} SDK (not run)`, async () => {
      const clang = xcode(["--sdk", target.sdk, "--find", "clang"]);
      assert.equal(clang.status, 0, `the ${target.sdk} SDK is installed: ${clang.stderr}`);
      const sysroot = xcode(["--sdk", target.sdk, "--show-sdk-path"]);
      assert.equal(sysroot.status, 0, sysroot.stderr);
      for (const name of pageTests.ios) {
        const binary = buildC({
          compiler: clang.stdout.trim(),
          os: "ios",
          test: name,
          sources: pageSource("ios"),
          flags: ["-target", target.triple, "-isysroot", sysroot.stdout.trim()],
          libs: [],
          output: join(work, `${name.replace(/\.c$/, "")}.${target.sdk}`),
        });
        const image = await readFile(binary);
        assert.equal(image.readUInt32LE(0), target.magic);
        assert.equal(image.readUInt32LE(4), target.cpu);
      }
    });
  }
});
