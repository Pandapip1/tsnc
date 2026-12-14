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
  readonly starts: string[];
  readonly races: RaceCounts;
};

type RaceCounts = {
  asyncFunctions: number;
  awaits: number;
  combinators: number;
  writeTargets: number;
  writeTargetsInAsync: number;
  callSites: number;
  implicitCallSites: number;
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
          return isTsSource(name) ? [path] : [];
        });

const isTsSource = (path: string): boolean => /\.(c|m)?ts$/.test(path) && !path.endsWith(".d.ts");

type OutputMap = { readonly outDir: string; readonly rootDir: string };

const outputMaps: readonly OutputMap[] = readdirSync(join(repo, "packages"))
  .sort()
  .flatMap((name) => {
    const config = join(repo, "packages", name, "tsconfig.json");
    if (!existsSync(config)) return [];
    const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
    const { outDir, rootDir } = parsed?.options ?? {};
    return outDir !== undefined && rootDir !== undefined ? [{ outDir: resolve(outDir), rootDir: resolve(rootDir) }] : [];
  });

const fromOutput = (path: string): string => {
  const map = outputMaps.find((m) => path.startsWith(m.outDir + sep));
  if (map === undefined) return path;
  const source = join(map.rootDir, relative(map.outDir, path));
  return source.replace(/\.(c|m)?js$/, (ext) => ext.replace("js", "ts"));
};

const packageEntries = (pkg: string): string[] => {
  const dir = join(repo, "packages", pkg);
  if (!existsSync(join(dir, "package.json"))) return [];
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { bin?: Record<string, string> };
  const bins = Object.values(manifest.bin ?? {}).map((b) => fromOutput(resolve(dir, b)));
  return bins.length > 0 ? bins : listTs(join(dir, "src"));
};

const scriptKind = (path: string): ts.ScriptKind =>
  isTsSource(path) ? ts.ScriptKind.TS : path.endsWith(".json") ? ts.ScriptKind.JSON : ts.ScriptKind.JS;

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

const tsResolution: ts.CompilerOptions = {
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  allowImportingTsExtensions: true,
  resolveJsonModule: true,
  allowJs: true,
  noEmit: true,
};

const nodeResolve = (from: string, edge: Edge & { spec: string }): string | null => {
  try {
    return edge.kind === "require"
      ? createRequire(from).resolve(edge.spec)
      : fileURLToPath(import.meta.resolve(edge.spec, pathToFileURL(from).href));
  } catch {
    return null;
  }
};

const resolveEdge = (from: string, edge: Edge & { spec: string }): string | null => {
  if (isTsSource(from)) {
    const mode = edge.kind === "require" ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext;
    const found = ts.resolveModuleName(edge.spec, from, tsResolution, ts.sys, undefined, undefined, mode).resolvedModule;
    if (found !== undefined && isTsSource(found.resolvedFileName) && found.isExternalLibraryImport !== true) return resolve(found.resolvedFileName);
  }
  const runtime = nodeResolve(from, edge);
  if (runtime === null) return null;
  const source = fromOutput(runtime);
  return existsSync(source) ? source : null;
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



const COMBINATORS = new Set(["all", "allSettled", "race", "any"]);
const STARTERS = new Set(["Worker", "fork", "spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync"]);

const enclosingFunction = (node: ts.Node): ts.Node => {
  for (let p = node.parent; p !== undefined; p = p.parent) if (functionLike(p)) return p;
  return node.getSourceFile();
};

const insideAsync = (node: ts.Node): boolean => {
  const fn = enclosingFunction(node);
  return functionLike(fn) && hasModifier(fn, ts.SyntaxKind.AsyncKeyword);
};

const targetsIn = (target: ts.Node): number => {
  if (ts.isParenthesizedExpression(target)) return targetsIn(target.expression);
  if (ts.isObjectLiteralExpression(target))
    return target.properties.reduce(
      (n, p) =>
        n +
        (ts.isPropertyAssignment(p) ? targetsIn(p.initializer) : ts.isSpreadAssignment(p) ? targetsIn(p.expression) : 1),
      0,
    );
  if (ts.isArrayLiteralExpression(target))
    return target.elements.reduce((n, e) => n + (ts.isOmittedExpression(e) ? 0 : ts.isSpreadElement(e) ? targetsIn(e.expression) : targetsIn(e)), 0);
  if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken) return targetsIn(target.left);
  return 1;
};

const bindingNames = (name: ts.BindingName): number =>
  ts.isIdentifier(name) ? 1 : name.elements.reduce((n, e) => n + (ts.isOmittedExpression(e) ? 0 : bindingNames(e.name)), 0);

