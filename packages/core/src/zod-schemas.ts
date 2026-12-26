import { basename } from 'node:path';
import ts from 'typescript';
import type { TrustedDeclaration } from './assumptions.js';
import type { Policy } from './declared-sorts.js';
import type { Expr, Location, Scalar, Shape, Stmt } from './ir.js';
import type { Scope } from './loop-inference.js';
import { executable, type Lowering } from './lowering.js';
import { resolveSymbol } from './module-scope.js';
import { leaves } from './records.js';
import { fail, location } from './unsupported.js';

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
// Every other method is rejected by name, because one such as `.transform`, `.default`, `.catch` or `.trim` can give a
// value that the rules before it never saw. tests/zod-schemas.test.ts runs both versions against each fact.

type Test = (value: Expr) => Expr;
type Kind = Scalar | 'object';
interface Schema {
  kind: Kind;
  /** A literal schema, whose type for TypeScript is that of one value. */
  literal?: true;
  tests: Test[];
  fields?: Map<string, Schema>;
  node: ts.Node;
}

const inZod = /^(.*[\\/]node_modules[\\/]zod[\\/])/;
const fromZod = (symbol: ts.Symbol | undefined) =>
  !!symbol?.declarations?.length && symbol.declarations.every((d) => inZod.test(d.getSourceFile().fileName));

/** The installed package, as in `zod@4.1.0`. Only the versions whose rules were compared are read. */
function zodPackage(symbol: ts.Symbol, at: ts.Node): string {
  const [, root] = inZod.exec(symbol.declarations![0]!.getSourceFile().fileName)!;
  let name: unknown;
  let version: unknown;
  try {
    ({ name, version } = JSON.parse(ts.sys.readFile(root + 'package.json') ?? '{}') as { [key: string]: unknown });
  } catch {
    // The message below says what is missing.
  }
  // Another package can be installed under the name zod, as with `"zod": "npm:other@3.0.0"`.
  if (name !== 'zod' || typeof version !== 'string' || !/^[34]\./.test(version))
    fail(at, `Only schemas of Zod 3 and Zod 4 are read. The installed package is ${String(name)}@${String(version)}`);
  return 'zod@' + version;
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

const supported = 'z.object, z.number, z.string, z.boolean, z.bigint and z.literal';
const short = (node: ts.Node) => node.getText().split('\n')[0]!.slice(0, 60);

const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc: left.loc });
const literal = (value: number | bigint | string | boolean, loc: Location): Expr => ({
  kind: 'literal',
  value,
  ...(typeof value === 'number' && { floating: true }),
  loc,
});
const math = (method: string, value: Expr): Expr => ({ kind: 'math', method, args: [value], loc: value.loc });
const not = (operand: Expr): Expr => ({ kind: 'unary', op: '!', operand, loc: operand.loc });
const compare =
  (op: string, limit: number | bigint | string | boolean): Test =>
  (value) =>
    binary(op, value, literal(limit, value.loc));
const notNaN: Test = (value) => not(math('isNaN', value));
const length = (value: Expr): Expr => ({ kind: 'string', method: 'length', args: [value], loc: value.loc });
const measure =
  (op: string, limit: number): Test =>
  (value) =>
    binary(op, length(value), { kind: 'literal', value: limit, loc: value.loc });

