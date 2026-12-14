import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

type Counts = Map<string, number>;

type GroupName = "compiler" | "intrinsics" | "runtime" | "tsm" | "typescript" | "npm dependencies" | "harness";

type Graph = {
  readonly files: readonly string[];
  readonly nodeModules: Counts;
  readonly dynamicSites: readonly string[];
  readonly unresolved: readonly string[];
  readonly addons: readonly string[];
};

type GroupResult = {
  readonly name: GroupName;
  readonly files: number;
  readonly syntax: Counts;
  readonly erased: Counts;
  readonly features: Counts;
  readonly builtins: Counts;
  readonly nodeApis: Counts;
  readonly untypedMembers: Counts;
  readonly races: RaceCounts;
};

type RaceCounts = {
  asyncFunctions: number;
  awaits: number;
  asyncWrites: number;
  allWrites: number;
  combinators: number;
};

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const censusPath = join(repo, "tools", "lang-census", "census.md");

const listTs = (dir: string): string[] =>
  !existsSync(dir)
    ? []
    : readdirSync(dir)
        .sort()
        .flatMap((name) => {
          const path = join(dir, name);
          if (statSync(path).isDirectory()) return name === "node_modules" || name === "dist" ? [] : listTs(path);
          return /\.(c|m)?ts$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
        });

const packageEntries = (pkg: string): string[] => {
  const dir = join(repo, "packages", pkg);
  if (!existsSync(join(dir, "package.json"))) return [];
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { bin?: Record<string, string> };
  const bins = Object.values(manifest.bin ?? {}).map((b) => sourceOf(join(dir, b)));
  return bins.length > 0 ? bins : listTs(join(dir, "src"));
};

const sourceOf = (path: string): string => {
  if (existsSync(path) && !path.includes(`${sep}dist${sep}`)) return path;
  const mapped = path.replace(`${sep}dist${sep}`, sep).replace(/\.(c|m)?js$/, (ext) => ext.replace("js", "ts"));
  if (existsSync(mapped)) return mapped;
  const sameDir = path.replace(/\.(c|m)?js$/, (ext) => ext.replace("js", "ts"));
  return existsSync(sameDir) ? sameDir : path;
};

const scriptKind = (path: string): ts.ScriptKind =>
  /\.(c|m)?ts$/.test(path) ? ts.ScriptKind.TS : path.endsWith(".json") ? ts.ScriptKind.JSON : ts.ScriptKind.JS;

type Edge = { readonly spec: string | null; readonly kind: "import" | "require"; readonly where: string };

