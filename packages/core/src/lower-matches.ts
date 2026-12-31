import ts from 'typescript';
import { unwrap } from './constant-tables.js';
import { always } from './evaluation-order.js';
import { builtIn } from './extensions.js';
import {
  containsParts,
  groupPlaces,
  plainText,
  nullable,
  predicate,
  type Expr,
  type Location,
  type Place,
  type Sort,
  type Stmt,
} from '@verifyscript/ir';
import { isRegExp } from './declared-sorts.js';
import type { Scope } from './loop-inference.js';
import { constantRegExp, integer, isMatchAll, matchAllPattern, parsed, stringType, textAt } from './lower-strings.js';
import { convert, executable, narrowTo, nothing, once, type Lowering, type Mode } from './lowering.js';
import { constantText, namedConstant, regexOf, valueSymbol } from './module-scope.js';
import { isAccess } from './module-writes.js';
import { numeric, type Typed } from './scalar.js';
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
  'match and exec with a pattern of the type RegExp are supported only as the value of a const, as in const m = s.match(pattern)';
const patternUse =
  'A pattern of the type RegExp can only be tested, passed on and given to match, search or replace, as in pattern.test(s), const m = s.match(pattern), s.search(pattern) and s.replace(pattern, t). Code can also read its source and flags. Its lastIndex is unknown';
const firstReads =
  'Use the result of match only as a condition, in a comparison with null, or as m[0], m[1] or m?.[1] with the number of a group';

/** The text and the pattern of a call with a pattern of the type RegExp, of which only the type is known. */
function patternCall(lowering: Lowering, node: ts.Expression) {
  const { checker, constants, patterns } = lowering;
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const { name, expression: receiver } = node.expression;
  const [first, ...others] = node.arguments;
  if (!first || ts.isSpreadElement(first)) return;
  const ofPattern = name.text === 'test' || name.text === 'exec';
  if (!ofPattern && !['match', 'search', 'replace', 'replaceAll'].includes(name.text)) return;
  const [text, pattern] = ofPattern ? [first, receiver] : [receiver, first];
  const value = unwrap(pattern);
  if (
    !(ts.isIdentifier(value) || ts.isNewExpression(value)) ||
    regexOf(value, checker, constants) ||
    !isRegExp(checker.getTypeAtLocation(pattern)) ||
    !(ofPattern || checker.getTypeAtLocation(text).flags & ts.TypeFlags.StringLike) ||
    !checker.getSymbolAtLocation(name)?.declarations?.every(builtIn)
  )
    return;
  // This test is exact. So is that of a local with one of some constant patterns, which code only tests.
  const local = checker.getSymbolAtLocation(value);
  if (name.text === 'test' && ((local && patterns.has(local)) || constantRegExp(lowering, value))) return;
  const plain = !ts.isOptionalChain(node) && !node.typeArguments;
  return { method: name.text, text, pattern, others, plain };
}

/** Code that runs, where each evaluation of a pattern can have another answer. */
const runs = ({ fn }: Lowering, mode: Mode) =>
  !mode.inContract && !mode.inCallback && !mode.quantified && !mode.inAssertion && !fn.spec && !fn.lemma;

/**
 * `const m = s.match(pattern)` or `pattern.exec(s)` for a pattern of the type RegExp. Its text, flags and lastIndex are
 * unknown, so each call has a new answer. If there is a match, `m[0]` is a part of the string: the first match, or with
 * the g flag of `match` the first of all. Each other element is a part of the string too, or undefined. A call can write
 * lastIndex, which no other expression can read, and throws if the pattern is frozen.
 */
