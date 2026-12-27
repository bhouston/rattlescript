import { basename } from 'node:path';
import ts from 'typescript';
import type { TrustedDeclaration } from './assumptions.js';
import { isDate, arrayType, literalText, nilOf, type Policy } from './declared-sorts.js';
import { decodeCall, decodesWith, effectParts, readEffect } from './effect-schemas.js';
import { isNullable, nullable, presenceOf } from './ir.js';
import type { Expr, Location, Nullable, Param, Scalar, Shape, Sort } from './ir.js';
import { resolveSymbol } from './module-scope.js';
import { predicate } from './numeric-refinement.js';
import {
  arrayInputs,
  arraysOf,
  explain,
  inputsOf,
  mixedElement,
  presentType,
  reasonOf,
  refuseKey,
  whenThere,
} from './records.js';
import { ifPresent } from './tagged-unions.js';
import { fail, location, Unsupported } from './unsupported.js';

// A Zod schema as a contract. `z.infer<typeof Schema>` on a parameter makes each rule of the schema a precondition, and
// `Schema.parse(x)` gives a value that has them. A rule becomes a fact only if Zod 3 and Zod 4 both enforce it and the
// fact says no more than either does:
//
// - `z.number()` rejects NaN in both. Zod 3 accepts the infinities, so the base says nothing about them.
// - `.int()` is `Number.isInteger` in Zod 3 and a safe integer in Zod 4, so the fact is the first.
// - `.safe()` bounds the value in both. Zod 3 accepts 0.5 there, so the fact says nothing about whole numbers.
// - Zod 3 measures a string in UTF-16 units, as `length` does. Zod 4 counts code points, of which a string has at
//   most `length` and at least half of it. So `.max(n)` only gives `length <= 2 * n`.
// - `.multipleOf` rounds in its own way in each version and gives no fact.
//
// - `.default(v)` gives `v` without its rules in Zod 4, and checks it in Zod 3. So each fact becomes `rules || x === v`.
// - `.optional()` and `.nullable()` give undefined and null as they are, and the rules hold for any other value.
// - A union gives the value of one member that accepts the input.
// - `z.date()` rejects an invalid date in both. Zod 3 gives a copy, and Zod 4 the Date of the input. See `holdsDate`.
// - `z.array` makes a dense array in both, whose length and elements have the rules. In Zod 3 a later `.min` or
//   `.nonempty` replaces an earlier one, and so does a later `.max` or `.length`. In some versions `.length` also takes
//   the place of `.min` and `.max`, and they that of `.length`. So only the last rule for each end gives a fact.
//
// Every other method is rejected by name, because one such as `.transform`, `.catch` or `.trim` can give a value that
// the rules before it never saw. Only the field with such a schema has no value then: the schema of a field gets the
// value of that field alone. tests/zod-schemas.test.ts runs both versions against each fact.

export type Test = (value: Expr) => Expr;
/** One kind of values that a scalar schema gives, with what is known of them. */
interface Alternative {
  kind: Scalar | 'Date';
  /** The type that TypeScript gives it, as in `number` or `"a"`. A default adds none. */
  type?: string;
  tests: Test[];
}
export interface Schema {
  node: ts.Node;
  /** Which of null and undefined it gives beside its other values. */
  nil: { null: boolean; undefined: boolean };
  /** A schema such as `z.number().int()`, to which a method such as `.min` can still add a rule. */
  open?: true;
  scalars?: Alternative[];
  /** The fields of an object, or why one cannot be read. */
  fields?: Map<string, Schema | Unsupported>;
  /** The elements of an array. */
  element?: Schema;
  size?: Size;
}
/** The limits for the length of an array. `empty` allows an empty array beside them. */
interface Size {
  least?: number;
  most?: number;
  empty?: true;
}
export const none = { null: false, undefined: false };

const inPackage = /^(.*[\\/]node_modules[\\/](zod|effect)[\\/])/;
/** The package of schemas that declares a symbol. */
function schemaPackage(symbol: ts.Symbol | undefined): string | undefined {
  const names = new Set(symbol?.declarations?.map((d) => inPackage.exec(d.getSourceFile().fileName)?.[2]));
  return names.size === 1 ? [...names][0] : undefined;
}
const fromZod = (symbol: ts.Symbol | undefined) => schemaPackage(symbol) === 'zod';

interface Range {
  from: number;
  to: readonly [minor: number, patch: number];
}
/**
 * For each major version, the first minor version whose values all meet the facts, and the newest version that
 * scripts/compare-zod.ts or scripts/compare-effect.ts has compared. Zod 3.9 and earlier accept an array with a hole, and
 * Zod 3.10.0 gives values that a rule before `.refine` rejects. Effect has schemas since 3.10, and Effect 4 has others.
 */
export const compared: { [name: string]: { [major: string]: Range } } = {
  zod: { 3: { from: 11, to: [25, 76] }, 4: { from: 0, to: [6, 7] } },
  effect: { 3: { from: 10, to: [22, 6] } },
};
const titles: { [name: string]: string } = { zod: 'Zod', effect: 'Effect' };

/** The file of the package that declares a symbol, and what its package.json says. */
function installed(symbol: ts.Symbol): { file: string; name?: unknown; version?: unknown } {
  const { fileName } = symbol.declarations![0]!.getSourceFile();
  const [, root] = inPackage.exec(fileName)!;
  const file = fileName.slice(root!.length);
  try {
    const { name, version } = JSON.parse(ts.sys.readFile(root + 'package.json') ?? '{}') as { [key: string]: unknown };
    return { file, name, version };
  } catch {
    // The message of `packageOf` says what is missing.
    return { file };
  }
}

/** Whether an entry of the package is Zod 4 before `4.minor.patch`. Versions of Zod 3.25 have Zod 4.0.0 as `zod/v4`. */
function before({ file, version }: { file: string; version?: unknown }, least: readonly [number, number]): boolean {
  const [major, minor, patch] = String(version).split('.').map(Number) as [number, number, number];
  if (!/(?:^|[\\/])v4[\\/]/.test(file)) return false;
  return major < 4 || (major === 4 && (minor < least[0] || (minor === least[0] && patch < least[1])));
}
/** Whether Zod gives the same array for `.default([])` at each parse. */
export const sharesDefaults = (entry: { file: string; version?: unknown }) => before(entry, [1, 7]);
/**
 * Whether Zod accepts a field with a wrong value if the input has lost this field by the time that the rules are checked,
 * as other code can do while `parseAsync` waits.
 */
