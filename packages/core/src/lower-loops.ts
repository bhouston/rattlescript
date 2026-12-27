import ts from 'typescript';
import { elementSort, isArray, statements as allStatements } from './ir.js';
import type { Expr, Sort, Stmt } from './ir.js';
import { guess, inferLoop, type Scope } from './loop-inference.js';
import { setUses } from './lower-arrays.js';
import { waits } from './lower-await.js';
import { assign, variables } from './lower-locals.js';
import { bindPath, firstField, isObjectKeys, mapUses, recordPath, valuesSort } from './lower-records.js';
import { unnamed } from './record-results.js';
import { splitArray } from './lower-strings.js';
import { contract, executable, generated, loopTest, marker, type Lowering } from './lowering.js';
import { compoundOperator, numeric } from './scalar.js';
import { isNative } from './syntax.js';
import { fail, location } from './unsupported.js';

export function measure(lowering: Lowering, arg: ts.Expression, scope: Scope): Expr {
  const value = lowering.expression(arg, scope, contract);
  if (value.sort === 'float64' || value.sort === 'float32')
    fail(arg, 'Use a bigint termination measure in float64 mode');
  if (value.sort === 'boolean') fail(arg, 'Expected numeric decreases measure');
  return value.expr;
}

/** The `++` or `--` that a test evaluates before anything else, and always. */
function leadingUpdate(test: ts.Expression) {
  let first = test;
  while (ts.isParenthesizedExpression(first) || ts.isBinaryExpression(first))
    first = ts.isBinaryExpression(first) ? first.left : first.expression;
  if ((ts.isPrefixUnaryExpression(first) || ts.isPostfixUnaryExpression(first)) && compoundOperator(first.operator))
    return first;
}

// `while (++i < n) body` is `i = i + 1; while (i < n) { body; i = i + 1 }`, and a `continue` goes to the update.
// The update runs before each evaluation of the test, also the last one, and `break` skips it.
export function whileLoop(lowering: Lowering, node: ts.WhileStatement, scope: Scope): Stmt[] {
  const update = leadingUpdate(node.expression);
  const step = update ? assign(lowering, update, update, scope)! : [];
  // The calls of the test run after the update.
  for (const stmt of step) stmt.calls = false;
  if (update) {
    const loc = location(update);
    const name = lowering.irName(update.operand as ts.Identifier);
    const sort = scope.get(name) as Sort;
    const value: Expr = { kind: 'var', name, loc };
    if (!numeric(sort) && sort !== 'bigint') fail(update, 'Expected a number');
    if (ts.isPrefixUnaryExpression(update)) lowering.updates.set(update, { sort, expr: value });
    else {
      // In binary64, undoing the update can give another value than the one before it.
      if (sort !== 'number' && sort !== 'bigint')
        fail(update, `${update.getText()} in a condition needs an integer. Declare ${update.operand.getText()} as int`);
      const one: Expr = { kind: 'literal', value: sort === 'bigint' ? 1n : 1, loc };
      const op = update.operator === ts.SyntaxKind.MinusMinusToken ? '+' : '-';
      lowering.updates.set(update, { sort, expr: { kind: 'binary', op, left: value, right: one, loc } });
    }
  }
  return [
    ...step,
    ...loop(lowering, node, scope, lowering.condition(node.expression, scope, loopTest), undefined, step),
  ];
}

