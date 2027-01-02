import ts from 'typescript';
import type { Expr, Location, Scalar } from '@verifyscript/ir';
import { nilOf } from './declared-sorts.js';
import { fail, Unsupported } from './unsupported.js';

// What schema readers share: the schema that they give, its facts, and the installed package.

export type Test = (value: Expr) => Expr;
/** One kind of values that a scalar schema gives, with what is known of them. */
export interface Alternative {
  kind: Scalar | 'Date';
  /** The type that TypeScript gives it, as in `number` or `"a"`. A default adds none. */
  type?: string;
  tests: Test[];
}
export interface Schema {
  node: ts.Node;
  /** Which of null and undefined it gives beside its other values. */
  nil: { null: boolean; undefined: boolean };
  /** Whether another method can still add a rule to the schema. */
  open?: true;
  scalars?: Alternative[];
  /** The fields of an object, or why one cannot be read. */
  fields?: Map<string, Schema | Unsupported>;
  /** What holds between the fields of an object, as in `(o) => o.min <= o.max`. */
  conditions?: Condition[];
  /** The elements of an array. */
  element?: Schema;
  size?: Size;
}
/** The limits for the length of an array. `empty` allows an empty array beside them. */
export interface Size {
  least?: number;
  most?: number;
  empty?: true;
}
export const none = { null: false, undefined: false };

const inPackage = /^(.*[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)[\\/])/;
export const packageName = (file: string) => inPackage.exec(file)?.[2]?.replace('\\', '/');
/** The package of schemas that declares a symbol. */
export function schemaPackage(symbol: ts.Symbol | undefined): string | undefined {
  const names = new Set(symbol?.declarations?.map((d) => packageName(d.getSourceFile().fileName)));
  return names.size === 1 ? [...names][0] : undefined;
}
interface Range {
  from: number;
  to: readonly [minor: number, patch: number];
}
export interface SchemaPackage {
  name: string;
  title: string;
  versions: Record<string, Range>;
}

/** The read type of a structural input field. Nothing about decoding or validation is assumed. */
export function inputField(node: ts.Node, field: ts.Symbol, checker: ts.TypeChecker) {
  const value = checker.getTypeOfSymbolAtLocation(field, node);
  const nil = nilOf(value);
  // exactOptionalPropertyTypes can exclude undefined from the declared write type.
  // A read of an absent optional field still yields undefined.
  if (field.flags & ts.SymbolFlags.Optional) nil.undefined = true;
  else if (nil.undefined) return;
  // A missing own property would expose a method instead of undefined.
  if (nil.undefined && field.name in Object.prototype)
    fail(node, `Every object has a member ${field.name}, so this field cannot be optional`);
  const present = checker.getNonNullableType(value);
  if (present.flags & ts.TypeFlags.Any || value.flags & ts.TypeFlags.Unknown) return;
  const kind =
    present === checker.getNumberType()
      ? 'float64'
      : present === checker.getStringType()
        ? 'string'
        : present === checker.getBooleanType()
          ? 'boolean'
          : undefined;
  const scalars: Alternative[] = [];
  if (kind) scalars.push({ kind, type: kind === 'float64' ? 'number' : kind, tests: [] });
  else if (present.isUnion() && present.types.every((t) => t.isStringLiteral())) {
    // Compare the literal domain with TypeScript, then prove over all strings.
    for (const t of present.types) scalars.push({ kind: 'string', type: JSON.stringify(t.value), tests: [] });
  }
  return { present, nil, scalar: scalars.length ? { node, nil, scalars } : undefined };
}