function firstMatch(
  lowering: Lowering,
  d: ts.VariableDeclaration,
  value: ts.Expression,
  scope: Scope,
): Stmt[] | undefined {
  const { fn } = lowering;
  const call = patternCall(lowering, value);
  if (!call || (call.method !== 'match' && call.method !== 'exec')) return;
  const isConst = (d.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
  if (!isConst || !ts.isIdentifier(d.name) || !call.plain || call.others.length || fn.spec || fn.lemma)
    return fail(d, firstForm);
  const loc = location(d);
  const name = '#first' + d.pos;
  const source = lowering.expected(call.text, scope, executable, 'string');
  const { expr, sort } = lowering.expression(call.pattern, scope, executable);
  if (sort !== 'unknown') return fail(call.pattern, 'Only a top-level function can take a RegExp');
  const pattern: Expr = { kind: 'var', name: name + '#pattern', loc };
  const found = withPattern(lowering, pattern, loc, someValue('String.match', 'boolean', loc, { throws: true }));
  const inputs: Stmt[] = [
    { kind: 'const', name, expr: source, loc },
    { kind: 'const', name: name + '#pattern', expr, loc },
  ];
  if (call.method === 'exec') inputs.reverse();
  return [...inputs, ...foundMatch(lowering, d, name, found, [], scope)];
}

/**
 * The locals of a `const m` with a match in the text of the local `name`: whether there is one, and what is known of
 * each element without a place that the code reads. That is a part of the text, or undefined for a group.
 */
function foundMatch(
  lowering: Lowering,
  d: ts.VariableDeclaration,
  name: string,
  found: Expr,
  places: (Place | undefined)[],
  scope: Scope,
  nonempty?: Set<number>,
): Stmt[] {
  const { checker, firstMatches } = lowering;
  const loc = location(d);
  const symbol = checker.getSymbolAtLocation(d.name)!;
  scope.set(name, 'string').set(name + '#found', 'boolean');
  firstMatches.set(symbol, { name, places });
  const read = new Set<string>();
  const indexed = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isElementAccessExpression(node) && ts.isNumericLiteral(node.argumentExpression)) {
      const of = unwrap(node.expression);
      const { text } = node.argumentExpression;
      if (ts.isIdentifier(of) && !places[Number(text)] && checker.getSymbolAtLocation(of) === symbol) {
        read.add(text);
        if (ts.isElementAccessExpression(node.parent) && node.parent.expression === node) indexed.add(text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(d.parent.parent.parent);
  const part = someValue('String.match', 'string', loc, {
    args: [{ kind: 'var', name, loc }],
    ensures: [partOfText(loc)],
  });
  return [
    { kind: 'const', name: name + '#found', expr: found, loc },
    ...[...read].flatMap((index): Stmt[] => {
      const text: Stmt = { kind: 'const', name: name + '#part' + index, expr: part, loc };
      const there = name + '#there' + index;
      // Indexing a capture needs a lower bound on its length. For other reads, a separate
      // presence flag keeps string comparisons out of unrelated loop invariant proofs.
      if (!indexed.has(index) || !nonempty?.has(Number(index)))
        return [{ kind: 'const', name: there, expr: someValue('String.match', 'boolean', loc, {}), loc }, text];
      const present: Expr = {
        kind: 'binary',
        op: '!==',
        left: { kind: 'var', name: text.name, loc },
        right: { kind: 'literal', value: '', loc },
        loc,
      };
      return [text, { kind: 'const', name: there, expr: present, loc }];
    }),
  ];
}

const partOfText = (loc: Location): Expr => {
  const [text, result] = ['text', 'result'].map((name): Expr => ({ kind: 'var', name, loc }));
  return { kind: 'string', method: 'includes', args: [text!, result!], loc };
};

const notPattern = 'The pattern may not be a RegExp here';

/** `body` after the value of a pattern, which has to be a RegExp. */
const withPattern = (lowering: Lowering, value: Expr, loc: Location, body: Expr): Expr => {
  const name = lowering.freshCallbackBinding();
  const expr = predicate('RegExp', { kind: 'var', name, loc }, 'unknown')!;
  return { kind: 'binding', name, value, check: { expr, message: notPattern }, body, loc };
};

/** A new value of a sort at each evaluation, of which only `ensures` is known. It is about `result` and the strings `text`, … */
export const someValue = (
  name: string,
  sort: Sort,
  loc: Location,
  {
    args = [],
    ensures = [],
    throws,
    names = ['text', 'replacement'],
  }: { args?: Expr[]; ensures?: Expr[]; throws?: true; names?: string[] },
): Expr => ({
  kind: 'external',
  receiver: '',
  spec: {
    name,
    params: args.map((_, i) => ({ name: names[i]!, sort: 'string' })),
    fields: new Set(),
    float64: true,
    sort,
    requires: [],
    ensures,
    ...(throws && { throws }),
  },
  args,
  loc,
});

/** The literal of a constant that has the g or y flag. Any code of the file can set its lastIndex. */
function statefulConstant({ checker, constants }: Lowering, given: ts.Expression) {
  const node = unwrap(given);
  const literal = ts.isRegularExpressionLiteral(node) ? undefined : regexOf(node, checker, constants)?.text;
  return literal && /[gy][a-z]*$/.test(literal) ? literal : undefined;
}

/** Whether a call is the first work of its statement, which directly follows `re.lastIndex = 0` for its receiver `re`. */
function afterReset({ checker, constants }: Lowering, call: ts.CallExpression) {
  const [text] = call.arguments;
  if (!text || !(ts.isIdentifier(text) || ts.isStringLiteralLike(text))) return false;
  let first: ts.Node = call;
  while (
    ts.isParenthesizedExpression(first.parent) ||
    ts.isPrefixUnaryExpression(first.parent) ||
    (ts.isBinaryExpression(first.parent) && first.parent.left === first) ||
    (ts.isConditionalExpression(first.parent) && first.parent.condition === first)
  )
    first = first.parent;
  const list = first.parent.parent;
  if (ts.isVariableDeclarationList(list) && list.declarations[0] === first.parent) first = list;
  const { parent: statement } = first;
  if (
    !ts.isReturnStatement(statement) &&
    !ts.isExpressionStatement(statement) &&
    !ts.isVariableStatement(statement) &&
    !(ts.isIfStatement(statement) && statement.expression === first)
  )
    return false;
  if (!ts.isBlock(statement.parent)) return false;
  const { statements } = statement.parent;
  const before = statements[statements.indexOf(statement) - 1];
  const store = before && ts.isExpressionStatement(before) ? before.expression : undefined;
  if (!store || !ts.isBinaryExpression(store) || store.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
  const constantOf = (node: ts.Expression) =>
    ts.isPropertyAccessExpression(node) ? namedConstant(unwrap(node.expression), checker, constants) : undefined;
  return (
    ts.isPropertyAccessExpression(store.left) &&
    store.left.name.text === 'lastIndex' &&
    store.right.getText() === '0' &&
    constantOf(store.left) === constantOf(call.expression)
  );
}

/**
 * The pattern of `WORD.test(s)` or `WORD.exec(s)` for a constant with the g or y flag, without these flags. It is
 * `exact` if the search starts at 0. Another lastIndex is unknown.
 */
function statefulCall(lowering: Lowering, call: ts.CallExpression) {
  const literal = statefulConstant(lowering, (call.expression as ts.PropertyAccessExpression).expression);
  if (!literal) return;
  const end = literal.lastIndexOf('/');
  const flags = literal.slice(end + 1).replace(/[gy]/g, '');
  const sticky = literal.includes('y', end);
  const exact = afterReset(lowering, call) && !(sticky && flags.includes('m'));
  const source = literal.slice(1, end);
  return { regex: '/' + (exact && sticky ? `^(?:${source})` : source) + '/' + flags, exact };
}

/**
 * Whether a constant with the g or y flag matches from its lastIndex, which is unknown here. Without a match anywhere in
 * the text there is none from there. The answer is new in each call.
 */
const matchesFrom = (text: Expr, regex: string, loc: Location): Expr => ({
  kind: 'binary',
  op: '&&',
  left: { kind: 'string', method: 'test', regex, args: [text], loc },
  right: someValue('RegExp.test', 'boolean', loc, {}),
  loc,
});

/** `WORD.test(s)` for `const WORD = /[a-z]/y`. */
function statefulTest(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const { name, expression: pattern } = node.expression;
  const known = name.text === 'test' && runs(lowering, mode) ? statefulCall(lowering, node) : undefined;
  if (!known) return;
  const [text, ...others] = node.arguments;
  if (!text || others.length || ts.isOptionalChain(node) || node.typeArguments)
    return fail(node, 'Test a regular expression as in pattern.test(s)');
  const value: Typed = { sort: 'string', expr: lowering.expected(text, scope, mode, 'string') };
  const regex = parsed(known.regex, pattern);
  const loc = location(node);
  if (known.exact) return { sort: 'boolean', expr: { kind: 'string', method: 'test', regex, args: [value.expr], loc } };
  return once(lowering, value, ({ expr }) => ({ sort: 'boolean', expr: matchesFrom(expr, regex, loc) }));
}

/** `WORD.lastIndex = at` for such a constant. The value is no object, and each later call takes any lastIndex. */
export function lastIndexStore(lowering: Lowering, node: ts.Expression, scope: Scope): Typed | undefined {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
  const target = unwrap(node.left);
  if (!ts.isPropertyAccessExpression(target) || target.name.text !== 'lastIndex') return;
  if (!statefulConstant(lowering, target.expression)) return;
  const value = lowering.expression(node.right, scope, executable);
  return numeric(value.sort) ? value : fail(node.right, 'The lastIndex of a regular expression must be a number');
}

/** The known texts of `a${name}b` or `'a' + name + 'b'`, and the names of strings between them. */
function textParts(lowering: Lowering, given: ts.Expression): { texts: string[]; names: ts.Identifier[] } | undefined {
  const node = unwrap(given);
  const known = constantText(node, lowering.checker, lowering.constants);
  if (known !== undefined) return { texts: [known], names: [] };
  if (ts.isIdentifier(node))
    return lowering.checker.getTypeAtLocation(node).flags & ts.TypeFlags.StringLike
      ? { texts: ['', ''], names: [node] }
      : undefined;
  const written = (text: string) => ({ texts: [text], names: [] });
  const parts = ts.isTemplateExpression(node)
    ? [
        written(node.head.text),
        ...node.templateSpans.flatMap((span) => [textParts(lowering, span.expression), written(span.literal.text)]),
      ]
    : ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken
      ? [textParts(lowering, node.left), textParts(lowering, node.right)]
      : [undefined];
  return parts.reduce((left, right) => {
    if (!left || !right) return;
    const middle = left.texts.at(-1)! + right.texts[0]!;
    return {
      texts: [...left.texts.slice(0, -1), middle, ...right.texts.slice(1)],
      names: [...left.names, ...right.names],
    };
  });
}

/**
 * What a match of `new RegExp(`a${name}b`).test(text)` shows: the text includes the name, if no name in the pattern has
 * a character with a meaning of its own. With the i flag it is only known to be as long.
 */
function partsFound(lowering: Lowering, given: ts.Expression, text: ts.Expression, scope: Scope, mode: Mode) {
  const none = { args: [], names: [], ensures: [] };
  const made = unwrap(given);
  const at = unwrap(text);
  // Nothing between the names and the test can change them.
  if (!ts.isNewExpression(made) || !(ts.isIdentifier(at) || ts.isStringLiteralLike(at) || isAccess(at))) return none;
  const [pattern, flag] = made.arguments ?? [];
  const parts = pattern && textParts(lowering, pattern);
  const flags = flag ? constantText(flag, lowering.checker, lowering.constants) : '';
  if (!parts?.names.length || !/^[gimsy]*$/.test(flags ?? '?') || !containsParts(parts.texts)) return none;
  const loc = location(made);
  const names = parts.names.map((_, i) => 'part' + i);
  const [source, ...values] = ['text', ...names].map((name): Expr => ({ kind: 'var', name, loc }));
  const both = (left: Expr, right: Expr): Expr => ({ kind: 'binary', op: '&&', left, right, loc });
  const plain = values
    .map((value): Expr => ({ kind: 'string', method: 'test', regex: plainText, args: [value], loc }))
    .reduce(both);
  const length = (of: Expr): Expr => ({ kind: 'string', method: 'length', args: [of], loc });
  const found = values
    .map((value): Expr =>
      flags!.includes('i')
        ? { kind: 'binary', op: '<=', left: length(value), right: length(source!), loc }
        : { kind: 'string', method: 'includes', args: [source!, value], loc },
    )
    .reduce(both);
  const test = both({ kind: 'var', name: 'result', loc }, plain);
  const yes: Expr = { kind: 'literal', value: true, loc };
  return {
    args: parts.names.map((name) => lowering.expected(name, scope, mode, 'string')),
    names,
    ensures: [{ kind: 'conditional', test, yes: found, else: yes, loc } satisfies Expr],
  };
}

/** `pattern.test(s)`, `s.search(pattern)` and `s.replace(pattern, t)` for a pattern of the type RegExp, which give a new value in each call. */
function patternResult(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const call = patternCall(lowering, node);
  if (!call) return;
  const { method, text, pattern, others, plain } = call;
  if (method === 'match' || method === 'exec') return fail(node, firstForm);
  const [replacement] = others;
  const test = method === 'test';
  if (!runs(lowering, mode) && ts.isNewExpression(unwrap(pattern))) return;
  if (!plain || others.length !== (test || method === 'search' ? 0 : 1)) return fail(node, patternUse);
  if (!runs(lowering, mode))
    return fail(node, 'A pattern of the type RegExp can only be used in code that runs, outside callbacks');
  if (replacement && ts.isFunctionLike(replacement))
    return fail(replacement, 'With a pattern of the type RegExp, the replacement must be a string');
  const loc = location(node);
  const operand = (of: ts.Expression): Typed => ({
    sort: 'string',
    expr: lowering.expected(of, scope, mode, 'string'),
  });
  const { expr, sort } = lowering.expression(pattern, scope, mode);
  if (sort !== 'unknown') return fail(pattern, 'Only a top-level function can take a RegExp');
  const known = test ? partsFound(lowering, pattern, text, scope, mode) : undefined;
  if (known)
    return {
      sort: 'boolean',
      expr: withPattern(
        lowering,
        expr,
        loc,
        someValue('RegExp.test', 'boolean', loc, {
          args: [operand(text).expr, ...known.args],
          names: ['text', ...known.names],
          ensures: known.ensures,
          throws: true,
        }),
      ),
    };
  // Without a new text, each match only takes something away.
  const removes =
    replacement && ts.isStringLiteralLike(unwrap(replacement)) && !(unwrap(replacement) as ts.StringLiteralLike).text;
  const [before, after] = ['text', 'result'].map((name): Expr => {
    return { kind: 'string', method: 'length', args: [{ kind: 'var', name, loc }], loc };
  });
  const shorter: Expr = { kind: 'binary', op: '<=', left: after!, right: before!, loc };
  if (method === 'search') {
    // A match can start at the end of the text.
    const result: Expr = { kind: 'var', name: 'result', loc };
    const least: Expr = { kind: 'binary', op: '<=', left: { kind: 'literal', value: -1, loc }, right: result, loc };
    const most: Expr = { kind: 'binary', op: '<=', left: result, right: before!, loc };
    return once(lowering, operand(text), ({ expr: source }) => {
      const found = someValue('String.search', 'number', loc, { args: [source], ensures: [least, most], throws: true });
      return integer(lowering, withPattern(lowering, expr, loc, found));
    });
  }
  return once(lowering, operand(text), (source) => ({
    sort: 'string',
    expr: withPattern(
      lowering,
      expr,
      loc,
      someValue('String.' + method, 'string', loc, {
        args: [source.expr, operand(replacement!).expr],
        ensures: removes ? [shorter] : [],
        throws: true,
      }),
    ),
  }));
}

/**
 * `/a/` as the argument of a checked function, which knows of it only that it is a RegExp, and `new RegExp(text, flags)`.
 * That throws for a text which is no pattern, and for unknown flags.
 */
export function patternArgument(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!runs(lowering, mode)) return;
  const loc = location(node);
  const ensures = [predicate('RegExp', { kind: 'var', name: 'result', loc }, 'unknown')!];
  if (
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'RegExp' &&
    builtIn(lowering.checker.getSymbolAtLocation(node.expression)?.valueDeclaration)
  ) {
    const given = node.arguments ?? [];
    if (!given.length || given.length > 2 || node.typeArguments || given.some(ts.isSpreadElement))
      return fail(node, 'Expected new RegExp(text) or new RegExp(text, flags)');
    const args = given.map((arg) => lowering.expected(arg, scope, mode, 'string'));
    return { sort: 'unknown', expr: someValue('RegExp', 'unknown', loc, { args, ensures, throws: true }) };
  }
  const call = node.parent;
  if (!ts.isRegularExpressionLiteral(node) || !ts.isCallExpression(call) || call.expression === node) return;
  if (!lowering.signatureOf(call.expression)) return;
  return { sort: 'unknown', expr: someValue('RegExp', 'unknown', loc, { ensures }) };
}

/** `pattern.source` and the like for a pattern of the type RegExp. They are unknown and never change. */
function patternProperty(lowering: Lowering, node: ts.AccessExpression, scope: Scope, mode: Mode): Typed | undefined {
  const { parent } = node;
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
  if (ts.isCallExpression(parent) && parent.expression === node) return;
  const name = node.name.text;
  const isText = name === 'source' || name === 'flags';
  if (!isText && !patternFlags.has(name)) return;
  const loc = location(node);
  const sort = isText ? 'string' : 'boolean';
  const value = lowering.freshCallbackBinding();
  const read: Expr = { kind: 'apply', name: '#RegExp.' + name, sort, args: [{ kind: 'var', name: value, loc }], loc };
  const { expr } = lowering.expression(node.expression, scope, mode);
  const check = { expr: predicate('RegExp', { kind: 'var', name: value, loc }, 'unknown')!, message: notPattern };
  const text = (of: string): Expr => ({ kind: 'literal', value: of, loc });
  // The source of an empty pattern is not empty.
  const body: Expr =
    name === 'source'
      ? {
          kind: 'conditional',
          test: { kind: 'binary', op: '===', left: read, right: text(''), loc },
          yes: text('(?:)'),
          else: read,
          loc,
        }
      : read;
  return { sort, expr: { kind: 'binding', name: value, value: expr, check, body, loc } };
}
const patternFlags = new Set('global ignoreCase multiline sticky unicode dotAll hasIndices unicodeSets'.split(' '));

/** A use of the result of `firstMatch`. */
function firstRead(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
  condition: boolean,
): Typed | undefined {
  const { checker, firstMatches } = lowering;
  const result = patternResult(lowering, node, scope, mode) ?? statefulTest(lowering, node, scope, mode);
  if (result) return result;
  const access = ts.isCallExpression(node) ? node.expression : node;
  if (isAccess(access)) {
    const { expression: pattern } = access;
    const opaque = ts.isIdentifier(pattern) && isRegExp(checker.getTypeAtLocation(pattern));
    if (opaque && scope.get(lowering.irName(pattern)) === 'unknown')
      return patternProperty(lowering, access, scope, mode) ?? fail(node, patternUse);
  }
  if (!firstMatches.size) return;
  const matchOf = (given: ts.Expression) => {
    const of = unwrap(given);
    const symbol = ts.isIdentifier(of) && of.pos >= 0 ? checker.getSymbolAtLocation(of) : undefined;
    const match = symbol && firstMatches.get(symbol);
    return match && scope.has(match.name) ? match : undefined;
  };
  const loc = location(node);
  const found = ({ name }: { name: string }): Expr => ({ kind: 'var', name: name + '#found', loc });
  if (ts.isBinaryExpression(node)) {
    const [, sign] = /^([!=])==?$/.exec(node.operatorToken.getText()) ?? [];
    const { left, right } = node;
    const isNull = (side: ts.Expression) => unwrap(side).kind === ts.SyntaxKind.NullKeyword;
    const match = sign && (isNull(right) ? matchOf(left) : isNull(left) ? matchOf(right) : undefined);
    if (!match) return;
    const operand = found(match);
    return { sort: 'boolean', expr: sign === '!' ? operand : { kind: 'unary', op: '!', operand, loc } };
  }
  if (ts.isIdentifier(node)) {
    const match = matchOf(node);
    if (!match) return;
    return condition ? { sort: 'boolean', expr: found(match) } : fail(node, firstReads);
  }
  if (!isAccess(node)) return;
  const match = matchOf(node.expression);
  if (!match) return;
  const { name, places } = match;
  const index = ts.isElementAccessExpression(node) ? node.argumentExpression : undefined;
  if (!index || !ts.isNumericLiteral(index)) return fail(node, firstReads);
  const place = places[Number(index.text)];
  const variable = (suffix: string): Expr => ({ kind: 'var', name: name + suffix + index.text, loc });
  // The match itself is there, but a group may have no part in it.
  if (!place && index.text !== '0') {
    const there: Expr = { kind: 'binary', op: '&&', left: found(match), right: variable('#there'), loc };
    const sort = nullable('string', { null: false, undefined: true });
    const yes = convert({ sort: 'string', expr: variable('#part') }, sort, node);
    const none = convert(nothing(undefined, loc), sort, node);
    const expr: Expr = { kind: 'conditional', test: there, yes, else: none, loc };
    const message = 'There may be no match here, so there is no group to read';
    const value = {
      sort,
      expr: node.questionDotToken ? expr : checked(lowering.freshCallbackBinding(), expr, found(match), message, loc),
    };
    // TypeScript gives capture groups the type string even for nonparticipating groups.
    // Check the receiver on this path, keeping the optional value in tests of the group.
    const { parent } = node;
    return ts.isElementAccessExpression(parent) && parent.expression === node && !parent.questionDotToken
      ? narrowTo(value, 'string', 'This group may be undefined')
      : value;
  }
  const text = place ? textAt({ kind: 'var', name, loc }, place) : variable('#part');
  if (!node.questionDotToken || !lowering.nullable) {
    const message = 'There may be no match here, so there is no text to read';
    return { sort: 'string', expr: checked(lowering.freshCallbackBinding(), text, found(match), message, loc) };
  }
  const sort = nullable('string', { null: false, undefined: true });
  const yes = convert({ sort: 'string', expr: text }, sort, node);
  const no = convert(nothing(undefined, loc), sort, node);
  return { sort, expr: { kind: 'conditional', test: found(match), yes, else: no, loc } };
}

/** The pattern and the text of `/a/.exec(s)` or `s.match(/a/)`. With the g flag, `match` gives no groups. */
function matchCall(lowering: Lowering, node: ts.Expression) {
  const { checker, constants } = lowering;
  if (!ts.isCallExpression(node) || ts.isOptionalChain(node) || node.typeArguments) return;
  const { expression: callee } = node;
  const [argument, ...others] = node.arguments;
  if (!ts.isPropertyAccessExpression(callee) || !argument || others.length || ts.isSpreadElement(argument)) return;
  const { expression: receiver, name } = callee;
  if (name.text === 'exec') {
    const call = statefulCall(lowering, node);
    const regex = call?.regex ?? regexOf(receiver, checker, constants)?.text;
    return regex === undefined ? undefined : { regex, text: argument, stateful: call?.exact === false };
  }
  if (name.text !== 'match' || !stringType(checker.getTypeAtLocation(receiver))) return;
  const literal = regexOf(argument, checker, constants);
  return literal && { regex: literal.text, text: receiver, stateful: false };
}

/** Whether a function returns the value of an expression. */
function isReturned(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent)) return isReturned(parent);
  if (ts.isConditionalExpression(parent)) return parent.condition !== node && isReturned(parent);
  return ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === node);
}

