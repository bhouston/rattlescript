import ts from 'typescript';
import { marker } from './contract-expression.js';
import { isArrayTest } from './array-reads.js';
import {
  allKinds,
  castResult,
  isAny,
  isDate,
  knownSort,
  literalValues,
  plain,
  reliedOn,
  widenedParameter,
} from './declared-sorts.js';
import {
  isArray,
  isGeneric,
  isNullable,
  predicate,
  sortParts,
  type Expr,
  type Location,
  type Stmt,
  tags,
} from '@verifyscript/ir';
import { builtIn } from './extensions.js';
import { nodeImport } from './lower-node-classes.js';
import { platformGlobal } from './library.js';
import type { Scope } from './loop-inference.js';
import { convert, executable, type Lowering, type Mode } from './lowering.js';
import { regexOf } from './module-scope.js';
import { assignments, webType } from './patches.js';
import { opaque, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';
import { localDeclaration } from './var-scope.js';
import { commentType } from './syntax.js';

const inner = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ? inner(node.expression) : node;

const outer = (node: ts.Node): ts.Node => (ts.isParenthesizedExpression(node.parent) ? outer(node.parent) : node);

/** Whether `===` or `!==` compares an expression with a literal. */
function besideLiteral(node: ts.Node): boolean {
  const { parent } = node;
  if (!ts.isBinaryExpression(parent) || !/^[!=]==$/.test(parent.operatorToken.getText())) return false;
  const other = inner(parent.left === node ? parent.right : parent.left);
  return ts.isLiteralExpression(other) || /^(true|false)$/.test(other.getText());
}

/**
 * The value of an expression where TypeScript knows more than that it can be anything. The engine has to prove that it
 * has that type. A type without a sort, such as `Date` or `string | number`, leaves it unknown.
 */
export function known(lowering: Lowering, node: ts.Expression, value: Typed): Typed {
  // typeof and a comparison with a literal have an answer for every value, so nothing has to be proved for them.
  if (ts.isTypeOfExpression(outer(node).parent) || besideLiteral(outer(node))) return value;
  const type = lowering.checker.getTypeAtLocation(node);
  const sort = knownSort(type) ?? equalSort(lowering, node) ?? requiredSort(lowering, value.expr);
  if (!sort) return value;
  const { loc } = value.expr;
  return { sort, kinds: allKinds(type), expr: { kind: 'convert', target: sort, operand: value.expr, loc } };
}

/** Use a precondition to select a conversion. The solver still checks the tag at
 * each use, including after an assignment to the parameter. */
function requiredSort(lowering: Lowering, value: Expr) {
  if (value.kind !== 'var') return;
  function hint(expr: Expr, name: string): 'float64' | 'string' | 'boolean' | 'bigint' | undefined {
    if (expr.kind === 'binary' && expr.op === '&&') return hint(expr.left, name) ?? hint(expr.right, name);
    if (expr.kind !== 'test' || expr.test !== 'typeof' || expr.operand?.kind !== 'var' || expr.operand.name !== name)
      return;
    if (expr.of === 'number') return 'float64';
    if (expr.of === 'string' || expr.of === 'boolean' || expr.of === 'bigint') return expr.of;
  }
  for (const condition of lowering.fn.requires) {
    const sort = hint(condition, value.name);
    if (sort) return sort;
  }
}

/**
 * The sort of a variable of type any where a test around it has found it equal to a value of one scalar type, as in
 * `x === 0 ? x : 1`. TypeScript keeps the type any there. This only selects the sort that the engine has to prove.
 */
function equalSort(lowering: Lowering, node: ts.Expression) {
  const { checker } = lowering;
  const symbol = ts.isIdentifier(node) && checker.getSymbolAtLocation(node);
  // A place that wants more than the sort, such as a parameter of type 0 | 1, has to see that the value can be anything.
  if (!symbol || !isAny(checker.getTypeAtLocation(node)) || reliedOn(node, checker, (at) => lowering.provesValue(at)))
    return;
  const names = (side: ts.Expression) => ts.isIdentifier(side) && checker.getSymbolAtLocation(side) === symbol;
  const sortOf = (test: ts.Expression): ReturnType<typeof knownSort> => {
    const at = inner(test);
    if (!ts.isBinaryExpression(at)) return;
    const [left, right] = [inner(at.left), inner(at.right)];
    const op = at.operatorToken.getText();
    if (op === '&&') return sortOf(left) ?? sortOf(right);
    if (op === '||') {
      const sort = sortOf(left);
      return sort === sortOf(right) ? sort : undefined;
    }
    const other = op === '===' && (names(left) ? right : names(right) && left);
    const sort = other ? knownSort(checker.getTypeAtLocation(other)) : undefined;
    return sort && !isNullable(sort) ? sort : undefined;
  };
  let changed = false;
  const change = (name: ts.Identifier) => (changed ||= names(name));
  for (let at: ts.Node = node; !ts.isSourceFile(at) && !ts.isFunctionLike(at); at = at.parent) {
    const { parent } = at;
    const test =
      ts.isIfStatement(parent) && parent.thenStatement === at
        ? parent.expression
        : ts.isConditionalExpression(parent) && parent.whenTrue === at
          ? parent.condition
          : ts.isBinaryExpression(parent) &&
              parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
              parent.right === at
            ? parent.left
            : undefined;
    const sort = test && sortOf(test);
    if (!sort) continue;
    // The variable can have another value by then.
    for (const part of [test, at]) assignments(part, change);
    return changed ? undefined : sort;
  }
}

/** A pure typeof test over an unknown array uses the same indexed reads as x[i]. */
function everyType(lowering: Lowering, node: ts.CallExpression, scope: Scope, mode: Mode): Typed | undefined {
  const access = node.expression;
  if (
    !ts.isPropertyAccessExpression(access) ||
    access.name.text !== 'every' ||
    node.questionDotToken ||
    access.questionDotToken ||
    node.arguments.length !== 1 ||
    lowering.methods
  )
    return;
  const object = access.expression;
  const { checker } = lowering;
  if (
    !ts.isIdentifier(object) ||
    scope.get(lowering.nameOf(object)) !== 'unknown' ||
    lowering.unionArray(object) ||
    !checker.isArrayType(checker.getTypeAtLocation(object))
  )
    return;
  const callback = node.arguments[0]!;
  if (
    !ts.isArrowFunction(callback) ||
    callback.modifiers?.length ||
    callback.parameters.length !== 1 ||
    !ts.isBinaryExpression(callback.body)
  )
    return;
  const param = callback.parameters[0]!;
  const { left, right, operatorToken } = callback.body;
  if (
    !ts.isIdentifier(param.name) ||
    param.initializer ||
    param.dotDotDotToken ||
    !ts.isTypeOfExpression(left) ||
    !ts.isIdentifier(left.expression) ||
    checker.getSymbolAtLocation(left.expression) !== checker.getSymbolAtLocation(param.name) ||
    operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    !ts.isStringLiteral(right) ||
    !['string', 'number', 'boolean', 'bigint', 'symbol', 'undefined', 'function', 'object'].includes(right.text)
  )
    return;
  const { expr: operand, sort } = lowering.expression(object, scope, mode);
  if (sort !== 'unknown') return;
  const loc = location(node);
  const size = lowering.freshCallbackBinding();
  const name = lowering.freshCallbackBinding();
  const value: Expr = {
    kind: 'convert',
    target: 'number',
    operand: { kind: 'convert', target: 'float64', operand: { kind: 'lengthOf', operand, array: true, loc }, loc },
    loc,
  };
  const test: Expr = { kind: 'test', test: 'isArray', of: 'Array', operand, loc };
  const element: Expr = { kind: 'elementOf', operand, index: { kind: 'var', name, loc }, loc };
  const body: Expr = { kind: 'test', test: 'typeof', of: right.text, operand: element, loc };
  const all: Expr = {
    kind: 'quantifier',
    op: 'forall',
    name,
    lower: { kind: 'literal', value: 0, loc },
    upper: { kind: 'var', name: size, loc },
    body,
    loc,
  };
  return {
    sort: 'boolean',
    expr: {
      kind: 'binding',
      name: size,
      value,
      check: { expr: test, message: 'The receiver of every must be an array' },
      body: all,
      loc,
    },
  };
}

function freshMember(sort: 'unknown' | 'boolean', loc: Location): Expr {
  // Getters and proxies can return a different value on each evaluation.
  return {
    kind: 'external',
    receiver: '',
    spec: { name: '', params: [], fields: new Set(), float64: true, sort, requires: [], ensures: [] },
    args: [],
    loc,
  };
}

/** The intrinsic globalThis symbol has no declaration. Never use a cast as evidence of a member type. */
function intrinsicGlobal(node: ts.Expression, checker: ts.TypeChecker): boolean {
  if (!ts.isIdentifier(node) || node.text !== 'globalThis') return false;
  const symbol = checker.getSymbolAtLocation(node);
  return !!symbol && !symbol.declarations?.length;
}

function globalCast(node: ts.Expression, checker: ts.TypeChecker) {
  const cast = inner(node);
  return ts.isAsExpression(cast) && intrinsicGlobal(inner(cast.expression), checker);
}

function globalMember(node: ts.Node): Expr {
  const member = freshMember('unknown', location(node));
  if (member.kind === 'external') member.spec.throws = true;
  return member;
}

/** The binding snapshots a single read. Even an asserted property can be missing. */
export function globalPattern(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  if (
    !d.initializer ||
    !ts.isObjectBindingPattern(d.name) ||
    !globalCast(d.initializer, lowering.checker) ||
    (d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
    lowering.methods ||
    lowering.fn.spec ||
    lowering.fn.lemma
  )
    return;
  // Even an empty pattern throws if globalThis is absent. Without a member read,
  // the lowering below would drop that path entirely.
  if (!d.name.elements.length) fail(d.name, 'An empty binding pattern on globalThis is unsupported');
  return d.name.elements.map((item) => {
    if (
      item.initializer ||
      item.dotDotDotToken ||
      !ts.isIdentifier(item.name) ||
      (item.propertyName && !ts.isIdentifier(item.propertyName))
    )
      return fail(item, 'Use simple names without defaults or rest when reading globalThis');
    const name = lowering.introduce(item.name, scope, true);
    scope.set(name, 'unknown');
    return { kind: 'const', name, expr: globalMember(item), calls: true, loc: location(item) };
  });
}

/** A membership test gives no guarantee about the value, even for an inherited key. */
function opaqueMember(
  lowering: Lowering,
  node: ts.Expression,
  receiver: ts.Expression,
  scope: Scope,
  mode: Mode,
  sort: 'unknown' | 'boolean',
  boxed = false,
): Typed | undefined {
  if (lowering.methods || lowering.proofContext(mode) || mode.loopTest || mode.inCallback) return;
  const id = inner(receiver);
  if (!ts.isIdentifier(id) || scope.get(lowering.nameOf(id)) !== 'unknown' || lowering.unionArray(id)) return;
  const symbol = lowering.checker.getSymbolAtLocation(id);
  if (
    !symbol?.valueDeclaration ||
    !ts.isParameter(symbol.valueDeclaration) ||
    !(
      lowering.checker.getTypeOfSymbolAtLocation(symbol, symbol.valueDeclaration).flags &
      (ts.TypeFlags.Unknown | ts.TypeFlags.Any)
    )
  )
    return;
  const loc = location(node);
  const name = lowering.freshCallbackBinding();
  const value = tested(lowering, 'property read', id, scope, mode);
  const ref: Expr = { kind: 'var', name, loc };
  const check: Expr = boxed
    ? { kind: 'binary', op: '!=', left: ref, right: { kind: 'literal', value: null, loc }, loc }
    : predicate('object', ref, 'unknown')!;
  const body = freshMember(sort, loc);
  return {
    sort,
    expr: {
      kind: 'binding',
      name,
      value,
      check: { expr: check, message: boxed ? 'The value may be null or undefined' : 'The value may not be an object' },
      body,
      loc,
    },
  };
}

/** Whether a name is `message` of the standard Error. */
const ofError = (name: ts.MemberName, { checker }: Lowering) =>
  name.text === 'message' &&
  !!checker
    .getSymbolAtLocation(name)
    ?.declarations?.every((d) => builtIn(d) && ts.isInterfaceDeclaration(d.parent) && d.parent.name.text === 'Error');

/** The message of a value that has to be an Error. It is unknown and never changes. */
export function messageOf(value: Expr, loc: Location, name: string): Expr {
  const error: Expr = { kind: 'var', name, loc };
  const expr: Expr = { kind: 'test', test: 'instanceof', of: 'Error', operand: error, loc };
  const check = { expr, message: 'The value may not be an Error here' };
  const body: Expr = { kind: 'apply', name: '#Error.message', sort: 'string', args: [error], loc };
  return { kind: 'binding', name, value, check, body, loc };
}

/** `x.length` where x can be any value, `x.message` after `x instanceof Error`, and `x[i]` after `Array.isArray(x)`. */
export function unknownRead(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (
    ts.isPropertyAccessExpression(node) &&
    !ts.isOptionalChain(node) &&
    ts.isIdentifier(node.expression) &&
    (node.name.text === 'message' || node.name.text === 'name') &&
    !lowering.proofContext(mode) &&
    scope.get(lowering.nameOf(node.expression)) === 'unknown'
  ) {
    const { checker } = lowering;
    const type = checker.getTypeAtLocation(node.expression).getSymbol();
    const owner = type?.name;
    if (
      owner === 'DOMException' &&
      type?.declarations?.every(builtIn) &&
      builtIn(checker.getSymbolAtLocation(node.name)?.valueDeclaration)
    ) {
      const loc = location(node);
      const name = owner + '.' + node.name.text;
      const operand = tested(lowering, 'instanceof', node.expression, scope, mode);
      const id = lowering.freshCallbackBinding();
      const check: Expr = { kind: 'test', test: 'instanceof', of: owner, operand: { kind: 'var', name: id, loc }, loc };
      return {
        sort: 'string',
        expr: {
          kind: 'binding',
          name: id,
          value: operand,
          check: { expr: check, message: 'Check instanceof ' + owner + ' before reading ' + name },
          body: {
            kind: 'external',
            receiver: '',
            args: [],
            loc,
            spec: {
              name,
              params: [],
              fields: new Set(),
              float64: true,
              sort: 'string',
              requires: [],
              ensures: [],
              throws: true,
              declaration: {
                name,
                ...loc,
                declaration: name + ' returns a string when read successfully on a platform exception.',
              },
            },
          },
          loc,
        },
      };
    }
  }
  if (
    ts.isPropertyAccessExpression(node) &&
    !node.questionDotToken &&
    !lowering.methods &&
    !lowering.proofContext(mode) &&
    !mode.inCallback &&
    !mode.quantified &&
    globalCast(node.expression, lowering.checker)
  )
    return { sort: 'unknown', expr: globalMember(node) };
  if (ts.isCallExpression(node)) return everyType(lowering, node, scope, mode);
  if (
    ts.isPropertyAccessExpression(node) &&
    !node.questionDotToken &&
    node.name.text !== 'length' &&
    lowering.checker.getTypeAtLocation(node).flags & ts.TypeFlags.Unknown
  )
    return opaqueMember(lowering, node, node.expression, scope, mode, 'unknown');
  if (ts.isElementAccessExpression(node) && !node.questionDotToken) {
    if (!lowering.proofContext(mode) && lowering.indexedRead === node) {
      return { sort: 'unknown', expr: freshMember('unknown', location(node)) };
    }
    const key = inner(node.argumentExpression);
    if (
      ts.isPropertyAccessExpression(key) &&
      !ts.isOptionalChain(key) &&
      key.name.text === 'iterator' &&
      ts.isIdentifier(key.expression) &&
      key.expression.text === 'Symbol' &&
      platformGlobal(key.expression, lowering.checker) &&
      lowering.checker.getTypeAtLocation(node).flags & ts.TypeFlags.Unknown
    ) {
      const base = inner(node.expression);
      return opaqueMember(
        lowering,
        node,
        ts.isAsExpression(base) ? base.expression : base,
        scope,
        mode,
        'unknown',
        true,
      );
    }
    if (
      ts.isIdentifier(key) &&
      scope.get(lowering.nameOf(key)) === 'string' &&
      lowering.checker.getTypeAtLocation(node).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) &&
      !lowering.checker.isArrayType(lowering.checker.getTypeAtLocation(node.expression))
    ) {
      const read = opaqueMember(lowering, node, node.expression, scope, mode, 'unknown');
      if (read)
        return {
          ...read,
          expr: {
            kind: 'binding',
            name: lowering.freshCallbackBinding(),
            value: lowering.expected(key, scope, mode, 'string'),
            body: read.expr,
            loc: location(node),
          },
        };
    }
  }
  const length = ts.isPropertyAccessExpression(node) && node.name.text === 'length';
  const message = ts.isPropertyAccessExpression(node) && ofError(node.name, lowering);
  const element = ts.isElementAccessExpression(node) && node;
  if (!(length || message || element) || node.questionDotToken) return;
  let object = inner(node.expression);
  while (ts.isAssertionExpression(object)) object = inner(object.expression);
  if (!ts.isIdentifier(object)) return;
  const stored = scope.get(lowering.nameOf(object));
  if (length && isGeneric(stored)) {
    const type = lowering.checker.getTypeAtLocation(node.expression);
    if (type.isIntersection() && type.types.some((t) => lowering.checker.isArrayType(t))) {
      const operand = tested(lowering, 'isArray', node.expression, scope, mode);
      return known(lowering, node, {
        sort: 'unknown',
        expr: { kind: 'lengthOf', operand, array: true, loc: location(node) },
      });
    }
  }
  if (stored !== 'unknown') return;
  if (lowering.unionArray(object)) return;
  const { expr: operand, sort } = lowering.expression(node.expression, scope, mode);
  if (sort !== 'unknown') return;
  if (message) return { sort: 'string', expr: messageOf(operand, location(node), lowering.freshCallbackBinding()) };
  const type = lowering.checker.getTypeAtLocation(node.expression);
  // The engine bounds the length only under the runtime array tag. A string keeps its UTF-16 length.
  const array =
    lowering.checker.isArrayType(type) ||
    (length && type.isUnion() && type.types.some((t) => lowering.checker.isArrayType(t)));
  if (element) {
    if (!array) return;
    // A method can change an array that another value holds too.
    if (lowering.methods) fail(node, 'An element of a value of any type can be read only in a top-level function');
    const index = lowering.expected(element.argumentExpression, scope, mode, 'number');
    return known(lowering, node, { sort, expr: { kind: 'elementOf', operand, index, loc: location(node) } });
  }
  if (!plain(lowering.checker.getTypeAtLocation(node), true))
    fail(node, 'The checker cannot prove that the length has this type. Declare it as number');
  return known(lowering, node, {
    sort,
    expr: { kind: 'lengthOf', operand, ...(array && { array }), loc: location(node) },
  });
}

/** The declaration `const type = typeof x` of a name, and the variable that keeps the value which `x` has there. */
export function storedTypeof(node: ts.Expression, checker: ts.TypeChecker) {
  const d = ts.isIdentifier(node) ? localDeclaration(node, checker) : undefined;
  if (!d || !ts.isVariableDeclaration(d) || !d.initializer || d.type || commentType(d)) return;
  const value = inner(d.initializer);
  return ts.isTypeOfExpression(value) ? { operand: value.expression, name: '#typeof:' + d.pos } : undefined;
}

/**
 * TypeScript does not narrow x in `const t = typeof x; if (t === 'string') Number(x)`.
 * Use the comparison as a hint to prove the current operand primitive. The saved type
 * describes the old value, so the engine must still rule out objects and symbols.
 */
export function guardedPrimitive(arg: ts.Expression, checker: ts.TypeChecker): boolean {
  const value = inner(arg);
  if (!ts.isIdentifier(value)) return false;
  const symbol = checker.getSymbolAtLocation(value);
  if (!symbol) return false;
  const matches = (question: ts.Expression, answer: ts.Expression) => {
    if (!ts.isStringLiteral(answer) || !['string', 'boolean', 'number', 'bigint', 'undefined'].includes(answer.text))
      return false;
    const stored = storedTypeof(question, checker);
    return !!stored && checker.getSymbolAtLocation(inner(stored.operand)) === symbol;
  };
  for (let at: ts.Node = arg; !ts.isSourceFile(at) && !ts.isFunctionLike(at); at = at.parent) {
    const parent = at.parent;
    if (!ts.isIfStatement(parent) && !ts.isConditionalExpression(parent)) continue;
    const test = inner(ts.isIfStatement(parent) ? parent.expression : parent.condition);
    if (!ts.isBinaryExpression(test) || !/^[!=]==?$/.test(test.operatorToken.getText())) continue;
    const yes = test.operatorToken.getText()[0] === '=';
    const branch = ts.isIfStatement(parent)
      ? yes
        ? parent.thenStatement
        : parent.elseStatement
      : yes
        ? parent.whenTrue
        : parent.whenFalse;
    if (at !== branch) continue;
    const left = inner(test.left);
    const right = inner(test.right);
    if (matches(left, right) || matches(right, left)) return true;
  }
  return false;
}

/** `const type = typeof x`. The name has no sort in the scope. `typeTest` lowers each use from the value of x. */
export function typeofLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const stored = lowering.nullable && ts.isIdentifier(d.name) && storedTypeof(d.name, lowering.checker);
  if (!stored) return;
  const expr = tested(lowering, 'typeof', stored.operand, scope, executable);
  lowering.introduce(d.name as ts.Identifier, scope);
  scope.set(stored.name, 'unknown');
  return [{ kind: 'const', name: stored.name, expr, loc: location(d) }];
}

