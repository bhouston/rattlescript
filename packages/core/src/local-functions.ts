import ts from 'typescript';
import { arrayWrites } from './array-reads.js';
import {
  arrayType,
  hasDate,
  parameterSort,
  readonlyCollection,
  refuseRestricted,
  scalarAnnotation,
  scalarSort,
} from './declared-sorts.js';
import { unwrap } from './constant-tables.js';
import { builtIn } from './extensions.js';
import { changedParameter } from './field-types.js';
import type { ArraySort, Expr, Fn, FunctionArgument, FunctionType, Param, Shape, Sort, Stmt } from '@verifyscript/ir';
import {
  integerDomain,
  byPlace,
  declaredName,
  isArray,
  isCollection,
  isGeneric,
  mapChildren,
  sortParts,
} from '@verifyscript/ir';
import { constantFits, numericAnnotationName, typeFits } from './jsdoc-numeric.js';
import { isAccess, pureParameters, reflected } from './module-writes.js';
import { parameterType } from './signature-types.js';
import { platformFile } from './library.js';
import { givesPromise, resultAnnotation } from './lower-await.js';
import type { Scope } from './loop-inference.js';
import { typedParameter, typedResult } from './typed-callbacks.js';
import {
  convert,
  executable,
  marker,
  parameterName,
  type Lowering,
  type Mode,
  type Signature,
  type Use,
} from './lowering.js';
import { valueSymbol, type CheckedFunction } from './module-scope.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';
import {
  active,
  calledFunctions,
  noteCall,
  declared,
  declares,
  localAlias,
  early,
  isFunctionValue,
  named,
  strip,
  type Inner,
} from './inner-functions.js';
import { namesOf, isVoidZero } from './scopes.js';
import { pairShape } from './records.js';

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

/** Whether only the file of a constant can reach its list, record or collection, by its name. */
function keepsObject(at: ts.VariableDeclaration, checker: ts.TypeChecker): boolean {
  const { initializer, name } = at;
  const made = initializer && unwrap(initializer);
  const fresh = made && (ts.isObjectLiteralExpression(made) || ts.isArrayLiteralExpression(made) || collects(made));
  if (!fresh || !ts.isIdentifier(name) || !(at.parent.flags & ts.NodeFlags.Const)) return false;
  if (ts.getCombinedModifierFlags(at) & ts.ModifierFlags.Export) return false;
  const own = checker.getSymbolAtLocation(name);
  const type = checker.getTypeAtLocation(name);
  const leaves = (node: ts.Node): boolean => {
    // A method of the object can return the object.
    if (node.kind === ts.SyntaxKind.ThisKeyword) return !!ts.findAncestor(node, (up) => up === made);
    if (!ts.isIdentifier(node) || node.text !== name.text || node === name) return !!ts.forEachChild(node, leaves);
    let { parent } = node;
    if (ts.isShorthandPropertyAssignment(parent) || ts.isExportSpecifier(parent)) return true;
    if (checker.getSymbolAtLocation(node) !== own || ts.isTypeQueryNode(parent)) return false;
    while (unwrap(parent as ts.Expression) === node) ({ parent } = parent);
    if (!ts.isPropertyAccessExpression(parent) && !ts.isElementAccessExpression(parent)) return true;
    // `list.sort()` and `map.set(k, v)` return the object itself.
    const call = parent.parent;
    return ts.isCallExpression(call) && call.expression === parent && !ts.isExpressionStatement(call.parent)
      ? checker.getTypeAtLocation(call) === type
      : false;
  };
  return !leaves(at.getSourceFile());
}

const collectionWrites = new Set(['set', 'add', 'delete', 'clear', 'getOrInsert', 'getOrInsertComputed']);

const collects = (node: ts.Expression) =>
  ts.isNewExpression(node) &&
  ts.isIdentifier(node.expression) &&
  (/^(Weak)?(Map|Set)$|^Date$/.test(node.expression.text) ||
    // `new Float64Array(8)`, and not a view of the memory of something else.
    (node.expression.text.endsWith('Array') && !!node.arguments?.every(ts.isNumericLiteral)));

/** Whether a method of a built-in interface changes its object. Checked code cannot look into a weak collection. */
function changesOwner(owner: string, method: string): boolean {
  if (owner === 'Map' || owner === 'Set') return collectionWrites.has(method);
  if (owner === 'Date' || owner === 'DataView') return method.startsWith('set');
  if (owner.endsWith('ArrayBuffer')) return /^(?:resize|grow|transfer)/.test(method);
  // A typed array also has `set` and `setFromBase64`.
  return owner.endsWith('Array') && (arrayWrites.has(method) || method.startsWith('set'));
}

/** The functions of `Object` and `Reflect` that change their first argument. */
const reflectedWrites = new Set([
  'assign',
  'defineProperties',
  'defineProperty',
  'deleteProperty',
  'set',
  'setPrototypeOf',
]);

/** The object that a call of a built-in function changes, as in `d.setTime(0)` and `Object.assign(o, p)`. */
function changedByCall(node: ts.CallExpression, checker: ts.TypeChecker): ts.Expression | undefined {
  if (reflectedWrites.has(reflected(node) ?? '')) return node.arguments[0];
  const called = unwrap(node.expression);
  if (!isAccess(called)) return;
  // `Date.prototype.setTime.call(d, 0)`
  const inner = unwrap(called.expression);
  const passed = ['call', 'apply'].includes(accessName(called) ?? '') && isAccess(inner);
  const callee = passed ? inner : called;
  const object = passed ? node.arguments[0] : called.expression;
  const name = accessName(callee);
  if (!name || !object) return;
  const type = checker.getNonNullableType(checker.getTypeAtLocation(callee.expression));
  // Without the built-in type only the name says it. Many other objects have an `add` or a `set`, such as the class list
  // in a field of an element.
  const owners = isAccess(unwrap(callee.expression)) ? ['Array', 'Date'] : ['Array', 'Date', 'Map'];
  const named = () => owners.some((owner) => changesOwner(owner, name));
  const changes =
    type.flags & ts.TypeFlags.Any
      ? named()
      : checker.getPropertyOfType(checker.getApparentType(type), name)?.declarations?.some((d) => {
          if (platformFile(d.getSourceFile()))
            return ts.isInterfaceDeclaration(d.parent) && changesOwner(d.parent.name.text, name);
          // `(x as { setTime(time: number): void }).setTime(0)`
          return (ts.isInterfaceDeclaration(d.parent) || ts.isTypeLiteralNode(d.parent)) && named();
        });
  return changes ? object : undefined;
}

