import ts from 'typescript';
import { arrayWrites } from './array-reads.js';
import { hasDate, parameterSort, scalarSort } from './declared-sorts.js';
import { unwrap } from './constant-tables.js';
import { byPlace, declaredName, isArray, isCollection, mapChildren, sortParts } from './ir.js';
import type { Expr, Fn, FunctionArgument, FunctionType, Param, Sort } from './ir.js';
import { resultAnnotation } from './lower-await.js';
import type { Scope } from './loop-inference.js';
import { typedParameter, typedResult } from './lower-arrays.js';
import { convert, marker, parameterName, type Lowering, type Mode, type Signature, type Use } from './lowering.js';
import type { CheckedFunction } from './module-scope.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';
import { declared, declares, early, isFunctionValue, named, strip, type Inner } from './inner-functions.js';

const elsewhere =
  'A function inside a function can be a const, be called at once, or be passed to an array method or to a checked function. It cannot be stored in another way or returned';

const assigns = ({ kind }: ts.BinaryOperatorToken) =>
  kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;

const cannotAssign =
  'A function inside a function cannot assign. Return the new value and assign it where the function is called';

/** What a node writes to, if it is a write: the left side of an assignment, or what `++`, `--` and `delete` change. */
function written(node: ts.Node): ts.Expression | undefined {
  if (ts.isBinaryExpression(node) && assigns(node.operatorToken)) return node.left;
  if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
  )
    return node.operand;
  if (ts.isDeleteExpression(node)) return node.expression;
  // `for (x of xs)` assigns to a variable that is declared elsewhere.
  if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer))
    return node.initializer;
  return;
}

/** Whether only this file can hold the value of a module variable: each use reads or writes a member of it. */
// ponytail: `return list.sort()` gives the array itself. List the methods that do if that is used.
function isPrivate(variable: ts.Symbol, checker: ts.TypeChecker) {
  const at = variable.valueDeclaration;
  if (!at || !ts.isVariableDeclaration(at) || !at.initializer) return false;
  const made = unwrap(at.initializer);
  if (!ts.isObjectLiteralExpression(made) && !ts.isArrayLiteralExpression(made) && !ts.isNewExpression(made))
    return false;
  const alone = (node: ts.Node): boolean =>
    ts.isIdentifier(node) &&
    node !== at.name &&
    node.text === variable.name &&
    checker.getSymbolAtLocation(node) === variable
      ? (ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) &&
        node.parent.expression === node
      : !ts.forEachChild(node, (child) => !alone(child));
  // `export { stash }` has a symbol of its own.
  return (
    !(ts.getCombinedModifierFlags(at) & ts.ModifierFlags.Export) &&
    !exportsName(at, variable.name) &&
    alone(at.getSourceFile())
  );
}

const exportsName = (at: ts.Node, name: string) =>
  at
    .getSourceFile()
    .statements.some(
      (statement) =>
        ts.isExportDeclaration(statement) &&
        !!statement.exportClause &&
        ts.isNamedExports(statement.exportClause) &&
        statement.exportClause.elements.some((e) => (e.propertyName ?? e.name).text === name),
    );

/** What a function writes to in the argument for a parameter, unless the parameter itself gets another value. */
export function changedArgument(
  body: ts.Node,
  param: ts.ParameterDeclaration,
  checker: ts.TypeChecker,
): ts.Expression | undefined {
  const { found, replaced, inParameter } = memberWrites(body, param, checker);
  return found.find(([of]) => inParameter(of) && !replaced.has(of))?.[1];
}

/** What a function writes to through a variable outside of it, if checked code can hold the same object or array. */
export function changedOutside(fn: ts.Node, body: ts.Node, checker: ts.TypeChecker): ts.Expression | undefined {
  return memberWrites(body, undefined, checker).found.find(([given, , object]) => {
    const of = given && given.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(given) : given;
    const at = of?.valueDeclaration;
    if (!of || !at || at.getSourceFile().isDeclarationFile || ts.findAncestor(at, (node) => node === fn)) return false;
    const type = checker.getNonNullableType(checker.getTypeAtLocation(object));
    const platform = type.getSymbol()?.valueDeclaration?.getSourceFile().isDeclarationFile;
    // Checked code cannot read an object such as `document`.
    if (platform && !checker.isArrayType(type) && !checker.isTupleType(type)) return false;
    return !(ts.isIdentifier(unwrap(object)) && isPrivate(of, checker));
  })?.[1];
}

