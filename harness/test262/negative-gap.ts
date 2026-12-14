import { readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import { fromFrontend } from '../../packages/tsnc/dist/src/diagnostic.js';
import { ambiguousCodes as ambiguousCodeNumbers, negativeCodes } from '../../packages/tsnc/dist/src/negative-codes.js';
import { createFrontend } from '../../packages/tsnc/dist/src/frontend.js';
import { modesOf, parseFrontmatter } from './frontmatter.ts';

type Phase = "parse" | "resolution";
type Variant = "sloppy" | "strict" | "module";

type NegativeTest = {
  readonly path: string;
  readonly phase: Phase;
  readonly variants: readonly Variant[];
};

type Gap = { readonly test: string; readonly variant: Variant; readonly codes: readonly string[] };

type InvalidMetadata = { readonly test: string; readonly message: string };

type Ambiguous = { readonly test: string; readonly variant: Variant; readonly codes: readonly string[] };

type FalsePositive = { readonly test: string; readonly variant: Variant; readonly fatalCodes: readonly string[] };

type Unowned = { readonly test: string; readonly variant: Variant; readonly codes: readonly string[] };

type GapRecord = {
  readonly tests: number;
  readonly variants: number;
  readonly rejected: number;
  readonly gaps: readonly Gap[];
  readonly invalidMetadata: readonly InvalidMetadata[];
  readonly unownedTableCodes: readonly Unowned[];
  readonly positives: {
    readonly directories: readonly string[];
    readonly variants: number;
    readonly falsePositives: readonly FalsePositive[];
    readonly ambiguousCodes: readonly Ambiguous[];
  };
};

const ambiguousCodes: readonly string[] = [...ambiguousCodeNumbers].map((code) => `TS${code}`);

const positiveDirectories: readonly string[] = [
  "language/literals/regexp",
  "built-ins/RegExp/named-groups",
  "built-ins/RegExp/unicodeSets",
  "built-ins/RegExp/property-escapes/generated",
  "language/expressions/assignment",
  "language/expressions/assignmenttargettype",
  "language/statements/for-in",
  "language/statements/for-of",
  "language/statements/labeled",
  "language/statements/class/elements",
  "language/expressions/class/elements",
  "language/expressions/super",
  "language/expressions/dynamic-import",
  "language/global-code",
  "language/function-code",
  "language/statements/variable",
  "language/statements/function",
  "annexB/language/global-code",
  "annexB/language/function-code",
];

type Variants = { readonly tag: 'ok'; readonly variants: readonly Variant[] } | { readonly tag: 'invalid-metadata'; readonly message: string };

const variantsOf = (source: string): Variants => {
  const parsed = parseFrontmatter(source);
  if (parsed.tag === 'invalid') return { tag: 'invalid-metadata', message: parsed.message };
  const modes = modesOf(parsed.meta.flags);
  if (modes.tag === 'invalid') return { tag: 'invalid-metadata', message: modes.message };
  return { tag: 'ok', variants: modes.modes.map((mode) => (mode === 'raw' ? 'sloppy' : mode)) };
};

const phaseOf = (source: string): Phase | 'none' | 'other' => {
  const parsed = parseFrontmatter(source);
  if (parsed.tag === 'invalid') return 'other';
  if (parsed.meta.negative.tag === 'none') return 'none';
  const phase = parsed.meta.negative.phase;
  return phase === 'parse' || phase === 'resolution' ? phase : 'other';
};

const walk = async (dir: string): Promise<readonly string[]> => {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : Promise.resolve([join(dir, entry.name)]))),
  );
  return nested.flat();
};

const invalidMetadata: InvalidMetadata[] = [];
let suiteRoot = "";

const testsIn = async (root: string, negative: boolean): Promise<readonly NegativeTest[]> => {
  const files = (await walk(root)).filter((file) => file.endsWith('.js') && !file.endsWith('_FIXTURE.js'));
  const found: NegativeTest[] = [];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    const phase = phaseOf(source);
    const variants = variantsOf(source);
    if (variants.tag === 'invalid-metadata') {
      invalidMetadata.push({ test: relative(suiteRoot, file), message: variants.message });
      continue;
    }
    if (negative && (phase === 'parse' || phase === 'resolution')) found.push({ path: file, phase, variants: variants.variants });
    if (!negative && phase === 'none') found.push({ path: file, phase: 'parse', variants: variants.variants });
  }
  return found.sort((a, b) => a.path.localeCompare(b.path));
};

const optionsFor = (variant: Variant): ts.CompilerOptions => ({
  target: ts.ScriptTarget.ES2025,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  moduleDetection: variant === "module" ? ts.ModuleDetectionKind.Force : ts.ModuleDetectionKind.Legacy,
  allowJs: true,
  checkJs: false,
  noLib: true,
  types: [],
  noEmit: true,
  strict: false,
  alwaysStrict: false,
  ignoreDeprecations: "6.0",
});

const hostFor = (virtualPath: string, text: string, options: ts.CompilerOptions): ts.CompilerHost => {
  const base = ts.createCompilerHost(options, true);
  return {
    ...base,
    fileExists: (file) => file === virtualPath || base.fileExists(file),
    readFile: (file) => (file === virtualPath ? text : base.readFile(file)),
    getSourceFile: (file, languageVersion, onError, shouldCreate) =>
      file === virtualPath
        ? ts.createSourceFile(file, text, languageVersion, true)
        : base.getSourceFile(file, languageVersion, onError, shouldCreate),
  };
};

