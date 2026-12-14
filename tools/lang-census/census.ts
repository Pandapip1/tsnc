import { readFileSync, readdirSync, existsSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

type Group = { readonly name: string; readonly selfHost: boolean; readonly files: readonly string[]; readonly note: string };

type Counts = Map<string, number>;

type GroupResult = {
  readonly group: Group;
  readonly syntax: Counts;
  readonly erased: Counts;
  readonly features: Counts;
  readonly builtins: Counts;
  readonly nodeApis: Counts;
  readonly races: RaceCounts;
};

type RaceCounts = {
  asyncFunctions: number;
  awaits: number;
  asyncWithSharedWrites: number;
  sharedWrites: number;
  concurrentCombinators: number;
};

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const requireFromRepo = createRequire(join(repo, "package.json"));

const walk = (dir: string, accept: (path: string) => boolean, skip: (path: string) => boolean): string[] => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      if (skip(path)) return [];
      return statSync(path).isDirectory() ? walk(path, accept, skip) : accept(path) ? [path] : [];
    });
};

const tsSource = (path: string): boolean => /\.(c|m)?ts$/.test(path) && !path.endsWith(".d.ts");
const jsSource = (path: string): boolean => /\.(c|m)?js$/.test(path);
const skipCommon = (path: string): boolean => /[\\/](node_modules|dist|test|tests|\.git)$/.test(path);

const packageDir = (name: string, from: string): string | null => {
  const req = createRequire(join(from, "package.json"));
  try {
    return dirname(req.resolve(`${name}/package.json`));
  } catch {
    const paths = req.resolve.paths(name) ?? [];
    const found = paths.map((p) => join(p, name)).find((p) => existsSync(join(p, "package.json")));
    return found ?? null;
  }
};

const runtimeDeps = (root: string): string[] => {
  const seen = new Set<string>();
  const queue: string[] = [root];
  while (queue.length > 0) {
    const dir = queue.shift()!;
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
    for (const name of Object.keys(manifest.dependencies ?? {}).sort()) {
      const found = packageDir(name, dir);
      if (found === null || seen.has(found) || found.startsWith(join(repo, "packages"))) continue;
      seen.add(found);
      queue.push(found);
    }
  }
  return [...seen].sort();
};

const depFiles = (root: string): string[] =>
  runtimeDeps(root).flatMap((dir) => walk(dir, jsSource, (p) => /[\\/](node_modules|test|tests|\.git|man|docs?|browser)$/.test(p) || /\.min\.js$/.test(p)));

const typescriptLib = (): string => join(dirname(requireFromRepo.resolve("typescript/package.json")), "lib", "typescript.js");

const groups = (): Group[] => {
  const tsnc = join(repo, "packages", "tsnc");
  const tsm = join(repo, "packages", "tsm");
  const runtime = join(repo, "packages", "runtime");
  const harness = join(repo, "harness");
  return [
    { name: "compiler", selfHost: true, files: walk(join(tsnc, "src"), tsSource, skipCommon), note: "packages/tsnc/src" },
    { name: "tsm", selfHost: true, files: walk(join(tsm, "src"), tsSource, skipCommon), note: "packages/tsm/src" },
    { name: "tsm npm dependencies", selfHost: true, files: depFiles(tsm), note: "runtime dependencies of packages/tsm, transitively" },
    { name: "runtime", selfHost: true, files: walk(join(runtime, "src"), tsSource, skipCommon), note: "packages/runtime/src" },
    { name: "typescript", selfHost: true, files: [typescriptLib()], note: "typescript 6.0.3 lib/typescript.js, what tsnc runs (D43)" },
    {
      name: "harness",
      selfHost: false,
      files: [
        ...walk(harness, tsSource, (p) => skipCommon(p) || /[\\/](suite|seed)$/.test(p)),
        ...depFiles(harness),
      ],
      note: "harness/ and its npm dependencies; runs under Node, not part of the self-host set",
    },
  ];
};

const bump = (m: Counts, key: string, by = 1): void => {
  m.set(key, (m.get(key) ?? 0) + by);
};

const isTypeContext = (node: ts.Node): boolean =>
  ts.isTypeNode(node) ||
  ts.isInterfaceDeclaration(node) ||
  ts.isTypeAliasDeclaration(node) ||
  (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword) ||
  (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly === true) ||
  (ts.isExportDeclaration(node) && node.isTypeOnly) ||
  ts.isTypeParameterDeclaration(node) ||
  (ts.isModuleDeclaration(node) && (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Ambient) !== 0);

