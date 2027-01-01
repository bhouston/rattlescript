import ts from 'typescript';
import { hasDate, isDate } from './declared-sorts.js';
import type { Expr, Stmt } from '@verifyscript/ir';
import { children, parts, setters } from '@verifyscript/ir';
import type { Scope } from './loop-inference.js';
import { platformGlobal } from './library.js';
import { convert, executable, isUndefined, type Lowering, type Mode } from './lowering.js';
import { convertAny, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

// A Date has the sort unknown, and its time value is a function of the object, except at a terminal setter. The
// other getters depend on a time zone, also on that of a subclass, so only the ranges of the ES pack are known of them.
// A Date that the function makes itself is a local with the sort of its time value, which a setter assigns. That is
// enough because nothing else can reach the object.

/** The time value of a Date, or of a `new Date(x)`, which has no value of its own. Undefined for anything else. */
function timeValue(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Expr | undefined {
  if (ts.isParenthesizedExpression(node)) return timeValue(lowering, node.expression, scope, mode);
  const { checker } = lowering;
  const loc = location(node);
  if (isDateCall(node, checker)) {
    const [value, ...others] = node.arguments ?? [];
    if (!value) {
      const spec = lowering.libs.get('DateConstructor')?.external.get('now');
      if (!spec || (!lowering.mixed && !lowering.float64))
        return fail(node, 'new Date() requires the ES pack and float64 mode');
      if (lowering.proofContext(mode) || mode.quantified)
        return fail(node, 'new Date() is supported only in executable code because the clock can change');
      // Keep the Date node so the audit of implicit valueOf calls sees +new Date() and comparisons.
      const operand: Expr = { kind: 'external', receiver: 'Date', spec, args: [], loc };
      return { kind: 'date', of: 'own', operand, loc };
    }
    if (others.length >= parts.length || node.arguments!.some(ts.isSpreadElement))
      return fail(node, 'new Date takes no arguments, one number, string or Date, or two to seven numbers');
    if (others.length) {
      if (mode.quantified || lowering.fn.spec)
        fail(node, 'new Date(year, month) is unsupported here, because each call can have another offset from UTC');
      const args = node.arguments!.map((arg) => lowering.expected(arg, scope, mode, 'float64'));
      const zero: Expr = { kind: 'literal', value: 0, floating: true, loc };
      const start: Expr = {
        kind: 'date',
        of: 'new',
        operand: convert({ sort: 'float64', expr: zero }, 'unknown', node),
        loc,
      };
      return {
        kind: 'date',
        of: 'set',
        name: 'Parts',
        operand: { kind: 'date', of: 'own', operand: start, loc },
        args,
        loc,
      };
    }
    const copied = timeValue(lowering, value, scope, mode);
    if (copied) return copied;
    const given = lowering.expression(value, scope, mode);
    // ToNumber of a Date is already a clipped time (including NaN). Preserve that
    // fact through the copy instead of boxing it as an arbitrary numeric input.
    if (given.expr.kind === 'date' && (given.expr.of === 'time' || given.expr.of === 'own')) return given.expr;
    return { kind: 'date', of: 'new', operand: convert(given, 'unknown', value), loc };
  }
  if (ts.isIdentifier(node) && lowering.dates.has(lowering.nameOf(node)))
    return { kind: 'date', of: 'own', operand: { kind: 'var', name: lowering.irName(node), loc }, loc };
  if (!isDate(checker.getTypeAtLocation(node))) return;
  const { sort, expr } = lowering.expression(node, scope, mode);
  return sort === 'unknown' ? { kind: 'date', of: 'time', operand: expr, loc } : undefined;
}

const isDateCall = (node: ts.Expression, checker: ts.TypeChecker): node is ts.NewExpression =>
  ts.isNewExpression(node) && platformGlobal(node.expression, checker) && node.expression.text === 'Date';

export const dateUse = (name: string) =>
  `The Date ${name} that this function makes can be used only through its methods, +${name}, a comparison such as ${name} < other, and new Date(${name}), and not in a nested function. Pass it only to a checked Date parameter for a scalar result or in a direct final return, or to a function returning a Date with @fresh. Otherwise use ${name}.getTime() there`;

/** Whether an expression is the result of the function, also as an arm of a conditional. */
export function isResult({ declaration }: Lowering, node: ts.Expression): boolean {
  let at: ts.Node = node;
  while (
    ts.isParenthesizedExpression(at.parent) ||
    (ts.isConditionalExpression(at.parent) && at.parent.condition !== at)
  )
    at = at.parent;
  if (at.parent === declaration) return at === declaration.body;
  return ts.isReturnStatement(at.parent) && ts.findAncestor(at, ts.isFunctionLike) === declaration;
}

/** A Date that the function makes, as its result. Nothing changes it any more. */
export const madeDate = (operand: Expr): Typed => ({
  sort: 'unknown',
  expr: { kind: 'date', of: 'made', operand, loc: operand.loc },
});

/** Reject a result of a function with `@fresh` that can be an object which something else holds. */
export function refuseShared(lowering: Lowering, node: ts.Expression, scope: Scope): void {
  if (ts.isParenthesizedExpression(node)) return refuseShared(lowering, node.expression, scope);
  if (ts.isConditionalExpression(node)) {
    refuseShared(lowering, node.whenTrue, scope);
    return refuseShared(lowering, node.whenFalse, scope);
  }
  if (node.kind === ts.SyntaxKind.NullKeyword || isUndefined(lowering, node, scope)) return;
  if (isDateCall(node, lowering.checker) || (ts.isIdentifier(node) && lowering.dates.has(lowering.nameOf(node))))
    return;
  if (ts.isCallExpression(node) && lowering.signatureOf(node.expression)?.fn.fresh) return;
  fail(
    node,
    'A function with @fresh has to return a new object: new Date(x), a Date that it makes in a const, the call of a function with @fresh, null or undefined',
  );
}

/**
 * A scalar cannot retain an alias to the argument. A fresh result cannot alias it either. Any other Date result may alias
 * it, so only hand it straight back to the caller, outside try/finally.
 * In particular an expanded call, a trusted callback or a promise could
 * keep the reference after this function continues.
 */
export function dateArgument(lowering: Lowering, use: ts.Identifier): boolean {
  const call = use.parent;
  if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isIdentifier(call.expression)) return false;
  const index = call.arguments.indexOf(use);
  const target = lowering.signatureOf(call.expression);
  if (
    !target ||
    (target.trusted && !target.fn.fresh) ||
    target.methods ||
    target.captured ||
    target.fn.expanded ||
    target.fn.spec ||
    target.fn.lemma ||
    target.fn.functions ||
    target.fn.callback ||
    lowering.fn.fresh
  )
    return false;
  const param = target.declaration.parameters[index];
  const { checker } = lowering;
  if (!param || !hasDate(checker.getTypeAtLocation(param))) return false;
  const type = checker.getTypeAtLocation(call);
  if (target.fn.fresh && isDate(type)) return true;
  if (
    type.flags &
    (ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.StringLike | ts.TypeFlags.BooleanLike)
  )
    return true;
  return isDate(type) && ts.isReturnStatement(call.parent) && call.parent.parent === lowering.declaration.body;
}

/** Whether a use of a Date reads its time value, calls a method or returns it. */
function direct(use: ts.Identifier, lowering: Lowering): boolean {
  if (isResult(lowering, use) || dateArgument(lowering, use)) return true;
  const { checker } = lowering;
  let node: ts.Expression = use;
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent))
    return !parent.questionDotToken && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.PlusToken;
  if (ts.isBinaryExpression(parent)) {
    if (
      parent.left === use &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isExpressionStatement(parent.parent)
    )
      return isDateCall(parent.right, checker);
    return /^[<>]=?$/.test(parent.operatorToken.getText());
  }
  return isDateCall(parent as ts.Expression, checker);
}