/** `return /a/.exec(s)`: null, or an object of which nothing else is known. */
export function matchValue(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const known = isReturned(node) && runs(lowering, mode) ? matchCall(lowering, node) : undefined;
  if (!known) return;
  const loc = location(node);
  const regex = parsed(known.regex, node);
  const text: Typed = { sort: 'string', expr: lowering.expected(known.text, scope, mode, 'string') };
  const object = predicate('object', { kind: 'var', name: 'result', loc }, 'unknown')!;
  return once(lowering, text, ({ expr }) => ({
    sort: 'unknown',
    expr: {
      kind: 'conditional',
      test: known.stateful
        ? matchesFrom(expr, regex, loc)
        : { kind: 'string', method: 'test', regex, args: [expr], loc },
      yes: someValue('RegExp.exec', 'unknown', loc, { ensures: [object] }),
      else: convert(nothing(null, loc), 'unknown', node),
      loc,
    },
  }));
}

/** `const m = WORD.exec(s)` for `const WORD = /[a-z]/y`. The first match in the text can be before lastIndex. */
function matchFrom(lowering: Lowering, d: ts.VariableDeclaration, regex: string, text: ts.Expression, scope: Scope) {
  const nonempty = new Set<number>();
  try {
    groupPlaces(regex, nonempty);
  } catch (error) {
    return fail(d.initializer!, (error as Error).message);
  }
  const loc = location(d);
  const name = '#exec' + d.pos;
  const expr = lowering.expected(text, scope, executable, 'string');
  const found = matchesFrom({ kind: 'var', name, loc }, regex, loc);
  const saved: Stmt = { kind: 'const', name, expr, loc };
  return [saved, ...foundMatch(lowering, d, name, found, [], scope, nonempty)];
}

