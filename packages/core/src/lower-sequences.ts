// Fields that hold an array of flat records, which a contract declares with `writableRanges` or
// `boundedSequence`. A method can append records to such an array, remove the first one and set the length.
import ts from 'typescript';
import type { Expr, HeapField, Stmt } from '@verifyscript/ir';
import type { Scope } from './loop-inference.js';
import { marker, type Lowering, type Mode } from './lowering.js';
import { hasMethodCall } from './methods.js';
import type { Typed } from './scalar.js';
import { checked } from './tagged-unions.js';
import { fail, location } from './unsupported.js';

const maxLength = 0xffffffff;
/** The contract functions that say something about the length of their first argument. */
export const declarations = ['writableRanges', 'boundedSequence'];
/** The contract functions that compare an array with its state at entry, so they have no meaning at run time. */
export const sequenceRelations = ['appended', 'appendedRange', 'shifted'];
const facts = [...declarations, ...sequenceRelations];
/** A clause that only this module can lower. */
export const sequenceClause = new RegExp('\\b(?:' + facts.join('|') + ')\\s*\\(');

/**
 * What the engine keeps of each array, as fields of the array. The contents are an opaque value. Each operation
 * is a function of the contents before it, so equal operations in the same order give equal contents.
 */
const fields = {
  length: { sort: 'number', refinement: 'uint32' },
  '#array contents': { sort: 'bigint' },
  // A dense, extensible array with the standard methods and no other observable behavior.
  '#array ordinary': { sort: 'boolean' },
} satisfies Record<string, Omit<HeapField, 'name'>>;
export const lengthField = fields.length;
type Key = keyof typeof fields;
export type Slot = (key: Key, declared: Omit<HeapField, 'name'>) => void;

/**
 * The paths of the fields that the preconditions in a body declare as arrays of records and as their capacities.
 * `stored` gives the path of the field behind a getter.
 */
export function sequencePaths(body: ts.Block, checker: ts.TypeChecker, stored = (path: string) => path) {
  const arrays = new Set<string>();
  const capacities = new Set<string>();
  // Only a condition that always holds declares something.
  const visit = (node: ts.Node | undefined): void => {
    if (node && ts.isParenthesizedExpression(node)) visit(node.expression);
    if (node && ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
      [node.left, node.right].forEach(visit);
    if (!node || !ts.isCallExpression(node) || !declarations.includes(marker(checker, node)!)) return;
    const [array, capacity] = node.arguments;
    if (array) arrays.add(stored(array.getText()));
    if (capacity) capacities.add(stored(capacity.getText()));
  };
  for (const node of body.statements)
    if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression))
      if (marker(checker, node.expression) === 'requires') visit(node.expression.arguments[0]);
  return { arrays, capacities };
}

const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc: left.loc });
const literal = (value: number | boolean, { loc }: Expr): Expr => ({ kind: 'literal', value, loc });

function read(object: Expr, field: Key, slot: Slot, entry = false): Expr {
  slot(field, fields[field]);
  return { kind: 'field', object, field, loc: object.loc, ...(entry && { entry }) };
}

function write(object: Expr, field: Key, value: Expr, slot: Slot): Stmt {
  slot(field, fields[field]);
  return { kind: 'write', object, field, value, loc: value.loc };
}

/** The contents after appending a record with exactly these fields, each a binary64 value. */
function append(lowering: Lowering, node: ts.Expression, contents: Expr, scope: Scope, mode: Mode): Expr {
  if (!ts.isObjectLiteralExpression(node)) return fail(node, 'Expected a record literal');
  const values = new Map<string, Expr>();
  for (const p of node.properties) {
    const value = ts.isPropertyAssignment(p)
      ? p.initializer
      : ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer
        ? p.name
        : undefined;
    const name = p.name && ts.isIdentifier(p.name) && p.name.text !== '__proto__' ? p.name.text : undefined;
    // A call could change what the other values read.
    if (!name || !value || values.has(name) || hasMethodCall(value))
      return fail(p, 'Expected a unique field with a number');
    values.set(name, lowering.expected(value, scope, mode, 'float64'));
  }
  const names = [...values.keys()].toSorted();
  return {
    kind: 'sequence',
    op: ['append', ...names].join(' '),
    args: [...names.map((name) => values.get(name)!), contents],
    loc: location(node),
  };
}

