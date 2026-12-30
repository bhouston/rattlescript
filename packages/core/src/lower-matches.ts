import ts from 'typescript';
import { unwrap } from './constant-tables.js';
import { always } from './evaluation-order.js';
import { builtIn } from './extensions.js';
import { captureBounds, nullable, predicate, type Expr, type Location, type Sort, type Stmt } from '@verifyscript/ir';
import { isRegExp } from './declared-sorts.js';
import type { Scope } from './loop-inference.js';
import { isMatchAll, matchAllPattern } from './lower-strings.js';
import { convert, executable, nothing, type Lowering, type Mode } from './lowering.js';
import { regexOf, valueSymbol } from './module-scope.js';
import { isAccess } from './module-writes.js';
import type { Typed } from './scalar.js';
import { proofOnly } from './syntax.js';
import { checked } from './tagged-unions.js';
import { fail, location } from './unsupported.js';

// `const it = s.matchAll(/a+/g)` is a local for the text that the iterator has not searched yet. Each `it.next()` takes
// the first match from its start and keeps what follows it. That is the search from `lastIndex` in the whole string,
// because no supported pattern looks at what is before a match. After the last match nothing is left, so the iterator
// stays done. Only calls of `next` can use its name, so nothing else can advance it. A match is never empty, so the
// result of a `next` is the text of the match, and the empty string if the iterator is done.

const createForm =
  'matchAll is supported only as the value of a const in a statement of its own, as in const it = s.matchAll(/a+/g), where it.next() gives each match, or directly in Array.from to collect match lengths';
const useForm = (name: string) =>
  `The iterator ${name} can be used only in ${name}.next(), and not in a nested function. It cannot be passed, returned, copied or visited by a loop`;
const nextForm =
  'Call next() where it always runs once, outside try, as in const m = it.next(). It can also be part of a return, an assignment or the test of an if, but not of an argument, a loop test or the right side of && or ||';
const readForm = 'Read the result of next() only as m.done, m.value[0] or m.value?.[0]';

/** Whether a call is `it.next()` with the method of the standard iterator. */
function isNext({ checker }: Lowering, node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node) || node.arguments.length || ts.isOptionalChain(node)) return false;
  const { expression: callee } = node;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'next') return false;
  const found = checker.getSymbolAtLocation(callee.name)?.declarations;
  return !!found?.length && found.every(builtIn);
}

const firstForm =
  'match with a pattern of the type RegExp is supported only as the value of a const, as in const m = s.match(pattern)';
const patternUse =
  'A pattern of the type RegExp can only be tested, passed on and given to match, as in const m = s.match(pattern). Its text and flags are unknown, and test and exec depend on lastIndex and can change it';
const firstReads =
  'Use the result of match only as a condition, in a comparison with null, or as m[0] or m?.[0]. Its other parts depend on the pattern and its flags';

/**
 * `const m = s.match(pattern)` for a pattern of the type RegExp. Its text, flags and lastIndex are unknown, so each call
 * has a new answer. If there is a match, `m[0]` is a part of the string: the first match, or with the g flag the first of
 * all. A call can write lastIndex, which no other expression can read, and throws if the pattern is frozen.
 */