const writeTargets = (node: ts.Node): number => {
  if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && node.initializer !== undefined) return bindingNames(node.name);
  if (ts.isPropertyDeclaration(node) && node.initializer !== undefined) return 1;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment)
    return targetsIn(node.left);
  if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken))
    return 1;
  if (ts.isDeleteExpression(node)) return 1;
  if ((ts.isForInStatement(node) || ts.isForOfStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) return targetsIn(node.initializer);
  return 0;
};

const isCallSite = (node: ts.Node): boolean => ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node) || ts.isDecorator(node);

const IMPLICIT_OPERATORS = new Set([
  ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken, ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.AsteriskAsteriskToken, ts.SyntaxKind.LessThanToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken, ts.SyntaxKind.CaretToken, ts.SyntaxKind.LessThanLessThanToken, ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken, ts.SyntaxKind.InKeyword, ts.SyntaxKind.InstanceOfKeyword,
  ts.SyntaxKind.PlusEqualsToken, ts.SyntaxKind.MinusEqualsToken, ts.SyntaxKind.AsteriskEqualsToken, ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken, ts.SyntaxKind.AsteriskAsteriskEqualsToken, ts.SyntaxKind.AmpersandEqualsToken, ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken, ts.SyntaxKind.LessThanLessThanEqualsToken, ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
]);

const isImplicitCallSite = (node: ts.Node): boolean =>
  ts.isPropertyAccessExpression(node) ||
  ts.isElementAccessExpression(node) ||
  (ts.isBinaryExpression(node) && IMPLICIT_OPERATORS.has(node.operatorToken.kind)) ||
  ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && node.operator !== ts.SyntaxKind.ExclamationToken) ||
  ts.isTemplateExpression(node) ||
  ts.isSpreadElement(node) ||
  ts.isSpreadAssignment(node) ||
  ts.isForOfStatement(node) ||
  ts.isForInStatement(node) ||
  ts.isObjectBindingPattern(node) ||
  ts.isArrayBindingPattern(node) ||
  ts.isYieldExpression(node) ||
  ts.isAwaitExpression(node);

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
  starts: [],
  races: { asyncFunctions: 0, awaits: 0, combinators: 0, writeTargets: 0, writeTargetsInAsync: 0, callSites: 0, implicitCallSites: 0 },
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
  const inLib = (d: ts.Declaration): boolean => program.isSourceFileDefaultLibrary(d.getSourceFile());
  const inNode = (d: ts.Declaration): boolean => resolve(d.getSourceFile().fileName).includes(nodeTypes);
  const inScope = new Set(files.map((f) => resolve(f)));
  for (const sf of program.getSourceFiles()) {
    const path = resolve(sf.fileName);
    if (!inScope.has(path)) continue;
    const r = results.get(groupOf(path))!;
    (r as { files: number }).files++;
    const record = (symbol0: ts.Symbol | undefined): boolean => {
      if (symbol0 === undefined) return false;
      const symbol = symbol0.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol0) : symbol0;
      const decls = symbol.declarations ?? [];
      if (decls.length === 0) return false;
      if (decls.some(inLib)) bump(r.builtins, builtinKey(qualified(checker, symbol)));
      if (decls.some(inNode)) bump(r.nodeApis, qualified(checker, symbol));
      return true;
    };
    const classify = (node: ts.Node): boolean => record(checker.getSymbolAtLocation(node));
    const isUntyped = (t: ts.Type): boolean => (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
    const computed = (receiver: ts.Type, keyType: ts.Type | null): void => {
      if (keyType !== null && (keyType.flags & ts.TypeFlags.NumberLike) !== 0) return;
      if (isUntyped(receiver)) {
        bump(r.untypedMembers, "[computed]");
        return;
      }
      const symbol = checker.getApparentType(receiver).getSymbol();
      const owner = symbol !== undefined && (symbol.declarations ?? []).some(inLib) ? builtinKey(symbol.name) : "Object";
      bump(r.builtins, `${owner}[computed]`);
    };
    const member = (receiver: ts.Type, name: string): void => {
      if (isUntyped(receiver)) {
        bump(r.untypedMembers, name);
        return;
      }
      record(checker.getPropertyOfType(checker.getApparentType(receiver), name));
    };
    const visit = (node: ts.Node, inType: boolean): void => {
      const typeHere = inType || isTypeContext(node);
      bump(typeHere ? r.erased : r.syntax, ts.SyntaxKind[node.kind]!);
      if (!typeHere) {
        features(node, r.features);
        if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) && !ts.isDeclarationStatement(node.parent))
          classify(node);
        if (ts.isPropertyAccessExpression(node) && !classify(node.name)) member(checker.getTypeAtLocation(node.expression), node.name.text);
        if (ts.isElementAccessExpression(node)) {
          const key = node.argumentExpression;
          if (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) member(checker.getTypeAtLocation(node.expression), key.text);
          else if (!ts.isNumericLiteral(key)) computed(checker.getTypeAtLocation(node.expression), checker.getTypeAtLocation(key));
        }
        if (ts.isObjectBindingPattern(node)) {
          const source = checker.getTypeAtLocation(node);
          node.elements.forEach((e) => {
            const name = e.propertyName ?? (ts.isIdentifier(e.name) ? e.name : null);
            if (e.dotDotDotToken !== undefined) computed(source, null);
            else if (name !== null && ts.isComputedPropertyName(name)) computed(source, checker.getTypeAtLocation(name.expression));
            else if (name !== null && (ts.isIdentifier(name) || ts.isStringLiteral(name))) member(source, name.text);
          });
        }
        if (ts.isObjectLiteralExpression(node) && ts.isBinaryExpression(node.parent) && node.parent.left === node &&
            node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const source = checker.getTypeAtLocation(node.parent.right);
          node.properties.forEach((p) => {
            if (ts.isSpreadAssignment(p)) computed(source, null);
            else if (p.name !== undefined && ts.isComputedPropertyName(p.name)) computed(source, checker.getTypeAtLocation(p.name.expression));
            else if (p.name !== undefined && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) member(source, p.name.text);
          });
        }
        if (functionLike(node) && hasModifier(node, ts.SyntaxKind.AsyncKeyword)) r.races.asyncFunctions++;
        if (ts.isAwaitExpression(node)) r.races.awaits++;
        const w = writeTargets(node);
        r.races.writeTargets += w;
        if (insideAsync(node)) r.races.writeTargetsInAsync += w;
        if (isCallSite(node)) r.races.callSites++;
        if (isImplicitCallSite(node)) r.races.implicitCallSites++;
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) &&
            node.expression.expression.text === "Promise" && COMBINATORS.has(node.expression.name.text))
          r.races.combinators++;
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
          const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
          const symbol0 = checker.getSymbolAtLocation(callee);
          const symbol = symbol0 !== undefined && symbol0.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol0) : symbol0;
          if (symbol !== undefined && STARTERS.has(symbol.name) && (symbol.declarations ?? []).some(inNode))
            r.starts.push(`${symbol.name} at ${relative(repo, path)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`);
        }
      }
      ts.forEachChild(node, (child) => visit(child, typeHere));
    };
    visit(sf, false);
  }
  return { results: names.map((n) => results.get(n)!), members: declaredMembers(program, nodeTypes) };
};

