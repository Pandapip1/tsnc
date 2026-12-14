import ts from "typescript";

export type Binding = { readonly name: string; readonly node: ts.Node; readonly plainFunction: boolean };

export type Scope = "block" | "top" | "module";

export type TargetType = "simple" | "web-compat" | "invalid";

export const hasModifier = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === kind);

export const isAsync = (node: ts.Node): boolean => hasModifier(node, ts.SyntaxKind.AsyncKeyword);

export const isStatic = (node: ts.Node): boolean => hasModifier(node, ts.SyntaxKind.StaticKeyword);

export const isGenerator = (node: ts.FunctionLikeDeclaration): boolean => node.asteriskToken !== undefined;

const typeScriptOnlyKinds: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.ModuleDeclaration,
  ts.SyntaxKind.ImportEqualsDeclaration,
  ts.SyntaxKind.NamespaceExportDeclaration,
  ts.SyntaxKind.TypeParameter,
  ts.SyntaxKind.Decorator,
  ts.SyntaxKind.IndexSignature,
]);

export const isTypeScriptOnly = (node: ts.Node): boolean => {
  if (typeScriptOnlyKinds.has(node.kind) || ts.isTypeNode(node)) return true;
  if (hasModifier(node, ts.SyntaxKind.DeclareKeyword)) return true;
  if (ts.isClassElement(node) && hasModifier(node, ts.SyntaxKind.AbstractKeyword)) return true;
  if (ts.isFunctionLike(node) && "body" in node && node.body === undefined && !ts.isArrowFunction(node)) {
    return ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isAccessor(node);
  }
  if (ts.isImportDeclaration(node)) return node.importClause?.isTypeOnly === true;
  if (ts.isExportDeclaration(node)) return node.isTypeOnly;
  if (ts.isExportAssignment(node)) return node.isExportEquals === true;
  if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) return node.isTypeOnly;
  return false;
};

const containsJavaScript: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.ModuleDeclaration,
  ts.SyntaxKind.Decorator,
]);

export const carriesNoJavaScript = (node: ts.Node): boolean =>
  !(containsJavaScript.has(node.kind) && !hasModifier(node, ts.SyntaxKind.DeclareKeyword)) && isTypeScriptOnly(node);

export const isThisParameter = (parameter: ts.ParameterDeclaration): boolean =>
  ts.isIdentifier(parameter.name) && parameter.name.text === "this";

export const jsParameters = (parameters: readonly ts.ParameterDeclaration[]): readonly ts.ParameterDeclaration[] =>
  parameters.filter((parameter) => !isThisParameter(parameter));

export const boundNames = (name: ts.BindingName): readonly Binding[] => {
  if (ts.isIdentifier(name)) return [{ name: name.text, node: name, plainFunction: false }];
  return name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundNames(element.name)));
};

export const parameterNames = (parameters: readonly ts.ParameterDeclaration[]): readonly Binding[] =>
  jsParameters(parameters).flatMap((parameter) => boundNames(parameter.name));

export const isLexicalList = (list: ts.VariableDeclarationList): boolean => (list.flags & ts.NodeFlags.BlockScoped) !== 0;

export const isUsingList = (list: ts.VariableDeclarationList): boolean => (list.flags & ts.NodeFlags.Using) !== 0;

