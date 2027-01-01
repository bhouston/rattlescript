import { bucketStep } from './bucket-results.js';
import ts from 'typescript';
import { frozenValue, iterationTable } from './constant-tables.js';
import type { Expr, Scalar, Sort, Stmt } from '@verifyscript/ir';
import {
  arrayName,
  arrayOf,
  elementSort,
  isArray,
  isNullable,
  isPair,
  predicate,
  sourceNames,
  statements as allStatements,
} from '@verifyscript/ir';
import { isScalar } from './local-functions.js';
import { literalValues } from './declared-sorts.js';
import { assignments } from './patches.js';
import { guess, inferLoop, unsignedStores, type Scope } from './loop-inference.js';
import { afterWait } from './lower-await.js';
import { namedConstant, constantTable, valueSymbol } from './module-scope.js';
import { arrayValue, setUses } from './lower-arrays.js';
import { assign, variables } from './lower-locals.js';
import {
  bindPath,
  inside as inArray,
  firstField,
  isObjectKeys,
  mapUses,
  recordPath,
  rowSort,
  refuseUnclaimed,
  visitedPath,
} from './lower-records.js';
import { unnamed } from './record-results.js';
import { codePoints, splitArray, stringType } from './lower-strings.js';
import { executedMatches, visitedMatch, visitedMatches } from './lower-matches.js';
import {
  contract,
  executable,
  generated,
  localLists,
  narrowTo,
  loopTest,
  marker,
  type Lowering,
  type RecordPath,
} from './lowering.js';
import { compoundOperator, numeric } from './scalar.js';
import { isNative } from './syntax.js';
import { fail, location } from './unsupported.js';