type Outcome = {
  readonly rejected: boolean;
  readonly codes: readonly string[];
  readonly fatalCodes: readonly string[];
  readonly unowned: readonly string[];
};

const codesFor = async (
  test: NegativeTest,
  variant: Variant,
  read: (path: string) => Promise<string>,
): Promise<Outcome> => {
  const source = await read(test.path);
  const text = variant === "strict" ? `"use strict";\n${source}` : source;
  const virtualPath = join(dirname(test.path), `${basename(test.path, ".js")}.tsnc-negative.ts`);
  const options = optionsFor(variant);
  const result = createFrontend({
    rootNames: [virtualPath],
    options,
    configDiagnostics: [],
    host: hostFor(virtualPath, text, options),
  });
  if (result.kind === "program") return { rejected: false, codes: [], fatalCodes: [], unowned: [] };
  const named = result.diagnostics.map((phased) => ({
    diagnostic: fromFrontend(phased, { noEmitOnError: false }),
    name: phased.phase === "early" ? `ES:${phased.error.clause.id}` : `TS${phased.diagnostic.code}`,
  }));
  const codesOf = (list: typeof named): readonly string[] => [...new Set(list.map((entry) => entry.name))].sort();
  const fatal = named.filter((entry) => entry.diagnostic.level === "error");
  const unowned = result.diagnostics.flatMap((phased) =>
    phased.phase !== "early" && phased.phase !== "syntactic" && phased.phase !== "config" && negativeCodes.get(phased.diagnostic.code)?.phase === "parse"
      ? [`TS${phased.diagnostic.code}`]
      : [],
  );
  return { rejected: fatal.length > 0, codes: codesOf(named), fatalCodes: codesOf(fatal), unowned: [...new Set(unowned)].sort() };
};

const control: NegativeTest = { path: join(tmpdir(), "negative-gap-control.js"), phase: "parse", variants: ["sloppy"] };

const run = async (suite: string): Promise<GapRecord> => {
  suiteRoot = suite;
  const baseline = await codesFor(control, "sloppy", () => Promise.resolve("var a = 1;\n"));
  if (baseline.rejected) throw new Error(`the control program was rejected: ${baseline.codes.join(", ")}`);
  const read = (path: string): Promise<string> => readFile(path, "utf8");
  const tests = await testsIn(join(suite, "test"), true);
  const gaps: Gap[] = [];
  const unownedTableCodes: Unowned[] = [];
  let variants = 0;
  for (const test of tests) {
    for (const variant of test.variants) {
      variants += 1;
      const outcome = await codesFor(test, variant, read);
      if (!outcome.rejected) gaps.push({ test: relative(suite, test.path), variant, codes: outcome.codes });
      if (outcome.unowned.length > 0) unownedTableCodes.push({ test: relative(suite, test.path), variant, codes: outcome.unowned });
    }
  }
  const falsePositives: FalsePositive[] = [];
  const ambiguous: Ambiguous[] = [];
  let positiveVariants = 0;
  for (const directory of positiveDirectories) {
    for (const test of await testsIn(join(suite, "test", directory), false)) {
      for (const variant of test.variants) {
        positiveVariants += 1;
        const outcome = await codesFor(test, variant, read);
        if (outcome.unowned.length > 0) unownedTableCodes.push({ test: relative(suite, test.path), variant, codes: outcome.unowned });
        if (outcome.rejected) {
          falsePositives.push({ test: relative(suite, test.path), variant, fatalCodes: outcome.fatalCodes });
        }
        const hits = outcome.codes.filter((code) => ambiguousCodes.includes(code));
        if (hits.length > 0) ambiguous.push({ test: relative(suite, test.path), variant, codes: hits });
      }
    }
  }
  return {
    tests: tests.length,
    variants,
    rejected: variants - gaps.length,
    gaps,
    unownedTableCodes,
    invalidMetadata: [...new Map(invalidMetadata.map((entry) => [entry.test, entry])).values()].sort((a, b) => a.test.localeCompare(b.test)),
    positives: { directories: positiveDirectories, variants: positiveVariants, falsePositives, ambiguousCodes: ambiguous },
  };
};

const { values } = parseArgs({
  options: { suite: { type: "string" }, record: { type: "string" }, update: { type: "boolean" } },
});

const suite = resolve(values.suite ?? join(import.meta.dirname, "suite"));
const recordPath = resolve(values.record ?? join(import.meta.dirname, "negative-gap.json"));

const current = await run(suite);

if (current.unownedTableCodes.length > 0) {
  process.stderr.write(`negative-gap: ${current.unownedTableCodes.length} variants report a table code with no tsnc early error at its span (D132)\n`);
  process.exitCode = 1;
}

const text = `${JSON.stringify(current, null, 2)}\n`;
if (values.update === true) {
  await writeFile(recordPath, text);
  process.stdout.write(`recorded ${current.gaps.length} gaps in ${recordPath}\n`);
} else {
  const recorded = await readFile(recordPath, "utf8");
  if (recorded === text) {
    process.stdout.write(`negative-gap: ${current.rejected}/${current.variants} negative variants rejected, ${current.gaps.length} gaps and ${current.positives.falsePositives.length} false positives, unchanged\n`);
  } else {
    process.stderr.write(`negative-gap: result differs from ${recordPath}; rerun with --update after checking the difference\n`);
    process.stderr.write(`negative-gap: ${current.rejected}/${current.variants} rejected, ${current.gaps.length} gaps\n`);
    process.exitCode = 1;
  }
}