const functionLike = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isGetAccessorDeclaration(node) ||
  ts.isSetAccessorDeclaration(node) ||
  ts.isConstructorDeclaration(node);

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === kind);

const features = (node: ts.Node, out: Counts): void => {
  if (functionLike(node)) {
    const isAsync = hasModifier(node, ts.SyntaxKind.AsyncKeyword);
    const isGen = node.asteriskToken !== undefined;
    if (isAsync && isGen) bump(out, "async generator function");
    else if (isAsync) bump(out, "async function");
    else if (isGen) bump(out, "generator function");
    if (ts.isGetAccessorDeclaration(node)) bump(out, "getter");
    if (ts.isSetAccessorDeclaration(node)) bump(out, "setter");
  }
  if (ts.isYieldExpression(node)) bump(out, node.asteriskToken ? "yield*" : "yield");
  if (ts.isAwaitExpression(node)) bump(out, "await");
  if (ts.isForOfStatement(node) && node.awaitModifier !== undefined) bump(out, "for await");
  if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node)) && node.questionDotToken !== undefined)
    bump(out, "optional chain");
  if (ts.isPrivateIdentifier(node)) bump(out, "private name");
  if (ts.isPropertyDeclaration(node) && ts.isClassLike(node.parent)) bump(out, "class field");
  if (ts.isClassStaticBlockDeclaration(node)) bump(out, "class static block");
  if (ts.isBinaryExpression(node)) {
    const k = node.operatorToken.kind;
    if (k === ts.SyntaxKind.QuestionQuestionToken) bump(out, "nullish coalescing");
    if (k === ts.SyntaxKind.AsteriskAsteriskToken || k === ts.SyntaxKind.AsteriskAsteriskEqualsToken) bump(out, "exponent");
    if (k === ts.SyntaxKind.AmpersandAmpersandEqualsToken || k === ts.SyntaxKind.BarBarEqualsToken || k === ts.SyntaxKind.QuestionQuestionEqualsToken)
      bump(out, "logical assignment");
    if (k === ts.SyntaxKind.EqualsToken && (ts.isObjectLiteralExpression(node.left) || ts.isArrayLiteralExpression(node.left)))
      bump(out, "destructuring assignment");
  }
  if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) bump(out, "destructuring binding");
  if (ts.isSpreadElement(node) || ts.isSpreadAssignment(node)) bump(out, "spread");
  if (ts.isParameter(node) && node.dotDotDotToken !== undefined) bump(out, "rest parameter");
  if (ts.isParameter(node) && node.initializer !== undefined) bump(out, "default parameter");
  if (ts.isComputedPropertyName(node)) bump(out, "computed property name");
  if (ts.isTaggedTemplateExpression(node)) bump(out, "tagged template");
  if (ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node)) bump(out, "template literal");
  if (ts.isRegularExpressionLiteral(node)) bump(out, "regexp literal");
  if (ts.isBigIntLiteral(node)) bump(out, "bigint literal");
  if (ts.isLabeledStatement(node)) bump(out, "label");
  if (ts.isWithStatement(node)) bump(out, "with");
  if (ts.isDebuggerStatement(node)) bump(out, "debugger");
  if (ts.isMetaProperty(node)) bump(out, node.keywordToken === ts.SyntaxKind.NewKeyword ? "new.target" : "import.meta");
  if (node.kind === ts.SyntaxKind.SuperKeyword) bump(out, "super");
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) bump(out, node.heritageClauses?.some((h) => h.token === ts.SyntaxKind.ExtendsKeyword) ? "class with extends" : "class");
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) bump(out, "dynamic import");
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "eval") bump(out, "eval call");
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Function") bump(out, "new Function");
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require") bump(out, "require call");
  if (ts.isEnumDeclaration(node)) bump(out, "enum (TS)");
  if (ts.isModuleDeclaration(node) && !isTypeContext(node)) bump(out, "namespace (TS)");
  if (ts.isParameter(node) && ts.isConstructorDeclaration(node.parent) && hasModifierAny(node)) bump(out, "parameter property (TS)");
  if (ts.isDecorator(node)) bump(out, "decorator");
  if (ts.isAwaitExpression(node) && topLevel(node)) bump(out, "top-level await");
  if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.Using) !== 0) bump(out, "using");
};