function numberOf(node: ts.Expression | undefined): number | undefined {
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
const checksOnly = new Set(['describe', 'meta']);
const scalarChecksOnly = new Set(['refine']);
// A format such as `.url()` is not one of them: Zod 4 trims the value there, after `.min` has measured it.
const stringChecksOnly = new Set(['regex', 'startsWith', 'endsWith', 'includes']);

/** The facts that a method adds to a schema. None, if the method only rejects values in a way that no fact states. */
function rule(kind: Kind, method: string, call: ts.CallExpression): Test[] {
  if (checksOnly.has(method) || (kind !== 'object' && scalarChecksOnly.has(method))) return [];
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
  if (kind === 'string') {
    if (stringChecksOnly.has(method)) return [];
    if (method === 'nonempty') return values(call, 0) ? [measure('>=', 1)] : [];
    if (method === 'min' || method === 'max' || method === 'length') {
      const limit = numberOf(values(call, 1)?.[0]);
      if (limit === undefined || !Number.isSafeInteger(limit) || limit < 0 || limit > 2 ** 31) return [];
      // See the note on code points at the top of this file.
      return [
        ...(method === 'max' ? [] : [measure('>=', limit)]),
        ...(method === 'min' ? [] : [measure('<=', 2 * limit)]),
      ];
    }
  }
  const why =
    method === 'superRefine'
      ? 'In Zod 4 its function can replace the value through ctx.value after the rules before it were checked'
      : kind === 'object' && scalarChecksOnly.has(method)
        ? `Its function gets the object and can change the fields after their rules were checked`
        : 'It can change the value or its type after the rules before it were checked';
  return fail(
    (call.expression as ts.PropertyAccessExpression).name,
    `The schema method .${method}() is unsupported. ${why}`,
  );
}

function base(call: ts.CallExpression, method: string, checker: ts.TypeChecker, depth: number): Schema {
  const [first] = call.arguments;
  switch (method) {
    case 'number':
      return { kind: 'float64', tests: [notNaN], node: call };
    case 'string':
    case 'boolean':
    case 'bigint':
      return { kind: method, tests: [], node: call };
    case 'literal': {
      const given = values(call, 1)?.[0];
      const value =
        given && (ts.isStringLiteralLike(given) ? given.text : (numberOf(given) ?? bigintOf(given) ?? truth(given)));
      if (value === undefined)
        return fail(call, 'z.literal is read only with one string, number, bigint or boolean literal');
      // Zod accepts -0 for the literal 0, and TypeScript gives the field the type 0.
      if (typeof value === 'number' && (value === 0 || !Number.isFinite(value)))
        fail(call, 'z.literal of 0 also accepts -0, and one of NaN or an infinity is unsupported. Use z.number()');
      const kind = typeof value === 'number' ? 'float64' : (typeof value as 'string' | 'bigint' | 'boolean');
      return { kind, literal: true, tests: [compare('===', value)], node: call };
    }
    case 'object': {
      if (call.arguments.length !== 1 || !first || !ts.isObjectLiteralExpression(first))
        return fail(call, 'z.object is read only with one object literal of fields');
      const fields = new Map<string, Schema>();
      for (const property of first.properties) {
        if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name) || property.name.text === '__proto__')
          return fail(property, 'Write each field of the schema as name: schema, with a plain name');
        fields.set(property.name.text, readSchema(property.initializer, checker, depth + 1));
      }
      if (!fields.size) fail(call, 'Expected a schema with at least one field');
      return { kind: 'object', tests: [], fields, node: call };
    }
    default:
      return fail(call.expression, `z.${method} is unsupported in a schema. Only ${supported} are read`);
  }
}

const truth = (node: ts.Expression) =>
  node.kind === ts.SyntaxKind.TrueKeyword ? true : node.kind === ts.SyntaxKind.FalseKeyword ? false : undefined;

function readSchema(node: ts.Expression, checker: ts.TypeChecker, depth = 0): Schema {
  if (depth > 100) fail(node, 'The schema is nested too deeply');
  if (ts.isParenthesizedExpression(node)) return readSchema(node.expression, checker, depth + 1);
  const expected = `Expected a schema made of ${supported}. ${short(node)} is unsupported`;
  if (ts.isIdentifier(node)) {
    const named = schemaConst(node, checker);
    return named ? readSchema(named.initializer!, checker, depth + 1) : fail(node, expected);
  }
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
  zodPackage(symbol!, name);
  // The namespace of the package, as in `z.number()`, is no constant of the project.
  if (ts.isIdentifier(receiver) && !schemaConst(receiver, checker)) return base(node, name.text, checker, depth);
  const inner = readSchema(receiver, checker, depth + 1);
  const added = rule(inner.kind, name.text, node);
  // Each fact about a number is false for NaN, so the one of `z.number()` adds nothing to them. Fewer facts are less
  // work for the solver.
  const kept =
    added.length && inner.kind === 'float64' && !inner.literal ? inner.tests.filter((t) => t !== notNaN) : inner.tests;
  return { ...inner, tests: [...kept, ...added], node };
}

