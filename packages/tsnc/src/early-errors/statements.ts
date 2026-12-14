import ts from "typescript";
import { awaitAllowed, forInOfTargetErrors } from "./expressions.js";
import {
  boundNames,
  duplicates,
  isAsync,
  isAwaitUsingList,
  isConstantList,
  isGenerator,
  isIterationStatement,
  isLabelledFunction,
  isLexicalList,
  isTypeScriptOnly,
  isUsingList,
  lexicallyDeclaredNames,
  unwrapLabels,
  varDeclaredNames,
  varDeclaredNamesOfStatement,
  type Binding,
  type Scope,
} from "./semantics.js";
import { clause, error, type Clause, type Context, type EarlyError } from "./types.js";

const block = clause("sec-block-static-semantics-early-errors", "Block: Early Errors");
const lexicalDeclarations = clause("sec-let-and-const-declarations-static-semantics-early-errors", "Let, Const, Using, and Await Using Declarations: Early Errors");
const declarationsGrammar = clause("sec-declarations-and-the-variable-statement", "Declarations and the Variable Statement");
const bindingPatterns = clause("sec-destructuring-binding-patterns", "Destructuring Binding Patterns");
const statementsGrammar = clause("sec-ecmascript-language-statements-and-declarations", "ECMAScript Language: Statements and Declarations");
const ifStatement = clause("sec-if-statement-static-semantics-early-errors", "The if Statement: Early Errors");
const ifFunctions = clause("sec-functiondeclarations-in-ifstatement-statement-clauses", "FunctionDeclarations in IfStatement Statement Clauses");
const doWhile = clause("sec-do-while-statement-static-semantics-early-errors", "The do-while Statement: Early Errors");
const whileStatement = clause("sec-while-statement-static-semantics-early-errors", "The while Statement: Early Errors");
const forStatement = clause("sec-for-statement-static-semantics-early-errors", "The for Statement: Early Errors");
const forInOf = clause("sec-for-in-and-for-of-statements-static-semantics-early-errors", "The for-in, for-of, and for-await-of Statements: Early Errors");
const forInOfGrammar = clause("sec-for-in-and-for-of-statements", "The for-in, for-of, and for-await-of Statements");
const forInInitializers = clause("sec-initializers-in-forin-statement-heads", "Initializers in ForIn Statement Heads");
const continueStatement = clause("sec-continue-statement-static-semantics-early-errors", "The continue Statement: Early Errors");
const breakStatement = clause("sec-break-statement-static-semantics-early-errors", "The break Statement: Early Errors");
const returnStatement = clause("sec-return-statement", "The return Statement");
const throwStatement = clause("sec-throw-statement", "The throw Statement");
const withStatement = clause("sec-with-statement-static-semantics-early-errors", "The with Statement: Early Errors");
const switchStatement = clause("sec-switch-statement-static-semantics-early-errors", "The switch Statement: Early Errors");
const switchGrammar = clause("sec-switch-statement", "The switch Statement");
const labelledStatements = clause("sec-labelled-statements-static-semantics-early-errors", "Labelled Statements: Early Errors");
const labelledGrammar = clause("sec-labelled-statements", "Labelled Statements");
const tryStatement = clause("sec-try-statement-static-semantics-early-errors", "The try Statement: Early Errors");
const duplicateLabels = clause("sec-static-semantics-containsduplicatelabels", "Static Semantics: ContainsDuplicateLabels");
const undefinedBreak = clause("sec-static-semantics-containsundefinedbreaktarget", "Static Semantics: ContainsUndefinedBreakTarget");
const undefinedContinue = clause("sec-static-semantics-containsundefinedcontinuetarget", "Static Semantics: ContainsUndefinedContinueTarget");

export const scopeErrors = (
  statements: readonly ts.Statement[],
  scope: Scope,
  rule: Clause,
  ctx: Context,
): readonly EarlyError[] => {
  const lexical = lexicallyDeclaredNames(statements, scope);
  const annexB = scope === "block" && !ctx.strict;
  const repeated = duplicates(lexical).filter(
    (binding) => !(annexB && lexical.filter((other) => other.name === binding.name).every((other) => other.plainFunction)),
  );
  const lexicalNames = new Set(lexical.map((binding) => binding.name));
  const varClash = varDeclaredNames(statements, scope).filter((binding) => lexicalNames.has(binding.name));
  return [
    ...repeated.map((binding) => error(rule, ctx.file, binding.node, `'${binding.name}' is declared more than once`)),
    ...varClash.map((binding) => error(rule, ctx.file, binding.node, `'${binding.name}' is declared with var and as a lexical binding`)),
  ];
};

