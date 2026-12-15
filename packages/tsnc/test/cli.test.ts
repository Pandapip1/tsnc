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

  const clauseOf = (diagnostic: Record<string, unknown>): string | null => {
    const children = diagnostic["children"];
    if (!Array.isArray(children)) return null;
    const notes = children.map(record).map((child) => String(child["message"]));
    const link = notes.find((message) => message.startsWith("ECMA-262 "));
    return link === undefined ? null : (/#([A-Za-z0-9-]+)$/.exec(link)?.[1] ?? null);
  };

  const earlyErrorsByLine = (stderr: string): ReadonlyMap<number, readonly string[]> => {
    const byLine = new Map<number, string[]>();
    for (const diagnostic of jsonLines(stderr).map(record)) {
      const clause = clauseOf(diagnostic);
      const spans = diagnostic["spans"];
      if (clause === null || !Array.isArray(spans) || spans.length === 0) continue;
      assert.equal(diagnostic["level"], "error");
      assert.equal(diagnostic["code"], null);
      assert.deepEqual(diagnostic["negative"], { phase: "parse", type: "SyntaxError" });
      const line = Number(record(spans[0])["line_start"]);
      byLine.set(line, [...(byLine.get(line) ?? []), clause]);
    }
    return byLine;
  };

  const expectAccepted = (result: { readonly status: number | null; readonly stderr: string }): void => {
    const errors = jsonLines(result.stderr)
      .map(record)
      .filter((diagnostic) => diagnostic["level"] === "error")
      .map((diagnostic) => String(diagnostic["message"]));
    assert.deepEqual(errors.slice(0, 1), ["code generation is not implemented"]);
    assert.equal(errors.length, 2);
    assert.match(errors[1] ?? "", /^aborting due to 1 previous error/);
    assert.equal(result.status, 1);
  };

  const ownProject = async (name: string, text: string): Promise<{ readonly cwd: string; readonly input: string }> => {
    const cwd = join(project, name.replace(/\.ts$/, ""));
    await mkdir(join(cwd, "src"), { recursive: true });
    await writeFile(join(cwd, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "es2025", module: "preserve", strict: true } }));
    const input = join("src", name);
    await writeFile(join(cwd, input), text);
    return { cwd, input };
  };

  const expectRules = async (name: string, header: string, cases: readonly (readonly [string, string])[]): Promise<void> => {
    const { cwd, input } = await ownProject(name, `${header}${cases.map(([, code]) => code).join("\n")}\n`);
    const result = run(cwd, [input, "--error-format=json"]);
    assert.equal(result.status, 1);
    const byLine = earlyErrorsByLine(result.stderr);
    const offset = header.split("\n").length;
    cases.forEach(([clause, code], index) => {
      assert.ok((byLine.get(offset + index) ?? []).includes(clause), `${clause} was not reported for: ${code}`);
    });
    assert.equal(jsonLines(result.stderr).map(record).some((diagnostic) => diagnostic["message"] === "code generation is not implemented"), false);
  };

  test("the early-error pass reports one rule of each family in module code, citing its clause", async () => {
    await expectRules("early-module.ts", "export {};\n", [
      ["sec-block-static-semantics-early-errors", "function c0() { { let a; let a; } }"],
      ["sec-let-and-const-declarations-static-semantics-early-errors", "function c1() { const x; }"],
      ["sec-for-statement-static-semantics-early-errors", "function c2() { for (let i = 0; ;) { var i; } }"],
      ["sec-for-in-and-for-of-statements-static-semantics-early-errors", "function c3() { for (let x of []) { var x; } }"],
      ["sec-continue-statement-static-semantics-early-errors", "function c4() { continue; }"],
      ["sec-break-statement-static-semantics-early-errors", "function c5() { break; }"],
      ["sec-switch-statement-static-semantics-early-errors", "function c6() { switch (0) { case 1: let a; case 2: let a; } }"],
      ["sec-labelled-statements-static-semantics-early-errors", "function c7() { L: function f() {} }"],
      ["sec-try-statement-static-semantics-early-errors", "function c8() { try {} catch (e) { let e; } }"],
      ["sec-parameter-lists-static-semantics-early-errors", "function c9(a: number, a: number) {}"],
      ["sec-function-definitions-static-semantics-early-errors", 'function c10(a = 1) { "use strict"; }'],
      ["sec-arrow-function-definitions-static-semantics-early-errors", 'const c11 = (a = 1) => { "use strict"; };'],
      ["sec-method-definitions-static-semantics-early-errors", "const c12 = { m(a: number) { let a; } };"],
      ["sec-generator-function-definitions-static-semantics-early-errors", "function* c13(x = yield) {}"],
      ["sec-async-function-definitions-static-semantics-early-errors", "async function c14(x = await 1) {}"],
      ["sec-class-definitions-static-semantics-early-errors", "class C15 { constructor() {} constructor() {} }"],
      ["sec-delete-operator-static-semantics-early-errors", "function c16() { delete c16; }"],
      ["sec-update-expressions-static-semantics-early-errors", "function c17() { 1++; }"],
      ["sec-assignment-operators-static-semantics-early-errors", "function c18() { 1 = 2; }"],
      ["sec-destructuring-assignment-static-semantics-early-errors", "function c19() { let a, b; [...a, b] = []; }"],
      ["sec-object-initializer-static-semantics-early-errors", "function c20() { return { __proto__: 1, __proto__: 2 }; }"],
      ["sec-identifiers-static-semantics-early-errors", "function c21() { let package = 1; }"],
      ["sec-left-hand-side-expressions-static-semantics-early-errors", "function c22(a: any) { return a?.b`c`; }"],
      ["sec-primary-expression-regular-expression-literals-static-semantics-early-errors", "function c23() { return /a/gg; }"],
      ["sec-static-semantics-containsduplicatelabels", "function c24() { a: a: ; }"],
      ["sec-static-semantics-containsundefinedbreaktarget", "function c25() { x: while (true) { break y; } }"],
      ["sec-static-semantics-containsundefinedcontinuetarget", "function c26() { while (true) { x: { continue x; } } }"],
      ["sec-with-statement-static-semantics-early-errors", "function c27() { with ({}) {} }"],
      ["sec-if-statement-static-semantics-early-errors", "function c28() { if (true) L: function f() {} }"],
      ["sec-while-statement-static-semantics-early-errors", "function c29() { while (true) L: function f() {} }"],
      ["sec-module-semantics-static-semantics-early-errors", "export { c0 as dup, c1 as dup };"],
      ["sec-exports-static-semantics-early-errors", "export { if };"],
      ["sec-imports-static-semantics-early-errors", 'import { m1, m1 } from "./early-module.js";'],
    ]);
  });

  test("the early-error pass reports the grammar and class rules TypeScript's parser accepts", async () => {
    await expectRules("early-grammar.ts", "export {};\n", [
      ["sec-destructuring-binding-patterns", "function g0() { const [...a,] = []; }"],
      ["sec-ecmascript-language-statements-and-declarations", "function g1(x: any) { if (x) let y = 1; }"],
      ["sec-declarations-and-the-variable-statement", "function g2() { let [a]; }"],
      ["sec-do-while-statement-static-semantics-early-errors", "function g3() { do L: function f() {} while (false); }"],
      ["sec-initializers-in-forin-statement-heads", "function g4() { for (var a = 1 in {}); }"],
      ["sec-for-in-and-for-of-statements", "function g5() { for (let a, b of []); }"],
      ["sec-labelled-statements", "function g6() { L: function* g() {} }"],
      ["sec-switch-statement", "function g7() { switch (0) { default: default: } }"],
      ["sec-class-definitions-static-semantics-early-errors", "class G8 { static prototype() {} }"],
      ["sec-class-definitions-static-semantics-early-errors", "class G9 { #constructor = 1; }"],
      ["sec-class-definitions-static-semantics-early-errors", "class G10 { #a; #a; }"],
      ["sec-class-definitions-static-semantics-early-errors", "class G11 { static { arguments; } }"],
      ["sec-class-definitions-static-semantics-early-errors", "class G12 { static { await 0; } }"],
      ["sec-class-definitions-static-semantics-early-errors", "class G13 { m() { super(); } }"],
      ["sec-class-definitions-static-semantics-early-errors", "class G14 { x = arguments; }"],
      ["sec-object-initializer-static-semantics-early-errors", "function g15() { return ({ async x: 1 }); }"],
      ["sec-object-initializer-static-semantics-early-errors", "function g16() { return ({ a = 1 }); }"],
      ["sec-assignment-operators-static-semantics-early-errors", "function g17() { 1 ??= 2; }"],
      ["sec-binary-logical-operators", "function g18(a: any, b: any) { return a ?? b || 1; }"],
      ["sec-import-calls", "function g19() { return import(); }"],
      ["sec-import-calls", "function g20(a: any) { return import(...a); }"],
      ["sec-module-semantics-static-semantics-early-errors", "function g21() { return this.#x; }"],
      ["sec-meta-properties", "function g22() { return import.foo; }"],
      ["sec-async-arrow-function-definitions-static-semantics-early-errors", "const g23 = async (b = await 1) => b;"],
      ["sec-async-generator-function-definitions-static-semantics-early-errors", "async function* g24(x = await 1) {}"],
      ["sec-modules", "function g25() { export const z = 1; }"],
      ["sec-module-semantics-static-semantics-early-errors", 'export { g0 as "\\uD800" };'],
      ["sec-imports-static-semantics-early-errors", 'import g26 from "./early-grammar.js" with { type: "json", type: "json" };'],
      ["sec-switch-statement-static-semantics-early-errors", "function g27() { switch (0) { case 0: using x = null; } }"],
      ["sec-delete-operator-static-semantics-early-errors", "class G28 { #y = 1; m() { delete this.#y; } }"],
      ["sec-identifiers-static-semantics-early-errors", "function g29() { var yield; }"],
      ["sec-for-in-and-for-of-statements-static-semantics-early-errors", "function g30(a: any, b: any) { for ((a, b) of []); }"],
      ["sec-with-statement-static-semantics-early-errors", "enum G31 { A = (() => { with ({}) {} return 1; })() }"],
      ["sec-with-statement-static-semantics-early-errors", "namespace G32 { with ({}) {} }"],
    ]);
  });

  test("valid strict module code has no early errors", async () => {
    const { cwd, input } = await ownProject(
      "valid-strict.ts",
      [
        "export {};",
        "class Base { #x = 1; static #s = 2; get x() { return this.#x; } set x(v) { this.#x = v; } static { Base.#s += 1; } has(o: object) { return #x in o; } }",
        "class Derived extends Base { constructor() { super(); super.x; } *gen() { yield* [1]; } async am() { await 0; } static prototypeLike() {} }",
        "function f(a: number, b = a, ...rest: number[]) { var c = a; { let c = b; c; } return [c, rest, new.target]; }",
        "const o = { __proto__: null, m() { return super.toString; }, async *ag() { yield await 1; }, get [`k`]() { return 1; } };",
        "let p = 0, q = 0, s: any = {}; [p, q] = [q, p]; ({ a: p, ...s } = { a: 1 } as any);",
        "outer: for (const i of [1]) { inner: for (let j = 0; j < i; j++) { if (j) continue outer; break inner; } }",
        "switch (p) { case 0: { let z = 1; z; break; } default: }",
        "try { throw new Error(); } catch ({ message }) { message; } finally {}",
        "const r = /(?<year>\\d{4})-\\k<year>/u.test('') && /[\\p{L}--\\p{Lu}]/v.test('');",
        "const t = `a${p}b`; const tag = (s: TemplateStringsArray) => s; tag`\\unicode`;",
        "async function top() { for await (const x of [Promise.resolve(1)]) { x; } await using d = { async [Symbol.asyncDispose]() {} }; }",
        "label: { break label; }",
        "const n = p ?? (q || 1); p ||= 1; q &&= 2; o.x ??= 3;",
        "await import('./valid-strict.js');",
        "[f, o, r, t, top];",
      ].join("\n") + "\n",
    );
    const result = run(cwd, [input, "--error-format=json"]);
    const negatives = jsonLines(result.stderr).map(record).filter((diagnostic) => diagnostic["negative"] !== null);
    assert.deepEqual(negatives, []);
  });

  test("CommonJS code is checked as the body of Node's wrapper function (D174)", async () => {
    await expectRules("early-commonjs.cts", "", [
      ["sec-function-definitions-static-semantics-early-errors", "let require = 1;"],
      ["sec-left-hand-side-expressions-static-semantics-early-errors", "import.meta;"],
    ]);
    const { cwd, input } = await ownProject("valid-commonjs.cts", "if (module) return;\nconst target = new.target;\nconst args = arguments;\n");
    const result = run(cwd, [input, "--error-format=json"]);
    const negatives = jsonLines(result.stderr).map(record).filter((diagnostic) => diagnostic["negative"] !== null);
    assert.deepEqual(negatives, []);
  });

  test("the early-error pass checks regular expression patterns with the spec grammar, citing each rule's clause", async () => {
    await expectRules("early-regexp.ts", "export {};\n", [
      ["sec-patterns", "const r0 = /]/u;"],
      ["sec-regular-expressions-patterns", "const r1 = /a**/;"],
      ["sec-parsepattern", "const r2 = /a/uv;"],
      ["sec-patterns-static-semantics-early-errors", "const r3 = /a{2,1}/;"],
      ["sec-patterns-static-semantics-early-errors", "const r4 = /(?<a>x)(?<a>y)/;"],
      ["sec-patterns-static-semantics-early-errors", "const r5 = /(?<a>x)\\k<b>/;"],
      ["sec-patterns-static-semantics-early-errors", "const r6 = /(a)\\2/u;"],
      ["sec-patterns-static-semantics-early-errors", "const r7 = /(?i-i:a)/;"],
      ["sec-patterns-static-semantics-early-errors", "const r8 = /[z-a]/;"],
      ["sec-patterns-static-semantics-early-errors", "const r9 = /[\\d-z]/u;"],
      ["sec-patterns-static-semantics-early-errors", "const r10 = /(?<\\u0030>.)/;"],
      ["sec-patterns-static-semantics-early-errors", "const r11 = /\\p{Script=Foo}/u;"],
      ["sec-patterns-static-semantics-early-errors", "const r12 = /\\p{RGI_Emoji}/u;"],
      ["sec-patterns-static-semantics-early-errors", "const r13 = /[^\\q{ab}]/v;"],
      ["sec-patterns-static-semantics-early-errors", "const r14 = /[z-a]/v;"],
      ["sec-patterns-static-semantics-early-errors-annexb", "const r15 = /{1}/;"],
      ["sec-regular-expressions-patterns", "const r16 = /(?<a/;"],
    ]);
  });

  test("regular expression patterns valid under Annex B and the v flag are not early errors", async () => {
    const { cwd, input } = await ownProject(
      "regexp-valid.ts",
      [
        "export const patterns = [/a{/, /]/, /\\8/, /[\\d-a]/, /\\c/, /(?<a>x)|(?<a>y)/, /\\k/, /(?<𝒜>.)\\k<𝒜>/u,",
        "  /\\p{scx=Hira}\\p{Script_Extensions=Latn}/u, /[\\p{RGI_Emoji}--\\q{x}]/v, /[^\\q{a|b}]/v, /(?i-m:a)/];",
      ].join("\n") + "\n",
    );
    const result = run(cwd, [input, "--error-format=json"]);
    const early = jsonLines(result.stderr).map(record).filter((diagnostic) => clauseOf(diagnostic) !== null);
    assert.deepEqual(early, []);
  });

  test("a TypeScript diagnostic at an early error's span becomes a note under it (D132)", async () => {
    const { cwd, input } = await ownProject("nested.ts", "export {};\nfunction f(eval: number) { return eval; }\n");
    const result = run(cwd, [input, "--error-format=json"]);
    assert.equal(result.status, 1);
    const diagnostics = jsonLines(result.stderr).map(record);
    const early = diagnostics.find((diagnostic) => clauseOf(diagnostic) === "sec-identifiers-static-semantics-early-errors");
    assert.ok(early !== undefined);
    const children = early["children"];
    assert.ok(Array.isArray(children));
    const notes = children.map(record);
    assert.ok(notes.some((note) => record(note["code"] ?? {})["code"] === "TS1215" && note["level"] === "note"));
    assert.equal(diagnostics.some((diagnostic) => record(diagnostic["code"] ?? {})["code"] === "TS1215"), false);
    const human = run(cwd, [input]);
    assert.match(human.stderr, /^error: 'eval' cannot be bound in strict mode code\n/m);
    assert.match(human.stderr, /= note: ECMA-262 Identifiers: Early Errors: https:\/\/tc39\.es\/ecma262\/#sec-identifiers-static-semantics-early-errors\n/);
    assert.match(human.stderr, /= note\[TS1215\]: /);
  });

  const filesProject = async (
    name: string,
    files: Readonly<Record<string, string>>,
    packageType: "module" | "commonjs" | null,
  ): Promise<string> => {
    const cwd = join(project, name);
    await mkdir(cwd, { recursive: true });
    await writeFile(join(cwd, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "es2025", module: "preserve", allowJs: true } }));
    if (packageType !== null) await writeFile(join(cwd, "package.json"), JSON.stringify({ type: packageType }));
    await Promise.all(Object.entries(files).map(([file, text]) => writeFile(join(cwd, file), text)));
    return cwd;
  };

  const specDiagnostics = (stderr: string): readonly Record<string, unknown>[] =>
    jsonLines(stderr).map(record).filter((diagnostic) => clauseOf(diagnostic) !== null);

  test("linking errors follow ResolveExport and InitializeEnvironment, as resolution-phase SyntaxErrors", async () => {
    const cwd = await filesProject(
      "linking",
      {
        "a.ts": "export const x = 1;\n",
        "s1.ts": "export const z = 1;\n",
        "s2.ts": "export const z = 2;\n",
        "star.ts": 'export * from "./s1.js";\nexport * from "./s2.js";\n',
        "data.json": '{ "name": "tsnc" }\n',
        "main.ts": [
          'import { y } from "./a.js";',
          'import { z } from "./star.js";',
          'import "./a.js" with { other: "x" };',
          'import { name } from "./data.json" with { type: "json" };',
          'import data from "./data.json" with { type: "json" };',
          "export { y, z, name, data };",
        ].join("\n") + "\n",
      },
      null,
    );
    const found = specDiagnostics(run(cwd, ["main.ts", "--error-format=json"]).stderr);
    const byLine = new Map(found.map((diagnostic) => [Number(record((diagnostic["spans"] as unknown[])[0])["line_start"]), diagnostic]));
    for (const [line, clause] of [
      [1, "sec-source-text-module-record-initialize-environment"],
      [2, "sec-source-text-module-record-initialize-environment"],
      [3, "sec-InnerModuleLoading"],
      [4, "sec-source-text-module-record-initialize-environment"],
    ] as const) {
      const diagnostic = byLine.get(line);
      assert.ok(diagnostic !== undefined, `no linking error on line ${line}`);
      assert.equal(clauseOf(diagnostic), clause);
      assert.equal(diagnostic["level"], "error");
      assert.deepEqual(diagnostic["negative"], { phase: "resolution", type: "SyntaxError" });
    }
    assert.equal(byLine.has(5), false);
  });

  test("an early error in a module reached only through import() is a warning about the rejecting stub (D173)", async () => {
    const cwd = await filesProject("stub", { "main.ts": 'export {};\nawait import("./bad.js");\n', "bad.ts": "export {};\nwith ({}) {}\n" }, null);
    const [diagnostic, ...rest] = specDiagnostics(run(cwd, ["main.ts", "--error-format=json"]).stderr);
    assert.ok(diagnostic !== undefined);
    assert.equal(rest.length, 0);
    assert.equal(diagnostic["level"], "warning");
    assert.equal(diagnostic["negative"], null);
    const children = diagnostic["children"];
    assert.ok(Array.isArray(children));
    assert.ok(children.map(record).some((child) => String(child["message"]).includes("compiles to a stub whose import rejects")));
  });

  test("a JavaScript file's goal follows package.json type (D174)", async () => {
    const asModule = await filesProject("type-module", { "main.js": "import.meta;\n" }, "module");
    expectAccepted(run(asModule, ["main.js", "--error-format=json"]));
    const asCommonjs = await filesProject("type-commonjs", { "main.js": "import.meta;\n" }, "commonjs");
    const [diagnostic] = specDiagnostics(run(asCommonjs, ["main.js", "--error-format=json"]).stderr);
    assert.ok(diagnostic !== undefined);
    assert.equal(clauseOf(diagnostic), "sec-left-hand-side-expressions-static-semantics-early-errors");
  });

  test("without a package type, Node's syntax detection decides the goal (D174)", async () => {
    const detected: readonly (readonly [string, string])[] = [
      ["import-statement.js", 'import "./empty.js";\nwith ({}) {}\n'],
      ["export-statement.js", "export {};\nwith ({}) {}\n"],
      ["import-meta.js", "import.meta;\nwith ({}) {}\n"],
      ["top-level-await.js", "await 0;\nwith ({}) {}\n"],
      ["wrapper-redeclaration.js", "const require = 1;\nwith ({}) {}\n"],
    ];
    const cwd = await filesProject("detection", Object.fromEntries([...detected, ["empty.js", ""], ["commonjs.js", "with ({}) {}\nreturn;\n"]]), null);
    for (const [file] of detected) {
      const clauses = specDiagnostics(run(cwd, [file, "--error-format=json"]).stderr).map(clauseOf);
      assert.ok(clauses.includes("sec-with-statement-static-semantics-early-errors"), `${file} was not a module`);
    }
    expectAccepted(run(cwd, ["commonjs.js", "--error-format=json"]));
  });

  test("proposal syntax is rejected as not ECMA-262 (D145)", async () => {
    const cwd = await filesProject("proposal", { "a.ts": "export const x = 1;\n", "main.ts": 'import defer * as a from "./a.js";\nexport { a };\n' }, null);
    const clauses = specDiagnostics(run(cwd, ["main.ts", "--error-format=json"]).stderr).map(clauseOf);
    assert.ok(clauses.includes("sec-imports"));
  });

  test("Annex B sloppy-mode forms are not early errors", async () => {
    const sloppy = join(project, "sloppy");
    await mkdir(sloppy, { recursive: true });
    await writeFile(
      join(sloppy, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { target: "es2025", module: "preserve", allowJs: true } }),
    );
    await writeFile(
      join(sloppy, "annexb.js"),
      [
        "{ function f() {} function f() {} }",
        "if (true) function g() {}",
        "L: function h() {}",
        "try {} catch (e) { var e; }",
        'var s = "\\07" + 010;',
        "var o = { __proto__: null };",
        "({ __proto__: o.a, __proto__: o.b } = {});",
        "with (o) {}",
      ].join("\n") + "\n",
    );
    expectAccepted(run(sloppy, ["annexb.js", "--error-format=json"]));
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