const hasModifierAny = (node: ts.ParameterDeclaration): boolean =>
  (ts.getModifiers(node) ?? []).some((m) =>
    [ts.SyntaxKind.PublicKeyword, ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword, ts.SyntaxKind.ReadonlyKeyword].includes(m.kind),
  );

const topLevel = (node: ts.Node): boolean => {
  for (let p = node.parent; p !== undefined; p = p.parent) if (functionLike(p)) return false;
  return true;
};

const MUTATORS = new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin", "set", "add", "delete", "clear"]);
const COMBINATORS = new Set(["all", "allSettled", "race", "any"]);

const declaredInside = (symbol: ts.Symbol | undefined, fn: ts.Node): boolean =>
  symbol?.declarations?.every((d) => d.pos >= fn.pos && d.end <= fn.end && d.getSourceFile() === fn.getSourceFile()) ?? false;

const baseIdentifier = (expr: ts.Expression): ts.Expression => {
  let e = expr;
  while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e))
    e = e.expression;
  return e;
};

const sharedTarget = (target: ts.Expression, fn: ts.Node, checker: ts.TypeChecker): boolean => {
  const base = baseIdentifier(target);
  if (base.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (!ts.isIdentifier(base)) return true;
  const symbol = checker.getSymbolAtLocation(base);
  if (symbol === undefined) return true;
  if (base === target) return !declaredInside(symbol, fn);
  const decl = symbol.declarations?.[0];
  return !declaredInside(symbol, fn) || (decl !== undefined && ts.isParameter(decl));
};

const writesIn = (fn: ts.FunctionLikeDeclaration, checker: ts.TypeChecker): number => {
  let n = 0;
  const visit = (node: ts.Node): void => {
    if (node !== fn && functionLike(node)) return;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      if (!ts.isObjectLiteralExpression(node.left) && !ts.isArrayLiteralExpression(node.left) && sharedTarget(node.left, fn, checker)) n++;
    }
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken) &&
        sharedTarget(node.operand, fn, checker)) n++;
    if (ts.isDeleteExpression(node) && sharedTarget(node.expression, fn, checker)) n++;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && MUTATORS.has(node.expression.name.text) &&
        sharedTarget(node.expression.expression, fn, checker)) n++;
    ts.forEachChild(node, visit);
  };
  if (fn.body !== undefined) visit(fn.body);
  return n;
};

const qualified = (checker: ts.TypeChecker, symbol: ts.Symbol): string =>
  checker.getFullyQualifiedName(symbol).replace(/^"[^"]*[\\/]node_modules[\\/]@types[\\/]node[\\/]/, '"').replace(/\.d"/, '"');

const analyse = (group: Group): GroupResult => {
  const result: GroupResult = {
    group,
    syntax: new Map(),
    erased: new Map(),
    features: new Map(),
    builtins: new Map(),
    nodeApis: new Map(),
    races: { asyncFunctions: 0, awaits: 0, asyncWithSharedWrites: 0, sharedWrites: 0, concurrentCombinators: 0 },
  };
  if (group.files.length === 0) return result;
  const program = ts.createProgram({
    rootNames: [...group.files],
    options: {
      allowJs: true,
      checkJs: false,
      noEmit: true,
      target: ts.ScriptTarget.ES2025,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      lib: ["lib.es2025.d.ts"],
      types: ["node"],
      typeRoots: [join(repo, "node_modules", "@types")],
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      maxNodeModuleJsDepth: 0,
    },
  });
  const checker = program.getTypeChecker();
  const inScope = new Set(group.files.map((f) => resolve(f)));
  const nodeTypes = `${sep}@types${sep}node${sep}`;
  const classify = (node: ts.Node): void => {
    const symbol0 = checker.getSymbolAtLocation(node);
    if (symbol0 === undefined) return;
    const symbol = symbol0.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol0) : symbol0;
    const decls = symbol.declarations ?? [];
    if (decls.length === 0) return;
    const file = decls[0]!.getSourceFile();
    if (program.isSourceFileDefaultLibrary(file)) bump(result.builtins, qualified(checker, symbol));
    else if (resolve(file.fileName).includes(nodeTypes)) bump(result.nodeApis, qualified(checker, symbol));
  };
  for (const sf of program.getSourceFiles()) {
    if (!inScope.has(resolve(sf.fileName))) continue;
    const visit = (node: ts.Node, inType: boolean): void => {
      const typeHere = inType || isTypeContext(node);
      bump(typeHere ? result.erased : result.syntax, ts.SyntaxKind[node.kind]!);
      if (!typeHere) {
        features(node, result.features);
        if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) && !ts.isDeclarationStatement(node.parent))
          classify(node);
        if (ts.isPropertyAccessExpression(node)) classify(node.name);
        if (functionLike(node) && hasModifier(node, ts.SyntaxKind.AsyncKeyword)) {
          result.races.asyncFunctions++;
          const w = writesIn(node, checker);
          result.races.sharedWrites += w;
          if (w > 0) result.races.asyncWithSharedWrites++;
        }
        if (ts.isAwaitExpression(node)) result.races.awaits++;
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) &&
            node.expression.expression.text === "Promise" && COMBINATORS.has(node.expression.name.text))
          result.races.concurrentCombinators++;
      }
      ts.forEachChild(node, (child) => visit(child, typeHere));
    };
    visit(sf, false);
  }
  return result;
};