/** Whether an expression is a comparison such as `typeof x === 'number'`. */
export const asksTypeof = (node: ts.Expression) =>
  ts.isBinaryExpression(node) &&
  /^[!=]==?$/.test(node.operatorToken.getText()) &&
  [node.left, node.right].some((side) => ts.isTypeOfExpression(inner(side)));

/** The value that a test asks about. */
function tested(lowering: Lowering, op: string, value: ts.Expression, scope: Scope, mode: Mode): Expr {
  const given = lowering.expression(value, scope, mode);
  if (isGeneric(sortParts(given.sort).base) && op !== 'typeof' && op !== 'isArray')
    fail(value.parent, opaque(op, given.sort));
  return convert(given, 'unknown', value);
}

/** The value of `switch (typeof x)`, or of a local that keeps a typeof, and the test of a case. */
export function typeofSwitch(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode = executable) {
  const at = inner(node);
  const stored = storedTypeof(at, lowering.checker);
  if (!ts.isTypeOfExpression(at) && !(stored && scope.has(stored.name))) return;
  return {
    expr: ts.isTypeOfExpression(at)
      ? tested(lowering, 'typeof', at.expression, scope, mode)
      : ({ kind: 'var', name: stored!.name, loc: location(at) } as Expr),
    is(operand: Expr, label: ts.Expression): Expr {
      const answer = inner(label);
      if (!ts.isStringLiteral(answer) || answer.text === 'null' || !tags.includes(answer.text)) fail(label, typeofHint);
      return { kind: 'test', test: 'typeof', of: answer.text, operand, loc: location(label) };
    },
  };
}