/** The writes to members in a body: the variable where each starts, what it writes to, and the object that has it. */
function memberWrites(body: ts.Node, param: ts.ParameterDeclaration | undefined, checker: ts.TypeChecker) {
  const found: [ts.Symbol | undefined, ts.Expression, ts.Expression][] = [];
  const replaced = new Set<ts.Symbol | undefined>();
  const symbol = (node: ts.Node) =>
    ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
  const inParameter = (of: ts.Symbol | undefined) => {
    const declaration = of?.valueDeclaration;
    return !!declaration && ts.findAncestor(declaration, (at) => at === param || ts.isBlock(at)) === param;
  };
  const root = (node: ts.Expression): ts.Expression => {
    const at = unwrap(node);
    return ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at) ? root(at.expression) : at;
  };
  /** What an assignment to a pattern writes to, as in `[m.id] = ids`. */
  const targets = (node: ts.Expression): ts.Expression[] => {
    const at = unwrap(node);
    if (ts.isArrayLiteralExpression(at)) return at.elements.flatMap(targets);
    if (ts.isObjectLiteralExpression(at))
      return at.properties.flatMap((p) => {
        if (ts.isPropertyAssignment(p)) return targets(p.initializer);
        if (ts.isSpreadAssignment(p)) return targets(p.expression);
        return ts.isShorthandPropertyAssignment(p) ? [p.name] : [];
      });
    if (ts.isSpreadElement(at)) return targets(at.expression);
    // A default, as in `[m.id = 1] = ids`.
    return ts.isBinaryExpression(at) && assigns(at.operatorToken) ? targets(at.left) : [at];
  };
  /** Whether a value is that of a parameter if it has one, as in `m || {}`. */
  const orParameter = (value: ts.Expression | undefined): boolean => {
    const at = value && unwrap(value);
    return (
      !!at &&
      ts.isBinaryExpression(at) &&
      [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(at.operatorToken.kind) &&
      inParameter(symbol(unwrap(at.left)))
    );
  };
  const visit = (node: ts.Node): void => {
    // `var m = { ...m }` gives the parameter `m` another value.
    if (ts.isVariableDeclaration(node) || ts.isBindingElement(node)) {
      const list = node.parent;
      const loop = ts.isForOfStatement(list.parent) || ts.isForInStatement(list.parent);
      const given = ts.isBindingElement(node) || node.initializer || loop;
      if (given && ts.isIdentifier(node.name) && !orParameter(node.initializer)) replaced.add(symbol(node.name));
    }
    const target = written(node);
    for (const to of target ? targets(target) : []) {
      if (ts.isPropertyAccessExpression(to) || ts.isElementAccessExpression(to))
        found.push([symbol(root(to)), to, to.expression]);
      else if (!ts.isIdentifier(to)) found.push([symbol(root(to)), to, to]);
      // `m ??= {}` and `m = m ?? {}` keep an object that is there.
      else if (!ts.isBinaryExpression(node) || !(keeps.has(node.operatorToken.kind) || orParameter(node.right)))
        replaced.add(symbol(to));
    }
    const called = ts.isCallExpression(node) && unwrap(node.expression);
    if (called && ts.isPropertyAccessExpression(called) && arrayWrites.has(called.name.text)) {
      const { expression: array } = called;
      const type = checker.getNonNullableType(checker.getTypeAtLocation(array));
      if (checker.isArrayType(type) || checker.isTupleType(type)) found.push([symbol(root(array)), array, array]);
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return { found, replaced, inParameter };
}

const keeps = new Set([ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken]);

/** Reject what no function inside a function can have, whatever its body is. */
function checkHead(fn: Inner) {
  if (fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) || fn.asteriskToken)
    fail(fn, 'A function that is called where it is written, or passed on, cannot be async or a generator');
  if (fn.typeParameters) fail(fn, 'A function inside a function cannot have type parameters');
  for (const p of fn.parameters) {
    parameterName(p);
    if (p.questionToken) fail(p, 'Only simple required parameters are supported');
  }
}

/** Reject what a body cannot use, here or in a function inside it. `writes` says which writes are refused. */
function checkBody(fn: Inner, body: ts.Node, writes: (target: ts.Expression) => boolean) {
  const check = (node: ts.Node): void => {
    const target = written(node);
    if (target && writes(target)) fail(node, cannotAssign);
    if (ts.isAwaitExpression(node) || ts.isYieldExpression(node))
      fail(node, 'A function inside a function cannot use await or yield');
    // An arrow function has these from the function around it, where the body is lowered.
    const own =
      !ts.isArrowFunction(fn) &&
      (node.kind === ts.SyntaxKind.ThisKeyword ||
        node.kind === ts.SyntaxKind.SuperKeyword ||
        ts.isMetaProperty(node) ||
        (ts.isIdentifier(node) && node.text === 'arguments'));
    if (own) fail(node, `A function inside a function cannot use ${node.getText()}`);
    ts.forEachChild(node, check);
  };
  check(body);
}

/** The clause of the contract of a function that a statement stands for, if it does. */
function clauseOf(checker: ts.TypeChecker, statement: ts.Statement) {
  const call = ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression);
  const clause = call && marker(checker, statement.expression as ts.CallExpression);
  return clause && ['requires', 'ensures', 'decreases'].includes(clause) ? clause : undefined;
}

