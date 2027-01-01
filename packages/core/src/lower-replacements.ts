import ts from 'typescript';
import {
  fixedText,
  groupPatterns,
  groupPlaces,
  nullable,
  wholeMatch,
  type Expr,
  type Match,
  type Sort,
  type Stmt,
} from '@verifyscript/ir';
import { builtIn } from './extensions.js';
import { givesPromise } from './lower-await.js';
import { declared, early, givesFunction, isFunctionValue, named, strip, type Inner } from './inner-functions.js';
import { inline, isScalar } from './local-functions.js';
import { guess, type Scope } from './loop-inference.js';
import { patternCall, runs, someValue, withPattern } from './lower-matches.js';
import { constantResult, keepsMatch, patternOf, stringType, textAt } from './lower-strings.js';
import { regexOf } from './module-scope.js';
import { evaluatedBefore } from './lower-updates.js';
import {
  convert,
  executable,
  narrowTo,
  nothing,
  once,
  parameterName,
  type Lowering,
  type Mode,
  type Signature,
} from './lowering.js';
import type { Typed } from './scalar.js';
import { proofOnly } from './syntax.js';
import { fail, location } from './unsupported.js';

// `s.replace(pattern, f)` calls `f` for each match. The body is checked once, for a match of which only what holds for
// every match is known. If the pattern has one match, or each match has the same text and `f` only computes with it, the
// result has the text that `f` gives. Otherwise the result is unknown, unless there is no match.

/** What a call searches for. `opaque` is a value of the type RegExp, and `text` is a text, also of a pattern that matches only one. */
export type Search = { all: boolean } & (
  | { text: Expr; regex?: undefined; opaque?: undefined }
  | { regex: string; match?: Match; opaque?: undefined }
  | { opaque: (body: Expr) => Expr; regex?: undefined }
);

const parametersForm =
  'A replacement function can take only the match and the groups of the pattern. The parameters after them are the index of the match and the whole string';

const bin = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc: left.loc });

/** A replacement function that is written in the checked function. */
function innerFunction(lowering: Lowering, node: ts.Expression, scope: Scope): Inner | undefined {
  const value = strip(node);
  if (isFunctionValue(value)) return value;
  const fn = ts.isIdentifier(value) ? named(lowering, value) : undefined;
  if (fn && !declared(lowering, value as ts.Identifier, fn, scope)) early(value as ts.Identifier);
  return fn;
}

/** Whether a function gives the same text for the same match: it calls nothing but methods of strings. */
const computes = ({ checker }: Lowering, fn: Inner): boolean => {
  const only = (node: ts.Node): boolean => {
    if (ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node)) return false;
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (!ts.isPropertyAccessExpression(callee) || !stringType(checker.getTypeAtLocation(callee.expression)))
        return false;
      if (!checker.getSymbolAtLocation(callee.name)?.declarations?.every(builtIn)) return false;
    }
    return !ts.forEachChild(node, (child) => !only(child));
  };
  return only(fn.body!);
};

/** Any match of a search in the text `source`, or the one match that there is. */
function matchIn(search: Search, source: Expr): Expr {
  const { loc } = source;
  const { regex } = search;
  if ('text' in search && search.text) return search.text;
  if (regex === undefined) return someValue('String.replace', 'string', loc, { args: [source], ensures: [part(loc)] });
  const fixed = search.match && fixedText(search.match);
  if (fixed !== undefined) return { kind: 'literal', value: fixed, loc };
  if (!search.all) {
    const args: Expr[] = [source, { kind: 'literal', value: regex, loc }];
    return { kind: 'string', method: 'match', regex, args, loc };
  }
  const whole = wholeMatch(regex)?.whole;
  const ensures = [part(loc), ...(whole ? [test(whole, { kind: 'var', name: 'result', loc })] : [])];
  return someValue('String.replace', 'string', loc, { args: [source], ensures });
}

const test = (regex: string, of: Expr): Expr => ({ kind: 'string', method: 'test', regex, args: [of], loc: of.loc });
const part = (loc: Expr['loc']): Expr => {
  const [text, result] = ['text', 'result'].map((name): Expr => ({ kind: 'var', name, loc }));
  return { kind: 'string', method: 'includes', args: [text!, result!], loc };
};

