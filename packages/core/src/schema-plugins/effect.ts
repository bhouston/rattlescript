import { validSchemaLength } from '../verified-es.js';
import type { SchemaProvider } from '../schema-providers.js';
import ts from 'typescript';
import { schemaConst } from '../schema-calls.js';
import { resolveSymbol } from '../module-scope.js';
import { fail, Unsupported } from '../unsupported.js';
import {
  installed,
  inputField,
  short,
  compare,
  conditionForm,
  conditionOf,
  exactly,
  literalOf,
  math,
  measure,
  none,
  notNaN,
  numberOf,
  objectOf,
  packageOf,
  union,
  type Read,
  type Schema,
  type Test,
} from '../schema-parts.js';

// The source of an Effect schema, read as the same `Schema` as one of Zod. A rule becomes a fact only if each compared
// version of Effect 3 enforces it:
//
// - `Schema.Number` accepts NaN and the infinities, so it gives no fact. `nonNaN` and `finite` are rules of their own.
// - `int` is a safe integer. `minLength` and `maxLength` count UTF-16 units, as `length` does.
// - All rules of a `.pipe` hold together, also those for the length of an array.
// - The annotation `decodingFallback` gives a value that no rule has seen, so only annotations of text are read.
// - A decoder makes a new object and a new array each time, and reads each field of the input once.
//
// Every other name is rejected, because one such as `transform` or `brand` can give another value or type.
// tests/effect-schemas.test.ts runs Effect against each fact, and scripts/compare-effect.ts all versions.

const file = /[\\/]node_modules[\\/]effect[\\/](?:.*[\\/])?(?:Schema|ParseResult|Pipeable)\.d\.[cm]?ts$/;

/** The symbol behind a name or a property, if the schema module of the package effect declares it. */
function effectSymbol(node: ts.Node, checker: ts.TypeChecker): ts.Symbol | undefined {
  const name = ts.isPropertyAccessExpression(node) ? node.name : node;
  const symbol = ts.isIdentifier(name) ? resolveSymbol(name, checker) : undefined;
  const from = symbol?.declarations;
  return from?.length && from.every((d) => file.test(d.getSourceFile().fileName)) ? symbol : undefined;
}

/** The name of an export of the module, as in `Schema.Number`. The package declares it as `Number$`. */
function exported(node: ts.Node, checker: ts.TypeChecker): string | undefined {
  const symbol = effectSymbol(node, checker);
  const member = symbol?.declarations!.some((d) => ts.isTypeElement(d) || ts.isClassElement(d));
  return symbol && !member ? symbol.name.replace(/\$$/, '') : undefined;
}

/** What is read of the schema module. */
const effectParts =
  'Struct, Array, NonEmptyArray, Union, NullOr, Literal, optional, String, Number, Int, Positive and Boolean, and the rules int, between, greaterThan, greaterThanOrEqualTo, lessThan, lessThanOrEqualTo, positive, nonNegative, negative, nonPositive, nonNaN, finite, minLength, maxLength, minItems, maxItems and filter';
const unread = (name: string) => `Schema.${name} is unsupported in a schema. Only ${effectParts} are read`;