export const losesRules = (entry: { file: string; version?: unknown }) => before(entry, [0, 6]);

/** The installed package, as in `zod@4.1.0`. Only the versions whose rules were compared are read. */
export function packageOf(symbol: ts.Symbol, at: ts.Node): string {
  const own = schemaPackage(symbol)!;
  const { name, version } = installed(symbol);
  // Another package can be installed under the name zod, as with `"zod": "npm:other@3.0.0"`.
  if (name !== own || typeof version !== 'string')
    return fail(at, `Expected the package ${own}. The installed package is ${String(name)}@${String(version)}`);
  const [, major, minor, patch] = /^(\d+)\.(\d+)\.(\d+)$/.exec(version) ?? [];
  const range = compared[own]![major!];
  if (!range || Number(minor) < range.from || Number(minor) > range.to[0]) {
    const versions = Object.entries(compared[own]!).map(([of, { from, to }]) => `${of}.${from} to ${of}.${to[0]}`);
    return fail(
      at,
      `The rules of ${own}@${version} are untested. Only schemas of ${titles[own]} ${versions.join(' and ')} are read`,
    );
  }
  const newer = Number(minor) === range.to[0] && Number(patch) > range.to[1];
  return `${own}@${version}` + (newer ? ` (untested, newer than ${major}.${range.to.join('.')})` : '');
}

/** The top-level `const` with an initializer that a name stands for, also through an import. */
function schemaConst(name: ts.Node, checker: ts.TypeChecker): ts.VariableDeclaration | undefined {
  if (!ts.isIdentifier(name)) return;
  const d = resolveSymbol(name, checker)?.valueDeclaration;
  if (!d || !ts.isVariableDeclaration(d) || !d.initializer || !ts.isIdentifier(d.name)) return;
  if (!ts.isVariableDeclarationList(d.parent)) return;
  if ((d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) return;
  const statement = d.parent.parent;
  if (!ts.isVariableStatement(statement) || !ts.isSourceFile(statement.parent)) return;
  return d.getSourceFile().isDeclarationFile ? undefined : d;
}

const supported = 'z.object, z.array, z.number, z.string, z.boolean, z.bigint, z.date, z.literal, z.enum and z.union';
const short = (node: ts.Node) => node.getText().split('\n')[0]!.slice(0, 60);

const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc: left.loc });
const every = (tests: Expr[]) => tests.reduce((left, right) => binary('&&', left, right));
const some = (tests: Expr[]) => tests.reduce((left, right) => binary('||', left, right));
const literal = (value: number | bigint | string | boolean, loc: Location): Expr => ({
  kind: 'literal',
  value,
  ...(typeof value === 'number' && { floating: true }),
  loc,
});
export const math = (method: string, value: Expr): Expr => ({ kind: 'math', method, args: [value], loc: value.loc });
const not = (operand: Expr): Expr => ({ kind: 'unary', op: '!', operand, loc: operand.loc });
export const compare =
  (op: string, limit: number | bigint | string | boolean): Test =>
  (value) =>
    binary(op, value, literal(limit, value.loc));
export const notNaN: Test = (value) => not(math('isNaN', value));
const length = (value: Expr): Expr => ({ kind: 'string', method: 'length', args: [value], loc: value.loc });
export const measure =
  (op: string, limit: number): Test =>
  (value) =>
    binary(op, length(value), { kind: 'literal', value: limit, loc: value.loc });

export function numberOf(node: ts.Expression | undefined): number | undefined {
  if (!node) return;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
    const value = numberOf(node.operand);
    return value === undefined ? undefined : -value;
  }
}

function bigintOf(node: ts.Expression | undefined): bigint | undefined {
  if (!node) return;
  if (ts.isBigIntLiteral(node)) return BigInt(node.text.slice(0, -1));
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
    const value = bigintOf(node.operand);
    return value === undefined ? undefined : -value;
  }
}

/**
 * The arguments of a rule, if they are only its `count` values and then perhaps a message, as text or as
 * `{ message: 'text' }`. Other options can say when a rule runs, so a rule with them gives no fact.
 */
function values({ arguments: given }: ts.CallExpression, count: number): readonly ts.Expression[] | undefined {
  const message = given[count];
  const worded =
    !message ||
    ts.isStringLiteralLike(message) ||
    (ts.isObjectLiteralExpression(message) &&
      message.properties.every(
        (p) =>
          ts.isPropertyAssignment(p) &&
          /^(?:message|error)$/.test(p.name.getText()) &&
          ts.isStringLiteralLike(p.initializer),
      ));
  if (given.length > count + 1 || !worded) return;
  return given.length < count ? undefined : given.slice(0, count);
}

const order: { [method: string]: [op: string, count: number] } = {
  positive: ['>', 0],
  nonnegative: ['>=', 0],
  negative: ['<', 0],
  nonpositive: ['<=', 0],
  min: ['>=', 1],
  gte: ['>=', 1],
  max: ['<=', 1],
  lte: ['<=', 1],
  gt: ['>', 1],
  lt: ['<', 1],
};
// These only accept or reject a value. `.refine` gets the value itself, which it cannot change if it is not an object.
// `.superRefine` is not one of them: in Zod 4 its function can assign to `ctx.value`, which replaces the value.
const checksOnly = new Set(['describe', 'meta', 'readonly']);
const scalarChecksOnly = new Set(['refine']);
// A format such as `.url()` is not one of them: Zod 4 trims the value there, after `.min` has measured it.
const stringChecksOnly = new Set(['regex', 'startsWith', 'endsWith', 'includes']);