/** Whether a search finds something. A value of the type RegExp has another answer in each call. */
function found(search: Search, source: Expr): Expr {
  const { loc } = source;
  if (search.opaque) return search.opaque(someValue('RegExp.test', 'boolean', loc, { args: [source], throws: true }));
  if (search.regex !== undefined) return test(search.regex, source);
  return { kind: 'string', method: 'includes', args: [source, search.text], loc };
}

/** What a `replace` with a function searches for. */
function searchOf(lowering: Lowering, call: ts.CallExpression, scope: Scope, mode: Mode): Search {
  const [first] = call.arguments as unknown as [ts.Expression];
  const opaque = patternCall(lowering, call);
  if (opaque) {
    const { expr, sort } = lowering.expression(first, scope, mode);
    if (sort !== 'unknown') return fail(first, 'Only a top-level function can take a RegExp');
    return { all: true, opaque: (body) => withPattern(lowering, expr, location(call), body) };
  }
  const literal = regexOf(first, lowering.checker, lowering.constants);
  const global = !!literal && /g[a-z]*$/.test(literal.text);
  const all = global || (call.expression as ts.PropertyAccessExpression).name.text === 'replaceAll';
  if (literal && all && !global) fail(first, 'replaceAll throws a TypeError without the g flag');
  const pattern = literal && patternOf(lowering, first, global, 'captures');
  if (pattern?.regex !== undefined)
    return { all, regex: pattern.regex, ...(pattern.match && { match: pattern.match }) };
  const text: Expr = pattern
    ? { kind: 'literal', value: pattern.text, loc: location(first) }
    : lowering.expected(first, scope, mode, 'string');
  return { all, text };
}

/** The arguments of a replacement function: the match, and the groups that it takes. */
function argumentsOf(
  lowering: Lowering,
  parameters: readonly ts.ParameterDeclaration[],
  search: Search,
  match: Expr,
  source: Expr,
): Typed[] {
  const { loc } = match;
  const groups = search.regex === undefined ? [] : groupPatterns(search.regex);
  const extra = parameters[1 + groups.length];
  if (extra)
    fail(
      extra,
      search.opaque
        ? 'With a pattern of the type RegExp, a replacement function can take only the match'
        : parametersForm,
    );
  const places = search.regex === undefined ? [] : (groupPlaces(search.regex, undefined, true) ?? []);
  return parameters.map((param, i): Typed => {
    if (!i) return { sort: 'string', expr: match };
    const place = places[i];
    if (place) return { sort: 'string', expr: textAt(match, place) };
    // Without a standalone group pattern, a lookaround can capture text outside the match.
    const { whole, always } = groups[i - 1]!;
    const ensures = [part(loc), ...(whole ? [test(whole, { kind: 'var', name: 'result', loc })] : [])];
    const value: Typed = {
      sort: 'string',
      expr: someValue('String.replace', 'string', loc, { args: [whole ? match : source], ensures }),
    };
    if (always) return value;
    // TypeScript lets the parameter have the type string, although a group without a part in the match is undefined.
    const sort = nullable('string', { null: false, undefined: true });
    const expr: Expr = {
      kind: 'conditional',
      test: someValue('String.replace', 'boolean', loc, {}),
      yes: convert(value, sort, param),
      else: convert(nothing(undefined, loc), sort, param),
      loc,
    };
    const type = lowering.checker.getTypeAtLocation(param);
    const defined = !!(type.flags & ts.TypeFlags.StringLike);
    return defined ? narrowTo({ sort, expr }, 'string', 'This group may be undefined') : { sort, expr };
  });
}

/** The call of a checked function that a name stands for. */
function namedCall(node: ts.Expression, { fn, declaration, objects, returnsVoid }: Signature, given: Typed[]): Typed {
  const { parameters } = declaration;
  const plain =
    !fn.lemma &&
    !fn.spec &&
    !returnsVoid &&
    !objects.size &&
    !givesPromise(declaration) &&
    isScalar(fn.sort) &&
    !(
      fn.callback ||
      fn.callbackContext ||
      fn.records ||
      fn.functions ||
      fn.arrayResult ||
      fn.recordResult ||
      fn.fields
    ) &&
    fn.params.length === parameters.length &&
    fn.params.every(({ sort }) => isScalar(sort)) &&
    parameters.every((p) => !p.dotDotDotToken && !p.initializer);
  if (!plain)
    return fail(
      node,
      'A named replacement function has to take only strings and give a string, and cannot have defaults',
    );
  const args = given.map((value, i) => convert(value, fn.params[i]!.sort as Sort, node));
  return { sort: fn.sort as Sort, expr: { kind: 'call', name: fn.name, args, loc: location(node) } };
}