/** Whether TypeScript gives a value of the schema the type that was read. A method of another meaning would not. */
function agrees(schema: Schema, type: ts.Type, checker: ts.TypeChecker): boolean {
  const { Number, String, BigInt, Boolean, BooleanLiteral, NumberLiteral, StringLiteral, BigIntLiteral, Object } =
    ts.TypeFlags;
  if (schema.kind !== 'object') {
    const plain = { float64: Number, string: String, bigint: BigInt, boolean: Boolean }[schema.kind as string];
    const one = { float64: NumberLiteral, string: StringLiteral, bigint: BigIntLiteral, boolean: BooleanLiteral }[
      schema.kind as string
    ];
    return !!(type.flags & (schema.literal ? one! : plain!)) && (schema.kind === 'boolean' || !type.isUnion());
  }
  if (!(type.flags & Object) || checker.getIndexInfosOfType(type).length) return false;
  if (type.getCallSignatures().length || type.getConstructSignatures().length) return false;
  const properties = checker.getPropertiesOfType(type);
  return (
    properties.length === schema.fields!.size &&
    properties.every((property) => {
      const field = schema.fields!.get(property.name);
      if (!field || property.flags & ts.SymbolFlags.Optional) return false;
      return agrees(field, checker.getTypeOfSymbol(property), checker);
    })
  );
}

function shapeOf(schema: Schema, policy: Policy): Shape {
  return [...schema.fields!].map(([name, field]) => {
    if (field.kind === 'float64' && policy.defaultSort !== 'float64')
      fail(field.node, 'A number of a schema is a float64, and a plain number is a safe integer in this function');
    return { name, sort: field.kind === 'object' ? shapeOf(field, policy) : field.kind };
  });
}

/** The tests of each scalar field, by its path from the object, as in `.inner.n`. */
function rules(schema: Schema, prefix = ''): { path: string; tests: Test[] }[] {
  return [...schema.fields!].flatMap(([name, field]) =>
    field.kind === 'object' ? rules(field, prefix + '.' + name) : [{ path: prefix + '.' + name, tests: field.tests }],
  );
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
  if (schema.kind !== 'object') fail(at, `Expected a schema made with z.object. ${short(name)} is unsupported`);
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
  return fromZod(target) && typeNames.includes(target!.name)
    ? target!.declarations!.find(ts.isTypeAliasDeclaration)
    : undefined;
}

/** The schema of `z.infer<typeof Schema>` or `z.output<typeof Schema>`, also behind type aliases without parameters. */
function schemaOfType(type: ts.TypeNode | undefined, checker: ts.TypeChecker, depth = 0): Found | undefined {
  if (!type || !ts.isTypeReferenceNode(type) || depth > 20) return;
  const symbol = resolveSymbol(type.typeName, checker);
  // A schema and its type often share one name.
  const declaration = symbol?.declarations?.find(ts.isTypeAliasDeclaration);
  if (!type.typeArguments)
    return declaration && !declaration.typeParameters ? schemaOfType(declaration.type, checker, depth + 1) : undefined;
  if (!schemaTypeName(symbol, checker)) return;
  const [argument] = type.typeArguments;
  if (type.typeArguments.length !== 1 || !argument || !ts.isTypeQueryNode(argument) || argument.typeArguments)
    return fail(type, 'Expected z.infer<typeof Schema>, where Schema is a top-level const');
  return found(argument.exprName, checker.getTypeFromTypeNode(type), type, checker);
}

/** The fields of a parameter whose type is that of a schema. */
export function schemaShape(type: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy): Shape | undefined {
  const read = schemaOfType(type, checker);
  return read && shapeOf(read.schema, policy);
}

/**
 * What a schema requires of the parameter `name` that has its type. A caller has to prove each rule, because
 * TypeScript does not check them.
 */
export function schemaRequires(type: ts.TypeNode | undefined, name: string, checker: ts.TypeChecker): Expr[] {
  const read = schemaOfType(type, checker);
  if (!read) return [];
  const loc = location(type!);
  return rules(read.schema).flatMap(({ path, tests }) =>
    tests.map((test) => test({ kind: 'var', name: name + path, loc })),
  );
}