const textual = /^(?:title|description|identifier|message)$/;
/** Refuse annotations that can say more than a text, such as `decodingFallback`, which replaces a wrong value. */
function onlyText(given: ts.Expression | undefined) {
  if (!given) return;
  const text = (value: ts.Expression) =>
    ts.isStringLiteralLike(ts.isArrowFunction(value) ? (value.body as ts.Expression) : value);
  const plain =
    ts.isObjectLiteralExpression(given) &&
    given.properties.every(
      (p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && textual.test(p.name.text) && text(p.initializer),
    );
  if (!plain)
    fail(
      given,
      'An annotation of a schema is read only as an object with title, description, identifier or message, each with a text. Others such as decodingFallback can give a value that no rule has checked',
    );
}

const isInteger: Test = (value) => math('isInteger', value);
const orders: { [rule: string]: [op: string, limit?: number] } = {
  greaterThan: ['>'],
  greaterThanOrEqualTo: ['>='],
  lessThan: ['<'],
  lessThanOrEqualTo: ['<='],
  positive: ['>', 0],
  nonNegative: ['>=', 0],
  negative: ['<', 0],
  nonPositive: ['<=', 0],
};
/** The facts of the rules without a limit. */
const plains = new Map<string, Test[]>([
  ['int', [isInteger, compare('>=', Number.MIN_SAFE_INTEGER), compare('<=', Number.MAX_SAFE_INTEGER)]],
  ['nonNaN', [notNaN]],
  ['finite', [(value) => math('isFinite', value)]],
]);
const lengths = new Map([
  ['minLength', 'string'],
  ['maxLength', 'string'],
  ['minItems', 'array'],
  ['maxItems', 'array'],
]);

/** The schema with one rule of a `.pipe(...)`, such as `Schema.greaterThan(0)`. */
function withRule(inner: Schema, given: ts.Expression, checker: ts.TypeChecker): Schema {
  const name = ts.isCallExpression(given) ? exported(given.expression, checker) : undefined;
  if (!name || !ts.isCallExpression(given))
    return fail(given, 'A rule in .pipe is read only where it is written there, as in .pipe(Schema.greaterThan(0))');
  if (given.typeArguments || given.arguments.some(ts.isSpreadElement)) fail(given, unread(name));
  if (name === 'filter') {
    const [test, notes] = given.arguments;
    if (!test || given.arguments.length > 2) fail(given, unread(name));
    onlyText(notes);
    // It gets the value itself, which it cannot change if it is not an object.
    if (inner.scalars) return { ...inner, node: given };
    const condition = inner.nil.null || inner.nil.undefined || !inner.fields ? undefined : conditionOf(test, checker);
    if (!condition)
      fail(
        given,
        `Schema.filter after a Struct is read only with ${conditionForm}. Another one can change the fields after their rules were checked`,
      );
    return { ...inner, node: given, conditions: [...(inner.conditions ?? []), condition] };
  }
  const only = inner.open && inner.scalars![0]!;
  /** The limits of a rule. NaN stands for one that cannot be read. A text can follow them. */
  const limits = (count: number) => {
    if (given.arguments.length < count || given.arguments.length > count + 1) fail(given, unread(name));
    onlyText(given.arguments[count]);
    return given.arguments.slice(0, count).map((one) => numberOf(one) ?? NaN);
  };
  const add = (tests: Test[]): Schema => ({
    ...inner,
    node: given,
    scalars: [{ ...only!, tests: [...only!.tests, ...tests] }],
  });
  const plain = plains.get(name);
  const number = Object.hasOwn(orders, name) || plain || name === 'between';
  const kind = number ? 'float64' : lengths.get(name);
  if (!kind) fail(given, unread(name));
  if (kind === 'array' ? !inner.element || inner.nil.undefined : only?.kind !== kind)
    fail(
      given,
      `Schema.${name} is read only after Schema.${kind === 'float64' ? 'Number' : kind === 'array' ? 'Array' : 'String'} and other rules`,
    );
  if (number) {
    if (plain) {
      limits(0);
      return add(plain);
    }
    const bounds = (ops: string[], from: number[]) =>
      add(ops.flatMap((op, i) => (Number.isNaN(from[i]) ? [] : [compare(op, from[i]!)])));
    if (name === 'between') return bounds(['>=', '<='], limits(2));
    const [op, fixed] = orders[name]!;
    return bounds([op], fixed === undefined ? limits(1) : [...limits(0), fixed]);
  }
  const [limit] = limits(1);
  if (limit === undefined || !validSchemaLength(limit)) return { ...inner, node: given };
  const least = name.startsWith('min');
  if (kind === 'string') return add([measure(least ? '>=' : '<=', limit)]);
  const { size = {} } = inner;
  return {
    ...inner,
    node: given,
    size: least
      ? { ...size, least: Math.max(limit, size.least ?? 0) }
      : { ...size, most: Math.min(limit, size.most ?? Infinity) },
  };
}

const kinds = { Number: 'float64', String: 'string', Boolean: 'boolean' } as const;

/** The schema that an expression makes with the package effect. Undefined for an expression of something else. */
function readEffect(node: ts.Expression, checker: ts.TypeChecker, inner: Read): Schema | undefined {
  const call = ts.isCallExpression(node) ? node : undefined;
  const at = call ? call.expression : node;
  const symbol = effectSymbol(at, checker);
  if (!symbol) return;
  packageOf(symbol, at, effect);
  const name = exported(at, checker);
  const given = call?.arguments ?? [];
  if (call && (call.typeArguments || call.questionDotToken || given.some(ts.isSpreadElement)))
    fail(call, 'Expected a call without type arguments and spread arguments in a schema');
  if (!name) {
    if (!call || !ts.isPropertyAccessExpression(at) || at.questionDotToken)
      return fail(node, `.${symbol.name} is unsupported in a schema. Only .pipe and .annotations are read`);
    if (symbol.name === 'pipe') return given.reduce((own, one) => withRule(own, one, checker), inner(at.expression));
    if (symbol.name !== 'annotations')
      fail(at.name, `The schema method .${symbol.name}() is unsupported. Only .pipe and .annotations are read`);
    onlyText(given[0]);
    return { ...inner(at.expression), node };
  }
  const made = { node, nil: none };
  if (!call) {
    if (name === 'Int' || name === 'Positive') {
      const tests = name === 'Int' ? plains.get('int')! : [compare('>', 0)];
      return { ...made, open: true, scalars: [{ kind: 'float64', type: 'number', tests }] };
    }
    if (!Object.hasOwn(kinds, name)) fail(node, unread(name));
    const type = name.toLowerCase();
    return { ...made, open: true, scalars: [{ kind: kinds[name as keyof typeof kinds], type, tests: [] }] };
  }
  const [first] = given;
  switch (name) {
    case 'Struct':
      if (given.length !== 1 || !ts.isObjectLiteralExpression(first!))
        return fail(call, 'Schema.Struct is read only with one object literal of fields');
      return objectOf(call, first, inner);
    case 'NonEmptyArray':
      if (given.length !== 1) fail(call, 'Schema.NonEmptyArray is read only with one schema');
      return { ...made, element: inner(first!), size: { least: 1 } };
    case 'NullOr': {
      if (given.length !== 1) fail(call, 'Schema.NullOr is read only with one schema');
      const own = inner(first!);
      if (own.fields) return { ...own, node, open: undefined, nil: { ...own.nil, null: true } };
      return union([own, { node, nil: { ...none, null: true }, scalars: [] }], call);
    }
    case 'Array':
      if (given.length !== 1) fail(call, 'Schema.Array is read only with one schema');
      return { ...made, element: inner(first!) };
    case 'optional': {
      if (given.length !== 1) fail(call, 'Schema.optional is read only with one schema');
      const own = inner(first!);
      return { ...own, node, open: undefined, nil: { ...own.nil, undefined: true } };
    }
    case 'Union':
      if (!given.length) fail(call, 'Schema.Union is read only with a list of schemas');
      return union(given.map(inner), call);
    case 'Literal': {
      const values = given.map((one) => (one.kind === ts.SyntaxKind.NullKeyword ? null : literalOf(one)));
      if (!values.length || values.includes(undefined))
        fail(call, 'Schema.Literal is read only with null and string, number, bigint and boolean literals');
      // Effect accepts -0 for the literal 0, and TypeScript gives the field the type 0.
      if (values.some((one) => typeof one === 'number' && (one === 0 || !Number.isFinite(one))))
        fail(call, 'Schema.Literal of 0 also accepts -0, and one of an infinity is unsupported. Use Schema.Number');
      return {
        ...made,
        nil: { ...none, null: values.includes(null) },
        scalars: values.flatMap((one) => (one === null || one === undefined ? [] : [exactly(one)])),
      };
    }
    default:
      return fail(call, unread(name));
  }
}

const decoder = 'decodeUnknownSync';
const decoders = /^(?:decode|validate|encode|is$|asserts$)/;

/** The call in `Schema.decodeUnknownSync(Order)(input)`, with the expression for the schema. */
function decodeCall(node: ts.Node, checker: ts.TypeChecker) {
  if (!ts.isCallExpression(node)) return;
  const alias = ts.isIdentifier(node.expression) && schemaConst(node.expression, checker);
  // Follow only a local, immutable binding to the package factory itself.
  // A decoded value is still checked against the original schema at each call.
  if (alias && (alias.getSourceFile() !== node.getSourceFile() || alias.type || ts.getJSDocType(alias))) return;
  const made = alias ? alias.initializer! : node.expression;
  if (!ts.isCallExpression(made)) return;
  if (exported(made.expression, checker) !== decoder) return;
  const [receiver] = made.arguments;
  if (!receiver || made.arguments.length !== 1 || made.typeArguments || made.questionDotToken)
    return fail(made, `Expected Schema.${decoder}(S)(value) without options`);
  return { call: node, receiver, symbol: effectSymbol(made.expression, checker)!, method: decoder };
}

/**
 * The function if a name is a part of `Schema.decodeUnknownSync`, or the schema that it gets. A use of another function
 * for the values of a schema has a message.
 */
function decodesWith(id: ts.Identifier, checker: ts.TypeChecker) {
  if (ts.isCallExpression(id.parent) && id.parent.expression === id && decodeCall(id.parent, checker))
    return { method: decoder, callee: true };
  let at: ts.Node = id;
  while (ts.isPropertyAccessExpression(at.parent) && at.parent.name === at) at = at.parent;
  // `Schema` in `Schema.decodeUnknownSync`
  if (ts.isPropertyAccessExpression(at.parent) && effectSymbol(at.parent, checker)) at = at.parent;
  const made = at.parent;
  if (!ts.isCallExpression(made) || (at !== made.expression && !made.arguments.includes(at as ts.Expression))) return;
  const name = exported(made.expression, checker);
  if (!name) return;
  if (!decoders.test(name)) return fail(made, `Schema.${name} is read only in a schema that a top-level const names`);
  if (name !== decoder)
    fail(made, `Schema.${name} is unsupported. Only Schema.${decoder}(S)(value) gives the facts of a schema`);
  if (!ts.isCallExpression(made.parent) || made.parent.expression !== made)
    fail(made, `Call the decoder where it is made, as in Schema.${decoder}(S)(value)`);
  return { method: name, callee: at === made.expression };
}

// Only the TypeScript input shape of a closed Effect 4 Struct. A field
// declared with Int, a filter or a transformation gets no rule from it.
function inputRecord(node: ts.Expression, type: ts.Type, checker: ts.TypeChecker, depth = 0): Schema | undefined {
  if (depth > 4) return;
  if (!ts.isCallExpression(node) || node.arguments.length !== 1 || node.typeArguments || node.questionDotToken) return;
  const source = node.arguments[0]!;
  if (
    !ts.isObjectLiteralExpression(source) ||
    !source.properties.length ||
    exported(node.expression, checker) !== 'Struct'
  )
    return;
  const { name, version } = installed(effectSymbol(node.expression, checker)!);
  if (name !== 'effect' || typeof version !== 'string' || !/^4\.\d+\.\d+$/.test(version)) return;
  if (!type.getSymbol()?.declarations?.some(ts.isMappedTypeNode)) return;
  const printed = checker.typeToTypeNode(
    type,
    node,
    ts.NodeBuilderFlags.InTypeAlias | ts.NodeBuilderFlags.NoTruncation,
  );
  if (
    !printed ||
    !ts.isTypeLiteralNode(printed) ||
    printed.members.length !== source.properties.length ||
    !printed.members.every(
      (m) => ts.isPropertySignature(m) && m.modifiers?.some((x) => x.kind === ts.SyntaxKind.ReadonlyKeyword),
    )
  )
    return;
  const fields: NonNullable<Schema['fields']> = new Map();
  for (const prop of source.properties) {
    if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) || prop.name.text === '__proto__') return;
    const key = prop.name.text;
    const field = checker.getPropertyOfType(type, key);
    if (!field || fields.has(key) || field.declarations?.length !== 1 || field.declarations[0] !== prop) return;
    const part = inputField(prop, field, checker);
    if (!part) return;
    const { scalar, present, nil } = part;
    if (scalar) {
      fields.set(key, scalar);
      continue;
    }
    if (
      checker.isArrayType(present) &&
      present.getSymbol()?.name === 'ReadonlyArray' &&
      checker.getIndexTypeOfType(present, ts.IndexKind.Number) === checker.getStringType()
    ) {
      // No semantics for this field. Any attempt to read it will fail.
      fields.set(key, new Unsupported(prop, 'A structural record cannot read its array fields'));
      continue;
    }
    if (nil.null || nil.undefined) return;
    const inner = schemaConst(prop.initializer, checker)?.initializer ?? prop.initializer;
    const nested = inputRecord(inner, present, checker, depth + 1);
    if (!nested) return;
    fields.set(key, nested);
  }
  return { node, fields, nil: none };
}