export const isAwaitUsingList = (list: ts.VariableDeclarationList): boolean =>
  (list.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing;

export const isConstantList = (list: ts.VariableDeclarationList): boolean =>
  (list.flags & (ts.NodeFlags.Const | ts.NodeFlags.Using)) !== 0;

const listNames = (list: ts.VariableDeclarationList): readonly Binding[] =>
  list.declarations.flatMap((declaration) => boundNames(declaration.name));

const functionBinding = (node: ts.FunctionDeclaration): readonly Binding[] =>
  node.name === undefined
    ? [{ name: "*default*", node, plainFunction: false }]
    : [{ name: node.name.text, node: node.name, plainFunction: !isAsync(node) && !isGenerator(node) }];

const classBinding = (node: ts.ClassDeclaration): readonly Binding[] =>
  node.name === undefined ? [{ name: "*default*", node, plainFunction: false }] : [{ name: node.name.text, node: node.name, plainFunction: false }];

export const unwrapLabels = (statement: ts.Statement): ts.Statement =>
  ts.isLabeledStatement(statement) ? unwrapLabels(statement.statement) : statement;

export const isIterationStatement = (statement: ts.Statement): boolean =>
  ts.isForStatement(statement) ||
  ts.isForInStatement(statement) ||
  ts.isForOfStatement(statement) ||
  ts.isWhileStatement(statement) ||
  ts.isDoStatement(statement);

export const isLabelledFunction = (statement: ts.Statement): boolean =>
  ts.isLabeledStatement(statement) && ts.isFunctionDeclaration(unwrapLabels(statement));

const importBindings = (node: ts.ImportDeclaration): readonly Binding[] => {
  const clause = node.importClause;
  if (clause === undefined || clause.isTypeOnly) return [];
  const named = clause.namedBindings;
  const defaultName: readonly Binding[] = clause.name === undefined ? [] : [{ name: clause.name.text, node: clause.name, plainFunction: false }];
  if (named === undefined) return defaultName;
  if (ts.isNamespaceImport(named)) return [...defaultName, { name: named.name.text, node: named.name, plainFunction: false }];
  return [
    ...defaultName,
    ...named.elements.filter((element) => !element.isTypeOnly).map((element) => ({ name: element.name.text, node: element.name, plainFunction: false })),
  ];
};

export const importBoundNames = importBindings;

export const lexicallyDeclaredNames = (statements: readonly ts.Statement[], scope: Scope): readonly Binding[] =>
  statements.flatMap((statement): readonly Binding[] => {
    if (isTypeScriptOnly(statement)) return [];
    if (ts.isVariableStatement(statement)) return isLexicalList(statement.declarationList) ? listNames(statement.declarationList) : [];
    if (ts.isClassDeclaration(statement)) return classBinding(statement);
    if (ts.isFunctionDeclaration(statement)) return scope === "top" ? [] : functionBinding(statement);
    if (ts.isLabeledStatement(statement)) {
      const item = unwrapLabels(statement);
      return scope !== "top" && ts.isFunctionDeclaration(item) && !isTypeScriptOnly(item) ? functionBinding(item) : [];
    }
    if (scope === "module" && ts.isImportDeclaration(statement)) return importBindings(statement);
    if (scope === "module" && ts.isExportAssignment(statement)) return [{ name: "*default*", node: statement, plainFunction: false }];
    return [];
  });

export const varDeclaredNamesOfStatement = (statement: ts.Statement): readonly Binding[] => {
  if (isTypeScriptOnly(statement)) return [];
  if (ts.isVariableStatement(statement)) return isLexicalList(statement.declarationList) ? [] : listNames(statement.declarationList);
  if (ts.isBlock(statement)) return varDeclaredNames(statement.statements, "block");
  if (ts.isIfStatement(statement)) {
    return [
      ...varDeclaredNamesOfStatement(statement.thenStatement),
      ...(statement.elseStatement === undefined ? [] : varDeclaredNamesOfStatement(statement.elseStatement)),
    ];
  }
  if (ts.isForStatement(statement)) {
    const init = statement.initializer;
    const head = init !== undefined && ts.isVariableDeclarationList(init) && !isLexicalList(init) ? listNames(init) : [];
    return [...head, ...varDeclaredNamesOfStatement(statement.statement)];
  }
  if (ts.isForInStatement(statement) || ts.isForOfStatement(statement)) {
    const init = statement.initializer;
    const head = ts.isVariableDeclarationList(init) && !isLexicalList(init) ? listNames(init) : [];
    return [...head, ...varDeclaredNamesOfStatement(statement.statement)];
  }
  if (ts.isWhileStatement(statement) || ts.isDoStatement(statement) || ts.isWithStatement(statement)) {
    return varDeclaredNamesOfStatement(statement.statement);
  }
  if (ts.isLabeledStatement(statement)) {
    return ts.isFunctionDeclaration(statement.statement) ? [] : varDeclaredNamesOfStatement(statement.statement);
  }
  if (ts.isSwitchStatement(statement)) return statement.caseBlock.clauses.flatMap((clause) => varDeclaredNames(clause.statements, "block"));
  if (ts.isTryStatement(statement)) {
    return [
      ...varDeclaredNames(statement.tryBlock.statements, "block"),
      ...(statement.catchClause === undefined ? [] : varDeclaredNames(statement.catchClause.block.statements, "block")),
      ...(statement.finallyBlock === undefined ? [] : varDeclaredNames(statement.finallyBlock.statements, "block")),
    ];
  }
  return [];
};

export const varDeclaredNames = (statements: readonly ts.Statement[], scope: Scope): readonly Binding[] =>
  statements.flatMap((statement): readonly Binding[] => {
    if (isTypeScriptOnly(statement)) return [];
    if (scope === "top" && ts.isFunctionDeclaration(statement)) return functionBinding(statement);
    if (scope === "top" && isLabelledFunction(statement)) {
      const item = unwrapLabels(statement);
      return ts.isFunctionDeclaration(item) && !isTypeScriptOnly(item) ? functionBinding(item) : [];
    }
    return varDeclaredNamesOfStatement(statement);
  });

export const typeScriptDeclaredNames = (statements: readonly ts.Statement[]): ReadonlySet<string> =>
  new Set(
    statements.flatMap((statement) => {
      if (
        (ts.isInterfaceDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement) ||
          ts.isEnumDeclaration(statement) ||
          ts.isImportEqualsDeclaration(statement) ||
          ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement)) &&
        statement.name !== undefined &&
        ts.isIdentifier(statement.name)
      ) {
        return [statement.name.text];
      }
      if (ts.isModuleDeclaration(statement) && ts.isIdentifier(statement.name)) return [statement.name.text];
      if (ts.isVariableStatement(statement)) return listNames(statement.declarationList).map((binding) => binding.name);
      if (ts.isImportDeclaration(statement) && statement.importClause !== undefined) {
        const clause = statement.importClause;
        const named = clause.namedBindings;
        return [
          ...(clause.name === undefined ? [] : [clause.name.text]),
          ...(named === undefined ? [] : ts.isNamespaceImport(named) ? [named.name.text] : named.elements.map((element) => element.name.text)),
        ];
      }
      return [];
    }),
  );

