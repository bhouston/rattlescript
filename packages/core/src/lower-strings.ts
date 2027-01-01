import { checkArrayBinding } from './var-scope.js';
import { onlyTested, unwrap } from './constant-tables.js';
import { builtIn } from './extensions.js';
import ts from 'typescript';
import {
  isArray,
  nullable,
  normalForms,
  numberFormats,
  sortParts,
  type ArraySort,
  type Expr,
  type Sort,
  type Stmt,
  type StringMethod,
  capturePattern,
  codePoint,
  type Groups,
  groupPlaces,
  fixedReplacement,
  groupFacts,
  hasGroups,
  replacementPattern,
  startAlternative,
  type Place,
  countDelimiter,
  endAlternatives,
  exactMatch,
  fixedText,
  literalParts,
  parseMatch,
  parseSeparator,
  matchBounds,
  type Match,
  maxRepeat,
  templateParts,
  overlaps,
} from '@verifyscript/ir';
import type { Scope } from './loop-inference.js';
import { convert, executable, narrowTo, nothing, once, type Lowering, type Mode } from './lowering.js';
import { givesFunction } from './inner-functions.js';
import { optionalPath } from './lower-records.js';
import { tableRead } from './lower-tables.js';
import { constantTable, constantText, namedConstant, regexOf, valueSymbol } from './module-scope.js';
import { isAccess } from './module-writes.js';
import { namesOf } from './scopes.js';
import { numeric, toText, untested, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

// Supported String.prototype methods and the sorts of their arguments. The
// trailing argument of the two-argument search and slice methods is optional.
const stringMethods: Partial<Record<StringMethod, { args: Sort[]; required: number; result: Sort }>> = {
  charAt: { args: ['number'], required: 1, result: 'string' },
  charCodeAt: { args: ['number'], required: 1, result: 'number' },
  indexOf: { args: ['string', 'number'], required: 1, result: 'number' },
  lastIndexOf: { args: ['string', 'number'], required: 1, result: 'number' },
  includes: { args: ['string', 'number'], required: 1, result: 'boolean' },
  startsWith: { args: ['string', 'number'], required: 1, result: 'boolean' },
  endsWith: { args: ['string', 'number'], required: 1, result: 'boolean' },
  slice: { args: ['number', 'number'], required: 1, result: 'string' },
  substr: { args: ['number', 'number'], required: 1, result: 'string' },
  substring: { args: ['number', 'number'], required: 1, result: 'string' },
  replace: { args: ['string', 'string'], required: 2, result: 'string' },
  replaceAll: { args: ['string', 'string'], required: 2, result: 'string' },
  repeat: { args: ['number'], required: 1, result: 'string' },
  padStart: { args: ['number', 'string'], required: 1, result: 'string' },
  padEnd: { args: ['number', 'string'], required: 1, result: 'string' },
  trim: { args: [], required: 0, result: 'string' },
  trimStart: { args: [], required: 0, result: 'string' },
  trimEnd: { args: [], required: 0, result: 'string' },
  toLowerCase: { args: [], required: 0, result: 'string' },
  toUpperCase: { args: [], required: 0, result: 'string' },
  normalize: { args: ['string'], required: 0, result: 'string' },
};

/** The value of a string literal in the source, or of a constant whose text is known. Both lower to a literal. */
const written = ({ checker, constants }: Lowering, node: ts.Expression | undefined) =>
  node && (ts.isStringLiteralLike(unwrap(node)) || namedConstant(unwrap(node), checker, constants))
    ? constantText(node, checker, constants)
    : undefined;

/** Whether an expression is a `new RegExp` whose arguments are constants. */
export const constantRegExp = (lowering: Lowering, node: ts.Expression) =>
  ts.isNewExpression(node) &&
  !!node.arguments?.every((arg) => constantText(arg, lowering.checker, lowering.constants) !== undefined);

// A read of one part of `s.split(',')` is a read of the string. Each part before it costs a search. Only another use of
// the array needs all parts, of which less is known.
const maxPart = 8;
const separatorForm =
  'split needs a string or a regular expression as the separator, and at most an integer as the limit. A regular expression is a literal in the call or a constant';
const splitForm = `The array of a split without a name supports [index], .length, .at(index), .pop(), .shift(), join and the searches of an array. The index of .at(index) is a literal from 0 to ${maxPart}, or -1. For another use, give it a name, as in const parts = s.split(',')`;
const splitInCallback =
  'Inside a callback or a quantifier, only a part at a literal index can be read from a split, with a string as the separator and without a limit';
const namedForm = `The index of .at(index) is a literal from 0 to ${maxPart}, or -1. For another one, test the length and use parts[index]`;

/** Whether a call is `s.split(...)` on a string. */
const isSplit = (node: ts.Expression, checker: ts.TypeChecker): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === 'split' &&
  stringType(checker.getTypeAtLocation(node.expression.expression));

/** Searching the parts of a string for a member of a fixed Set is a
 * regular language. Preserve both boundaries, including at either end. */
export function foundPart(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (
    !ts.isCallExpression(node) ||
    ts.isOptionalChain(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.name.text !== 'find' ||
    node.arguments.length !== 1
  )
    return;
  const split = node.expression.expression;
  const { checker } = lowering;
  if (!isSplit(split, checker) || !ts.isPropertyAccessExpression(split.expression) || split.arguments.length !== 1)
    return;
  const delimiter = split.arguments[0]!;
  if (!ts.isStringLiteralLike(delimiter) || !/^[.,:; -]$/.test(delimiter.text)) return;
  const fn = node.arguments[0]!;
  if (!ts.isArrowFunction(fn) || fn.modifiers?.length || fn.parameters.length !== 1) return;
  const parameter = fn.parameters[0]!;
  const call = fn.body;
  if (
    !ts.isIdentifier(parameter.name) ||
    parameter.dotDotDotToken ||
    parameter.initializer ||
    !ts.isCallExpression(call) ||
    ts.isOptionalChain(call) ||
    !ts.isPropertyAccessExpression(call.expression) ||
    call.expression.name.text !== 'has' ||
    call.arguments.length !== 1 ||
    !ts.isIdentifier(call.arguments[0]!) ||
    checker.getSymbolAtLocation(call.arguments[0]) !== checker.getSymbolAtLocation(parameter.name)
  )
    return;
  const id = call.expression.expression;
  if (!ts.isIdentifier(id) || scope.get(lowering.nameOf(id)) !== 'Set<string>') return;
  const symbol = checker.getSymbolAtLocation(id);
  const d = symbol?.valueDeclaration;
  if (
    !d ||
    !ts.isVariableDeclaration(d) ||
    !(d.parent.flags & ts.NodeFlags.Const) ||
    !d.initializer ||
    !ts.isNewExpression(d.initializer) ||
    d.initializer.arguments?.length !== 1 ||
    !lowering.collections.has(lowering.nameOf(id))
  )
    return;
  // Refuse any other use that could change the contents or expose the Set.
  if (
    namesOf(id.getSourceFile())
      .get(id.text)!
      .some((use) => use !== id && use !== d.name && valueSymbol(use, checker) === symbol)
  )
    return;
  const list = d.initializer.arguments[0]!;
  if (!ts.isArrayLiteralExpression(list) || !list.elements.length) return;
  const words: string[] = [];
  for (const item of list.elements) {
    if (!ts.isStringLiteralLike(item) || !/^[a-zA-Z0-9_-]+$/.test(item.text) || item.text.includes(delimiter.text))
      return;
    words.push(item.text);
  }
  const sep = delimiter.text === '.' ? '\\.' : delimiter.text;
  const regex = parsed(`/(^|${sep})(${words.join('|')})(${sep}|$)/`, node);
  const args = [lowering.expected(split.expression.expression, scope, mode, 'string')];
  return { sort: 'boolean', expr: { kind: 'string', loc: location(node), method: 'test', regex, args } };
}

/** A string literal, or a regular expression whose first match can be told exactly. */
type Pattern = { text: string; regex?: string; match?: Match };

/** The g flag changes which matches a method uses, not what matches. */
export const withoutGlobal = ({ text: literal }: ts.RegularExpressionLiteral) => literal.replace(/g(?=[a-z]*$)/, '');

/** The pattern of a split or a replacement. One that matches a single text is that text. */
export function patternOf(
  lowering: Lowering,
  node: ts.Expression | undefined,
  global: boolean,
  replaces?: 'captures ignored' | 'captures',
): Pattern | undefined {
  const literal = node && regexOf(node, lowering.checker, lowering.constants);
  if (!node || !literal) {
    const value = written(lowering, node);
    return value === undefined ? undefined : { text: value };
  }
  const original = global ? withoutGlobal(literal) : literal.text;
  try {
    const regex =
      replaces === 'captures ignored' || (replaces && !original.includes('('))
        ? replacementPattern(original)
        : original;
    // Refuse what no use of a pattern takes. Less is known of the result than for a match that is exact.
    if (replaces) matchBounds(regex);
    else parseSeparator(regex);
    const match = exactMatch(regex);
    // A `$1` stands for a group only with a regular expression.
    const value = match && !(replaces === 'captures' && hasGroups(regex)) ? fixedText(match) : undefined;
    return value === undefined ? { text: regex, regex, match } : { text: value };
  } catch (error) {
    return fail(node, (error as Error).message);
  }
}

/** `s.slice(from, to)` for the place of a match or a group in the input `s`. */
export function textAt(source: Expr, { from, to }: Place): Expr {
  const { loc } = source;
  if (from === 0 && to === undefined) return source;
  const args: Expr[] = [source, { kind: 'literal', value: from, loc }];
  if (to !== undefined) args.push({ kind: 'literal', value: to, loc });
  return { kind: 'string', method: 'slice', args, loc };
}

/** The parts of a replacement text such as `<$1>`, or undefined for a `$` that stands for an unknown text. */
function expanded(text: string, source: Expr, places: (Place | undefined)[], { names }: Groups): Expr[] | undefined {
  const parts: Expr[] = [];
  for (const part of templateParts(text, places.length - 1, names) ?? [undefined]) {
    const place = typeof part === 'number' ? places[part] : undefined;
    if (typeof part !== 'string' && !place) return;
    parts.push(place ? textAt(source, place) : { kind: 'literal', value: part as string, loc: source.loc });
  }
  return parts;
}

/**
 * `source.replace(regex, value)` for a pattern whose matches all have the same place, as in `/^"(.+)"$/`, or that has
 * alternatives of which only the last can start later than the input, or for each match of one like `/^\s+|\s+$/`. `text`
 * is the value if it is a constant. Undefined if the general form, or its message, applies.
 */
function replaceFirst(
  regex: string,
  source: Expr,
  value: Expr,
  text: string | undefined,
  global: boolean,
): Expr | undefined {
  const { loc } = source;
  const plain = text !== undefined && !text.includes('$');
  const exact = exactMatch(plain ? replacementPattern(regex) : regex);
  const test = (pattern: string): Expr => ({ kind: 'string', method: 'test', regex: pattern, args: [source], loc });
  const ends = global && plain ? endAlternatives(regex) : undefined;
  if (ends) {
    const { whole } = ends;
    const [first, last] = [ends.first, ends.last].map(replacementPattern) as [string, string];
    if (!exactMatch(first) || !exactMatch(last)) return;
    const change = (of: Expr, pattern: string, by: Expr): Expr => {
      const args: Expr[] = [of, { kind: 'literal', value: pattern, loc }, by];
      return { kind: 'string', method: 'replace', args, regex: pattern, loc };
    };
    const none: Expr = { kind: 'literal', value: '', loc };
    const rest = change(change(source, first, none), last, value);
    const both: Expr = text
      ? {
          kind: 'conditional',
          test: test(first),
          yes: { kind: 'binary', op: '+', left: value, right: rest, loc },
          else: change(source, last, value),
          loc,
        }
      : rest;
    return whole ? { kind: 'conditional', test: test(whole), yes: value, else: both, loc } : both;
  }
  const places = text !== undefined && !(plain && exact) ? groupPlaces(regex) : undefined;
  const whole = places?.[0];
  const parts = whole && expanded(text!, source, places!, groupFacts(regex));
  if (parts) {
    if (whole.from) parts.unshift(textAt(source, { from: 0, to: whole.from }));
    if (whole.to !== undefined) parts.push(textAt(source, { from: whole.to }));
    const none: Expr = { kind: 'literal', value: '', loc };
    const yes = parts.reduce((left, right): Expr => ({ kind: 'binary', op: '+', left, right, loc }), none);
    return { kind: 'conditional', test: test(regex), yes, else: source, loc };
  }
  // The number of a group in an alternative is another one in the whole pattern.
  const alternatives = exact || global || /\$\d/.test(text ?? '') ? undefined : startAlternative(regex);
  if (!alternatives) return;
  const [yes, no] = alternatives.map((pattern) => {
    const found = replaceFirst(pattern, source, value, text, false);
    if (found) return found;
    const own = plain ? replacementPattern(pattern) : pattern;
    const match = exactMatch(own);
    if (!match) return;
    const fixed = fixedText(match);
    const args: Expr[] = [source, { kind: 'literal', value: fixed ?? own, loc }, value];
    return { kind: 'string', method: 'replace', args, ...(fixed === undefined && { regex: own }), loc } as const;
  });
  return yes && no && { kind: 'conditional', test: test(alternatives[0]), yes, else: no, loc };
}

/** The separator of a supported split, or undefined for a string that is not a constant. */
function separatorOf(lowering: Lowering, node: ts.CallExpression): Pattern | undefined {
  const [separator, , extra] = node.arguments;
  if (ts.isOptionalChain(node) || node.typeArguments || !separator || extra || node.arguments.some(ts.isSpreadElement))
    return fail(node, separatorForm);
  const pattern = patternOf(lowering, separator, true);
  if (!pattern && !stringType(lowering.checker.getTypeAtLocation(separator))) fail(node, separatorForm);
  return pattern;
}

/**
 * The separator of a split whose parts at a literal index are reads of its string. Undefined for one that only its array
 * describes: with a limit, or with a separator whose text or match is unknown.
 */
function directSeparator(lowering: Lowering, node: ts.CallExpression): Pattern | undefined {
  const pattern = separatorOf(lowering, node);
  if (node.arguments.length > 1 || !pattern) return;
  return !pattern.regex || pattern.match || parseSeparator(pattern.regex).loose?.texts ? pattern : undefined;
}

/** The split that a const local holds, whose string is in a local of its own. One that `shift` changes has only the array. */
function splitOfLocal({ checker, shifted }: Lowering, node: ts.Expression): ts.CallExpression | undefined {
  const symbol = ts.isIdentifier(node) && checker.getSymbolAtLocation(node);
  return symbol && shifted.has(symbol) ? undefined : splitOf(checker, node);
}

function splitOf(checker: ts.TypeChecker, node: ts.Expression): ts.CallExpression | undefined {
  const d = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (!d || !ts.isVariableDeclaration(d) || !d.initializer) return;
  const value = unwrap(d.initializer);
  return isSplit(value, checker) ? value : undefined;
}
const splitSource = (name: string) => name + '#split';

/** `const parts = s.split(',')`. The local keeps the string for reads of one part, and the array if another use needs it. */
export function splitLocal(
  lowering: Lowering,
  d: ts.VariableDeclaration,
  name: string,
  scope: Scope,
): Stmt[] | undefined {
  const split = splitOf(lowering.checker, d.name as ts.Identifier);
  if (!split) return;
  checkArrayBinding(d);
  const { expression: source } = split.expression as ts.PropertyAccessExpression;
  const expr = lowering.expected(source, scope, executable, 'string');
  const loc = location(d);
  const symbol = lowering.checker.getSymbolAtLocation(d.name);
  if (symbol && lowering.shifted.has(symbol)) {
    const parts = partsOf(lowering, split, expr, scope, executable);
    const first = '#parts' + d.pos;
    scope.set(name, parts.sort);
    lowering.mutable.add(name);
    return [
      { loc, kind: 'const', name: first, expr: parts.expr },
      { loc, kind: 'let', name, expr: { kind: 'array', name: first, loc } },
    ];
  }
  if (!directSeparator(lowering, split)) {
    const parts = partsOf(lowering, split, expr, scope, executable);
    scope.set(name, parts.sort);
    return [{ loc, kind: 'const', name, expr: parts.expr }];
  }
  const kept = splitSource(name);
  scope.set(kept, 'string');
  const made: Stmt[] = [{ loc, kind: 'const', name: kept, expr }];
  const uses = namesOf(d.getSourceFile()).get((d.name as ts.Identifier).text)!;
  if (uses.some((use) => use !== d.name && valueSymbol(use, lowering.checker) === symbol && !readsPart(use))) {
    const parts = partsOf(lowering, split, { kind: 'var', name: kept, loc }, scope, executable);
    scope.set(name, parts.sort);
    made.push({ loc, kind: 'const', name, expr: parts.expr });
  }
  return made;
}

type Parts = { sort: ArraySort; expr: Expr };

function partsOf(lowering: Lowering, split: ts.CallExpression, operand: Expr, scope: Scope, mode: Mode): Parts {
  const { text, regex } = separatorOf(lowering, split) ?? {};
  const [given, most] = split.arguments;
  if (operand.kind === 'literal' && typeof operand.value === 'string' && text !== undefined && !regex && !most) {
    const values = operand.value.split(text).map((value): Expr => ({ kind: 'literal', loc: operand.loc, value }));
    if (values.length <= maxPart)
      return { sort: 'string[]', expr: { kind: 'elements', values, sort: 'string[]', loc: location(split) } };
  }
  const separator: Expr =
    text === undefined
      ? lowering.expected(given!, scope, mode, 'string')
      : { kind: 'literal', loc: location(given!), value: text };
  let limit = most && lowering.expected(most, scope, mode, 'number');
  // The solver need not calculate the remainder of a literal such as -1.
  if (limit?.kind === 'unary' && limit.op === '-' && limit.operand.kind === 'literal')
    limit = { ...limit.operand, value: 0 - Number(limit.operand.value) };
  return {
    sort: 'string[]',
    expr: {
      kind: 'parts',
      loc: location(split),
      operand,
      separator,
      ...(regex && { regex }),
      ...(limit && { limit }),
    },
  };
}

/** Evaluate the array of a split that has no name once, and give it one for `body`. */
function withParts(
  lowering: Lowering,
  node: ts.Node,
  { sort, expr }: Parts,
  scope: Scope,
  mode: Mode,
  body: (name: string, inner: Scope) => Typed,
): Typed {
  if (mode.quantified || mode.inCallback) fail(node, splitInCallback);
  const name = lowering.freshCallbackBinding();
  const result = body(name, new Map(scope).set(name, sort));
  return { ...result, expr: { kind: 'binding', loc: location(node), name, value: expr, body: result.expr } };
}

/** The element of the array of a split at a literal index, or the last one for -1. It is undefined if there is none. */
function elementOf(node: ts.Node, name: string, part: number): Typed {
  const loc = location(node);
  const length: Expr = { kind: 'length', name, loc };
  const literal = (value: number): Expr => ({ kind: 'literal', value, loc });
  const index: Expr = part < 0 ? { kind: 'binary', op: '-', left: length, right: literal(1), loc } : literal(part);
  const read: Typed = { sort: 'string', expr: { kind: 'index', name, index, loc } };
  return {
    sort: optional,
    expr: {
      kind: 'conditional',
      test: { kind: 'binary', op: '<', left: literal(Math.max(part, 0)), right: length, loc },
      yes: convert(read, optional, node),
      else: convert(nothing(undefined, loc), optional, node),
      loc,
    },
  };
}

/** The array of `s.split(',')`, for a place that takes an array. Undefined for another expression. */
export function splitArray(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode) {
  if (!isSplit(node, lowering.checker)) return;
  const { expression: source } = node.expression as ts.PropertyAccessExpression;
  return partsOf(lowering, node, lowering.expected(source, scope, mode, 'string'), scope, mode);
}

/** The array of what the iterator of a string gives. */
export function codePoints(lowering: Lowering, text: ts.Expression, scope: Scope, mode: Mode) {
  const operand = lowering.expected(text, scope, mode, 'string');
  return { sort: 'string[]', expr: { kind: 'matches', operand, regex: codePoint, loc: location(text) } } as const;
}

/** Whether a use of the name of a split reads one part, the length or a pattern of parts, which need no array. */
function readsPart(use: ts.Identifier): boolean {
  const { parent } = use;
  if (ts.isVariableDeclaration(parent)) return ts.isArrayBindingPattern(parent.name);
  if (ts.isPropertyAccessExpression(parent) && parent.name.text === 'length') return true;
  const access = ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent);
  if (!access || parent.expression !== use) return false;
  // In `f(parts[1])`, the part is an argument and not what the call runs.
  const call = ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
  return partIndex(call ? parent.parent : parent, true) !== undefined;
}

export function callbackSplit(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope, mode: Mode) {
  if (
    !ts.isArrayBindingPattern(d.name) ||
    !d.initializer ||
    d.type ||
    !isSplit(d.initializer, lowering.checker) ||
    ts.isOptionalChain(d.initializer)
  )
    return;
  const split = d.initializer;
  const direct = directSeparator(lowering, split);
  if (!direct) return;
  const loc = location(d);
  const source = (split.expression as ts.PropertyAccessExpression).expression;
  const value = lowering.expected(source, scope, mode, 'string');
  const name = lowering.freshCallbackBinding();
  const next = new Map(mode.callbackLocals);
  for (const [index, item] of d.name.elements.entries()) {
    if (ts.isOmittedExpression(item)) continue;
    if (index > maxPart || !ts.isIdentifier(item.name) || item.dotDotDotToken || item.initializer)
      fail(item, 'Use simple names for split parts in a callback');
    const symbol = lowering.checker.getSymbolAtLocation(item.name);
    if (!symbol) fail(item, 'Unbound array callback local');
    next.set(symbol, partOf(item, direct, { kind: 'var', name, loc }, index));
  }
  return { name, value, next };
}

/** `const [name, value] = s.split('=')`. Each name is a read of one part, which can be undefined. */
export function splitPattern(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  if (!ts.isArrayBindingPattern(d.name) || !d.initializer) return;
  const value = unwrap(d.initializer);
  const local = splitOfLocal(lowering, value);
  const split = local ?? (isSplit(value, lowering.checker) ? value : undefined);
  if (!split) return;
  const loc = location(d);
  const made: Stmt[] = [];
  const direct = directSeparator(lowering, split);
  let name = '#split' + d.pos;
  if (local) {
    name = lowering.irName(value as ts.Identifier);
    if (direct) name = splitSource(name);
  } else {
    const { expression: source } = split.expression as ts.PropertyAccessExpression;
    const string = lowering.expected(source, scope, executable, 'string');
    const parts = direct ? undefined : partsOf(lowering, split, string, scope, executable);
    made.push({ loc, kind: 'const', name, expr: parts?.expr ?? string });
    scope.set(name, parts?.sort ?? 'string');
  }
  const kind = d.parent.flags & ts.NodeFlags.Const ? 'const' : 'let';
  for (const [k, element] of d.name.elements.entries()) {
    if (ts.isOmittedExpression(element)) continue;
    if (element.dotDotDotToken || !ts.isIdentifier(element.name) || k > maxPart)
      return fail(
        element,
        `The pattern for a split takes a name for each of at most ${maxPart + 1} parts. For the rest, name the array and use slice, as in const parts = s.split(','); const rest = parts.slice(1)`,
      );
    const part = direct ? partOf(element, direct, { kind: 'var', name, loc }, k) : elementOf(element, name, k);
    let { sort, expr } = part;
    if (element.initializer) {
      const right = lowering.expected(element.initializer, scope, executable, 'string');
      expr = { kind: 'binary', op: '??', loc, left: convert(part, optional, element), right };
      sort = 'string';
    } else if (!lowering.nullable)
      // A method has no undefined values, so the part must be there.
      ({ sort, expr } = narrowTo(part, 'string', `${element.name.text} can be undefined`));
    const own = lowering.introduce(element.name, scope, true);
    scope.set(own, sort);
    made.push({ loc: location(element), kind, name: own, expr });
  }
  return made;
}

/** The value of an integer literal from 0 to `max`. */
function literalIndex(node: ts.Expression, max: number): number | undefined {
  const value = ts.isNumericLiteral(node) ? Number(node.text) : NaN;
  return Number.isInteger(value) && value <= max ? value : undefined;
}

/** The index of the part that `node` reads from a split, or undefined for any other use. */
function partIndex(node: ts.Expression, local: boolean): number | undefined {
  const call = ts.isCallExpression(node) ? node : undefined;
  const access = (call?.expression ?? node) as ts.AccessExpression;
  const [index, extra] = call?.arguments ?? [];
  if (ts.isOptionalChain(node) || extra) return;
  if (ts.isElementAccessExpression(access)) return call ? undefined : literalIndex(access.argumentExpression, maxPart);
  const method = call && access.name.text;
  if (method === 'at') return index?.getText() === '-1' ? -1 : index && literalIndex(index, maxPart);
  // Both change the array, which nothing else can see unless it has a name.
  if (local || index) return;
  return method === 'pop' ? -1 : method === 'shift' ? 0 : undefined;
}

/** The methods whose result depends on a literal index, or that change the array. */
const changes = new Set(['at', 'pop', 'shift']);

/** What code reads from the array of a split. A part or a code unit can be undefined. */
function splitRead(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const access = ts.isCallExpression(node) ? node.expression : node;
  if (!ts.isElementAccessExpression(access) && !ts.isPropertyAccessExpression(access)) return;
  const array = access.expression;
  // See `withParts`.
  if (lowering.parts.has(array)) return;
  const local = splitOfLocal(lowering, array);
  const split = local ?? (isSplit(array, lowering.checker) ? array : undefined);
  if (!split) return;
  const loc = location(node);
  const { expression: source } = split.expression as ts.PropertyAccessExpression;
  const direct = directSeparator(lowering, split);
  if (local && !direct) {
    const own = lowering.irName(array as ts.Identifier);
    const part = partIndex(node, true);
    return part === undefined || lowering.mutable.has(own) || !isArray(scope.get(own))
      ? undefined
      : elementOf(node, own, part);
  }
  const name = local && splitSource(lowering.irName(array as ts.Identifier));
  if (name && !scope.has(name)) return;
  const string: Expr = name ? { kind: 'var', loc, name } : lowering.expected(source, scope, mode, 'string');
  const whole = !!local && isArray(scope.get(lowering.irName(array as ts.Identifier)));
  const length = ts.isPropertyAccessExpression(access) && access.name.text === 'length';
  const part = partIndex(node, !!local);
  // The array has a value of its own, with all other reads.
  if (whole && part === undefined && (length || ts.isElementAccessExpression(access) || !changes.has(access.name.text)))
    return;
  const ofArray = (body: (name: string, inner: Scope) => Typed) =>
    withParts(lowering, node, partsOf(lowering, split, string, scope, mode), scope, mode, body);
  if (!local && (!direct || part === undefined) && !(direct && length)) {
    if (part !== undefined) return ofArray((own) => elementOf(node, own, part));
    if (access !== node && ts.isPropertyAccessExpression(access) && changes.has(access.name.text))
      fail(node, splitForm);
    return ofArray((own, inner) => {
      lowering.parts.set(array, { name: own });
      try {
        return lowering.expression(node, inner, mode);
      } finally {
        lowering.parts.delete(array);
      }
    });
  }
  const { text: separator, regex, match } = direct!;
  if (length && access === node && !ts.isOptionalChain(node)) {
    if (match && string.kind === 'literal' && typeof string.value === 'string') {
      const value = literalParts(string.value, match);
      if (value !== undefined) return integer(lowering, { kind: 'literal', loc, value });
    }
    const delimiter = match && countDelimiter(match);
    return integer(lowering, {
      kind: 'string',
      loc,
      method: separator ? 'split().length' : 'length',
      args: separator ? [string, { kind: 'literal', loc, value: delimiter ?? separator }] : [string],
      ...(regex && !delimiter && { regex }),
    });
  }
  if (part === undefined) return fail(node, local ? namedForm : splitForm);
  if (part < 0 && !(regex ? parseSeparator(regex).ends : !overlaps(separator)))
    return ofArray((own) => elementOf(node, own, part));
  const found = partOf(node, direct!, string, part);
  // A call such as pop() has the type string | undefined.
  return access === node ? found : { sort: optional, expr: convert(found, optional, node) };
}

/** The part of a string at an index, which is undefined if the string has fewer parts. */
function partOf(node: ts.Node, { text: separator, regex }: Pattern, string: Expr, part: number): Typed {
  const loc = location(node);
  const index: Expr = { kind: 'literal', loc, value: part };
  // An empty separator gives the code units, and no part at all for an empty string.
  const expr: Expr = {
    kind: 'string',
    loc,
    method: separator ? 'split' : 'at',
    args: [string, ...(separator ? [{ kind: 'literal', loc, value: separator } as const] : []), index],
    ...(regex && { regex }),
  };
  // The array has at least one part, unless the separator is empty.
  return { sort: !separator || part > 0 ? optional : 'string', expr };
}

/** The text of a replacement function that ignores the match and always gives the same literal, as in `() => ''`. */
export function constantResult(node: ts.Expression): ts.StringLiteralLike | undefined {
  const fn = unwrap(node);
  if (!ts.isArrowFunction(fn) || fn.modifiers || fn.parameters.some((p) => !ts.isIdentifier(p.name) || p.initializer))
    return;
  if (ts.isBlock(fn.body)) return;
  const text = unwrap(fn.body);
  return ts.isStringLiteralLike(text) && !text.text.includes('$') ? text : undefined;
}

/**
 * The text before, between and after the uses of the match in a callback such as `(match) => open + match + close`.
 * Undefined for another form.
 */
function aroundMatch(
  lowering: Lowering,
  given: ts.Expression,
  scope: Scope,
  mode: Mode,
  capture = false,
): Expr[] | undefined {
  const node = unwrap(given);
  if (!ts.isArrowFunction(node) || node.modifiers || node.parameters.length !== (capture ? 2 : 1)) return;
  if (node.parameters.some((p) => !ts.isIdentifier(p.name) || p.dotDotDotToken || p.initializer)) return;
  const names = node.parameters.map(({ name }) => (name as ts.Identifier).text);
  const match = names.at(-1)!;
  const texts: Expr[] = [{ kind: 'literal', loc: location(node), value: '' }];
  const add = (right: Expr) => texts.push({ kind: 'binary', op: '+', loc: right.loc, left: texts.pop()!, right });
  const { checker } = lowering;
  const read = (part: ts.Node): boolean => {
    const loc = location(part);
    if (ts.isTemplateExpression(part)) {
      add({ kind: 'literal', loc, value: part.head.text });
      return part.templateSpans.every(({ expression, literal }) => {
        if (!read(expression)) return false;
        add({ kind: 'literal', loc, value: literal.text });
        return true;
      });
    }
    if (ts.isParenthesizedExpression(part)) return read(part.expression);
    if (ts.isBinaryExpression(part) && part.operatorToken.kind === ts.SyntaxKind.PlusToken)
      return read(part.left) && read(part.right);
    if (ts.isIdentifier(part) && part.text === match) texts.push({ kind: 'literal', loc, value: '' });
    else if (
      ts.isStringLiteralLike(part) ||
      (ts.isIdentifier(part) && !names.includes(part.text) && stringType(checker.getTypeAtLocation(part)))
    )
      add(lowering.expected(part, scope, mode, 'string'));
    else return false;
    return true;
  };
  return read(node.body) && texts.length > 1 ? texts : undefined;
}

/** The texts around the one captured run of a global pattern, for a callback such as `(match, run) => open + run + close`. */
function aroundCapture(lowering: Lowering, call: ts.CallExpression, scope: Scope, mode: Mode) {
  const [first, given] = call.arguments as unknown as [ts.Expression, ts.Expression];
  const literal = regexOf(first, lowering.checker, lowering.constants);
  if (!literal || !/g[a-z]*$/.test(literal.text)) return;
  const regex = parsed(withoutGlobal(literal), first);
  const texts = capturePattern(regex) && aroundMatch(lowering, given, scope, mode, true);
  return texts?.length === 2 ? { regex, texts } : undefined;
}

/** Whether a replacement function has a form of which more is known than of an arbitrary one. */
export const keepsMatch = (lowering: Lowering, call: ts.CallExpression, scope: Scope, mode: Mode): boolean =>
  !!aroundMatch(lowering, call.arguments[1]!, scope, mode) || !!aroundCapture(lowering, call, scope, mode);

const optional = nullable('string', { null: false, undefined: true });

/** A read that gives undefined where a string or the array of a split has nothing: `s.at(i)` and `s.split(',')[k]`. */
export function optionalRead(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const read = splitRead(lowering, node, scope, mode);
  if (read || !ts.isCallExpression(node)) return read;
  const { expression: callee, arguments: args } = node;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'at') return;
  if (!stringType(receiverType(lowering, callee)) || skips(lowering, callee)) return;
  if (node.questionDotToken) fail(node, 'Optional chaining on a method is unsupported');
  if (args.length !== 1) fail(node, 'Invalid argument count for String method at');
  const operands = [
    lowering.expected(callee.expression, scope, mode, 'string'),
    lowering.expected(args[0]!, scope, mode, 'number'),
  ];
  return { sort: optional, expr: { kind: 'string', loc: location(node), method: 'at', args: operands } };
}