/** The facts that a method adds to a scalar. None, if the method only rejects values in a way that no fact states. */
function rule(kind: Scalar | 'Date', method: string, call: ts.CallExpression): Test[] | undefined {
  const [op, count] = order[method] ?? [];
  if (kind === 'float64') {
    if (op) {
      const given = values(call, count!);
      const limit = count ? numberOf(given?.[0]) : 0;
      return given && limit !== undefined && !Number.isNaN(limit) ? [compare(op, limit)] : [];
    }
    if (method === 'multipleOf' || method === 'step') return [];
    const nullary = values(call, 0);
    if (method === 'int') return nullary ? [(value) => math('isInteger', value)] : [];
    if (method === 'finite') return nullary ? [(value) => math('isFinite', value)] : [];
    if (method === 'safe')
      return nullary ? [compare('>=', Number.MIN_SAFE_INTEGER), compare('<=', Number.MAX_SAFE_INTEGER)] : [];
  }
  if (kind === 'bigint') {
    if (op) {
      const given = values(call, count!);
      const limit = count ? bigintOf(given?.[0]) : 0n;
      return given && limit !== undefined ? [compare(op, limit)] : [];
    }
    if (method === 'multipleOf') return [];
  }
  // `.min` and `.max` of a Date only reject values here. No fact states the limit.
  if (kind === 'Date') return method === 'min' || method === 'max' ? [] : undefined;
  if (kind !== 'string') return;
  if (stringChecksOnly.has(method)) return [];
  const [least, most] = lengths(method, call) ?? fail(name(call), changes(method));
  // See the note on code points at the top of this file.
  return [
    ...(least === undefined ? [] : [measure('>=', least)]),
    ...(most === undefined ? [] : [measure('<=', 2 * most)]),
  ];
}

const name = (call: ts.CallExpression) => (call.expression as ts.PropertyAccessExpression).name;
const changes = (method: string, why = 'It can change the value or its type after the rules before it were checked') =>
  `The schema method .${method}() is unsupported. ${why}`;

/** The least and the greatest length that `.min`, `.max`, `.length` and `.nonempty` allow. Undefined for other methods. */
function lengths(method: string, call: ts.CallExpression): [least?: number, most?: number] | undefined {
  if (method === 'nonempty') return values(call, 0) ? [1] : [];
  if (method !== 'min' && method !== 'max' && method !== 'length') return;
  const limit = numberOf(values(call, 1)?.[0]);
  if (limit === undefined || !Number.isSafeInteger(limit) || limit < 0 || limit > 2 ** 31) return [];
  return [method === 'max' ? undefined : limit, method === 'min' ? undefined : limit];
}

/** The schema of a method such as `.min(1)` on another schema. */
function extended(inner: Schema, method: string, call: ts.CallExpression, checker: ts.TypeChecker, depth: number) {
  const { scalars, nil, element } = inner;
  const own = { ...inner, node: call };
  const wrapped = { ...own, open: undefined };
  const plainly = (): unknown => call.arguments.length && fail(call, `Expected .${method}() without an argument`);
  if (checksOnly.has(method) || (scalars && !holdsDate(inner) && scalarChecksOnly.has(method))) return own;
  switch (method) {
    case 'optional':
      plainly();
      return { ...wrapped, nil: { ...nil, undefined: true } };
    case 'nullable':
      plainly();
      return { ...wrapped, nil: { ...nil, null: true } };
    case 'nullish':
      plainly();
      return { ...wrapped, nil: { null: true, undefined: true } };
    case 'array':
      plainly();
      return { node: call, nil: none, element: inner };
    case 'or':
      return union([inner, readSchema(call.arguments[0] ?? call, checker, depth + 1)], call);
    case 'default':
      return withDefault(wrapped, call, checker);
  }
  if (inner.open) {
    const [{ tests, ...only }] = scalars as [Alternative];
    const added = rule(only.kind, method, call);
    // Each fact about a number is false for NaN, so the one of `z.number()` adds nothing to them. Fewer facts are less
    // work for the solver.
    if (added)
      return {
        ...own,
        scalars: [{ ...only, tests: [...(added.length ? tests.filter((t) => t !== notNaN) : tests), ...added] }],
      };
  }
  if (element && !nil.null && !nil.undefined) {
    const found = lengths(method, call);
    if (found) {
      const [least, most] = found;
      const { size } = inner;
      // The last rule counts, also if its limit cannot be read. See the note at the top of this file.
      return {
        ...own,
        size: {
          least: method === 'max' ? size?.least : least,
          most: /^(?:max|length)$/.test(method) ? most : size?.most,
        },
      };
    }
  }
  const why =
    method === 'superRefine'
      ? 'In Zod 4 its function can replace the value through ctx.value after the rules before it were checked'
      : scalarChecksOnly.has(method)
        ? `Its function gets the ${element ? 'array' : scalars ? 'Date' : 'object'} and can change ${element ? 'the elements after the' : scalars ? 'it after the' : 'the fields after their'} rules were checked`
        : undefined;
  return fail(name(call), changes(method, why));
}

/** A default stands for undefined. Zod 4 does not check it, so it is one more value that the schema can give. */
function withDefault(inner: Schema, call: ts.CallExpression, checker: ts.TypeChecker): Schema {
  const [given] = call.arguments;
  const { scalars, nil, element, size } = inner;
  const rest = { ...inner, nil: { ...nil, undefined: false } };
  if (given && call.arguments.length === 1) {
    if (element && ts.isArrayLiteralExpression(given) && !given.elements.length) {
      if (sharesDefaults(installed(checker.getSymbolAtLocation(name(call))!)))
        fail(
          given,
          'This version of Zod gives the same array for .default([]) at each parse, so code that changes one result changes the next. Zod 4.1.7 makes a new one each time',
        );
      return { ...rest, size: { ...size, empty: true } };
    }
    if (scalars && nil.null && given.kind === ts.SyntaxKind.NullKeyword) return rest;
    const value = scalars && literalOf(given);
    if (value !== undefined)
      return { ...rest, scalars: [...scalars!, { kind: kindOf(value), tests: [compare('===', value)] }] };
  }
  return fail(
    given ?? call,
    '.default is read only with one string, number, bigint or boolean literal, null for a nullable schema, or [] for an array. Zod 4 does not check the rules of the schema for a default, so another value has none',
  );
}

export function union(members: Schema[], call: ts.CallExpression): Schema {
  const objects = members.find((one) => !one.scalars);
  if (objects)
    fail(
      objects.node,
      'A union in a schema is read only if each member is a scalar. Objects and arrays are unsupported',
    );
  return {
    node: call,
    nil: { null: members.some((one) => one.nil.null), undefined: members.some((one) => one.nil.undefined) },
    scalars: members.flatMap((one) => one.scalars!),
  };
}

