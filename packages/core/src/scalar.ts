import ts from 'typescript';
import { assignmentUnsupported, commaUnsupported } from './unsupported-styles.js';
import type { Expr, Kind, Location, Scalar, Sort } from '@verifyscript/ir';
import { isGeneric, isNullable, nullable, sortParts, wholeType, testFirst } from '@verifyscript/ir';
import type { ClassRef } from './methods.js';
import type { MapType } from './lower-maps.js';
import type { ViewName } from './lower-views.js';
import type { NullableDomain } from './null-guard.js';

const binaryOperators = {
  [ts.SyntaxKind.PlusToken]: '+',
  [ts.SyntaxKind.MinusToken]: '-',
  [ts.SyntaxKind.AsteriskToken]: '*',
  [ts.SyntaxKind.SlashToken]: '/',
  [ts.SyntaxKind.PercentToken]: '%',
  [ts.SyntaxKind.LessThanToken]: '<',
  [ts.SyntaxKind.LessThanEqualsToken]: '<=',
  [ts.SyntaxKind.GreaterThanToken]: '>',
  [ts.SyntaxKind.GreaterThanEqualsToken]: '>=',
  [ts.SyntaxKind.EqualsEqualsEqualsToken]: '===',
  [ts.SyntaxKind.ExclamationEqualsEqualsToken]: '!==',
  [ts.SyntaxKind.EqualsEqualsToken]: '==',
  [ts.SyntaxKind.ExclamationEqualsToken]: '!=',
  [ts.SyntaxKind.AmpersandToken]: '&',
  [ts.SyntaxKind.AmpersandAmpersandToken]: '&&',
  [ts.SyntaxKind.BarToken]: '|',
  [ts.SyntaxKind.BarBarToken]: '||',
  [ts.SyntaxKind.CaretToken]: '^',
  [ts.SyntaxKind.LessThanLessThanToken]: '<<',
  [ts.SyntaxKind.GreaterThanGreaterThanToken]: '>>',
  [ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken]: '>>>',
} as const;

export interface Typed {
  expr: Expr;
  sort: Sort;
  /** The kinds that a value of a type with several kinds can have here for TypeScript. The engine has not proved that. */
  kinds?: Kind[];
  /** What is known of a reference. Without it, the reference can only be compared. */
  object?: ObjectType;
}
/** A reference to an instance of a class, an array of numbers or objects, or a sequence of records. Only methods have them. */
export interface ObjectType {
  type?: ClassRef;
  /** The possible classes, if there is more than one. */
  union?: ClassRef[];
  /** Whether a type can also name a number. NaN is not equal to itself, unlike an object. */
  unsure?: true;
  /** Set if a value of the type is certainly null or an object, so that only null is false in a test. */
  known?: true;
  array?: true;
  /** The class of the elements of an array of objects. */
  elements?: ClassRef;
  /** The numeric type of the elements of an array of numbers, if it says more than `number`. */
  items?: string;
  /** An array of records that a contract declares. See lower-sequences.ts. */
  sequence?: true;
  /** A typed array. See lower-views.ts. */
  view?: ViewName;
  /** A Map, a Set, a WeakMap or a WeakSet in a field. See lower-maps.ts. */
  map?: MapType;
  /** The field of an object without a declared class, which a contract uses as the owner of a view. */
  /** `browser` says that a field of a browser object holds the owner. */
  field?: { owner?: ClassRef; key: string; browser?: true };
  /** Set for a result that is null, undefined or an unknown value. Its value is the kind of a `Nullish`. */
  missing?: NullableDomain;
  /** The null object stands for this value of a parameter. Any use but a test has to prove that there is an object. */
  nil?: 'null' | 'undefined';
  /** How the object is reached from a parameter at entry, such as `this.center`. */
  path?: string;
}

type Numeric = 'number' | 'float64' | 'float32';
export function numeric(sort: Sort): sort is Numeric {
  return sort === 'number' || sort === 'float64' || sort === 'float32';
}

// The sort that each expression of a program was converted to, except where only null or undefined was added or
// excluded. The compiled contracts have to repeat these conversions.
export const conversions = new WeakMap<ts.Node, Sort>();