/** Whether `?.` can skip a read of a string. `stringChain` has decided that where the string has a value in `updates`. */
const skips = (lowering: Lowering, access: ts.AccessExpression) =>
  !!access.questionDotToken && !lowering.updates.has(access.expression);

/** The type of what a property is read from. In a chain, null and undefined do not get there. */
function receiverType({ checker }: Lowering, access: ts.AccessExpression) {
  const type = checker.getTypeAtLocation(access.expression);
  return ts.isOptionalChain(access) ? checker.getNonNullableType(type) : type;
}

/** `s?.length`, `s?.trim().length` and the like, for a string that can be null or undefined. */
export function stringChain(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!ts.isOptionalChain(node)) return;
  const isAccess = (n: ts.Node) => ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n);
  // `a?.s.length` skips the read where there is no `a`. A key of an index signature can be missing for another reason.
  const behind = ({ expression }: ts.AccessExpression) => {
    if (!ts.isOptionalChain(expression) || lowering.updates.has(expression)) return false;
    const path = isAccess(expression) ? optionalPath(lowering, expression, scope, mode) : undefined;
    return !!path?.optional && path.sort === 'string' && !path.indexed;
  };
  let link: ts.Expression = node;
  while (ts.isCallExpression(link) || (isAccess(link) && !link.questionDotToken && !behind(link)))
    link = link.expression;
  if (!isAccess(link) || !stringType(receiverType(lowering, link)) || lowering.updates.has(link.expression)) return;
  const { expression: string } = link;
  const loc = location(node);
  return once(lowering, lowering.expression(string, scope, mode), (value) => {
    const { base, ...nil } = sortParts(value.sort);
    if (base !== 'string')
      return fail(node, 'Optional chaining on strings needs a value of type string, null or undefined');
    lowering.updates.set(string, narrowTo(value, base));
    const rest = lowering.expression(node, scope, mode);
    lowering.updates.delete(string);
    if (!nil.null && !nil.undefined) return rest;
    const parts = sortParts(rest.sort);
    const sort = nullable(parts.base, { ...parts, undefined: true });
    const literal = (given: null | undefined): Expr => ({ kind: 'literal', value: given, loc });
    const test: Expr = { kind: 'binary', op: '!=', left: value.expr, right: literal(null), loc };
    const none = convert({ sort: 'undefined', expr: literal(undefined) }, sort, node);
    return { sort, expr: { kind: 'conditional', test, yes: convert(rest, sort, node), else: none, loc } };
  });
}

