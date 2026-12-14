import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";

const root = join(import.meta.dirname, "..", "..", "..", "..");

const sourceFiles = async (): Promise<readonly string[]> => {
  const pass = (await readdir(join(root, "packages/tsnc/src/early-errors")))
    .filter((name) => name.endsWith(".ts"))
    .map((name) => `packages/tsnc/src/early-errors/${name}`);
  return [
    ...pass,
    "packages/tsnc/src/negative-codes.ts",
    "packages/tsnc/src/frontend.ts",
    "packages/tsnc/src/goal.ts",
    "packages/tsnc/src/linking.ts",
    "packages/tsnc/src/diagnostic.ts",
    "harness/test262/negative-gap.ts",
    "harness/test262/frontmatter.ts",
  ].sort();
};

test("the committed test262 negative-gap record was made from the current sources", async () => {
  const record: unknown = JSON.parse(await readFile(join(root, "harness/test262/negative-gap.json"), "utf8"));
  assert.ok(typeof record === "object" && record !== null && "sources" in record);
  const files = await sourceFiles();
  const hash = createHash("sha256");
  for (const file of files) hash.update(`${file}\0${await readFile(join(root, file), "utf8")}\0`);
  hash.update(`typescript:${ts.version}\0${await readFile(createRequire(import.meta.url).resolve("typescript"), "utf8")}`);
  assert.deepEqual(
    record.sources,
    { files, typescript: ts.version, sha256: hash.digest("hex") },
    "harness/test262/negative-gap.json is stale: rerun node harness/test262/negative-gap.ts --update",
  );
});