const namesIn = (bindings: readonly Binding[], names: ReadonlySet<string>): readonly Binding[] =>
  bindings.filter((binding) => names.has(binding.name));

const nameSet = (bindings: readonly Binding[]): ReadonlySet<string> => new Set(bindings.map((binding) => binding.name));

const isForInOfHead = (list: ts.VariableDeclarationList): boolean =>
  (ts.isForInStatement(list.parent) || ts.isForOfStatement(list.parent)) && list.parent.initializer === list;

const declarationListErrors = (list: ts.VariableDeclarationList, ctx: Context): readonly EarlyError[] => {
  const names = list.declarations.flatMap((declaration) => boundNames(declaration.name));
  const head = isForInOfHead(list);
  const using = isUsingList(list);
  const lexical = isLexicalList(list);
  const rule = head ? forInOf : lexicalDeclarations;
  const lexicalErrors = lexical
    ? [
        ...names.filter((binding) => binding.name === "let").map((binding) => error(rule, ctx.file, binding.node, "'let' cannot be a lexically bound name")),
        ...duplicates(names).map((binding) => error(rule, ctx.file, binding.node, `'${binding.name}' is declared more than once`)),
      ]
    : [];
  const initializerErrors = head
    ? []
    : list.declarations.flatMap((declaration): readonly EarlyError[] => {
        if (declaration.initializer !== undefined) return [];
        if (lexical && isConstantList(list)) return [error(lexicalDeclarations, ctx.file, declaration, "a const or using declaration needs an initializer")];
        return ts.isIdentifier(declaration.name)
          ? []
          : [error(declarationsGrammar, ctx.file, declaration, "a destructuring declaration needs an initializer")];
      });
  const usingErrors = using
    ? list.declarations
        .filter((declaration) => !ts.isIdentifier(declaration.name))
        .map((declaration) => error(declarationsGrammar, ctx.file, declaration.name, "a using declaration binds identifiers only"))
    : [];
  const awaitErrors = isAwaitUsingList(list) ? awaitAllowed(list, ctx, "'await using'") : [];
  return [...lexicalErrors, ...initializerErrors, ...usingErrors, ...awaitErrors];
};

const statementPositionErrors = (statement: ts.Statement, ctx: Context, ifClause: boolean): readonly EarlyError[] => {
  if (isTypeScriptOnly(statement)) return [];
  if (ts.isVariableStatement(statement) && isLexicalList(statement.declarationList)) {
    return [error(statementsGrammar, ctx.file, statement, "a lexical declaration cannot be the body of a statement")];
  }
  if (ts.isClassDeclaration(statement)) return [error(statementsGrammar, ctx.file, statement, "a class declaration cannot be the body of a statement")];
  if (ts.isFunctionDeclaration(statement)) {
    const plain = !isAsync(statement) && !isGenerator(statement);
    if (ifClause && plain && !ctx.strict) return [];
    return [
      error(ifClause && plain ? ifFunctions : statementsGrammar, ctx.file, statement, "a function declaration cannot be the body of a statement here"),
    ];
  }
  return [];
};

const labelledBodyErrors = (statement: ts.Statement, rule: Clause, ctx: Context): readonly EarlyError[] =>
  isLabelledFunction(statement)
    ? [error(rule, ctx.file, statement, "a labelled function declaration cannot be the body of this statement")]
    : [];

const bodyErrors = (statement: ts.Statement, rule: Clause, ctx: Context): readonly EarlyError[] => [
  ...statementPositionErrors(statement, ctx, false),
  ...labelledBodyErrors(statement, rule, ctx),
];