/** A local, empty class whose binding cannot escape to code that changes Symbol.hasInstance. */
export function markerClass(node: ts.Expression, checker: ts.TypeChecker) {
  const test = (n: ts.Node) =>
    ts.isBinaryExpression(n.parent) &&
    n.parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
    n.parent.right === n;
  if (!ts.isIdentifier(node) || !test(node)) return;
  const cls = checker.getSymbolAtLocation(node)?.valueDeclaration;
  const file = node.getSourceFile();
  if (
    !cls ||
    !ts.isClassDeclaration(cls) ||
    cls.parent !== file ||
    !ts.isExternalModule(file) ||
    cls.members.length ||
    cls.heritageClauses ||
    cls.modifiers ||
    cls.typeParameters
  )
    return;
  // Count shorthand properties and export aliases too, even if they resolve to a different symbol.
  const exposed = (part: ts.Node): boolean =>
    (ts.isIdentifier(part) && part.text === node.text && part !== cls.name && !test(part)) ||
    !!ts.forEachChild(part, exposed);
  if (!exposed(file)) return 'local:' + file.fileName + ':' + cls.pos;
}

/** `typeof x === 'number'`, `x instanceof Date`, `Array.isArray(x)`, `x as number` and a cast in a comment. */
export function typeTest(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
    ts.isStringLiteralLike(inner(node.left))
  )
    return opaqueMember(lowering, node, node.right, scope, mode, 'boolean');
  const { checker } = lowering;
  const loc = location(node);
  const test = (kind: Extract<Expr, { kind: 'test' }>['test'], of: string, operand?: Expr): Typed => ({
    sort: 'boolean',
    expr: { kind: 'test', test: kind, of, ...(operand && { operand }), loc },
  });
  /** The value whose `typeof` a local keeps. */
  const kept = (name: ts.Expression): Expr | undefined => {
    const stored = storedTypeof(name, checker);
    return stored && scope.has(stored.name) ? { kind: 'var', name: stored.name, loc: location(name) } : undefined;
  };
  if (ts.isBinaryExpression(node) && /^[!=]==?$/.test(node.operatorToken.getText())) {
    const [left, right] = [inner(node.left), inner(node.right)];
    // Object(x) returns x exactly for objects, including functions. Compare the same binding.
    const [call, id] = ts.isCallExpression(left) ? [left, right] : [right, left];
    if (
      node.operatorToken.getText().length === 3 &&
      ts.isCallExpression(call) &&
      !ts.isOptionalChain(call) &&
      call.arguments.length === 1 &&
      platformGlobal(call.expression, checker) &&
      call.expression.text === 'Object' &&
      ts.isIdentifier(id) &&
      ts.isIdentifier(call.arguments[0]!) &&
      checker.getSymbolAtLocation(id) &&
      checker.getSymbolAtLocation(id) === checker.getSymbolAtLocation(call.arguments[0]!) &&
      scope.get(lowering.nameOf(id)) === 'unknown'
    ) {
      const value = tested(lowering, 'Object', id, scope, mode);
      const object = predicate('object', value, 'unknown')!;
      return {
        sort: 'boolean',
        expr:
          node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
            ? object
            : { kind: 'unary', op: '!', operand: object, loc },
      };
    }
    const asks = (side: ts.Expression) => ts.isTypeOfExpression(side) || !!kept(side);
    const [question, answer] = asks(left) ? [left, right] : [right, left];
    if (!asks(question)) return;
    if (asks(answer)) {
      const [first, second] = [question, answer].map((side) => {
        const value =
          kept(side) ?? tested(lowering, 'typeof', inner((side as ts.TypeOfExpression).expression), scope, mode);
        return { name: lowering.freshCallbackBinding(), value };
      }) as [{ name: string; value: Expr }, { name: string; value: Expr }];
      const is = (name: string, of: string) => test('typeof', of, { kind: 'var', name, loc }).expr;
      // typeof null is 'object'.
      const body = tags
        .filter((tag) => tag !== 'null')
        .map((tag): Expr => ({ kind: 'binary', op: '&&', left: is(first.name, tag), right: is(second.name, tag), loc }))
        .reduce((all, one) => ({ kind: 'binary', op: '||', left: all, right: one, loc }));
      const same: Expr = {
        kind: 'binding',
        ...first,
        body: { kind: 'binding', ...second, body, loc },
        loc,
      };
      const differs = node.operatorToken.getText()[0] === '!';
      return { sort: 'boolean', expr: differs ? { kind: 'unary', op: '!', operand: same, loc } : same };
    }
    // A comparison with another text compares two texts.
    if (!ts.isStringLiteralLike(answer)) return;
    if (answer.text === 'null' || !tags.includes(answer.text)) fail(node, typeofHint);
    const value = ts.isTypeOfExpression(question) ? inner(question.expression) : question;
    if (
      ts.isTypeOfExpression(question) &&
      ts.isIdentifier(value) &&
      Object.hasOwn(lowering.fn.functions ?? {}, value.text)
    ) {
      // Promises and streams also use function entries to model fresh
      // values on each read. That says nothing about their typeof.
      const entry = lowering.fn.functions![value.text]!;
      const param = checker.getSymbolAtLocation(value)?.valueDeclaration;
      if (
        !entry.nullable &&
        !entry.promise &&
        !entry.asyncIterable &&
        param &&
        ts.isParameter(param) &&
        param.parent === lowering.declaration
      )
        return {
          sort: 'boolean',
          expr: {
            kind: 'literal',
            loc,
            value: (answer.text === 'function') === (node.operatorToken.getText()[0] === '='),
          },
        };
    }
    if (ts.isTypeOfExpression(question) && regexOf(value, checker, lowering.constants))
      return {
        sort: 'boolean',
        expr: { kind: 'literal', loc, value: (answer.text === 'object') === (node.operatorToken.getText()[0] === '=') },
      };
    if (intrinsicGlobal(value, checker) && answer.text === 'undefined') {
      const exists = test('defined', 'globalThis');
      return node.operatorToken.getText()[0] === '!'
        ? exists
        : { sort: 'boolean', expr: { kind: 'unary', op: '!', operand: exists.expr, loc } };
    }
    if (platformGlobal(value, checker) && value.text !== 'NaN' && value.text !== 'Infinity') {
      const constructor =
        answer.text === 'function' &&
        !!checker.getSymbolAtLocation(value)?.declarations?.some((d) => ts.isVariableDeclaration(d) && webType(d)) &&
        checker.getTypeAtLocation(value).getConstructSignatures().length > 0;
      if (answer.text !== 'undefined' && !constructor)
        fail(node, `The only test of a global is whether it exists, as in typeof ${value.text} === 'undefined'`);
      const exists = test('defined', value.text);
      if ((node.operatorToken.getText()[0] === '!') !== constructor) return exists;
      return { ...exists, expr: { kind: 'unary', op: '!', operand: exists.expr, loc } };
    }
    const { sort, expr } = test(
      'typeof',
      answer.text,
      kept(question) ?? tested(lowering, 'typeof', value, scope, mode),
    );
    return {
      sort,
      expr: node.operatorToken.getText()[0] === '!' ? { kind: 'unary', op: '!', operand: expr, loc } : expr,
    };
  }
  if (ts.isTypeOfExpression(node) && regexOf(node.expression, checker, lowering.constants))
    return { sort: 'string', expr: { kind: 'literal', loc, value: 'object' } };
  const saved = kept(node);
  if (ts.isTypeOfExpression(node) || saved) {
    const of = ts.isTypeOfExpression(node) ? inner(node.expression) : node;
    if (!saved && ts.isIdentifier(of) && Object.hasOwn(lowering.fn.functions ?? {}, of.text)) fail(node, typeofHint);
    if (!saved && platformGlobal(of, checker)) fail(node, typeofHint);
    // Bind once, as when comparing two typeof expressions. Both null and objects give 'object'.
    const name = lowering.freshCallbackBinding();
    const value = saved ?? tested(lowering, 'typeof', of, scope, mode);
    const operand: Expr = { kind: 'var', name, loc };
    let body: Expr = { kind: 'literal', value: 'object', loc };
    for (const tag of tags) {
      if (tag === 'null' || tag === 'object') continue;
      body = {
        kind: 'conditional',
        test: test('typeof', tag, operand).expr,
        yes: { kind: 'literal', value: tag, loc },
        else: body,
        loc,
      };
    }
    return { sort: 'string', expr: { kind: 'binding', name, value, body, loc } };
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) {
    if (nodeImport(node.right, checker) === 'Stream')
      return test('instanceof', 'node:stream.Stream', tested(lowering, 'instanceof', node.left, scope, mode));
    const local = markerClass(node.right, checker);
    if (local) return test('instanceof', local, tested(lowering, 'instanceof', node.left, scope, mode));
    if (!platformGlobal(node.right, checker))
      fail(
        node.right,
        'instanceof is supported only with a class of the platform, such as Date, because other classes can decide the answer with code',
      );
    return test('instanceof', node.right.text, tested(lowering, 'instanceof', node.left, scope, mode));
  }
  if (
    ts.isCallExpression(node) &&
    !node.questionDotToken &&
    ts.isPropertyAccessExpression(node.expression) &&
    !node.expression.questionDotToken &&
    node.expression.name.text === 'isView' &&
    platformGlobal(node.expression.expression, checker) &&
    node.expression.expression.text === 'ArrayBuffer'
  ) {
    const [value] = node.arguments;
    if (!value || node.arguments.length !== 1 || ts.isSpreadElement(value))
      return fail(node, 'Expected one argument to ArrayBuffer.isView');
    return test('isView', 'ArrayBuffer', tested(lowering, 'isView', value, scope, mode));
  }
  if (isArrayTest(node, checker)) {
    const [value] = node.arguments;
    if (!value || node.arguments.length !== 1 || ts.isSpreadElement(value))
      return fail(node, 'Expected one argument to Array.isArray');
    // The name of an array says that it is one, unless its type admits null or undefined. Then the test asks the same as
    // `if (xs)`. A Set is modeled as an array too, but it has another type.
    const name = inner(value);
    if (
      ts.isIdentifier(name) &&
      checker.isArrayType(checker.getNonNullableType(checker.getTypeAtLocation(name))) &&
      (isArray(scope.get(lowering.nameOf(name))) ||
        lowering.recordParams.get(checker.getSymbolAtLocation(name)!)?.array)
    )
      return { sort: 'boolean', expr: lowering.condition(name, scope, mode) };
    return test('isArray', 'Array', tested(lowering, 'isArray', value, scope, mode));
  }
  // A cast in a comment, which checkClaims has seen.
  if (ts.isParenthesizedExpression(node) && ts.getJSDocTypeTag(node)) {
    const value = lowering.expression(node.expression, scope, mode);
    return value.sort === 'unknown' ? known(lowering, node, value) : value;
  }
  if (ts.isAssertionExpression(node)) {
    // A double assertion to a widening conditional keeps the operand's actual type.
    const parameter = widenedParameter(checker.getTypeAtLocation(node));
    if (parameter) {
      const source =
        ts.isAssertionExpression(node.expression) && node.expression.type.kind === ts.SyntaxKind.UnknownKeyword
          ? node.expression.expression
          : node.expression;
      const declaration = ts.isIdentifier(source) && checker.getSymbolAtLocation(source)?.valueDeclaration;
      if (declaration && ts.isParameter(declaration) && checker.getTypeAtLocation(declaration) === parameter)
        return lowering.expression(source, scope, mode);
    }
    const value = lowering.expression(node.expression, scope, mode);
    // It only keeps the type of a literal.
    if (ts.isConstTypeReference(node.type)) return value;
    const type = checker.getTypeAtLocation(node);
    // Indexed integer reads still carry their bounds checks. A plain number assertion
    // needs no conversion from an exact integer or a rounded float.
    if ((value.sort === 'number' || value.sort === 'float32') && node.type.kind === ts.SyntaxKind.NumberKeyword)
      return value;
    if (value.sort === 'string' && castResult(node, checker)) return value;
    // After a test, `x as number` states what the checker knows already.
    const same = value.sort === knownSort(type);
    if (value.sort !== 'unknown' && !same) fail(node, 'as is supported only on a value of type unknown or any');
    const own = same ? value : known(lowering, node, value);
    if (plain(type, true)) return own;
    const { base, ...nil } = sortParts(own.sort);
    const name = lowering.freshCallbackBinding();
    const values = base && !nil.null && !nil.undefined && literalValues(type);
    const expr = values && predicate(values, { kind: 'var', name, loc }, base);
    // A contract or a callback has no place for the proof.
    if (!expr || lowering.proofContext(mode) || mode.inContract || mode.inCallback || mode.quantified)
      return fail(node.type, 'The checker cannot prove that the value has this type. Test the value instead');
    const check = { expr, message: `The value can be something other than ${values.replaceAll('|', ' or ')}` };
    return { ...own, expr: { kind: 'binding', name, value: own.expr, check, body: { kind: 'var', name, loc }, loc } };
  }
}
const typeofHint =
  "Compare typeof with one of its results, such as 'number' or 'object'. Its text can be used in other ways too, except that of a function parameter or a global";