type ReplaceCall = ts.CallExpression & { expression: ts.PropertyAccessExpression };

/** Whether a node is a call of the built-in `replace` or `replaceAll` of a string, which `?.` does not guard. */
function isReplace({ checker }: Lowering, node: ts.Node): node is ReplaceCall {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  const { name, expression } = node.expression;
  return (
    (name.text === 'replace' || name.text === 'replaceAll') &&
    node.arguments.length === 2 &&
    !node.arguments.some(ts.isSpreadElement) &&
    !node.typeArguments &&
    !ts.isOptionalChain(node) &&
    stringType(checker.getTypeAtLocation(expression)) &&
    !!checker.getSymbolAtLocation(name)?.declarations?.every(builtIn)
  );
}

/** `s.replace(pattern, f)` and `s.replaceAll(pattern, f)`, in code that runs. */
export function callbackReplacement(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
): Typed | undefined {
  if (!runs(lowering, mode) || !isReplace(lowering, node)) return;
  const given = node.arguments[1]!;
  if (!givesFunction(lowering, given)) return;
  if (constantResult(given) || (!patternCall(lowering, node) && keepsMatch(lowering, node, scope, mode))) return;
  const source: Typed = { sort: 'string', expr: lowering.expected(node.expression.expression, scope, mode, 'string') };
  const wanted = searchOf(lowering, node, scope, mode);
  const loc = location(node);
  const fn = innerFunction(lowering, given, scope);
  const signature = fn ? undefined : lowering.signatureOf(given)!;
  const { parameters } = fn ?? signature!.declaration;
  const { all, regex } = wanted;
  const replace = (s: Typed, search: Search, one?: Expr): Typed => {
    const replaced = once(lowering, { sort: 'string', expr: matchIn(search, s.expr) }, (match) => {
      const values = argumentsOf(lowering, parameters, search, match.expr, s.expr);
      const result = fn ? inline(lowering, node, fn, scope, mode, {}, values) : namedCall(given, signature!, values);
      const text: Typed = { sort: 'string', expr: convert(result, 'string', given) };
      return once(lowering, text, (value): Typed => {
        const pattern: Expr = one ?? { kind: 'literal', value: regex ?? '', loc };
        const known = (method: 'replaceBy' | 'replaceAllBy', by: Expr, of?: string): Typed => ({
          sort: 'string',
          expr: { kind: 'string', method, args: [s.expr, by, value.expr], ...(of && { regex: of }), loc },
        });
        if (!search.opaque && !all) return known('replaceBy', pattern, regex);
        const same = match.expr.kind === 'literal' && match.expr.value !== '' && fn && computes(lowering, fn);
        if (same) return known('replaceAllBy', match.expr);
        // A match of the shortest length that is all of the text is the only one.
        const min = regex === undefined ? 0 : (wholeMatch(regex)?.min ?? 0);
        const [before, by, after] = ['text', 'replacement', 'result'].map((name): Expr => ({ kind: 'var', name, loc }));
        const length: Expr = { kind: 'string', method: 'length', args: [before!], loc };
        const longer = bin('!==', length, { kind: 'literal', value: min, loc });
        const ensures = min ? [bin('||', longer, bin('===', after!, by!))] : [];
        const args = [s.expr, value.expr];
        return { sort: 'string', expr: someValue('String.replace', 'string', loc, { args, ensures }) };
      });
    });
    const expr: Expr = { kind: 'conditional', test: found(search, s.expr), yes: replaced.expr, else: s.expr, loc };
    return { sort: 'string', expr };
  };
  return once(lowering, source, (s) => {
    if (!('text' in wanted) || !wanted.text) return replace(s, wanted);
    const pattern: Typed = { sort: 'string', expr: wanted.text };
    return once(lowering, pattern, ({ expr }) => replace(s, { all, text: expr }, expr));
  });
}