export const literalOf = (node: ts.Expression) =>
  ts.isStringLiteralLike(node) ? node.text : (numberOf(node) ?? bigintOf(node) ?? truth(node));
const kindOf = (value: string | number | bigint | boolean) =>
  typeof value === 'number' ? 'float64' : (typeof value as 'string' | 'bigint' | 'boolean');
export const exactly = (value: string | number | bigint | boolean): Alternative => ({
  kind: kindOf(value),
  type: typeof value === 'bigint' ? value + 'n' : JSON.stringify(value),
  tests: [compare('===', value)],
});

/** The elements of an array literal, also behind `as const` and the name of a top-level const. */
function listOf(node: ts.Expression | undefined, checker: ts.TypeChecker): ts.NodeArray<ts.Expression> | undefined {
  if (!node) return;
  if (ts.isArrayLiteralExpression(node)) return node.elements;
  const fixed = ts.isAsExpression(node) && ts.isConstTypeReference(node.type);
  if (fixed || ts.isParenthesizedExpression(node)) return listOf(node.expression, checker);
  // Without `as const`, code could have changed the array before.
  const from = schemaConst(node, checker)?.initializer;
  return from && ts.isAsExpression(from) ? listOf(from, checker) : undefined;
}

/** The schema of an object with these fields. */
export function objectOf(
  call: ts.CallExpression,
  literal: ts.ObjectLiteralExpression,
  checker: ts.TypeChecker,
  depth: number,
): Schema {
  const fields: Schema['fields'] = new Map();
  for (const property of literal.properties) {
    if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name) || property.name.text === '__proto__')
      return fail(property, 'Write each field of the schema as name: schema, with a plain name');
    const { text } = property.name;
    fields.set(
      text,
      attempt(() => {
        const field = readSchema(property.initializer, checker, depth + 1);
        if (field.nil.undefined && text in Object.prototype)
          fail(property, `Every object has a member ${text}, so this field cannot be optional`);
        return field;
      }),
    );
  }
  if (!fields.size) fail(call, 'Expected a schema with at least one field');
  return { node: call, nil: none, fields };
}

function base(call: ts.CallExpression, method: string, checker: ts.TypeChecker, depth: number): Schema {
  const [first] = call.arguments;
  const made = { node: call, nil: none };
  switch (method) {
    case 'number':
      return { ...made, open: true, scalars: [{ kind: 'float64', type: method, tests: [notNaN] }] };
    case 'string':
    case 'boolean':
    case 'bigint':
      return { ...made, open: true, scalars: [{ kind: method, type: method, tests: [] }] };
    case 'date':
      return { ...made, open: true, scalars: [{ kind: 'Date', type: 'Date', tests: [] }] };
    case 'null':
    case 'undefined':
      return { ...made, nil: { ...none, [method]: true }, scalars: [] };
    case 'literal': {
      const given = values(call, 1)?.[0];
      if (given?.kind === ts.SyntaxKind.NullKeyword) return { ...made, nil: { ...none, null: true }, scalars: [] };
      const value = given && literalOf(given);
      if (value === undefined)
        return fail(call, 'z.literal is read only with null or one string, number, bigint or boolean literal');
      // Zod accepts -0 for the literal 0, and TypeScript gives the field the type 0.
      if (typeof value === 'number' && (value === 0 || !Number.isFinite(value)))
        fail(call, 'z.literal of 0 also accepts -0, and one of NaN or an infinity is unsupported. Use z.number()');
      return { ...made, scalars: [exactly(value)] };
    }
    case 'enum': {
      const names = values(call, 1) && listOf(first, checker)?.map((one) => ts.isStringLiteralLike(one) && one);
      if (!names?.length || !names.every((one) => one !== false))
        return fail(
          call,
          'z.enum is read only with a list of string literals, or the name of a const with one as const',
        );
      return { ...made, scalars: names.map(({ text }) => exactly(text)) };
    }
    case 'union': {
      const members = values(call, 1) && listOf(first, checker);
      if (!members?.length) return fail(call, 'z.union is read only with a list of schemas');
      return union(
        members.map((one) => readSchema(one, checker, depth + 1)),
        call,
      );
    }
    case 'array': {
      const element = values(call, 1)?.[0];
      if (!element) return fail(call, 'z.array is read only with one schema');
      return { ...made, element: readSchema(element, checker, depth + 1) };
    }
    case 'object': {
      if (call.arguments.length !== 1 || !first || !ts.isObjectLiteralExpression(first))
        return fail(call, 'z.object is read only with one object literal of fields');
      return objectOf(call, first, checker, depth);
    }
    default:
      return fail(call.expression, `z.${method} is unsupported in a schema. Only ${supported} are read`);
  }
}

/** Only a use of a field has to know why it cannot be read. */
function attempt<T>(read: () => T): T | Unsupported {
  try {
    return read();
  } catch (error) {
    if (error instanceof Unsupported) return error;
    throw error;
  }
}

const truth = (node: ts.Expression) =>
  node.kind === ts.SyntaxKind.TrueKeyword ? true : node.kind === ts.SyntaxKind.FalseKeyword ? false : undefined;

export function readSchema(node: ts.Expression, checker: ts.TypeChecker, depth = 0): Schema {
  if (depth > 100) fail(node, 'The schema is nested too deeply');
  if (ts.isParenthesizedExpression(node)) return readSchema(node.expression, checker, depth + 1);
  const effectful = schemaPackage(checker.getTypeAtLocation(node).getSymbol()) === 'effect';
  const expected = `Expected a schema made of ${effectful ? effectParts : supported}. ${short(node)} is unsupported`;
  if (ts.isIdentifier(node)) {
    const named = schemaConst(node, checker);
    if (named) return readSchema(named.initializer!, checker, depth + 1);
  }
  const effect = readEffect(node, checker, depth);
  if (effect) return effect;
  if (
    !ts.isCallExpression(node) ||
    node.questionDotToken ||
    node.typeArguments ||
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.questionDotToken ||
    node.arguments.some(ts.isSpreadElement)
  )
    return fail(node, expected);
  const { expression: receiver, name } = node.expression;
  const symbol = checker.getSymbolAtLocation(name);
  if (!fromZod(symbol)) fail(name, `${short(node.expression)} is not declared by the package zod`);
  packageOf(symbol!, name);
  // The namespace of the package, as in `z.number()`, is no constant of the project. `z.coerce` has some of its methods,
  // which convert the input before they check it, so the value has the same rules.
  const coerced =
    ts.isPropertyAccessExpression(receiver) &&
    receiver.name.text === 'coerce' &&
    fromZod(checker.getSymbolAtLocation(receiver.name));
  const from = coerced ? receiver.expression : receiver;
  if (ts.isIdentifier(from) && !schemaConst(from, checker)) return base(node, name.text, checker, depth);
  return extended(readSchema(receiver, checker, depth + 1), name.text, node, checker, depth);
}