/** A getter or constructor can run arbitrary code. Only check a terminal return, with no caller or input observations. */
export function dynamicConstruction(
  node: ts.SignatureDeclaration,
  checker: ts.TypeChecker,
  result: 'unknown' | 'any' | 'date' = 'date',
) {
  if (!ts.isFunctionDeclaration(node) || !node.body || !node.parameters.length || node.parameters.length > 2) return;
  const [parameter, input] = node.parameters;
  const last = node.body.statements.at(-1);
  if (
    !parameter ||
    !ts.isIdentifier(parameter.name) ||
    parameter.initializer ||
    parameter.dotDotDotToken ||
    !last ||
    !ts.isReturnStatement(last) ||
    !last.expression
  )
    return;
  const call = last.expression;
  if (ts.isObjectLiteralExpression(call)) {
    const [source] = call.properties;
    if (
      result === 'date' ||
      input ||
      !(checker.getTypeAtLocation(parameter).flags & ts.TypeFlags.Any) ||
      call.properties.length !== 1 ||
      !source ||
      !ts.isSpreadAssignment(source) ||
      !ts.isIdentifier(source.expression) ||
      checker.getSymbolAtLocation(source.expression)?.valueDeclaration !== parameter
    )
      return;
  } else {
    if (result === 'any' || !ts.isNewExpression(call)) return;
    const access = call.expression;
    const direct =
      parameter.type &&
      ts.isConstructorTypeNode(parameter.type) &&
      !parameter.questionToken &&
      !parameter.type.typeParameters &&
      parameter.type.parameters.length === 1 &&
      parameter.type.parameters[0]!.type?.kind === ts.SyntaxKind.NumberKeyword &&
      !parameter.type.parameters[0]!.dotDotDotToken &&
      isDate(checker.getTypeFromTypeNode(parameter.type.type)) &&
      call.arguments?.length === 1 &&
      ts.isIdentifier(access) &&
      checker.getSymbolAtLocation(access)?.valueDeclaration === parameter;
    const property =
      result === 'unknown' &&
      checker.getTypeAtLocation(parameter).flags & ts.TypeFlags.Any &&
      ts.isPropertyAccessExpression(access) &&
      access.name.text === 'constructor' &&
      ts.isIdentifier(access.expression) &&
      checker.getSymbolAtLocation(access.expression)?.valueDeclaration === parameter;
    if (input) {
      // Casting date.constructor cannot prove that the property still holds Date.
      const cast = inner(access);
      const arg = call.arguments?.[0];
      if (
        !isDate(checker.getTypeAtLocation(parameter)) ||
        !ts.isAsExpression(cast) ||
        !ts.isConstructorTypeNode(cast.type) ||
        !ts.isPropertyAccessExpression(cast.expression) ||
        cast.expression.name.text !== 'constructor' ||
        !ts.isIdentifier(cast.expression.expression) ||
        checker.getSymbolAtLocation(cast.expression.expression)?.valueDeclaration !== parameter ||
        input.initializer ||
        input.dotDotDotToken ||
        input.questionToken ||
        input.type?.kind !== ts.SyntaxKind.NumberKeyword ||
        !arg ||
        call.arguments?.length !== 1 ||
        !ts.isIdentifier(arg) ||
        checker.getSymbolAtLocation(arg)?.valueDeclaration !== input
      )
        return;
    } else if ((!direct && !property) || !call.arguments?.every(ts.isNumericLiteral)) return;
  }
  const observes = (part: ts.Node): boolean =>
    (ts.isIdentifier(part) && checker.getSymbolAtLocation(part)?.valueDeclaration === parameter) ||
    !!ts.forEachChild(part, observes);
  if (
    node.body.statements
      .slice(0, -1)
      .every(
        (s) =>
          ts.isExpressionStatement(s) &&
          ts.isCallExpression(s.expression) &&
          marker(checker, s.expression) === 'ensures' &&
          !observes(s),
      )
  )
    return last;
}

/** A spread gives a non-callable object. A typed Date constructor promises a Date on success.
 * An untyped constructor may return any object, including a function. */
export function constructedValue(lowering: Lowering, node: ts.ReturnStatement): Stmt[] {
  const loc = location(node);
  const name = lowering.freshCallbackBinding();
  const expr: Expr = { kind: 'var', name, loc };
  return [
    {
      kind: 'const',
      name,
      expr: { kind: 'apply', name: '#constructed', args: [], sort: 'unknown', fresh: true, loc },
      loc,
    },
    {
      kind: 'if',
      test: predicate(
        ts.isObjectLiteralExpression(node.expression!)
          ? 'NonCallableObject'
          : node.expression && ts.isNewExpression(node.expression) && ts.isIdentifier(node.expression.expression)
            ? 'Date'
            : 'object',
        expr,
        'unknown',
      )!,
      yes: [{ kind: 'return', expr, loc }],
      else: [{ kind: 'throw', values: [], loc }],
      loc,
    },
  ];
}