function firstMatch(
  lowering: Lowering,
  d: ts.VariableDeclaration,
  value: ts.Expression,
  scope: Scope,
): Stmt[] | undefined {
  const { checker, fn } = lowering;
  if (!isFirstMatch(value, lowering)) return;
  const isConst = (d.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
  if (!isConst || !ts.isIdentifier(d.name) || fn.spec || fn.lemma) return fail(d, firstForm);
  const loc = location(d);
  const name = '#first' + d.pos;
  const text: Expr = { kind: 'var', name: name + '#text', loc };
  const pattern: Expr = { kind: 'var', name: name + '#pattern', loc };
  const part: Expr[] = [
    { kind: 'var', name: 'text', loc },
    { kind: 'var', name: 'result', loc },
  ];
  const source = lowering.expected(value.expression.expression, scope, executable, 'string');
  const { expr, sort } = lowering.expression(value.arguments[0]!, scope, executable);
  if (sort !== 'unknown') return fail(value.arguments[0]!, 'Only a top-level function can take a RegExp');
  const isPattern = predicate('RegExp', pattern, 'unknown')!;
  scope.set(name, 'string').set(name + '#found', 'boolean');
  lowering.firstMatches.set(checker.getSymbolAtLocation(d.name)!, name);
  return [
    { kind: 'const', name: name + '#text', expr: source, loc },
    { kind: 'const', name: name + '#pattern', expr, loc },
    {
      kind: 'const',
      name: name + '#found',
      expr: checked(
        lowering.freshCallbackBinding(),
        someValue('String.match', 'boolean', loc, { throws: true }),
        isPattern,
        'The pattern may not be a RegExp here',
        loc,
      ),
      loc,
    },
    {
      kind: 'const',
      name,
      expr: someValue('String.match', 'string', loc, {
        text,
        ensures: [{ kind: 'string', method: 'includes', args: part, loc }],
      }),
      loc,
    },
  ];
}

/** A new value of a sort at each evaluation, of which only `ensures` is known. */
const someValue = (
  name: string,
  sort: Sort,
  loc: Location,
  { text, ensures = [], throws }: { text?: Expr; ensures?: Expr[]; throws?: true },
): Expr => ({
  kind: 'external',
  receiver: '',
  spec: {
    name,
    params: text ? [{ name: 'text', sort: 'string' }] : [],
    fields: new Set(),
    float64: true,
    sort,
    requires: [],
    ensures,
    ...(throws && { throws }),
  },
  args: text ? [text] : [],
  loc,
});

/** `/a/` as the argument of a checked function, which knows of it only that it is a RegExp. */
export function patternArgument(lowering: Lowering, node: ts.Expression, mode: Mode): Typed | undefined {
  if (!ts.isRegularExpressionLiteral(node) || mode.inContract || mode.inCallback) return;
  if (mode.quantified || mode.inAssertion || lowering.fn.spec || lowering.fn.lemma) return;
  const call = node.parent;
  if (!ts.isCallExpression(call) || call.expression === node || !lowering.signatureOf(call.expression)) return;
  const loc = location(node);
  const ensures = [predicate('RegExp', { kind: 'var', name: 'result', loc }, 'unknown')!];
  return { sort: 'unknown', expr: someValue('RegExp', 'unknown', loc, { ensures }) };
}

/** Whether an expression is `s.match(pattern)` with a name whose pattern only its type describes. */
function isFirstMatch(
  node: ts.Expression,
  { checker, constants }: Lowering,
): node is ts.CallExpression & { expression: ts.PropertyAccessExpression } {
  if (!ts.isCallExpression(node) || ts.isOptionalChain(node) || node.typeArguments) return false;
  const { expression: callee, arguments: args } = node;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'match' || args.length !== 1) return false;
  const text = checker.getTypeAtLocation(callee.expression);
  return (
    !!(text.flags & ts.TypeFlags.StringLike) &&
    !!checker.getSymbolAtLocation(callee.name)?.declarations?.every(builtIn) &&
    ts.isIdentifier(unwrap(args[0]!)) &&
    !regexOf(args[0]!, checker, constants) &&
    isRegExp(checker.getTypeAtLocation(args[0]!))
  );
}