export const effect: SchemaProvider = {
  name: 'effect',
  title: 'Effect',
  versions: { 3: { from: 10, to: [22, 6] } },
  typeNames: ['Type'],
  queryMember: 'Type',
  inputRecord,
  supported: effectParts,
  read: readEffect,
  use: decodesWith,
  output: { member: 'Type', call: false },
  parse(node, checker, awaited) {
    if (!awaited) return decodeCall(node, checker);
  },
  label: (name, method) => 'Schema.' + method + '(' + name + ')',
  refuse(symbol, at) {
    const declarations = symbol?.declarations ?? [];
    if (declarations.some((d) => /[\\/]node_modules[\\/]@effect[\\/]schema[\\/]/.test(d.getSourceFile().fileName)))
      fail(at, 'The package @effect/schema is unsupported. Use Schema of the package effect, 3.10 or later');
    if (declarations.some((d) => /[\\/]node_modules[\\/]effect[\\/]/.test(d.getSourceFile().fileName)))
      fail(
        at,
        `${short(at)} of the package effect is unsupported as a type. Use typeof S.Type or Schema.Schema.Type<typeof S>, where S is a schema in a top-level const`,
      );
  },
  // Referenced by unrelated declarations even in projects without DOM types.
  missingPlatformNames: ['URL', 'AbortSignal', 'ReadableStream', 'QueuingStrategy'],
};
