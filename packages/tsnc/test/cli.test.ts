import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";

const tsnc = join(import.meta.dirname, "..", "src", "main.js");

const run = (cwd: string, args: readonly string[]) => {
  const result = spawnSync(process.execPath, [tsnc, ...args], { cwd, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

const jsonLines = (text: string): readonly unknown[] =>
  text
    .split("\n")
    .filter((line) => line !== "")
    .map((line): unknown => JSON.parse(line));

const record = (value: unknown): Record<string, unknown> => {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value));
  return Object.fromEntries(Object.entries(value));
};

describe("tsnc CLI", () => {
  let project = "";
  before(async () => {
    project = await mkdtemp(join(tmpdir(), "tsnc-test-"));
    await writeFile(
      join(project, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { target: "es2025", module: "nodenext", strict: true } }),
    );
    await mkdir(join(project, "src"));
  });
  after(async () => {
    await rm(project, { recursive: true, force: true });
  });

  const source = async (name: string, text: string): Promise<string> => {
    const path = join("src", name);
    await writeFile(join(project, path), text);
    return path;
  };

  test("a clean program reaches the code generation diagnostic", async () => {
    const input = await source("ok.ts", "export const answer: number = 42;\n");
    const result = run(project, [input]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^error: code generation is not implemented\n/);

    const json = run(project, [input, "--error-format=json"]);
    assert.equal(json.status, 1);
    const [first, ...rest] = jsonLines(json.stderr);
    assert.equal(record(first)["message"], "code generation is not implemented");
    assert.equal(record(first)["level"], "error");
    assert.deepEqual(record(first)["spans"], []);
    assert.equal(rest.length, 1);
  });

  test("a type error: JSON diagnostic matches the schema, with byte, scalar and UTF-16 positions", async () => {
    const input = await source("type.ts", 'const emoji = "😀"; const n: number = emoji;\n');
    const result = run(project, ["--error-format", "json", input]);
    assert.equal(result.status, 1);
    const [diagnostic, notImplemented, summary] = jsonLines(result.stderr).map(record);
    assert.ok(diagnostic !== undefined && notImplemented !== undefined && summary !== undefined);
    assert.equal(notImplemented["message"], "code generation is not implemented");
    assert.equal(diagnostic["$message_type"], "diagnostic");
    assert.equal(diagnostic["message"], "Type 'string' is not assignable to type 'number'.");
    assert.deepEqual(diagnostic["code"], { code: "TS2322", explanation: null });
    assert.equal(diagnostic["level"], "warning");
    assert.equal(diagnostic["negative"], null);
    assert.deepEqual(diagnostic["children"], []);
    const spans = diagnostic["spans"];
    assert.ok(Array.isArray(spans) && spans.length === 1);
    assert.deepEqual(spans[0], {
      file_name: input,
      byte_start: 28,
      byte_end: 29,
      line_start: 1,
      line_end: 1,
      column_start: 26,
      column_end: 27,
      is_primary: true,
      text: [{ text: 'const emoji = "😀"; const n: number = emoji;', highlight_start: 26, highlight_end: 27 }],
      label: null,
      suggested_replacement: null,
      suggestion_applicability: null,
      expansion: null,
      range: { start: { line: 0, character: 26 }, end: { line: 0, character: 27 } },
    });
    assert.match(String(diagnostic["rendered"]), /^warning\[TS2322\]: Type 'string'/);
    assert.equal(summary["message"], "aborting due to 1 previous error; 1 warning emitted");
  });

  test("human format looks like rustc", async () => {
    const input = await source("human.ts", "const n: number = 'no';\n");
    const result = run(project, [input]);
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /^warning\[TS2322\]: Type 'string' is not assignable to type 'number'\.\n --> src\/human\.ts:1:7\n  \|\n1 \| const n: number = 'no';\n  \|       \^\n\nerror: code generation is not implemented\n\nerror: aborting due to 1 previous error; 1 warning emitted\n$/,
    );
  });

  test("noEmitOnError makes type errors fatal", async () => {
    const strict = await mkdtemp(join(tmpdir(), "tsnc-fatal-"));
    try {
      await writeFile(
        join(strict, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { target: "es2025", module: "nodenext", strict: true, noEmitOnError: true } }),
      );
      await writeFile(join(strict, "a.ts"), "export const n: number = 'no';\n");
      const result = run(strict, ["a.ts", "--error-format=json"]);
      assert.equal(result.status, 1);
      const [diagnostic, summary, more] = jsonLines(result.stderr).map(record);
      assert.ok(diagnostic !== undefined && summary !== undefined);
      assert.equal(diagnostic["level"], "error");
      assert.equal(diagnostic["negative"], null);
      assert.equal(summary["message"], "aborting due to 1 previous error");
      assert.equal(more, undefined);
    } finally {
      await rm(strict, { recursive: true, force: true });
    }
  });

  test("checker errors that are JS early errors are fatal and carry their negative-test info", async () => {
    const cases: readonly (readonly [number, string])[] = [
      [1014, "function f(...a, b) {}"],
      [1054, "const o = { get a(x: number) { return x; } };"],
      [1101, "with ({}) {}"],
      [1102, "function f() { 'use strict'; delete f; }"],
      [1107, "continue;"],
      [1155, "const x;"],
      [1163, "function f() { yield 1; }"],
      [1190, "for (const x = 1 of []) {}"],
      [1214, "let let = 1;"],
      [1215, "var eval = 1;"],
      [1308, "function g() { await 1; }"],
      [1359, "async function h() { var await; }"],
      [1103, "for await (const x of []) {}"],
      [1113, "switch (0) { default: default: }"],
      [1114, "a: a: ;"],
      [1186, "const [...a = 1] = [];"],
      [1347, "function f(a = 1) { 'use strict'; }"],
      [17012, "new.foo;"],
      [18011, "class C { #x = 1; m() { delete this.#x; } }"],
      [18016, "this.#y;"],
      [2357, "1++;"],
      [2364, "1 = 2;"],
      [2462, "const [...a, b] = [];"],
      [2487, "for (1 of []) {}"],
      [2815, "class C { x = arguments; }"],
      [2392, "class C { constructor() {} constructor() {} }"],
      [2492, "try {} catch (e) { let e = 1; }"],
      [2660, "function f() { super.x; }"],
    ];
    const topLevel: readonly (readonly [number, string])[] = [
      [1104, "continue;"],
      [1105, "break;"],
      [1116, "l: while (true) { break nolabel; }"],
      [1108, "return 1;"],
    ];
    const input = await source(
      "early.ts",
      `export {};\n${topLevel.map(([, code]) => code).join("\n")}\n${cases.map(([, code], index) => `function case${index}() { ${code} }`).join("\n")}\n`,
    );
    const result = run(project, [input, "--error-format=json"]);
    assert.equal(result.status, 1);
    const diagnostics = jsonLines(result.stderr).map(record);
    for (const [code] of [...topLevel, ...cases]) {
      const found = diagnostics.filter((diagnostic) => record(diagnostic["code"] ?? {})["code"] === `TS${code}`);
      assert.ok(found.length > 0, `TS${code} was not reported`);
      for (const diagnostic of found) {
        assert.equal(diagnostic["level"], "error", `TS${code}`);
        assert.deepEqual(diagnostic["negative"], { phase: "parse", type: "SyntaxError" }, `TS${code}`);
      }
    }
    assert.equal(diagnostics.some((diagnostic) => diagnostic["message"] === "code generation is not implemented"), false);
  });

  test("a syntax error is a parse-phase SyntaxError", async () => {
    const input = await source("syntax.ts", "let = = 1;\n");
    const result = run(project, [input, "--error-format=json"]);
    assert.equal(result.status, 1);
    const [diagnostic] = jsonLines(result.stderr).map(record);
    assert.ok(diagnostic !== undefined);
    assert.equal(diagnostic["level"], "error");
    assert.deepEqual(diagnostic["negative"], { phase: "parse", type: "SyntaxError" });
    assert.match(String(record(Array.isArray(diagnostic["code"]) ? {} : diagnostic["code"])["code"]), /^TS1\d+$/);
  });

  test("an unresolvable import is a resolution-phase SyntaxError", async () => {
    const input = await source("resolve.ts", 'import { x } from "./missing.js";\nexport const y = x;\n');
    const result = run(project, [input, "--error-format=json"]);
    const [diagnostic] = jsonLines(result.stderr).map(record);
    assert.ok(diagnostic !== undefined);
    assert.deepEqual(diagnostic["negative"], { phase: "resolution", type: "SyntaxError" });
  });

  test("a dynamic import of a missing module is not an early error", async () => {
    const input = await source("dynamic.ts", 'export const p = import("./missing.js");\n');
    const result = run(project, [input, "--error-format=json"]);
    const [diagnostic] = jsonLines(result.stderr).map(record);
    assert.ok(diagnostic !== undefined);
    assert.equal(record(diagnostic["code"])["code"], "TS2307");
    assert.equal(diagnostic["level"], "warning");
    assert.equal(diagnostic["negative"], null);
  });

  test("rustc-style flags are accepted", async () => {
    const input = await source("flags.ts", "export const a = 1;\n");
    const result = run(project, [
      input,
      "-o",
      "out",
      "--target=aarch64-apple-darwin",
      "--emit=llvm-ir,obj",
      "--crate-type=dylib",
      "-C",
      "opt-level=s",
      "-Cdebuginfo=2",
      "-C",
      "intl=off",
    ]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /code generation is not implemented/);
  });

  test("--print=file-names names the output as rustc does for the crate type and target", () => {
    const names = (args: readonly string[]) => {
      const result = run(project, ["src/ok.ts", "--print=file-names", ...args]);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim().split("\n");
    };
    assert.deepEqual(names(["--crate-type=dylib", "--crate-name", "x", "--target=aarch64-apple-darwin"]), ["libx.dylib"]);
    assert.deepEqual(names(["--crate-type=dylib", "--crate-name=x", "--target", "x86_64-unknown-linux-gnu"]), ["libx.so"]);
    assert.deepEqual(names(["--crate-type=dylib", "--crate-name", "x", "--target=x86_64-pc-windows-msvc"]), ["x.dll", "x.dll.lib"]);
    assert.deepEqual(names(["--crate-type=staticlib", "--crate-name", "x", "--target=aarch64-unknown-linux-musl"]), ["libx.a"]);
    assert.deepEqual(names(["--crate-type=staticlib", "--crate-name", "x", "--target=x86_64-pc-windows-msvc"]), ["x.lib"]);
    assert.deepEqual(names(["--target=x86_64-pc-windows-msvc"]), ["ok.exe"]);
    assert.deepEqual(names(["--target=aarch64-apple-darwin", "--out-dir", "out"]), ["ok"]);
  });

  test("--out-dir cannot be combined with -o, and unknown targets and print values are rejected", () => {
    for (const args of [
      ["src/ok.ts", "-o", "x", "--out-dir", "y"],
      ["src/ok.ts", "--print=cfg"],
      ["src/ok.ts", "--print=file-names", "--target=wasm32-unknown-unknown"],
    ]) {
      const result = run(project, args);
      assert.equal(result.status, 2, args.join(" "));
      assert.match(result.stderr, /^error: /, args.join(" "));
    }
  });

  test("a missing tsconfig.json is reported", async () => {
    const bare = await mkdtemp(join(tmpdir(), "tsnc-bare-"));
    try {
      await writeFile(join(bare, "a.ts"), "export {};\n");
      const result = run(bare, ["a.ts"]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /no tsconfig\.json found for a\.ts/);
    } finally {
      await rm(bare, { recursive: true, force: true });
    }
  });

  test("a malformed tsconfig.json is reported, not a crash", async () => {
    const broken = await mkdtemp(join(tmpdir(), "tsnc-broken-"));
    try {
      await writeFile(join(broken, "tsconfig.json"), '{ "compilerOptions": { "strict": tru');
      await writeFile(join(broken, "a.ts"), "export {};\n");
      const result = run(broken, ["a.ts", "--error-format=json"]);
      assert.equal(result.status, 1);
      const [diagnostic] = jsonLines(result.stderr).map(record);
      assert.ok(diagnostic !== undefined);
      assert.equal(diagnostic["level"], "error");
      assert.match(String(record(diagnostic["code"])["code"]), /^TS\d+$/);
      assert.match(String(record(diagnostic["spans"] instanceof Array ? diagnostic["spans"][0] : {})["file_name"]), /tsconfig\.json$/);
    } finally {
      await rm(broken, { recursive: true, force: true });
    }
  });

  test("argument errors exit with status 2", () => {
    for (const args of [
      [],
      ["a.ts", "b.ts"],
      ["a.ts", "--nope"],
      ["a.ts", "--emit=exe"],
      ["a.ts", "--crate-type=cdylib"],
      ["a.ts", "-C", "opt-level=9"],
      ["a.ts", "-C", "lto=on"],
      ["a.ts", "--error-format=xml"],
      ["a.ts", "-o"],
      ["a.ts", "-o", "x", "-o", "y"],
      ["a.ts", "--crate-type=bin", "--crate-type=dylib"],
    ]) {
      const result = run(project, args);
      assert.equal(result.status, 2, args.join(" "));
      assert.match(result.stderr, /^error: /, args.join(" "));
    }
  });

  test("help succeeds", () => {
    const result = run(project, ["--help"]);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Usage: tsnc/);
  });
});