/**
 * The one expression that a body is, if it is one: the body of an arrow function, or the only `return`. With a checker,
 * the contract of the function does not count.
 */
function single({ body }: Inner, checker?: ts.TypeChecker): ts.Expression | undefined {
  if (body && !ts.isBlock(body)) return body;
  const [only, ...more] = body?.statements.filter((s) => !checker || !clauseOf(checker, s)) ?? [];
  return only && !more.length && ts.isReturnStatement(only) ? only.expression : undefined;
}

/**
 * The one expression that is the body. It is lowered where the function is called, so it can only read. A function of
 * the module comes with a checker. Its body says all that its guarantees do.
 */
function bodyOf(fn: Inner, checker?: ts.TypeChecker): ts.Expression {
  checkHead(fn);
  const value = single(fn, checker);
  if (!value)
    return fail(
      fn.body ?? fn,
      checker
        ? 'This function is passed to a checked function, so its body has to be one expression, or one return of an expression'
        : 'The body of a function inside a function has to be one expression, or one return of an expression. Move a function with statements to the top level of the module',
    );
  checkBody(fn, value, () => true);
  return value;
}

const scalars = ['bigint', 'number', 'float64', 'boolean', 'string'];
export const isScalar = (sort: Param['sort'] | undefined) =>
  typeof sort === 'string' && !isArray(sort) && !isCollection(sort) && scalars.includes(sortParts(sort).base ?? '');

const lowerings = new WeakMap<Lowering, Set<Inner>>();
/** The functions inside the checked one whose calls are being lowered, also in a function that is lowered on its own. */
function active(lowering: Lowering): Set<Inner> {
  const root = lowering.outer ?? lowering;
  const set = lowerings.get(root) ?? new Set();
  lowerings.set(root, set);
  return set;
}

const calls = new WeakMap<Lowering, Set<Inner>>();
/**
 * A comment in a function with a name is checked where a call lowers the body. In a function that nothing calls,
 * nothing would read it, and a false assertion would look checked. So it is an error there.
 */
export function unreadComments(lowering: Lowering) {
  const called = calls.get(lowering);
  const visit = (node: ts.Node, unread: boolean): void => {
    if (unread && ts.isCallExpression(node) && node.expression.getText().startsWith('__rattlescript_js_'))
      fail(
        node,
        'Nothing calls the function that this comment is in, so nothing checks it. Remove it or call the function',
      );
    const fn = node === lowering.declaration ? undefined : declares(node);
    ts.forEachChild(node, (child) => visit(child, unread || (!!fn && !called?.has(fn))));
  };
  visit(lowering.declaration, false);
}