const render = (results: readonly GroupResult[]): string => {
  const selfHost = results.filter((r) => r.group.selfHost);
  const union = (pick: (r: GroupResult) => Counts, rs: readonly GroupResult[]): Set<string> => new Set(rs.flatMap((r) => [...pick(r).keys()]));
  const table = (title: string, pick: (r: GroupResult) => Counts): string[] => {
    const keys = [...union(pick, results)].sort();
    if (keys.length === 0) return [`## ${title}`, "", "None.", ""];
    const head = `| ${title} | ${results.map((r) => r.group.name).join(" | ")} |`;
    const sep2 = `| --- | ${results.map(() => "---:").join(" | ")} |`;
    const rows = keys.map((k) => `| ${k.replace(/\|/g, "\\|")} | ${results.map((r) => String(pick(r).get(k) ?? "")).join(" | ")} |`);
    return [`## ${title}`, "", head, sep2, ...rows, ""];
  };
  const groupsTable = [
    "| group | files | self-host set | what |",
    "| --- | ---: | --- | --- |",
    ...results.map((r) => `| ${r.group.name} | ${r.group.files.length} | ${r.group.selfHost ? "yes" : "no"} | ${r.group.note} |`),
  ];
  const races = [
    "| group | async functions | awaits | async functions writing shared state | shared writes | Promise combinators |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...results.map((r) => `| ${r.group.name} | ${r.races.asyncFunctions} | ${r.races.awaits} | ${r.races.asyncWithSharedWrites} | ${r.races.sharedWrites} | ${r.races.concurrentCombinators} |`),
  ];
  const coroutines = ["generator function", "async function", "async generator function", "yield", "await", "for await"].filter((f) =>
    selfHost.some((r) => (r.features.get(f) ?? 0) > 0),
  );
  return [
    "# Language census",
    "",
    "Generated by `node --stack-size=30000 tools/lang-census/census.ts` (the checker recurses deeply on typescript.js). Do not edit by hand.",
    "",
    "What tsnc's self-host set uses (D115): syntax kinds outside type positions, language features, ECMAScript built-ins and Node APIs, per source group. Counts are occurrences. Type-only syntax (erased) is listed separately. Dependency packages that ship both CommonJS and ESM copies are counted twice; presence, not the count, is what orders the plan. Built-ins and Node APIs are found through the type checker, so uses on untyped (`any`) values in JavaScript files are missed.",
    "",
    groupsTable.join("\n"),
    "",
    `Coroutine features in the self-host set: ${coroutines.length === 0 ? "none" : coroutines.join(", ")}.`,
    "",
    "## Async writes (rough count for D133)",
    "",
    "A write is shared when its target is a binding declared outside the async function, a property of a parameter, `this`, or an object reached from those, including mutating calls (`push`, `set`, ...). This over-counts: it ignores whether two activities can actually run at once.",
    "",
    races.join("\n"),
    "",
    ...table("Language features", (r) => r.features),
    ...table("Built-ins", (r) => r.builtins),
    ...table("Node APIs", (r) => r.nodeApis),
    ...table("Syntax kinds", (r) => r.syntax),
    ...table("Erased syntax kinds (types)", (r) => r.erased),
  ].join("\n");
};

const main = (): void => {
  const out = process.argv.includes("--stdout") ? null : join(repo, "tools", "lang-census", "census.md");
  const results = groups().map(analyse);
  const text = render(results);
  if (out === null) process.stdout.write(text);
  else writeFileSync(out, text);
  if (out !== null) process.stdout.write(`wrote ${relative(repo, out)}\n`);
};

main();