export function stringType(type: ts.Type): boolean {
  const constraint = type.flags & ts.TypeFlags.TypeParameter && type.getConstraint();
  if (constraint) return stringType(constraint);
  return type.isUnion() ? type.types.every(stringType) : !!(type.flags & ts.TypeFlags.StringLike);
}

/** The other methods of a string that take only values, whose arguments have forms of their own. */
const otherMethods = new Set(['concat', 'toLocaleLowerCase', 'toLocaleUpperCase', 'localeCompare']);

const formatOf = ({ name }: ts.PropertyAccessExpression) => numberFormats.find((method) => method === name.text);

// Allow only methods declared exclusively in the standard library.
export function builtInText({ expression: callee }: ts.CallExpression, checker: ts.TypeChecker) {
  if (!ts.isPropertyAccessExpression(callee)) return false;
  if (
    !formatOf(callee) &&
    callee.name.text !== 'toString' &&
    !(
      (Object.hasOwn(stringMethods, callee.name.text) || otherMethods.has(callee.name.text)) &&
      stringType(checker.getTypeAtLocation(callee.expression))
    )
  )
    return false;
  const found = checker.getSymbolAtLocation(callee.name)?.declarations;
  return !!found?.length && found.every(builtIn);
}

// Integer results of string operations and Number(x) keep the numeric sort of the mode.
export function integer(lowering: Lowering, expr: Expr): Typed {
  const { mixed, float64 } = lowering;
  if (!float64 || mixed) return { sort: 'number', expr };
  return { sort: 'float64', expr: { kind: 'convert', target: 'float64', operand: expr, loc: expr.loc } };
}