/** A use of the result of `firstMatch`. */
function firstRead(lowering: Lowering, node: ts.Expression, scope: Scope, condition: boolean): Typed | undefined {
  const { checker, firstMatches } = lowering;
  if (isFirstMatch(node, lowering)) return fail(node, firstForm);
  const access = ts.isCallExpression(node) ? node.expression : node;
  if (isAccess(access)) {
    const { expression: pattern } = access;
    const opaque = ts.isIdentifier(pattern) && isRegExp(checker.getTypeAtLocation(pattern));
    if (opaque && scope.get(lowering.irName(pattern)) === 'unknown') return fail(node, patternUse);
  }
  if (!firstMatches.size) return;
  const nameOf = (given: ts.Expression) => {
    const of = unwrap(given);
    const symbol = ts.isIdentifier(of) && of.pos >= 0 ? checker.getSymbolAtLocation(of) : undefined;
    const name = symbol && firstMatches.get(symbol);
    return name !== undefined && scope.has(name) ? name : undefined;
  };
  const loc = location(node);
  const found = (name: string): Expr => ({ kind: 'var', name: name + '#found', loc });
  if (ts.isBinaryExpression(node)) {
    const [, sign] = /^([!=])==?$/.exec(node.operatorToken.getText()) ?? [];
    const { left, right } = node;
    const isNull = (side: ts.Expression) => unwrap(side).kind === ts.SyntaxKind.NullKeyword;
    const name = sign && (isNull(right) ? nameOf(left) : isNull(left) ? nameOf(right) : undefined);
    if (!name) return;
    const operand = found(name);
    return { sort: 'boolean', expr: sign === '!' ? operand : { kind: 'unary', op: '!', operand, loc } };
  }
  if (ts.isIdentifier(node)) {
    const name = nameOf(node);
    if (name === undefined) return;
    return condition ? { sort: 'boolean', expr: found(name) } : fail(node, firstReads);
  }
  if (!isAccess(node)) return;
  const name = nameOf(node.expression);
  if (name === undefined) return;
  const index = ts.isElementAccessExpression(node) ? node.argumentExpression : undefined;
  if (!index || !ts.isNumericLiteral(index) || index.text !== '0') return fail(node, firstReads);
  const text: Expr = { kind: 'var', name, loc };
  if (!node.questionDotToken || !lowering.nullable) {
    const message = 'There may be no match here, so there is no text to read';
    return { sort: 'string', expr: checked(lowering.freshCallbackBinding(), text, found(name), message, loc) };
  }
  const sort = nullable('string', { null: false, undefined: true });
  const yes = convert({ sort: 'string', expr: text }, sort, node);
  const no = convert(nothing(undefined, loc), sort, node);
  return { sort, expr: { kind: 'conditional', test: found(name), yes, else: no, loc } };
}

/** `const it = s.matchAll(/a+/g)`, and `const m = it.next()`, whose call `matchReads` has lowered. */
export function matchLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const { checker, matches, matchIterators } = lowering;
  const value = d.initializer && unwrap(d.initializer);
  if (!value) return;
  const first = firstMatch(lowering, d, value, scope);
  if (first) return first;
  const isConst = (d.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
  if (
    isConst &&
    ts.isIdentifier(d.name) &&
    ts.isCallExpression(value) &&
    !ts.isOptionalChain(value) &&
    ts.isPropertyAccessExpression(value.expression) &&
    value.expression.name.text === 'exec' &&
    ts.isRegularExpressionLiteral(value.expression.expression) &&
    value.arguments.length === 1 &&
    !ts.isSpreadElement(value.arguments[0]!)
  ) {
    const regex = value.expression.expression.text;
    let bounds;
    try {
      bounds = captureBounds(regex);
    } catch (error) {
      return fail(value, (error as Error).message);
    }
    if (!bounds)
      return fail(value, 'Expected a mandatory capture with fixed-width text on both sides and anchors ^ and $');
    const loc = location(d);
    const name = '#exec' + d.pos;
    const expr = lowering.expected(value.arguments[0]!, scope, executable, 'string');
    scope.set(name, 'string');
    scope.set(name + '#found', 'boolean');
    lowering.captures.set(checker.getSymbolAtLocation(d.name)!, { name, ...bounds });
    const args: Expr[] = [{ kind: 'var', name, loc }];
    return [
      { kind: 'const', name, expr, loc },
      { kind: 'const', name: name + '#found', expr: { kind: 'string', method: 'test', regex, args, loc }, loc },
    ];
  }
  const found = matches.get(value);
  if (found !== undefined) {
    if (!isConst || !ts.isIdentifier(d.name))
      return fail(d, 'Name the result of next() in a const, as in const m = it.next()');
    matches.set(checker.getSymbolAtLocation(d.name)!, found);
    return [];
  }
  if (!isMatchAll(value, checker)) return;
  const { fn } = lowering;
  if (
    !isConst ||
    !ts.isIdentifier(d.name) ||
    (d.parent as ts.VariableDeclarationList).declarations.length !== 1 ||
    fn.spec ||
    fn.lemma
  )
    return fail(d, createForm);
  if (!ts.isVariableStatement(d.parent.parent) || ts.isOptionalChain(value)) return fail(d, createForm);
  const regex = matchAllPattern(value, checker);
  const own = ts.findAncestor(d, ts.isFunctionLike);
  const symbol = checker.getSymbolAtLocation(d.name)!;
  const check = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node !== d.name && valueSymbol(node, checker) === symbol) {
      const call = ts.isPropertyAccessExpression(node.parent) && node.parent.parent;
      if (!call || !isNext(lowering, call) || ts.findAncestor(node, ts.isFunctionLike) !== own)
        fail(node, useForm(node.text));
    }
    ts.forEachChild(node, check);
  };
  check(d.parent.parent.parent);
  const loc = location(d);
  const name = '#matches' + d.pos;
  const { expression: source } = value.expression;
  const expr = lowering.expected(source, scope, executable, 'string');
  scope.set(name, 'string');
  matchIterators.set(symbol, { name, regex });
  return [{ loc, kind: 'let', name, expr }];
}