export function convert(
  value: Typed,
  sort: Sort,
  node: ts.Node,
  fail: (node: ts.Node, message: string) => never,
): Expr {
  if (value.sort === sort || (value.sort === 'float32' && sort === 'float64')) return value.expr;
  if (value.sort === 'unknown')
    return fail(node, `Expected ${sort}, got a value that can have another type. ${testFirst}`);
  if (sort === 'unknown') {
    // TypeScript only assumes the type of `x.length`, and nothing relies on it here.
    if (value.expr.kind === 'convert' && value.expr.operand.kind === 'lengthOf') return value.expr.operand;
    const { base, ...nil } = sortParts(value.sort);
    if (base === 'object') fail(node, mismatch(sort, value.sort));
    // Every number is a binary64 value there.
    const operand = base && numeric(base) ? convert(value, nullable('float64', nil), node, fail) : value.expr;
    return { kind: 'convert', target: sort, operand, loc: value.expr.loc };
  }
  if (isNullable(value.sort) || isNullable(sort)) {
    const from = sortParts(value.sort);
    const to = sortParts(sort);
    const extra = (from.null && !to.null) || (from.undefined && !to.undefined);
    if (extra) fail(node, `Expected ${sort}, got ${value.sort}` + (from.base ? '. ' + compareFirst : ''));
    if (from.base && to.base !== from.base && !(numeric(from.base) && to.base && numeric(to.base)))
      fail(node, mismatch(sort, value.sort));
    if (isNullable(value.sort) && from.base && to.base !== from.base) conversions.set(node, sort);
    const operand = isNullable(value.sort) ? value.expr : convert(value, to.base!, node, fail);
    return { kind: 'convert', target: sort as Exclude<Sort, 'object'>, operand, loc: value.expr.loc };
  }
  if (!numeric(value.sort) || !numeric(sort)) fail(node, mismatch(sort, value.sort));
  conversions.set(node, sort);
  return { kind: 'convert', target: sort, operand: value.expr, loc: value.expr.loc };
}
const compareFirst = 'Compare it with null or undefined first';
/** Some operators run code of an object, and the others depend on the type. */
export const untested = (operation: string) =>
  `${operation} is unsupported on a value of type unknown or any, or of a union such as string | number. ${testFirst}`;
/** The sort of a value that has one of two sorts. */
export function common(a: Sort, b: Sort, node: ts.Node, fail: (node: ts.Node, message: string) => never): Sort {
  if (a === b) return a;
  // Converting to it rejects the values that it cannot hold.
  if (a === 'unknown' || b === 'unknown') return 'unknown';
  if (numeric(a) && numeric(b)) return 'float64';
  if ((isNullable(a) || isNullable(b)) && a !== 'object' && b !== 'object') {
    const [x, y] = [sortParts(a), sortParts(b)];
    const base = x.base && y.base ? common(x.base, y.base, node, fail) : (x.base ?? y.base);
    return nullable(base, { null: x.null || y.null, undefined: x.undefined || y.undefined });
  }
  fail(node, mismatch(a, b));
}
/** The same where both values can be the result, which then has several kinds, as in `c ? 'auto' : 1`. */
export function either(a: Sort, b: Sort, node: ts.Node, fail: (node: ts.Node, message: string) => never): Sort {
  const [x, y] = [sortParts(a).base, sortParts(b).base];
  const kinds = x && y && kindOf(x) !== kindOf(y);
  return kinds && ![x, y].some((base) => base === 'object' || isGeneric(base)) ? 'unknown' : common(a, b, node, fail);
}
/** The types of an object that can also be a scalar for TypeScript. */
const scalarTypes = (object?: ObjectType) => [object?.type, ...(object?.union ?? [])].filter((type) => type?.scalar);
export const canBeNaN = (object?: ObjectType) => scalarTypes(object).some((type) => type?.scalar === 'number');
export const canBeFalseScalar =
  "TypeScript accepts values such as '' and 0 for the type of this object, which are false here. Compare it with null or undefined instead";
export const notItself =
  'TypeScript accepts NaN for the type of this object, and NaN does not equal itself. Give the type a required field that no number has';
