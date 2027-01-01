// Fields and parameters that hold a typed array, which their type declares, or for a Float64Array one of the functions
// below. Two views can share storage, so each element has an address on one line of cells: the hidden start of the view
// plus the index. Views of different buffers have separate places on that line. Each kind of view has a line of its own.
// Two kinds can share a buffer, so after a write to one kind the engine knows no element of the others.
import ts from 'typescript';
import type { Expr, HeapField, Stmt } from '@verifyscript/ir';
import { written } from './array-reads.js';
import { arrayType } from './declared-sorts.js';
import { viewOf, type ViewName } from './library.js';
export { viewOf, viewNamed, type ViewName } from './library.js';
import type { Scope } from './loop-inference.js';
import { marker, type Lowering, type Mode } from './lowering.js';
import { resolveSymbol } from './module-scope.js';
import { convert, type Typed } from './scalar.js';
import { parameterType } from './signature-types.js';
import { fail, location } from './unsupported.js';

/** The contract functions about views. Several say nothing without the other clauses, so none has a meaning at run time. */
export const viewRelations = [
  'float64View',
  'disjointFloat64',
  'stridedFloat64',
  'completeRow',
  'sharedFloat64',
  'disjointStorage',
  'writesRow',
  'unchangedRange',
];
/** A clause that only this module can lower. */
export const viewClause = /\b(?:float64View|disjointFloat64|stridedFloat64)\s*\(/;

/** What the engine keeps of each view, as fields of the view. An element is a field with an index. */
const fields = {
  length: { sort: 'number', refinement: 'NonNegativeInteger' },
  '#view start': { sort: 'bigint' },
} satisfies Record<string, Omit<HeapField, 'name'>>;
export const viewLength = fields.length;
export type Slot = (name: string, declared: Omit<HeapField, 'name'>) => void;
/** Declare the fields of an element, and give the one with its value. */
export function element(slot: Slot, view: ViewName) {
  for (const [name, declared] of Object.entries(fields)) slot(name, declared);
  const declared: Omit<HeapField, 'name'> =
    view === 'Float64Array'
      ? { sort: 'float64' }
      : view === 'Float32Array'
        ? { sort: 'float32' }
        : { sort: 'number', refinement: view === 'DataView' ? 'Uint8Array' : view };
  const key = view === 'Float64Array' ? '#view cells' : `#${view} cells`;
  slot(key, declared);
  return { key, declared };
}

/** Statements that make a view with a new zeroed buffer or sharing an existing buffer. */
export function newView(
  name: string,
  view: ViewName,
  length: Expr,
  loc: Expr['loc'],
  slot: Slot,
  shared?: { object: Expr; index: Expr },
): Stmt[] {
  const { key, declared } = element(slot, view);
  const object: Expr = { kind: 'var', name, loc };
  const zero: Expr = { kind: 'literal', value: 0, floating: declared.sort !== 'number', loc };
  const size: Expr = { kind: 'var', name: name + '.length', loc };
  return [
    { kind: 'const', name: size.name, expr: length, loc },
    { kind: 'assert', expr: binary('>=', size, { ...zero, floating: false }), refinement: viewLength.refinement, loc },
    { kind: 'const', name, expr: { kind: 'new', loc, ...(shared && { shared }) }, loc },
    { kind: 'write', object, field: 'length', value: size, loc },
    // Without an index, this writes every element.
    ...(shared ? [] : [{ kind: 'write' as const, object, field: key, value: zero, loc }]),
  ];
}

/** A list of numeric views, or a choice between views and an optional plain numeric array.
 * Only the result length is common to all supported observations. */
export function viewResult(type: ts.Type, checker: ts.TypeChecker) {
  const array = checker.isArrayType(type);
  if (!array && !type.isUnion()) return;
  const item = array ? checker.getIndexTypeOfType(type, ts.IndexKind.Number) : type;
  if (!item) return;
  const members = item.isUnion() ? item.types : [item];
  const numeric = (member: ts.Type) =>
    !array &&
    checker.isArrayType(member) &&
    checker.getIndexTypeOfType(member, ts.IndexKind.Number)?.flags === ts.TypeFlags.Number;
  const kinds = members.filter((member) => !numeric(member)).map(viewOf);
  if (!kinds.length || !kinds.every((kind) => kind !== undefined)) return;
  return { array, kinds, plain: kinds.length !== members.length };
}

/** The members of a parameter type that has `Uint8Array` and else only arrays of numbers, without `Uint8Array` itself. */
function besideBytes(param: ts.ParameterDeclaration | undefined, checker: ts.TypeChecker): ts.TypeNode[] | undefined {
  const type = param && parameterType(param, checker);
  if (!type || param.initializer || param.questionToken || param.dotDotDotToken) return;
  const members = (node: ts.TypeNode): ts.TypeNode[] =>
    ts.isParenthesizedTypeNode(node)
      ? members(node.type)
      : ts.isUnionTypeNode(node)
        ? node.types.flatMap(members)
        : [node];
  const isBytes = (node: ts.TypeNode) => viewOf(checker.getTypeFromTypeNode(node)) === 'Uint8Array';
  const all = members(type);
  const others = all.filter((member) => !isBytes(member));
  const numbers = others.every((other) => arrayType(other, checker)?.element.kind === ts.SyntaxKind.NumberKeyword);
  return numbers && others.length < all.length ? others : undefined;
}

/**
 * The array that stands for a numeric view, or for bytes that can also be an array of numbers. The function only
 * does what gives the same for both: it reads the length and the elements, and passes the array to such a parameter of
 * another function. Other uses need the contract of the library.
 */
export function viewInput(
  param: ts.ParameterDeclaration,
  checker: ts.TypeChecker,
  mixed = true,
): { refinement?: string; sort?: 'float64[]' } | undefined {
  if (param.initializer || param.dotDotDotToken || param.questionToken) return;
  const type = parameterType(param, checker);
  const view = type && viewOf(checker.getTypeFromTypeNode(type));
  const others = view ? undefined : besideBytes(param, checker);
  if (!view && !others) return;
  const floating = view === 'Float32Array' || view === 'Float64Array';
  if (!mixed && (floating || !view)) return;
  const symbol = checker.getSymbolAtLocation(param.name);
  let iterated = false;
  const reads = (at: ts.Node): boolean => {
    if (ts.isShorthandPropertyAssignment(at)) return checker.getShorthandAssignmentValueSymbol(at) !== symbol;
    if (!ts.isIdentifier(at) || at === param.name || checker.getSymbolAtLocation(at) !== symbol)
      return !ts.forEachChild(at, (child) => !reads(child));
    let node: ts.Expression = at;
    while (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent)) node = node.parent;
    const { parent } = node;
    if (ts.isForOfStatement(parent) || (ts.isPropertyAccessExpression(parent) && parent.name.text !== 'length'))
      iterated = true;
    if (ts.isPropertyAccessExpression(parent))
      return (
        ['length', 'every', 'some'].includes(parent.name.text) ||
        (view === 'Uint8Array' && parent.name.text === 'reduceRight')
      );
    if (ts.isElementAccessExpression(parent)) return parent.expression === node && !written(parent);
    if (ts.isForOfStatement(parent)) return parent.expression === node;
    if (view && view !== 'Uint8Array') return false;
    if (!ts.isCallExpression(parent) || parent.expression === node) return false;
    const [callee, ...more] = resolveSymbol(parent.expression, checker)?.declarations ?? [];
    const fn = callee && ts.isVariableDeclaration(callee) ? callee.initializer : callee;
    if (more.length || !fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn))) return false;
    return !!besideBytes(fn.parameters[parent.arguments.indexOf(node)], checker);
  };
  if (!reads(param.parent)) return;
  // The pack supplies the trusted index contract for an ordinary integer view read.
  if (view && view !== 'Uint8Array' && !floating && !iterated) return;
  if (floating) return { sort: 'float64[]' };
  return others?.length ? {} : { refinement: (view ?? 'Uint8Array') + '[]' };
}