/** Lower each `it.next()` in a statement before it. They run in the order of the source, and nothing else sees them. */
export function matchReads(lowering: Lowering, node: ts.Statement, scope: Scope): Stmt[] {
  const { checker, matches, matchIterators } = lowering;
  if (!matchIterators.size) return [];
  const part =
    ts.isIfStatement(node) || ts.isReturnStatement(node) || ts.isExpressionStatement(node)
      ? node.expression
      : ts.isVariableStatement(node)
        ? node
        : undefined;
  const made: Stmt[] = [];
  const visit = (call: ts.Node): void => {
    ts.forEachChild(call, visit);
    if (!isNext(lowering, call)) return;
    const { expression: receiver } = call.expression as ts.PropertyAccessExpression;
    const iterator = matchIterators.get(checker.getSymbolAtLocation(receiver)!);
    if (!iterator || !scope.has(iterator.name)) return;
    // What a chain starts with always runs, as in `it.next().value?.[0]`.
    let head: ts.Node = call;
    while (isAccess(head.parent) && head.parent.expression === head) head = head.parent;
    // A handler could tell how far the iterator got before an exception, and a default in a pattern may not run.
    const inPattern = ts.findAncestor(call, ts.isBindingElement);
    if (!always(head, node) || inPattern || proofOnly(node) || ts.findAncestor(node, ts.isTryStatement))
      fail(call, nextForm);
    const { name, regex } = iterator;
    const loc = location(call);
    const rest: Expr = { kind: 'var', name, loc };
    const args: Expr[] = [rest, { kind: 'literal', value: regex, loc }];
    const text = '#match' + call.pos;
    made.push(
      { kind: 'const', name: text, expr: { kind: 'string', method: 'match', regex, args, loc }, loc },
      { kind: 'assign', name, expr: { kind: 'string', method: 'afterMatch', regex, args, loc }, loc },
    );
    scope.set(text, 'string');
    matches.set(call, text);
  };
  if (part) visit(part);
  return made;
}

