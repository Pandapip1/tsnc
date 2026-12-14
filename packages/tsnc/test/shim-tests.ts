import { spawnSync } from "node:child_process";
import { join } from "node:path";
import assert from "node:assert/strict";
import { cFlags, condvarSources, ioSources, pageSources, shimRoot, type PageOs } from "../src/link/link.js";

const byFamily = <T>(posix: T, windows: T, arena: T): { readonly [os in PageOs]: T } => ({
  linux: posix,
  darwin: posix,
  ios: posix,
  freebsd: posix,
  netbsd: posix,
  openbsd: posix,
  dragonfly: posix,
  solaris: posix,
  windows,
  wasi: arena,
  baremetal: arena,
});

export const platformSources = byFamily("platform_posix.c", "platform_windows.c", "platform_arena.c");

export const pageTests: { readonly [os in PageOs]: readonly string[] } = {
  ...byFamily(["pages_test.c"], ["pages_test.c"], ["pages_test.c", "arena_test.c"]),
  linux: ["pages_test.c", "pages_trim_linux_test.c"],
};

export const writeTests = byFamily(
  ["write_test.c", "write_partial_posix_test.c", "write_no_progress_posix_test.c"],
  ["write_test.c", "write_no_progress_windows_test.c"],
  [],
);

export type CBuild = {
  readonly compiler: string;
  readonly os: PageOs;
  readonly test: string;
  readonly sources: readonly string[];
  readonly flags: readonly string[];
  readonly libs: readonly string[];
  readonly output: string;
};

export const buildC = (build: CBuild): string => {
  const sources = [
    join(shimRoot, "test", build.test),
    join(shimRoot, "test", platformSources[build.os]),
    ...build.sources.map((name) => join(shimRoot, "src", name)),
  ];
  const args = [...cFlags, "-I", join(shimRoot, "include"), ...build.flags, ...sources, ...build.libs, "-o", build.output];
  const result = spawnSync(build.compiler, args, { encoding: "utf8" });
  assert.equal(result.status, 0, `${build.compiler} ${args.join(" ")}\n${result.stderr}`);
  assert.equal(result.stderr, "", "the compiler printed warnings");
  return build.output;
};

export const condvarTests = byFamily(["cv_test.c"], [], []);

export const pageSource = (os: PageOs): readonly string[] => pageSources[os];

export const condvarSource = (os: PageOs): readonly string[] => condvarSources[os] ?? [];

export const writeSources = (os: PageOs): readonly string[] => [...pageSources[os], ...ioSources[os], "exit.c"];

export const tap = (stdout: string, status: number | null, stderr: string): number => {
  const lines = stdout.split(/\r?\n/).filter((line) => line !== "" && !line.startsWith("#"));
  assert.deepEqual(
    lines.filter((line) => line.startsWith("not ok")),
    [],
    stdout,
  );
  assert.equal(status, 0, stderr);
  const oks = lines.filter((line) => line.startsWith("ok ")).length;
  assert.ok(oks > 0);
  assert.equal(lines.at(-1), `1..${oks}`);
  assert.equal(oks, lines.length - 1);
  return oks;
};
