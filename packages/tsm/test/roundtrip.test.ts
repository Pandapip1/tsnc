import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Fields } from "../src/fields.js";
import { parseLockfile, serializeLockfile, type LockfileOptionalFields } from "../src/lockfile.js";
import { parseManifest, serializeManifest } from "../src/manifest.js";

const repoRoot = join(import.meta.dirname, "..", "..", "..", "..");
const fixtures = join(import.meta.dirname, "..", "..", "test", "fixtures");

const lockfileSources: readonly string[] = [
  join(repoRoot, "package-lock.json"),
  join(fixtures, "vite.package-lock.json"),
  join(fixtures, "eslint.package-lock.json"),
];

describe("package-lock.json v3", () => {
  for (const path of lockfileSources) {
    test(`round-trips byte for byte: ${path.slice(repoRoot.length)}`, async () => {
      const text = await readFile(path, "utf8");
      const parsed = parseLockfile(text);
      assert.equal(parsed.kind, "ok");
      if (parsed.kind === "ok") assert.equal(serializeLockfile(parsed.value), text);
    });
  }

  test("a lockfile whose held keys have no positions does not type-check", () => {
    const unbuildable = () =>
      serializeLockfile({
        format: { indent: "  ", newline: "\n" },
        lockfile: {
          lockfileVersion: 3,
          packages: {},
          // @ts-expect-error Fields.empty() has no positions for lockfileVersion and packages
          rest: Fields.empty<LockfileOptionalFields>(),
        },
      });
    assert.equal(typeof unbuildable, "function");
  });

  test("other lockfile versions are a typed error", () => {
    for (const version of ["1", "2", "4"]) {
      const result = parseLockfile(`{ "lockfileVersion": ${version}, "packages": {} }`);
      assert.deepEqual(result.kind === "err" ? result.error.kind : "ok", "unsupported-lockfile-version");
    }
    const missing = parseLockfile('{ "packages": {} }');
    assert.deepEqual(missing.kind === "err" ? missing.error.kind : "ok", "missing-lockfile-version");
  });

  test("invalid JSON and wrong shapes are typed errors", () => {
    const syntax = parseLockfile("{");
    assert.deepEqual(syntax.kind === "err" ? syntax.error.kind : "ok", "syntax");
    const flag = parseLockfile('{ "lockfileVersion": 3, "packages": { "node_modules/a": { "dev": "yes" } } }');
    assert.deepEqual(flag, {
      kind: "err",
      error: { kind: "invalid-package", path: "node_modules/a", field: "dev" },
    });
  });
});

describe("package.json", () => {
  test("this repo's manifests round-trip byte for byte", async () => {
    for (const path of [
      join(repoRoot, "package.json"),
      join(repoRoot, "packages", "tsm", "package.json"),
      join(repoRoot, "packages", "tsnc", "package.json"),
    ]) {
      const text = await readFile(path, "utf8");
      const parsed = parseManifest(text);
      assert.equal(parsed.kind, "ok", path);
      if (parsed.kind === "ok") assert.equal(serializeManifest(parsed.value), text, path);
    }
  });

  test("indentation, line endings, field order and unknown fields are preserved", () => {
    for (const newline of ["\n", "\r\n"]) {
      const text =
        [
          "{",
          '    "zeta": [1, 2],',
          '    "name": "x",',
          '    "tsm": {',
          '        "future": true',
          "    },",
          '    "exports": {',
          '        ".": {',
          '            "import": "./a.js",',
          '            "default": [',
          '                "./b.js",',
          "                null",
          "            ]",
          "        }",
          "    },",
          '    "version": "1.0.0"',
          "}",
        ]
          .join(newline)
          .replace(/\[1, 2\]/, "[" + newline + "        1," + newline + "        2" + newline + "    ]") + newline;
      const parsed = parseManifest(text);
      assert.equal(parsed.kind, "ok");
      if (parsed.kind === "ok") {
        assert.equal(serializeManifest(parsed.value), text);
        assert.equal(parsed.value.manifest.get("tsm")?.extra("future"), true);
        assert.equal(parsed.value.manifest.get("name"), "x");
      }
    }
  });

  test("the tsm field round-trips with its profiles and unknown keys", () => {
    const text = JSON.stringify(
      {
        name: "x",
        tsm: {
          later: [1],
          profile: { dev: { "opt-level": "z", debug: 2, other: null }, fast: { inherits: "release", intl: false } },
        },
      },
      null,
      2,
    );
    const parsed = parseManifest(`${text}\n`);
    assert.equal(parsed.kind, "ok");
    if (parsed.kind === "ok") assert.equal(serializeManifest(parsed.value), `${text}\n`);
  });

  test("every form npm accepts for workspaces and license is accepted", () => {
    const accepted = [
      '{ "workspaces": ["a", "b"] }',
      '{ "workspaces": { "packages": ["a"], "nohoist": ["**/x"] } }',
      '{ "workspaces": {} }',
      '{ "workspaces": { "packages": ["a"], "other": 1 } }',
      '{ "license": { "type": "MIT", "other": [1] } }',
      '{ "license": "MIT" }',
      '{ "license": { "type": "MIT", "url": "https://example.com" } }',
      '{ "license": [{ "type": "MIT" }, { "type": "Apache-2.0", "url": "https://example.com" }] }',
      '{ "bin": "./a.js" }',
      '{ "bin": { "a": "./a.js" } }',
      '{ "exports": "./a.js" }',
      '{ "exports": null }',
      '{ "exports": { ".": ["./a.js", null], "./b": { "import": "./b.js" } } }',
    ];
    for (const text of accepted) assert.equal(parseManifest(text).kind, "ok", text);
  });

  test("every known field has a typed error for the wrong shape", () => {
    const bad: readonly (readonly [string, string])[] = [
      ["name", "1"],
      ["version", "[]"],
      ["private", '"yes"'],
      ["description", "null"],
      ["main", "{}"],
      ["exports", "1"],
      ["bin", "[]"],
      ["scripts", '{ "a": 1 }'],
      ["dependencies", '["a"]'],
      ["devDependencies", "1"],
      ["peerDependencies", "true"],
      ["optionalDependencies", "null"],
      ["workspaces", '"a"'],
      ["workspaces", '{ "packages": "a" }'],
      ["type", '"esm"'],
      ["engines", "[]"],
      ["files", "[1]"],
      ["license", "1"],
      ["license", '{ "url": "x" }'],
    ];
    for (const [field, value] of bad) {
      const result = parseManifest(`{ "${field}": ${value} }`);
      assert.deepEqual(result, { kind: "err", error: { kind: "invalid-field", field } }, `${field}: ${value}`);
    }
    assert.deepEqual(parseManifest("[]"), { kind: "err", error: { kind: "not-an-object" } });
    const syntax = parseManifest("{ nope");
    assert.equal(syntax.kind === "err" ? syntax.error.kind : "ok", "syntax");
  });
});