/** `m.done`, `m.value[0]` and `m.value?.[0]` of a result of `next`. Any other use of one has a message. */
export function matchRead(lowering: Lowering, node: ts.Expression, scope: Scope, condition = false): Typed | undefined {
  const first = firstRead(lowering, node, scope, condition);
  if (first) return first;
  const { checker, matches, matchIterators } = lowering;
  if (lowering.captures.size) {
    const index = ts.isElementAccessExpression(node) ? node : undefined;
    const id = index?.expression ?? node;
    const capture = ts.isIdentifier(id) && lowering.captures.get(checker.getSymbolAtLocation(id)!);
    if (capture && scope.has(capture.name)) {
      const loc = location(node);
      const found: Expr = { kind: 'var', name: capture.name + '#found', loc };
      const parent = node.parent;
      if (
        !index &&
        ((ts.isConditionalExpression(parent) && parent.condition === node) ||
          (ts.isIfStatement(parent) && parent.expression === node) ||
          (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken))
      )
        return { sort: 'boolean', expr: found };
      if (
        !index ||
        index.questionDotToken ||
        !ts.isNumericLiteral(index.argumentExpression) ||
        !['0', '1'].includes(index.argumentExpression.text)
      )
        return fail(node, 'Test the match or read match[0] or match[1]');
      const text: Expr = { kind: 'var', name: capture.name, loc };
      const args: Expr[] = [text, { kind: 'literal', value: capture.prefix, loc }];
      if (capture.suffix) args.push({ kind: 'literal', value: -capture.suffix, loc });
      const result: Expr =
        index.argumentExpression.text === '0' ? text : { kind: 'string', method: 'slice', args, loc };
      return {
        sort: 'string',
        expr: checked(lowering.freshCallbackBinding(), result, found, 'The regular expression may not match', loc),
      };
    }
  }
  if (isMatchAll(node, checker)) return fail(node, createForm);
  // Only a name can stand for a result or an iterator.
  const symbolOf = (of: ts.Expression) =>
    ts.isIdentifier(of) && of.pos >= 0 ? checker.getSymbolAtLocation(of) : undefined;
  const resultOf = (given: ts.Expression) => {
    const of = unwrap(given);
    const symbol = matches.size ? symbolOf(of) : undefined;
    const name = matches.get(of) ?? (symbol && matches.get(symbol));
    if (name !== undefined) return scope.has(name) ? name : undefined;
    if (!isNext(lowering, of)) return;
    const receiver = unwrap((of.expression as ts.PropertyAccessExpression).expression);
    if (isMatchAll(receiver, checker)) return fail(receiver, createForm);
    const iterator = symbolOf(receiver);
    return iterator && matchIterators.has(iterator) ? fail(of, nextForm) : undefined;
  };
  const valueOf = (given: ts.Expression) => {
    const value = unwrap(given);
    return ts.isPropertyAccessExpression(value) && value.name.text === 'value' ? resultOf(value.expression) : undefined;
  };
  const loc = location(node);
  const textOf = (name: string): Expr => ({ kind: 'var', name, loc });
  const is = (op: '===' | '!==', name: string): Expr => {
    return { kind: 'binary', op, left: textOf(name), right: { kind: 'literal', value: '', loc }, loc };
  };
  if (ts.isPropertyAccessExpression(node)) {
    const name = resultOf(node.expression);
    if (name === undefined) return valueOf(node.expression) === undefined ? undefined : fail(node, readForm);
    return node.name.text === 'done' ? { sort: 'boolean', expr: is('===', name) } : fail(node, readForm);
  }
  if (ts.isElementAccessExpression(node)) {
    const name = valueOf(node.expression);
    if (name === undefined) return;
    if (!ts.isNumericLiteral(node.argumentExpression) || node.argumentExpression.text !== '0') fail(node, readForm);
    if (!node.questionDotToken || !lowering.nullable) {
      const message = 'The iterator can be done here, so there may be no match to read';
      const expr = checked(lowering.freshCallbackBinding(), textOf(name), is('!==', name), message, loc);
      return { sort: 'string', expr };
    }
    const sort = nullable('string', { null: false, undefined: true });
    const yes = convert(nothing(undefined, loc), sort, node);
    const no = convert({ sort: 'string', expr: textOf(name) }, sort, node);
    return { sort, expr: { kind: 'conditional', test: is('===', name), yes, else: no, loc } };
  }
  const whole = ts.isIdentifier(node) || ts.isCallExpression(node);
  return whole && resultOf(node) !== undefined ? fail(node, readForm) : undefined;
}