/** Whether a value is true where JavaScript only tests it. False are '', 0, -0, NaN, 0n, null, undefined and false. */
export function truth(
  { sort, expr, object }: Typed,
  node: ts.Node,
  fail: (node: ts.Node, message: string) => never,
): Expr {
  if (sort === 'boolean') return expr;
  if (scalarTypes(object).length) fail(node, canBeFalseScalar);
  if (object?.known)
    return { kind: 'binary', op: '!==', left: expr, right: { kind: 'null', loc: expr.loc }, loc: expr.loc };
  if (sort === 'object') fail(node, 'An object is unsupported as a condition. Compare it with null or undefined');
  if (isGeneric(sortParts(sort).base)) {
    if (!isNullable(sort)) fail(node, opaque('A condition', sort));
    return { loc: expr.loc, kind: 'unary', op: '!!', operand: convert({ sort, expr }, 'unknown', node, fail) };
  }
  const { loc } = expr;
  const zero = sort === 'string' ? '' : sort === 'bigint' ? 0n : sort === 'number' ? 0 : undefined;
  if (zero === undefined) return { loc, kind: 'unary', op: '!!', operand: expr };
  return { loc, kind: 'binary', op: '!==', left: expr, right: { loc, kind: 'literal', value: zero } };
}
/** ToNumber of a boolean evaluates the operand once and always gives a positive zero or one. */
function digit({ expr }: Typed): Expr {
  const { loc } = expr;
  return {
    loc,
    kind: 'conditional',
    test: expr,
    yes: { kind: 'literal', value: 1, loc },
    else: { kind: 'literal', value: 0, loc },
  };
}

// Keep scalar operators and sort checks identical in source and pack predicates.
export function scalar(
  node: ts.Expression,
  loc: Location,
  float64: boolean,
  mixed: boolean,
  expression: (node: ts.Expression) => Typed,
  condition: (node: ts.Expression) => Expr,
  fail: (node: ts.Node, message: string) => never,
  exactDivision = false,
  requires?: Expr[],
): Typed | undefined {
  if (ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node)) return expression(node.expression);
  if (ts.isBigIntLiteral(node)) {
    return {
      sort: 'bigint',
      expr: { loc, kind: 'literal', value: BigInt(node.text.slice(0, -1)) },
    };
  }
  if (ts.isNumericLiteral(node)) {
    const value = Number(node.text);
    if (!float64 && !Number.isSafeInteger(value)) fail(node, 'Only safe integer literals are supported. Try --float64');
    const raw = node.getText().replaceAll('_', '');
    const integral = /^(?:[0-9]+|0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+)$/.test(raw);
    if (mixed && integral && (!Number.isFinite(value) || BigInt(raw) !== BigInt(value)))
      fail(node, 'Integer literal loses precision in binary64. Use bigint or an explicitly rounded value');
    const floating = float64 && (!mixed || !integral || !Number.isSafeInteger(value));
    return { sort: floating ? 'float64' : 'number', expr: { loc, kind: 'literal', value, floating } };
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
    return {
      sort: 'boolean',
      expr: { loc, kind: 'literal', value: node.kind === ts.SyntaxKind.TrueKeyword },
    };
  }
  if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && compoundOperator(node.operator))
    fail(
      node,
      `Unsupported ${ts.tokenToString(node.operator)} as a value, except at the start of a while condition or in an index. Update ${node.operand.getText()} in its own statement`,
    );
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
    return { sort: 'boolean', expr: { loc, kind: 'unary', op: '!', operand: condition(node.operand) } };
  if (ts.isPrefixUnaryExpression(node)) {
    const value = expression(node.operand);
    const { sort, expr: operand } = value;
    const op = ts.tokenToString(node.operator);
    if (sort === 'object') fail(node, references);
    if (sort === 'unknown' && op === '+') return { sort: 'float64', expr: convertAny(operand, 'float64') };
    if (sort === 'unknown') fail(node, untested(op!));
    const number = op === '+' && optionalNumber(value);
    if (number) return number;
    if (isNullable(sort)) fail(node, `Expected a value for ${op}, got ${sort}. ${compareFirst}`);
    if (isGeneric(sort)) fail(node, opaque(op!, sort));
    if (op === '~') {
      if (!numeric(sort)) fail(node, wordOperands);
      return word({ loc, kind: 'unary', op, operand }, float64 && !mixed);
    }
    if (op === '+' && sort === 'boolean') return word(digit({ sort, expr: operand }), float64 && !mixed);
    // `+text` is `Number(text)`.
    if (op === '+' && sort === 'string')
      return { sort: 'float64', expr: { kind: 'coerce', loc, to: 'float64', operand, text: true } };
    // It converts to a number, and this is one.
    if (op === '+' && numeric(sort)) return { sort, expr: operand };
    if (sort === 'string' || sort === 'boolean' || op !== '-') fail(node, 'Unsupported unary operation');
    return { sort, expr: { loc, kind: 'unary', op: op!, operand } };
  }
  if (ts.isBinaryExpression(node)) {
    const op = binaryOperators[node.operatorToken.kind as keyof typeof binaryOperators];
    if (node.operatorToken.kind === ts.SyntaxKind.InKeyword)
      fail(
        node.operatorToken,
        'The operator in is supported only for a lookup table. For another object, compare its tag, or an optional field with undefined',
      );
    if (node.operatorToken.kind === ts.SyntaxKind.CommaToken) fail(node, commaUnsupported);
    if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken) fail(node.operatorToken, assignmentUnsupported);
    if (!op) fail(node.operatorToken, `Unsupported binary operator ${node.operatorToken.getText()}`);
    return binary(
      node,
      loc,
      op,
      node.left,
      expression(node.left),
      node.right,
      expression(node.right),
      float64,
      mixed,
      fail,
      exactDivision,
      requires,
    );
  }
  if (ts.isConditionalExpression(node)) {
    const test = condition(node.condition);
    const a = expression(node.whenTrue),
      b = expression(node.whenFalse);
    const sort = either(a.sort, b.sort, node, fail);
    const [one, two] = [a.object, b.object];
    // ponytail: compares names, so a class that only one of two files declares is unsupported.
    if (sort === 'object' && !(one?.type && one.type.name === two?.type?.name && one.type.file === two.type.file))
      fail(node, references);
    const yes = convert(a, sort, node.whenTrue, fail),
      other = convert(b, sort, node.whenFalse, fail);
    const object = one && { type: one.type, path: one.path === two?.path ? one.path : undefined };
    return { sort, expr: { loc, kind: 'conditional', test, yes, else: other }, ...(object && { object }) };
  }
}

