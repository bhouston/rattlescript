import ts from 'typescript';
import { byPlace, isArray, isCollection, mapChildren, sortParts } from './ir.js';
import type { Expr, FunctionArgument, FunctionType, Param, Sort } from './ir.js';
import type { Scope } from './loop-inference.js';
import { typedParameter, typedResult } from './lower-arrays.js';
import { parameterName, type Lowering, type Mode, type Signature } from './lowering.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';
import { declared, declares, early, isFunctionValue, named, strip, type Inner } from './inner-functions.js';

const elsewhere =
  'A function inside a function can be a const, be called at once, or be passed to an array method or to a checked function. It cannot be stored in another way or returned';

const assigns = ({ kind }: ts.BinaryOperatorToken) =>
  kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;

/** The one expression that is the body. It is lowered where the function is called, so it can only read. */
function bodyOf(fn: Inner): ts.Expression {
  if (fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) || fn.asteriskToken)
    fail(fn, 'A function that is called where it is written, or passed on, cannot be async or a generator');
  if (fn.typeParameters) fail(fn, 'A function inside a function cannot have type parameters');
  for (const p of fn.parameters) {
    parameterName(p);
    if (p.questionToken) fail(p, 'Only simple required parameters are supported');
  }
  const { body } = fn;
  let value: ts.Expression | undefined;
  if (body && !ts.isBlock(body)) value = body;
  else if (body?.statements.length === 1 && ts.isReturnStatement(body.statements[0]!))
    value = body.statements[0].expression;
  if (!value)
    return fail(
      body ?? fn,
      'The body of a function inside a function has to be one expression, or one return of an expression. Move a function with statements to the top level of the module',
    );
  const check = (node: ts.Node): void => {
    const writes =
      (ts.isBinaryExpression(node) && assigns(node.operatorToken)) ||
      ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) ||
      ts.isDeleteExpression(node);
    if (writes)
      fail(
        node,
        'A function inside a function cannot assign. Return the new value and assign it where the function is called',
      );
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
  check(value);
  return value;
}

const scalars = ['bigint', 'number', 'float64', 'boolean', 'string'];
const isScalar = (sort: Param['sort'] | undefined) =>
  typeof sort === 'string' && !isArray(sort) && !isCollection(sort) && scalars.includes(sortParts(sort).base ?? '');

const running = new WeakMap<Lowering, Set<Inner>>();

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
function inline(lowering: Lowering, node: ts.CallExpression, fn: Inner, scope: Scope, mode: Mode): Typed {
  if (lowering.projected)
    fail(node, 'A function inside a method or inside a function checked with --isolated is unsupported');
  const value = bodyOf(fn);
  const count = fn.parameters.length;
  if (
    node.questionDotToken ||
    node.typeArguments ||
    node.arguments.length !== count ||
    node.arguments.some(ts.isSpreadElement)
  )
    fail(node, `Pass exactly the ${count} arguments that the function declares`);
  const active = running.get(lowering) ?? new Set();
  running.set(lowering, active);
  if (active.has(fn))
    fail(
      node,
      'A function inside a function cannot call itself. Move it to the top level of the module and give it @decreases',
    );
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
  active.add(fn);
  let result: Typed;
  try {
    result = lowering.expression(value, inner, mode);
  } finally {
    active.delete(fn);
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

/** Whether a call is one of a function inside the checked one, or of a function that is written as the callee. */
export function callsInner(lowering: Lowering, node: ts.CallExpression): boolean {
  const callee = strip(node.expression);
  return isFunctionValue(callee) || (ts.isIdentifier(callee) && !!named(lowering, callee));
}

/**
 * A use of a function inside the checked one: a call of it, or a use that has no meaning here. Undefined for any other
 * expression.
 */
export function localFunction(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (isFunctionValue(node)) fail(node, elsewhere);
  if (ts.isIdentifier(node)) return named(lowering, node) && fail(node, elsewhere);
  if (!ts.isCallExpression(node)) return;
  const callee = strip(node.expression);
  if (isFunctionValue(callee)) return inline(lowering, node, callee, scope, mode);
  const fn = ts.isIdentifier(callee) ? named(lowering, callee) : undefined;
  if (!fn) return;
  if (!declared(lowering, callee as ts.Identifier, fn, scope)) early(callee as ts.Identifier);
  return inline(lowering, node, fn, scope, mode);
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
  const body = bodyOf(fn);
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
  const active = running.get(lowering) ?? new Set();
  running.set(lowering, active);
  active.add(fn);
  try {
    const result = lowering.expected(body, inner, { quantified: true, inCallback: true }, type.sort);
    return { params, body: moved(result, location(arg), arg) };
  } finally {
    active.delete(fn);
  }
}