/** The variable or object that a statement can change, if it is a call, an assignment or an update. */
function changed(node: ts.Statement): ts.Expression | undefined {
  if (!ts.isExpressionStatement(node)) return;
  let target: ts.Expression = strip(node.expression);
  if (ts.isBinaryExpression(target)) target = target.left;
  while (
    ts.isPrefixUnaryExpression(target) ||
    ts.isPostfixUnaryExpression(target) ||
    ts.isPropertyAccessExpression(target) ||
    ts.isElementAccessExpression(target) ||
    ts.isCallExpression(target) ||
    ts.isParenthesizedExpression(target)
  )
    target = 'operand' in target ? target.operand : target.expression;
  return target;
}

/** Whether the body of a replacement function has a statement that can change something outside it. */
function changesOutside({ checker }: Lowering, fn: Inner): boolean {
  const visit = (node: ts.Node): boolean => {
    const target = ts.isStatement(node) ? changed(node) : undefined;
    if (target) {
      const own = ts.isIdentifier(target) && checker.getSymbolAtLocation(target)?.valueDeclaration;
      if (!own || !ts.findAncestor(own, (at) => at === fn)) return true;
    }
    return !!ts.forEachChild(node, visit);
  };
  return !!fn.body && ts.isBlock(fn.body) && visit(fn.body);
}

const firstForm =
  'A replacement function that changes something outside it has to be written in the call, and the call has to be what the statement evaluates first, outside try, as in const t = s.replace(/a/g, (m) => { n++; return m; })';

/**
 * A replacement function that changes something outside it becomes a loop before the statement of the call, with one
 * step for each match. Of the text that the call gives, only that it is the input without a match is known.
 */
export function replacementLoops(lowering: Lowering, node: ts.Statement, scope: Scope): Stmt[] {
  const from =
    ts.isIfStatement(node) || ts.isReturnStatement(node) || ts.isExpressionStatement(node)
      ? node.expression
      : ts.isVariableStatement(node)
        ? node
        : undefined;
  if (!from || proofOnly(node)) return [];
  const made: Stmt[] = [];
  const visit = (call: ts.Node): void => {
    if (ts.isFunctionLike(call)) return;
    ts.forEachChild(call, visit);
    if (!isReplace(lowering, call)) return;
    const fn = strip(call.arguments[1]!);
    if (!isFunctionValue(fn) || !changesOutside(lowering, fn)) return;
    const before = evaluatedBefore(call, node, lowering.checker);
    const first = before?.every(
      (at) => ts.isIdentifier(at) && at.parent === ts.findAncestor(call, ts.isVariableDeclaration),
    );
    if (!first || ts.findAncestor(node, ts.isTryStatement)) fail(call, firstForm);
    made.push(...replacementLoop(lowering, call, fn, scope));
  };
  visit(from);
  return made;
}

/** The functions whose bodies are the steps of a loop, or run once, and how a `return` leaves such a body. */
const steps = new WeakMap<Lowering, Map<ts.Node, 'continue' | 'break'>>();