/** A condition on a sequence, in a contract. */
export function sequenceFact(
  lowering: Lowering,
  node: ts.CallExpression,
  scope: Scope,
  mode: Mode,
  slot: Slot,
): Typed | undefined {
  const op = marker(lowering.checker, node);
  if (!op || !facts.includes(op)) return;
  if (!lowering.proofContext(mode)) fail(node, op + ' is proof-only');
  const relation = sequenceRelations.includes(op);
  if (relation && (!mode.post || mode.entry)) fail(node, op + ' needs a postcondition');
  const [target, ...rest] = node.arguments;
  const [minimum, maximum] = { boundedSequence: [1, 1], appended: [1, Infinity], appendedRange: [2, 2] }[op] ?? [0, 0];
  if (!target || rest.length < minimum! || rest.length > maximum!) return fail(node, 'Unexpected arguments of ' + op);
  const { expr: array, object } = lowering.expression(target, scope, mode);
  if (!object?.sequence) return fail(target, 'Expected an array that a precondition or an invariant declares');
  const boolean = (expr: Expr): Typed => ({ sort: 'boolean', expr });
  if (!relation) {
    const ordinary = read(array, '#array ordinary', slot, mode.entry);
    if (op === 'writableRanges') return boolean(ordinary);
    const capacity = lowering.expected(rest[0]!, scope, mode, 'number');
    const length = read(array, 'length', slot, mode.entry);
    return boolean(
      binary(
        '&&',
        ordinary,
        binary('&&', binary('<=', length, capacity), binary('<=', capacity, literal(maxLength, array))),
      ),
    );
  }
  const before = read(array, '#array contents', slot, true);
  const contents = read(array, '#array contents', slot);
  if (op === 'shifted') {
    const nonempty = binary('>', read(array, 'length', slot, true), literal(0, array));
    const rest: Expr = { kind: 'sequence', op: 'shift', args: [before], loc: array.loc };
    return boolean(binary('&&', nonempty, binary('===', contents, rest)));
  }
  if (op === 'appended')
    return boolean(
      binary(
        '===',
        contents,
        rest.reduce((all: Expr, record) => append(lowering, record, all, scope, mode), before),
      ),
    );
  const [start, count] = rest.map((value) => lowering.expected(value, scope, mode, 'float64')) as [Expr, Expr];
  const range: Expr = { kind: 'sequence', op: 'append count start', args: [count, start, before], loc: array.loc };
  return boolean(binary('===', contents, range));
}

/** A new length, which has to be at most the old one. A longer array has holes at the end, and its type says otherwise. */
export const shorter = (name: string, value: Expr, old: Expr): Expr =>
  checked(
    name,
    value,
    binary('<=', value, old),
    'The new length of the array can be larger than the old one, which leaves holes. Add elements with push instead',
    value.loc,
  );

/** A statement that changes a sequence: a push, a shift or an assignment to the length. */
export function sequenceEffect(
  lowering: Lowering,
  node: ts.Expression,
  target: Typed,
  method: string,
  args: readonly ts.Expression[],
  scope: Scope,
  slot: Slot,
): Stmt[] {
  const { expr: array } = target;
  const loc = location(node);
  const contents = read(array, '#array contents', slot);
  const length = read(array, 'length', slot);
  const statements: Stmt[] = [
    { kind: 'assert', expr: read(array, '#array ordinary', slot), refinement: 'writableRanges', loc },
  ];
  const change = (op: string, inputs: Expr[]) =>
    statements.push(write(array, '#array contents', { kind: 'sequence', op, args: [...inputs, contents], loc }, slot));
  if (method === 'push' && args.length) {
    // All arguments are evaluated before the first element is written, and none of them can write.
    for (const record of args)
      statements.push(write(array, '#array contents', append(lowering, record, contents, scope, {}), slot));
    const longer = binary('+', length, literal(args.length, length));
    const fits = binary('<=', longer, literal(maxLength, length));
    statements.push({ kind: 'assert', expr: fits, refinement: 'uint32', loc });
    statements.push(write(array, 'length', longer, slot));
  } else if (method === 'shift' && !args.length) {
    change('shift', []);
    const nonempty = binary('>', length, literal(0, length));
    const less = binary('-', length, literal(1, length));
    statements.push(
      write(array, 'length', { kind: 'conditional', test: nonempty, yes: less, else: literal(0, length), loc }, slot),
    );
  } else if (method === 'length') {
    if (hasMethodCall(args[0]!)) fail(args[0]!, 'Method calls in the new length of an array are unsupported');
    // Adding zero makes -0 the length +0.
    const value = binary('+', lowering.expected(args[0]!, scope, {}, 'number'), literal(0, length));
    const expr = binary('&&', binary('<=', literal(0, length), value), binary('<=', value, literal(maxLength, length)));
    statements.push({ kind: 'assert', expr, refinement: 'uint32', loc });
    change('resize', [value]);
    statements.push(write(array, 'length', shorter(lowering.freshCallbackBinding(), value, length), slot));
  } else return fail(node, 'Expected push(...records), shift() or an assignment to the length');
  return statements;
}

/** Make an empty array in a local of this name. */
export function newArray(name: string, loc: Expr['loc'], slot: Slot): Stmt[] {
  const array: Expr = { kind: 'var', name, loc };
  return [
    { kind: 'const', name, expr: { kind: 'new', loc }, loc },
    write(array, 'length', literal(0, array), slot),
    write(array, '#array contents', { kind: 'sequence', op: 'empty', args: [], loc }, slot),
    write(array, '#array ordinary', literal(true, array), slot),
  ];
}