export const parameterName = (sort: string) => sort.replace(/^<(\S+?)(?: .*)?>.*$/, '$1');
const mismatch = (wanted: Sort, got: Sort) =>
  `Expected ${wanted}, got ${got}` +
  ([wanted, got].some((sort) => isGeneric(sortParts(sort).base))
    ? '. A value of a type parameter can be of any type, so it only fits the same parameter. Compare it with null or undefined, or give the parameter a constraint that is one scalar type, such as T extends string'
    : '');
/** A value of a type parameter can be of any type, and an operator can even run its code. */
export const opaque = (operation: string, sort: Sort) =>
  `${operation} is unsupported on a value of the type parameter ${parameterName(sort)}. It supports ===, !==, ??, Object.is, Number.isNaN and a comparison with null or undefined. For more, give the parameter a constraint that is one scalar type, such as T extends string`;
const references = 'Objects support only === and !==';
export const wordOperators = ['&', '|', '^', '<<', '>>', '>>>'];
const wordOperands =
  'Bitwise operators require number operands. A bigint supports & with a low-bit mask, and << and >> with a count from 0n to 1024n';
/** The result of a 32-bit operator, which is an integer. Without mixed arithmetic every number is binary64. */
export function word(expr: Expr, floating: boolean): Typed {
  if (!floating) return { sort: 'number', expr };
  return { sort: 'float64', expr: { loc: expr.loc, kind: 'convert', target: 'float64', operand: expr } };
}

/** Whether a dividend rounds to an integer, or the preconditions say that it or a term of its sum is one. */
function dividesWhole(e: Expr, requires?: Expr[]): boolean {
  if (e.kind === 'math') return ['round', 'trunc', 'floor', 'ceil'].includes(e.method);
  if (!requires) return false;
  const whole = (term: Expr): boolean =>
    (term.kind === 'var' && !!wholeType(term.name, requires)) ||
    (term.kind === 'math' && dividesWhole(term)) ||
    // An integer that is widened for the sum, such as another remainder.
    (term.kind === 'convert' && !term.message && term.operand.kind !== 'literal') ||
    (term.kind === 'binary' && (term.op === '+' || term.op === '-') && (whole(term.left) || whole(term.right)));
  return e.kind !== 'convert' && whole(e);
}

const compoundOperators = {
  [ts.SyntaxKind.PlusEqualsToken]: '+',
  [ts.SyntaxKind.MinusEqualsToken]: '-',
  [ts.SyntaxKind.AsteriskEqualsToken]: '*',
  [ts.SyntaxKind.SlashEqualsToken]: '/',
  [ts.SyntaxKind.PercentEqualsToken]: '%',
  [ts.SyntaxKind.AmpersandEqualsToken]: '&',
  [ts.SyntaxKind.BarEqualsToken]: '|',
  [ts.SyntaxKind.CaretEqualsToken]: '^',
  [ts.SyntaxKind.LessThanLessThanEqualsToken]: '<<',
  [ts.SyntaxKind.GreaterThanGreaterThanEqualsToken]: '>>',
  [ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken]: '>>>',
} as const;
/** The operator `x op= e` (or `x++`/`x--`) desugars to, if supported. */
export function compoundOperator(kind: ts.SyntaxKind): string | undefined {
  if (kind === ts.SyntaxKind.PlusPlusToken) return '+';
  if (kind === ts.SyntaxKind.MinusMinusToken) return '-';
  return compoundOperators[kind as keyof typeof compoundOperators];
}