const constant = (e: Expr): boolean =>
  e.kind === 'literal' || ((e.kind === 'convert' || e.kind === 'unary') && e.operand.kind === 'literal');

/**
 * Every expression of a body gets the place of the call, because the body runs there and not where it is written.
 *
 * The engine evaluates the arguments of some calls by their places, such as the fields of an object that are written in
 * another order than its type has. With one place for all, it takes them as they are listed. So a call in the body has
 * to list what it evaluates in the order of the source already. A constant can stand anywhere: the default of a
 * parameter has the place of its declaration.
 */
function moved(e: Expr, loc: Expr['loc'], node: ts.Node): Expr {
  if (e.kind === 'call') {
    const ordered = e.args.filter((arg) => !constant(arg));
    if (ordered.some((arg, i) => i > 0 && byPlace(ordered[i - 1]!.loc, arg.loc) > 0))
      fail(
        node,
        'The function that is used here has a call whose arguments and fields are written in another order than the parameters and the fields of their type. Write them in that order, or store them in constants first',
      );
  }
  return { ...mapChildren(e, (child) => moved(child, loc, node)), loc };
}

/** A call of a function inside the checked one is its body, with the arguments as constants. */
function inline(lowering: Lowering, node: ts.CallExpression, fn: Inner, scope: Scope, mode: Mode, use: Use): Typed {
  if (lowering.projected)
    fail(node, 'A function inside a method or inside a function checked with --isolated is unsupported');
  checkHead(fn);
  const count = fn.parameters.length;
  if (
    node.questionDotToken ||
    node.typeArguments ||
    node.arguments.length !== count ||
    node.arguments.some(ts.isSpreadElement)
  )
    fail(node, `Pass exactly the ${count} arguments that the function declares`);
  const root = lowering.outer ?? lowering;
  calls.set(root, (calls.get(root) ?? new Set()).add(fn));
  const running = active(lowering);
  if (running.has(fn))
    fail(
      node,
      'A function inside a function cannot call itself. Move it to the top level of the module and give it @decreases',
    );
  if (!single(fn)) return expand(lowering, node, fn, scope, mode, use);
  const value = bodyOf(fn);
  // JavaScript evaluates every argument before the body, in the scope of the call.
  const given = node.arguments.map((arg) => {
    const value = lowering.expression(arg, scope, mode);
    // An object, an array or a collection has no value that a name could stand for.
    if (!isScalar(value.sort) || value.object)
      fail(arg, 'An argument of a function inside a function has to be a number, a bigint, a boolean or a string');
    return value;
  });
  const inner = new Map(scope);
  const params = fn.parameters.map((p, i) => {
    const name = lowering.freshCallbackBinding();
    lowering.introduce(p.name as ts.Identifier, inner, true, name);
    const typed = typedParameter(lowering, p, name, given[i]!.sort);
    inner.set(name, typed.sort);
    return { name, typed };
  });
  running.add(fn);
  let result: Typed;
  try {
    result = lowering.expression(value, inner, mode);
  } finally {
    running.delete(fn);
  }
  // A numeric type on the result is an obligation, as for an array callback.
  result = typedResult(lowering, fn, result);
  for (const { typed } of params.toReversed()) result = typed.check?.(result) ?? result;
  const loc = location(node);
  let expr = moved(result.expr, loc, node);
  for (const [i, { name }] of [...params.entries()].toReversed())
    expr = { kind: 'binding', loc, name, value: given[i]!.expr, body: expr };
  return { ...result, expr };
}

const onlyScalars =
  'A function inside a function whose body has statements reads only the numbers, bigints, booleans and strings of the function around it';