/** Whether the function has to own the Date that a call returns, because it changes it or returns it as a new one. */
function owns(lowering: Lowering, d: ts.VariableDeclaration, name: string): boolean {
  const init = d.initializer!;
  if (!ts.isCallExpression(init) || !lowering.signatureOf(init.expression)?.fn.fresh) return false;
  if (!isDate(lowering.checker.getTypeAtLocation(d.name))) return false;
  const needs = (node: ts.Node): boolean =>
    ts.isIdentifier(node) && node !== d.name && lowering.nameOf(node) === name
      ? (ts.isPropertyAccessExpression(node.parent) && node.parent.name.text.startsWith('set')) ||
        (!!lowering.fn.fresh && isResult(lowering, node))
      : !!ts.forEachChild(node, needs);
  return needs(d.parent.parent.parent);
}

/** `const d = new Date(x)`, or the call of a function with `@fresh`: a Date that only this function can see. */
export function newDate(lowering: Lowering, d: ts.VariableDeclaration, name: string, scope: Scope): Stmt[] | undefined {
  const { checker, mixed, float64 } = lowering;
  const init = d.initializer!;
  if (!lowering.nullable || !(isDateCall(init, checker) || owns(lowering, d, name))) return;
  const reassignable = !!(d.parent.flags & ts.NodeFlags.Let) && isDateCall(init, checker);
  if ((!reassignable && !(d.parent.flags & ts.NodeFlags.Const)) || !ts.isVariableStatement(d.parent.parent))
    fail(d, 'A local for new Date(x) must be a const in a statement of its own');
  if (!mixed && !float64) fail(d, 'A local for new Date(x) requires float64 mode');
  if (!isDate(checker.getTypeAtLocation(d.name))) fail(d, 'A local for new Date(x) must have the type Date');
  const own = ts.findAncestor(d, ts.isFunctionLike);
  const check = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node !== d.name && lowering.nameOf(node) === name)
      if (ts.findAncestor(node, ts.isFunctionLike) !== own || !direct(node, lowering)) fail(node, dateUse(node.text));
    ts.forEachChild(node, check);
  };
  check(d.parent.parent.parent);
  const loc = location(d);
  const expr: Expr = { kind: 'date', of: 'own', operand: timeValue(lowering, init, scope, executable)!, loc };
  scope.set(name, 'float64');
  lowering.dates.set(name, isDateCall(init, checker));
  return [{ loc, kind: 'const', name, expr }];
}

