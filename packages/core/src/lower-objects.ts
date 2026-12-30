import { builtIn } from './extensions.js';
import ts from 'typescript';
import {
  type Expr,
  type ExternalCall,
  type Location,
  type Param,
  type Sort,
  numericRefinement,
} from '@verifyscript/ir';
import { type Library, packFile, platformGlobal } from './library.js';
import type { Scope } from './loop-inference.js';
import type { Lowering, Mode } from './lowering.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';
import { unsupportedStyle } from './unsupported-styles.js';

// Every field with a scalar type is an input of the function.
export function libraryInputs(name: string, library: Library, mixed: boolean, at: ts.Node): Param[] {
  return [...library.fields].flatMap(([field, { nullable, ...info }]) => {
    if (info.sort.startsWith('float') && !mixed) fail(at, 'Floating library fields require mixed mode');
    const path = name + '.' + field;
    return [{ name: path, ...info }, ...(nullable ? [{ name: path + ' !== null', sort: 'boolean' as const }] : [])];
  });
}

// A library object is never a value. A path such as `event.target` names its fields, which become
// inputs when the path is first used, because types such as Node contain themselves.
export function objectPath(lowering: Lowering, node: ts.Expression): string | undefined {
  const { libs, fn, objects, mixed, guards } = lowering;
  // Every read through the path checks that it is not null.
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return objectPath(lowering, node.expression);
  if (ts.isIdentifier(node)) {
    const name = lowering.nameOf(node);
    return objects.has(name) ? name : undefined;
  }
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
  const owner = objectPath(lowering, node.expression);
  if (!owner) return;
  const { fields, objects: nested } = objects.get(owner)!;
  const field = nested.get(node.name.text);
  if (!field) return fields.has(node.name.text) ? undefined : fail(node, 'Expected a declared library field');
  const name = owner + '.' + node.name.text;
  if (!objects.has(name)) {
    const library = libs.get(field.type)!;
    objects.set(name, library);
    const inputs = libraryInputs(name, library, mixed, node);
    fn.params.push(...inputs);
    if (field.nullable) fn.params.push({ name: name + ' !== null', sort: 'boolean' });
    guards.set(name, [...guardOf(lowering, owner), ...(field.nullable ? [name + ' !== null'] : [])]);
    lowering.refine(inputs);
  }
  return name;
}

export function guardOf(lowering: Lowering, path: string) {
  const { fieldsRead, guards } = lowering;
  const flags = guards.get(path) ?? [];
  for (const flag of flags) fieldsRead.add(flag);
  return flags;
}

// A field with a scalar type, as the path of its object and its name. A const can name one that can be null.
export function fieldPath(lowering: Lowering, node: ts.Expression): [owner: string, key: string] | undefined {
  const { objects } = lowering;
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return fieldPath(lowering, node.expression);
  if (ts.isIdentifier(node)) {
    const name = lowering.nameOf(node);
    const dot = name.lastIndexOf('.');
    const owner = name.slice(0, dot);
    // The name of an array in a record has a dot too, as `r.data`.
    return dot > 0 && objects.has(owner) && !objects.has(name) ? [owner, name.slice(dot + 1)] : undefined;
  }
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
  const owner = objectPath(lowering, node.expression);
  return owner && objects.get(owner)!.fields.has(node.name.text) ? [owner, node.name.text] : undefined;
}

export function input(lowering: Lowering, loc: Location, name: string, guard: string[]): Expr {
  const { fieldsRead } = lowering;
  for (const key of [name, ...guard]) fieldsRead.add(key);
  return { loc, kind: 'var', name, ...(guard.length && { guard }) };
}

export function fieldValue(lowering: Lowering, loc: Location, [owner, key]: [string, string]): Typed {
  const { objects } = lowering;
  const { sort, nullable } = objects.get(owner)!.fields.get(key)!;
  const name = owner + '.' + key;
  return {
    sort,
    expr: input(lowering, loc, name, [...guardOf(lowering, owner), ...(nullable ? [name + ' !== null'] : [])]),
  };
}