/** The declarations of a function that give a name a value: variables, parameters and functions. */
const binds = (d: ts.Declaration) =>
  ts.isVariableDeclaration(d) || ts.isParameter(d) || ts.isBindingElement(d) || ts.isFunctionDeclaration(d);

const within = (node: ts.Node, outer: ts.Node) => node.pos >= outer.pos && node.end <= outer.end;

/**
 * The names of the checked function that a function inside it uses, each with one use: its own, those of the functions
 * inside it, and those of every function of the checked one that it can call. A use in a branch that never runs counts
 * too.
 */
function captures(lowering: Lowering, fn: Inner, found = new Map<ts.Symbol, ts.Identifier>(), seen = new Set<Inner>()) {
  const { checker } = lowering;
  const { declaration: top } = lowering.outer ?? lowering;
  seen.add(fn);
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    ts.forEachChild(node, visit);
    if (!ts.isIdentifier(node)) return;
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    const outside = (d: ts.Declaration) => binds(d) && d !== top && within(d, top) && !within(d, fn);
    if (!symbol || found.has(symbol) || !symbol.declarations?.some(outside)) return;
    found.set(symbol, node);
    const called = named(lowering, node);
    if (called && !seen.has(called)) captures(lowering, called, found, seen);
  };
  visit(fn);
  return found;
}

/**
 * A call of a function inside the checked one whose body has statements. The function is lowered for this call as a
 * function of its own without a contract, whose body the engine runs at the call. What it reads of the functions around
 * it are more parameters, which get the values that the names have when the call runs. So it cannot write to them.
 */
