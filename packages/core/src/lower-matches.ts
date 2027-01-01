import { checkArrayBinding } from './var-scope.js';
import ts from 'typescript';
import { unwrap } from './constant-tables.js';
import { arrayIterator } from './array-reads.js';
import { always } from './evaluation-order.js';
import { builtIn } from './extensions.js';
import {
  containsParts,
  groupPlaces,
  plainText,
  groupFacts,
  hasEmptyMatch,
  isArray,
  nullable,
  parseRegex,
  presenceOf,
  predicate,
  type Expr,
  type Groups,
  type Location,
  type Nullable,
  type Place,
  type Sort,
  type Stmt,
} from '@verifyscript/ir';
import { isRegExp } from './declared-sorts.js';
import type { Scope } from './loop-inference.js';
import { isArrayFrom } from './lower-arrays.js';
import {
  constantRegExp,
  constantResult,
  integer,
  isMatchAll,
  matchAllLiteral,
  matchAllPattern,
  parsed,
  stringType,
  textAt,
  withoutGlobal,
} from './lower-strings.js';
import { convert, executable, isUndefined, narrowTo, nothing, once, type Lowering, type Mode } from './lowering.js';
import { constantText, namedConstant, regexOf, valueSymbol } from './module-scope.js';
import { isAccess } from './module-writes.js';
import { numeric, truth, type Typed } from './scalar.js';
import { proofOnly } from './syntax.js';
import { namesOf } from './scopes.js';
import { checked } from './tagged-unions.js';
import { fail, location } from './unsupported.js';
import { assigned } from './untrusted.js';

// `const it = s.matchAll(/a+/g)` is a local for the text that the iterator has not searched yet. Each `it.next()` takes
// the first match from its start and keeps what follows it. That is the search from `lastIndex` in the whole string,
// because no supported pattern looks at what is before a match. After the last match nothing is left, so the iterator
// stays done. Only calls of `next` can use its name, so nothing else can advance it. A match is never empty, so the
// result of a `next` is the text of the match, and the empty string if the iterator is done.

const createForm =
  'matchAll is supported only in a loop, as in for (const m of s.matchAll(/a+/g)), in a const with a copy, as in const all = [...s.matchAll(/a+/g)], as the value of a const in a statement of its own, as in const it = s.matchAll(/a+/g), where it.next() gives each match, or directly in Array.from to collect match lengths';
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
export function patternCall(lowering: Lowering, node: ts.Expression) {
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
  const choices = local && patterns.get(local)?.literals.length;
  if (name.text === 'test' && (choices || constantRegExp(lowering, value))) return;
  // `matchCall` takes this one.
  if (name.text === 'exec' && choices === 1) return;
  const plain = !ts.isOptionalChain(node) && !node.typeArguments;
  return { method: name.text, text, pattern, others, plain };
}