// Whether an object or a field is there, for one that can be null.
export function presence(lowering: Lowering, node: ts.Expression): Expr | undefined {
  const { objects } = lowering;
  const object = objectPath(lowering, node);
  const field = object ? undefined : fieldPath(lowering, node);
  if (object) {
    const flags = guardOf(lowering, object);
    return flags.at(-1) === object + ' !== null'
      ? input(lowering, location(node), flags.at(-1)!, flags.slice(0, -1))
      : undefined;
  }
  if (field && objects.get(field[0])?.fields.get(field[1])?.nullable)
    return input(lowering, location(node), field.join('.') + ' !== null', guardOf(lowering, field[0]));
}

export function whole(lowering: Lowering, node: ts.Expression): never {
  const hint = presence(lowering, node) ? '. Compare this one with null' : '';
  return fail(node, 'Whole library objects cannot be used as values' + hint);
}

export function external(
  lowering: Lowering,
  call: ts.CallExpression,
  scope: Scope,
  mode: Mode,
  access: ts.Expression = call.expression,
): ExternalCall | undefined {
  const { checker, libs, objects, mixed, float64, fieldsRead } = lowering;
  // The global parseFloat and parseInt are the functions of Number with these names.
  const parse =
    ts.isIdentifier(access) &&
    (access.text === 'parseFloat' || access.text === 'parseInt') &&
    builtIn(checker.getSymbolAtLocation(access)?.valueDeclaration);
  if (call.questionDotToken) return;
  if (!parse && (!ts.isPropertyAccessExpression(access) || access.questionDotToken)) return;
  const owner = ts.isPropertyAccessExpression(access) ? access.expression : undefined;
  const path = owner && objectPath(lowering, owner);
  const object = path ? objects.get(path) : undefined;
  const receiver = path ?? owner?.getText() ?? 'Number';
  const global = receiver === 'Math' ? receiver : ['Number', 'Date'].includes(receiver) && receiver + 'Constructor';
  const method = ts.isPropertyAccessExpression(access) ? access.name.text : access.getText();
  const spec = (object ?? (global ? libs.get(global) : undefined))?.external.get(method);
  if (!spec) return;
  if (owner && !object && !builtIn(checker.getSymbolAtLocation(owner)?.valueDeclaration))
    fail(call, 'Expected the global ' + receiver + ' object');
  if (!mixed && spec.float64 !== float64)
    fail(call, spec.name + ' requires ' + (spec.float64 ? 'float64' : 'safe-integer') + ' mode');
  if (lowering.proofContext(mode) || mode.quantified)
    fail(call, 'External methods are only supported in executable code');
  const required = spec.params.filter((p) => !p.optional).length;
  if (call.typeArguments || call.arguments.length < required || call.arguments.length > spec.params.length)
    fail(call, 'Invalid argument count for ' + spec.name);
  for (const key of [...spec.fields].map((field) => receiver + '.' + field)) fieldsRead.add(key);
  const args = call.arguments.map((arg, i) => lowering.expected(arg, scope, mode, spec.params[i]!.sort));
  return {
    kind: 'external',
    loc: location(call),
    receiver,
    spec,
    args,
    ...(path && { guard: guardOf(lowering, path) }),
  };
}

// A field or an element of the object at a path.
export function objectRead(
  lowering: Lowering,
  node: ts.AccessExpression,
  accessed: string,
  scope: Scope,
  mode: Mode,
): Typed {
  const { objects } = lowering;
  const loc = location(node);
  const object = objects.get(accessed)!;
  if (ts.isElementAccessExpression(node) && object.elements) {
    const offset = lowering.expected(node.argumentExpression, scope, mode, 'number');
    return {
      sort: 'number',
      expr: {
        kind: 'read',
        loc,
        name: accessed,
        offset,
        method: 'indexed read',
        spec: { ...object.elements, width: 1 },
        guard: guardOf(lowering, accessed),
      },
    };
  }
  const key = ts.isPropertyAccessExpression(node) ? node.name.text : '';
  if (object.objects.has(key)) whole(lowering, node);
  if (!object.fields.has(key)) return fail(node, 'Expected a declared library field');
  return fieldValue(lowering, loc, [accessed, key]);
}

/**
 * A field of a global object that the pack declares as a field of `Window`, as `navigator.hardwareConcurrency`. The pack
 * leaves out those that can throw, such as `localStorage`. Other code can run between two calls, so unlike a field of a
 * parameter, each read gives a value of its own.
 */