/** The kinds and values of a scalar type, without null and undefined. Undefined for a type with anything else. */
function membersOf(type: ts.Type): string[] | undefined {
  const kinds: [flag: ts.TypeFlags, name: string][] = [
    [ts.TypeFlags.Number, 'number'],
    [ts.TypeFlags.String, 'string'],
    [ts.TypeFlags.BigInt, 'bigint'],
  ];
  const found = (type.isUnion() ? type.types : [type]).flatMap((t) =>
    t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Never)
      ? []
      : [kinds.find(([flag]) => t.flags & flag)?.[1] ?? (isDate(t) ? 'Date' : literalText(t))],
  );
  return found.every((one) => one !== undefined) ? found : undefined;
}

/** One text for equal sets of kinds and values. TypeScript leaves out a value beside its whole kind. */
function normal(members: string[]): string {
  const set = new Set(members);
  if (set.has('true') && set.has('false')) set.add('boolean');
  const kind = (text: string) =>
    text.startsWith('"')
      ? 'string'
      : /^-?\d+n$/.test(text)
        ? 'bigint'
        : /^(?:true|false)$/.test(text)
          ? 'boolean'
          : 'number';
  return [...set]
    .filter((text) => scalarNames.has(text) || !set.has(kind(text)))
    .toSorted()
    .join('|');
}
const scalarNames = new Set(['number', 'string', 'bigint', 'boolean', 'Date']);

/** Whether TypeScript gives a value of the schema the type that was read. A method of another meaning would not. */
function agrees(schema: Schema, type: ts.Type, checker: ts.TypeChecker, optional = false): boolean {
  const { scalars, nil, fields, element } = schema;
  const given = nilOf(type);
  if (given.null !== nil.null || (given.undefined || optional) !== nil.undefined) return false;
  if (scalars) {
    const members = membersOf(type);
    return !!members && normal(members) === normal(scalars.flatMap((one) => one.type ?? []));
  }
  const value = checker.getNonNullableType(type);
  if (element) {
    const item = checker.isArrayType(value) || checker.isTupleType(value);
    return item && agrees(element, checker.getIndexTypeOfType(value, ts.IndexKind.Number)!, checker);
  }
  if (!(value.flags & ts.TypeFlags.Object) || checker.getIndexInfosOfType(value).length) return false;
  if (value.getCallSignatures().length || value.getConstructSignatures().length) return false;
  const properties = checker.getPropertiesOfType(value);
  return (
    properties.length === fields!.size &&
    properties.every((property) => {
      const field = fields!.get(property.name);
      // Nothing is known of a field that was not read.
      if (!field || field instanceof Unsupported) return !!field;
      return agrees(field, checker.getTypeOfSymbol(property), checker, !!(property.flags & ts.SymbolFlags.Optional));
    })
  );
}

/** What a value of a schema is for the checker, as in the entry of a field in a `Shape`. */
type Part = Pick<Shape[number], 'sort' | 'array' | 'optional' | 'nil'>;

/** `within` is what holds the value, where that leaves out some kinds of them. */
type Within = 'array' | 'nullable' | 'field';

function partOf(schema: Schema, policy: Policy, within?: Within): Part {
  const { node, nil, scalars, fields, element } = schema;
  if (scalars) {
    const kinds = new Set(scalars.map(({ kind }) => kind));
    if (kinds.has('float64') && policy.defaultSort !== 'float64')
      fail(node, 'A number of a schema is a float64, and a plain number is a safe integer in this function');
    const [kind] = kinds;
    const sort = kinds.size === 1 && kind !== 'Date' ? nullable(kind, nil) : 'unknown';
    if (within === 'array' && sort === 'unknown')
      fail(
        node,
        kinds.has('Date')
          ? 'A Date in an array, or in an object that a function returns, is unsupported in a schema'
          : mixedElement,
      );
    return { sort, ...(nil.undefined && { optional: true }) };
  }
  if (fields && (nil.null || nil.undefined)) {
    if (within === 'field' || within === 'nullable')
      return {
        sort: shapeOf(fields, policy, 'nullable'),
        nil: nullable('boolean', nil) as Nullable,
        ...(nil.undefined && { optional: true }),
      };
    fail(
      node,
      'An object that can be null or undefined is supported in a schema only as a field, and not in an array or a result',
    );
  }
  if (fields) return { sort: shapeOf(fields, policy, within) };
  if (within && within !== 'field')
    fail(
      node,
      within === 'nullable'
        ? 'An array in an object that can be null or undefined is unsupported in a schema'
        : 'An array in the elements of another array, or in an object that a function returns, is unsupported in a schema',
    );
  const { sort } = partOf(element!, policy, 'array');
  if (!inputsIn('', { sort }).length) fail(node, 'No field of the objects in this array can be read');
  return {
    sort,
    array: true,
    ...((nil.null || nil.undefined) && { nil: nullable('boolean', nil) as Nullable }),
    ...(nil.undefined && { optional: true }),
  };
}

/** The fields that can be read. The others keep the reason for a use of them. */
function shapeOf(fields: NonNullable<Schema['fields']>, policy: Policy, within: Within | undefined): Shape {
  const shape: Shape = [];
  const reasons = new Map<string, string>();
  for (const [name, field] of fields) {
    const part = field instanceof Unsupported ? field : attempt(() => partOf(field, policy, within ?? 'field'));
    if (part instanceof Unsupported) reasons.set(name, part.message);
    else shape.push({ name, ...part });
  }
  explain(shape, reasons);
  return shape;
}