function expand(lowering: Lowering, node: ts.CallExpression, fn: Inner, scope: Scope, mode: Mode, use: Use): Typed {
  const { checker, policy } = lowering;
  const root = lowering.outer ?? lowering;
  if (lowering.methods || root.methods)
    fail(node, 'A function with statements inside a method is unsupported. Move it to the top level of the module');
  if (mode.inContract || mode.inAssertion || mode.quantified || mode.inCallback || root.fn.spec || root.fn.lemma)
    fail(
      node,
      'A function inside a function whose body has statements can only be called in code that runs, and not in a contract, an assertion, the test of a loop or a callback',
    );
  const { body } = fn;
  if (!body || !ts.isBlock(body)) return fail(fn, 'Expected a function with a body');
  for (const statement of body.statements) {
    if (clauseOf(checker, statement))
      fail(
        statement,
        'A function inside a function cannot have a contract. Its calls are checked with its body. Move it to the top level of the module to give it one',
      );
  }
  const read = captures(lowering, fn);
  const outer = (id: ts.Node): boolean => {
    if (!ts.isIdentifier(id)) return false;
    // In `({ x } = o)` the name is that of a field, and the variable that it assigns is its value.
    const symbol = ts.isShorthandPropertyAssignment(id.parent)
      ? checker.getShorthandAssignmentValueSymbol(id.parent)
      : checker.getSymbolAtLocation(id);
    return !!symbol && read.has(symbol);
  };
  // What is written through a field or an index is the object at the start of the path.
  const base = (target: ts.Expression): ts.Expression =>
    ts.isPropertyAccessExpression(target) ||
    ts.isElementAccessExpression(target) ||
    ts.isParenthesizedExpression(target) ||
    ts.isNonNullExpression(target)
      ? base(target.expression)
      : target;
  // A pattern assigns to each name in it.
  const names = (target: ts.Node): boolean => outer(target) || !!ts.forEachChild(target, names);
  checkBody(fn, body, (target) => names(base(target)));
  // JavaScript evaluates every argument before the body, in the scope of the call.
  const params = fn.parameters.map((p, i): Param & { sort: Sort } => {
    const sort = hasDate(checker.getTypeAtLocation(p)) ? undefined : parameterSort(p, checker, policy, true);
    if (!isScalar(sort))
      fail(
        node.arguments[i]!,
        'An argument of a function inside a function has to be a number, a bigint, a boolean or a string',
      );
    return { name: p.name.getText(), sort: sort as Sort };
  });
  const given = node.arguments.map((arg, i) => {
    const value = lowering.expression(arg, scope, mode);
    if (!isScalar(value.sort) || value.object)
      fail(arg, 'An argument of a function inside a function has to be a number, a bigint, a boolean or a string');
    return convert(value, params[i]!.sort, arg);
  });
  // The names that the body reads, with the values that they have at the call.
  const reads: { id: ts.Identifier; from?: string; sort?: Sort }[] = [];
  for (const [symbol, at] of read) {
    const id = ts.getNameOfDeclaration(symbol.valueDeclaration);
    if (!id || !ts.isIdentifier(id)) return fail(at, `${onlyScalars}, and ${at.text} is none of them`);
    const called = named(lowering, at);
    if (called) {
      // A function declaration has its value from the start. A const is marked if its declaration has run.
      if (!ts.isFunctionDeclaration(called) && declared(lowering, at, called, scope)) reads.push({ id });
      continue;
    }
    const from = lowering.irName(at);
    const sort = scope.get(from);
    if (!sort) fail(at, `Unknown or unsupported variable '${at.text}'`);
    const special =
      lowering.dates.has(from) ||
      lowering.collections.has(from) ||
      lowering.mutable.has(from) ||
      lowering.newArrays.has(from) ||
      lowering.unset.has(from) ||
      lowering.guards.has(from) ||
      lowering.ghosts.has(symbol) ||
      lowering.records.has(symbol) ||
      lowering.recordParams.has(symbol) ||
      mode.callbackLocals?.has(symbol) ||
      mode.callbackDeclared?.has(symbol);
    if (special || !isScalar(sort)) fail(at, `${onlyScalars}, and ${at.text} is none of them`);
    reads.push({ id, from, sort: sort as Sort });
  }
  const signature = checker.getSignatureFromDeclaration(fn);
  if (!signature) return fail(fn, 'Missing function signature');
  const result = checker.getReturnTypeOfSignature(signature);
  const returnsVoid = (result.flags & ts.TypeFlags.Void) !== 0;
  if (returnsVoid && !use.statement) fail(node, 'Void functions cannot be used as values');
  const sort = returnsVoid ? 'boolean' : scalarSort(result, fn, resultAnnotation(fn, checker), checker, policy);
  if (!isScalar(sort))
    fail(
      fn,
      'A function inside a function whose body has statements has to return a number, a bigint, a boolean, a string or nothing',
    );
  const own = ts.isFunctionDeclaration(fn)
    ? fn.name?.text
    : ts.isVariableDeclaration(fn.parent)
      ? fn.parent.name.getText()
      : undefined;
  const loc = location(node);
  const locals = (root.fn.locals ??= []);
  // The name is shown up to the first space, where no function of a module has a dot. The rest keeps the functions of
  // each call apart.
  const shown = `${declaredName(root.fn.name)}.${own ?? 'function'}`;
  const name = `${shown} (in ${root.fn.name} ${loc.line}:${loc.column} #${locals.length})`;
  const lowered: Fn = {
    expanded: true,
    lemma: false,
    spec: false,
    ...(returnsVoid && { void: true }),
    loc: location(fn),
    name,
    params,
    sort,
    requires: [],
    ensures: [],
    body: [],
  };
  locals.push(lowered);
  const captured: Signature['captured'] = (inner, known) => {
    inner.outer = root;
    for (const { id, sort: kind } of reads) {
      const local = inner.introduce(id, known, true);
      if (!kind) continue;
      known.set(local, kind);
      lowered.params.push({ name: local, sort: kind });
    }
  };
  const running = active(lowering);
  running.add(fn);
  try {
    lowering.inner({
      declaration: fn as CheckedFunction,
      policy,
      returnsVoid,
      preconditions: 0,
      objects: new Map(),
      fn: lowered,
      captured,
    });
  } finally {
    running.delete(fn);
  }
  const values = reads.flatMap(({ from }): Expr[] => (from ? [{ kind: 'var', name: from, loc }] : []));
  if (lowered.params.length !== given.length + values.length) fail(node, 'Unsupported parameters');
  return { sort, expr: { kind: 'call', loc, name, args: [...given, ...values] } };
}