const accessName = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression) =>
  ts.isPropertyAccessExpression(node)
    ? node.name.text
    : ts.isStringLiteralLike(node.argumentExpression)
      ? node.argumentExpression.text
      : undefined;

/**
 * What a function writes to in an argument, unless the parameter itself gets another value, or in an object of the
 * module that a caller can have too.
 */
function changedObject(
  fn: CheckedFunction,
  checker: ts.TypeChecker,
  /** Leave out the objects that a caller forgets when it waits for this function. */
  waited: boolean,
): { target: ts.Expression; argument: boolean } | undefined {
  const { body, parameters } = fn;
  const found: [object: ts.Expression, target: ts.Expression, whole: boolean][] = [];
  const replaced = new Set<ts.Symbol | undefined>();
  /** The variables that code gives another value after their declaration. */
  const reassigned = new Set<ts.Symbol | undefined>();
  const symbol = (node: ts.Node) =>
    ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
  const inParameter = (of: ts.Symbol | undefined) => {
    const declaration = of?.valueDeclaration;
    const holder = declaration && ts.findAncestor(declaration, (at) => ts.isParameter(at) || ts.isBlock(at));
    return !!holder && ts.isParameter(holder) && parameters.includes(holder);
  };
  /** Whether a write to `target`, which starts at a name outside of the function, changes an object that a caller can have. */
  const shared = (of: ts.Symbol | undefined, target: ts.Expression, whole: boolean): boolean => {
    const from = of && of.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(of) : of;
    const at = from?.valueDeclaration;
    if (!at || at.getSourceFile().isDeclarationFile || ts.findAncestor(at, (node) => node === fn)) return false;
    const place = unwrap(target);
    const direct = unwrap(whole ? place : (place as ts.PropertyAccessExpression).expression);
    const type = checker.getNonNullableType(checker.getTypeAtLocation(direct));
    const platform = type.getSymbol()?.valueDeclaration;
    // Checked code cannot read an object such as `document`.
    if (!whole && platform && platformFile(platform.getSourceFile()) && !type.getNumberIndexType()) return false;
    return from !== of || !ts.isIdentifier(direct) || !ts.isVariableDeclaration(at) || !keepsObject(at, checker);
  };
  const root = (node: ts.Expression, seen: readonly ts.Node[] = []): ts.Expression => {
    const at = unwrap(node);
    if (isAccess(at)) return root(at.expression, seen);
    const method = ts.isCallExpression(at) && unwrap(at.expression);
    // `map.get(k).id = 9`
    return method &&
      ts.isPropertyAccessExpression(method) &&
      /^(get|at|find|findLast|pop|shift)$/.test(method.name.text) &&
      builtIn(checker.getSymbolAtLocation(method.name)?.valueDeclaration)
      ? root(method.expression, seen)
      : (heldBy(at, seen) ?? at);
  };
  /** Where the object in a local comes from, as in `const d = x as Date`, `const { next } = m` and `for (const x of xs)`. */
  const heldBy = (at: ts.Expression, seen: readonly ts.Node[]): ts.Expression | undefined => {
    if (ts.isBinaryExpression(at) && passesLeft.has(at.operatorToken.kind)) return root(at.left, seen);
    const own = ts.isIdentifier(at) ? symbol(at) : undefined;
    let from: ts.Node | undefined = own?.valueDeclaration;
    if (!from || reassigned.has(own) || !ts.findAncestor(from, (node) => node === fn)) return;
    while (from && ts.isBindingElement(from)) from = from.dotDotDotToken ? undefined : from.parent.parent;
    if (!from || !ts.isVariableDeclaration(from)) return;
    const loop = from.parent.parent;
    const value = ts.isForOfStatement(loop) ? loop.expression : from.initializer;
    return value && !seen.includes(from) ? root(value, [...seen, from]) : undefined;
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
      if (!ts.isIdentifier(to)) found.push([to, to, false]);
      // `m ??= {}` and `m = m ?? {}` keep an object that is there.
      else if (!ts.isBinaryExpression(node) || !(keeps.has(node.operatorToken.kind) || orParameter(node.right)))
        replaced.add(symbol(to));
      if (ts.isIdentifier(to)) reassigned.add(symbol(to));
    }
    const object = ts.isCallExpression(node) && changedByCall(node, checker);
    if (object) found.push([object, object, true]);
    ts.forEachChild(node, visit);
  };
  if (body) visit(body);
  for (const [object, target, whole] of found) {
    if (waited && whole && isForgotten(object, checker)) continue;
    const of = symbol(root(object));
    const argument = inParameter(of);
    if (argument ? !replaced.has(of) : shared(of, target, whole)) return { target, argument };
  }
  return;
}

const passesLeft = new Set([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken]);
const keeps = new Set([ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken]);

/**
 * Whether a caller knows nothing of an object after an `await`. That holds for an object with named fields, apart from
 * the result of a parse, see `refuseKept`. No async function reads a `Date` or a typed array that it passes on. An
 * array, a `Map` or a `Set` that the caller made keeps its values.
 */