const searchForm = 'search needs one argument, which is a regular expression literal or a constant that holds one';
const matchForm =
  'match is supported only with a regular expression literal, or a constant that holds one. Name its result in a const, compare it with null or use it as a condition, as in s.match(/a/) !== null';

/** A regular expression that test() can take, or the reason why not. */
export function parsed(regex: string, node: ts.Node): string {
  try {
    matchBounds(regex);
    return regex;
  } catch (error) {
    return fail(node, (error as Error).message);
  }
}

/**
 * An expression that gives one of some constant regular expressions: `a ? re : other`, `T[key]` for a table of them, or
 * a const with such a value. `position` lowers it to the place of the pattern in `literals`.
 */
function choice(
  lowering: Lowering,
  given: ts.Expression,
): { literals: ts.RegularExpressionLiteral[]; position: (scope: Scope, mode: Mode) => Typed } | undefined {
  const { checker, constants, patterns } = lowering;
  const node = unwrap(given);
  const loc = location(node);
  const number = (value: number): Typed => ({ sort: 'number', expr: { kind: 'literal', value, loc } });
  if (ts.isIdentifier(node)) {
    const symbol = checker.getSymbolAtLocation(node);
    const known = symbol && patterns.get(symbol);
    return (
      known && {
        literals: known.literals,
        position: (scope) =>
          scope.has(known.name)
            ? { sort: 'number', expr: { kind: 'var', name: known.name, loc } }
            : fail(node, `${node.text} can only be used in the function that declares it`),
      }
    );
  }
  if (ts.isConditionalExpression(node)) {
    const sides = [node.whenTrue, node.whenFalse].map((side) => {
      const literal = regexOf(side, checker, constants);
      return literal ? { literals: [literal], position: () => number(0) } : choice(lowering, side);
    });
    const [yes, no] = sides;
    if (!yes || !no) return;
    return {
      literals: [...yes.literals, ...no.literals],
      position: (scope, mode) => {
        const test = lowering.condition(node.condition, scope, mode);
        const left = number(yes.literals.length).expr;
        const right = no.position(scope, mode).expr;
        const other: Expr = { kind: 'binary', op: '+', left, right, loc };
        return {
          sort: 'number',
          expr: { kind: 'conditional', test, yes: yes.position(scope, mode).expr, else: other, loc },
        };
      },
    };
  }
  if (!isAccess(node)) return;
  const table = constantTable(unwrap(node.expression), checker, constants);
  const literals = table?.entries.map(({ value }) => value).filter(ts.isRegularExpressionLiteral);
  if (!literals?.length) return;
  return {
    literals,
    position: (scope, mode) => {
      const at = tableRead(lowering, node, scope, mode, (literal) => number(literals.indexOf(literal)))!;
      if (at.sort === 'number') return at;
      const { base } = sortParts(at.sort);
      if (base !== 'number') return fail(node, 'Expected the name of a field with a regular expression');
      const message = 'There may be no regular expression for this key';
      return { sort: 'number', expr: { kind: 'convert', target: 'number', operand: at.expr, message, loc } };
    },
  };
}