export function globalRead(lowering: Lowering, node: ts.Expression, mode: Mode): Typed | undefined {
  const { checker, libs, mixed } = lowering;
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken || !platformGlobal(node.expression, checker))
    return;
  const name = node.expression.text;
  const object = libs.get('Window')?.objects.get(name);
  const field = object && !object.nullable && libs.get(object.type)!.fields.get(node.name.text);
  if (!field)
    return fail(
      node,
      `${name} is a global object, and no contract describes ${node.getText()}. Pass the value as a parameter`,
    );
  const { sort, range, refinement, nullable } = field;
  if (nullable) fail(node, `${node.getText()} can be null. Pass the value as a parameter`);
  if (lowering.proofContext(mode) || mode.quantified)
    fail(node, `The value of ${node.getText()} can change, so only executable code can read it. Read it into a const`);
  if (sort.startsWith('float') && !mixed) fail(node, 'Floating library fields require mixed mode');
  const loc = location(node);
  const result: Expr = { kind: 'var', name: 'result', loc };
  const bound = (op: '<=' | '>=', value: number): Expr => ({
    kind: 'binary',
    op,
    left: result,
    right: { kind: 'literal', value, loc },
    loc,
  });
  const domain = refinement && numericRefinement(refinement, 'result', loc, false);
  return {
    sort,
    expr: {
      kind: 'external',
      loc,
      receiver: name,
      args: [],
      spec: {
        name: `${object.type}.${node.name.text}`,
        params: [],
        fields: new Set(),
        float64: sort.startsWith('float'),
        sort,
        requires: [{ kind: 'test', test: 'defined', of: name, loc }],
        asks: [`${name} does not exist everywhere. Test typeof ${name} !== 'undefined' first`],
        ensures: [...(range ? [bound('>=', range.min), bound('<=', range.max)] : []), ...(domain ? [domain] : [])],
      },
    },
  };
}

// A call of a library method: one with a contract, or a modeled read such as `view.getInt8(i)`.
export function methodCall(
  lowering: Lowering,
  node: ts.CallExpression,
  receiver: ts.Expression,
  bound: string,
  method: string,
  scope: Scope,
  mode: Mode,
): Typed {
  const { checker, objects } = lowering;
  const loc = location(node);
  const call = external(lowering, node, scope, mode);
  if (call) {
    if (call.spec.sort === 'void') return fail(node, 'Void method requires a standalone statement');
    // A sum of squares is nonnegative or NaN. Use the total IEEE operation
    // here so NaN propagates instead of assuming the pack's nonnegative result.
    const [sum] = call.args;
    const math = lowering.libs.get('Math');
    const square = (e: Expr) =>
      e.kind === 'binary' && e.op === '**' && e.right.kind === 'literal' && e.right.value === 2;
    if (
      call.spec.name === 'Math.sqrt' &&
      call.spec.sort === 'float64' &&
      call.args.length === 1 &&
      math &&
      packFile({ fileName: math.file }) &&
      !objects.has(bound) &&
      builtIn(checker.getSymbolAtLocation(receiver)?.valueDeclaration) &&
      sum?.kind === 'binary' &&
      sum.op === '+' &&
      square(sum.left) &&
      square(sum.right)
    )
      return { sort: 'float64', expr: { kind: 'math', loc, method: 'sqrt', args: [sum] } };
    return { sort: call.spec.sort as Sort, expr: call };
  }
  const spec = objects.get(bound)?.methods.get(method);
  if (!spec) {
    const type = checker.getTypeAtLocation(receiver).getSymbol()?.name ?? receiver.getText();
    fail(node, unsupportedStyle(node, checker) ?? `Unsupported library method ${type}.${method}`);
  }
  if (!spec.encoding && lowering.proofContext(mode))
    fail(node, 'Unmodeled library reads inside contracts are unsupported');
  if (node.arguments.length !== 1 && !(spec.littleEndian && node.arguments.length === 2))
    fail(node, 'Invalid argument count for ' + method);
  const offset = lowering.expected(node.arguments[0]!, scope, mode, 'number');
  const littleEndian = node.arguments[1] && lowering.expected(node.arguments[1], scope, mode, 'boolean');
  return {
    sort: 'number',
    expr: { loc, kind: 'read', name: bound, method, offset, littleEndian, spec, guard: guardOf(lowering, bound) },
  };
}