const forHeadErrors = (
  node: ts.ForInStatement | ts.ForOfStatement,
  ctx: Context,
): readonly EarlyError[] => {
  const init = node.initializer;
  const isOf = ts.isForOfStatement(node);
  if (!ts.isVariableDeclarationList(init)) {
    const text = init.getText(ctx.file);
    const letStart = isOf && /^let(?![\p{ID_Continue}$‌‍\\])/u.test(text);
    const asyncOf = isOf && node.awaitModifier === undefined && ts.isIdentifier(init) && text === "async";
    return [
      ...(letStart || asyncOf ? [error(forInOfGrammar, ctx.file, init, `a for-of target cannot start with '${letStart ? "let" : "async"}'`)] : []),
      ...forInOfTargetErrors(init, ctx),
    ];
  }
  const declarations = init.declarations;
  const count = declarations.length === 1 ? [] : [error(forInOfGrammar, ctx.file, init, "a for-in or for-of head declares exactly one binding")];
  const initializerErrors = declarations.flatMap((declaration): readonly EarlyError[] => {
    if (declaration.initializer === undefined) return [];
    const annexB = !isOf && !isLexicalList(init) && !ctx.strict && ts.isIdentifier(declaration.name);
    return annexB ? [] : [error(isOf || isLexicalList(init) ? forInOfGrammar : forInInitializers, ctx.file, declaration, "a for-in or for-of declaration cannot have an initializer")];
  });
  const usingIn = !isOf && isUsingList(init) ? [error(forInOfGrammar, ctx.file, init, "a using declaration cannot be the head of a for-in statement")] : [];
  const lexicalClash = isLexicalList(init)
    ? namesIn(init.declarations.flatMap((declaration) => boundNames(declaration.name)), nameSet(varDeclaredNamesOfStatement(node.statement))).map(
        (binding) => error(forInOf, ctx.file, binding.node, `'${binding.name}' is also declared with var in the loop body`),
      )
    : [];
  return [...count, ...initializerErrors, ...usingIn, ...lexicalClash];
};

const forErrors = (node: ts.ForStatement, ctx: Context): readonly EarlyError[] => {
  const init = node.initializer;
  const clash =
    init !== undefined && ts.isVariableDeclarationList(init) && isLexicalList(init)
      ? namesIn(init.declarations.flatMap((declaration) => boundNames(declaration.name)), nameSet(varDeclaredNamesOfStatement(node.statement))).map(
          (binding) => error(forStatement, ctx.file, binding.node, `'${binding.name}' is also declared with var in the loop body`),
        )
      : [];
  return [...clash, ...bodyErrors(node.statement, forStatement, ctx)];
};

const switchErrors = (node: ts.SwitchStatement, ctx: Context): readonly EarlyError[] => {
  const clauses = node.caseBlock.clauses;
  const statements = clauses.flatMap((each) => [...each.statements]);
  const defaults = clauses.filter(ts.isDefaultClause).slice(1);
  const using = clauses.flatMap((each) =>
    each.statements
      .filter((statement) => ts.isVariableStatement(statement) && isUsingList(statement.declarationList))
      .map((statement) => error(switchStatement, ctx.file, statement, "a using declaration cannot appear directly in a case or default clause")),
  );
  return [
    ...scopeErrors(statements, "block", switchStatement, ctx),
    ...defaults.map((each) => error(switchGrammar, ctx.file, each, "a switch statement has more than one default clause")),
    ...using,
  ];
};

const labelledErrors = (node: ts.LabeledStatement, ctx: Context): readonly EarlyError[] => {
  const name = node.label.text;
  const duplicate = ctx.labels.some((label) => label.name === name)
    ? [error(duplicateLabels, ctx.file, node.label, `label '${name}' is already declared`)]
    : [];
  const item = node.statement;
  const itemErrors = ts.isFunctionDeclaration(item)
    ? isAsync(item) || isGenerator(item)
      ? [error(labelledGrammar, ctx.file, item, "only a plain function declaration can be labelled")]
      : ctx.strict
        ? [error(labelledStatements, ctx.file, item, "a labelled function declaration is not allowed in strict mode code")]
        : []
    : statementPositionErrors(item, ctx, false);
  return [...duplicate, ...itemErrors];
};

const catchErrors = (node: ts.CatchClause, ctx: Context): readonly EarlyError[] => {
  const declaration = node.variableDeclaration;
  if (declaration === undefined) return [];
  const names = boundNames(declaration.name);
  const lexical = nameSet(lexicallyDeclaredNames(node.block.statements, "block"));
  const vars = nameSet(varDeclaredNames(node.block.statements, "block"));
  const annexB = ts.isIdentifier(declaration.name);
  return [
    ...duplicates(names).map((binding) => error(tryStatement, ctx.file, binding.node, `'${binding.name}' is bound more than once`)),
    ...namesIn(names, lexical).map((binding) => error(tryStatement, ctx.file, binding.node, `'${binding.name}' is also declared in the catch block`)),
    ...(annexB ? [] : namesIn(names, vars).map((binding) => error(tryStatement, ctx.file, binding.node, `'${binding.name}' is also declared with var in the catch block`))),
  ];
};