// Replace a local Date by a new, unaliased one. Compute its time before overwriting the old time.
export function replaceDate(lowering: Lowering, name: string, right: ts.Expression, scope: Scope): Stmt {
  if (!isDateCall(right, lowering.checker)) return fail(right, 'Assign a new Date to a Date local');
  const loc = location(right);
  const expr: Expr = { kind: 'date', of: 'own', operand: timeValue(lowering, right, scope, executable)!, loc };
  return { kind: 'assign', name, expr, loc };
}

// The setter changes time but preserves identity. No operation after the setter may observe a time,
// even through an alias, another call or a contract. Callers cannot rely on an unchanged argument.
function terminalSetter(lowering: Lowering, receiver: ts.Expression, call: ts.CallExpression) {
  const { fn, declaration, checker } = lowering;
  if (
    !ts.isIdentifier(receiver) ||
    !declaration.body ||
    !ts.isBlock(declaration.body) ||
    fn.expanded ||
    fn.fresh ||
    fn.trusted ||
    fn.spec ||
    fn.lemma ||
    fn.promise ||
    fn.invariants?.length ||
    fn.callback ||
    fn.generator ||
    lowering.outer ||
    !declaration.parameters.some(
      (p) => checker.getSymbolAtLocation(receiver)?.valueDeclaration === p && isDate(checker.getTypeAtLocation(p)),
    )
  )
    return false;
  const lines = declaration.body.statements;
  const last = lines.at(-1);
  if (
    lines.at(-2) !== call.parent ||
    !last ||
    !ts.isReturnStatement(last) ||
    !last.expression ||
    !ts.isIdentifier(last.expression) ||
    checker.getSymbolAtLocation(last.expression) !== checker.getSymbolAtLocation(receiver)
  )
    return false;
  const identityOnly = (e: Expr): boolean =>
    ['var', 'literal', 'binary', 'test', 'unary', 'conditional', 'convert'].includes(e.kind) &&
    children(e).every(identityOnly);
  if (fn.ensures.some(({ expr }) => !identityOnly(expr)))
    fail(call, 'After changing a Date parameter, check identity without reading its time or calling another function');
  return true;
}

