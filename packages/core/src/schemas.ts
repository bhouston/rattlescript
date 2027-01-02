import { basename } from 'node:path';
import ts from 'typescript';
import { platformFile } from './library.js';
import { hasStoreChecks, shapeStore, uninitializedKey } from './class-fields.js';
import type { TrustedDeclaration, Expr, Location, Nullable, Param, Scalar, Shape, Sort } from '@verifyscript/ir';
import {
  isNullable,
  nullable,
  presenceOf,
  predicate,
  arrayInputs,
  arraysOf,
  inputsOf,
  whenThere,
} from '@verifyscript/ir';
import { isDate, arrayType, literalText, nilOf, type Policy } from './declared-sorts.js';
import { schemaConst } from './schema-calls.js';
import { resolveSymbol } from './module-scope.js';
import { explain, maybeElement, maybeOf, mixedElement, presentType, reasonOf, refuseKey } from './records.js';
import { ifPresent } from './tagged-unions.js';
import {
  inputField,
  type Condition,
  type Test,
  type Schema,
  type Size,
  none,
  packageOf,
  short,
  binary,
  every,
  some,
  literal,
  notNaN,
  attempt,
  holdsDate,
} from './schema-parts.js';
import { fail, location, Unsupported } from './unsupported.js';
import { providers, providerOf, requireProvider, type SchemaProvider } from './schema-providers.js';

function readSchema(node: ts.Expression, checker: ts.TypeChecker, provider: SchemaProvider, depth = 0): Schema {
  if (depth > 100) fail(node, 'The schema is nested too deeply');
  if (ts.isParenthesizedExpression(node)) return readSchema(node.expression, checker, provider, depth + 1);
  if (ts.isIdentifier(node)) {
    const named = schemaConst(node, checker);
    if (named) return readSchema(named.initializer!, checker, provider, depth + 1);
  }

  return (
    provider.read(node, checker, (one) => readSchema(one, checker, provider, depth + 1)) ??
    fail(node, `Expected a schema made of ${provider.supported}. ${short(node)} is unsupported`)
  );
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
  return fieldsAgree(fields!, value, checker);
}