/**
 * ToString of a string, boolean, safe integer or bigint. Integers print as exact
 * decimal, so binary64 values must be proved safe integers. Fractions,
 * exponents, NaN and infinities are not modeled.
 */
export function toText(value: Typed, node: ts.Node, fail: (node: ts.Node, message: string) => never): Expr {
  if (value.sort === 'string') return value.expr;
  if (value.sort === 'object') fail(node, references);
  if (value.sort === 'unknown' && !value.kinds) return convertAny(value.expr, 'string');
  if (value.sort === 'unknown' || (isNullable(value.sort) && value.kinds)) return anyText(value.expr, value.kinds!);
  if (isGeneric(value.sort)) fail(node, opaque('Conversion to string', value.sort));
  if (isNullable(value.sort)) fail(node, `Conversion of ${value.sort} to string is unsupported. ${compareFirst}`);
  const { loc } = value.expr;
  const literal = (text: string): Expr => ({ loc, kind: 'literal', value: text });
  if (value.sort === 'boolean')
    return { loc, kind: 'conditional', test: value.expr, yes: literal('true'), else: literal('false') };
  const operand: Expr =
    value.sort === 'number' || value.sort === 'bigint'
      ? value.expr
      : {
          loc,
          kind: 'convert',
          target: 'number',
          operand: value.expr,
          message: 'Number to string conversion requires a safe integer',
        };
  return { loc, kind: 'string', method: 'String', args: [operand] };
}

/** The text of a value that has one of these kinds. */
function anyText(operand: Expr, kinds: Kind[]): Expr {
  const { loc } = operand;
  const value: Expr = { kind: 'var', name: '__verifyscript_text', loc };
  const literal = (text: string): Expr => ({ kind: 'literal', value: text, loc });
  const as = (sort: Scalar): Expr => {
    const message = `Conversion to string requires a value of type ${kinds.map(kindOf).join(' | ')}`;
    const expr: Expr = { kind: 'convert', target: sort, operand: value, message, loc };
    return toText({ sort, expr }, undefined!, () => {
      throw new Error('Expected a scalar');
    });
  };
  const scalars = kinds.filter((kind) => kind !== 'null' && kind !== 'undefined');
  const [last = 'float64', ...others] = scalars as Scalar[];
  const texts = [
    ...others.map((kind): [is: Expr, text: Expr] => [
      { kind: 'test', test: 'typeof', of: kindOf(kind), operand: value, loc },
      as(kind),
    ]),
    ...([null, undefined] as const)
      .filter((nil) => kinds.includes(`${nil}`))
      .map((nil): [is: Expr, text: Expr] => [
        { kind: 'binary', op: '===', left: value, right: { kind: 'literal', value: nil, loc }, loc },
        literal(`${nil}`),
      ]),
  ];
  // The last conversion obliges the value to have the only kind that is left.
  return choice(operand, value, texts, as(last));
}

/** `Number(x)` or `String(x)` of a value that can be anything. Only the engine knows whether it can be an object here. */
export function convertAny(operand: Expr, to: 'float64' | 'string', primitive = false): Expr {
  const { loc } = operand;
  const value = operand.kind === 'var' ? operand : ({ kind: 'var', name: '__verifyscript_any', loc } as const);
  const is = (of: string): Expr => ({ kind: 'test', test: 'typeof', of, operand: value, loc });
  const as = (sort: Scalar): Typed => ({ sort, expr: { kind: 'convert', target: sort, operand: value, loc } });
  const isNil = (nil: null | undefined): Expr => {
    return { kind: 'binary', op: '===', left: value, right: { kind: 'literal', value: nil, loc }, loc };
  };
  const number = (n: number): Expr => ({ kind: 'literal', value: n, floating: true, loc });
  const text = (sort: Scalar) =>
    toText(as(sort), undefined!, () => {
      throw new Error('Expected a scalar');
    });
  const last: Expr = { kind: 'coerce', to, operand: value, loc, ...(primitive && { primitive: true }) };
  const results: [is: Expr, result: Expr][] =
    to === 'string'
      ? [
          [is('string'), as('string').expr],
          [is('boolean'), text('boolean')],
          [is('bigint'), text('bigint')],
          [{ kind: 'math', method: 'isSafeInteger', args: [value], loc }, text('float64')],
          [isNil(null), { kind: 'literal', value: 'null', loc }],
          [isNil(undefined), { kind: 'literal', value: 'undefined', loc }],
        ]
      : [
          [is('number'), as('float64').expr],
          [is('boolean'), { kind: 'conditional', test: as('boolean').expr, yes: number(1), else: number(0), loc }],
          [isNil(null), number(0)],
          [isNil(undefined), number(NaN)],
        ];
  return choice(operand, value, results, last);
}