const cell = (s: string): string => s.replace(/\|/g, "\\|");

const table = (title: string, results: readonly GroupResult[], pick: (r: GroupResult) => Counts): string[] => {
  const keys = [...new Set(results.flatMap((r) => [...pick(r).keys()]))].sort();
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
  const byObject = new Map<string, { uses: number; members: Set<string> }>();
  sum((r) => r.builtins).forEach((v, k) => {
    const dot = k.search(/[.[]/);
    const object = dot < 0 ? k : k.slice(0, dot);
    const rest = dot < 0 ? "" : k.slice(k[dot] === "." ? dot + 1 : dot);
    const entry = byObject.get(object) ?? { uses: 0, members: new Set<string>() };
    entry.uses += v;
    if (rest !== "") entry.members.add(rest);
    byObject.set(object, entry);
  });
  const objects = [...byObject.entries()].sort((a, b) => b[1].uses - a[1].uses || (a[0] < b[0] ? -1 : 1));
  const untyped = sum((r) => r.untypedMembers);
  const possible = [...untyped.entries()]
    .filter(([k]) => k === "[computed]" || members.has(k))
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `| ${cell(k)} | ${v} | ${k === "[computed]" ? "any member of any built-in or Node API" : cell([...members.get(k)!].sort().join(", "))} |`);
  const coroutines = ["generator function", "async function", "async generator function", "yield", "await", "for await"].filter((f) =>
    self.some((r) => (r.features.get(f) ?? 0) > 0),
  );
  const list = (xs: readonly string[]): string[] => (xs.length === 0 ? ["None."] : xs.map((x) => `- ${cell(x)}`));
  const total = (r: GroupResult): number => r.races.writeTargets + r.races.callSites + r.races.implicitCallSites;
  return [
    "# Language census",
    "",
    "Generated by `npm run census`. `npm run census:check` regenerates it and fails if this file differs. Both need the workspace built first (`npm run build`), because workspace packages resolve through their `dist` exports. Do not edit by hand.",
    "",
    "What tsnc's self-host set uses (D115). The set is every file reached from the real entry points (the `bin` of packages/tsnc and packages/tsm, and every source file of packages/intrinsics and packages/runtime when they exist) by following static `import`/`export`, `require(\"...\")` and `import(\"...\")`: TypeScript sources are resolved with TypeScript's own resolver, everything else with Node's, and a resolved file inside a workspace package's `outDir` maps to its `rootDir` source as that package's tsconfig declares. A specifier that does not resolve is listed, never guessed. Counts are occurrences.",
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
    "Dynamic `require`/`import` with a computed specifier. The graph cannot follow them; each may load any module:",
    "",
    ...list(graph.dynamicSites),
    "",
    "Specifiers that did not resolve:",
    "",
    ...list(graph.unresolved),
    "",
    "Calls that start code from a path (`new Worker`, `child_process.fork`, `spawn`, `exec`, `execFile` and their sync forms). The census lists them and does not follow them; each may run any file, so the code each one starts is an unknown part of the self-host set:",
    "",
    ...list(self.flatMap((r) => r.starts).sort()),
    "",
    `Harness graph (not in the self-host set): ${harnessGraph.files.length} files, ${harnessGraph.dynamicSites.length} dynamic sites, ${harnessGraph.unresolved.length} unresolved.`,
    "",
    "## Write sites that concurrent activities could race on (D133)",
    "",
    "An upper bound on the places that can write shared state, without points-to: every syntactic write target (each target of a destructuring assignment separately, each name bound by a declaration or parameter with an initialiser, each class field with an initialiser, `for-in`/`for-of` targets that are not declarations, increments, `delete`), every call site (`call`, `new`, tagged template, decorator; a call may write anything it can reach, which covers `Object.assign`, `defineProperty`, `Reflect.set`, `Date` setters, `RegExp.exec` updating `lastIndex`, `EventEmitter.on`, `push.apply` and every other built-in), and every site that may run code implicitly (property and element reads, which may run getters or Proxy traps; operators that may call `valueOf` or `toString`; template literals, spread, destructuring, `for-of`, `for-in`, `yield`, `await`). Local bindings are included, so this over-counts. `write targets in async functions` is the part of the first column directly inside an async function body; it is not a bound on anything.",
    "",
    "| group | async functions | awaits | Promise combinators | write targets | write targets in async functions | call sites | implicit-call sites | upper bound |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...all.map((r) =>
      `| ${r.name} | ${r.races.asyncFunctions} | ${r.races.awaits} | ${r.races.combinators} | ${r.races.writeTargets} | ${r.races.writeTargetsInAsync} | ${r.races.callSites} | ${r.races.implicitCallSites} | ${total(r)} |`),
    "",
    "## Built-ins by object (self-host set)",
    "",
    "This is U12's list. Uses resolved by the type checker, grouped by object, with every declaration of a symbol considered. Rows without members are global functions and values used directly (`parseInt`, `Boolean`). A member `[computed]` means a computed key on a value of that type: any member of that object may be reached.",
    "",
    "| object | uses | members |",
    "| --- | ---: | --- |",
    ...objects.map(([o, e]) => `| ${cell(o)} | ${e.uses} | ${cell([...e.members].sort().join(", "))} |`),
    "",
    "## Possible built-ins on untyped receivers (self-host set)",
    "",
    "Members read on values the checker cannot type (`any` in JavaScript files), including destructuring from them, whose name is a member of some ECMAScript built-in or Node API. Each row counts every built-in that has a member of that name as possibly used. `[computed]` counts computed keys on untyped values, each of which may reach any member of anything.",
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

const mergeInto = (acc: GroupResult, r: GroupResult): GroupResult => {
  const merge = (a: Counts, b: Counts): void => b.forEach((v, k) => bump(a, k, v));
  merge(acc.syntax, r.syntax);
  merge(acc.erased, r.erased);
  merge(acc.features, r.features);
  merge(acc.builtins, r.builtins);
  merge(acc.nodeApis, r.nodeApis);
  merge(acc.untypedMembers, r.untypedMembers);
  acc.starts.push(...r.starts);
  (acc as { files: number }).files += r.files;
  (Object.keys(acc.races) as (keyof RaceCounts)[]).forEach((k) => {
    acc.races[k] += r.races[k];
  });
  return acc;
};

const main = (): void => {
  const selfEntries = [...packageEntries("tsnc"), ...packageEntries("tsm"), ...packageEntries("intrinsics"), ...packageEntries("runtime")];
  const graph = walkGraph(selfEntries);
  const harnessEntries = listTs(join(repo, "harness")).filter((p) => !p.includes(`${sep}suite${sep}`) && !p.includes(`${sep}seed${sep}`));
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

main();
