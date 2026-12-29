import ts from 'typescript';
import { arrayName, isArray, presenceOf } from './ir.js';
import type { ArraySort, Expr, ExternalCall, Nullable, Shape, Sort, Stmt } from './ir.js';
import type { Scope } from './loop-inference.js';
import { bindPath } from './lower-records.js';
import { executable, type Lowering, type RecordPath } from './lowering.js';
import { explain } from './records.js';
import { fail, location } from './unsupported.js';
import { inputsIn, isParse, parseCall, readParse, type ReadCondition } from './zod-schemas.js';

/** Reads the condition of a schema as the callback of `every` is read, where only expressions without effects count. */
export const readCondition =
  (lowering: Lowering): ReadCondition =>
  (inputs, { parameters: [param], body }, name, sort, index) => {
    // Only the value and the constants of its own file have a meaning in the schema.
    const scope: Scope = new Map(inputs.map((input) => [input.name, input.sort]));
    bindPath(lowering, param!.name, { name, sort, ...(index && { index }) }, scope);
    return lowering.expected(body, scope, { quantified: true, inCallback: true }, 'boolean');
  };

const compare = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc: left.loc });

/**
 * The value of `Schema.parse(input)` or `Schema.safeParse(input)` under a name, or of `await Schema.parseAsync(input)` or
 * `await Schema.safeParseAsync(input)`. `parse` throws for some inputs, of which nothing is known, and the promise of
 * `parseAsync` is rejected. Otherwise each field of the result is a new value that meets the rules of the schema. That
 * the library enforces them is trusted, and the assumption report names the schema.
 */
export function parsed(
  lowering: Lowering,
  node: ts.Node,
  name: string,
  scope: Scope,
): { path: RecordPath; made: Stmt[] } | undefined {
  const { checker, policy, fn } = lowering;
  const found = parseCall(node, checker);
  if (!found) return;
  const { call, method } = found;
  if (lowering.methods)
    fail(call, `Schema.${method} is unsupported in a method of a class. Call it in a top-level function`);
  if (fn.spec || fn.lemma) fail(call, `Schema.${method} is supported only in executable code`);
  if (ts.isOptionalChain(call) || call.arguments.length !== 1 || call.typeArguments)
    fail(call, `Expected Schema.${method}(value) with one argument`);
  const { part, trusted, facts } = readParse(node, checker, policy, readCondition(lowering));
  const loc = location(call);
  const fresh = (sort: Sort | ArraySort, ensures: Expr[] = [], length?: Expr): ExternalCall => ({
    kind: 'external',
    receiver: '',
    spec: {
      name: trusted.name,
      params: length ? [{ name: 'length', sort: 'number' }] : [],
      fields: new Set(),
      float64: true,
      sort,
      requires: [],
      ensures,
      declaration: trusted,
    },
    args: length ? [length] : [],
    loc,
  });
  // The argument is evaluated, with its own checks, before the call.
  const input = lowering.expression(call.arguments[0]!, scope, executable);
  const accepted = '#accepted:' + name;
  // The schema runs its own functions and reads the fields of the input, which can be accessors.
  const run = fresh('boolean');
  const made: Stmt[] = [
    { kind: 'const', name: '#input:' + name, expr: input.expr, loc },
    { kind: 'const', name: accepted, expr: { ...run, spec: { ...run.spec, throws: true } }, loc },
  ];
  const safe = method.startsWith('safe');
  const value = safe ? name + '.data' : name;
  // Each input is any value of its type. All arrays of one array of objects have one length.
  const lengths = new Map<string, Expr>();
  for (const { name: own, sort, when } of inputsIn(value, part)) {
    if (when?.tag === presenceOf(arrayName(own))) lowering.admit(arrayName(own), when.sort as Nullable, scope);
    let length: Expr | undefined;
    if (isArray(sort)) {
      const array = arrayName(own);
      length = lengths.get(array);
      if (!length) {
        length = { kind: 'var', name: '#length:' + array, loc };
        lengths.set(array, length);
        const bounds = [
          compare('>=', { kind: 'var', name: 'result', loc }, { kind: 'literal', value: 0, loc }),
          compare('<=', { kind: 'var', name: 'result', loc }, { kind: 'literal', value: 2 ** 32 - 1, loc }),
        ];
        made.push({ kind: 'const', name: length.name, expr: fresh('number', bounds), loc });
      }
    }
    scope.set(own, sort);
    made.push({ kind: 'const', name: own, expr: fresh(sort as Sort | ArraySort, [], length), loc });
  }
  // The library accepts the input only if every rule holds, and it can reject one for another reason.
  const holds = facts(value).reduce((left, right) => compare('&&', left, right), { kind: 'var', name: accepted, loc });
  if (!safe) {
    made.push({
      kind: 'if',
      test: { kind: 'unary', op: '!', operand: holds, loc },
      yes: [{ kind: 'throw', values: [], loc }],
      else: [],
      loc,
    });
    return { path: { name, sort: part.sort, ...(part.array && { array: true }) }, made };
  }
  scope.set(name + '.success', 'boolean');
  made.push({ kind: 'const', name: name + '.success', expr: holds, loc });
  const shape: Shape = [
    { name: 'success', sort: 'boolean', tag: true },
    { name: 'data', ...part, when: { tag: 'success', sort: 'boolean', values: 'true' } },
  ];
  explain(
    shape,
    new Map([['error', 'Only success and data of a safeParse result can be read. Nothing is known of error']]),
  );
  return { path: { name, sort: shape }, made };
}

/** `const order = Schema.parse(input)`, `const { total } = Schema.parse(input)` and the same with the other methods. */
export function parsedLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  let node = d.initializer!;
  // These wrappers have no runtime effect. Retain the original schema,
  // including nullability, even under a non-null assertion.
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAssertionExpression(node)
  )
    node = node.expression;
  if (!isParse(node, lowering.checker)) return;
  for (let at: ts.Node = node; at !== d.initializer; at = at.parent) {
    const outer = at.parent;
    if (
      ts.isAssertionExpression(outer) &&
      !lowering.checker.isTypeAssignableTo(
        lowering.checker.getTypeAtLocation(node),
        lowering.checker.getTypeAtLocation(outer),
      )
    )
      fail(outer, 'A type assertion cannot narrow a parse result. Check the parsed fields first');
  }
  if ((d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const)
    fail(d, 'Store the result of a parse in a const');
  if (!ts.isIdentifier(d.name)) {
    const value = parsed(lowering, node, '#parsed' + d.pos, scope)!;
    bindPath(lowering, d.name, value.path, scope);
    return value.made;
  }
  const value = parsed(lowering, node, lowering.introduce(d.name, scope), scope)!;
  // An array of scalars is a local of its own.
  if (typeof value.path.sort !== 'string')
    lowering.recordParams.set(lowering.checker.getSymbolAtLocation(d.name)!, value.path);
  return value.made;
}