/** A union of views can share its length even when the element sorts differ.
 * Only a presence check and a length read may observe this input. */
export function viewLengthInput(param: ts.ParameterDeclaration, checker: ts.TypeChecker) {
  if (param.initializer || param.dotDotDotToken || !ts.isIdentifier(param.name)) return false;
  const type = checker.getTypeAtLocation(param);
  if (!type.isUnion()) return false;
  const views = type.types.filter((part) => !(part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)));
  if (!views.length || !views.every(viewOf)) return false;
  const symbol = checker.getSymbolAtLocation(param.name);
  if (!symbol) return false;
  const other = (node: ts.Node): boolean => {
    if (ts.isShorthandPropertyAssignment(node) && checker.getShorthandAssignmentValueSymbol(node) === symbol)
      return true;
    if (ts.isIdentifier(node) && node !== param.name && checker.getSymbolAtLocation(node) === symbol) {
      const parent = node.parent;
      if (ts.isPropertyAccessExpression(parent))
        return parent.expression !== node || parent.name.text !== 'length' || written(parent);
      if (ts.isBinaryExpression(parent) && /^[!=]==?$/.test(parent.operatorToken.getText())) {
        const value = parent.left === node ? parent.right : parent.left;
        return (
          value.kind !== ts.SyntaxKind.NullKeyword && !(checker.getTypeAtLocation(value).flags & ts.TypeFlags.Undefined)
        );
      }
      return true;
    }
    return !!ts.forEachChild(node, other);
  };
  return !other(param.parent);
}