/** A setter statement on a private Date or just before returning a changed parameter. */
export function dateUpdate(lowering: Lowering, call: ts.CallExpression, scope: Scope): Stmt[] | undefined {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || !callee.name.text.startsWith('set')) return;
  const operand = timeValue(lowering, callee.expression, scope, executable);
  if (operand?.kind !== 'date' || operand.operand.kind !== 'var') return;
  const parameter = operand.of === 'time' && terminalSetter(lowering, callee.expression, call);
  if (!parameter && operand.of !== 'own') return;
  const loc = location(call);
  const method = callee.name.text;
  const field = method.slice('set'.length);
  const unit = field.replace(/^UTC/, '');
  const most = method === 'setTime' ? 1 : Object.hasOwn(setters, unit) ? setters[unit]!.length : 0;
  if (!most) fail(call, `Date.${method} is unsupported. Use setTime, or a setter such as setMonth or setUTCHours`);
  if (!call.arguments.length || call.arguments.length > most || call.arguments.some(ts.isSpreadElement))
    fail(call, `Expected ${most > 1 ? `1 to ${most} arguments` : 'one argument'} for Date.${method}`);
  const args = call.arguments.map((arg) => lowering.expected(arg, scope, executable, 'float64'));
  const [first] = args;
  const clipped: Expr = {
    kind: 'date',
    of: 'new',
    operand: convert({ sort: 'float64', expr: first! }, 'unknown', call),
    loc,
  };
  const expr: Expr =
    method === 'setTime'
      ? { kind: 'date', of: 'own', operand: clipped, loc }
      : { kind: 'date', of: 'set', name: field, operand, args, loc };
  if (parameter) {
    lowering.fn.standaloneEffect = 'changes a Date parameter';
    return [{ loc, kind: 'const', name: '#changedDate', expr }];
  }
  // This distinction only changes how a modeled interruption is explained.
  const literalArguments = call.arguments.every(
    (arg) =>
      ts.isNumericLiteral(arg) ||
      (ts.isPrefixUnaryExpression(arg) &&
        (arg.operator === ts.SyntaxKind.MinusToken || arg.operator === ts.SyntaxKind.PlusToken) &&
        ts.isNumericLiteral(arg.operand)),
  );
  const calls = { dateSetter: 'Date.' + method, literalArguments };
  return [{ loc, kind: 'assign', name: operand.operand.name, expr, calls }];
}