/** A result has to meet all rules, so none of its fields may be left out. */
function refuseUnread(shape: Shape, { fields }: Schema, type: ts.Node) {
  for (const [name, field] of fields!) {
    const own = shape.find((one) => one.name === name);
    if (!own)
      fail(
        type,
        `A result needs a schema whose fields can all be read. The field ${name} of this one cannot: ${reasonOf(shape, name)}`,
      );
    if (typeof own.sort !== 'string') refuseUnread(own.sort, field as Schema, type);
  }
}

/** The inputs of a value with this name. */
export const inputsIn = (name: string, { sort, array, nil }: Part): Param[] =>
  array
    ? arrayInputs(name, { sort, ...(nil && { nil }) })
    : typeof sort === 'string'
      ? [{ name, sort }]
      : inputsOf(name, sort);

function sizeFacts({ least, most, empty }: Size = {}, size: Expr): Expr[] {
  const than = (op: string, limit: number) => binary(op, size, { kind: 'literal', value: limit, loc: size.loc });
  const facts = [
    ...(least === undefined ? [] : [than('>=', least)]),
    ...(most === undefined ? [] : [than('<=', most)]),
  ];
  return empty && facts.length ? [some([every(facts), than('<=', 0)])] : facts;
}

/** What the schema says of the value `name`, or of its element at `index`. */
function factsOf(schema: Schema, { sort, array, nil }: Part, name: string, loc: Location, index?: Expr): Expr[] {
  if (nil) {
    const there = whenThere(array ? presenceOf(name) : name, nil);
    return factsOf(schema, { sort, ...(array && { array }) }, name, loc).map((fact) => ifPresent(there, fact));
  }
  if (array) {
    const upper: Expr = { kind: 'length', name: arraysOf(name, sort)[0]!.name, loc };
    const at: Expr = { kind: 'var', name: '#element', loc };
    const lower: Expr = { kind: 'literal', value: 0, loc };
    return [
      ...sizeFacts(schema.size, upper),
      ...factsOf(schema.element!, { sort }, typeof sort === 'string' ? name : name + '[]', loc, at).map(
        (body): Expr => ({ kind: 'quantifier', op: 'forall', name: at.name, lower, upper, body, loc }),
      ),
    ];
  }
  if (typeof sort !== 'string')
    return sort.flatMap((part) =>
      factsOf(schema.fields!.get(part.name) as Schema, part, name + '.' + part.name, loc, index),
    );
  return scalarFacts(schema, sort, index ? { kind: 'index', name, index, loc } : { kind: 'var', name, loc });
}

const validDate: Test = (value) =>
  binary(
    '&&',
    predicate('Date', value, 'unknown')!,
    notNaN({ kind: 'date', of: 'time', operand: value, loc: value.loc }),
  );

function scalarFacts({ scalars, nil }: Schema, sort: Sort, value: Expr): Expr[] {
  const { loc } = value;
  const as = (target: Scalar): Expr => ({ kind: 'convert', target, operand: value, loc });
  const nothing = (of: null | undefined): Expr => ({ kind: 'literal', value: of, loc });
  if (sort === 'unknown')
    return [
      some([
        ...scalars!.map(({ kind, tests }) => {
          if (kind === 'Date') return validDate(value);
          const of = kind === 'float64' ? 'number' : kind;
          return every([{ kind: 'test', test: 'typeof', of, operand: value, loc }, ...tests.map((t) => t(as(kind)))]);
        }),
        ...(nil.null ? [binary('===', value, nothing(null))] : []),
        ...(nil.undefined ? [binary('===', value, nothing(undefined))] : []),
      ]),
    ];
  const [first, ...others] = scalars!;
  // A value of one alternative can be any of its kind.
  if (scalars!.some(({ tests }) => !tests.length)) return [];
  const given = isNullable(sort) ? as(first!.kind as Scalar) : value;
  const facts = others.length
    ? [some(scalars!.map(({ tests }) => every(tests.map((t) => t(given)))))]
    : first!.tests.map((t) => t(given));
  if (!isNullable(sort)) return facts;
  const missing = binary('==', value, nothing(null));
  return facts.map((fact) => ({ kind: 'conditional', test: missing, yes: literal(true, loc), else: fact, loc }));
}

interface Found {
  name: string;
  schema: Schema;
  declaration: ts.VariableDeclaration;
}

function found(name: ts.Node, type: ts.Type, at: ts.Node, checker: ts.TypeChecker): Found {
  const declaration = schemaConst(name, checker);
  if (!declaration)
    return fail(at, `Expected a schema that a top-level const of the project names. ${short(name)} is unsupported`);
  const schema = readSchema(declaration.initializer!, checker);
  if (!agrees(schema, type, checker))
    fail(at, `TypeScript gives ${short(name)} another type than the schema that was read, so no rule of it is used`);
  return { name: (declaration.name as ts.Identifier).text, schema, declaration };
}

/** The statement of a schema and those of the schemas that it names, which the report of assumptions shows. */
function sources(declaration: ts.VariableDeclaration, checker: ts.TypeChecker, seen = new Set<ts.Node>()): ts.Node[] {
  const statement = declaration.parent.parent;
  if (seen.has(statement)) return [];
  seen.add(statement);
  const visit = (node: ts.Node): void => {
    const named = schemaConst(node, checker);
    if (named) sources(named, checker, seen);
    else ts.forEachChild(node, visit);
  };
  visit(declaration.initializer!);
  return [...seen];
}

const typeNames = ['infer', 'output', 'TypeOf'];

/**
 * The declaration of the type `z.infer` or `z.output` behind a name of the package. In Zod 4, `output` is also a
 * function, which a type does not use.
 */
export function schemaTypeName(symbol: ts.Symbol | undefined, checker: ts.TypeChecker) {
  const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const from = schemaPackage(target);
  return from && (from === 'zod' ? typeNames.includes(target!.name) : target!.name === 'Type')
    ? target!.declarations!.find(ts.isTypeAliasDeclaration)
    : undefined;
}

/**
 * The schema of `z.infer<typeof Schema>` or `z.output<typeof Schema>`, also behind type aliases without parameters, or
 * of an array of such values.
 */