function isForgotten(object: ts.Expression, checker: ts.TypeChecker): boolean {
  const at = unwrap(object);
  const type = checker.getNonNullableType(checker.getTypeAtLocation(at));
  const forgotten = (type.isUnion() ? type.types : [type]).every((part) => {
    if (!(part.flags & ts.TypeFlags.Object)) return false;
    const declarations = part.getSymbol()?.declarations ?? [];
    if (declarations.some((d) => platformFile(d.getSourceFile())))
      return /^(?:Date|DataView|(?:Big)?(?:Int|Uint|Float)\d+(?:Clamped)?Array)$/.test(part.symbol.name);
    return part.getProperties().length > 0 && !checker.getIndexInfosOfType(part).length;
  });
  if (!forgotten) return false;
  if (isAccess(at)) return isForgotten(at.expression, checker);
  // Another name can hide the type.
  const from = ts.isIdentifier(at) && checker.getSymbolAtLocation(at)?.valueDeclaration;
  return !!from && ts.isParameter(from);
}

/** Whether the body of a trusted function changes an argument that `refuseChanges` leaves to the callers. */
export const changesArgument = (fn: CheckedFunction, checker: ts.TypeChecker) => !!changedObject(fn, checker, false);

/** Reject a function with `@trusted` that changes an object of its caller, unless the caller forgets it at an `await`. */
export function refuseChanges(fn: CheckedFunction, checker: ts.TypeChecker, start = '') {
  const change = changedObject(fn, checker, givesPromise(fn));
  if (change)
    fail(
      change.target,
      `${start}it changes ${change.target.getText().replace(/\s+/g, ' ')}, and a trusted function cannot change ${change.argument ? 'an argument' : 'an object that a caller can have too'}`,
    );
}