const edgesOf = (path: string): Edge[] => {
  const text = readFileSync(path, "utf8");
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));
  const out: Edge[] = [];
  const where = (n: ts.Node): string => `${relative(repo, path)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  const literal = (e: ts.Expression | undefined): string | null =>
    e !== undefined && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) ? e.text : null;
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
      const typeOnly = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly === true : node.isTypeOnly;
      const spec = literal(node.moduleSpecifier);
      if (!typeOnly && spec !== null) out.push({ spec, kind: "import", where: where(node) });
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference))
      out.push({ spec: literal(node.moduleReference.expression), kind: "require", where: where(node) });
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) out.push({ spec: literal(node.arguments[0]), kind: "import", where: where(node) });
      if (ts.isIdentifier(node.expression) && node.expression.text === "require")
        out.push({ spec: literal(node.arguments[0]), kind: "require", where: where(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

const resolveEdge = (from: string, edge: Edge & { spec: string }): string | null => {
  try {
    const found =
      edge.kind === "require"
        ? createRequire(from).resolve(edge.spec)
        : fileURLToPath(import.meta.resolve(edge.spec, pathToFileURL(from).href));
    return sourceOf(found);
  } catch {
    if (edge.spec.startsWith(".")) {
      const guess = sourceOf(resolve(dirname(from), edge.spec));
      return existsSync(guess) ? guess : null;
    }
    return null;
  }
};

const walkGraph = (entries: readonly string[]): Graph => {
  const seen = new Set<string>();
  const nodeModules: Counts = new Map();
  const dynamicSites: string[] = [];
  const unresolved: string[] = [];
  const addons: string[] = [];
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (extname(file) === ".json") continue;
    for (const edge of edgesOf(file)) {
      if (edge.spec === null) {
        dynamicSites.push(`${edge.kind} at ${edge.where}`);
        continue;
      }
      if (isBuiltin(edge.spec)) {
        bump(nodeModules, edge.spec.replace(/^node:/, ""));
        continue;
      }
      const target = resolveEdge(file, { ...edge, spec: edge.spec });
      if (target === null) unresolved.push(`${edge.spec} (${edge.kind} at ${edge.where})`);
      else if (target.endsWith(".node")) addons.push(relative(repo, target));
      else if (!seen.has(target)) queue.push(target);
    }
  }
  return { files: [...seen].sort(), nodeModules, dynamicSites: dynamicSites.sort(), unresolved: unresolved.sort(), addons: addons.sort() };
};

const groupOf = (file: string): GroupName => {
  const rel = relative(repo, file).split(sep);
  if (rel[0] === "harness") return "harness";
  if (rel[0] === "packages" && rel[1] === "tsnc") return "compiler";
  if (rel[0] === "packages" && rel[1] === "intrinsics") return "intrinsics";
  if (rel[0] === "packages" && rel[1] === "runtime") return "runtime";
  if (rel[0] === "packages" && rel[1] === "tsm") return "tsm";
  const nm = rel.lastIndexOf("node_modules");
  if (nm >= 0 && rel[nm + 1] === "typescript") return "typescript";
  return rel.includes("node_modules") ? "npm dependencies" : "harness";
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

const enclosingFunction = (node: ts.Node): ts.Node => {
  for (let p = node.parent; p !== undefined; p = p.parent) if (functionLike(p)) return p;
  return node.getSourceFile();
};

const localBinding = (id: ts.Identifier, fn: ts.Node, checker: ts.TypeChecker): boolean => {
  const decls = checker.getSymbolAtLocation(id)?.declarations ?? [];
  return decls.length > 0 && decls.every((d) => d.getSourceFile() === fn.getSourceFile() && d.pos >= fn.pos && d.end <= fn.end && enclosingFunction(d) === fn && !ts.isParameter(d));
};

const unwrap = (e: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) ? unwrap(e.expression) : e);

const isWrite = (node: ts.Node): ts.Expression | null => {
  if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment)
    return node.left;
  if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken))
    return node.operand;
  if (ts.isDeleteExpression(node)) return node.expression;
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && MUTATORS.has(node.expression.name.text)) return node.expression;
  return null;
};

const sharedWrite = (target: ts.Expression, fn: ts.Node, checker: ts.TypeChecker): boolean => {
  const t = unwrap(target);
  return ts.isIdentifier(t) ? !localBinding(t, fn, checker) : true;
};

const insideAsync = (node: ts.Node): boolean => {
  const fn = enclosingFunction(node);
  return functionLike(fn) && hasModifier(fn, ts.SyntaxKind.AsyncKeyword);
};

const builtinKey = (name: string): string =>
  name
    .replace(/^ReadonlyArray\b/, "Array")
    .replace(/^ReadonlySet\b/, "Set")
    .replace(/^ReadonlyMap\b/, "Map")
    .replace(/^CallableFunction\b|^NewableFunction\b/, "Function")
    .replace(/^([A-Z][A-Za-z0-9]*)Constructor\b/, "$1")
    .replace(/^RegExpExecArray\b|^RegExpMatchArray\b/, "RegExp")
    .replace(/^IteratorObject\b|^ArrayIterator\b|^MapIterator\b|^SetIterator\b|^StringIterator\b/, "Iterator");

const qualified = (checker: ts.TypeChecker, symbol: ts.Symbol): string =>
  checker.getFullyQualifiedName(symbol).replace(/^"[^"]*[\\/]node_modules[\\/]@types[\\/]node[\\/]/, '"').replace(/\.d"/, '"');

const declaredMembers = (program: ts.Program, nodeTypes: string): Map<string, Set<string>> => {
  const out = new Map<string, Set<string>>();
  const add = (member: string, owner: string): void => {
    const set = out.get(member) ?? new Set<string>();
    set.add(owner);
    out.set(member, set);
  };
  for (const sf of program.getSourceFiles()) {
    const lib = program.isSourceFileDefaultLibrary(sf);
    const node = resolve(sf.fileName).includes(nodeTypes);
    if (!lib && !node) continue;
    const visit = (n: ts.Node, owner: string | null): void => {
      if ((ts.isInterfaceDeclaration(n) || ts.isClassDeclaration(n)) && n.name !== undefined) {
        const name = lib ? builtinKey(n.name.text) : `node:${n.name.text}`;
        n.members.forEach((m) => {
          if (m.name !== undefined && (ts.isIdentifier(m.name) || ts.isPrivateIdentifier(m.name) || ts.isStringLiteral(m.name))) add(m.name.text, name);
        });
        return;
      }
      if (ts.isModuleDeclaration(n) && n.body !== undefined) {
        ts.forEachChild(n.body, (c) => visit(c, owner));
        return;
      }
      ts.forEachChild(n, (c) => visit(c, owner));
    };
    visit(sf, null);
  }
  return out;
};

const emptyResult = (name: GroupName): GroupResult => ({
  name,
  files: 0,
  syntax: new Map(),
  erased: new Map(),
  features: new Map(),
  builtins: new Map(),
  nodeApis: new Map(),
  untypedMembers: new Map(),
  races: { asyncFunctions: 0, awaits: 0, asyncWrites: 0, allWrites: 0, combinators: 0 },
});

const analyse = (files: readonly string[], names: readonly GroupName[]): { results: GroupResult[]; members: Map<string, Set<string>> } => {
  const results = new Map(names.map((n) => [n, emptyResult(n)] as const));
  const program = ts.createProgram({
    rootNames: files.filter((f) => extname(f) !== ".json"),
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
      resolveJsonModule: true,
      maxNodeModuleJsDepth: 0,
    },
  });
  const checker = program.getTypeChecker();
  const nodeTypes = `${sep}@types${sep}node${sep}`;
  const inScope = new Set(files.map((f) => resolve(f)));
  for (const sf of program.getSourceFiles()) {
    const path = resolve(sf.fileName);
    if (!inScope.has(path)) continue;
    const r = results.get(groupOf(path))!;
    (r as { files: number }).files++;
    const classify = (node: ts.Node): boolean => {
      const symbol0 = checker.getSymbolAtLocation(node);
      if (symbol0 === undefined) return false;
      const symbol = symbol0.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol0) : symbol0;
      const decls = symbol.declarations ?? [];
      if (decls.length === 0) return false;
      const file = decls[0]!.getSourceFile();
      if (program.isSourceFileDefaultLibrary(file)) bump(r.builtins, builtinKey(qualified(checker, symbol)));
      else if (resolve(file.fileName).includes(nodeTypes)) bump(r.nodeApis, qualified(checker, symbol));
      return true;
    };
    const visit = (node: ts.Node, inType: boolean): void => {
      const typeHere = inType || isTypeContext(node);
      bump(typeHere ? r.erased : r.syntax, ts.SyntaxKind[node.kind]!);
      if (!typeHere) {
        features(node, r.features);
        if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) && !ts.isDeclarationStatement(node.parent))
          classify(node);
        if (ts.isPropertyAccessExpression(node) && !classify(node.name)) bump(r.untypedMembers, node.name.text);
        if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) && !classify(node.argumentExpression))
          bump(r.untypedMembers, node.argumentExpression.text);
        if (functionLike(node) && hasModifier(node, ts.SyntaxKind.AsyncKeyword)) r.races.asyncFunctions++;
        if (ts.isAwaitExpression(node)) r.races.awaits++;
        const target = isWrite(node);
        if (target !== null && sharedWrite(target, enclosingFunction(node), checker)) {
          r.races.allWrites++;
          if (insideAsync(node)) r.races.asyncWrites++;
        }
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) &&
            node.expression.expression.text === "Promise" && COMBINATORS.has(node.expression.name.text))
          r.races.combinators++;
      }
      ts.forEachChild(node, (child) => visit(child, typeHere));
    };
    visit(sf, false);
  }
  return { results: names.map((n) => results.get(n)!), members: declaredMembers(program, nodeTypes) };
};

const cell = (s: string): string => s.replace(/\|/g, "\\|");

const table = (title: string, results: readonly GroupResult[], pick: (r: GroupResult) => Counts, keep: (k: string) => boolean = () => true): string[] => {
  const keys = [...new Set(results.flatMap((r) => [...pick(r).keys()]))].filter(keep).sort();
  if (keys.length === 0) return [`## ${title}`, "", "None.", ""];
  return [
    `## ${title}`,
    "",
    `| ${title} | ${results.map((r) => r.name).join(" | ")} |`,
    `| --- | ${results.map(() => "---:").join(" | ")} |`,
    ...keys.map((k) => `| ${cell(k)} | ${results.map((r) => String(pick(r).get(k) ?? "")).join(" | ")} |`),
    "",
  ];
};