/** `const pattern = strict ? re : other`, which code only tests. The local keeps which one it is. */
export function patternLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  if (!(d.parent.flags & ts.NodeFlags.Const) || !d.initializer || !ts.isIdentifier(d.name)) return;
  const loc = location(d);
  const literal = regexOf(d.initializer, lowering.checker, lowering.constants);
  const chosen = literal
    ? { literals: [literal], position: () => ({ expr: { kind: 'literal', value: 0, loc } }) as const }
    : choice(lowering, d.initializer);
  // Other code could change a regular expression that it gets.
  if (!chosen || !onlyTested(d.initializer)) return;
  const name = '#pattern' + d.pos;
  const { expr } = chosen.position(scope, executable);
  scope.set(name, 'number');
  lowering.patterns.set(lowering.checker.getSymbolAtLocation(d.name)!, { name, literals: chosen.literals });
  return [{ kind: 'const', name, expr, loc }];
}

/** The regular expression that is the only argument of a call. */
const regexArgument = ({ checker, constants }: Lowering, call: ts.CallExpression) =>
  call.typeArguments || call.arguments.length !== 1 ? undefined : regexOf(call.arguments[0]!, checker, constants);

/**
 * `s.match(/a/)` as a condition or compared with null, which only asks whether there is a match. With the g flag the
 * search starts at 0 too.
 */
export function matchTest(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
  condition = false,
): Typed | undefined {
  const [, sign] = (ts.isBinaryExpression(node) && /^([!=])==?$/.exec(node.operatorToken.getText())) || [];
  const isNull = (side: ts.Expression) => unwrap(side).kind === ts.SyntaxKind.NullKeyword;
  const { left, right } = node as ts.BinaryExpression;
  const compared = sign ? (isNull(right) ? left : isNull(left) ? right : undefined) : condition ? node : undefined;
  const call = compared && unwrap(compared);
  if (!call || !ts.isCallExpression(call) || ts.isOptionalChain(call)) return;
  const { expression: callee } = call;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'match') return;
  if (!stringType(lowering.checker.getTypeAtLocation(callee.expression))) return;
  const literal = regexArgument(lowering, call);
  if (!literal) return;
  const loc = location(node);
  const regex = parsed(withoutGlobal(literal), call.arguments[0]!);
  const args = [lowering.expected(callee.expression, scope, mode, 'string')];
  const found: Expr = { kind: 'string', loc, method: 'test', regex, args };
  return { sort: 'boolean', expr: sign === '=' ? { kind: 'unary', op: '!', operand: found, loc } : found };
}

/** Parsing and user-defined toJSON can throw. On a normal return, keep the result opaque. */
function jsonResult(name: string, sort: Sort, node: ts.CallExpression, args: Expr[]): Expr {
  const loc = location(node);
  return {
    kind: 'external',
    loc,
    receiver: '',
    args,
    spec: {
      name,
      sort,
      params: name === 'JSON.parse' ? [{ name: 'text', sort: 'string' }] : [{ name: 'value', sort: 'unknown' }],
      fields: new Set(),
      float64: true,
      requires: [],
      ensures: [],
      throws: true,
      declaration: {
        ...loc,
        name,
        declaration:
          name === 'JSON.parse'
            ? 'Parsing text may throw or produce an unknown value.'
            : 'Serialization may throw or return text or undefined.',
      },
    },
  };
}

function jsonText(lowering: Lowering, node: ts.CallExpression, scope: Scope, mode: Mode): Typed {
  const [arg, ...others] = node.arguments;
  if (arg && !node.questionDotToken && !node.typeArguments && !ts.isSpreadElement(arg)) {
    const loc = location(node);
    const type = lowering.checker.getTypeAtLocation(arg);
    // Indentation only affects containers. Evaluate the spacing argument even for a scalar.
    if (others.length === 2 && others[0]!.kind === ts.SyntaxKind.NullKeyword && stringType(type)) {
      const value = lowering.expected(arg, scope, mode, 'string');
      const spaces = lowering.expression(others[1]!, scope, mode);
      if (numeric(spaces.sort) || spaces.sort === 'string')
        return once(lowering, { sort: 'string', expr: value }, (text) =>
          once(lowering, spaces, () => ({
            sort: 'string',
            expr: { kind: 'string', method: 'quote', args: [text.expr], loc },
          })),
        );
    }
    if (
      !others.length &&
      type.flags & ts.TypeFlags.Unknown &&
      ts.isIdentifier(arg) &&
      ts.isReturnStatement(node.parent) &&
      lowering.fn.sort === optional &&
      !lowering.proofContext(mode)
    ) {
      const value = lowering.expected(arg, scope, mode, 'unknown');
      return {
        sort: optional,
        expr: {
          kind: 'conditional',
          test: { kind: 'binary', op: '===', left: value, right: { kind: 'literal', value: null, loc }, loc },
          yes: convert({ sort: 'string', expr: { kind: 'literal', value: 'null', loc } }, optional, arg),
          else: jsonResult('JSON.stringify', optional, node, [value]),
          loc,
        },
      };
    }
  }
  if (!arg || others.length || ts.isSpreadElement(arg) || node.typeArguments || node.questionDotToken)
    return fail(node, 'Expected JSON.stringify(value) with one argument');
  return { sort: 'string', expr: jsonValue(lowering, arg, scope, mode) };
}

/** The JSON text of a value. The names of an object literal say which fields it has, and in which order. */
function jsonValue(lowering: Lowering, given: ts.Expression, scope: Scope, mode: Mode): Expr {
  const arg = unwrap(given);
  const loc = location(arg);
  const literal = (value: string): Expr => ({ kind: 'literal', value, loc });
  if (arg.kind === ts.SyntaxKind.NullKeyword) return literal('null');
  if (ts.isArrayLiteralExpression(arg)) {
    let expr = literal('[');
    for (const [i, item] of arg.elements.entries()) {
      if (ts.isOmittedExpression(item) || ts.isSpreadElement(item))
        return fail(item, 'JSON.stringify needs explicit array elements');
      if (i) expr = { kind: 'binary', op: '+', left: expr, right: literal(','), loc };
      expr = { kind: 'binary', op: '+', left: expr, right: jsonValue(lowering, item, scope, mode), loc };
    }
    return { kind: 'binary', op: '+', left: expr, right: literal(']'), loc };
  }
  if (ts.isObjectLiteralExpression(arg)) {
    const names = new Set<string>();
    let expr = literal('{');
    const add = (right: Expr) => (expr = { kind: 'binary', op: '+', left: expr, right, loc });
    for (const field of arg.properties) {
      const { name } = field;
      const value = ts.isPropertyAssignment(field)
        ? field.initializer
        : ts.isShorthandPropertyAssignment(field)
          ? field.name
          : undefined;
      if (!value || !name || !(ts.isIdentifier(name) || ts.isStringLiteral(name)))
        return fail(field, 'An object in JSON.stringify can have only fields of the form name: value');
      // An object lists the names that are whole numbers first, and `__proto__: x` is not a field.
      if (/^\d+$/.test(name.text) || name.text === '__proto__' || names.has(name.text))
        return fail(name, `The field ${name.text} of an object in JSON.stringify is unsupported`);
      add(literal((names.size ? ',' : '') + JSON.stringify(name.text) + ':'));
      names.add(name.text);
      add(jsonValue(lowering, value, scope, mode));
    }
    add(literal('}'));
    return expr;
  }
  const refuse = () =>
    fail(
      arg,
      'JSON.stringify is supported only for a string, a number, a boolean, null or an object literal of them. Another object can have a toJSON method or more fields, a bigint throws, and undefined gives undefined or leaves out the field',
    );
  if (lowering.checker.getTypeAtLocation(given).flags & ts.TypeFlags.Object) return refuse();
  const value = lowering.expression(given, scope, mode);
  if (value.sort === 'string') return { kind: 'string', method: 'quote', args: [value.expr], loc };
  if (value.sort === 'boolean' || value.sort === 'number') return toText(value, arg, fail);
  if (value.sort !== 'float64' && value.sort !== 'float32') return refuse();
  // Every other number has the text of String(x), and that is "0" for both zeros.
  return once(lowering, value, ({ expr }) => ({
    sort: 'string',
    expr: {
      kind: 'conditional',
      test: { kind: 'math', method: 'isFinite', args: [expr], loc },
      yes: { kind: 'string', method: 'String', args: [expr], loc },
      else: literal('null'),
      loc,
    },
  })).expr;
}