/** The file of the package that declares a symbol, and what its package.json says. */
export function installed(symbol: ts.Symbol): { file: string; name?: unknown; version?: unknown } {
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

/** The installed package, including its version. Only the versions whose rules were compared are read. */
export function packageOf(symbol: ts.Symbol, at: ts.Node, provider: SchemaPackage): string {
  const own = schemaPackage(symbol)!;
  const { name, version } = installed(symbol);
  // Another package can be installed under the same name via an npm alias.
  if (provider.name !== own || name !== own || typeof version !== 'string')
    return fail(at, `Expected the package ${own}. The installed package is ${String(name)}@${String(version)}`);
  const [, major, minor, patch] = /^(\d+)\.(\d+)\.(\d+)$/.exec(version) ?? [];
  const range = provider.versions[major!];
  if (!range || Number(minor) < range.from || Number(minor) > range.to[0]) {
    const versions = Object.entries(provider.versions).map(([of, { from, to }]) => `${of}.${from} to ${of}.${to[0]}`);
    return fail(
      at,
      `The rules of ${own}@${version} are untested. Only schemas of ${provider.title} ${versions.join(' and ')} are read`,
    );
  }
  const newer = Number(minor) === range.to[0] && Number(patch) > range.to[1];
  return `${own}@${version}` + (newer ? ` (untested, newer than ${major}.${range.to.join('.')})` : '');
}

export const short = (node: ts.Node) => node.getText().split('\n')[0]!.slice(0, 60);

export const binary = (op: string, left: Expr, right: Expr): Expr => ({
  kind: 'binary',
  op,
  left,
  right,
  loc: left.loc,
});
export const every = (tests: Expr[]) => tests.reduce((left, right) => binary('&&', left, right));
export const some = (tests: Expr[]) => tests.reduce((left, right) => binary('||', left, right));
export const literal = (value: number | bigint | string | boolean, loc: Location): Expr => ({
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

export function bigintOf(node: ts.Expression | undefined): bigint | undefined {
  if (!node) return;
  if (ts.isBigIntLiteral(node)) return BigInt(node.text.slice(0, -1));
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
    const value = bigintOf(node.operand);
    return value === undefined ? undefined : -value;
  }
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
export const kindOf = (value: string | number | bigint | boolean) =>
  typeof value === 'number' ? 'float64' : (typeof value as 'string' | 'bigint' | 'boolean');
export const exactly = (value: string | number | bigint | boolean): Alternative => ({
  kind: kindOf(value),
  type: typeof value === 'bigint' ? value + 'n' : JSON.stringify(value),
  tests: [compare('===', value)],
});

/** A function that tests a value and does nothing else, if a contract can contain its expression. */
export type Condition = ts.ArrowFunction & { body: ts.Expression };

/** A condition, if the function certainly gives true or false. What it calls is checked where its expression is read. */
export function conditionOf(given: ts.Expression | undefined, checker: ts.TypeChecker): Condition | undefined {
  if (!given || !ts.isArrowFunction(given) || ts.isBlock(given.body)) return;
  const [param] = given.parameters;
  if (given.modifiers?.length || given.typeParameters || given.parameters.length !== 1) return;
  if (param!.initializer || param!.questionToken || param!.dotDotDotToken) return;
  return checker.getTypeAtLocation(given.body).flags & ts.TypeFlags.BooleanLike ? (given as Condition) : undefined;
}
export const conditionForm =
  'an arrow function with one parameter and one expression of type boolean, as in (o) => o.min <= o.max';

/** Reads the schema of a part. */
export type Read = (part: ts.Expression) => Schema;

/** The schema of an object with these fields. */
export function objectOf(call: ts.CallExpression, given: ts.ObjectLiteralExpression, read: Read): Schema {
  const fields: Schema['fields'] = new Map();
  for (const property of given.properties) {
    if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name) || property.name.text === '__proto__')
      return fail(property, 'Write each field of the schema as name: schema, with a plain name');
    const { text } = property.name;
    fields.set(
      text,
      attempt(() => {
        const field = read(property.initializer);
        if (field.nil.undefined && text in Object.prototype)
          fail(property, `Every object has a member ${text}, so this field cannot be optional`);
        return field;
      }),
    );
  }
  if (!fields.size) fail(call, 'Expected a schema with at least one field');
  return { node: call, nil: none, fields };
}

/** Only a use of a field has to know why it cannot be read. */
export function attempt<T>(read: () => T): T | Unsupported {
  try {
    return read();
  } catch (error) {
    if (error instanceof Unsupported) return error;
    throw error;
  }
}

const truth = (node: ts.Expression) =>
  node.kind === ts.SyntaxKind.TrueKeyword ? true : node.kind === ts.SyntaxKind.FalseKeyword ? false : undefined;

/** Whether a schema gives a Date. */
export const holdsDate = ({ scalars, element, fields }: Schema): boolean =>
  !!scalars?.some(({ kind }) => kind === 'Date') ||
  (!!element && holdsDate(element)) ||
  [...(fields?.values() ?? [])].some((field) => !(field instanceof Unsupported) && holdsDate(field));