/** What JavaScript makes of a text that can be null or undefined, which count as `none(value)`. Undefined for other sorts. */
function ofOptionalText({ sort, expr }: Typed, of: (text: Expr) => Expr, none: (nil: null | undefined) => Expr) {
  const { base, ...nil } = sortParts(sort);
  if (base !== 'string' || !isNullable(sort)) return;
  const { loc } = expr;
  const value = { kind: 'var', name: '__verifyscript_optional', loc } as const;
  const results = ([null, undefined] as const)
    .filter((none) => nil[`${none}`])
    .map((nil): [is: Expr, result: Expr] => [
      { kind: 'binary', op: '===', left: value, right: { kind: 'literal', value: nil, loc }, loc },
      none(nil),
    ]);
  return choice(expr, value, results, of({ kind: 'convert', target: 'string', operand: value, loc }));
}

/** `Number(x)` or `+x` of a text that can be null, which gives 0, or undefined, which gives NaN. */
export function optionalNumber(value: Typed): Typed | undefined {
  const { loc } = value.expr;
  const expr = ofOptionalText(
    value,
    (operand) => ({ kind: 'coerce', to: 'float64', operand, text: true, loc }),
    (nil) => ({ kind: 'literal', value: Number(nil), floating: true, loc }),
  );
  return expr && { sort: 'float64', expr };
}

/** The text that `parseFloat(x)` and `parseInt(x)` read. */
export const parsedText = (value: Typed): Expr | undefined =>
  ofOptionalText(
    value,
    (text) => text,
    (nil) => ({ kind: 'literal', value: String(nil), loc: value.expr.loc }),
  );

/** The first of these results whose test holds for a value, which is evaluated once. */
function choice(operand: Expr, value: Expr & { kind: 'var' }, results: [is: Expr, result: Expr][], last: Expr): Expr {
  const { loc } = operand;
  const body = results.reduceRight<Expr>(
    (other, [test, yes]) => ({ kind: 'conditional', test, yes, else: other, loc }),
    last,
  );
  return value === operand ? body : { kind: 'binding', name: value.name, value: operand, body, loc };
}

const kindOf = (base: Sort) => (numeric(base) ? 'number' : base);

/** Compare two names whose values may be numbers or strings. A string
 * comparison is lexicographic only if both operands are strings.
 */
function orderedNames(left: Expr, right: Expr, op: string, loc: Location): Typed {
  const text = (operand: Expr): Expr => ({ kind: 'test', test: 'typeof', of: 'string', operand, loc });
  const string = (operand: Expr): Expr => ({ kind: 'convert', target: 'string', operand, loc });
  const number = (operand: Expr): Expr => ({
    kind: 'conditional',
    test: text(operand),
    yes: { kind: 'coerce', to: 'float64', operand: string(operand), text: true, loc },
    else: {
      kind: 'convert',
      target: 'float64',
      operand,
      message: 'Ordering requires a number or string. Test the type first',
      loc,
    },
    loc,
  });
  return {
    sort: 'boolean',
    expr: {
      kind: 'conditional',
      test: { kind: 'binary', op: '&&', left: text(left), right: text(right), loc },
      yes: { kind: 'binary', op, left: string(left), right: string(right), loc },
      else: { kind: 'binary', op, left: number(left), right: number(right), loc },
      loc,
    },
  };
}