/** Whether a call is one of a function inside the checked one, or of a function that is written as the callee. */
export function callsInner(lowering: Lowering, node: ts.CallExpression): boolean {
  const callee = strip(node.expression);
  return isFunctionValue(callee) || (ts.isIdentifier(callee) && !!named(lowering, callee));
}

/**
 * A use of a function inside the checked one: a call of it, or a use that has no meaning here. Undefined for any other
 * expression.
 */
export function localFunction(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
  use: Use,
): Typed | undefined {
  if (isFunctionValue(node)) fail(node, elsewhere);
  if (ts.isIdentifier(node)) return named(lowering, node) && fail(node, elsewhere);
  if (!ts.isCallExpression(node)) return;
  const callee = strip(node.expression);
  if (isFunctionValue(callee)) return inline(lowering, node, callee, scope, mode, use);
  const fn = ts.isIdentifier(callee) ? named(lowering, callee) : undefined;
  if (!fn) return;
  if (!declared(lowering, callee as ts.Identifier, fn, scope)) early(callee as ts.Identifier);
  return inline(lowering, node, fn, scope, mode, use);
}

/**
 * The declaration of a function inside the checked one does nothing where it stands. Each use checks the body, because
 * a call takes other bodies than an array method does.
 */
export function innerDeclaration(lowering: Lowering, d: ts.VariableDeclaration | ts.FunctionDeclaration, scope: Scope) {
  const fn = declares(d);
  if (!fn) return false;
  if (lowering.projected)
    fail(d, 'A function inside a method or inside a function checked with --isolated is unsupported');
  if (ts.isVariableDeclaration(d)) {
    if (d.type) fail(d.type, 'Put the types on the parameters and the result of the function, and none on its name');
    // The mark says that the declaration has run. The name has no value of its own.
    lowering.introduce(d.name as ts.Identifier, scope, true);
  }
  return true;
}

const operators = new Set('+ - * / % < <= > >= === !== && || ?? & | ^ << >> >>>'.split(' '));
const prefixes = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.ExclamationToken,
  ts.SyntaxKind.TildeToken,
]);

/**
 * Reject what could make a function that is passed on differ from a function of its arguments: a call, a field, a write
 * or a value that something else can change. Only the forms listed here are let through.
 */
function onlyComputes(lowering: Lowering, node: ts.Expression, scope: Scope, own: Set<string>): void {
  const refuse = (): never =>
    fail(
      node,
      `${node.getText()} is unsupported in a function that is passed to a checked function. Such a function can only compute with its parameters and with the numbers, bigints, booleans and strings of the function around it, without calls, fields and assignments`,
    );
  const each = (...parts: ts.Expression[]) => {
    for (const part of parts) onlyComputes(lowering, part, scope, own);
  };
  if (
    ts.isNumericLiteral(node) ||
    ts.isBigIntLiteral(node) ||
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  )
    return;
  if (ts.isIdentifier(node)) {
    const name = lowering.irName(node);
    if (own.has(name) || isScalar(scope.get(name))) return;
    const symbol = lowering.checker.getSymbolAtLocation(node);
    if (node.text === 'undefined' && symbol && !symbol.declarations?.length) return;
    return refuse();
  }
  if (ts.isParenthesizedExpression(node)) return each(node.expression);
  // An array of the caller that nothing changes. The engine proves that an index is in it for every argument.
  const array = (of: ts.Expression) => {
    const name = ts.isIdentifier(of) ? lowering.irName(of) : '';
    return !own.has(name) && isArray(scope.get(name)) && !lowering.mutable.has(name);
  };
  if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.name.text === 'length')
    return array(node.expression) ? undefined : refuse();
  const element = ts.isNonNullExpression(node) ? node.expression : node;
  if (ts.isElementAccessExpression(element) && !element.questionDotToken && array(element.expression))
    return each(element.argumentExpression);
  if (ts.isPrefixUnaryExpression(node) && prefixes.has(node.operator)) return each(node.operand);
  if (ts.isBinaryExpression(node) && operators.has(node.operatorToken.getText())) return each(node.left, node.right);
  if (ts.isConditionalExpression(node)) return each(node.condition, node.whenTrue, node.whenFalse);
  refuse();
}