export function measure(lowering: Lowering, arg: ts.Expression, scope: Scope, method = false): Expr {
  const value = lowering.expression(arg, scope, contract);
  if (method && value.sort === 'float64') return narrowTo(value, 'number').expr;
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

/** The update that a test starts with, and the test after it. */
function steppedTest(lowering: Lowering, expression: ts.Expression, scope: Scope) {
  const update = leadingUpdate(expression);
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
  return { step, test: lowering.condition(expression, scope, loopTest) };
}

// The direction is a boolean local, so it has the same value before and after either numeric update.
function chosenStep(lowering: Lowering, choice: ts.Expression, scope: Scope) {
  if (!ts.isConditionalExpression(choice) || !ts.isIdentifier(choice.condition)) return;
  const a = leadingUpdate(choice.whenTrue);
  const b = leadingUpdate(choice.whenFalse);
  if (!a || !b || !ts.isIdentifier(a.operand) || !ts.isIdentifier(b.operand)) return;
  const direction = lowering.condition(choice.condition, scope, loopTest);
  if (direction.kind !== 'var' || scope.get(direction.name) !== 'boolean') return;
  const yes = steppedTest(lowering, choice.whenTrue, scope);
  const no = steppedTest(lowering, choice.whenFalse, scope);
  const loc = location(choice);
  const step: Stmt[] = [{ kind: 'if', test: direction, yes: yes.step, else: no.step, loc, calls: false }];
  const test: Expr = { kind: 'conditional', test: direction, yes: yes.test, else: no.test, loc };
  return { step, test };
}

// `while (++i < n) body` is `i = i + 1; while (i < n) { body; i = i + 1 }`, and a `continue` goes to the update.
// The update runs before each evaluation of the test, also the last one, and `break` skips it.
export function whileLoop(lowering: Lowering, node: ts.WhileStatement, scope: Scope): Stmt[] {
  const matches = executedMatches(lowering, node, scope);
  if (matches) return overMatches(lowering, node, scope, matches, matches.match);
  const { step, test } = chosenStep(lowering, node.expression, scope) ?? steppedTest(lowering, node.expression, scope);
  return [...step, ...loop(lowering, node, scope, test, undefined, step)];
}

// `do body while (test)` is `while (true) { body; if (!test) break; }`, and a `continue` goes to the test. So the body
// exists once, and only a path that starts another pass owes the invariants and progress.
export function doLoop(lowering: Lowering, node: ts.DoStatement, scope: Scope): Stmt[] {
  const { step, test } = steppedTest(lowering, node.expression, scope);
  const loc = location(node.expression);
  const leave: Stmt = { kind: 'if', test, yes: [], else: [{ kind: 'break', loc }], loops: true, loc };
  return loop(
    lowering,
    node,
    scope,
    test,
    undefined,
    lowering.withCalls(node, () => [...step, leave]),
  );
}

// For a test such as up ? i < end : i > end, try the remaining distance in
// the chosen direction. The bounds and distances travelled are only guesses.
// The engine checks them against all paths, including a change of direction.
function directional(test: Expr, scope: Scope, body: Stmt[], start: string) {
  if (test.kind !== 'conditional' || test.test.kind !== 'var') return;
  const { yes, else: no, loc } = test;
  if (
    yes.kind !== 'binary' ||
    no.kind !== 'binary' ||
    yes.op !== '<' ||
    no.op !== '>' ||
    yes.left.kind !== 'var' ||
    yes.right.kind !== 'var' ||
    no.left.kind !== 'var' ||
    no.right.kind !== 'var' ||
    yes.left.name !== no.left.name ||
    yes.right.name !== no.right.name ||
    scope.get(yes.left.name) !== 'number' ||
    scope.get(yes.right.name) !== 'number'
  )
    return;
  const i = yes.left,
    end = yes.right;
  const before: Stmt[] = [];
  const bin = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
  const choice = (yes: Expr, other: Expr): Expr => ({ kind: 'conditional', test: test.test, yes, else: other, loc });
  const entry = (value: Extract<Expr, { kind: 'var' }>): Expr => {
    const name = start + ':' + value.name;
    before.push({ kind: 'const', name, expr: value, loc });
    return { kind: 'var', name, loc };
  };
  const first = entry(i);
  const moved = choice(bin('-', i, first), bin('-', first, i));
  const bounds = (a: Expr, b: Expr) => bin('&&', bin('<=', a, i), bin('<=', i, b));
  const guesses = [choice(bounds(first, end), bounds(end, first))];
  for (const s of body) {
    if (
      s.kind !== 'assign' ||
      s.name === i.name ||
      scope.get(s.name) !== 'number' ||
      s.expr.kind !== 'binary' ||
      s.expr.op !== '+' ||
      s.expr.right.kind !== 'literal' ||
      s.expr.right.value !== 1
    )
      continue;
    const value: Expr = { kind: 'var', name: s.name, loc };
    guesses.push(bin('===', bin('-', value, entry(value)), moved));
    break;
  }
  return {
    before,
    guesses,
    distance: choice(bin('-', end, i), bin('-', i, end)),
    text: sourceNames(test.test.name + ' ? ' + end.name + ' - ' + i.name + ' : ' + i.name + ' - ' + end.name),
  };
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
  const inner = new Map(scope);
  const before: Stmt[] = [];
  const snapshots = new Set<ts.Declaration>();
  const invariants: Expr[] = [];
  let decreases: Expr | undefined;
  for (const annotation of statements) {
    // A loop snapshot is a proof-only name for the value before the first test.
    if (ts.isVariableStatement(annotation)) {
      const d = annotation.declarationList.declarations[0];
      const call = d?.initializer;
      if (!d || !call || !ts.isCallExpression(call) || !generated(call) || marker(checker, call) !== 'snapshot') break;
      const value = call.arguments[0];
      if (!ts.isIdentifier(d.name) || !value || !ts.isIdentifier(value))
        fail(call, 'A loop snapshot needs the name of a scalar local or parameter');
      const { expr, sort } = lowering.expression(value, inner, contract);
      if (!isScalar(sort) || expr.kind !== 'var') fail(value, 'A loop snapshot needs a scalar local or parameter');
      const name = '#snapshot' + d.pos;
      lowering.introduce(d.name, inner, true, name);
      inner.set(name, sort);
      snapshots.add(d);
      before.push({ kind: 'const', name, expr, loc: location(value) });
      continue;
    }
    if (!ts.isExpressionStatement(annotation) || !ts.isCallExpression(annotation.expression)) break;
    const call = annotation.expression;
    const kind = marker(checker, call);
    if (kind !== 'invariant' && kind !== 'decreases') break;
    if (call.questionDotToken || call.arguments.length !== 1) fail(call, 'Expected one loop annotation argument');
    if (!generated(call)) lowering.hiddenCalls++;
    const arg = call.arguments[0]!;
    if (kind === 'decreases') {
      decreases = measure(lowering, arg, inner);
      break;
    }
    invariants.push(lowering.expected(arg, inner, contract, 'boolean'));
  }
  const annotations = snapshots.size + invariants.length + (decreases ? 1 : 0);
  const first = statements[annotations];
  if (
    decreases &&
    first &&
    ts.isExpressionStatement(first) &&
    ts.isCallExpression(first.expression) &&
    marker(checker, first.expression) === 'invariant'
  )
    fail(first, 'Unsupported loop. Put invariants before decreases');
  lowering.loops++;
  const remaining = statements.slice(annotations);
  if (snapshots.size) {
    const visit = (part: ts.Node): void => {
      const d = ts.isIdentifier(part) && valueSymbol(part, checker)?.valueDeclaration;
      if (d && snapshots.has(d)) fail(part, 'Only the loop invariants and measure may read a loop snapshot');
      ts.forEachChild(part, visit);
    };
    // Handwritten helper calls still run in JavaScript, where no snapshot is declared.
    for (const statement of statements.slice(snapshots.size, annotations))
      if (
        ts.isExpressionStatement(statement) &&
        ts.isCallExpression(statement.expression) &&
        !generated(statement.expression)
      )
        visit(statement);
    remaining.forEach(visit);
  }
  const body = [
    ...head(inner),
    ...(lowering.bucket
      ? bucketStep(lowering, inner, node, remaining, lowering.bucket)
      : remaining.flatMap((s) => lowering.statement(s, inner))),
    ...tail,
  ];
  lowering.loops--;
  const written = invariants.length;
  const inferred: Extract<Stmt, { kind: 'while' }>['inferred'] = {};
  const candidates: Expr[] = [];
  const filled: Expr[] = [];
  // Unique, so that no loop inside this one changes it.
  const start = '#start' + node.pos;
  const after = ts.isDoStatement(node);
  const update = ts.isWhileStatement(node) ? leadingUpdate(node.expression) : undefined;
  const up = update?.operator === ts.SyntaxKind.PlusPlusToken;
  const zero = update ? (up ? '-1' : '1') : '0';
  const direction = ts.isForStatement(node) && directional(test, scope, body, start);
  if (direction) {
    before.push(...direction.before);
    candidates.push(...direction.guesses);
    if (!decreases) {
      decreases = direction.distance;
      inferred.decreases = direction.text;
    }
  }
  if ((!invariants.length && !direction) || !decreases || counter) {
    // The test at the end of a `do` loop is no step of a counter.
    const steps = after ? body.slice(0, -1) : body;
    const candidate = inferLoop(test, scope, steps, start, (index) => counter || startsAt(lowering, node, index, zero));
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
      if (candidate.counter) {
        inferred.counter = index;
        inferred.hint = `If nothing bounds the limit, the loop may not end, because ${sourceNames(index)} is exact only up to Number.MAX_SAFE_INTEGER. Bound the limit, for example with @requires n <= 1000000`;
      }
      // Ahead of the other guesses, whose number is limited.
      candidates.push(...candidate.relations);
      // An unannotated let has no explicit refinement assertion after a write.
      // Propose its inferred alternatives and check them at entry and on every back edge.
      const seen = new Set<string>();
      assignments(node.statement, (id) => {
        const name = lowering.nameOf(id);
        if (scope.get(name) !== 'string' || seen.has(name)) return;
        const binding = checker.getSymbolAtLocation(id)?.valueDeclaration;
        if (!binding || !ts.isVariableDeclaration(binding) || binding.type) return;
        const type = checker.getTypeAtLocation(binding);
        const values = type.isUnion() && literalValues(type);
        if (!values) return;
        const test = predicate(values, { kind: 'var', name, loc: location(id) }, 'string');
        if (test) guesses.push(test);
        seen.add(name);
      });
      const found = guess(index, sort, limit, scope, body, fn, candidate.down, guesses, candidate.counter);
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
  if (written) {
    const loc = location(node);
    for (const name of unsignedStores(body)) {
      if (scope.get(name) !== 'number') continue;
      const value: Expr = { kind: 'var', name, loc };
      const bound = (n: number): Expr => ({ kind: 'literal', value: n, loc });
      candidates.push({ kind: 'binary', op: '<=', left: bound(0), right: value, loc });
      candidates.push({ kind: 'binary', op: '<=', left: value, right: bound(2 ** 32 - 1), loc });
    }
  }
  if (after) {
    const again = firstOrAgain(test, scope, body, start);
    before.push(...again.before);
    candidates.unshift(...again.candidates);
  }
  // A local that starts without a value often has one before the loop, and then keeps one.
  for (const name of new Set([...allStatements(body)].map((s) => (s.kind === 'assign' ? s.name : ''))))
    if (lowering.unset.has(name) && isNullable(scope.get(name))) {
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
  // In a two-way scan try a strict upper bound on the backward pass and a nonnegative index on the forward pass.
  if (ts.isWhileStatement(node) && tail[0]?.kind === 'if' && test.kind === 'conditional') {
    const { loc } = test;
    for (const forward of [test.yes, test.else]) {
      if (
        forward.kind !== 'binary' ||
        forward.op !== '<' ||
        forward.left.kind !== 'var' ||
        scope.get(forward.left.name) !== 'number' ||
        forward.right.kind !== 'length'
      )
        continue;
      const zero: Expr = { kind: 'literal', value: 0, loc };
      const above: Expr = { kind: 'binary', op: '<=', left: zero, right: forward.left, loc };
      candidates.push({
        ...test,
        yes: test.yes === forward ? above : forward,
        else: test.else === forward ? above : forward,
      });
    }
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
      test: after ? { kind: 'literal', value: true, loc: location(node) } : test,
      invariants,
      decreases,
      inferred,
      body,
      update: tail,
      ...((candidates.length || filled.length) && { candidates: [...candidates, ...filled], filled: new Set(filled) }),
    },
  ];
}

/**
 * A pass of a `do` loop is the first one, which finds the locals as they were before the loop, or the test held before
 * it. The engine checks this like any other guess. It leaves out a value that it cannot compare.
 */
function firstOrAgain(test: Expr, scope: Scope, body: Stmt[], start: string) {
  const { loc } = test;
  const before: Stmt[] = [];
  const same: Expr[] = [];
  const seen = new Set<string>();
  for (const s of allStatements(body)) {
    const sort = s.kind === 'assign' ? scope.get(s.name) : undefined;
    if (s.kind !== 'assign' || !sort) continue;
    const array = isArray(sort);
    const key = array ? arrayName(s.name) : s.name;
    if (seen.has(key) || !(array || ['number', 'float64', 'bigint', 'boolean', 'string'].includes(sort as string)))
      continue;
    seen.add(key);
    const now: Expr = { kind: array ? 'length' : 'var', name: s.name, loc };
    const name = `${start}:${key}`;
    before.push({ kind: 'const', name, expr: now, loc });
    same.push({ kind: 'binary', op: '===', left: now, right: { kind: 'var', name, loc }, loc });
  }
  const first = same.reduce<Expr | undefined>(
    (left, right) => (left ? { kind: 'binary', op: '&&', left, right, loc } : right),
    undefined,
  );
  return { before, candidates: first ? [{ kind: 'binary', op: '||', left: first, right: test, loc } as const] : [] };
}

/** Whether the last mention of a local before a loop declares it with this literal. The engine still checks the bounds. */
function startsAt(lowering: Lowering, node: ts.IterationStatement, name: string, value: string) {
  const { parent } = node;
  const before: ts.Node[] = ts.isBlock(parent) ? parent.statements.slice(0, parent.statements.indexOf(node)) : [];
  if (ts.isForStatement(node) && node.initializer) {
    const { initializer } = node;
    before.push(...(ts.isVariableDeclarationList(initializer) ? [initializer] : initialStores(initializer)));
  }
  const names = (n: ts.Node): boolean =>
    (ts.isIdentifier(n) && lowering.nameOf(n) === name) || !!ts.forEachChild(n, names);
  const last = before.findLast(names);
  const store = last && ts.isExpressionStatement(last) ? last.expression : last;
  if (store && ts.isBinaryExpression(store) && store.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    return names(store.left) && store.right.getText().replace(/n$/, '') === value;
  const list = last && ts.isVariableStatement(last) ? last.declarationList : last;
  return (
    !!list &&
    ts.isVariableDeclarationList(list) &&
    list.declarations.some((d) => names(d.name) && d.initializer?.getText().replace(/n$/, '') === value)
  );
}

// `for (const x of xs)` over a readonly array parameter or const array local reads `xs[k]` for a
// counter k from 0 to xs.length. `for (const [i, x] of xs.entries())` names k.
// On a dense, unchanged array a synchronous forEach visits exactly the
// elements of for...of. Preserve the original symbols in the body and binding.
export function forEachLoop(
  lowering: Lowering,
  node: ts.ExpressionStatement,
  call: ts.CallExpression,
  scope: Scope,
): Stmt[] | undefined {
  const access = call.expression;
  const [arrow] = call.arguments;
  if (
    !ts.isPropertyAccessExpression(access) ||
    access.name.text !== 'forEach' ||
    access.questionDotToken ||
    call.questionDotToken ||
    !ts.isIdentifier(access.expression) ||
    !isArray(scope.get(lowering.irName(access.expression))) ||
    !lowering.checker.isArrayType(lowering.checker.getTypeAtLocation(access.expression)) ||
    call.arguments.length !== 1 ||
    !arrow ||
    !ts.isArrowFunction(arrow) ||
    arrow.modifiers?.length ||
    !ts.isBlock(arrow.body) ||
    arrow.parameters.length !== 1
  )
    return;
  const param = arrow.parameters[0]!;
  if (param.dotDotDotToken || param.initializer || !ts.isIdentifier(param.name)) return;
  const unsafe = (n: ts.Node): boolean =>
    ts.isReturnStatement(n) ||
    ts.isCallExpression(n) ||
    ts.isFunctionLike(n) ||
    ts.isVariableStatement(n) ||
    ts.isElementAccessExpression(n) ||
    ts.isPropertyAccessExpression(n) ||
    ts.isThrowStatement(n) ||
    !!ts.forEachChild(n, unsafe);
  if (unsafe(arrow.body)) return;
  const list = ts.factory.createVariableDeclarationList(
    [ts.factory.createVariableDeclaration(param.name)],
    ts.NodeFlags.Const,
  );
  const visit = ts.factory.createForOfStatement(undefined, list, access.expression, arrow.body);
  ts.setTextRange(visit, node);
  Object.assign(visit, { parent: node.parent });
  return iterateOver(lowering, visit, scope, access.expression);
}

export function forOf(lowering: Lowering, node: ts.ForOfStatement, scope: Scope): Stmt[] {
  const source = node.expression;
  if (node.awaitModifier) return forAwait(lowering, node, scope);
  // The empty fallback runs no iterations. A named Set parameter
  // retains its identity and its elements on the other branch.
  if (
    ts.isBinaryExpression(source) &&
    source.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
    ts.isIdentifier(source.left) &&
    lowering.isSet(source.left) &&
    ts.isArrayLiteralExpression(source.right) &&
    !source.right.elements.length
  ) {
    const name = lowering.missing(source.left);
    if (name) {
      const loc = location(source);
      const yes = lowering.where(name, () => iterateOver(lowering, node, scope, source.left));
      return [{ kind: 'if', loc, test: lowering.isThere(name, loc), yes, else: [] }];
    }
  }
  return iterateOver(lowering, node, scope, source);
}

/**
 * Read the first result before testing the loop. Every back edge, including continue, waits for another.
 * The consumer proves its own bound. The iterator can finish, reject or yield a value at every step.
 */
function forAwait(lowering: Lowering, node: ts.ForOfStatement, scope: Scope): Stmt[] {
  const list = node.initializer;
  const source = node.expression;
  // The call makes the generator, whose body starts at the first step. It finds the arguments of the call.
  const call = ts.isCallExpression(source) && !source.questionDotToken ? source : undefined;
  if (call) lowering.started.set(call, {});
  const producer = call && lowering.signatureOf(call.expression)?.fn;
  const type = producer?.generator
    ? { sort: producer.sort, asyncIterable: true }
    : ts.isIdentifier(source) && lowering.fn.functions?.[source.text];
  const binding = ts.isVariableDeclarationList(list) && list.declarations.at(0)?.name;
  if (
    !type ||
    !type.asyncIterable ||
    !ts.isVariableDeclarationList(list) ||
    (list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
    list.declarations.length !== 1 ||
    !binding ||
    !ts.isIdentifier(binding)
  )
    return fail(
      node,
      'Write for await (const item of events) with an AsyncIterable<T> parameter or a call of a checked async generator',
    );
  const loc = location(node);
  const saved = (call?.arguments ?? []).map((arg): Stmt => {
    if (ts.isSpreadElement(arg)) fail(arg, 'Pass each argument of an async generator separately');
    const { sort, expr } = lowering.expression(arg, scope, executable);
    const name = '#argument' + arg.pos;
    scope.set(name, sort);
    lowering.updates.set(arg, { sort, expr: { kind: 'var', name, loc: location(arg) } });
    return { kind: 'const', name, expr, loc: location(arg) };
  });
  const more = '#more' + node.pos;
  const test: Expr = { kind: 'var', name: more, loc };
  const fresh = (sort: Sort): Expr => ({
    kind: 'apply',
    name: '#iterator' + node.pos,
    sort,
    args: [],
    fresh: true,
    loc,
  });
  const wait = (): Stmt[] => [
    ...afterWait(lowering, loc),
    { kind: 'if', test: fresh('boolean'), yes: [{ kind: 'throw', values: [], loc }], else: [], loc },
  ];
  const next = (kind: 'let' | 'assign'): Stmt[] => [...wait(), { kind, name: more, expr: fresh('boolean'), loc }];
  const head = (inner: Scope): Stmt[] => {
    const name = lowering.introduce(binding, inner);
    inner.set(name, type.sort as Sort);
    // Each value of a checked generator is one that its contract admits for the arguments.
    const expr = call ? lowering.expression(call, inner, executable).expr : fresh(type.sort as Sort);
    return [{ kind: 'const', name, expr, loc: location(binding) }];
  };
  const body = loop(lowering, node, scope, test, head, next('assign'));
  // Early exit awaits iterator.return() if present, which can itself reject. A done result needs no close.
  return [
    ...saved,
    ...next('let'),
    {
      kind: 'try',
      body,
      loc,
      finally: [{ kind: 'if', test, yes: wait(), else: [], loc }],
    },
  ];
}

// A short search of a fixed list can run in order, including the first iteration.
function searchTable(lowering: Lowering, node: ts.ForOfStatement, binding: ts.BindingName, scope: Scope) {
  const { checker, constants } = lowering;
  if (lowering.projected || !ts.isIdentifier(node.expression)) return;
  const d = checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
  if (!d || !ts.isVariableDeclaration(d) || !constants.has(d)) return;
  const table = constantTable(node.expression, checker, constants);
  if (!table) return;
  const entries = iterationTable(d, table);
  if (!entries) return;
  const body = ts.isBlock(node.statement) ? node.statement.statements : [node.statement];
  const first = body[0];
  if (
    body.length !== 1 ||
    !first ||
    !ts.isIfStatement(first) ||
    first.elseStatement ||
    !(
      ts.isReturnStatement(first.thenStatement) ||
      (entries.records &&
        ts.isBlock(first.thenStatement) &&
        first.thenStatement.statements.length === 1 &&
        ts.isReturnStatement(first.thenStatement.statements[0]!))
    )
  )
    fail(node, 'Search a list of functions or patterns with if (test) return value');
  if (entries.records) {
    const reads = entries.records.get(binding);
    if (!reads) return;
    return table.entries.flatMap(({ row }) => {
      for (const read of reads) {
        const field = row!.entries.findLast((e) => e.name === read.name.text)!;
        lowering.updates.set(read, lowering.expression(field.value, new Map(), executable));
      }
      const made = lowering.statement(first, new Map(scope));
      for (const read of reads) lowering.updates.delete(read);
      return made;
    });
  }
  if (entries.functions) {
    const symbol = checker.getSymbolAtLocation(binding)!;
    return entries.functions.flatMap((fn) => {
      lowering.passes.set(symbol, fn);
      const made = lowering.statement(first, new Map(scope));
      lowering.passes.delete(symbol);
      return made;
    });
  }
  const [label, pattern] = ts.isArrayBindingPattern(binding) ? binding.elements : [];
  if (
    !label ||
    !pattern ||
    !ts.isBindingElement(label) ||
    !ts.isIdentifier(label.name) ||
    !ts.isBindingElement(pattern)
  )
    fail(binding, 'Use [name, pattern] to search a table of patterns');
  const name = lowering.freshCallbackBinding();
  const loc = location(node);
  const result: Stmt[] = [{ kind: 'const', name, expr: { kind: 'literal', value: 0, loc }, loc }];
  for (const row of entries.rows) {
    const inner = new Map(scope);
    inner.set(name, 'number');
    const key = lowering.freshCallbackBinding();
    lowering.introduce(label.name, inner, true, key);
    inner.set(key, 'string');
    lowering.patterns.set(checker.getSymbolAtLocation(pattern.name)!, { name, literals: [row.pattern] });
    result.push(
      { kind: 'const', name: key, expr: { kind: 'literal', value: row.label.text, loc }, loc },
      ...lowering.statement(first, inner),
    );
  }
  return result;
}

// Materialize the elements once, before the hidden counter starts. A module array
// must have passed the same checks for writes and aliases as a table read.
function literalList(lowering: Lowering, source: ts.Expression, scope: Scope) {
  const { checker, constants } = lowering;
  const declaration = namedConstant(source, checker, constants);
  const original =
    declaration?.initializer && constantTable(source, checker, constants)?.kind === 'array'
      ? frozenValue(declaration.initializer)?.node
      : source;
  if (!original || !ts.isArrayLiteralExpression(original) || original.elements.some(ts.isSpreadElement)) return;
  return arrayValue(lowering, original, declaration ? new Map() : scope, executable);
}

function iterateOver(lowering: Lowering, node: ts.ForOfStatement, scope: Scope, iterable: ts.Expression): Stmt[] {
  const loc = location(node);
  const list = node.initializer;
  if (
    node.awaitModifier ||
    !ts.isVariableDeclarationList(list) ||
    (list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
    list.declarations.length !== 1
  )
    fail(node, 'Expected for (const x of xs) or for (const [i, x] of xs.entries())');
  const matches = visitedMatches(lowering, iterable, scope);
  if (matches) return overMatches(lowering, node, scope, matches, list.declarations[0]!);
  const search = searchTable(lowering, node, list.declarations[0]!.name, scope);
  if (search) return search;
  const enumeration =
    isObjectKeys(node.expression, lowering.checker) &&
    ts.isCallExpression(node.expression) &&
    ts.isPropertyAccessExpression(node.expression.expression)
      ? node.expression.expression.name.text
      : undefined;
  const values =
    enumeration && enumeration !== 'keys' && enumeration !== 'getOwnPropertyNames' ? '#values' + node.pos : undefined;
  let key: ts.Identifier | undefined;
  const binding = list.declarations[0]!.name;
  let source = iterable;
  let index: ts.Identifier | undefined;
  let element: ts.BindingName;
  const local = localLists(lowering, source, scope);
  const entries: RecordPath | undefined = local?.lists[1]
    ? { name: '#visit' + node.pos, sort: local.lists.map(({ name, sort }) => ({ name, sort })), array: true, map: true }
    : lowering.entriesOf(source);
  // `for (const [low, high] of ranges)`
  const ofPairs = () => {
    const path = lowering.isName(source) ? recordPath(lowering, source, scope, executable) : undefined;
    const { checker } = lowering;
    const type = checker.getTypeAtLocation(source);
    return path
      ? isPair(path.sort) || !!rowSort(path.sort)
      : checker.isArrayType(type) && checker.isTupleType(checker.getTypeArguments(type as ts.TypeReference)[0]!);
  };
  if (enumeration === 'entries') {
    const [k, v] = ts.isArrayBindingPattern(binding) ? binding.elements : [];
    if (
      !ts.isArrayBindingPattern(binding) ||
      binding.elements.length !== 2 ||
      !k ||
      !ts.isBindingElement(k) ||
      k.initializer ||
      k.dotDotDotToken ||
      !ts.isIdentifier(k.name) ||
      !v ||
      !ts.isBindingElement(v) ||
      v.initializer ||
      v.dotDotDotToken ||
      !ts.isIdentifier(v.name)
    )
      fail(binding, 'Write for (const [key, value] of Object.entries(o))');
    key = k.name;
    element = v.name;
  } else if (ts.isArrayBindingPattern(binding) && !entries && !local && !ofPairs()) {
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
  const path = entries ?? (lowering.isName(source) ? recordPath(lowering, source, scope, executable) : undefined);
  const records = path?.array && path;
  if (!records && !ts.isIdentifier(element))
    fail(binding, 'Expected for (const x of xs) or for (const [i, x] of xs.entries())');
  const points =
    stringType(lowering.checker.getTypeAtLocation(source)) && codePoints(lowering, source, scope, executable);
  const arrayValueAtEntry =
    points || (literalList(lowering, source, scope) ?? splitArray(lowering, source, scope, executable));
  const name = records
    ? firstField(records).name
    : arrayValueAtEntry
      ? '#parts' + node.pos
      : (lowering.listName(source) ??
        (lowering.isName(source) && !local ? lowering.irName(source) : '#parts' + node.pos));
  if (arrayValueAtEntry) scope.set(name, arrayValueAtEntry.sort);
  // The entries that the collection has now. The loop cannot change it.
  const visited = (local?.lists ?? []).map(({ name: field, sort, expr }): Stmt => {
    const own = records ? `${records.name}[].${field}` : name;
    scope.set(own, arrayOf(sort as Scalar));
    return { loc, kind: 'const', name: own, expr };
  });
  const array = scope.get(name);
  if (!isArray(array)) refuseUnclaimed(lowering, source, scope, executable);
  if (!isArray(array))
    fail(
      node.expression,
      'for...of is only supported over a readonly array parameter, a Map or Set that is a local or a parameter of a function, or a const array local or a string. Other Maps and Sets and other iterables are unsupported',
    );
  // Extra own fields may have any type, even when all the listed fields are numbers.
  if (values) {
    scope.set(values, 'unknown[]');
    before.push({ kind: 'const', name: values, expr: { kind: 'keys', valuesOf: name, checks: [], loc }, loc });
  }
  const inner = new Map(scope);
  const first = index && lowering.introduce(index, inner);
  // An object has no value, so the names in the loop stand for its fields at the counter.
  const item = records ? `#${node.pos}${source.getText()}` : lowering.introduce(element as ts.Identifier, inner);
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
    expr: { loc: at, kind: 'index', name: values ?? name, index: counter },
  };
  const head = (body: Scope) => {
    if (records) {
      bindPath(lowering, element, visitedPath(records, counter, element), body);
      return [];
    }
    body.set(item, values ? 'unknown' : elementSort(array));
    if (!key) return [read];
    const id = lowering.introduce(key, body);
    body.set(id, 'string');
    return [
      { kind: 'const' as const, name: id, expr: { kind: 'index' as const, name, index: counter, loc }, loc },
      read,
    ];
  };
  const made = loop(lowering, node, inner, test, head, [next], true);
  // A let initialized from this array can retain one of the rows visited
  // by the loop. Check that its selected position stays in bounds.
  if (records) {
    const loop = made.find((statement) => statement.kind === 'while');
    if (loop) {
      const assigned = new Set([...allStatements(loop.body)].flatMap((s) => (s.kind === 'assign' ? [s.name] : [])));
      for (const path of lowering.recordParams.values()) {
        const index = path.index;
        if (
          path.name !== records.name + '[]' ||
          index?.kind !== 'var' ||
          !scope.has(index.name) ||
          !assigned.has(index.name)
        )
          continue;
        (loop.candidates ??= []).push(inArray(path, loc));
      }
    }
  }
  // A record projection appends exactly one scalar per visited row. The
  // inferred equality must hold on entry and on every back edge.
  if (records && lowering.fn.heap && lowering.fn.records?.some((entry) => entry.name === records.name)) {
    const output = lowering.fn.params.find((param) => param.arrayKind === 'ordinary');
    const statement = made.find((stmt) => stmt.kind === 'while');
    if (output && statement) {
      const length: Expr = { kind: 'field', field: 'length', object: { kind: 'var', name: output.name, loc }, loc };
      statement.invariants.push({
        kind: 'binary',
        op: '===',
        left: length,
        right: { kind: 'binary', op: '+', left: { ...length, entry: true }, right: counter, loc },
        loc,
      });
    }
  }
  if (local && [...allStatements(made)].some((s) => s.kind === 'assign' && s.name === local.name))
    fail(
      node.expression,
      `The loop changes ${local.name} while it visits it. Visit a copy, as in const copy = [...${local.name}${local.map ? '.keys()' : ''}]`,
    );
  return [
    ...before,
    ...(arrayValueAtEntry ? [{ loc, kind: 'const', name, expr: arrayValueAtEntry.expr } as const] : []),
    ...visited,
    { loc: kLoc, kind: 'let', name: k, expr: { loc: kLoc, kind: 'literal', value: 0 } },
    ...made,
  ];
}

/** A loop over all matches of a pattern, where the body has one of them in the names of `d`. */
function overMatches(
  lowering: Lowering,
  node: ts.IterationStatement,
  scope: Scope,
  matches: NonNullable<ReturnType<typeof visitedMatches>>,
  d: ts.VariableDeclaration,
): Stmt[] {
  const loc = location(node);
  const name = '#visited' + node.pos;
  const at = { kind: 'var', name, loc } as const;
  const literal = (value: number): Expr => ({ kind: 'literal', value, loc });
  const inner = new Map(scope).set(name, 'number');
  const test: Expr = { kind: 'binary', op: '<', left: at, right: { kind: 'length', name: matches.name, loc }, loc };
  const next: Stmt = { kind: 'assign', name, expr: { kind: 'binary', op: '+', left: at, right: literal(1), loc }, loc };
  const head = (body: Scope) => visitedMatch(lowering, d, matches, at, body);
  const made = loop(lowering, node, inner, test, head, [next], true);
  const last = made.at(-1) as Extract<Stmt, { kind: 'while' }>;
  // The locals are as before the loop, or there was a match.
  const again = firstOrAgain({ ...test, left: literal(0), right: at }, scope, last.body, '#start' + node.pos);
  last.candidates = [...again.candidates, ...(last.candidates ?? [])];
  return [...matches.made, { kind: 'let', name, expr: literal(0), loc }, ...again.before, ...made];
}

/** The assignments of `for (i = 0, n = xs.length; ...)`, from left to right. */
function initialStores(init: ts.Expression): ts.BinaryExpression[] {
  if (ts.isBinaryExpression(init)) {
    if (init.operatorToken.kind === ts.SyntaxKind.CommaToken)
      return [...initialStores(init.left), ...initialStores(init.right)];
    if (init.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(init.left)) return [init];
  }
  return fail(init, 'Expected a let declaration or an assignment such as i = 0 in the for initializer');
}

const startValues = (lowering: Lowering, node: ts.ForStatement, init: ts.Expression, scope: Scope) =>
  lowering.withCalls(init, () =>
    initialStores(init).flatMap((store) =>
      unnamed(
        lowering,
        store.right,
        scope,
        () =>
          lowering.methods?.declare?.(lowering, store, scope, node.parent) ??
          assign(lowering, store, store, scope) ??
          [],
      ),
    ),
  );

// `for (let i = a; test; update) body` is `let i = a; while (test) { body; update }`,
// and a `continue` goes to the update. Without closures the per-iteration binding is unobservable.
export function forLoop(lowering: Lowering, node: ts.ForStatement, scope: Scope): Stmt[] {
  const init = node.initializer;
  const declares = init && ts.isVariableDeclarationList(init);
  if (declares && (init.flags & ts.NodeFlags.BlockScoped) > ts.NodeFlags.Let)
    fail(init, 'Expected a let declaration in the for initializer');
  // A variable from above the loop keeps its last value after the loop, so it stays in the outer scope.
  const before = init && !declares ? startValues(lowering, node, init, scope) : [];
  const inner = new Map(scope);
  const start = declares ? variables(lowering, init, inner, false) : before;
  const test: Expr = node.condition
    ? lowering.condition(node.condition, inner, loopTest)
    : { kind: 'literal', value: true, loc: location(node) };
  const { incrementor } = node;
  const step = (part: ts.Expression): Stmt[] => {
    if (ts.isBinaryExpression(part) && part.operatorToken.kind === ts.SyntaxKind.CommaToken)
      return [...step(part.left), ...step(part.right)];
    return assign(lowering, part, part, inner) ?? fail(part, 'Expected an update such as i++, i--, i += c or i -= c');
  };
  const update = incrementor
    ? lowering.withCalls(incrementor, () =>
        ts.isConditionalExpression(incrementor)
          ? [
              {
                kind: 'if',
                loc: location(incrementor),
                test: lowering.condition(incrementor.condition, inner, executable),
                yes: step(incrementor.whenTrue),
                else: step(incrementor.whenFalse),
              },
            ]
          : step(incrementor),
      )
    : [];
  const result = [...start, ...loop(lowering, node, inner, test, undefined, update)];
  // Keep the entry heap if a scan of instances never starts. Loop induction can
  // forget fields that a call in the body changes. Comparing locals twice is pure.
  const scan = result.at(-1);
  if (
    lowering.methods &&
    [...lowering.methods.known.values()].some((o) => o.elements) &&
    scan?.kind === 'while' &&
    scan.inferred.invariant &&
    scan.test.kind === 'binary' &&
    scan.test.op === '<' &&
    scan.test.left.kind === 'var' &&
    scan.test.right.kind === 'var'
  )
    result[result.length - 1] = { kind: 'if', test: scan.test, yes: [scan], else: [], loc: scan.loc };
  const fill = lowering.filling.get(node);
  if (fill) {
    lowering.filling.delete(node);
    const loc = location(node);
    const left: Expr = { kind: 'length', name: fill.name, loc };
    const right: Expr = { kind: 'var', name: fill.capacity, loc };
    result.push({
      kind: 'assert',
      expr: { kind: 'binary', op: '===', left, right, loc },
      refinement: 'all array positions initialized',
      loc,
    });
  }
  return result;
}
