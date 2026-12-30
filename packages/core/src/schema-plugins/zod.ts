import { validSchemaLength } from '../verified-es.js';
import type { Scalar } from '@verifyscript/ir';
import ts from 'typescript';
import { schemaConst } from '../schema-calls.js';
import {
  conditionForm,
  conditionOf,
  type Test,
  type Alternative,
  type Schema,
  none,
  schemaPackage,
  installed,
  packageOf,
  short,
  math,
  compare,
  notNaN,
  measure,
  numberOf,
  bigintOf,
  union,
  literalOf,
  kindOf,
  exactly,
  objectOf,
  type Read,
  holdsDate,
} from '../schema-parts.js';
import { fail, Unsupported } from '../unsupported.js';
import type { SchemaProvider } from '../schema-providers.js';

const fromZod = (symbol: ts.Symbol | undefined) => schemaPackage(symbol) === 'zod';
/** The call of a method of a schema, as in `Order.parse(input)`. */
function schemaCall(node: ts.Node, checker: ts.TypeChecker) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const { expression: receiver, name } = node.expression;
  if (!schemaConst(receiver, checker)) return;
  const symbol = checker.getSymbolAtLocation(name);
  return fromZod(symbol) ? { call: node, receiver, symbol: symbol!, method: name.text } : undefined;
}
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

const supported = 'z.object, z.array, z.number, z.string, z.boolean, z.bigint, z.date, z.literal, z.enum and z.union';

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
          ((/^(?:message|error)$/.test(p.name.getText()) && ts.isStringLiteralLike(p.initializer)) ||
            // Where `.refine` reports the error.
            (p.name.getText() === 'path' &&
              ts.isArrayLiteralExpression(p.initializer) &&
              p.initializer.elements.every(ts.isStringLiteralLike))),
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
  if (limit === undefined || !validSchemaLength(limit)) return [];
  return [method === 'max' ? undefined : limit, method === 'min' ? undefined : limit];
}

/** The schema of a method such as `.min(1)` on another schema. */
function extended(inner: Schema, method: string, call: ts.CallExpression, checker: ts.TypeChecker, read: Read) {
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
      return union([inner, read(call.arguments[0] ?? call)], call);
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
  if (inner.fields && method === 'refine' && !nil.null && !nil.undefined) {
    const condition = conditionOf(values(call, 1)?.[0], checker);
    if (condition) return { ...own, conditions: [...(inner.conditions ?? []), condition] };
    fail(
      name(call),
      `.refine on an object is read only with ${conditionForm}, and a message or a path. Another one can change the fields after their rules were checked`,
    );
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

function base(call: ts.CallExpression, method: string, checker: ts.TypeChecker, read: Read): Schema {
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
        members.map((one) => read(one)),
        call,
      );
    }
    case 'array': {
      const element = values(call, 1)?.[0];
      if (!element) return fail(call, 'z.array is read only with one schema');
      return { ...made, element: read(element) };
    }
    case 'object': {
      if (call.arguments.length !== 1 || !first || !ts.isObjectLiteralExpression(first))
        return fail(call, 'z.object is read only with one object literal of fields');
      return objectOf(call, first, (one) => read(one));
    }
    default:
      return fail(call.expression, `z.${method} is unsupported in a schema. Only ${supported} are read`);
  }
}

function readZod(node: ts.Expression, checker: ts.TypeChecker, read: Read): Schema | undefined {
  if (
    !ts.isCallExpression(node) ||
    node.questionDotToken ||
    node.typeArguments ||
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.questionDotToken ||
    node.arguments.some(ts.isSpreadElement)
  )
    return;
  const { expression: receiver, name } = node.expression;
  const symbol = checker.getSymbolAtLocation(name);
  if (!fromZod(symbol)) fail(name, `${short(node.expression)} is not declared by the package zod`);
  packageOf(symbol!, name, zod);
  // The namespace of the package, as in `z.number()`, is no constant of the project. `z.coerce` has some of its methods,
  // which convert the input before they check it, so the value has the same rules.
  const coerced =
    ts.isPropertyAccessExpression(receiver) &&
    receiver.name.text === 'coerce' &&
    fromZod(checker.getSymbolAtLocation(receiver.name));
  const from = coerced ? receiver.expression : receiver;
  if (ts.isIdentifier(from) && !schemaConst(from, checker)) return base(node, name.text, checker, read);
  return extended(read(receiver), name.text, node, checker, read);
}
const parses = ['parse', 'safeParse'];
const waitingParses = ['parseAsync', 'safeParseAsync'];
/** An optional key can disappear during a parse, even in an object inside an array. */
const hasOptionalField = ({ element, fields }: Schema): boolean =>
  (!!element && hasOptionalField(element)) ||
  [...(fields?.values() ?? [])].some(
    (field) => !(field instanceof Unsupported) && (field.nil.undefined || hasOptionalField(field)),
  );

/**
 * The method if a name is the schema in a call such as `Schema.parse(x)`. Such a use reads the rules of the constant, not
 * its value.
 */
function parsesWith(id: ts.Identifier, checker: ts.TypeChecker): { method: string; callee?: boolean } | undefined {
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
  return { method: found.method };
}

export const zod: SchemaProvider = {
  name: 'zod',
  title: 'Zod',
  versions: { 3: { from: 11, to: [25, 76] }, 4: { from: 0, to: [6, 7] } },
  typeNames: ['infer', 'output', 'TypeOf'],
  supported,
  read: readZod,
  use: parsesWith,
  output: { member: 'parse', call: true },
  label: (name, method) => name + '.' + method,
  fresh(node, checker) {
    return schemaCall(node, checker)?.method === 'parse';
  },
  parse(node, checker, awaited) {
    const found = schemaCall(node, checker);
    if (found && (awaited ? waitingParses : parses).includes(found.method))
      return {
        ...found,
        result: found.method.startsWith('safe')
          ? {
              tag: 'success',
              value: 'data',
              error: 'error',
              reason: 'Only success and data of a safeParse result can be read. Nothing is known of error',
            }
          : undefined,
      };
  },
  refuse(symbol, at) {
    if (fromZod(symbol) && symbol!.name === 'input')
      fail(at, 'z.input is the type of a value before the parse, so no rule holds. Use z.infer');
  },
  validate({ call, method, symbol, receiver }, schema) {
    // A promise that gets an object with a function `then` calls it, and gives another value.
    if (method === 'parseAsync' && schema.fields?.has('then'))
      fail(call, `${short(receiver)} has a field then, which a promise calls if it is a function. Use safeParseAsync`);
    if (waitingParses.includes(method) && losesRules(installed(symbol)))
      fail(
        call,
        `${method} is unsupported for Zod 4 before 4.0.6, which accepts a wrong value of an optional field if other code removes the field from the input during the await. Zod 3.25 has such a version as zod/v4`,
      );
    if (hasOptionalField(schema) && losesRules(installed(symbol)))
      fail(
        call,
        `${method} with an optional field is unsupported for Zod 4 before 4.0.6, including zod/v4 in Zod 3.25. Without the generated parser a getter can remove the field and Zod can accept an invalid value`,
      );
    if (waitingParses.includes(method) && holdsDate(schema))
      fail(
        call,
        `${method} of a schema with z.date is unsupported. Zod 4 gives the Date of the input, which other code can change during the await`,
      );
  },
  // Variance only decides assignability between schemas. Shared lowering checks each value type.
  varianceException: true,
};