// Every loop form lowers to the same checked while. `head` runs after the
// annotations (so invariants cannot see it) and `tail` after the body.
// A for...of counter is hidden, so its bounds are always added.
function loop(
  lowering: Lowering,
  node: ts.IterationStatement,
  scope: Scope,
  test: Expr,
  head: (inner: Scope) => Stmt[] = () => [],
  tail: Stmt[] = [],
  counter = false,
): Stmt[] {
  const { checker, fn } = lowering;
  const statements = ts.isBlock(node.statement) ? node.statement.statements : [node.statement];
  const invariants: Expr[] = [];
  let decreases: Expr | undefined;
  for (const annotation of statements) {
    if (!ts.isExpressionStatement(annotation) || !ts.isCallExpression(annotation.expression)) break;
    const call = annotation.expression;
    const kind = marker(checker, call);
    if (kind !== 'invariant' && kind !== 'decreases') break;
    if (call.questionDotToken || call.arguments.length !== 1) fail(call, 'Expected one loop annotation argument');
    if (!generated(call)) lowering.hiddenCalls++;
    const arg = call.arguments[0]!;
    if (kind === 'decreases') {
      decreases = measure(lowering, arg, scope);
      break;
    }
    invariants.push(lowering.expected(arg, scope, contract, 'boolean'));
  }
  const annotations = invariants.length + (decreases ? 1 : 0);
  const first = statements[annotations];
  if (
    decreases &&
    first &&
    ts.isExpressionStatement(first) &&
    ts.isCallExpression(first.expression) &&
    marker(checker, first.expression) === 'invariant'
  )
    fail(first, 'Unsupported loop. Put invariants before decreases');
  const inner = new Map(scope);
  lowering.loops++;
  const body = [...head(inner), ...statements.slice(annotations).flatMap((s) => lowering.statement(s, inner)), ...tail];
  lowering.loops--;
  const inferred: { invariant?: string; decreases?: string } = {};
  const candidates: Expr[] = [];
  const filled: Expr[] = [];
  // Unique, so that no loop inside this one changes it.
  const start = '#start' + node.pos;
  const before: Stmt[] = [];
  const update = ts.isWhileStatement(node) ? leadingUpdate(node.expression) : undefined;
  const up = update?.operator === ts.SyntaxKind.PlusPlusToken;
  const zero = update ? (up ? '-1' : '1') : '0';
  if (!invariants.length || !decreases || counter) {
    const candidate = inferLoop(test, scope, body, start, (index) => counter || startsAt(lowering, node, index, zero));
    if (!candidate)
      fail(
        node,
        isNative(node.getSourceFile())
          ? 'Unsupported loop. Write invariant and decreases clauses before the body'
          : 'Unsupported loop. Add /** @invariant ... @decreases ... */ directly before it, or start the body with invariant(...) followed by decreases(...)',
      );
    if (!invariants.length) {
      const { index, sort, limit, guesses } = candidate;
      inferred.invariant = candidate.bounds;
      // Ahead of the other guesses, whose number is limited.
      candidates.push(...candidate.relations);
      const found = guess(index, sort, limit, scope, body, fn, candidate.down, guesses);
      candidates.push(...found.guesses);
      filled.push(...found.filled);
      const loc = location(node);
      if (candidate.start) before.push({ kind: 'const', name: start, expr: { kind: 'var', name: index, loc }, loc });
      for (const { name, of } of candidate.entry)
        before.push({ kind: 'const', name, expr: { kind: 'var', name: of, loc }, loc });
    }
    if (!invariants.length || counter) invariants.push(candidate.invariant);
    if (!decreases) {
      decreases = candidate.decreases;
      inferred.decreases = candidate.distance;
    }
  }
  // A local that starts without a value often has one before the loop, and then keeps one.
  for (const name of new Set([...allStatements(body)].map((s) => (s.kind === 'assign' ? s.name : ''))))
    if (lowering.unset.has(name) && scope.has(name)) {
      const loc = location(node);
      const [left, right]: Expr[] = [
        { kind: 'var', name, loc },
        { kind: 'literal', value: undefined, loc },
      ];
      candidates.unshift({ kind: 'binary', op: '!==', left: left!, right: right!, loc });
    }
  // `r[i++] = e` fills an array if the counter is the length.
  for (const s of allStatements(body))
    if (s.kind === 'assign' && s.expr.kind === 'store' && s.expr.append && scope.has(s.name)) {
      const { index: left, name, loc } = s.expr;
      if (left.kind === 'var' && scope.has(left.name))
        filled.unshift({ kind: 'binary', op: '===', left, right: { kind: 'length', name, loc }, loc });
    }
  // The value before a postfix update is a safe integer, so the test can compute it from the value after.
  if (update && ts.isPostfixUnaryExpression(update)) {
    const loc = location(update);
    const value: Expr = { kind: 'var', name: lowering.irName(update.operand as ts.Identifier), loc };
    const last: Expr = { kind: 'literal', value: Number.MAX_SAFE_INTEGER, loc };
    const least: Expr = { kind: 'unary', op: '-', operand: last, loc };
    if (scope.get(value.name) === 'number')
      invariants.push({ kind: 'binary', op: '<', left: up ? least : value, right: up ? value : last, loc });
  }
  return [
    ...before,
    {
      kind: 'while',
      loc: location(node),
      test,
      invariants,
      decreases,
      inferred,
      body,
      update: tail,
      ...((candidates.length || filled.length) && { candidates: [...candidates, ...filled], filled: new Set(filled) }),
    },
  ];
}