export const duplicates = (bindings: readonly Binding[]): readonly Binding[] => {
  const seen = new Set<string>();
  return bindings.filter((binding) => {
    const repeated = seen.has(binding.name);
    seen.add(binding.name);
    return repeated;
  });
};

export const directives = (statements: readonly ts.Statement[]): readonly ts.StringLiteral[] => {
  const prologue: ts.StringLiteral[] = [];
  for (const statement of statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    prologue.push(statement.expression);
  }
  return prologue;
};

export const useStrictDirective = (file: ts.SourceFile, statements: readonly ts.Statement[]): ts.StringLiteral | null =>
  directives(statements).find((literal) => file.text.slice(literal.getStart(file) + 1, literal.getEnd() - 1) === "use strict") ?? null;

export const containsUseStrict = (file: ts.SourceFile, statements: readonly ts.Statement[]): boolean =>
  useStrictDirective(file, statements) !== null;

export const bodyContainsUseStrict = (file: ts.SourceFile, body: ts.ConciseBody | undefined): boolean =>
  body !== undefined && ts.isBlock(body) && containsUseStrict(file, body.statements);

export const isSimpleParameterList = (parameters: readonly ts.ParameterDeclaration[]): boolean =>
  jsParameters(parameters).every(
    (parameter) => ts.isIdentifier(parameter.name) && parameter.initializer === undefined && parameter.dotDotDotToken === undefined,
  );

export const skipTypeScriptWrappers = (expression: ts.Expression): ts.Expression =>
  ts.isAsExpression(expression) ||
  ts.isSatisfiesExpression(expression) ||
  ts.isNonNullExpression(expression) ||
  ts.isTypeAssertionExpression(expression) ||
  ts.isExpressionWithTypeArguments(expression)
    ? skipTypeScriptWrappers(expression.expression)
    : expression;

export const isInOptionalChain = (node: ts.Node): boolean => (node.flags & ts.NodeFlags.OptionalChain) !== 0;

export const assignmentTargetType = (expression: ts.Expression, strict: boolean): TargetType => {
  const target = skipTypeScriptWrappers(expression);
  if (ts.isIdentifier(target)) return strict && (target.text === "eval" || target.text === "arguments") ? "invalid" : "simple";
  if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
    return isInOptionalChain(target) ? "invalid" : "simple";
  }
  if (ts.isParenthesizedExpression(target)) {
    const inner = skipTypeScriptWrappers(target.expression);
    return ts.isObjectLiteralExpression(inner) || ts.isArrayLiteralExpression(inner) ? "invalid" : assignmentTargetType(inner, strict);
  }
  if (ts.isCallExpression(target)) {
    const callee = target.expression;
    if (callee.kind === ts.SyntaxKind.SuperKeyword || callee.kind === ts.SyntaxKind.ImportKeyword || isInOptionalChain(target)) return "invalid";
    return strict ? "invalid" : "web-compat";
  }
  return "invalid";
};

export const isLiteralPattern = (expression: ts.Expression): expression is ts.ObjectLiteralExpression | ts.ArrayLiteralExpression => {
  const target = skipTypeScriptWrappers(expression);
  return ts.isObjectLiteralExpression(target) || ts.isArrayLiteralExpression(target);
};

export const propertyNameValue = (name: ts.PropertyName): string | null => {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  if (ts.isNumericLiteral(name)) return String(Number(name.text));
  if (ts.isBigIntLiteral(name)) return BigInt(name.text.slice(0, -1)).toString();
  return null;
};

export type ClassMember =
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration
  | ts.ConstructorDeclaration
  | ts.PropertyDeclaration;

export const propName = (member: ClassMember): string | null =>
  ts.isConstructorDeclaration(member) ? "constructor" : propertyNameValue(member.name);

export const privateName = (member: ts.ClassElement): string | null =>
  member.name !== undefined && ts.isPrivateIdentifier(member.name) ? member.name.text : null;

export const declaredPrivateNames = (node: ts.ClassLikeDeclaration): ReadonlySet<string> =>
  new Set(node.members.flatMap((member) => {
    const name = privateName(member);
    return name === null ? [] : [name];
  }));