const render = (self: readonly GroupResult[], harness: GroupResult, graph: Graph, harnessGraph: Graph, members: Map<string, Set<string>>): string => {
  const all = [...self, harness];
  const sum = (pick: (r: GroupResult) => Counts): Counts => {
    const m: Counts = new Map();
    self.forEach((r) => pick(r).forEach((v, k) => bump(m, k, v)));
    return m;
  };
  const typed = sum((r) => r.builtins);
  const byObject = new Map<string, { uses: number; members: Set<string> }>();
  typed.forEach((v, k) => {
    const [object, ...rest] = k.split(".");
    const entry = byObject.get(object!) ?? { uses: 0, members: new Set<string>() };
    entry.uses += v;
    if (rest.length > 0) entry.members.add(rest.join("."));
    byObject.set(object!, entry);
  });
  const objects = [...byObject.entries()].sort((a, b) => b[1].uses - a[1].uses || (a[0] < b[0] ? -1 : 1));
  const untyped = sum((r) => r.untypedMembers);
  const possible = [...untyped.entries()]
    .filter(([k]) => members.has(k))
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `| ${cell(k)} | ${v} | ${cell([...members.get(k)!].sort().join(", "))} |`);
  const coroutines = ["generator function", "async function", "async generator function", "yield", "await", "for await"].filter((f) =>
    self.some((r) => (r.features.get(f) ?? 0) > 0),
  );
  const list = (xs: readonly string[]): string[] => (xs.length === 0 ? ["None."] : xs.map((x) => `- ${cell(x)}`));
  return [
    "# Language census",
    "",
    "Generated by `npm run census` (`node --stack-size=30000 --experimental-import-meta-resolve tools/lang-census/census.ts`). `npm run census:check` regenerates it and fails if this file differs. Do not edit by hand.",
    "",
    "What tsnc's self-host set uses (D115). The set is every file reached from the real entry points (the `bin` of packages/tsnc and packages/tsm, and every source file of packages/intrinsics and packages/runtime when they exist) by following static `import`/`export`, `require(\"...\")` and `import(\"...\")` with Node's own resolution. Counts are occurrences; packages that ship both CommonJS and ESM copies count only the copy that resolution reaches.",
    "",
    "| group | files |",
    "| --- | ---: |",
    ...all.map((r) => `| ${r.name} | ${r.files} |`),
    "",
    `Coroutine features in the self-host set: ${coroutines.length === 0 ? "none" : coroutines.join(", ")}.`,
    "",
    "## Module graph",
    "",
    "Node built-in modules imported by the self-host set:",
    "",
    ...list([...graph.nodeModules.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k} (${v})`)),
    "",
    "Native addons reached:",
    "",
    ...list(graph.addons),
    "",
    "Dynamic `require`/`import` with a computed specifier (the graph cannot follow them):",
    "",
    ...list(graph.dynamicSites),
    "",
    "Specifiers that did not resolve (optional dependencies inside `try`, platform-only modules):",
    "",
    ...list(graph.unresolved),
    "",
    `Harness graph (not in the self-host set): ${harnessGraph.files.length} files, ${harnessGraph.dynamicSites.length} dynamic sites, ${harnessGraph.unresolved.length} unresolved.`,
    "",
    "## Writes that concurrent activities could race on (D133)",
    "",
    "`all writes` is an upper bound: every assignment, increment, `delete` and mutating call (`push`, `set`, ...) whose target is not a local binding of its own function, in every function and at top level, since any function may run as a callback, a promise reaction or a timer. Property and element writes always count, whatever object they reach. `writes in async functions` is the part of that bound that sits directly inside an async function; it is not a bound on anything.",
    "",
    "| group | async functions | awaits | Promise combinators | writes in async functions | all writes |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...all.map((r) => `| ${r.name} | ${r.races.asyncFunctions} | ${r.races.awaits} | ${r.races.combinators} | ${r.races.asyncWrites} | ${r.races.allWrites} |`),
    "",
    "## Built-ins by object (self-host set)",
    "",
    "Uses resolved by the type checker, grouped by object; this is U12's list.",
    "",
    "| object | uses | members |",
    "| --- | ---: | --- |",
    ...objects.map(([o, e]) => `| ${cell(o)} | ${e.uses} | ${cell([...e.members].sort().join(", "))} |`),
    "",
    "## Possible built-ins on untyped receivers (self-host set)",
    "",
    "Members read on values the checker cannot type (`any` in JavaScript files) whose name is a member of some ECMAScript built-in or Node API. This over-reports: each row lists every built-in that has a member of that name, and all of them count as possibly used.",
    "",
    "| member | uses | built-ins with this member |",
    "| --- | ---: | --- |",
    ...possible,
    "",
    ...table("Language features", all, (r) => r.features),
    ...table("Built-ins", all, (r) => r.builtins),
    ...table("Node APIs", all, (r) => r.nodeApis),
    ...table("Syntax kinds", all, (r) => r.syntax),
    ...table("Erased syntax kinds (types)", all, (r) => r.erased),
  ].join("\n");
};

const main = (): void => {
  const selfEntries = [...packageEntries("tsnc"), ...packageEntries("tsm"), ...packageEntries("intrinsics"), ...packageEntries("runtime")];
  const graph = walkGraph(selfEntries);
  const harnessEntries = readdirSync(join(repo, "harness"))
    .filter((n) => n.endsWith(".ts"))
    .sort()
    .map((n) => join(repo, "harness", n))
    .concat(listTs(join(repo, "harness")).filter((p) => !p.includes(`${sep}suite${sep}`) && !p.includes(`${sep}seed${sep}`)));
  const harnessGraph = walkGraph(harnessEntries);
  const selfNames: GroupName[] = ["compiler", "intrinsics", "runtime", "tsm", "typescript", "npm dependencies"];
  const { results, members } = analyse(graph.files, selfNames);
  const harnessFiles = harnessGraph.files.filter((f) => !graph.files.includes(f));
  const harness = analyse(harnessFiles, ["harness", ...selfNames]).results.reduce((acc, r) => mergeInto(acc, r), emptyResult("harness"));
  const text = render(results, harness, graph, harnessGraph, members);
  if (process.argv.includes("--check")) {
    const current = existsSync(censusPath) ? readFileSync(censusPath, "utf8") : "";
    if (current !== text) {
      process.stderr.write("tools/lang-census/census.md is out of date: run npm run census\n");
      process.exit(1);
    }
    return;
  }
  writeFileSync(censusPath, text);
  process.stdout.write(`wrote ${relative(repo, censusPath)}\n`);
};

const mergeInto = (acc: GroupResult, r: GroupResult): GroupResult => {
  const merge = (a: Counts, b: Counts): void => b.forEach((v, k) => bump(a, k, v));
  merge(acc.syntax, r.syntax);
  merge(acc.erased, r.erased);
  merge(acc.features, r.features);
  merge(acc.builtins, r.builtins);
  merge(acc.nodeApis, r.nodeApis);
  merge(acc.untypedMembers, r.untypedMembers);
  (acc as { files: number }).files += r.files;
  acc.races.asyncFunctions += r.races.asyncFunctions;
  acc.races.awaits += r.races.awaits;
  acc.races.asyncWrites += r.races.asyncWrites;
  acc.races.allWrites += r.races.allWrites;
  acc.races.combinators += r.races.combinators;
  return acc;
};

main();