// The constructor that a primitive value gets from the prototype of its type. A number has one sort in each mode.
const constructors: Partial<Record<Sort, string>> = {
  string: 'String',
  number: 'Number',
  float64: 'Number',
  float32: 'Number',
  bigint: 'BigInt',
  boolean: 'Boolean',
};

/** `x.constructor.name` for a name with a primitive value. An object can have another constructor than its type says. */
function constructorName(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'name' || node.questionDotToken) return;
  const read = node.expression;
  if (!ts.isPropertyAccessExpression(read) || read.name.text !== 'constructor' || read.questionDotToken) return;
  if (!ts.isIdentifier(read.expression)) return;
  const value = constructors[lowering.expression(read.expression, scope, mode).sort];
  if (value === undefined) return fail(node, 'Only a string, number, bigint or boolean has a known constructor');
  return { sort: 'string', expr: { kind: 'literal', loc: location(node), value } };
}

/** An expression with a text. `list` gives the text of an array, and undefined for anything else. */
export function text(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
  list: (node: ts.Expression) => Expr | undefined,
): Typed | undefined {
  const { checker } = lowering;
  const loc = location(node);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return { sort: 'string', expr: { kind: 'literal', loc, value: node.text } };
  const raw =
    ts.isTaggedTemplateExpression(node) &&
    ts.isPropertyAccessExpression(node.tag) &&
    node.tag.name.text === 'raw' &&
    ts.isIdentifier(node.tag.expression) &&
    node.tag.expression.text === 'String' &&
    builtIn(checker.getSymbolAtLocation(node.tag.expression)?.valueDeclaration) &&
    checker.getSymbolAtLocation(node.tag.name)?.declarations?.every(builtIn);
  const template = raw ? node.template : node;
  // Even a raw template normalizes physical line breaks, but not escape sequences.
  const partText = (part: ts.TemplateLiteralLikeNode) =>
    raw
      ? (part.rawText ?? fail(part, 'Expected the original text of a raw template')).replace(/\r\n?/g, '\n')
      : part.text;
  if (raw && ts.isNoSubstitutionTemplateLiteral(template))
    return { sort: 'string', expr: { kind: 'literal', loc, value: partText(template) } };
  if (ts.isTemplateExpression(template)) {
    let expr: Expr = { kind: 'literal', loc, value: partText(template.head) };
    for (const span of template.templateSpans) {
      const part =
        list(span.expression) ?? toText(lowering.expression(span.expression, scope, mode), span.expression, fail);
      expr = { kind: 'binary', op: '+', loc, left: expr, right: part };
      expr = {
        kind: 'binary',
        op: '+',
        loc,
        left: expr,
        right: { kind: 'literal', loc, value: partText(span.literal) },
      };
    }
    return { sort: 'string', expr };
  }
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    (node.expression.text === 'String' ||
      node.expression.text === 'encodeURIComponent' ||
      node.expression.text === 'decodeURIComponent') &&
    !lowering.signatureOf(node.expression)
  ) {
    const [arg] = node.arguments;
    if (
      !builtIn(checker.getSymbolAtLocation(node.expression)?.valueDeclaration) ||
      node.questionDotToken ||
      node.typeArguments ||
      node.arguments.length !== 1 ||
      ts.isSpreadElement(arg!)
    )
      fail(node, `Expected ${node.expression.text}(x) with the global ${node.expression.text} and one argument`);
    if (node.expression.text === 'encodeURIComponent' || node.expression.text === 'decodeURIComponent') {
      if (mode.inContract || mode.inCallback || mode.quantified || mode.inAssertion)
        fail(node, `${node.expression.text} can throw a URIError. Use it in executable code outside a callback`);
      const input = lowering.expected(arg!, scope, mode, 'string');
      return { sort: 'string', expr: { kind: 'string', loc, method: node.expression.text, args: [input] } };
    }
    const listed = list(arg!);
    if (listed) return { sort: 'string', expr: listed };
    const value = lowering.expression(arg!, scope, mode);
    if (value.sort === 'float64' || value.sort === 'float32')
      return { sort: 'string', expr: { kind: 'string', loc, method: 'String', args: [value.expr] } };
    return { sort: 'string', expr: toText(value, arg!, fail) };
  }
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.getText() === 'JSON.parse' &&
    builtIn(checker.getSymbolAtLocation(node.expression.expression)?.valueDeclaration) &&
    node.arguments.length === 1 &&
    !node.questionDotToken &&
    !lowering.proofContext(mode)
  ) {
    const input = lowering.expected(node.arguments[0]!, scope, mode, 'string');
    return { sort: 'unknown', expr: jsonResult('JSON.parse', 'unknown', node, [input]) };
  }
  if (ts.isCallExpression(node) && node.expression.getText() === 'JSON.stringify') {
    const json = (node.expression as ts.PropertyAccessExpression).expression;
    if (builtIn(checker.getSymbolAtLocation(json)?.valueDeclaration)) return jsonText(lowering, node, scope, mode);
  }
  const wrapper = constructorName(lowering, node, scope, mode);
  if (wrapper) return wrapper;
  const access =
    ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
      ? node
      : ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        ? node.expression
        : undefined;
  if (!access) return;
  const call = access === node ? undefined : (node as ts.CallExpression);
  if (
    call &&
    ts.isPropertyAccessExpression(access) &&
    access.name.text === 'fromCharCode' &&
    ts.isIdentifier(access.expression) &&
    access.expression.text === 'String' &&
    builtIn(checker.getSymbolAtLocation(access.expression)?.valueDeclaration) &&
    checker.getSymbolAtLocation(access.name)?.declarations?.every(builtIn)
  ) {
    if (
      ts.isOptionalChain(call) ||
      call.typeArguments ||
      call.arguments.length !== 1 ||
      call.arguments.some(ts.isSpreadElement)
    )
      fail(node, 'Expected String.fromCharCode with one integer argument');
    const input = lowering.expected(call.arguments[0]!, scope, mode, 'number');
    return { sort: 'string', expr: { kind: 'string', loc, method: 'fromCharCode', args: [input] } };
  }
  const made = unwrap(access.expression);
  if (
    ts.isNewExpression(made) &&
    ts.isIdentifier(made.expression) &&
    made.expression.text === 'RegExp' &&
    builtIn(checker.getSymbolAtLocation(made.expression)?.valueDeclaration) &&
    call &&
    ts.isPropertyAccessExpression(access) &&
    access.name.text === 'test' &&
    !call.questionDotToken &&
    !access.questionDotToken &&
    !call.typeArguments &&
    call.arguments.length === 1
  ) {
    const args = made.arguments ?? [];
    const pattern = args[0] && constantText(args[0], checker, lowering.constants);
    const flags = args[1] ? constantText(args[1], checker, lowering.constants) : '';
    if (pattern === undefined || flags === undefined || args.length > 2 || made.typeArguments)
      return fail(made, 'Use a constant string pattern and constant flags with new RegExp');
    // This fresh receiver has lastIndex zero. A sticky match must start there,
    // even when the pattern has more than one alternative.
    let source: string;
    try {
      source = new RegExp(pattern, flags).source;
    } catch {
      return fail(made, 'Invalid constant regular expression or flags');
    }
    const sticky = flags.includes('y');
    if (sticky && flags.includes('m')) return fail(made, 'Sticky multiline patterns are unsupported');
    const literal = '/' + (sticky ? '^(?:' + source + ')' : source) + '/' + flags.replace(/[gy]/g, '');
    const regex = parsed(literal, made);
    return {
      sort: 'boolean',
      expr: {
        kind: 'string',
        loc,
        method: 'test',
        regex,
        args: [lowering.expected(call.arguments[0]!, scope, mode, 'string')],
      },
    };
  }
  const chosen =
    call && ts.isPropertyAccessExpression(access) && access.name.text === 'test' ? choice(lowering, made) : undefined;
  if (chosen) {
    if (ts.isOptionalChain(call!) || call!.typeArguments || call!.arguments.length !== 1)
      return fail(node, 'Test a regular expression as in pattern.test(s)');
    return once(lowering, chosen.position(scope, mode), (at) =>
      once(
        lowering,
        { sort: 'string', expr: lowering.expected(call!.arguments[0]!, scope, mode, 'string') },
        (value) => {
          const tests = chosen.literals.map((literal): Expr => {
            const regex = parsed(literal.text, literal);
            return { kind: 'string', loc, method: 'test', regex, args: [value.expr] };
          });
          const expr = tests.reduceRight((rest, yes, i): Expr => {
            const test: Expr = {
              kind: 'binary',
              op: '===',
              left: at.expr,
              right: { kind: 'literal', value: i, loc },
              loc,
            };
            return { kind: 'conditional', test, yes, else: rest, loc };
          });
          return { sort: 'boolean', expr };
        },
      ),
    );
  }
  const tested = regexOf(access.expression, checker, lowering.constants);
  if (tested) {
    // A literal already escapes line breaks and delimiter slashes outside
    // character classes. Preserve its spelling without compiling a pattern.
    if (!call && ts.isPropertyAccessExpression(access) && access.name.text === 'source') {
      const value = tested.text.slice(1, tested.text.lastIndexOf('/'));
      return { sort: 'string', expr: { kind: 'literal', loc, value } };
    }
    if (
      !call ||
      !ts.isPropertyAccessExpression(access) ||
      access.name.text !== 'test' ||
      access.questionDotToken ||
      call.questionDotToken ||
      call.typeArguments ||
      call.arguments.length !== 1
    )
      fail(node, 'Only regex.test(s) with a regular expression literal and a string argument is supported');
    const regex = parsed(tested.text, access.expression);
    const args = [lowering.expected(call.arguments[0]!, scope, mode, 'string')];
    return { sort: 'boolean', expr: { kind: 'string', loc, method: 'test', regex, args } };
  }
  const format = call && ts.isPropertyAccessExpression(access) ? formatOf(access) : undefined;
  if (call && format && builtInText(call, checker)) {
    if (
      ts.isOptionalChain(call) ||
      call.typeArguments ||
      call.arguments.length > 1 ||
      call.arguments.some(ts.isSpreadElement)
    )
      fail(node, `Expected number.${format}() or number.${format}(digits)`);
    const receiver = lowering.expression(access.expression, scope, mode);
    const precision = call.arguments.at(0);
    const digits = precision && lowering.expression(precision, scope, mode);
    if (!numeric(receiver.sort) || (digits && !numeric(digits.sort)))
      fail(node, `${format} requires a numeric receiver and numeric precision`);
    // Without an argument, toFixed uses 0 digits, and the others use as many as the number needs.
    const none: Expr[] = format === 'toFixed' ? [{ kind: 'literal', loc, value: 0 }] : [];
    const args = [receiver.expr, ...(digits ? [digits.expr] : none)];
    return { sort: 'string', expr: { loc, kind: 'string', method: format, args } };
  }
  if (call && ts.isPropertyAccessExpression(access) && access.name.text === 'toString') {
    if (ts.isOptionalChain(call))
      fail(node, 'Optional chaining on toString() is unsupported. Compare the value with null or undefined first');
    const { expression: receiver } = access;
    const builtin = builtInText(call, checker);
    const fromAny = !call.arguments.length && !!(checker.getTypeAtLocation(receiver).flags & ts.TypeFlags.Any);
    const unsupported = 'Only toString() of a number, bigint, boolean or string is supported';
    if (!builtin && !fromAny) fail(node, unsupported);
    const value = lowering.expression(receiver, scope, mode);
    if (!builtin) {
      // A receiver typed as any may have been widened again at the call.
      // Keep the checked string conversion, which proves the receiver's tag.
      const expr = value.expr.kind === 'convert' && value.expr.target === 'unknown' ? value.expr.operand : value.expr;
      if (expr.kind === 'convert' && expr.target === 'string') return { sort: 'string', expr };
      fail(node, unsupported);
    }
    if (value.sort === 'unknown') fail(node, untested('toString()'));
    if (call.arguments.length) {
      const radix = call.arguments.length === 1 && literalIndex(unwrap(call.arguments[0]!), 36);
      if (!numeric(value.sort) || !radix || radix < 2)
        fail(node, 'Expected a number and a literal radix from 2 to 36 for toString');
      const args: Expr[] = [value.expr, { kind: 'literal', value: radix, loc }];
      return { sort: 'string', expr: { loc, kind: 'string', method: 'radixText', args } };
    }
    return { sort: 'string', expr: toText(value, receiver, fail) };
  }
  if (!stringType(receiverType(lowering, access))) {
    // Report the unsupported method in `s.split(',')[0]`, not the outer access.
    const inner = access.expression;
    if (
      ts.isCallExpression(inner) &&
      !lowering.parts.has(inner) &&
      ts.isPropertyAccessExpression(inner.expression) &&
      stringType(checker.getTypeAtLocation(inner.expression.expression))
    )
      lowering.expression(inner, scope, mode);
    return;
  }
  if (skips(lowering, access) || call?.questionDotToken) fail(node, 'Optional chaining on a method is unsupported');
  if (ts.isElementAccessExpression(access)) {
    const args = [
      lowering.expected(access.expression, scope, mode, 'string'),
      lowering.expected(access.argumentExpression, scope, mode, 'number'),
    ];
    // Missing s[i] and charAt's empty string both differ from any nonempty string literal.
    const compare = access.parent;
    if (
      ts.isIdentifier(access.expression) &&
      ts.isBinaryExpression(compare) &&
      (compare.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        compare.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken)
    ) {
      const other = compare.left === access ? compare.right : compare.left;
      if (ts.isStringLiteral(other) && other.text)
        return { sort: 'string', expr: { kind: 'string', loc, method: 'charAt', args } };
    }
    return { sort: 'string', expr: { kind: 'string', loc, method: 'index', args } };
  }
  const name = access.name.text;
  if (!call) {
    if (name !== 'length') fail(node, `String property ${name} is unsupported`);
    return integer(lowering, {
      kind: 'string',
      loc,
      method: 'length',
      args: [lowering.expected(access.expression, scope, mode, 'string')],
    });
  }
  if (name === 'split') return fail(node, splitForm);
  if (name === 'match') return fail(node, matchForm);
  if (name === 'search') {
    const literal = regexArgument(lowering, call) ?? fail(node, searchForm);
    const regex = parsed(withoutGlobal(literal), call.arguments[0]!);
    const match = exactMatch(regex);
    const value = match && fixedText(match);
    const args: Expr[] = [
      lowering.expected(access.expression, scope, mode, 'string'),
      { kind: 'literal', loc, value: value ?? regex },
    ];
    // The first match of a single text is its first occurrence.
    const found = value === undefined ? ({ method: 'search', regex } as const) : ({ method: 'indexOf' } as const);
    return integer(lowering, { kind: 'string', loc, args, ...found });
  }
  if (name === 'concat') {
    if (call.typeArguments || call.arguments.some(ts.isSpreadElement))
      fail(node, 'concat of a string needs its strings as separate arguments, as in s.concat(a, b)');
    const [first, ...rest] = [access.expression, ...call.arguments].map((part) =>
      lowering.expected(part, scope, mode, 'string'),
    ) as [Expr, ...Expr[]];
    return {
      sort: 'string',
      expr: rest.reduce((left, right) => ({ kind: 'binary', op: '+', left, right, loc }), first),
    };
  }
  if (name === 'toLocaleLowerCase' || name === 'toLocaleUpperCase') {
    if (call.typeArguments || call.arguments.length > 1) fail(node, `Invalid argument count for String method ${name}`);
    const { tag } = localeOf(lowering, node, call.arguments[0]);
    const receiver = lowering.expected(access.expression, scope, mode, 'string');
    // Engines have rules of their own for these languages only. In any other one, the result is that of toLowerCase.
    if (tag && !['az', 'el', 'hy', 'lt', 'nl', 'tr'].includes(new Intl.Locale(tag).language))
      return {
        sort: 'string',
        expr: { kind: 'string', loc, method: name.replace('Locale', '') as StringMethod, args: [receiver] },
      };
    const args: Expr[] = [receiver, { kind: 'literal', loc, value: tag }];
    return { sort: 'string', expr: { kind: 'string', loc, method: name, args } };
  }
  if (name === 'localeCompare') {
    const [other, ...locale] = call.arguments;
    if (!other || locale.length > 2 || call.typeArguments || ts.isSpreadElement(other))
      return fail(node, 'Invalid argument count for String method localeCompare');
    const { tag, options } = localeOf(lowering, node, ...locale);
    const args: Expr[] = [
      lowering.expected(access.expression, scope, mode, 'string'),
      lowering.expected(other, scope, mode, 'string'),
      { kind: 'literal', loc, value: `${tag} ${options}` },
    ];
    return integer(lowering, { kind: 'string', loc, method: name, args });
  }
  const shape = Object.hasOwn(stringMethods, name) ? stringMethods[name as StringMethod] : undefined;
  if (!shape) return fail(node, `String method ${name} is unsupported`);
  if (call.typeArguments || call.arguments.length < shape.required || call.arguments.length > shape.args.length)
    fail(node, `Invalid argument count for String method ${name}`);
  if (name === 'replace' || name === 'replaceAll') {
    const [first, given] = call.arguments as unknown as [ts.Expression, ts.Expression];
    const replacement = constantResult(given) ?? given;
    const called = givesFunction(lowering, replacement);
    const literal = regexOf(first, checker, lowering.constants);
    const global = !!literal && /g[a-z]*$/.test(literal.text);
    if (literal && name === 'replaceAll' && !global) fail(first, 'replaceAll throws a TypeError without the g flag');
    const around = called ? aroundMatch(lowering, replacement, scope, mode) : undefined;
    if (called && !around) {
      const outside = aroundCapture(lowering, call, scope, mode);
      if (!outside)
        return fail(
          replacement,
          'In a contract, a callback or an optional chain, a function as the replacement is supported only as (match) => open + match + close, where each other part is a string literal or a variable',
        );
      const args: Expr[] = [lowering.expected(access.expression, scope, mode, 'string'), ...outside.texts];
      return { sort: 'string', expr: { loc, kind: 'string', method: 'replaceCapture', args, regex: outside.regex } };
    }
    if (literal && !called) {
      const regex = parsed(global ? withoutGlobal(literal) : literal.text, first);
      const text = written(lowering, replacement);
      const sample: Expr = { kind: 'literal', value: '', loc };
      if (replaceFirst(regex, sample, sample, text, global)) {
        const source = { sort: 'string', expr: lowering.expected(access.expression, scope, mode, 'string') } as const;
        const value = { sort: 'string', expr: lowering.expected(replacement, scope, mode, 'string') } as const;
        return once(lowering, source, (s) =>
          once(lowering, value, (v) => ({ sort: 'string', expr: replaceFirst(regex, s.expr, v.expr, text, global)! })),
        );
      }
    }
    const by = called ? undefined : written(lowering, replacement);
    const plain = by !== undefined && !by.includes('$');
    let pattern = literal && patternOf(lowering, first, global, plain ? 'captures ignored' : 'captures');
    // For a match that is always the same text, `$&` and `$1` are constants too.
    const match = pattern?.match && fixedText(pattern.match);
    const only = pattern ? (pattern.regex === undefined ? pattern.text : match) : written(lowering, first);
    const fixed =
      by === undefined || plain || only === undefined ? undefined : fixedReplacement(only, by, pattern?.regex);
    const known = fixed?.includes('$') ? undefined : fixed;
    if (pattern && known !== undefined) pattern = { text: only! };
    if (pattern || around || known !== undefined) {
      const operands: Expr[] = [
        lowering.expected(access.expression, scope, mode, 'string'),
        pattern ? { kind: 'literal', loc, value: pattern.text } : lowering.expected(first, scope, mode, 'string'),
        ...(around ?? [
          known === undefined
            ? lowering.expected(replacement, scope, mode, 'string')
            : ({ kind: 'literal', loc, value: known } as const),
        ]),
      ];
      const regex = pattern?.regex;
      const method = global ? 'replaceAll' : (name as StringMethod);
      return { sort: 'string', expr: { kind: 'string', loc, method, args: operands, ...(regex && { regex }) } };
    }
  }
  if (name.startsWith('pad') && call.arguments[1] && written(lowering, call.arguments[1])?.length !== 1)
    fail(call.arguments[1], `String method ${name} needs a string literal of one code unit to pad with`);
  if (name === 'normalize' && call.arguments[0] && !normalForms.includes(written(lowering, call.arguments[0]) ?? ''))
    fail(
      call.arguments[0],
      `String method normalize needs one of the string literals ${normalForms.join(', ')} as the form. Any other text throws a RangeError`,
    );
  const count = name === 'repeat' ? literalIndex(call.arguments[0]!, maxRepeat) : undefined;
  if (name === 'repeat' && count === undefined && written(lowering, access.expression) === undefined)
    fail(node, `repeat needs a string literal to repeat, or a literal count of at most ${maxRepeat}`);
  const receiver = lowering.expected(access.expression, scope, mode, 'string');
  const args = call.arguments.map((arg, i): Expr =>
    count === undefined
      ? lowering.expected(constantResult(arg) ?? arg, scope, mode, shape.args[i]!)
      : { kind: 'literal', loc, value: count },
  );
  const expr: Expr = { kind: 'string', loc, method: name as StringMethod, args: [receiver, ...args] };
  return shape.result === 'number' ? integer(lowering, expr) : { sort: shape.result, expr };
}