/** The result may be a view of one kind or null. */
export function nullableView(type: ts.Type, checker: ts.TypeChecker) {
  return type.isUnion() && type.types.length === 2 && type.types.some((t) => t.flags & ts.TypeFlags.Null)
    ? viewOf(checker.getNonNullableType(type))
    : undefined;
}

/** What the clauses of a method say about paths such as `this.array`. */
export interface Views {
  views: Set<string>;
  /** A direct float64View precondition can narrow a field that may also hold an Array. */
  guarded: Set<string>;
  /** Which paths actually need this guard, including those in calls. */
  mixed: Set<string>;
  /** Parameters and fields that a layout or an integer literal makes integers, with the value of the literal. */
  integers: Map<string, number | undefined>;
  /** Fields that are false at entry. */
  flags: Set<string>;
  /** Fields that are null at entry. */
  nulls: Set<string>;
  /** Fields on the way to a view. */
  owners: Set<string>;
  /** The first views of `disjointFloat64`. Without a type, the result of the method is the second one. */
  inputs: Set<string>;
}

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;
const terms = (node: ts.Expression): ts.Expression[] =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken
    ? [...terms(unwrap(node.left)), ...terms(unwrap(node.right))]
    : [node];

function* conjuncts(condition: ts.Expression): Generator<ts.Expression> {
  const node = unwrap(condition);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    yield* conjuncts(node.left);
    yield* conjuncts(node.right);
  } else yield node;
}
/** The calls and comparisons that a contract states, each as a whole condition or an operand of `&&`. */
function* stated(body: ts.Block, checker: ts.TypeChecker): Generator<ts.Expression> {
  for (const { expression } of body.statements.filter(ts.isExpressionStatement)) {
    if (!ts.isCallExpression(expression)) continue;
    const [clause] = expression.arguments;
    const kind = marker(checker, expression);
    if (clause && kind === 'requires') yield* conjuncts(clause);
    // The range of another view is only in the postcondition.
    if (clause && kind === 'ensures' && ts.isArrowFunction(clause) && !ts.isBlock(clause.body))
      for (const fact of conjuncts(clause.body)) if (ts.isCallExpression(fact)) yield fact;
  }
}

/** `caller` has the paths of a method that calls this one on the same object. A helper need not repeat its clauses. */
export function viewPaths(body: ts.Block, checker: ts.TypeChecker, direct: boolean, caller?: Views): Views {
  const mine = (path: string) => path.startsWith('this.');
  const own = (paths?: Set<string>) => new Set([...(paths ?? [])].filter(mine));
  const found: Views = {
    views: own(caller?.views),
    guarded: own(caller?.guarded),
    mixed: new Set(),
    integers: new Map([...(caller?.integers ?? [])].filter(([path]) => mine(path))),
    flags: own(caller?.flags),
    nulls: own(caller?.nulls),
    owners: own(caller?.owners),
    inputs: own(caller?.inputs),
  };
  for (const fact of stated(body, checker)) {
    if (ts.isCallExpression(fact)) {
      const op = marker(checker, fact)!;
      const [view, ...rest] = fact.arguments;
      if (!viewRelations.includes(op) || !view) continue;
      const others =
        op === 'disjointFloat64' || op === 'sharedFloat64' || op === 'disjointStorage' ? rest[0] : undefined;
      for (const path of [view, others]) if (path) found.views.add(path.getText());
      if (op === 'float64View') found.guarded.add(view.getText());
      if (op === 'disjointFloat64') found.inputs.add(view.getText());
      if (op === 'stridedFloat64')
        for (const path of [rest[0], ...(rest[1] ? terms(unwrap(rest[1])) : []), rest[3]])
          if (path) found.integers.set(path.getText(), found.integers.get(path.getText()));
    } else if (ts.isBinaryExpression(fact) && fact.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) {
      if (fact.right.kind === ts.SyntaxKind.FalseKeyword) found.flags.add(fact.left.getText());
      if (fact.right.kind === ts.SyntaxKind.NullKeyword) found.nulls.add(fact.left.getText());
      if (ts.isNumericLiteral(fact.right) && /^\d+$/.test(fact.right.text))
        found.integers.set(fact.left.getText(), +fact.right.text);
    }
  }
  for (const view of found.views)
    for (let end = view.lastIndexOf('.'); end > 0; end = view.lastIndexOf('.', end - 1))
      found.owners.add(view.slice(0, end));
  // In other methods these say nothing about a type.
  if (!found.views.size && !direct)
    for (const paths of Object.values(found) as Views[keyof Views][]) if (paths !== found.nulls) paths.clear();
  return found;
}