const bindingPatternErrors = (node: ts.ObjectBindingPattern | ts.ArrayBindingPattern, ctx: Context): readonly EarlyError[] => {
  const elements: ts.NodeArray<ts.ArrayBindingElement> = node.elements;
  return elements.flatMap((element, index): readonly EarlyError[] => {
    if (ts.isOmittedExpression(element) || element.dotDotDotToken === undefined) return [];
    const last = index === elements.length - 1 && !elements.hasTrailingComma;
    return [
      ...(last ? [] : [error(bindingPatterns, ctx.file, element, "a rest element must be last, with no trailing comma")]),
      ...(element.initializer === undefined ? [] : [error(bindingPatterns, ctx.file, element, "a rest element cannot have an initializer")]),
      ...(ts.isObjectBindingPattern(node) && !ts.isIdentifier(element.name)
        ? [error(bindingPatterns, ctx.file, element.name, "an object rest element must bind an identifier")]
        : []),
    ];
  });
};

export const checkStatement = (node: ts.Node, ctx: Context): readonly EarlyError[] => {
  if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) return bindingPatternErrors(node, ctx);
  if (ts.isVariableDeclarationList(node)) return declarationListErrors(node, ctx);
  if (ts.isBlock(node) && !ts.isFunctionLike(node.parent) && !ts.isClassStaticBlockDeclaration(node.parent) && !ts.isCatchClause(node.parent)) {
    return scopeErrors(node.statements, "block", block, ctx);
  }
  if (ts.isCatchClause(node)) return [...catchErrors(node, ctx), ...scopeErrors(node.block.statements, "block", block, ctx)];
  if (ts.isIfStatement(node)) {
    return [
      ...statementPositionErrors(node.thenStatement, ctx, true),
      ...labelledBodyErrors(node.thenStatement, ifStatement, ctx),
      ...(node.elseStatement === undefined
        ? []
        : [...statementPositionErrors(node.elseStatement, ctx, true), ...labelledBodyErrors(node.elseStatement, ifStatement, ctx)]),
    ];
  }
  if (ts.isDoStatement(node)) return bodyErrors(node.statement, doWhile, ctx);
  if (ts.isWhileStatement(node)) return bodyErrors(node.statement, whileStatement, ctx);
  if (ts.isForStatement(node)) return forErrors(node, ctx);
  if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
    const awaitErrors = ts.isForOfStatement(node) && node.awaitModifier !== undefined ? awaitAllowed(node.awaitModifier, ctx, "'for await'") : [];
    return [...forHeadErrors(node, ctx), ...bodyErrors(node.statement, forInOf, ctx), ...awaitErrors];
  }
  if (ts.isContinueStatement(node)) {
    if (node.label === undefined) {
      return ctx.continuable ? [] : [error(continueStatement, ctx.file, node, "'continue' must be inside a loop")];
    }
    const name = node.label.text;
    return ctx.labels.some((label) => label.name === name && label.iteration)
      ? []
      : [error(undefinedContinue, ctx.file, node.label, `'continue ${name}' does not name an enclosing loop`)];
  }
  if (ts.isBreakStatement(node)) {
    if (node.label === undefined) {
      return ctx.breakable ? [] : [error(breakStatement, ctx.file, node, "'break' must be inside a loop or switch")];
    }
    const name = node.label.text;
    return ctx.labels.some((label) => label.name === name)
      ? []
      : [error(undefinedBreak, ctx.file, node.label, `'break ${name}' does not name an enclosing statement`)];
  }
  if (ts.isThrowStatement(node)) {
    const keywordEnd = node.getStart(ctx.file) + "throw".length;
    const missing = node.expression.getWidth(ctx.file) === 0;
    return missing || /[\n\r\u2028\u2029]/.test(ctx.file.text.slice(keywordEnd, node.expression.getStart(ctx.file)))
      ? [error(throwStatement, ctx.file, node, "a line terminator cannot follow 'throw'")]
      : [];
  }
  if (ts.isReturnStatement(node)) return ctx.return ? [] : [error(returnStatement, ctx.file, node, "'return' is only allowed in functions")];
  if (ts.isWithStatement(node)) {
    return [
      ...(ctx.strict ? [error(withStatement, ctx.file, node, "'with' is not allowed in strict mode code")] : []),
      ...bodyErrors(node.statement, withStatement, ctx),
    ];
  }
  if (ts.isSwitchStatement(node)) return switchErrors(node, ctx);
  if (ts.isLabeledStatement(node)) return labelledErrors(node, ctx);
  return [];
};

export const isLoopLabel = (node: ts.LabeledStatement): boolean => isIterationStatement(unwrapLabels(node));