/** `+d`, `d1 < d2`, a call of a method of a Date, and `new Date(x)` where it cannot be. */
export function dateValue(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const { checker, libs, mixed, float64 } = lowering;
  const loc = location(node);
  const time = (value: ts.Expression) => timeValue(lowering, value, scope, mode);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.PlusToken) {
    const expr = time(node.operand);
    if (expr) return { sort: 'float64', expr };
    const type = checker.getTypeAtLocation(node.operand);
    if (
      !type.isUnion() ||
      !hasDate(type) ||
      !type.types.every((t) => isDate(t) || t.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike))
    )
      return;
    const value = lowering.expected(node.operand, scope, mode, 'unknown');
    const name = lowering.freshCallbackBinding();
    const operand: Expr = { kind: 'var', name, loc };
    // Keep the number unchanged, including -0. Only a Date reads the clipped time value.
    const date: Expr = { kind: 'test', test: 'instanceof', of: 'Date', operand, loc };
    const body: Expr = {
      kind: 'conditional',
      loc,
      test: date,
      yes: { kind: 'date', of: 'time', operand, loc },
      else: convertAny(operand, 'float64', true),
    };
    // A cast can hide a bigint. Unlike Number(x), unary plus throws for it.
    const is = (of: string): Expr => ({ kind: 'test', test: 'typeof', of, operand, loc });
    const primitive: Expr = { kind: 'binary', op: '||', left: is('number'), right: is('string'), loc };
    const check = {
      expr: { kind: 'binary', op: '||', left: date, right: primitive, loc } as Expr,
      message: 'Unary plus requires a Date, a number or a string here',
    };
    return { sort: 'float64', expr: { kind: 'binding', name, value, body, check, loc } };
  }
  if (ts.isBinaryExpression(node) && /^[<>]=?$/.test(node.operatorToken.getText())) {
    const left = time(node.left);
    const right = left && time(node.right);
    return right && { sort: 'boolean', expr: { kind: 'binary', op: node.operatorToken.getText(), left, right, loc } };
  }
  if (isDateCall(node, checker)) {
    if (isResult(lowering, node)) return madeDate(time(node)!);
    fail(
      node,
      'new Date(x) is supported only as the value of a const, as a result, or where its time value is used at once, as in +new Date(x), new Date(x).getTime() and new Date(x) < new Date(y)',
    );
  }
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const { expression: receiver, name, questionDotToken } = node.expression;
  if (questionDotToken || node.questionDotToken || !isDate(checker.getTypeAtLocation(receiver))) return;
  const date = time(receiver);
  if (!date) return;
  const method = name.text;
  const own = date.kind === 'date' && date.of === 'own';
  if (method.startsWith('set'))
    fail(
      node,
      own
        ? `Call Date.${method} only as a statement, and read the new time with getTime()`
        : `Date.${method} is supported only for a Date that the function makes itself, as in const d = new Date(x)`,
    );
  const exact = method === 'getTime' || method === 'valueOf';
  const spec = libs.get('Date')?.external.get(method);
  if (!exact && !spec && method !== 'toISOString')
    fail(node, `Date.${method} is unsupported. Use getTime, or a getter such as getMonth or getUTCHours`);
  if (node.arguments.length) fail(node, `Expected no arguments for Date.${method}`);
  if (exact) return { sort: 'float64', expr: date };
  // A temporary has ordinary UTC methods even when its time was copied from a subclass.
  let source: ts.Expression = receiver;
  while (ts.isParenthesizedExpression(source)) source = source.expression;
  const made = isDateCall(source, checker);
  // A function with @fresh can return a Date of a subclass, which has a time zone of its own.
  const host = made || (ts.isIdentifier(source) && lowering.dates.get(lowering.nameOf(source)) === true);
  if (method === 'toISOString') {
    if (!host)
      return fail(
        node,
        'Date.toISOString is supported only on a new Date made here, because a subclass can override it',
      );
    if (mode.quantified || lowering.proofContext(mode))
      return fail(node, 'Date.toISOString is supported only in executable code');
    if (!mixed && !float64) return fail(node, 'Date.toISOString requires float64 mode');
    const stamp: Expr = { kind: 'var', name: 'time', loc };
    const methodName = 'Date.toISOString';
    return {
      sort: 'string',
      expr: {
        kind: 'external',
        receiver: 'Date',
        args: [date],
        loc,
        spec: {
          name: methodName,
          params: [{ name: 'time', sort: 'float64' }],
          fields: new Set(),
          float64: true,
          sort: 'string',
          requires: [{ kind: 'binary', op: '===', left: stamp, right: stamp, loc }],
          asks: ['Date.toISOString requires a valid Date'],
          ensures: [
            {
              kind: 'binary',
              op: '!==',
              left: { kind: 'var', name: 'result', loc },
              right: { kind: 'literal', value: '', loc },
              loc,
            },
          ],
          declaration: {
            name: methodName,
            ...loc,
            declaration: 'Date.prototype.toISOString returns a nonempty string for a valid Date.',
          },
        },
      },
    };
  }
  const utc = (own || made) && /^getUTC(.*)$/.exec(method)?.[1];
  if (utc && !mode.quantified)
    return { sort: 'float64', expr: { kind: 'date', of: 'get', name: utc, operand: date, args: [], loc } };
  if (mode.quantified || (lowering.proofContext(mode) && (!host || lowering.fn.spec)))
    fail(
      node,
      host
        ? `Date.${method} is unsupported in a quantifier, an array callback and a spec function. Use getTime() there`
        : `Date.${method} is supported only in executable code, because two calls are unrelated here. Use getTime() in a contract`,
    );
  if (!mixed && !float64) fail(node, `Date.${method} requires float64 mode`);
  return { sort: 'float64', expr: { kind: 'external', receiver: 'Date', spec: spec!, args: [], date, host, loc } };
}