const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc: left.loc });
const all = (...tests: Expr[]) => tests.reduce((a, b) => binary('&&', a, b));

/** The number that a view stores for a value, which the result can repeat. */
export function converted(view: ViewName, value: Typed, node: ts.Node): Expr {
  if (view === 'DataView') fail(node, 'Use a DataView setter instead of an indexed store');
  const { expr } = value;
  const { loc } = expr;
  const number = (n: number, floating = false): Expr => ({ kind: 'literal', value: n, floating, loc });
  const choose = (test: Expr, yes: Expr, other: Expr): Expr => ({ kind: 'conditional', test, yes, else: other, loc });
  // Also refuses a value that is not certainly a number.
  const float = convert(value, 'float64', node, fail);
  if (view === 'Float64Array') return float;
  if (view === 'Float32Array') return { kind: 'math', method: 'fround', args: [float], loc };
  if (view === 'Int32Array') return binary('>>', expr, number(0));
  if (view === 'Uint32Array') return binary('>>>', expr, number(0));
  if (view === 'Uint8ClampedArray') {
    const whole = value.sort === 'number';
    // It rounds to the nearest integer, and to the even one of two.
    const low = binary('>>', expr, number(0));
    const rest = binary('-', float, { kind: 'convert', target: 'float64', operand: low, loc });
    const odd = binary('===', binary('&', low, number(1)), number(1));
    const half = number(0.5, true);
    const up = binary('||', binary('>', rest, half), all(binary('===', rest, half), odd));
    const rounded = whole ? expr : choose(up, binary('+', low, number(1)), low);
    const limited = choose(binary('>=', expr, number(255, !whole)), number(255), rounded);
    return choose(binary('>', expr, number(0, !whole)), limited, number(0));
  }
  const size = view.includes('16') ? 2 ** 16 : 2 ** 8;
  const low = binary('&', expr, number(size - 1));
  if (view.startsWith('Uint')) return low;
  return choose(binary('>=', low, number(size / 2)), binary('-', low, number(size)), low);
}