/** `const it = s.matchAll(/a+/g)`, and `const m = it.next()`, whose call `matchReads` has lowered. */
export function matchLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const { checker, matches, matchIterators } = lowering;
  const value = d.initializer && unwrap(d.initializer);
  if (!value) return;
  const first = firstMatch(lowering, d, value, scope);
  if (first) return first;
  const isConst = (d.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
  const known = isConst && ts.isIdentifier(d.name) && matchCall(lowering, value);
  if (known && known.stateful) return matchFrom(lowering, d, known.regex, known.text, scope);
  if (known) {
    const { regex, text } = known;
    const nonempty = new Set<number>();
    let places;
    try {
      places = groupPlaces(regex, nonempty) ?? [];
    } catch (error) {
      return fail(value, (error as Error).message);
    }
    const loc = location(d);
    const name = '#exec' + d.pos;
    const expr = lowering.expected(text, scope, executable, 'string');
    const found: Expr = { kind: 'string', method: 'test', regex, args: [{ kind: 'var', name, loc }], loc };
    return [{ kind: 'const', name, expr, loc }, ...foundMatch(lowering, d, name, found, places, scope, nonempty)];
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
export function matchRead(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
  condition = false,
): Typed | undefined {
  const first = firstRead(lowering, node, scope, mode, condition);
  if (first) return first;
  const { checker, matches, matchIterators } = lowering;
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