/** Whether the last mention of a local before a loop declares it with this literal. The engine still checks the bounds. */
function startsAt(lowering: Lowering, node: ts.IterationStatement, name: string, value: string) {
  const { parent } = node;
  const before: ts.Node[] = ts.isBlock(parent) ? parent.statements.slice(0, parent.statements.indexOf(node)) : [];
  if (ts.isForStatement(node) && node.initializer) before.push(node.initializer);
  const names = (n: ts.Node): boolean =>
    (ts.isIdentifier(n) && lowering.irName(n) === name) || !!ts.forEachChild(n, names);
  const last = before.findLast(names);
  const list = last && ts.isVariableStatement(last) ? last.declarationList : last;
  return (
    !!list &&
    ts.isVariableDeclarationList(list) &&
    list.declarations.some((d) => names(d.name) && d.initializer?.getText().replace(/n$/, '') === value)
  );
}

// `for (const x of xs)` over a readonly array parameter or const array local reads `xs[k]` for a
// counter k from 0 to xs.length. `for (const [i, x] of xs.entries())` names k.
export function forOf(lowering: Lowering, node: ts.ForOfStatement, scope: Scope): Stmt[] {
  const loc = location(node);
  const list = node.initializer;
  if (
    node.awaitModifier ||
    !ts.isVariableDeclarationList(list) ||
    (list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
    list.declarations.length !== 1
  )
    fail(node, 'Expected for (const x of xs) or for (const [i, x] of xs.entries())');
  const { checker } = lowering;
  const binding = list.declarations[0]!.name;
  let source = node.expression;
  let index: ts.Identifier | undefined;
  let element: ts.BindingName;
  const listed = isObjectKeys(source, checker) ? source : undefined;
  // The object whose keys the loop visits, and the name of `value` in `[key, value]`.
  const object = listed && listed.expression.name.text !== 'values' ? listed.arguments[0] : undefined;
  let value: ts.Identifier | undefined;
  if (listed?.expression.name.text === 'entries') {
    const [k, v] = ts.isArrayBindingPattern(binding) ? binding.elements : [];
    const plain = (e?: ts.ArrayBindingElement): e is ts.BindingElement & { name: ts.Identifier } =>
      !!e && ts.isBindingElement(e) && !e.dotDotDotToken && !e.initializer && ts.isIdentifier(e.name);
    if (!ts.isArrayBindingPattern(binding) || binding.elements.length !== 2 || !plain(k) || !plain(v))
      return fail(binding, 'Expected for (const [key, value] of Object.entries(o))');
    element = k.name;
    value = v.name;
  } else if (ts.isArrayBindingPattern(binding) && !lowering.entriesOf(source)) {
    const [i, x] = binding.elements;
    if (
      binding.elements.length !== 2 ||
      !i ||
      !x ||
      !ts.isBindingElement(i) ||
      !ts.isBindingElement(x) ||
      i.dotDotDotToken ||
      x.dotDotDotToken ||
      i.initializer ||
      x.initializer ||
      !ts.isIdentifier(i.name) ||
      !ts.isCallExpression(source) ||
      source.arguments.length ||
      source.questionDotToken ||
      !ts.isPropertyAccessExpression(source.expression) ||
      source.expression.questionDotToken ||
      source.expression.name.text !== 'entries'
    )
      fail(binding, 'Expected for (const [i, x] of xs.entries()) over a readonly array');
    index = i.name;
    element = x.name;
    source = source.expression.expression;
    if (lowering.isSet(source)) fail(node.expression, setUses);
    // The entries of the Map itself have no position.
    if (lowering.mapOf(source)) fail(node.expression, mapUses);
    if (ts.isArrayBindingPattern(element) && !lowering.entriesOf(source))
      fail(binding, 'Expected for (const [i, x] of xs.entries()) over a readonly array');
  } else element = binding;
  const before = unnamed(lowering, source, scope);
  const path =
    lowering.entriesOf(source) ??
    (lowering.isName(source) ? recordPath(lowering, source, scope, executable) : undefined);
  const records = path?.array && path;
  if (!records && !ts.isIdentifier(element))
    fail(binding, 'Expected for (const x of xs) or for (const [i, x] of xs.entries())');
  const split = splitArray(lowering, source, scope, executable);
  const name = records
    ? firstField(records).name
    : lowering.isName(source)
      ? lowering.irName(source)
      : '#parts' + node.pos;
  if (split) scope.set(name, split.sort);
  const array = scope.get(name);
  if (!isArray(array))
    fail(
      node.expression,
      'for...of is only supported over a readonly array parameter, a Map or Set parameter of a function or a const array local. Strings, other Maps and Sets and other iterables are unsupported',
    );
  // The values of the object in the order of its keys. Nothing changes the object, so `o[key]` is the one at the counter.
  const symbol = (at: ts.Node) => checker.getSymbolAtLocation(at);
  const reads: ts.ElementAccessExpression[] = [];
  const find = (at: ts.Node): void => {
    if (ts.isFunctionLike(at)) return;
    if (
      ts.isElementAccessExpression(at) &&
      !at.questionDotToken &&
      ts.isIdentifier(at.expression) &&
      ts.isIdentifier(at.argumentExpression) &&
      symbol(at.argumentExpression) === symbol(element) &&
      symbol(at.expression) === symbol(object!)
    )
      reads.push(at);
    ts.forEachChild(at, find);
  };
  if (object && ts.isIdentifier(object) && !value) find(node.statement);
  // The array of the values is from before the loop.
  if (reads.length && waits(node.statement))
    fail(
      reads[0]!,
      `Other code can change ${object!.getText()} while this loop waits. Visit the values from before the loop, as in for (const [key, value] of Object.entries(${object!.getText()}))`,
    );
  const values = object && (value || reads.length) ? valuesSort(object, checker) : undefined;
  const valuesName = '#values' + node.pos;
  if (values) scope.set(valuesName, values);
  const inner = new Map(scope);
  const first = index && lowering.introduce(index, inner);
  // An object has no value, so the names in the loop stand for its fields at the counter.
  const item = records ? `#${node.pos}${source.getText()}` : lowering.introduce(element as ts.Identifier, inner);
  const valueItem = value && lowering.introduce(value, inner);
  const k = first ?? item + '#index';
  const kLoc = index ? location(index) : loc;
  const at = location(element);
  const counter: Expr = { loc: kLoc, kind: 'var', name: k };
  inner.set(k, 'number');
  const test: Expr = {
    loc: location(node.expression),
    kind: 'binary',
    op: '<',
    left: counter,
    right: { loc: location(source), kind: 'length', name },
  };
  const next: Stmt = {
    loc: kLoc,
    kind: 'assign',
    name: k,
    expr: { loc: kLoc, kind: 'binary', op: '+', left: counter, right: { loc: kLoc, kind: 'literal', value: 1 } },
  };
  const read: Stmt = {
    loc: at,
    kind: 'const',
    name: item,
    expr: { loc: at, kind: 'index', name, index: counter },
  };
  const head = (body: Scope) => {
    if (records) {
      bindPath(lowering, element, { ...records, name: records.name + '[]', array: undefined, index: counter }, body);
      return [];
    }
    body.set(item, elementSort(array));
    if (!valueItem) return [read];
    body.set(valueItem, elementSort(values!));
    return [read, { ...read, name: valueItem, expr: { ...read.expr, name: valuesName } }];
  };
  if (values)
    for (const keyed of reads)
      lowering.updates.set(keyed, {
        sort: elementSort(values),
        expr: { loc: location(keyed), kind: 'index', name: valuesName, index: counter },
      });
  return [
    ...before,
    ...(split ? [{ loc, kind: 'const', name, expr: split.expr } as const] : []),
    ...(values
      ? [
          {
            loc,
            kind: 'const' as const,
            name: valuesName,
            expr: { loc, kind: 'keys' as const, checks: [], values, of: name },
          },
        ]
      : []),
    { loc: kLoc, kind: 'let', name: k, expr: { loc: kLoc, kind: 'literal', value: 0 } },
    ...loop(lowering, node, inner, test, head, [next], true),
  ];
}

// `for (let i = a; test; update) body` is `let i = a; while (test) { body; update }`,
// and a `continue` goes to the update. Without closures the per-iteration binding is unobservable.
export function forLoop(lowering: Lowering, node: ts.ForStatement, scope: Scope): Stmt[] {
  const inner = new Map(scope);
  const init = node.initializer;
  if (init && (!ts.isVariableDeclarationList(init) || (init.flags & ts.NodeFlags.BlockScoped) > ts.NodeFlags.Let))
    fail(init, 'Expected a let declaration in the for initializer');
  if (!node.condition) fail(node, 'Unsupported for loop without a condition');
  const start = init ? variables(lowering, init, inner, false) : [];
  const test = lowering.condition(node.condition, inner, loopTest);
  const { incrementor } = node;
  const update = incrementor
    ? lowering.withCalls(
        incrementor,
        () =>
          assign(lowering, incrementor, incrementor, inner) ??
          fail(incrementor, 'Expected an update such as i++, i--, i += c or i -= c'),
      )
    : [];
  return [...start, ...loop(lowering, node, inner, test, undefined, update)];
}