/**
 * The language tag and the options, as JSON, of a call such as `a.localeCompare(b, 'en', { numeric: true })`. The tag is ''
 * for the language of the host. Both have to be constants, because others can throw a RangeError.
 */
function localeOf(lowering: Lowering, node: ts.Node, locale?: ts.Expression, given?: ts.Expression) {
  const missing = (arg?: ts.Expression) =>
    !arg ||
    (ts.isIdentifier(arg) &&
      arg.text === 'undefined' &&
      !lowering.checker.getSymbolAtLocation(arg)?.declarations?.length);
  const tag = missing(locale) ? undefined : written(lowering, locale);
  if (tag === undefined && !missing(locale))
    return fail(locale!, 'Expected a language as a string literal, such as "en", or undefined');
  const options: Record<string, string | boolean> = {};
  const form = 'Expected the options as an object literal with constant values, such as { numeric: true }';
  const literal = given && unwrap(given);
  if (literal && !missing(literal)) {
    if (!ts.isObjectLiteralExpression(literal)) return fail(literal, form);
    for (const field of literal.properties) {
      if (!ts.isPropertyAssignment(field) || !ts.isIdentifier(field.name)) return fail(field, form);
      const value = unwrap(field.initializer);
      const text = written(lowering, value);
      if (text === undefined && value.kind !== ts.SyntaxKind.TrueKeyword && value.kind !== ts.SyntaxKind.FalseKeyword)
        return fail(field, form);
      options[field.name.text] = text ?? value.kind === ts.SyntaxKind.TrueKeyword;
    }
  }
  try {
    Intl.Collator(tag, options as Intl.CollatorOptions);
  } catch (error) {
    return fail(node, `This call throws a RangeError: ${(error as Error).message}`);
  }
  return { tag: tag ?? '', options: JSON.stringify(options, Object.keys(options).toSorted()) };
}