/** Reject what no function inside a function can have, whatever its body is. With `all`, each parameter gets a value. */
function checkHead(fn: Inner, all = false) {
  if (fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) || fn.asteriskToken)
    fail(fn, 'A function that is called where it is written, or passed on, cannot be async or a generator');
  if (fn.typeParameters) fail(fn, 'A function inside a function cannot have type parameters');
  for (const p of fn.parameters) {
    parameterName(p, all && !!p.questionToken);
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
function bodyOf(fn: Inner, checker?: ts.TypeChecker, all = false): ts.Expression {
  checkHead(fn, all);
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

/**
 * A comment in a function with a name is checked where a call lowers the body. In a function that nothing calls,
 * nothing would read it, and a false assertion would look checked. So it is an error there.
 */
export function unreadComments(lowering: Lowering) {
  const called = calledFunctions(lowering);
  const visit = (node: ts.Node, unread: boolean): void => {
    if (unread && ts.isCallExpression(node) && node.expression.getText().startsWith('__verifyscript_js_'))
      fail(
        node,
        'Nothing calls the function that this comment is in, so nothing checks it. Remove it or call the function',
      );
    if (unread && ts.isCallExpression(node)) {
      const name = marker(lowering.checker, node);
      if (
        name === 'assert' ||
        name === 'lemma' ||
        name === 'invariant' ||
        lowering.signatureOf(node.expression)?.fn.lemma
      )
        fail(node, 'No reachable call of this function checks this assertion, lemma or invariant');
    }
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

/** The projection keeps a local arrow in the same top-level function as its calls. */
function isolatedArrow(lowering: Lowering, fn: Inner) {
  const owner = lowering.declaration;
  const declaration = fn.parent;
  if (
    !ts.isVariableDeclaration(declaration) ||
    declaration.initializer !== fn ||
    !ts.isVariableDeclarationList(declaration.parent)
  )
    return false;
  const statement = declaration.parent.parent;
  return (
    !lowering.methods &&
    ts.isFunctionDeclaration(owner) &&
    ts.isSourceFile(owner.parent) &&
    ts.isArrowFunction(fn) &&
    (ts.isBlock(fn.body) || !ts.isArrayLiteralExpression(strip(fn.body))) &&
    ts.isVariableStatement(statement) &&
    statement.parent === owner.body
  );
}

/** A projected arrow may give intermediate computations local names. Check
 * the same expression subset as a concise body, in declaration order. */
function isolatedBody(lowering: Lowering, fn: ts.ArrowFunction, scope: Scope) {
  if (!ts.isBlock(fn.body)) return;
  const own = new Set(fn.parameters.map((p) => lowering.irName(parameterName(p))));
  for (const statement of fn.body.statements) {
    if (ts.isReturnStatement(statement) && statement.expression) {
      onlyComputes(lowering, statement.expression, scope, own);
      continue;
    }
    if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
      for (const d of statement.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) fail(d, 'Use a named constant in an isolated local arrow');
        onlyComputes(lowering, d.initializer, scope, own);
        own.add(lowering.irName(d.name));
      }
      continue;
    }
    fail(statement, 'Use only constants and a return expression in an isolated local arrow');
  }
}

function checkCall(lowering: Lowering, node: ts.CallExpression, fn: Inner, values?: Typed[]) {
  if (lowering.projected && !isolatedArrow(lowering, fn))
    fail(node, 'A function inside a method or inside a function checked with --isolated is unsupported');
  checkHead(fn, !!values);
  const count = fn.parameters.length;
  if (
    !values &&
    (node.questionDotToken ||
      node.typeArguments ||
      node.arguments.length !== count ||
      node.arguments.some(ts.isSpreadElement))
  )
    fail(node, `Pass exactly the ${count} arguments that the function declares`);
  noteCall(lowering, node, fn);
  const running = active(lowering);
  if (running.has(fn))
    fail(
      node,
      'A function inside a function cannot call itself. Move it to the top level of the module and give it @decreases',
    );
  return running;
}

/** A single tuple literal returned by a local function. Evaluate all elements, including those without a binding. */
export function inlineTuple(lowering: Lowering, node: ts.CallExpression, scope: Scope) {
  const callee = strip(node.expression);
  if (!ts.isIdentifier(callee)) return;
  const fn = named(lowering, callee);
  const body = fn && single(fn);
  if (!fn || fn.parameters.length || !body || !ts.isArrayLiteralExpression(body)) return;
  const sort = pairShape(resultAnnotation(fn, lowering.checker), lowering.checker, lowering.policy);
  if (!sort) return;
  if (!declared(lowering, callee, fn, scope)) early(callee);
  const running = checkCall(lowering, node, fn);
  checkBody(fn, body, () => true);
  if (sort.length !== body.elements.length) fail(body, 'Return one value for each tuple element');
  const name = lowering.freshCallbackBinding();
  const loc = location(node);
  running.add(fn);
  try {
    const made = body.elements.map((item, i): Stmt => {
      const field = sort[i]!;
      if (
        typeof field.sort !== 'string' ||
        field.refinement ||
        ts.isSpreadElement(item) ||
        ts.isOmittedExpression(item)
      )
        return fail(item, 'Return scalar values without numeric refinements, holes or spreads in the tuple');
      const expr = moved(lowering.expected(item, scope, executable, field.sort), loc, node);
      const part = name + '.' + field.name;
      scope.set(part, field.sort);
      return { kind: 'const', name: part, expr, loc, calls: true };
    });
    return { made, path: { name, sort } };
  } finally {
    running.delete(fn);
  }
}

/**
 * A call of a function inside the checked one is its body, with the arguments as constants. A built-in function that
 * calls it gives the `values` of the arguments. Then a body that calls another function gets no object or array.
 */
export function inline(
  lowering: Lowering,
  node: ts.CallExpression,
  fn: Inner,
  scope: Scope,
  mode: Mode,
  use: Use,
  values?: Typed[],
): Typed {
  const running = checkCall(lowering, node, fn, values);
  if (lowering.projected && ts.isArrowFunction(fn)) isolatedBody(lowering, fn, scope);
  const calls = (at: ts.Node): boolean =>
    (ts.isCallExpression(at) && (callsInner(lowering, at) || !!lowering.signatureOf(at.expression))) ||
    !!ts.forEachChild(at, calls);
  // A scalar binding cannot hold an array. Use the expanded function's array inputs
  // for a direct call even if its body consists of a single expression.
  if (
    !single(fn) ||
    (values && calls(fn.body!)) ||
    (!values && fn.parameters.some((p) => readonlyInput(p, lowering.checker)))
  )
    return expand(lowering, node, fn, scope, mode, use, values);
  const value = bodyOf(fn, undefined, !!values);
  if (lowering.projected)
    onlyComputes(lowering, value, scope, new Set(fn.parameters.map((p) => lowering.irName(parameterName(p)))));
  // JavaScript evaluates every argument before the body, in the scope of the call.
  const given =
    values ??
    node.arguments.map((arg) => {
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
  'A function inside a function whose body has statements reads only the numbers, bigints, booleans and strings, required scalar records, readonly scalar arrays and readonly sets of the function around it';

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

/** Only the plain, unchanged array inputs have an array value that can cross
 * the expanded call unchanged. Exclude views, optional inputs and refinements. */
function readonlyInput(param: ts.Node | undefined, checker: ts.TypeChecker) {
  if (!param || !ts.isParameter(param) || param.questionToken || param.initializer || param.dotDotDotToken)
    return false;
  const array = arrayType(parameterType(param, checker), checker);
  return (
    array?.readonly &&
    [
      ts.SyntaxKind.NumberKeyword,
      ts.SyntaxKind.BigIntKeyword,
      ts.SyntaxKind.BooleanKeyword,
      ts.SyntaxKind.StringKeyword,
    ].includes(array.element.kind)
  );
}

/**
 * A call of a function inside the checked one whose body has statements. The function is lowered for this call as a
 * function of its own without a contract, whose body the engine runs at the call. What it reads of the functions around
 * it are more parameters, which get the values that the names have when the call runs. So it cannot write to them.
 */
function expand(
  lowering: Lowering,
  node: ts.CallExpression,
  fn: Inner,
  scope: Scope,
  mode: Mode,
  use: Use,
  values?: Typed[],
): Typed {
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
  if (!body) return fail(fn, 'Expected a function with a body');
  for (const statement of ts.isBlock(body) ? body.statements : []) {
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
  checkBody(fn, body, (target) => {
    const owner = base(target);
    const binding = ts.isIdentifier(owner) && checker.getSymbolAtLocation(owner)?.valueDeclaration;
    if (
      (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) &&
      binding &&
      ts.isParameter(binding) &&
      binding.parent === fn
    )
      fail(
        target,
        'Move a function that writes to an object parameter to the top level, or return the new value and assign it in the caller',
      );
    return names(owner);
  });
  // JavaScript evaluates every argument before the body, in the scope of the call.
  const params = fn.parameters.map((p, i): Param & { sort: Sort | ArraySort } => {
    const sort = hasDate(checker.getTypeAtLocation(p)) ? undefined : parameterSort(p, checker, policy, true);
    if (isArray(sort) && !values && readonlyInput(p, checker)) return { name: p.name.getText(), sort };
    if (!isScalar(sort))
      fail(
        node.arguments[i] ?? p,
        'An argument of a function inside a function has to be a number, a bigint, a boolean or a string',
      );
    return { name: p.name.getText(), sort: sort as Sort };
  });
  const given = (values ?? node.arguments).map((from, i) => {
    const arg = values ? fn.parameters[i]! : node.arguments[i]!;
    const expected = params[i]!.sort;
    if (isArray(expected)) {
      if (!ts.isIdentifier(arg)) return fail(arg, 'Pass an unchanged readonly array parameter by name');
      const name = lowering.irName(arg);
      const declaration = checker.getSymbolAtLocation(arg)?.valueDeclaration;
      if (
        !readonlyInput(declaration, checker) ||
        scope.get(name) !== expected ||
        lowering.mutable.has(name) ||
        !lowering.fn.params.some((p) => p.name === name && p.sort === expected && !p.typed && !p.when)
      )
        return fail(arg, 'Pass an unchanged readonly array parameter by name');
      return { kind: 'var', name, loc: location(arg) } as Expr;
    }
    const value = 'expr' in from ? from : lowering.expression(arg as ts.Expression, scope, mode);
    if (!isScalar(value.sort) || value.object)
      fail(arg, 'An argument of a function inside a function has to be a number, a bigint, a boolean or a string');
    return convert(value, expected, arg);
  });
  // The names that the body reads, with the values that they have at the call.
  const reads: { id: ts.Identifier; from?: string; sort?: Sort | ArraySort }[] = [];
  const recordReads: {
    id: ts.Identifier;
    symbol: ts.Symbol;
    name: string;
    sort: Shape;
    fields: { name: string; sort: Sort }[];
  }[] = [];
  const sets: { id: ts.Identifier; input: Param }[] = [];
  for (const [symbol, at] of read) {
    const id = ts.getNameOfDeclaration(symbol.valueDeclaration);
    if (!id || !ts.isIdentifier(id)) return fail(at, `${onlyScalars}, and ${at.text} is none of them`);
    const called = named(lowering, at);
    if (called) {
      // A function declaration has its value from the start. A const is marked if its declaration has run.
      if (!ts.isFunctionDeclaration(called) && declared(lowering, at, called, scope)) reads.push({ id });
      continue;
    }
    // Keep the record's original binding and supply each scalar slot separately.
    // Nested objects, optional inputs and discriminated alternatives need guards
    // that this expansion cannot reconstruct.
    const record = lowering.recordParams.get(symbol);
    const declaration = symbol.valueDeclaration;
    if (
      record &&
      declaration &&
      ts.isParameter(declaration) &&
      declaration.parent === lowering.declaration &&
      !record.array &&
      !record.index &&
      !record.kinds &&
      !record.nil &&
      !record.when &&
      !record.indexed &&
      !changedParameter(declaration) &&
      typeof record.sort !== 'string'
    ) {
      const fields = record.sort.map((field) => {
        const name = record.name + '.' + field.name;
        if (
          typeof field.sort !== 'string' ||
          !isScalar(field.sort) ||
          Object.keys(field).some((k) => k !== 'name' && k !== 'sort') ||
          !lowering.fn.params.some((p) => p.name === name && p.sort === field.sort && !p.when)
        )
          return fail(at, 'Capture only a required record with plain scalar fields in a local function');
        return { name: field.name, sort: field.sort };
      });
      recordReads.push({ id, symbol, name: record.name, sort: record.sort, fields });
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
    if (
      !special &&
      isArray(sort) &&
      readonlyInput(symbol.valueDeclaration, checker) &&
      lowering.fn.params.some((p) => p.name === from && p.sort === sort && !p.typed && !p.when)
    ) {
      reads.push({ id, from, sort });
      continue;
    }
    if (
      !special &&
      isArray(sort) &&
      declaration &&
      ts.isParameter(declaration) &&
      !changedParameter(declaration) &&
      readonlyCollection(parameterType(declaration, checker), checker)
    ) {
      const input = lowering.fn.params.find(
        (p) => p.set && p.name === from && p.sort === sort && !p.when && !p.refinement,
      );
      if (input) {
        sets.push({ id, input });
        continue;
      }
    }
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
    for (const { id, symbol, sort, fields } of recordReads) {
      const name = inner.introduce(id, known, true);
      inner.recordParams.set(symbol, { name, sort });
      for (const field of fields) {
        const slot = name + '.' + field.name;
        known.set(slot, field.sort);
        lowered.params.push({ name: slot, sort: field.sort });
      }
    }
    // The array of the set's values needs the set marker for has and size.
    for (const { id, input } of sets) {
      const name = inner.introduce(id, known, true);
      known.set(name, input.sort);
      lowered.params.push({ ...input, name });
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
  const known = reads.flatMap(({ from }): Expr[] => (from ? [{ kind: 'var', name: from, loc }] : []));
  for (const { name, fields } of recordReads)
    for (const field of fields) known.push({ kind: 'var', name: name + '.' + field.name, loc });
  for (const { input } of sets) known.push({ kind: 'var', name: input.name, loc });
  if (lowered.params.length !== given.length + known.length) fail(node, 'Unsupported parameters');
  return { sort, expr: { kind: 'call', loc, name, args: [...given, ...known] } };
}

/** The scalar slot of a field on a private function declaration. */
export function localFunctionField(lowering: Lowering, node: ts.Expression) {
  if (!ts.isPropertyAccessExpression(node) || !ts.isIdentifier(node.expression) || !ts.isIdentifier(node.name)) return;
  const key = node.name.text;
  if (key in Function.prototype || key === 'prototype') return;
  const fn = named(lowering, node.expression);
  if (!fn || !ts.isFunctionDeclaration(fn) || !fn.name || fn.parent !== lowering.declaration.body) return;
  // A direct call gives the function no access to its receiver. No alias can
  // mutate the field, and a read in another function could outlive the store.
  const symbol = lowering.checker.getSymbolAtLocation(fn.name);
  for (const use of namesOf(fn.getSourceFile()).get(fn.name.text) ?? []) {
    if (use === fn.name || valueSymbol(use, lowering.checker) !== symbol) continue;
    const parent = use.parent;
    if (ts.isCallExpression(parent) && parent.expression === use) continue;
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === use &&
      ts.findAncestor(parent, ts.isFunctionLike) === lowering.declaration
    )
      continue;
    fail(use, 'A local function with properties cannot escape or be captured');
  }
  return '#function' + fn.pos + '.' + key;
}

/** Whether a call is one of a function inside the checked one, or of a function that is written as the callee. */
export function callsInner(lowering: Lowering, node: ts.CallExpression): boolean {
  const callee = strip(node.expression);
  return isFunctionValue(callee) || (ts.isIdentifier(callee) && !!named(lowering, callee));
}

/** A closure returned by a function can be observed as a value, without running its body. */
export function returnsClosure(node: Lowering['declaration'], checker: ts.TypeChecker) {
  if (!ts.isFunctionDeclaration(node) || !node.body || node.asteriskToken || givesPromise(node)) return false;
  const type = resultAnnotation(node, checker);
  return (
    !!type &&
    ts.isFunctionTypeNode(type) &&
    node.body.statements.some((s) => {
      if (!ts.isReturnStatement(s) || !s.expression) return false;
      if (isFunctionValue(s.expression)) return true;
      if (!ts.isIdentifier(s.expression)) return false;
      const declaration = checker.getSymbolAtLocation(s.expression)?.valueDeclaration;
      return !!declaration && ts.isVariableDeclaration(declaration) && !!declares(declaration);
    })
  );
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
  if (
    (isFunctionValue(node) || ts.isIdentifier(node)) &&
    ts.isReturnStatement(node.parent) &&
    node.parent.parent === lowering.declaration.body &&
    lowering.fn.ensures.some((post) => !post.refinement) &&
    returnsClosure(lowering.declaration, lowering.checker)
  ) {
    const fn = ts.isIdentifier(node) ? named(lowering, node) : node;
    if (!fn || ts.isFunctionDeclaration(fn)) return fail(node, elsewhere);
    if (ts.isIdentifier(node) && !declared(lowering, node, fn, scope)) early(node);
    const body = bodyOf(fn);
    onlyComputes(lowering, body, scope, new Set(fn.parameters.map((p) => lowering.irName(parameterName(p)))));
    // Evaluating the literal creates a callable. Give it an arbitrary identity and no call contract.
    const loc = location(node);
    const operand: Expr = { kind: 'var', name: 'result', loc };
    return {
      sort: 'unknown',
      expr: {
        kind: 'external',
        receiver: '',
        args: [],
        loc,
        spec: {
          name: ts.isArrowFunction(fn) ? 'arrow function' : 'function expression',
          sort: 'unknown',
          fields: new Set(),
          params: [],
          float64: true,
          requires: [],
          ensures: [{ kind: 'test', test: 'typeof', of: 'function', operand, loc }],
        },
      },
    };
  }
  if (isFunctionValue(node)) fail(node, elsewhere);
  if (ts.isIdentifier(node)) return named(lowering, node) && fail(node, elsewhere);
  const field = localFunctionField(lowering, node);
  if (field) {
    const sort = scope.get(field);
    if (!sort || isArray(sort) || isCollection(sort)) fail(node, 'Set this local function property before reading it');
    return { sort, expr: { kind: 'var', name: field, loc: location(node) } };
  }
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
  const fn = declares(d) ?? localAlias(lowering, d);
  if (!fn) return false;
  if (lowering.projected && !isolatedArrow(lowering, fn))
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
      `${node.getText()} is unsupported in a function that is passed to a checked function. Such a function can only compute with its parameters and with the numbers, bigints, booleans and strings of the function around it, including scalar fields of record parameters. Only supported Math calls and collection lookups are allowed, with no assignments`,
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
    node.kind === ts.SyntaxKind.NullKeyword ||
    isVoidZero(node)
  )
    return;
  if (ts.isIdentifier(node)) {
    const name = lowering.irName(node);
    if (own.has(name) || isScalar(scope.get(name))) return;
    const symbol = lowering.checker.getSymbolAtLocation(node);
    if (node.text === 'undefined' && symbol && !symbol.declarations?.length) return;
    return refuse();
  }
  // Only the surrounding function's collection parameters have a stable snapshot at this call.
  const collection = (receiver: ts.Expression) => {
    if (!ts.isIdentifier(receiver)) return;
    const param = lowering.checker.getSymbolAtLocation(receiver)?.valueDeclaration;
    if (!param || !ts.isParameter(param) || param.parent !== lowering.declaration) return;
    if (lowering.isSet(receiver)) return 'set';
    if (lowering.mapNamed(receiver)) return 'map';
  };
  // These exact intrinsics are deterministic for all numeric inputs, including
  // NaN and signed zero. The usual math lowering still checks arity and types.
  if (ts.isCallExpression(node) && !ts.isOptionalChain(node) && ts.isPropertyAccessExpression(node.expression)) {
    const { expression, name } = node.expression;
    const captured = collection(expression);
    if (captured && (name.text === 'has' || (captured === 'map' && name.text === 'get')))
      return each(...node.arguments);
    if (
      ts.isIdentifier(expression) &&
      expression.text === 'Math' &&
      builtIn(lowering.checker.getSymbolAtLocation(expression)?.valueDeclaration) &&
      ['abs', 'sign', 'min', 'max', 'floor', 'ceil', 'trunc', 'round', 'fround'].includes(name.text)
    )
      return each(...node.arguments);
    return refuse();
  }
  if (ts.isParenthesizedExpression(node)) return each(node.expression);
  // An array of the caller that nothing changes. The engine proves that an index is in it for every argument.
  const array = (of: ts.Expression) => {
    const name = ts.isIdentifier(of) ? lowering.irName(of) : '';
    return !own.has(name) && isArray(scope.get(name)) && !lowering.mutable.has(name);
  };
  // A record parameter is flattened at entry. Read only its scalar inputs, never a getter or a mutable element.
  if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && ts.isIdentifier(node.expression)) {
    if (node.name.text === 'length' && array(node.expression)) return;
    if (node.name.text === 'size' && collection(node.expression)) return;
    const symbol = lowering.checker.getSymbolAtLocation(node.expression);
    const record = symbol && lowering.recordParams.get(symbol);
    if (
      record &&
      !record.array &&
      !record.index &&
      typeof record.sort !== 'string' &&
      symbol.valueDeclaration?.parent === lowering.declaration &&
      ts.isParameter(symbol.valueDeclaration)
    ) {
      const field = record.sort.find((part) => part.name === node.name.text);
      if (field && !field.array && typeof field.sort === 'string' && isScalar(field.sort)) return;
    }
  }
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

const typeTag = (node: ts.Node) => ts.getJSDocTypeTag(node) ?? ts.getJSDocSatisfiesTag(node);

/**
 * The function type whose arguments the body of a callee passes, and whether the call hides it. TypeScript compares the
 * function with the type that callers see. That is another one for an overload, a constant with a type and `any`.
 */
function bodyType({ checker }: Lowering, arg: ts.Expression, parameter: ts.ParameterDeclaration) {
  const resolved = checker.getResolvedSignature(arg.parent as ts.CallExpression);
  const hidden = resolved?.declaration !== parameter.parent;
  // The call says what the type parameters of the callee are.
  const own = resolved?.parameters.find((p) => p.name === parameter.name.getText());
  const type = hidden ? checker.getTypeAtLocation(parameter) : own && checker.getTypeOfSymbol(own);
  const [signature, ...others] = type?.getCallSignatures() ?? [];
  if (!signature || others.length)
    return fail(arg, `Cannot tell which arguments ${calleeOf(arg)} gives to ${parameter.name.getText()}`);
  return { signature, hidden };
}

const calleeOf = (arg: ts.Expression) => (arg.parent as ts.CallExpression).expression.getText();

/**
 * Reject a function whose parameter at a position takes less than the type of the parameter that gets the function
 * allows. TypeScript compares the parameters of a method in both directions. `narrow` is a type that it does not see.
 */
function refuseNarrow(
  lowering: Lowering,
  arg: ts.Expression,
  type: FunctionType,
  parameter: ts.ParameterDeclaration,
  given: { at: number; name: string; type: ts.Type | undefined; narrow?: string | undefined; wanted?: string },
) {
  const { checker } = lowering;
  const { base } = sortParts(type.params[given.at] as Sort);
  const { signature, hidden } = bodyType(lowering, arg, parameter);
  const expected = signature.parameters[given.at];
  if (!expected) return;
  const from = checker.getTypeOfSymbol(expected);
  const to = given.type;
  const { Any, Unknown } = ts.TypeFlags;
  // Without a type, it is a type parameter that can be anything.
  const less =
    !!to &&
    (from.flags & Any
      ? !(to.flags & (Any | Unknown))
      : !checker.isTypeAssignableTo(from, to) && (hidden || checker.isTypeAssignableTo(to, from)));
  const narrow = given.narrow ?? (less ? checker.typeToString(to!) : undefined);
  if (!narrow) return;
  const callee = calleeOf(arg);
  const name = parameter.name.getText();
  if (hidden && from.isTypeParameter())
    fail(
      arg,
      `The type of ${callee} that this call uses does not say what ${checker.typeToString(from)} is in the type of ${name}, so nothing shows that this function takes every argument that it gets`,
    );
  const general = checker.getBaseTypeOfLiteralType(from);
  const wanted = base === 'number' && general.flags & ts.TypeFlags.Number ? 'int' : checker.typeToString(general);
  const all = from.flags & Any ? 'every value' : general === from ? `every ${wanted}` : checker.typeToString(from);
  fail(
    arg,
    `${given.name} has the type ${narrow} here, and the parameter ${name} of ${callee} allows ${all}, so ${callee} can call this function with an argument that it does not take. Pass a function whose ${given.name} has the type ${given.wanted ?? (from.flags & Any ? 'unknown' : wanted)}`,
  );
}

/**
 * A generic callback can receive any source of T. Only direct scalar arguments
 * with a known integer range qualify here. Another callback returning T, an
 * array, a default or an overload could introduce a value outside that range.
 */
function genericRange(
  lowering: Lowering,
  arg: ts.Expression,
  target: Signature,
  parameter: ts.ParameterDeclaration,
  at: number,
  range: string,
) {
  const { checker } = lowering;
  const call = arg.parent as ts.CallExpression;
  const { fn, declaration } = target;
  const generic = fn.functions?.[parameter.name.getText()]?.params[at];
  if (
    !isGeneric(generic) ||
    !integerDomain(range) ||
    target.trusted ||
    fn.records?.length ||
    checker.getResolvedSignature(call)?.declaration !== declaration
  )
    return false;
  if (Object.values(fn.functions ?? {}).some((other) => sortParts(other.sort).base === generic)) return false;
  let source = false;
  for (const input of fn.params) {
    if (isArray(input.sort) || isCollection(input.sort)) return false;
    if (sortParts(input.sort).base !== generic) continue;
    const i = declaration.parameters.findIndex((p) => p.name.getText() === input.name);
    if (i < 0 || i >= call.arguments.length || input.sort !== generic || declaration.parameters[i]!.dotDotDotToken)
      return false;
    source = true;
    const value = strip(call.arguments[i]!);
    if (ts.isNumericLiteral(value) && constantFits(value, range)) continue;
    if (!ts.isIdentifier(value)) return false;
    const d = checker.getSymbolAtLocation(value)?.valueDeclaration;
    if (!d || !ts.isParameter(d) || d.parent !== lowering.declaration || changedParameter(d)) return false;
    const name = numericAnnotationName(parameterType(d, checker), checker);
    if (!name || !typeFits(name, range)) return false;
  }
  return source;
}

/**
 * Reject a function that takes less than the type of the parameter that gets it allows. Its body has a value for more
 * arguments than its own types do, so nothing else would show that the callee can break them. TypeScript takes every
 * numeric type for a number.
 */
function takesAll(
  lowering: Lowering,
  arg: ts.Expression,
  fn: Inner,
  type: FunctionType,
  parameter: ts.ParameterDeclaration,
  callee: Signature,
) {
  const { checker } = lowering;
  const target = lowering.signatureOf(strip(arg) as ts.Identifier);
  const policy = target?.declaration === fn ? target.policy : undefined;
  if (fn.typeParameters)
    fail(arg, 'A function that is passed to a checked function cannot have type parameters. Pass an arrow function');
  // A comment can give the function, the parentheses around it or its constant a type.
  let at: ts.Node = fn;
  while (ts.isParenthesizedExpression(at.parent) && !typeTag(at)) at = at.parent;
  const whole = typeTag(at) ?? typeTag(at.parent);
  for (const [i, p] of fn.parameters.entries()) {
    if (p.questionToken || p.initializer || p.dotDotDotToken)
      fail(
        arg,
        `A function that is passed to a checked function needs simple required parameters, and ${p.name.getText()} is optional, a rest parameter or has a default. Pass an arrow function`,
      );
    const written = parameterType(p, checker);
    if (!written && whole)
      fail(
        arg,
        `Nothing compares a type on a whole function with the type of ${parameter.name.getText()}. Write the type of ${p.name.getText()} on the parameter itself`,
      );
    const annotation = scalarAnnotation(written);
    const name = numericAnnotationName(annotation, checker);
    if (!name) refuseRestricted(annotation, checker, lowering.policy);
    const sort = type.params[i];
    if (!sort) continue;
    const { base } = sortParts(sort as Sort);
    const wide =
      name === 'float64' ||
      (base === 'number' && (name === 'int' || (!!name && genericRange(lowering, arg, callee, parameter, i, name))));
    // The word number means a safe integer in a function with @numeric int.
    const integers = !name && base === 'float64' && policy?.defaultSort === 'number';
    const own = checker.getTypeAtLocation(p);
    refuseNarrow(lowering, arg, type, parameter, {
      at: i,
      name: p.name.getText(),
      // A call gives the type parameter of the function that is passed any type in its constraint.
      type: own.isTypeParameter() ? checker.getBaseConstraintOfType(own) : own,
      narrow: wide ? undefined : integers ? 'int' : name,
      ...(integers && { wanted: 'float64' }),
    });
  }
}

/** What a call passes to a parameter that is a function, whose type has these sorts in this call. */
export function functionArgument(
  lowering: Lowering,
  arg: ts.Expression | undefined,
  type: FunctionType,
  to: ts.ParameterDeclaration,
  scope: Scope,
  callee: Signature,
): FunctionArgument {
  const parameter = to.name.getText();
  const { checker, declaration, fn: caller } = lowering;
  if (!arg) return fail(declaration, `Pass a function for ${parameter}`);
  if (type.rest) fail(arg, 'Passing a rest callback to another function is unsupported');
  if (type.nullable) fail(arg, 'Passing a nullable callback is unsupported');
  if (type.second) fail(arg, 'Passing a function that returns a pair is unsupported');
  if (type.alternatives) fail(arg, 'Passing a callback that takes a union of type parameters is unsupported');
  const value = strip(arg);
  const param = ts.isIdentifier(value) ? checker.getSymbolAtLocation(value)?.valueDeclaration : undefined;
  const forwarded = param && ts.isParameter(param) && param.parent === declaration;
  if (
    type.promise ||
    (type.void && !pureParameters(to.parent).includes(parameter)) ||
    type.params.some((sort) => (!forwarded && isArray(sort)) || isCollection(sort))
  )
    fail(
      arg,
      `A call cannot pass a function for ${parameter}, because its type takes an array, a Set or a Map, or returns nothing`,
    );
  if (forwarded) {
    const name = param.name.getText();
    const own = caller.functions?.[name];
    if (
      !own ||
      (type.void && !pureParameters(declaration).includes(name)) ||
      JSON.stringify(own) !== JSON.stringify(type)
    )
      fail(
        arg,
        `The parameter ${name} can only be passed on if the contract names it with @pure and its type is the type of the parameter ${parameter} of ${calleeOf(arg)}`,
      );
    // A type parameter is that of this function here, so only its callers know what it is.
    const supplied = checker.getTypeAtLocation(param).getCallSignatures()[0]?.parameters ?? [];
    for (const [at, p] of supplied.slice(0, type.params.length).entries())
      refuseNarrow(lowering, arg, type, to, { at, name: p.name, type: checker.getTypeOfSymbol(p) });
    return { parameter: name };
  }
  if (lowering.projected) fail(arg, 'A function is passed only by a function at the top level of a module');
  const { fn, scope: outer } = passed(lowering, arg, scope);
  takesAll(lowering, arg, fn, type, to, callee);
  const empty = type.void && ts.isArrowFunction(fn) && ts.isBlock(fn.body) && !fn.body.statements.length;
  if (empty) checkHead(fn);
  const body = empty ? undefined : bodyOf(fn, outer === scope ? undefined : checker);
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
  const loc = location(arg);
  const discarded: Expr = { kind: 'literal', value: true, loc };
  if (!body) return { params, body: discarded };
  onlyComputes(lowering, body, inner, new Set(params.map((p) => p.name)));
  const running = active(lowering);
  running.add(fn);
  try {
    let value = lowering.expression(body, inner, { quantified: true, inCallback: true });
    // The check of a function of the module proves the type of its result.
    if (outer === scope) value = typedResult(lowering, fn, value);
    // The application still evaluates the supplied expression and proves its safety
    // for every argument, even though the callee never sees the result.
    const result: Expr = type.void
      ? { kind: 'binding', loc, name: lowering.freshCallbackBinding(), value: value.expr, body: discarded }
      : convert(value, type.sort, body);
    return { params, body: moved(result, location(arg), arg) };
  } finally {
    running.delete(fn);
  }
}