function replacementLoop(
  lowering: Lowering,
  call: ts.CallExpression,
  fn: ts.ArrowFunction | ts.FunctionExpression,
  scope: Scope,
): Stmt[] {
  const loc = location(call);
  if (fn.modifiers?.length || fn.asteriskToken || fn.typeParameters)
    fail(fn, 'A replacement function cannot be async, a generator or generic');
  const name = (of: string) => '#replace' + of + call.pos;
  const ref = (of: string): Expr => ({ kind: 'var', name: name(of), loc });
  const num = (value: number): Expr => ({ kind: 'literal', value, loc });
  const bind = (of: string, expr: Expr, sort: Sort, kind: 'const' | 'let' = 'const'): Stmt => {
    scope.set(name(of), sort);
    return { kind, name: name(of), expr, loc };
  };
  const { expression: receiver } = call.expression as ts.PropertyAccessExpression;
  const made = [bind('Text', lowering.expected(receiver, scope, executable, 'string'), 'string')];
  let search = searchOf(lowering, call, scope, executable)!;
  if ('text' in search && search.text && search.text.kind !== 'literal') {
    made.push(bind('Pattern', search.text, 'string'));
    search = { all: search.all, text: ref('Pattern') };
  }
  const text = ref('Text');
  const [given, result] = ['text', 'result'].map((of): Expr => ({ kind: 'var', name: of, loc })) as [Expr, Expr];
  // The search moves on after an empty match, so there are at most as many as places in the text.
  const most = bin('+', { kind: 'string', method: 'length', args: [given], loc }, num(1));
  const ensures = [bin('<=', num(1), result), bin('<=', result, most)];
  const count = someValue('String.replace', 'number', loc, { args: [text], ensures });
  made.push(bind('Found', found(search, text), 'boolean'));
  const start = [bind('Count', count, 'number'), bind('Step', num(0), 'number', 'let')];
  const inner = new Map(scope);
  const body: Stmt[] = [{ kind: 'const', name: name('Match'), expr: matchIn(search, text), loc }];
  inner.set(name('Match'), 'string');
  for (const [i, value] of argumentsOf(lowering, fn.parameters, search, ref('Match'), text).entries()) {
    const own = lowering.introduce(parameterName(fn.parameters[i]!, !!fn.parameters[i]!.questionToken), inner);
    inner.set(own, value.sort);
    body.push({ kind: 'const', name: own, expr: value.expr, loc });
  }
  const running = steps.get(lowering) ?? new Map();
  steps.set(lowering, running.set(fn, search.all ? 'continue' : 'break'));
  lowering.loops++;
  body.push(...(fn.body as ts.Block).statements.flatMap((s) => lowering.statement(s, inner)));
  lowering.loops--;
  running.delete(fn);
  const { guesses, filled } = guess(name('Step'), 'number', ref('Count'), scope, body, lowering.fn, undefined, []);
  const loop: Stmt = {
    kind: 'while',
    test: bin('<', ref('Step'), ref('Count')),
    invariants: [bin('<=', num(0), ref('Step')), bin('<=', ref('Step'), ref('Count'))],
    decreases: bin('-', ref('Count'), ref('Step')),
    inferred: {},
    body,
    update: [{ kind: 'assign', name: name('Step'), expr: bin('+', ref('Step'), num(1)), loc }],
    candidates: [...guesses, ...filled],
    filled: new Set(filled),
    loc,
  };
  made.push(
    // Without a match nothing changes, also where no invariant says so.
    {
      kind: 'if',
      test: ref('Found'),
      yes: search.all ? [...start, loop] : [{ kind: 'switch', body, loc }],
      else: [],
      loc,
    },
    bind(
      'Result',
      {
        kind: 'conditional',
        test: ref('Found'),
        yes: someValue('String.replace', 'string', loc, { args: [text] }),
        else: text,
        loc,
      },
      'string',
    ),
  );
  lowering.updates.set(call, { sort: 'string', expr: ref('Result') });
  return made;
}

/** A `return` in a replacement function that is a loop ends the step. The text is not known after the loop. */
export function stepReturn(lowering: Lowering, node: ts.ReturnStatement, scope: Scope): Stmt[] | undefined {
  const fn = ts.findAncestor(node, ts.isFunctionLike);
  const kind = fn && steps.get(lowering)?.get(fn);
  if (!kind) return;
  const inner = (at: ts.Node): boolean =>
    at !== fn && (ts.isIterationStatement(at, false) || ts.isSwitchStatement(at) || inner(at.parent));
  if (inner(node.parent))
    fail(
      node,
      'A return inside a loop or a switch is unsupported in a replacement function that changes something outside it',
    );
  const updates = (at: ts.Node): boolean =>
    ts.isPostfixUnaryExpression(at) ||
    (ts.isPrefixUnaryExpression(at) &&
      (at.operator === ts.SyntaxKind.PlusPlusToken || at.operator === ts.SyntaxKind.MinusMinusToken)) ||
    (ts.isBinaryExpression(at) &&
      at.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      at.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
    !!ts.forEachChild(at, updates);
  const { expression } = node;
  if (!expression || updates(expression))
    fail(node, 'Return a string here, and change variables in statements of their own');
  const loc = location(node);
  const name = '#replaceReturn' + node.pos;
  return [
    { kind: 'const', name, expr: lowering.expected(expression!, scope, executable, 'string'), loc },
    { kind, loc },
  ];
}