const unknownFunction =
  'Cannot find the function that is passed here. Pass an arrow function, a function whose body is one expression, or a function parameter that the contract names with @pure';

/** The function that an argument is, with the scope that its body reads. */
function passed(lowering: Lowering, arg: ts.Expression, scope: Scope): { fn: Inner; scope: Scope } {
  const value = strip(arg);
  if (isFunctionValue(value)) return { fn: value, scope };
  if (!ts.isIdentifier(value)) return fail(arg, unknownFunction);
  const local = named(lowering, value);
  if (local) {
    if (!declared(lowering, value, local, scope)) early(value);
    return { fn: local, scope };
  }
  const target: Signature | undefined = lowering.signatureOf(value);
  const fn = target?.declaration;
  if (
    !target ||
    !fn ||
    target.trusted ||
    target.uncallable ||
    target.methods ||
    target.fn.spec ||
    target.fn.lemma ||
    !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn))
  )
    return fail(arg, unknownFunction);
  if (fn.body && ts.isBlock(fn.body) && fn.body.statements.some((s) => clauseOf(lowering.checker, s) === 'requires'))
    fail(
      arg,
      `${value.text} has a @requires, and nothing proves it for the calls in the function that gets ${value.text}. Pass a function without @requires`,
    );
  // A function of the module reads nothing of the function that passes it.
  return { fn, scope: new Map() };
}

/** What a call passes to a parameter that is a function, whose type has these sorts in this call. */
export function functionArgument(
  lowering: Lowering,
  arg: ts.Expression | undefined,
  type: FunctionType,
  parameter: string,
  scope: Scope,
): FunctionArgument {
  const { checker, declaration, fn: caller } = lowering;
  if (!arg) return fail(declaration, `Pass a function for ${parameter}`);
  if (type.promise || type.void || type.params.some((sort) => isArray(sort) || isCollection(sort)))
    fail(
      arg,
      `A call cannot pass a function for ${parameter}, because its type takes an array, a Set or a Map, or returns nothing`,
    );
  const value = strip(arg);
  const param = ts.isIdentifier(value) ? checker.getSymbolAtLocation(value)?.valueDeclaration : undefined;
  if (param && ts.isParameter(param) && param.parent === declaration) {
    const name = param.name.getText();
    const own = caller.functions?.[name];
    if (!own || JSON.stringify(own) !== JSON.stringify(type))
      fail(
        arg,
        `${name} can only be passed on if the contract names it with @pure and its type is the type of ${parameter}`,
      );
    return { parameter: name };
  }
  if (lowering.projected) fail(arg, 'A function is passed only by a function at the top level of a module');
  const { fn, scope: outer } = passed(lowering, arg, scope);
  const body = bodyOf(fn, outer === scope ? undefined : checker);
  if (fn.parameters.length > type.params.length)
    fail(arg, `The type of ${parameter} gives a function ${type.params.length} arguments, and this one takes more`);
  const inner = new Map(outer);
  // A function of the module reads no name of the caller, but its parameters are still introduced among them. In an
  // empty scope, a parameter would count as a new binding of its name and end what is known about the caller's own.
  const names = outer === scope ? inner : new Map(scope);
  const params = type.params.map((sort, i) => {
    const name = lowering.freshCallbackBinding();
    const p = fn.parameters[i];
    if (p) lowering.introduce(p.name as ts.Identifier, names, true, name);
    inner.set(name, sort as Sort);
    return { name, sort: sort as Sort };
  });
  onlyComputes(lowering, body, inner, new Set(params.map((p) => p.name)));
  const running = active(lowering);
  running.add(fn);
  try {
    const result = lowering.expected(body, inner, { quantified: true, inCallback: true }, type.sort);
    return { params, body: moved(result, location(arg), arg) };
  } finally {
    running.delete(fn);
  }
}