/** Code that runs, where each evaluation of a pattern can have another answer. */
export const runs = ({ fn }: Lowering, mode: Mode) =>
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
  groups?: Groups,
  inMatch = false,
): Stmt[] {
  const { checker, firstMatches } = lowering;
  const loc = location(d);
  const symbol = checker.getSymbolAtLocation(d.name);
  scope.set(name, 'string').set(name + '#found', 'boolean');
  if (symbol) firstMatches.set(symbol, { name, places, ...(groups && { groups }) });
  const read = new Set<string>();
  const indexed = new Set<string>();
  const visit = (node: ts.Node): void => {
    const isMatch = (of: ts.Expression | undefined) =>
      of ? !!symbol && ts.isIdentifier(of) && checker.getSymbolAtLocation(of) === symbol : node === d;
    for (const { of, index } of groupReads(node, groups))
      if (index && isMatch(of) && !places[Number(index)]) {
        read.add(index);
        if (ts.isElementAccessExpression(node.parent) && node.parent.expression === node) indexed.add(index);
      }
    ts.forEachChild(node, visit);
  };
  visit(d.parent.parent.parent);
  const part = someValue('String.match', 'string', loc, {
    args: [{ kind: 'var', name, loc }],
    ensures: [partOfText(loc)],
  });
  // A match with such a group is in a text that is not empty. This says nothing of the empty text, which has no match.
  const some = someValue('String.match', 'string', loc, {
    args: [{ kind: 'var', name, loc }],
    ensures: [partOfText(loc), notEmpty(loc)],
  });
  return [
    { kind: 'const', name: name + '#found', expr: found, loc },
    ...[...read].flatMap((index): Stmt[] => {
      const bounded = indexed.has(index) && !!nonempty?.has(Number(index));
      const capture =
        inMatch && groups?.assertions.has(Number(index)) ? someValue('String.match', 'string', loc, {}) : part;
      if (groups?.certain.has(Number(index)))
        return [{ kind: 'const', name: name + '#part' + index, expr: bounded ? some : capture, loc }];
      const text: Stmt = { kind: 'const', name: name + '#part' + index, expr: capture, loc };
      const there = name + '#there' + index;
      // Indexing a capture needs a lower bound on its length. For other reads, a separate
      // presence flag keeps string comparisons out of unrelated loop invariant proofs.
      if (!bounded)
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

/** `m.groups`, with the expression for the match. */
function groupsAccess(given: ts.Expression) {
  const node = unwrap(given);
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'groups') return;
  return { of: unwrap(node.expression), optional: !!node.questionDotToken };
}

/**
 * A read of an element of a match. It has no index if the name is not that of one group, and `optional` tells whether it
 * is undefined without a match.
 */
interface GroupRead {
  /** The match. A pattern in the head of a loop has the match that the loop visits. */
  of?: ts.Expression;
  index?: string;
  optional: boolean;
  at: ts.Node;
}
/** What `m[1]`, `m.groups.year`, `const [, year] = m` or `const { year } = m.groups` reads, if `m` is a match with these groups. */
function groupReads(node: ts.Node, groups: Groups | undefined): GroupRead[] {
  if (ts.isElementAccessExpression(node) && ts.isNumericLiteral(node.argumentExpression)) {
    const { expression, argumentExpression, questionDotToken } = node;
    return [{ of: unwrap(expression), index: argumentExpression.text, optional: !!questionDotToken, at: node }];
  }
  if (ts.isVariableDeclaration(node) && ts.isArrayBindingPattern(node.name)) {
    const of = node.initializer && unwrap(node.initializer);
    return node.name.elements.flatMap((at, i) =>
      ts.isOmittedExpression(at) ? [] : [{ ...(of && { of }), index: String(i), optional: false, at }],
    );
  }
  const pattern = ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) ? node.name : undefined;
  const from = pattern ? (node as ts.VariableDeclaration).initializer : isAccess(node) ? node.expression : undefined;
  const all = from && groupsAccess(from);
  if (!all) return [];
  const { of } = all;
  const named = (key: ts.Node | undefined, optional: boolean, at: ts.Node): GroupRead => {
    const text = key && (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) ? key.text : undefined;
    const [index, ...others] = (text !== undefined && groups?.names.get(text)) || [];
    return { of, ...(index && !others.length && { index: String(index) }), optional, at };
  };
  if (pattern) return pattern.elements.map((part) => named(part.propertyName ?? part.name, false, part));
  const access = node as ts.AccessExpression;
  const key = ts.isPropertyAccessExpression(access) ? access.name : stringKey(access.argumentExpression);
  return [named(key, all.optional && ts.isOptionalChain(node), node)];
}
const stringKey = (key: ts.Expression) => (ts.isStringLiteralLike(key) ? key : undefined);

const partOfText = (loc: Location): Expr => {
  const [text, result] = ['text', 'result'].map((name): Expr => ({ kind: 'var', name, loc }));
  return { kind: 'string', method: 'includes', args: [text!, result!], loc };
};

const notEmpty = (loc: Location): Expr => {
  const [left, right] = ['text', 'result'].map((name): Expr => {
    const value: Expr = { kind: 'var', name, loc };
    return {
      kind: 'binary',
      op: name === 'text' ? '===' : '!==',
      left: value,
      right: { kind: 'literal', value: '', loc },
      loc,
    };
  });
  return { kind: 'binary', op: '||', left: left!, right: right!, loc };
};

const notPattern = 'The pattern may not be a RegExp here';

/** `body` after the value of a pattern, which has to be a RegExp. */
export const withPattern = (lowering: Lowering, value: Expr, loc: Location, body: Expr): Expr => {
  const name = lowering.freshCallbackBinding();
  const expr = predicate('RegExp', { kind: 'var', name, loc }, 'unknown')!;
  return { kind: 'binding', name, value, check: { expr, message: notPattern }, body, loc };
};

const replaced = 'Replacement returns a string or throws. Removing matches cannot increase the length.';
/** What a report says is assumed of each value that `someValue` makes. */
const assumed = {
  RegExp: 'A regular expression literal or successful construction produces a RegExp.',
  'RegExp.test': 'Testing a pattern returns a boolean or throws.',
  'RegExp.exec': 'A successful match is an object.',
  'String.match': 'A match and each defined capture are substrings of the input. Matching can fail or throw.',
  'String.search': 'A search returns -1 or an index in the input, or throws.',
  'String.replace': replaced,
  'String.replaceAll': replaced,
  String: 'Conversion of a function returns a string or throws.',
  Error: 'Construction produces an Error with the given message.',
};

/** A new value of a sort at each evaluation, of which only `ensures` is known. It is about `result` and the strings `text`, … */
export const someValue = (
  name: keyof typeof assumed,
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
    declaration: { ...loc, name, declaration: assumed[name] },
    calculated: true,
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
  const [given] = others;
  const replacement = given && (constantResult(given) ?? given);
  const test = method === 'test';
  if (!runs(lowering, mode) && ts.isNewExpression(unwrap(pattern))) return;
  if (!plain || others.length !== (test || method === 'search' ? 0 : 1)) return fail(node, patternUse);
  if (!runs(lowering, mode))
    return fail(node, 'A pattern of the type RegExp can only be used in code that runs, outside callbacks');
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
      someValue(method === 'replace' ? 'String.replace' : 'String.replaceAll', 'string', loc, {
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
  if (
    lowering.nullable &&
    ts.isElementAccessExpression(node) &&
    node.questionDotToken &&
    ts.isNumericLiteral(node.argumentExpression) &&
    node.argumentExpression.text === '0'
  ) {
    const call = unwrap(node.expression);
    if (
      ts.isCallExpression(call) &&
      ts.isPropertyAccessExpression(call.expression) &&
      call.expression.name.text === 'exec' &&
      ts.isRegularExpressionLiteral(call.expression.expression)
    ) {
      const known = matchCall(lowering, call);
      if (known && !known.stateful) {
        const loc = location(node);
        const regex = parsed(known.regex, call);
        const sort = nullable('string', { null: false, undefined: true });
        const input = lowering.expected(known.text, scope, mode, 'string');
        return once(lowering, { sort: 'string', expr: input }, ({ expr }) => {
          const test: Expr = { kind: 'string', method: 'test', regex, args: [expr], loc };
          const part = someValue('String.match', 'string', loc, { args: [expr], ensures: [partOfText(loc)] });
          const yes = convert({ sort: 'string', expr: part }, sort, node);
          const no = convert(nothing(undefined, loc), sort, node);
          return { sort, expr: { kind: 'conditional', test, yes, else: no, loc } };
        });
      }
    }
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
  const isNull = (side: ts.Expression) => unwrap(side).kind === ts.SyntaxKind.NullKeyword;
  /** The match in `m.groups` of a pattern with named groups, where `m.groups` is undefined only without a match. */
  const groupsMatch = (given: ts.Expression) => {
    const all = groupsAccess(given);
    const match = all && matchOf(all.of);
    if (!match) return;
    if (!match.groups?.names.size) return fail(given, 'The groups of this match have no names, so read them by number');
    return { ...match, optional: all.optional };
  };
  const hasGroups = (match: NonNullable<ReturnType<typeof groupsMatch>>): Expr =>
    match.optional
      ? found(match)
      : checked(
          lowering.freshCallbackBinding(),
          { kind: 'literal', value: true, loc },
          found(match),
          'There may be no match here, so there are no groups',
          loc,
        );
  if (ts.isBinaryExpression(node)) {
    const guarded = unwrap(node.left);
    if (
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
      ts.isBinaryExpression(guarded) &&
      guarded.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      const matched = matchOf(guarded.left);
      if (matched) {
        const part = lowering.expression(guarded.right, scope, mode);
        if (part.sort !== 'string') return fail(guarded.right, 'Expected text after the match test');
        const fallback = lowering.expected(node.right, scope, mode, 'string');
        const selected = once(lowering, part, (value) => ({
          sort: 'string',
          expr: {
            kind: 'conditional',
            test: truth(value, guarded.right, fail),
            yes: value.expr,
            else: fallback,
            loc,
          },
        }));
        return {
          sort: 'string',
          expr: { kind: 'conditional', test: found(matched), yes: selected.expr, else: fallback, loc },
        };
      }
    }
    const [, sign, strict] = /^([!=])=(=?)$/.exec(node.operatorToken.getText()) ?? [];
    const { left, right } = node;
    const missing = (side: ts.Expression) => (!strict && isNull(side)) || isUndefined(lowering, side, scope);
    const named = sign && (missing(right) ? groupsMatch(left) : missing(left) ? groupsMatch(right) : undefined);
    if (named) {
      const operand = hasGroups(named);
      return { sort: 'boolean', expr: sign === '!' ? operand : { kind: 'unary', op: '!', operand, loc } };
    }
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
  const all = groupsMatch(node);
  if (all)
    return condition
      ? { sort: 'boolean', expr: hasGroups(all) }
      : fail(node, 'Read a group by its name, as in m.groups.year, or use m?.groups only as a condition');
  const [read] = groupReads(node, undefined);
  const match = matchOf(read?.of ?? node.expression);
  if (!match) return;
  return elementOf(lowering, match, groupReads(node, match.groups)[0], node);
}

/** An element of a match under the name of its text: the match itself, which is there, or a group, which may not be. */
function elementOf(
  lowering: Lowering,
  { name, places, groups }: NonNullable<ReturnType<Lowering['firstMatches']['get']>>,
  read: GroupRead | undefined,
  node: ts.Expression | ts.BindingElement,
): Typed {
  if (!read) return fail(node, firstReads);
  const { index, optional } = read;
  if (index === undefined) return fail(node, 'Read a group by a name that one group of the pattern has');
  const loc = location(node);
  const place = places[Number(index)];
  const variable = (suffix: string): Expr => ({ kind: 'var', name: name + suffix + index, loc });
  const found: Expr = { kind: 'var', name: name + '#found', loc };
  if (!place && index !== '0' && !groups?.certain.has(Number(index))) {
    const there: Expr = { kind: 'binary', op: '&&', left: found, right: variable('#there'), loc };
    const sort = nullable('string', { null: false, undefined: true });
    const yes = convert({ sort: 'string', expr: variable('#part') }, sort, node);
    const none = convert(nothing(undefined, loc), sort, node);
    const expr: Expr = { kind: 'conditional', test: there, yes, else: none, loc };
    const message = 'There may be no match here, so there is no group to read';
    const value = {
      sort,
      expr: optional ? expr : checked(lowering.freshCallbackBinding(), expr, found, message, loc),
    };
    // TypeScript gives capture groups the type string even for nonparticipating groups.
    // Check the receiver on this path, keeping the optional value in tests of the group.
    const { parent } = node;
    return ts.isElementAccessExpression(parent) && parent.expression === node && !parent.questionDotToken
      ? narrowTo(value, 'string', 'This group may be undefined')
      : value;
  }
  const text = place ? textAt({ kind: 'var', name, loc }, place) : variable('#part');
  if (!optional || !lowering.nullable) {
    const message = 'There may be no match here, so there is no text to read';
    return { sort: 'string', expr: checked(lowering.freshCallbackBinding(), text, found, message, loc) };
  }
  const sort = nullable('string', { null: false, undefined: true });
  const yes = convert({ sort: 'string', expr: text }, sort, node);
  const no = convert(nothing(undefined, loc), sort, node);
  return { sort, expr: { kind: 'conditional', test: found, yes, else: no, loc } };
}

/** `const { year } = m.groups` and `const [, year] = m`. */
function groupsPattern(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  if (ts.isIdentifier(d.name) || !lowering.firstMatches.size) return;
  const of = groupReads(d, undefined)[0]?.of;
  const symbol = of && ts.isIdentifier(of) ? lowering.checker.getSymbolAtLocation(of) : undefined;
  const match = symbol && lowering.firstMatches.get(symbol);
  return match && scope.has(match.name) ? groupNames(lowering, d, match, scope) : undefined;
}

/** The names in a pattern for a match. Each is a read of one element, and a group can be undefined. */
function groupNames(
  lowering: Lowering,
  d: ts.VariableDeclaration,
  match: NonNullable<ReturnType<Lowering['firstMatches']['get']>>,
  scope: Scope,
): Stmt[] {
  return groupReads(d, match.groups).map((read): Stmt => {
    const part = read.at as ts.BindingElement;
    if (part.dotDotDotToken || !ts.isIdentifier(part.name)) return fail(part, 'Give each group a name of its own');
    let { sort, expr } = elementOf(lowering, match, read, part);
    if (part.initializer) {
      const left = convert({ sort, expr }, nullable('string', { null: false, undefined: true }), part);
      const right = lowering.expected(part.initializer, scope, executable, 'string');
      expr = { kind: 'binary', op: '??', left, right, loc: location(part) };
      sort = 'string';
    } else if (!lowering.nullable && sort !== 'string')
      ({ sort, expr } = narrowTo({ sort, expr }, 'string', `${part.name.text} can be undefined`));
    const name = lowering.introduce(part.name, scope, true);
    scope.set(name, sort);
    const kind = d.parent.flags & ts.NodeFlags.Const ? 'const' : 'let';
    return { kind, name, expr, loc: location(part) };
  });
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
    // A literal is new in each call, so its search starts at 0 and gives the first match, also with the g flag.
    const symbol = checker.getSymbolAtLocation(receiver);
    const [local, ...others] = (symbol && lowering.patterns.get(symbol)?.literals) ?? [];
    const literal = regexOf(receiver, checker, constants) ?? (others.length ? undefined : local);
    const regex = call?.regex ?? (literal && withoutGlobal(literal));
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
  if (/g[a-z]*$/.test(known.regex))
    fail(node, 'With the g flag, match gives an array. Declare the result as string[] | null');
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
  return [saved, ...foundMatch(lowering, d, name, found, [], scope, nonempty, groupFacts(regex))];
}

/** The same pattern, if the engine knows exactly which texts it matches. */
function language(regex: string, node: ts.Node): string {
  try {
    parseRegex(regex);
    return regex;
  } catch (error) {
    return fail(node, (error as Error).message);
  }
}

/** The texts that `s.match(/a/g)` finds, which are none where its value is null. */
function globalTexts(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Expr | undefined {
  const call = matchCall(lowering, node);
  const flags = call && /[a-z]*$/.exec(call.regex)![0];
  if (!flags?.includes('g')) return;
  const regex = call!.regex.slice(0, -flags.length) + flags.replace('g', '');
  language(regex, node);
  const operand = lowering.expected(call!.text, scope, mode, 'string');
  return { kind: 'matches', operand, regex, loc: location(node) };
}

/** `(s.match(/a/g) ?? []).length` or `s.match(/a/g)?.length ?? 0` where the array has no name, as in a contract. */
function globalCount(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const isLength = (e: ts.Expression): e is ts.PropertyAccessExpression =>
    ts.isPropertyAccessExpression(e) && e.name.text === 'length';
  const orElse = (e: ts.Expression, other: (right: ts.Expression) => boolean) =>
    ts.isBinaryExpression(e) && /^(?:\?\?|\|\|)$/.test(e.operatorToken.getText()) && other(unwrap(e.right))
      ? unwrap(e.left)
      : undefined;
  let call: ts.Expression | undefined;
  if (isLength(node))
    call = orElse(unwrap(node.expression), (right) => ts.isArrayLiteralExpression(right) && !right.elements.length);
  else {
    const length = orElse(node, (right) => ts.isNumericLiteral(right) && right.text === '0');
    if (length && isLength(length) && length.questionDotToken) call = unwrap(length.expression);
  }
  if (!call || lowering.parts.has(call)) return;
  const array = globalTexts(lowering, call, scope, mode);
  return array && { sort: 'number', expr: { kind: 'count', array, loc: location(node) } };
}

/**
 * The array of the texts that `s.match(/a/g)` finds, under a name, or null without a match. Undefined for another
 * expression.
 */
export function globalMatch(lowering: Lowering, node: ts.Expression, name: string, scope: Scope): Stmt[] | undefined {
  const texts = runs(lowering, executable) && globalTexts(lowering, node, scope, executable);
  if (!texts) return;
  const loc = location(node);
  const sort: Nullable = nullable('boolean', { null: true, undefined: false }) as Nullable;
  const [yes, none] = [true, null].map((value) =>
    convert({ sort: value ? 'boolean' : 'null', expr: { kind: 'literal', value, loc } }, sort, node),
  );
  const some: Expr = {
    kind: 'binary',
    op: '>',
    left: { kind: 'length', name, loc },
    right: { kind: 'literal', value: 0, loc },
    loc,
  };
  scope.set(name, 'string[]');
  lowering.newArrays.add(name);
  lowering.admit(name, sort, scope);
  return [
    { kind: 'const', name, expr: texts, loc },
    {
      kind: 'const',
      name: presenceOf(name),
      expr: { kind: 'conditional', test: some, yes: yes!, else: none!, loc },
      loc,
    },
  ];
}

/** All matches of `[...s.matchAll(/a/g)]` or `Array.from(s.matchAll(/a/g))`, for a copy that nothing maps. */
function copiedMatches({ checker }: Lowering, given: ts.Expression) {
  const node = unwrap(given);
  const [only, ...others] = ts.isArrayLiteralExpression(node)
    ? node.elements
    : isArrayFrom(node, checker)
      ? node.arguments
      : [];
  if (!only || others.length || (ts.isArrayLiteralExpression(node) && !ts.isSpreadElement(only))) return;
  const all = unwrap(ts.isSpreadElement(only) ? only.expression : only);
  return isMatchAll(all, checker) ? all : undefined;
}

/** The texts of all matches of `s.matchAll(/a/g)`, and the pattern without the g flag. */
function allMatches(lowering: Lowering, call: Parameters<typeof matchAllLiteral>[0], scope: Scope, mode: Mode) {
  const regex = language(matchAllLiteral(call, lowering.checker).regex, call);
  const operand = lowering.expected(call.expression.expression, scope, mode, 'string');
  return { regex, texts: { kind: 'matches', operand, regex, loc: location(call) } satisfies Expr };
}

/** The local with the texts of the matches that a `for...of` visits. Undefined for another iterable. */
export function visitedMatches(lowering: Lowering, source: ts.Expression, scope: Scope) {
  const node = unwrap(source);
  const symbol = ts.isIdentifier(node) && lowering.checker.getSymbolAtLocation(node);
  const list = symbol && lowering.matchLists.get(symbol);
  if (list && scope.has(list.name)) return { ...list, made: [] };
  const call = isMatchAll(node, lowering.checker) ? node : copiedMatches(lowering, node);
  if (!call) return;
  const { regex, texts } = allMatches(lowering, call, scope, executable);
  const name = '#all' + source.pos;
  scope.set(name, 'string[]');
  const made: Stmt[] = [{ kind: 'const', name, expr: texts, loc: location(source) }];
  return { name, regex, made };
}

const execForm =
  'A pattern with the g flag starts each exec where the last one ended. exec with one is supported only in while ((m = pattern.exec(s)) !== null), directly in the block that declares const pattern = /a+/g. The loop must be the only use of the pattern, and must not assign s';

/** Whether a node mentions an exec whose pattern is this constant. */
const isExec = (use: ts.Identifier) =>
  ts.isPropertyAccessExpression(use.parent) &&
  use.parent.expression === use &&
  use.parent.name.text === 'exec' &&
  ts.isCallExpression(use.parent.parent) &&
  use.parent.parent.expression === use.parent;

/** The names in the file that mean the same local, without its declaration. */
const usesOf = ({ checker }: Lowering, d: ts.VariableDeclaration & { name: ts.Identifier }) =>
  (namesOf(d.getSourceFile()).get(d.name.text) ?? []).filter(
    (use) => use !== d.name && valueSymbol(use, checker) === checker.getSymbolAtLocation(d.name),
  );

const localOf = ({ checker }: Lowering, node: ts.Node) => {
  const d = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node)?.valueDeclaration : undefined;
  return d && ts.isVariableDeclaration(d) && ts.isIdentifier(d.name)
    ? (d as ts.VariableDeclaration & { name: ts.Identifier })
    : undefined;
};

/** The parts of `while ((m = pattern.exec(s)) !== null)`, where `const pattern = /a+/g` is new in each run of the loop. */
function execLoop(lowering: Lowering, loop: ts.Node | undefined) {
  if (!loop || !ts.isWhileStatement(loop)) return;
  let test = unwrap(loop.expression);
  if (
    ts.isBinaryExpression(test) &&
    /^!==?$/.test(test.operatorToken.getText()) &&
    test.right.kind === ts.SyntaxKind.NullKeyword
  )
    test = unwrap(test.left);
  if (!ts.isBinaryExpression(test) || test.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
  const call = unwrap(test.right);
  if (!ts.isCallExpression(call) || ts.isOptionalChain(call) || !ts.isPropertyAccessExpression(call.expression)) return;
  const { expression: receiver, name } = call.expression;
  const pattern = localOf(lowering, receiver);
  const literal = pattern?.initializer && unwrap(pattern.initializer);
  if (!literal || !ts.isRegularExpressionLiteral(literal) || name.text !== 'exec') return;
  if (!/g[a-z]*$/.test(literal.text)) return;
  const [text, ...others] = call.arguments;
  const match = localOf(lowering, test.left);
  const own = ts.findAncestor(loop, ts.isFunctionLike);
  const inOwn = (node: ts.Node) => ts.findAncestor(node, ts.isFunctionLike) === own;
  if (
    !text ||
    others.length ||
    !match ||
    !inOwn(match) ||
    (pattern!.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
    pattern!.parent.parent.parent !== loop.parent ||
    usesOf(lowering, pattern!).length !== 1
  )
    return fail(loop.expression, execForm);
  // The matches are those of one text, so nothing can give its name another one during the loop.
  const source = unwrap(text);
  const inLoop = (node: ts.Node) => node.pos >= loop.pos && node.end <= loop.end;
  if (ts.isIdentifier(source)) {
    const { checker } = lowering;
    const symbol = valueSymbol(source, checker);
    const d = symbol?.valueDeclaration;
    const writes = (namesOf(loop.getSourceFile()).get(source.text) ?? []).filter(
      (use) => assigned(use) && valueSymbol(use, checker) === symbol,
    );
    if (!d || (writes.length && !inOwn(d)) || writes.some((use) => inLoop(use) || !inOwn(use)))
      return fail(text, execForm);
  } else if (!ts.isStringLiteralLike(source))
    return fail(text, 'Give the text of exec a name in a const before the loop');
  const regex = language(parsed(withoutGlobal(literal), literal), literal);
  if (hasEmptyMatch(regex))
    return fail(literal, 'This pattern can match the empty string, where exec gives the same match again without end');
  return { loop, pattern: pattern!, match, target: unwrap(test.left), text, regex, inOwn };
}

/** `const pattern = /a+/g` and `let match` for a loop that runs exec, which has them. They are no locals of their own. */
function execLocal(lowering: Lowering, d: ts.VariableDeclaration): boolean {
  if (!ts.isIdentifier(d.name) || !ts.isVariableStatement(d.parent.parent)) return false;
  const given = d as ts.VariableDeclaration & { name: ts.Identifier };
  const value = d.initializer && unwrap(d.initializer);
  const loopOf = (use: ts.Node) => execLoop(lowering, ts.findAncestor(use, ts.isWhileStatement));
  if (value && ts.isRegularExpressionLiteral(value)) {
    if (!/g[a-z]*$/.test(value.text)) return false;
    const use = usesOf(lowering, given).find(isExec);
    return !!use && (loopOf(use)?.pattern === d || fail(use.parent, execForm));
  }
  if (value && value.kind !== ts.SyntaxKind.NullKeyword) return false;
  const uses = usesOf(lowering, given);
  const loops = uses.flatMap((use) => {
    const found = assigned(use) ? loopOf(use) : undefined;
    return found && found.target === use ? [found] : [];
  });
  if (!loops.length) return false;
  for (const use of uses) {
    const inBody = ({ loop, inOwn }: (typeof loops)[number]) =>
      use.pos >= loop.statement.pos && use.end <= loop.statement.end && inOwn(use) && !assigned(use);
    if (!loops.some((loop) => loop.target === use || inBody(loop)))
      fail(use, `Use ${use.text} only in the body of the loop that sets it with exec, and not in a nested function`);
  }
  return true;
}

/** The matches that `while ((m = pattern.exec(s)) !== null)` visits. */
export function executedMatches(lowering: Lowering, node: ts.WhileStatement, scope: Scope) {
  const found = execLoop(lowering, node);
  if (!found) return;
  const loc = location(node.expression);
  const { match, text, regex } = found;
  const operand = lowering.expected(text, scope, executable, 'string');
  const name = '#all' + node.pos;
  scope.set(name, 'string[]');
  const made: Stmt[] = [{ kind: 'const', name, expr: { kind: 'matches', operand, regex, loc }, loc }];
  return { name, regex, made, match };
}

/** The match with the text at `index` in `texts`, which is `d` in the body of a loop. */
export function visitedMatch(
  lowering: Lowering,
  d: ts.VariableDeclaration,
  { name: texts, regex }: { name: string; regex: string },
  index: Extract<Expr, { kind: 'var' }>,
  scope: Scope,
): Stmt[] {
  const loc = location(d);
  // Two loops, one in the other, can visit the same list.
  const name = '#exec' + index.name;
  const nonempty = new Set<number>();
  // The text of the match is its element 0.
  const places = [{ from: 0 }, ...(groupPlaces(regex, nonempty, true)?.slice(1) ?? [])];
  const groups = groupFacts(regex);
  const found: Expr = { kind: 'literal', value: true, loc };
  return [
    { kind: 'const', name, expr: { kind: 'index', name: texts, index, loc }, loc },
    ...foundMatch(lowering, d, name, found, places, scope, nonempty, groups, true),
    ...(ts.isIdentifier(d.name) ? [] : groupNames(lowering, d, { name, places, groups }, scope)),
  ];
}

/** `all.length` and `all[i][0]` for the matches in `const all = [...s.matchAll(/a/g)]`. */
function matchListRead(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const loc = location(node);
  const listOf = (given: ts.Expression) => {
    const of = unwrap(given);
    const symbol = ts.isIdentifier(of) && of.pos >= 0 ? lowering.checker.getSymbolAtLocation(of) : undefined;
    const list = symbol && lowering.matchLists.get(symbol);
    return list && scope.has(list.name) ? list : undefined;
  };
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'length' && !node.questionDotToken) {
    const list = listOf(node.expression);
    if (list) return { sort: 'number', expr: { kind: 'length', name: list.name, loc } };
    const call = copiedMatches(lowering, node.expression);
    if (call)
      return { sort: 'number', expr: { kind: 'count', array: allMatches(lowering, call, scope, mode).texts, loc } };
  }
  const [read] = ts.isElementAccessExpression(node) ? groupReads(node, undefined) : [];
  const item = read?.of;
  const list = item && ts.isElementAccessExpression(item) && !item.questionDotToken && listOf(item.expression);
  if (list && !read!.optional) {
    const places = [{ from: 0 }, ...(groupPlaces(list.regex, undefined, true)?.slice(1) ?? [])];
    const place = places[Number(read!.index)];
    if (!place) return fail(node, 'The place of this group is unknown. Read it in a loop over the matches');
    const index = lowering.expected(item.argumentExpression, scope, mode, 'number');
    return { sort: 'string', expr: textAt({ kind: 'index', name: list.name, index, loc }, place) };
  }
  return listOf(node) ? fail(node, listForm(node.getText())) : undefined;
}
const listForm = (name: string) =>
  `Use the matches in ${name} only in for (const m of ${name}), as ${name}.length, or as ${name}[i][0]`;

/** `const it = s.matchAll(/a+/g)`, and `const m = it.next()`, whose call `matchReads` has lowered. */
export function matchLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const { checker, matches, iterators } = lowering;
  const value = d.initializer && unwrap(d.initializer);
  if (execLocal(lowering, d)) return [];
  if (!value) return;
  const first = firstMatch(lowering, d, value, scope) ?? groupsPattern(lowering, d, scope);
  if (first) return first;
  const isConst = (d.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
  if (isConst && ts.isIdentifier(d.name)) {
    const name = '#global' + d.pos;
    const all = globalMatch(lowering, value, name, scope);
    if (all) {
      const loc = location(d);
      const own = lowering.introduce(d.name, scope, true);
      scope.set(own, 'string[]');
      lowering.newArrays.add(own);
      lowering.admit(own, lowering.optionalArrays.get(name) as Nullable, scope);
      return [
        ...all,
        { kind: 'const', name: own, expr: { kind: 'array', name, loc }, loc },
        { kind: 'const', name: presenceOf(own), expr: { kind: 'var', name: presenceOf(name), loc }, loc },
      ];
    }
  }
  const copied = isConst && ts.isIdentifier(d.name) && copiedMatches(lowering, value);
  if (copied) {
    const { regex, texts } = allMatches(lowering, copied, scope, executable);
    const name = '#all' + d.pos;
    scope.set(name, 'string[]');
    lowering.matchLists.set(checker.getSymbolAtLocation(d.name)!, { name, regex });
    return [{ kind: 'const', name, expr: texts, loc: location(d) }];
  }
  const known = ts.isIdentifier(d.name) && matchCall(lowering, value);
  if (known) checkArrayBinding(d);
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
    return [
      { kind: 'const', name, expr, loc },
      ...foundMatch(lowering, d, name, found, places, scope, nonempty, groupFacts(regex)),
    ];
  }
  const found = matches.get(value);
  if (found !== undefined) {
    if (!isConst || !ts.isIdentifier(d.name))
      return fail(d, 'Name the result of next() in a const, as in const m = it.next()');
    matches.set(checker.getSymbolAtLocation(d.name)!, found);
    return [];
  }
  const sourceArray =
    ts.isCallExpression(value) && !ts.isOptionalChain(value) && !value.arguments.length
      ? arrayIterator(value.expression, checker)
      : undefined;
  const match = isMatchAll(value, checker) ? value : undefined;
  if (!match && !sourceArray) return;
  const form = sourceArray
    ? 'Name an array iterator in a const of its own, as in const it = xs[Symbol.iterator]()'
    : createForm;
  const { fn } = lowering;
  if (
    !isConst ||
    !ts.isIdentifier(d.name) ||
    (d.parent as ts.VariableDeclarationList).declarations.length !== 1 ||
    fn.spec ||
    fn.lemma
  )
    return fail(d, form);
  if (!ts.isVariableStatement(d.parent.parent) || ts.isOptionalChain(value)) return fail(d, form);
  const regex = match && matchAllPattern(match, checker);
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
  if (sourceArray) {
    const array = lowering.irName(sourceArray);
    if (!isArray(scope.get(array)) || lowering.missing(sourceArray))
      fail(sourceArray, 'Expected a dense array parameter with the standard iterator');
    const name = '#remaining' + d.pos;
    scope.set(name, 'number');
    iterators.set(symbol, { name });
    return [{ loc, kind: 'let', name, expr: { kind: 'length', name: array, loc } }];
  }
  const name = '#matches' + d.pos;
  const { expression: source } = match!.expression;
  const expr = lowering.expected(source, scope, executable, 'string');
  scope.set(name, 'string');
  iterators.set(symbol, { name, regex });
  return [{ loc, kind: 'let', name, expr }];
}

/** Lower each `it.next()` in a statement before it. They run in the order of the source, and nothing else sees them. */
export function matchReads(lowering: Lowering, node: ts.Statement, scope: Scope): Stmt[] {
  const { checker, matches, iterators } = lowering;
  if (!iterators.size) return [];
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
    const iterator = iterators.get(checker.getSymbolAtLocation(receiver)!);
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
    if (regex === undefined) {
      const read = call.parent;
      if (!ts.isPropertyAccessExpression(read) || read.name.text !== 'done' || ts.isOptionalChain(read))
        fail(call, 'Read an array iterator as it.next().done');
      const zero: Expr = { kind: 'literal', value: 0, loc };
      const one: Expr = { kind: 'literal', value: 1, loc };
      const done = '#done' + call.pos;
      const test: Expr = { kind: 'var', name: done, loc };
      const advance: Expr = { kind: 'binary', op: '-', left: rest, right: one, loc };
      made.push(
        { kind: 'const', name: done, expr: { kind: 'binary', op: '===', left: rest, right: zero, loc }, loc },
        { kind: 'assign', name, expr: { kind: 'conditional', test, yes: zero, else: advance, loc }, loc },
      );
      lowering.updates.set(read, { sort: 'boolean', expr: test });
      return;
    }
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
  const first =
    firstRead(lowering, node, scope, mode, condition) ??
    matchListRead(lowering, node, scope, mode) ??
    globalCount(lowering, node, scope, mode);
  if (first) return first;
  const { checker, matches, iterators } = lowering;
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
    return iterator && iterators.has(iterator) ? fail(of, nextForm) : undefined;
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