/** The built-in string iterator, consumed by next() or Array.from. */
export const isMatchAll = (
  node: ts.Expression,
  checker: ts.TypeChecker,
): node is ts.CallExpression & { expression: ts.PropertyAccessExpression } =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === 'matchAll' &&
  stringType(checker.getTypeAtLocation(node.expression.expression));

/** The pattern of `s.matchAll(/a/g)` without the g flag. All of its matches are visited, so they need not be known exactly. */
export function matchAllLiteral(
  value: ts.CallExpression & { expression: ts.PropertyAccessExpression },
  checker: ts.TypeChecker,
): { regex: string; literal: ts.RegularExpressionLiteral } {
  const declarations = checker.getSymbolAtLocation(value.expression.name)?.declarations;
  if (ts.isOptionalChain(value) || !declarations?.length || !declarations.every(builtIn))
    return fail(value, 'Expected the built-in String.matchAll method');
  const [argument] = value.arguments;
  const literal = argument && unwrap(argument);
  if (!literal || value.arguments.length !== 1 || !ts.isRegularExpressionLiteral(literal))
    return fail(
      value,
      'matchAll needs a regular expression literal in the call. Another object can have a lastIndex or a matcher of its own',
    );
  if (!/g[a-z]*$/.test(literal.text)) return fail(literal, 'matchAll throws a TypeError without the g flag');
  return { regex: parsed(withoutGlobal(literal), literal), literal };
}

/** The same for an iterator, whose matches are found one after the other. */
export function matchAllPattern(
  value: ts.CallExpression & { expression: ts.PropertyAccessExpression },
  checker: ts.TypeChecker,
): string {
  const { regex, literal } = matchAllLiteral(value, checker);
  let match: Match;
  try {
    match = parseMatch(regex);
  } catch (error) {
    return fail(literal, (error as Error).message);
  }
  if (match.start || match.end) return fail(literal, 'matchAll needs a regular expression without ^ and $');
  return regex;
}

/** Consume a fresh match iterator immediately. Only the whole match is visible to this mapper. */
export function mappedMatchLengths(
  lowering: Lowering,
  call: ts.CallExpression,
  scope: Scope,
  mode: Mode,
  target?: ArraySort,
): { sort: ArraySort; expr: Expr } | undefined {
  const { checker } = lowering;
  const [input, mapper] = call.arguments;
  if (!input || !isMatchAll(input, checker)) return;
  const source = input.expression.expression;
  const regex = matchAllPattern(input, checker);
  const message = 'Map each match to its length with m => m[0].length';
  if (
    !mapper ||
    !ts.isArrowFunction(mapper) ||
    mapper.modifiers?.length ||
    mapper.parameters.length !== 1 ||
    ts.isBlock(mapper.body)
  )
    return fail(call, message);
  const p = mapper.parameters[0]!;
  const body = unwrap(mapper.body);
  if (
    p.dotDotDotToken ||
    p.initializer ||
    !ts.isIdentifier(p.name) ||
    !ts.isPropertyAccessExpression(body) ||
    body.name.text !== 'length'
  )
    return fail(mapper, message);
  const item = body.expression;
  if (
    !ts.isElementAccessExpression(item) ||
    !ts.isNumericLiteral(item.argumentExpression) ||
    item.argumentExpression.text !== '0' ||
    !ts.isIdentifier(item.expression) ||
    !checker.getSymbolAtLocation(p.name) ||
    checker.getSymbolAtLocation(item.expression) !== checker.getSymbolAtLocation(p.name)
  )
    return fail(mapper, message);
  const operand = lowering.expected(source, scope, mode, 'string');
  const floating = target === 'float64[]';
  return {
    sort: floating ? 'float64[]' : 'number[]',
    expr: { kind: 'matchLengths', operand, regex, floating, loc: location(call) },
  };
}