/** A condition on views, in a contract. */
export function viewFact(
  lowering: Lowering,
  node: ts.CallExpression,
  scope: Scope,
  mode: Mode,
  slot: Slot,
): Typed | undefined {
  const { checker } = lowering;
  const op = marker(checker, node);
  if (!op || !viewRelations.includes(op)) return;
  if (!lowering.proofContext(mode)) fail(node, op + ' is proof-only');
  const relation = op === 'writesRow' || op === 'unchangedRange';
  if (relation ? !mode.post || mode.entry : mode.post)
    fail(node, op + ` needs a ${relation ? 'post' : 'pre'}condition`);
  const loc = location(node);
  const args = node.arguments;
  const count = { float64View: 1, disjointFloat64: 2, stridedFloat64: 5, completeRow: 1, disjointStorage: 2 }[op] ?? 3;
  if (op === 'writesRow' ? args.length < 2 : args.length !== count) fail(node, 'Unexpected arguments of ' + op);
  // Integers of any size, so that a clause cannot overflow.
  const big = (operand: Expr): Expr => ({ kind: 'convert', target: 'bigint', operand, loc });
  const constant = (value: number): Expr => ({ kind: 'literal', value: BigInt(value), loc });
  const atEntry = relation ? { ...mode, entry: true } : mode;
  const integer = (arg: ts.Expression) => big(lowering.expected(arg, scope, atEntry, 'number'));
  const viewOf = (arg: ts.Expression, at = atEntry) => {
    const { expr, object } = lowering.expression(arg, scope, at);
    if (object?.view !== 'Float64Array') return fail(arg, 'Expected Float64Array fields or parameters');
    element(slot, object.view);
    return expr;
  };
  const read = (object: Expr, field: string): Expr => ({ kind: 'field', object, field, loc });
  const boolean = (expr: Expr): Typed => ({ sort: 'boolean', expr });
  const view = viewOf(args[0]!);
  if (op === 'float64View') return boolean({ kind: 'literal', value: true, loc });
  if (op === 'sharedFloat64')
    return boolean(
      binary('===', read(view, '#view start'), binary('+', read(viewOf(args[1]!), '#view start'), integer(args[2]!))),
    );
  const length = big(read(view, 'length'));
  /** A condition holds for every element of the view, with its value at the end and at entry. */
  function each(of: Expr, holds: (index: Expr, now: Expr, old: Expr) => Expr) {
    // An arbitrary index stands for all of them. It is a field that nothing else reads, so nothing is known of its
    // value. Each clause has its own.
    const name = '#view index ' + args[0]!.getStart();
    slot(name, { sort: 'bigint' });
    const index: Expr = { kind: 'field', object: of, field: name, entry: true, loc };
    const cell: Expr = { kind: 'field', object: of, field: '#view cells', index, loc };
    const outside = binary('||', binary('<', index, constant(0)), binary('>=', index, big(read(of, 'length'))));
    return binary('||', outside, holds(index, cell, { ...cell, entry: true }));
  }
  if (op === 'disjointFloat64' || op === 'disjointStorage') {
    // The first view of `disjointFloat64` is an input, whatever name or object a write goes through.
    if (op === 'disjointFloat64' && !lowering.fn.expanded)
      lowering.fn.ensures.push({
        result: '#input',
        expr: each(viewOf(args[0]!, { ...mode, post: true, entry: true }), (_, now, old) => binary('is', now, old)),
        message: 'Cannot write the input Float64Array',
      });
    return boolean(binary('disjoint', view, viewOf(args[1]!)));
  }

  /** The parts of the row that `stridedFloat64` describes. */
  function layout(call: ts.CallExpression) {
    const [, stride, offset, width, index] = call.arguments;
    if (!width || !index || !ts.isNumericLiteral(width) || !/^[1-9]\d*$/.test(width.text))
      return fail(call, 'Expected stridedFloat64(view, stride, offset, width, index) with a positive literal width');
    const [step, at] = [integer(stride!), integer(index)];
    const offsets = terms(unwrap(offset!)).map(integer);
    const row = binary('*', at, step);
    const inside = offsets.reduce((a, b) => binary('+', a, b));
    return {
      step,
      row,
      inside,
      start: binary('+', row, inside),
      width: Number(width.text),
      parts: [step, at, ...offsets],
    };
  }
  if (op === 'stridedFloat64') {
    const { step, inside, width, parts } = layout(node);
    return boolean(
      all(
        ...parts.map((part) => binary('>=', part, constant(0))),
        binary('<=', binary('+', inside, constant(width)), step),
      ),
    );
  }

  // The path of a postcondition must still lead to the view that it led to at entry.
  const kept = () => binary('===', viewOf(args[0]!, mode), view);
  if (op === 'unchangedRange') {
    const [begin, end] = [integer(args[1]!), integer(args[2]!)];
    const valid = all(binary('<=', constant(0), begin), binary('<=', begin, end), binary('<=', end, length));
    const elsewhere = (index: Expr) => binary('||', binary('<', index, begin), binary('>=', index, end));
    return boolean(
      all(
        valid,
        kept(),
        each(view, (index, now, old) => binary('||', elsewhere(index), binary('is', now, old))),
      ),
    );
  }

  const strided = [...stated(lowering.declaration.body as ts.Block, checker)].find(
    (fact): fact is ts.CallExpression =>
      ts.isCallExpression(fact) &&
      marker(checker, fact) === 'stridedFloat64' &&
      fact.arguments[0]?.getText() === args[0]!.getText(),
  );
  if (!strided) return fail(node, op + ' needs a precondition stridedFloat64 for the same view');
  const { row, step, start, width } = layout(strided);
  if (op === 'completeRow') return boolean(binary('<=', binary('+', row, step), length));
  if (args.length !== width + 1) fail(node, 'Expected writesRow(view, ...values) matching the layout width');
  const values = args.slice(1).map((arg) => lowering.expected(arg, scope, mode, 'float64'));
  const written = each(view, (index, now, old) => {
    const at = (i: number) => binary('===', index, binary('+', start, constant(i)));
    const expected = values.reduceRight(
      (rest, value, i): Expr => ({ kind: 'conditional', test: at(i), yes: value, else: rest, loc }),
      old,
    );
    return binary('is', now, expected);
  });
  return boolean(all(binary('<=', binary('+', start, constant(width)), length), kept(), written));
}