function fieldsAgree(fields: NonNullable<Schema['fields']>, value: ts.Type, checker: ts.TypeChecker): boolean {
  const properties = checker.getPropertiesOfType(value);
  return (
    properties.length === fields.size &&
    properties.every((property) => {
      const field = fields.get(property.name);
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
      'An object that can be null or undefined is supported in a schema only as a field or as a nullable element of an array that is not a result',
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
  // Use the same presence array as for (Record | null)[], separate from the presence of the array itself.
  const item = element!;
  const canBeNull = item.fields && item.nil.null && !item.nil.undefined;
  const { sort } = partOf(canBeNull ? { ...item, nil: none } : item, policy, 'array');
  if (!inputsIn('', { sort }).length) fail(node, 'No field of the objects in this array can be read');
  return {
    sort: canBeNull ? maybeElement(sort as Shape, 'boolean|null') : sort,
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

/** Gives what a condition says of the object `name` in an input, or in the element of one at `index`. */
type Conditions = (condition: Condition, name: string, sort: Shape, index?: Expr) => Expr;
/** The same for a value whose inputs are not known yet. */
export type ReadCondition = (inputs: Param[], ...given: Parameters<Conditions>) => Expr;
const inputsAt =
  (read: ReadCondition, name: string, part: Part): Conditions =>
  (...given) =>
    read(inputsIn(name, part), ...given);

/** What the schema says of the value `name`, or of its element at `index`. */
function factsOf(
  schema: Schema,
  { sort, array, nil }: Part,
  name: string,
  loc: Location,
  read: Conditions,
  index?: Expr,
): Expr[] {
  if (nil) {
    const there = whenThere(array ? presenceOf(name) : name, nil);
    return factsOf(schema, { sort, ...(array && { array }) }, name, loc, read).map((fact) => ifPresent(there, fact));
  }
  if (array) {
    const upper: Expr = { kind: 'length', name: arraysOf(name, sort)[0]!.name, loc };
    const at: Expr = { kind: 'var', name: '#element', loc };
    const lower: Expr = { kind: 'literal', value: 0, loc };
    const item = typeof sort === 'string' ? name : name + '[]';
    const maybe = typeof sort === 'string' ? undefined : maybeOf(sort);
    const facts = factsOf(schema.element!, { sort: maybe?.sort ?? sort }, item, loc, read, at);
    return [
      ...sizeFacts(schema.size, upper),
      ...facts.map((fact): Expr => ({
        kind: 'quantifier',
        op: 'forall',
        name: at.name,
        lower,
        upper,
        body: maybe ? ifPresent(whenThere(item, maybe.nil), fact, at.name) : fact,
        loc,
      })),
    ];
  }
  if (typeof sort !== 'string')
    return [
      ...sort.flatMap((part) =>
        factsOf(schema.fields!.get(part.name) as Schema, part, name + '.' + part.name, loc, read, index),
      ),
      // Like the other rules, a condition has the place where the schema is used, which can be another file.
      ...(schema.conditions ?? []).map((one) => ({ ...read(one, name, sort, index), loc })),
    ];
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

function found(name: ts.Node, type: ts.Type, at: ts.Node, checker: ts.TypeChecker, provider: SchemaProvider): Found {
  requireProvider(provider, checker, at);
  const declaration = schemaConst(name, checker);
  if (!declaration)
    return fail(at, `Expected a schema that a top-level const of the project names. ${short(name)} is unsupported`);
  const schema = readSchema(declaration.initializer!, checker, provider);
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

export function schemaTypeName(symbol: ts.Symbol | undefined, checker: ts.TypeChecker) {
  const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

  return providerOf(target)?.typeNames.includes(target!.name)
    ? target!.declarations!.find(ts.isTypeAliasDeclaration)
    : undefined;
}

// Resolve proof-only types while retaining the exact original type for the store audit.
function structural(node: ts.TypeNode, checker: ts.TypeChecker, depth = 0): Schema | undefined {
  if (depth > 12) return;
  if (ts.isParenthesizedTypeNode(node)) return structural(node.type, checker, depth + 1);
  if (ts.isTypeReferenceNode(node)) {
    const sym = resolveSymbol(node.typeName, checker);
    const alias = sym?.declarations?.find(ts.isTypeAliasDeclaration);
    if (!alias) return;
    if (!node.typeArguments && !alias.typeParameters) return structural(alias.type, checker, depth + 1);
    if (sym?.name !== 'Pick' || !platformFile(alias.getSourceFile()) || node.typeArguments?.length !== 2) return;
    const base = structural(node.typeArguments[0]!, checker, depth + 1);
    if (!base?.fields) return;
    const value = checker.getTypeFromTypeNode(node);
    const fields: NonNullable<Schema['fields']> = new Map();
    for (const p of checker.getPropertiesOfType(value)) {
      const original = base.fields.get(p.name);
      if (
        !original ||
        original instanceof Unsupported ||
        p.declarations?.length !== 1 ||
        p.declarations[0] !== original.node
      )
        return;
      fields.set(p.name, original);
    }
    const schema = { node, nil: none, fields };
    if (fields.size && agrees(schema, value, checker)) return schema;
  } else if (ts.isIntersectionTypeNode(node) && node.types.length === 2) {
    const [main, extra] = node.types;
    if (!ts.isTypeLiteralNode(extra)) return;
    const base = structural(main, checker, depth + 1);
    if (!base?.fields) return;
    const value = checker.getTypeFromTypeNode(node);
    if (
      checker.getIndexInfosOfType(value).length ||
      value.getCallSignatures().length ||
      value.getConstructSignatures().length
    )
      return;
    const fields = new Map(base.fields);
    for (const m of extra.members) {
      if (
        !ts.isPropertySignature(m) ||
        !ts.isIdentifier(m.name) ||
        !m.modifiers?.some((x) => x.kind === ts.SyntaxKind.ReadonlyKeyword) ||
        !m.type
      )
        return;
      const key = m.name.text;
      if (fields.has(key) || key === '__proto__') return;
      const prop = value.getProperty(key);
      if (!prop || prop.declarations?.length !== 1 || prop.declarations[0] !== m) return;
      const scalar = inputField(m, prop, checker)?.scalar;
      if (!scalar) return;
      fields.set(key, scalar);
    }
    if (fieldsAgree(fields, value, checker)) return { node, nil: none, fields };
  } else if (ts.isTypeQueryNode(node) && ts.isQualifiedName(node.exprName) && !node.typeArguments) {
    const { left, right } = node.exprName;
    const provider = providerOf(checker.getSymbolAtLocation(right));
    if (provider?.queryMember !== right.text || !provider.inputRecord) return;
    const value = checker.getTypeFromTypeNode(node);
    const decl = schemaConst(left, checker);
    const record = decl && provider.inputRecord(decl.initializer!, value, checker);
    if (record && agrees(record, value, checker)) {
      requireProvider(provider, checker, node);
      return record;
    }
  }
  return;
}

function auditStructural(at: ts.TypeNode, type: ts.Type, shape: Schema, checker: ts.TypeChecker): void {
  for (const [key, child] of shape.fields ?? []) {
    // Mapped fields can lack a valueDeclaration, so check initialization conservatively by key.
    const missing = uninitializedKey(key, checker);
    if (missing) fail(at, `A class can expose ${key} before initialization. ${missing}`);
    const problem = shapeStore(type, key, checker);
    if (problem) fail(at, problem);
    if (!(child instanceof Unsupported) && child.fields) {
      const field = type.getProperty(key)!;
      auditStructural(at, checker.getTypeOfSymbol(field), child, checker);
    }
  }
}

function schemaOfType(
  given: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  depth = 0,
  parameter = !!given?.parent && ts.isParameter(given.parent),
): Schema | undefined {
  let type = given;
  while (type && ts.isParenthesizedTypeNode(type)) type = type.type;
  if (!type || depth > 20) return;
  const element = arrayType(type, checker)?.element;
  if (element) {
    const own = schemaOfType(element, checker, depth + 1);
    return own && { node: type, nil: none, element: own };
  }

  // Plain aliases are followed by the ordinary type reader below.
  if (parameter && hasStoreChecks(checker) && !(ts.isTypeReferenceNode(type) && !type.typeArguments)) {
    const record = structural(type, checker);
    if (record) {
      auditStructural(type, checker.getTypeFromTypeNode(type), record, checker);
      return record;
    }
  }
  if (ts.isTypeQueryNode(type) && ts.isQualifiedName(type.exprName) && !type.typeArguments) {
    const { left, right } = type.exprName;
    const provider = providerOf(checker.getSymbolAtLocation(right));
    if (provider?.queryMember === right.text) {
      const value = checker.getTypeFromTypeNode(type);
      return found(left, value, type, checker, provider).schema;
    }
  }
  if (!ts.isTypeReferenceNode(type)) return;
  const symbol = resolveSymbol(type.typeName, checker);
  // A schema and its type often share one name.
  const declaration = symbol?.declarations?.find(ts.isTypeAliasDeclaration);
  if (!type.typeArguments)
    return declaration && !declaration.typeParameters
      ? schemaOfType(declaration.type, checker, depth + 1, parameter)
      : undefined;
  const provider = providerOf(symbol);
  if (!provider || !schemaTypeName(symbol, checker)) return;
  const [argument] = type.typeArguments;
  if (type.typeArguments.length !== 1 || !argument || !ts.isTypeQueryNode(argument) || argument.typeArguments)
    return fail(type, `Expected ${type.typeName.getText()}<typeof S>, where S is a schema in a top-level const`);
  return found(argument.exprName, checker.getTypeFromTypeNode(type), type, checker, provider).schema;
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

export function refuseOtherSchema(type: ts.Node, checker: ts.TypeChecker, at = type, depth = 0): void {
  if (depth > 20) return;
  if (ts.isIdentifier(type)) {
    const symbol = resolveSymbol(type, checker);
    const declarations = symbol?.declarations ?? [];

    for (const provider of providers) provider.refuse(symbol, at);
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
  if (objects.nil.null || objects.nil.undefined) partOf(objects, policy);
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
  read: ReadCondition,
  single?: 'always' | 'optional',
  nil?: Nullable,
): Expr[] {
  const object = nil && type && presentType(type, checker);
  const schema = schemaOfType(object ?? type, checker);
  if (!schema) return [];
  const loc = location(type!);
  const facts = (part: Part) => factsOf(schema, part, name, loc, inputsAt(read, name, part));
  if (nil) return facts({ ...partOf(schema, policy, schema.element ? undefined : 'nullable'), nil });
  if (!single) return facts(partOf(schema, policy));
  const list = { sort: partOf(schema, policy, 'array').sort, array: true as const };
  const reads = inputsAt(read, name, list);
  if (single === 'always')
    return factsOf(schema, { sort: list.sort }, name + '[]', loc, reads, { kind: 'literal', value: 0, loc });
  return factsOf({ node: schema.node, nil: none, element: schema }, list, name, loc, reads);
}

/** The names in a node that stand for a schema, or for a type that one gives. */
export function schemaNames(node: ts.Node, checker: ts.TypeChecker, seen = new Set<ts.Node>()): string[] {
  if (seen.has(node)) return [];
  seen.add(node);
  if (ts.isIdentifier(node)) {
    const symbol = resolveSymbol(node, checker);
    const alias = symbol?.declarations?.find(ts.isTypeAliasDeclaration);
    return (schemaConst(node, checker) && providerOf(checker.getTypeAtLocation(node).getSymbol())) ||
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

export function parseCall(node: ts.Node, checker: ts.TypeChecker) {
  let called = ts.isAwaitExpression(node) ? node.expression : node;
  while (ts.isAwaitExpression(node) && ts.isParenthesizedExpression(called)) called = called.expression;

  for (const provider of providers) {
    const parsed = provider.parse(called, checker, called !== node);
    if (parsed) return { ...parsed, provider };
  }
}
/** Whether an expression gives the value of a parse. The promise of `parseAsync` is none without its `await`. */
export const isParse = (node: ts.Node, checker: ts.TypeChecker) => !!parseCall(node, checker);

/** The same for an expression with {@link isParse}. */
export function parsesDate(node: ts.Node, checker: ts.TypeChecker): boolean {
  const { receiver, provider } = parseCall(node, checker)!;
  const declaration = schemaConst(receiver, checker);
  return !!declaration && holdsDate(readSchema(declaration.initializer!, checker, provider));
}

/** Whether a name is that of a type alias, which a schema of the same name does not make a use of the schema. */
export const namesType = (id: ts.Identifier): boolean => ts.isTypeAliasDeclaration(id.parent) && id.parent.name === id;
export function parsesWith(
  id: ts.Identifier,
  checker: ts.TypeChecker,
): { from: string; method: string; callee?: boolean } | undefined {
  for (const provider of providers) {
    const use = provider.use(id, checker);
    if (use) {
      requireProvider(provider, checker, id);
      return { ...use, from: provider.name };
    }
  }
}
/** The schema of a parse, see {@link parseCall}, what the report says of it, and the facts of its value. */
export function readParse(node: ts.Node, checker: ts.TypeChecker, policy: Policy, read: ReadCondition) {
  const parsed = parseCall(node, checker)!;
  const { call, receiver, symbol, method, provider } = parsed;
  const { member } = provider.output;
  const own = checker.getPropertyOfType(checker.getTypeAtLocation(receiver), member);
  const given = own && checker.getTypeOfSymbolAtLocation(own, call);

  const type = provider.output.call ? given?.getCallSignatures()[0]?.getReturnType() : given;
  if (!type) return fail(call, `${short(receiver)} has no member ${member}`);
  const { name, schema, declaration } = found(receiver, type, call, checker, provider);

  provider.validate?.(parsed, schema);
  const part = partOf(schema, policy);
  const trusted: TrustedDeclaration = {
    ...location(declaration),
    package: packageOf(symbol, call, provider),
    name: `${provider.label(name, method)} (${basename(declaration.getSourceFile().fileName)})`,
    declaration: sources(declaration, checker)
      .map((statement) => statement.getText())
      .join('\n'),
  };
  return {
    part,
    trusted,
    facts: (value: string) => factsOf(schema, part, value, location(call), inputsAt(read, value, part)),
  };
}