/** Type and lower `a op b`; shared by binary expressions and desugared compound assignments. */
export function binary(
  node: ts.Node,
  loc: Location,
  operator: string,
  leftNode: ts.Expression,
  first: Typed,
  rightNode: ts.Expression,
  second: Typed,
  float64: boolean,
  mixed: boolean,
  fail: (node: ts.Node, message: string) => never,
  exactDivision = false,
  requires?: Expr[],
): Typed {
  const operand = (value: Typed) =>
    operator === '-' && value.sort === 'boolean' ? word(digit(value), float64 && !mixed) : value;
  const a = operand(first);
  const b = operand(second);
  if (/^[<>]=?$/.test(operator) && (a.sort === 'unknown' || b.sort === 'unknown')) {
    // A typeof precondition can already have selected a conversion for one name.
    // Keep its proof obligation when comparing it with an unrefined operand.
    const name = ({ expr, sort }: Typed) =>
      (sort === 'unknown' && expr.kind === 'var') ||
      ((sort === 'float64' || sort === 'string') && expr.kind === 'convert' && expr.operand.kind === 'var');
    if (name(a) && name(b))
      return orderedNames(convert(a, 'unknown', leftNode, fail), convert(b, 'unknown', rightNode, fail), operator, loc);
  }
  // Only null and undefined compare with == without a conversion.
  const loose = /^[!]?==?$/.test(operator) && operator.length === 2 && [a, b].some(({ sort }) => !sortParts(sort).base);
  // With a string, + makes text of the other operand.
  const known =
    /^[!=]==$/.test(operator) || loose || (operator === '+' && [a, b].some(({ sort }) => sort === 'string'));
  if ([a, b].some(({ sort }) => sort === 'unknown') && !known && operator !== '&&' && operator !== '||')
    fail(node, untested(operator));
  const [one, two] = [a, b].map(({ sort }) => sortParts(sort).base);
  if ((operator === '==' || operator === '!=') && one && two && one !== two && !(numeric(one) && numeric(two)))
    if (![one, two].some((base) => isGeneric(base) || base === 'unknown'))
      fail(
        node,
        `${operator} between ${kindOf(one)} and ${kindOf(two)} is unsupported, because it converts a value. Convert it yourself, and use ${operator}=`,
      );
  if ((operator === '&&' || operator === '||') && (a.sort !== 'boolean' || b.sort !== 'boolean')) {
    const { base, ...nil } = sortParts(a.sort);
    if (a.sort === 'object' || b.sort === 'object') fail(node, references);
    if (isGeneric(base)) fail(node, opaque(operator, a.sort));
    const other = operator === '||';
    // The left operand of || is never null or undefined if it is the result.
    const kept = other ? base : a.sort;
    const reason = `${operator} gives one of its operands, which are ${a.sort} and ${b.sort} here. Use it as a condition, or write test ? x : y with two values of one type`;
    const sort = kept ? either(kept, b.sort, node, (at) => fail(at, reason)) : b.sort;
    const left = convert(a, other ? nullable(sortParts(sort).base, nil) : sort, leftNode, fail);
    return { sort, expr: { loc, kind: 'binary', op: operator, left, right: convert(b, sort, rightNode, fail) } };
  }
  // A value of a union keeps its text where a test has left one type beside null or undefined.
  const text = operator === '+' && [a, b].every((x) => !isNullable(x.sort) || x.kinds) && known;
  if (!text && (isNullable(a.sort) || isNullable(b.sort))) {
    if (!/^[!=]==?$/.test(operator))
      fail(node, `Expected values for ${operator}, got ${a.sort} and ${b.sort}. ${compareFirst}`);
    const { base } = sortParts(common(a.sort, b.sort, node, fail));
    if (isGeneric(base) && operator.length === 2 && sortParts(a.sort).base && sortParts(b.sort).base)
      fail(node, opaque(operator, base));
    // Each side keeps its own null and undefined, and only its number changes.
    const side = (value: Typed, at: ts.Node) =>
      convert(value, sortParts(value.sort).base ? nullable(base, sortParts(value.sort)) : value.sort, at, fail);
    return {
      sort: 'boolean',
      expr: { loc, kind: 'binary', op: operator, left: side(a, leftNode), right: side(b, rightNode) },
    };
  }
  if (/^[<>]=?$/.test(operator) && isGeneric(a.sort) && isGeneric(b.sort)) {
    // Ask the solver to prove that both values are strings at the comparison.
    // JavaScript could invoke user code for an object.
    const textOf = (value: Typed, at: ts.Expression): Expr => ({
      kind: 'convert',
      target: 'string',
      operand: convert(value, 'unknown', at, fail),
      loc: value.expr.loc,
    });
    return {
      sort: 'boolean',
      expr: { kind: 'binary', op: operator, left: textOf(a, leftNode), right: textOf(b, rightNode), loc },
    };
  }
  for (const { sort } of [a, b])
    if (isGeneric(sort) && operator !== '===' && operator !== '!==') fail(node, opaque(operator, sort));
  // Loose equality is strict equality once both operands share a primitive sort (common() rejects mixed sorts).
  const op = operator.replace(/^([!=]=)$/, '$1=');
  if (wordOperators.includes(op)) {
    if (a.sort === 'bigint' && b.sort === 'bigint') {
      if (op === '&' && b.expr.kind === 'literal' && typeof b.expr.value === 'bigint') {
        const mask = b.expr.value;
        if (mask >= 0n && (mask & (mask + 1n)) === 0n)
          return { sort: 'bigint', expr: { loc, kind: 'binary', op, left: a.expr, right: b.expr } };
      }
      if (op === '|' || op === '^')
        return { sort: 'bigint', expr: { loc, kind: 'binary', op, left: a.expr, right: b.expr } };
      if (op === '>>>') fail(node, '>>> throws a TypeError for a bigint. Use >>');
      if (op === '<<' || op === '>>')
        return { sort: 'bigint', expr: { loc, kind: 'binary', op, left: a.expr, right: b.expr } };
    }
    // Each operand converts from its own sort, so neither is widened first.
    if (!numeric(a.sort)) fail(leftNode, wordOperands);
    if (!numeric(b.sort)) fail(rightNode, wordOperands);
    return word({ loc, kind: 'binary', op, left: a.expr, right: b.expr }, float64 && !mixed);
  }
  if (/^[<>]=?$/.test(op) && a.sort === 'boolean' && b.sort === 'boolean')
    return { sort: 'boolean', expr: { loc, kind: 'binary', op, left: digit(a), right: digit(b) } };
  if (op === '+' && (a.sort === 'string') !== (b.sort === 'string')) {
    const left = toText(a, leftNode, fail);
    return { sort: 'string', expr: { loc, kind: 'binary', op, left, right: toText(b, rightNode, fail) } };
  }
  let sort = common(a.sort, b.sort, node, fail);
  if (sort === 'object' && op !== '===' && op !== '!==') fail(node, references);
  if (a.object?.unsure || b.object?.unsure) {
    const ref = a.object?.unsure ? a.object : b.object!;
    const name = ref.type?.name ?? ref.union?.map((type) => type.name).join(' | ') ?? 'this type';
    fail(
      node,
      'Cannot compare a value whose type may name a number, null or undefined by identity. ' +
        `The verifier cannot establish that ${name} is an object type`,
    );
  }
  if ([a, b].some(({ object }) => canBeNaN(object)) && ![a, b].some(({ expr }) => expr.kind === 'null'))
    fail(node, notItself);
  if (sort === 'string' && !['+', '===', '!==', '<', '<=', '>', '>='].includes(op))
    fail(node, `Unsupported string operator ${op}`);
  if (op !== '===' && op !== '!==' && (op === '&&' || op === '||') !== (sort === 'boolean')) {
    fail(node, `Invalid operands for ${op}`);
  }
  // A refinement selects the checked conversion, never an assumption. Sums
  // and differences (including a previous remainder plus a constant) must
  // themselves be safe integers on every path that evaluates the operator.
  if (
    op === '%' &&
    a.sort === 'float64' &&
    dividesWhole(a.expr, requires) &&
    b.expr.kind === 'literal' &&
    typeof b.expr.value === 'number' &&
    Number.isSafeInteger(b.expr.value) &&
    b.expr.value > 1
  ) {
    const left: Expr = { kind: 'convert', target: 'number', operand: a.expr, loc: a.expr.loc };
    const right: Expr = { kind: 'literal', value: b.expr.value, loc: b.expr.loc };
    return {
      sort: 'float64',
      expr: { kind: 'convert', target: 'float64', operand: { kind: 'binary', op, left, right, loc }, loc },
    };
  }
  if (
    op === '/' &&
    sort === 'number' &&
    !mixed &&
    exactDivision &&
    b.expr.kind === 'literal' &&
    typeof b.expr.value === 'number' &&
    b.expr.value > 0
  )
    return { sort, expr: { loc, kind: 'binary', op, left: a.expr, right: b.expr } };
  if (op === '/' && sort === 'number' && !mixed) fail(node, 'Unsupported division or remainder on numbers. Use bigint');
  if (sort === 'float32' || (op === '/' && sort === 'number')) sort = 'float64';
  const left = convert(a, sort, leftNode, fail),
    right = convert(b, sort, rightNode, fail);
  return {
    sort: op === '+' || op === '-' || op === '*' || op === '/' || op === '%' ? sort : 'boolean',
    expr: { loc, kind: 'binary', op, left, right },
  };
}