/** The schema whose `parse` a call is, as in `Order.parse(input)`. */
function parseOf(node: ts.Node, checker: ts.TypeChecker) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const { expression: receiver, name } = node.expression;
  if (name.text !== 'parse' || !schemaConst(receiver, checker)) return;
  const symbol = checker.getSymbolAtLocation(name);
  return fromZod(symbol) ? { call: node, receiver, symbol: symbol! } : undefined;
}

/** Whether a name is that of a type alias, which a schema of the same name does not make a use of the schema. */
export const namesType = (id: ts.Identifier): boolean => ts.isTypeAliasDeclaration(id.parent) && id.parent.name === id;

/** Whether a name is the schema in `Schema.parse(x)`. Such a use reads the rules of the constant, not its value. */
export const parsesWith = (id: ts.Identifier, checker: ts.TypeChecker): boolean =>
  ts.isPropertyAccessExpression(id.parent) && id.parent.expression === id && !!parseOf(id.parent.parent, checker);

/**
 * `const order = Schema.parse(input)`. The call throws for some inputs, of which nothing is known. Otherwise each field
 * of the result is a new value that meets the rules of the schema. That the library enforces them is trusted, and the
 * assumption report names the schema.
 */
export function parsedLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const { checker, policy, fn } = lowering;
  const parse = d.initializer && parseOf(d.initializer, checker);
  if (!parse) return;
  if (fn.spec || fn.lemma) fail(d, 'Schema.parse is supported only in executable code');
  const { call, receiver, symbol } = parse;
  if (!ts.isIdentifier(d.name) || (d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const)
    return fail(d, 'Store the result of Schema.parse in a const with one name');
  if (ts.isOptionalChain(call) || call.arguments.length !== 1 || call.typeArguments)
    fail(call, 'Expected Schema.parse(value) with one argument');
  const { name: schemaName, schema, declaration } = found(receiver, checker.getTypeAtLocation(call), call, checker);
  const shape = shapeOf(schema, policy);
  const loc = location(call);
  const at = `${loc.line}:${loc.column}`;
  const trusted: TrustedDeclaration = {
    ...location(declaration),
    package: zodPackage(symbol, call),
    name: `${schemaName}.parse (${basename(declaration.getSourceFile().fileName)})`,
    declaration: sources(declaration, checker)
      .map((statement) => statement.getText())
      .join('\n'),
  };
  const fresh = (sort: Scalar): Expr => ({
    kind: 'external',
    receiver: '',
    spec: {
      name: trusted.name,
      params: [],
      fields: new Set(),
      float64: true,
      sort,
      requires: [],
      ensures: [],
      declaration: trusted,
    },
    args: [],
    loc,
  });
  // The argument is evaluated, with its own checks, before the call.
  const input = lowering.expression(call.arguments[0]!, scope, executable);
  const accepted = '#accepted:' + at;
  const made: Stmt[] = [
    { kind: 'const', name: '#parsed:' + at, expr: input.expr, loc },
    { kind: 'const', name: accepted, expr: fresh('boolean'), loc },
  ];
  const local = lowering.introduce(d.name, scope);
  lowering.recordParams.set(checker.getSymbolAtLocation(d.name)!, { name: local, sort: shape });
  const sorts = new Map(leaves(local, shape).map((leaf) => [leaf.name, leaf.sort as Scalar]));
  // Each field is any value of its type. The call returns only if the library accepts the input, of which nothing is
  // known, and then every rule holds.
  let returns: Expr = { kind: 'var', name: accepted, loc };
  for (const { path, tests } of rules(schema)) {
    const name = local + path;
    scope.set(name, sorts.get(name)!);
    made.push({ kind: 'const', name, expr: fresh(sorts.get(name)!), loc });
    for (const test of tests) returns = binary('&&', returns, test({ kind: 'var', name, loc }));
  }
  made.push({ kind: 'if', test: not(returns), yes: [{ kind: 'throw', values: [], loc }], else: [], loc });
  return made;
}