function schemaOfType(given: ts.TypeNode | undefined, checker: ts.TypeChecker, depth = 0): Schema | undefined {
  let type = given;
  while (type && ts.isParenthesizedTypeNode(type)) type = type.type;
  if (!type || depth > 20) return;
  const element = arrayType(type, checker)?.element;
  if (element) {
    const own = schemaOfType(element, checker, depth + 1);
    return own && { node: type, nil: none, element: own };
  }
  // `typeof Schema.Type` of Effect
  if (ts.isTypeQueryNode(type) && ts.isQualifiedName(type.exprName) && type.exprName.right.text === 'Type') {
    const { left, right } = type.exprName;
    if (type.typeArguments || schemaPackage(checker.getSymbolAtLocation(right)) !== 'effect') return;
    return found(left, checker.getTypeFromTypeNode(type), type, checker).schema;
  }
  if (!ts.isTypeReferenceNode(type)) return;
  const symbol = resolveSymbol(type.typeName, checker);
  // A schema and its type often share one name.
  const declaration = symbol?.declarations?.find(ts.isTypeAliasDeclaration);
  if (!type.typeArguments)
    return declaration && !declaration.typeParameters ? schemaOfType(declaration.type, checker, depth + 1) : undefined;
  if (!schemaTypeName(symbol, checker)) return;
  const [argument] = type.typeArguments;
  if (type.typeArguments.length !== 1 || !argument || !ts.isTypeQueryNode(argument) || argument.typeArguments)
    return fail(type, `Expected ${type.typeName.getText()}<typeof S>, where S is a schema in a top-level const`);
  return found(argument.exprName, checker.getTypeFromTypeNode(type), type, checker).schema;
}

/** What a parameter with the type of a schema is. Undefined for any other type. */
export function schemaPart(type: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy): Part | undefined {
  const schema = schemaOfType(type, checker);
  const part = schema && partOf(schema, policy);
  // Without a field to pass, the parameter would have the message of another kind of object.
  if (part && !inputsIn('', part).length) {
    for (const field of schema.fields?.keys() ?? []) refuseKey(type!, part.sort as Shape, field);
    fail(type!, 'No field of this schema can be read');
  }
  return part;
}

/** Name a type of an object that a schema gives and that has no rules here: another one of Effect, or `z.input`. */
export function refuseOtherSchema(type: ts.Node, checker: ts.TypeChecker, at = type, depth = 0): void {
  if (depth > 20) return;
  if (ts.isIdentifier(type)) {
    const symbol = resolveSymbol(type, checker);
    const declarations = symbol?.declarations ?? [];
    if (declarations.some((d) => /[\\/]node_modules[\\/]effect[\\/]/.test(d.getSourceFile().fileName)))
      fail(
        at,
        `${symbol!.name} of the package effect is unsupported as a type. Use typeof S.Type or Schema.Schema.Type<typeof S>, where S is a schema in a top-level const`,
      );
    if (fromZod(symbol) && symbol!.name === 'input')
      fail(at, 'z.input is the type of a value before the parse, so no rule holds. Use z.infer');
    const alias = declarations.find(ts.isTypeAliasDeclaration);
    if (alias) refuseOtherSchema(alias.type, checker, at, depth + 1);
  } else ts.forEachChild(type, (child) => refuseOtherSchema(child, checker, at, depth + 1));
}

/** The fields of an object with the type of a schema that can also be null or undefined. */
export function nullableSchema(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
): Shape | undefined {
  const schema = schemaOfType(presentType(type, checker), checker);
  if (!schema?.fields) return;
  const { sort } = partOf(schema, policy, 'nullable');
  return sort as Shape;
}

/** Say that a pattern in the parameters cannot have the type of a schema. */
export function refuseSchemaPattern(type: ts.TypeNode | undefined, pattern: ts.Node, checker: ts.TypeChecker) {
  if (schemaOfType(type, checker))
    fail(pattern, 'A parameter with the type of a schema cannot be a pattern. Name it, and use the pattern in a const');
}

/** The fields of a result with the type of a schema, or of the objects in one. Undefined for a schema of scalars. */
export function schemaElement(type: ts.TypeNode, checker: ts.TypeChecker, policy: Policy) {
  const schema = schemaOfType(type, checker);
  const objects = schema?.element ?? schema;
  if (schema?.element && (schema.nil.null || schema.nil.undefined))
    fail(
      type,
      'A result cannot have the type of a schema for an array that can be null or undefined. Write the type out, as in readonly number[] | undefined',
    );
  if (!objects?.fields) return;
  if (schema!.nil.null || schema!.nil.undefined || objects.nil.null || objects.nil.undefined) partOf(schema!, policy);
  const { sort } = partOf(objects, policy, 'array');
  refuseUnread(sort as Shape, objects, type);
  return { sort: sort as Shape, ...(schema!.element && { array: true as const }) };
}

/**
 * What the type of a schema says of the value `name`. A caller has to prove it for a parameter, and the function for
 * its result, because TypeScript does not check the rules. `single` is a result that is one object, which is kept as
 * the only element of an array.
 */
export function schemaFacts(
  type: ts.TypeNode | undefined,
  name: string,
  checker: ts.TypeChecker,
  policy: Policy,
  single?: 'always' | 'optional',
  nil?: Nullable,
): Expr[] {
  const object = nil && type && presentType(type, checker);
  const schema = schemaOfType(object ?? type, checker);
  if (!schema) return [];
  const loc = location(type!);
  if (nil)
    return factsOf(schema, { ...partOf(schema, policy, schema.element ? undefined : 'nullable'), nil }, name, loc);
  if (!single) return factsOf(schema, partOf(schema, policy), name, loc);
  const { sort } = partOf(schema, policy, 'array');
  if (single === 'always') return factsOf(schema, { sort }, name + '[]', loc, { kind: 'literal', value: 0, loc });
  return factsOf({ node: schema.node, nil: none, element: schema }, { sort, array: true }, name, loc);
}

/** The names in a node that stand for a schema, or for a type that one gives. */
export function schemaNames(node: ts.Node, checker: ts.TypeChecker, seen = new Set<ts.Node>()): string[] {
  if (seen.has(node)) return [];
  seen.add(node);
  if (ts.isIdentifier(node)) {
    const symbol = resolveSymbol(node, checker);
    const alias = symbol?.declarations?.find(ts.isTypeAliasDeclaration);
    return (schemaConst(node, checker) && schemaPackage(checker.getTypeAtLocation(node).getSymbol())) ||
      schemaTypeName(symbol, checker) ||
      (alias && !alias.getSourceFile().isDeclarationFile && schemaNames(alias.type, checker, seen).length)
      ? [node.text]
      : [];
  }
  const names: string[] = [];
  ts.forEachChild(node, (child) => void names.push(...schemaNames(child, checker, seen)));
  return names;
}

export const unnamedParse =
  'Store the result of a parse in a const before this expression, which may not reach the call or evaluates it again';

const parses = ['parse', 'safeParse', 'decodeUnknownSync'];
const waitingParses = ['parseAsync', 'safeParseAsync'];

/** The call of a method of a schema, as in `Order.parse(input)`. */
function schemaCall(node: ts.Node, checker: ts.TypeChecker) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const { expression: receiver, name } = node.expression;
  if (!schemaConst(receiver, checker)) return;
  const symbol = checker.getSymbolAtLocation(name);
  return fromZod(symbol) ? { call: node, receiver, symbol: symbol!, method: name.text } : undefined;
}

/** The call in `Schema.parse(x)`, `Schema.safeParse(x)`, `await Schema.parseAsync(x)` or `await Schema.safeParseAsync(x)`. */
export function parseCall(node: ts.Node, checker: ts.TypeChecker) {
  let called = ts.isAwaitExpression(node) ? node.expression : node;
  while (ts.isAwaitExpression(node) && ts.isParenthesizedExpression(called)) called = called.expression;
  const found = schemaCall(called, checker) ?? decodeCall(called, checker);
  return found && (called === node ? parses : waitingParses).includes(found.method) ? found : undefined;
}

/** Whether an expression gives the value of a parse. The promise of `parseAsync` is none without its `await`. */
export const isParse = (node: ts.Node, checker: ts.TypeChecker) => !!parseCall(node, checker);

/** Whether a schema gives a Date. Zod 4 gives the one of the input, so code that has the input can change it. */
const holdsDate = ({ scalars, element, fields }: Schema): boolean =>
  !!scalars?.some(({ kind }) => kind === 'Date') ||
  (!!element && holdsDate(element)) ||
  [...(fields?.values() ?? [])].some((field) => !(field instanceof Unsupported) && holdsDate(field));

/** The same for an expression with {@link isParse}. */
export function parsesDate(node: ts.Node, checker: ts.TypeChecker): boolean {
  const { receiver } = parseCall(node, checker)!;
  const declaration = schemaConst(receiver, checker);
  return !!declaration && holdsDate(readSchema(declaration.initializer!, checker));
}

/** Whether a name is that of a type alias, which a schema of the same name does not make a use of the schema. */
export const namesType = (id: ts.Identifier): boolean => ts.isTypeAliasDeclaration(id.parent) && id.parent.name === id;

/**
 * The method if a name is the schema in a call such as `Schema.parse(x)`. Such a use reads the rules of the constant, not
 * its value.
 */
export function parsesWith(
  id: ts.Identifier,
  checker: ts.TypeChecker,
): { from: string; method: string; callee?: boolean } | undefined {
  const decoded = decodesWith(id, checker);
  if (decoded) return decoded;
  if (!ts.isPropertyAccessExpression(id.parent) || id.parent.expression !== id) return;
  const found = schemaCall(id.parent.parent, checker);
  if (!found || id.parent.parent !== found.call) return;
  if (waitingParses.includes(found.method)) {
    let outer: ts.Node = found.call.parent;
    while (ts.isParenthesizedExpression(outer)) outer = outer.parent;
    if (!ts.isAwaitExpression(outer))
      fail(found.call, `${id.text}.${found.method} gives a promise. Read its value with await ${short(found.call)}`);
  } else if (!parses.includes(found.method))
    fail(
      id.parent,
      `${id.text}.${found.method} is unsupported. Only parse, safeParse, parseAsync and safeParseAsync of a schema are read`,
    );
  return { from: 'zod', method: found.method };
}

/** The schema of a parse, see {@link parseCall}, what the report says of it, and the facts of its value. */
export function readParse(node: ts.Node, checker: ts.TypeChecker, policy: Policy) {
  const { call, receiver, symbol, method } = parseCall(node, checker)!;
  const effect = schemaPackage(symbol) === 'effect';
  const member = effect ? 'Type' : 'parse';
  const own = checker.getPropertyOfType(checker.getTypeAtLocation(receiver), member);
  const given = own && checker.getTypeOfSymbolAtLocation(own, call);
  const type = effect ? given : given?.getCallSignatures()[0]?.getReturnType();
  if (!type) return fail(call, `${short(receiver)} has no member ${member}`);
  const { name, schema, declaration } = found(receiver, type, call, checker);
  // A promise that gets an object with a function `then` calls it, and gives another value.
  if (method === 'parseAsync' && schema.fields?.has('then'))
    fail(call, `${short(receiver)} has a field then, which a promise calls if it is a function. Use safeParseAsync`);
  if (waitingParses.includes(method) && losesRules(installed(symbol)))
    fail(
      call,
      `${method} is unsupported for Zod 4 before 4.0.6, which accepts a wrong value of an optional field if other code removes the field from the input during the await. Zod 3.25 has such a version as zod/v4`,
    );
  if (waitingParses.includes(method) && holdsDate(schema))
    fail(
      call,
      `${method} of a schema with z.date is unsupported. Zod 4 gives the Date of the input, which other code can change during the await`,
    );
  const part = partOf(schema, policy);
  const trusted: TrustedDeclaration = {
    ...location(declaration),
    package: packageOf(symbol, call),
    name: `${effect ? `Schema.${method}(${name})` : `${name}.${method}`} (${basename(declaration.getSourceFile().fileName)})`,
    declaration: sources(declaration, checker)
      .map((statement) => statement.getText())
      .join('\n'),
  };
  return { part, trusted, facts: (value: string) => factsOf(schema, part, value, location(call)) };
}
