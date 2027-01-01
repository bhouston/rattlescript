import ts from 'typescript';
import { commentReturnType } from './syntax.js';
import { memberKey, reflected, usesEval, wrapper } from './module-writes.js';
import { bindingOf, bindingsOf, isGlobal, namesOf } from './scopes.js';
import { assigned } from './untrusted.js';

// Lookup tables in top-level constants: a Set, a Map, an array or an object whose contents the initializer lists.

/** The contents of a table, in the order of the source. An entry of a Map or an object has a key. */
export interface Table {
  kind: 'Set' | 'Map' | 'array' | 'object';
  entries: { name?: string; key?: ts.Expression; value: ts.Expression; part?: string; row?: Table }[];
  /** Whether `Object.freeze` protects the contents, which are scalars. */
  frozen: boolean;
  /** Receiver names in the contiguous statements that initialize the table. */
  fill?: ReadonlySet<ts.Identifier>;
  /** A private scratch view has a fixed length but no known elements. */
  scratchLength?: number;
  view?: true;
  /** The field reads of each iteration variable in a search of literal records. */
  searchReads?: ReadonlyMap<ts.BindingName, ts.PropertyAccessExpression[]>;
  /** Each use immediately copies a private literal array with slice(). */
  copiedRows?: true;
}

/** Each use of a table expands to one comparison for each entry. */
const limit = 256;
export { limit as tableLimit };

/** The expression without parentheses and type assertions. */
export function unwrap(given: ts.Expression): ts.Expression {
  let node = given;
  while (wrapper(node)) node = node.expression;
  return node;
}

const globalName = (node: ts.Expression) => (ts.isIdentifier(node) && isGlobal(node) ? node.text : undefined);
const ofObject = (callee: ts.Expression) =>
  (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
  globalName(callee.expression) === 'Object';

/** The value that an initializer writes out, also inside a call of the built-in `Object.freeze`. */
export function frozenValue(initializer: ts.Expression) {
  const node = unwrap(initializer);
  if (reflected(node) !== 'freeze') return { node, frozen: false };
  const { expression, arguments: args } = node as ts.CallExpression;
  return ofObject(expression) && args.length === 1 ? { node: unwrap(args[0]!), frozen: true } : undefined;
}

// The same method must always give the same function. The inliner uses
// identity to detect a call back into a function it is already lowering.
const methods = new WeakMap<ts.MethodDeclaration, ts.ArrowFunction>();

/** A method can use the arrow inliner only if nothing can observe its receiver. */
function methodArrow(field: ts.MethodDeclaration) {
  const existing = methods.get(field);
  if (existing) return existing;
  const observesCall = (node: ts.Node): boolean =>
    node.kind === ts.SyntaxKind.ThisKeyword ||
    node.kind === ts.SyntaxKind.SuperKeyword ||
    ts.isMetaProperty(node) ||
    (ts.isIdentifier(node) && (node.text === 'arguments' || node.text === 'eval')) ||
    !!ts.forEachChild(node, observesCall);
  if (!field.body || field.modifiers?.length || field.asteriskToken || field.typeParameters || observesCall(field))
    return;
  // Keep the parsed parameters, body, positions and bindings. Only the function
  // node needs to be an expression in the table, like an arrow field.
  const arrow = ts.factory.createArrowFunction(
    undefined,
    undefined,
    field.parameters,
    field.type ?? commentReturnType(field),
    undefined,
    field.body,
  );
  ts.setTextRange(arrow, field);
  Object.assign(arrow, { parent: field.parent });
  methods.set(field, arrow);
  return arrow;
}

// A literal matrix mapped to frozen records by a destructuring arrow.
// Retain the original cell expressions for evaluation and diagnostics.
function mappedRows(node: ts.Expression): Table['entries'] | undefined {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.name.text !== 'map' ||
    node.arguments.length !== 1
  )
    return;
  const rows = unwrap(node.expression.expression);
  const map = node.arguments[0]!;
  if (
    !ts.isArrayLiteralExpression(rows) ||
    rows.elements.length > limit ||
    !ts.isArrowFunction(map) ||
    map.modifiers?.length ||
    map.parameters.length !== 1 ||
    ts.isBlock(map.body)
  )
    return;
  const param = map.parameters[0]!;
  if (param.initializer || param.dotDotDotToken || !ts.isArrayBindingPattern(param.name)) return;
  const names: string[] = [];
  for (const binding of param.name.elements) {
    if (
      !ts.isBindingElement(binding) ||
      binding.initializer ||
      binding.dotDotDotToken ||
      !ts.isIdentifier(binding.name)
    )
      return;
    names.push(binding.name.text);
  }
  const record = frozenValue(map.body);
  if (!record?.frozen || !ts.isObjectLiteralExpression(record.node)) return;
  const columns: number[] = [];
  for (const field of record.node.properties) {
    if (!ts.isShorthandPropertyAssignment(field) || field.objectAssignmentInitializer) return;
    const index = names.indexOf(field.name.text);
    if (index < 0) return;
    columns.push(index);
  }
  // Every cell must pass the table's ordinary value checks.
  if (new Set(columns).size !== names.length || columns.length > limit) return;
  const entries: Table['entries'] = [];
  for (const value of rows.elements) {
    if (
      !ts.isArrayLiteralExpression(value) ||
      value.elements.length !== names.length ||
      value.elements.some((e) => ts.isSpreadElement(e) || ts.isOmittedExpression(e))
    )
      return;
    const fields = columns.map((i) => ({ name: names[i]!, value: value.elements[i]! }));
    entries.push({ value, row: { kind: 'object', frozen: true, entries: fields } });
  }
  return entries;
}

/** The table that an initializer creates, or why its contents are unknown. Any other value is undefined. */
export function tableOf(
  { initializer }: Pick<ts.VariableDeclaration, 'initializer'>,
  numericKey?: (key: ts.Expression) => string | undefined,
  /** The table that an expression names, whose fields a spread copies, or why its contents are unknown. */
  named?: (value: ts.Expression) => Table | string | undefined,
): Table | string | undefined {
  const value = initializer && frozenValue(initializer);
  if (!value) return;
  const { node, frozen } = value;
  const elements = (list: ts.ArrayLiteralExpression) =>
    list.elements.some((e) => ts.isSpreadElement(e) || ts.isOmittedExpression(e)) ? undefined : list.elements;
  const found = (kind: Table['kind'], entries: Table['entries'] | undefined): Table | string => {
    if (!entries)
      return {
        Set: 'List the elements in the initializer, as in new Set([10, 13])',
        Map: "List the entries in the initializer, as in new Map([['a', 1], ['b', 2]])",
        array: 'List every element in the initializer, without a spread',
        object:
          'Give each field a plain name and a value, without a computed name, a method or __proto__. A spread needs the name of an earlier constant object of the file with such fields',
      }[kind];
    if (entries.length > limit) return `It has ${entries.length} entries, and the limit is ${limit}`;
    return { kind, entries, frozen: frozen && (kind === 'array' || kind === 'object') };
  };
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'split' &&
    ts.isStringLiteralLike(node.expression.expression) &&
    node.arguments.length === 1 &&
    ts.isStringLiteralLike(node.arguments[0]!)
  ) {
    const text = node.expression.expression;
    return found(
      'array',
      text.text.split(node.arguments[0].text, limit + 1).map((part) => ({ value: text, part })),
    );
  }
  const rows = mappedRows(node);
  if (rows) return found('array', rows);
  if (ts.isArrayLiteralExpression(node))
    return found(
      'array',
      elements(node)?.map((value) => ({ value })),
    );
  if (ts.isObjectLiteralExpression(node)) {
    let reason: string | undefined;
    const fields = node.properties.map((field): Table['entries'] | undefined => {
      // This copies the fields in their place, so the last one with a name counts, as in a table without a spread.
      if (ts.isSpreadAssignment(field)) {
        const copied = named?.(unwrap(field.expression));
        if (typeof copied === 'string')
          reason ??= `The contents of ${field.expression.getText()} are unknown. ${copied}`;
        return typeof copied === 'object' && copied.kind === 'object' ? copied.entries : undefined;
      }
      if (ts.isMethodDeclaration(field) && ts.isIdentifier(field.name) && field.name.text !== '__proto__') {
        const value = methodArrow(field);
        return value && [{ name: field.name.text, value }];
      }
      // `__proto__: x` sets the prototype.
      if (!ts.isPropertyAssignment(field)) return;
      if (ts.isComputedPropertyName(field.name)) {
        const key = field.name.expression;
        const name = numericKey?.(key);
        return name === undefined ? undefined : [{ name, value: field.initializer }];
      }
      if (ts.isBigIntLiteral(field.name) || memberKey(field.name) === '__proto__') return;
      const { text } = field.name;
      return [{ name: ts.isNumericLiteral(field.name) ? String(Number(text)) : text, value: field.initializer }];
    });
    return reason ?? found('object', fields.includes(undefined) ? undefined : fields.flatMap((field) => field!));
  }
  if (!ts.isNewExpression(node)) return;
  const kind = globalName(node.expression);
  if (kind !== 'Set' && kind !== 'Map') return;
  const [list, ...others] = node.arguments ?? [];
  const items = list && unwrap(list);
  // Resolve an earlier, checked array from this file. A scratch view has
  // unknown contents, and a mapped record is not a scalar Set key.
  if (kind === 'Set' && items && ts.isIdentifier(items) && !others.length) {
    const source = named?.(items);
    if (
      typeof source === 'object' &&
      source.kind === 'array' &&
      !source.view &&
      !source.fill &&
      !source.entries.some((entry) => entry.row)
    )
      return found('Set', source.entries);
  }
  if (others.length || (items && !ts.isArrayLiteralExpression(items))) return found(kind, undefined);
  if (!items) return found(kind, []);
  if (kind === 'Set') {
    const entries: Table['entries'] = [];
    for (const item of items.elements) {
      if (ts.isOmittedExpression(item)) return found(kind, undefined);
      if (ts.isSpreadElement(item)) {
        const text = unwrap(item.expression);
        if (!ts.isStringLiteralLike(text)) return found(kind, undefined);
        // String iteration yields code points, unlike split(''), which yields UTF-16 units.
        for (const part of text.text) {
          entries.push({ value: text, part });
          if (entries.length > limit) return found(kind, entries);
        }
      } else entries.push({ value: item });
    }
    return found(kind, entries);
  }
  const values = elements(items);
  if (!values) return found(kind, undefined);
  const pairs = values.map((pair) => {
    const inner = unwrap(pair);
    return ts.isArrayLiteralExpression(inner) && inner.elements.length === 2 ? elements(inner) : undefined;
  });
  return found(
    kind,
    pairs.includes(undefined) ? undefined : pairs.map((pair) => ({ key: pair![0]!, value: pair![1]! })),
  );
}

// A private empty table followed immediately by literal writes or a counted loop. The initialization
// cannot call user code or expose any intermediate state of the table.
export function filledTable(d: ts.VariableDeclaration): Table | undefined {
  const statement = d.parent.parent;
  if (
    !ts.isVariableStatement(statement) ||
    !ts.isSourceFile(statement.parent) ||
    !ts.isExternalModule(statement.parent) ||
    statement.declarationList.declarations.length !== 1
  )
    return;
  const list = statement.parent.statements;
  const next = list.indexOf(statement) + 1;
  if (d.initializer && ts.isObjectLiteralExpression(d.initializer)) {
    const entries: Table['entries'] = [];
    const fill = new Set<ts.Identifier>();
    for (let i = next; i < list.length; i++) {
      const step = list[i]!;
      if (!ts.isExpressionStatement(step)) break;
      const write = step.expression;
      if (!ts.isBinaryExpression(write) || write.operatorToken.kind !== ts.SyntaxKind.EqualsToken) break;
      const { left, right } = write;
      if (
        !(ts.isElementAccessExpression(left) || ts.isPropertyAccessExpression(left)) ||
        !ts.isIdentifier(left.expression) ||
        bindingOf(left.expression) !== d.name ||
        !(
          ts.isStringLiteralLike(right) ||
          ts.isNumericLiteral(right) ||
          right.kind === ts.SyntaxKind.FalseKeyword ||
          right.kind === ts.SyntaxKind.TrueKeyword
        )
      )
        break;
      const key = ts.isElementAccessExpression(left) ? left.argumentExpression : left.name;
      if (
        !(ts.isStringLiteralLike(key) || (ts.isIdentifier(key) && ts.isPropertyAccessExpression(left))) ||
        key.text === '__proto__' ||
        entries.length >= limit
      )
        break;
      entries.push({ name: key.text, value: right });
      fill.add(left.expression);
    }
    return entries.length ? { kind: 'object', frozen: false, entries, fill } : undefined;
  }
  const loop = list[next];
  if (!loop || !ts.isForStatement(loop)) return;
  const { initializer, condition, incrementor } = loop;
  if (
    !initializer ||
    !ts.isVariableDeclarationList(initializer) ||
    !(initializer.flags & ts.NodeFlags.Let) ||
    initializer.declarations.length !== 1 ||
    !condition ||
    !ts.isBinaryExpression(condition) ||
    condition.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
    !ts.isNumericLiteral(condition.right) ||
    !incrementor ||
    !(ts.isPrefixUnaryExpression(incrementor) || ts.isPostfixUnaryExpression(incrementor)) ||
    incrementor.operator !== ts.SyntaxKind.PlusPlusToken
  )
    return;
  const counter = initializer.declarations[0]!;
  const readsCounter = (node: ts.Expression) => ts.isIdentifier(node) && bindingOf(node) === counter.name;
  if (
    !counter.initializer ||
    !ts.isNumericLiteral(counter.initializer) ||
    !readsCounter(condition.left) ||
    !readsCounter(incrementor.operand)
  )
    return;
  const start = Number(counter.initializer.text);
  const end = Number(condition.right.text);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start || end - start > limit) return;
  const body = ts.isBlock(loop.statement) ? loop.statement.statements : [loop.statement];
  if (body.length !== 1 || !ts.isExpressionStatement(body[0]!)) return;
  const push = body[0].expression;
  if (
    !ts.isCallExpression(push) ||
    !ts.isPropertyAccessExpression(push.expression) ||
    push.expression.name.text !== 'push' ||
    !ts.isIdentifier(push.expression.expression) ||
    bindingOf(push.expression.expression) !== d.name ||
    push.arguments.length !== 1
  )
    return;
  const text = push.arguments[0]!;
  if (
    !ts.isCallExpression(text) ||
    globalName(text.expression) !== 'String' ||
    text.arguments.length !== 1 ||
    !readsCounter(text.arguments[0]!)
  )
    return;
  const entries = Array.from({ length: end - start }, (_, i) => ({ value: condition.right, part: String(start + i) }));
  return { kind: 'array', frozen: false, entries, fill: new Set([push.expression.expression]) };
}

const numericViews = {
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
};

/** A typed literal table or a private scratch view. Neither can expose its buffer. */
export function moduleView(d: ts.VariableDeclaration): Table | undefined {
  const init = d.initializer;
  if (
    !init ||
    !ts.isNewExpression(init) ||
    init.arguments?.length !== 1 ||
    !ts.isIdentifier(d.name) ||
    !ts.isExternalModule(d.getSourceFile())
  )
    return;
  const name = globalName(init.expression);
  if (!name || !Object.hasOwn(numericViews, name)) return;
  const input = unwrap(init.arguments[0]!);
  if (ts.isNumericLiteral(input)) {
    const length = Number(input.text);
    if (Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff)
      return { kind: 'array', entries: [], frozen: false, view: true, scratchLength: length };
    return;
  }
  if (!ts.isArrayLiteralExpression(input) || input.elements.length > limit) return;
  // Inline only literals that survive the element conversion unchanged.
  const view = new numericViews[name as keyof typeof numericViews](1);
  const entries: Table['entries'] = [];
  for (const value of input.elements) {
    const negative = ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.MinusToken;
    const literal = negative ? value.operand : value;
    if (!ts.isNumericLiteral(literal)) return;
    const number = Number(literal.text) * (negative ? -1 : 1);
    view[0] = number;
    if (!Number.isFinite(number) || !Object.is(view[0], number)) return;
    entries.push({ value });
  }
  return { kind: 'array', entries, frozen: false, view: true };
}

function viewUse(id: ts.Identifier, scratch: boolean): boolean {
  const access = id.parent;
  if (ts.isPropertyAccessExpression(access) && access.expression === id && access.name.text === 'length')
    return !assigned(outside(access)) && !ts.isDeleteExpression(outside(access).parent);
  if (!ts.isElementAccessExpression(access) || access.expression !== id) return false;
  if (!scratch) {
    if (assigned(outside(access)) || ts.isDeleteExpression(outside(access).parent)) return false;
    // A computed property name could expose the buffer or a mutating method.
    const index = access.argumentExpression;
    if (ts.isNumericLiteral(index)) return true;
    const param = ts.isIdentifier(index) ? bindingOf(index)?.parent : undefined;
    if (
      !param ||
      !ts.isParameter(param) ||
      !param.type ||
      param.initializer ||
      param.dotDotDotToken ||
      !ts.isIdentifier(param.name)
    )
      return false;
    const types = ts.isUnionTypeNode(param.type) ? param.type.types : [param.type];
    if (
      !types.every(
        (type) =>
          type.kind === ts.SyntaxKind.NumberKeyword ||
          (ts.isLiteralTypeNode(type) && ts.isNumericLiteral(type.literal)),
      )
    )
      return false;
    return namesOf(id.getSourceFile())
      .get(param.name.text)!
      .every((use) => use === param.name || bindingOf(use) !== param.name || !assigned(outside(use)));
  }
  const store = access.parent;
  return (
    ts.isNumericLiteral(access.argumentExpression) &&
    ts.isBinaryExpression(store) &&
    store.left === access &&
    store.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isExpressionStatement(store.parent)
  );
}

/** Methods that only read a table. Another one can change it, return it or pass it on. */
const reads = [
  'has',
  'get',
  'includes',
  'indexOf',
  'lastIndexOf',
  'join',
  'keys',
  'values',
  'entries',
  'hasOwnProperty',
];
/** These pass the table itself to a callback, after the element and its position. */
const callbacks = ['forEach', 'map', 'filter', 'some', 'every', 'find', 'findIndex'];

/** An arrow function in a table. A call of it gives it no access to the table, because it gets no `this`. */
export function arrowIn(value: ts.Expression): ts.ArrowFunction | undefined {
  const node = unwrap(value);
  return ts.isArrowFunction(node) ? node : undefined;
}

const outside = (given: ts.Node) => {
  let node = given;
  while (wrapper(node.parent)) node = node.parent;
  return node;
};

/** Whether a pattern only copies fields with written names, which gives other code no more of a table than `T.a` does. */
const copiesFields = (name: ts.BindingName) =>
  ts.isObjectBindingPattern(name) &&
  name.elements.every(({ dotDotDotToken, propertyName, name: local }) => {
    const key = propertyName ?? local;
    return (
      !dotDotDotToken &&
      ts.isIdentifier(local) &&
      ts.isIdentifier(key) &&
      !['__proto__', 'constructor'].includes(key.text)
    );
  });

/**
 * Whether a use of a table can neither change it nor give it to other code. `calls` says whether a call of a field can
 * only run a function that the table lists, which gets no `this`.
 */
function onlyReads(id: ts.Identifier, calls: (field: ts.AccessExpression) => boolean): boolean {
  if (ts.findAncestor(id, (n) => ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n))) return true;
  let node = outside(id);
  // The pattern of `const { a } = options ?? T` is all that gets the table.
  while (ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    node = outside(node.parent);
  if (ts.isVariableDeclaration(node.parent)) return node.parent.initializer === node && copiesFields(node.parent.name);
  node = outside(id);
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) {
    if (parent.expression !== node) return false;
    const name = ts.isPropertyAccessExpression(parent)
      ? parent.name.text
      : ts.isStringLiteralLike(parent.argumentExpression)
        ? parent.argumentExpression.text
        : undefined;
    if (name === '__proto__' || name === 'constructor') return false;
    const access = outside(parent);
    const use = access.parent;
    if (assigned(access) || ts.isDeleteExpression(use)) return false;
    if (ts.isTaggedTemplateExpression(use)) return false;
    if (!(ts.isCallExpression(use) || ts.isNewExpression(use)) || use.expression !== access) return true;
    return (
      calls(parent) ||
      reads.includes(name ?? '') ||
      (callbacks.includes(name ?? '') &&
        use.arguments?.length === 1 &&
        use.arguments.every(
          (f) => ts.isArrowFunction(f) && f.parameters.length <= 2 && !f.parameters.some((p) => p.dotDotDotToken),
        ))
    );
  }
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.getText();
    return op === '===' || op === '!==' || (op === 'in' && parent.right === node);
  }
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return parent.expression === node;
  if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)) return !assigned(node);
  return (
    ts.isCallExpression(parent) &&
    ['keys', 'values', 'entries', 'hasOwn'].includes(reflected(parent) ?? '') &&
    ofObject(parent.expression) &&
    parent.arguments[0] === node
  );
}

/**
 * Whether an expression with a regular expression is only tested: `re.test(s)`, `re.exec(s)`, `(a ? re : other).test(s)`,
 * or the value of a const in a function whose uses are only tested. So no other code gets the object.
 */
export function onlyTested(given: ts.Node, seen = new Set<ts.Node>()): boolean {
  let use = given;
  while (wrapper(use.parent) || (ts.isConditionalExpression(use.parent) && use.parent.condition !== use))
    use = use.parent;
  const { parent } = use;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === use)
    return (
      ['test', 'exec'].includes(parent.name.text) &&
      ts.isCallExpression(parent.parent) &&
      parent.parent.expression === parent
    );
  if (!ts.isVariableDeclaration(parent) || !ts.isIdentifier(parent.name) || seen.has(parent)) return false;
  const { name, parent: list } = parent;
  if (!(list.flags & ts.NodeFlags.Const) || !ts.isVariableStatement(list.parent) || ts.isSourceFile(list.parent.parent))
    return false;
  seen.add(parent);
  return namesOf(name.getSourceFile())
    .get(name.text)!
    .every((id) => id === name || isLabel(id) || !bindingsOf(id).includes(name) || onlyTested(id, seen));
}

/**
 * Whether all uses of an object of regular expressions leave them as they are. Unlike a scalar, a pattern that a read
 * gives to other code can change, and `Object.freeze` does not protect it.
 */
function onlyTests(d: ts.VariableDeclaration): boolean {
  return namesOf(d.getSourceFile())
    .get(d.name.getText())!
    .every((id) => {
      if (id === d.name || isLabel(id) || !bindingsOf(id).includes(d.name as ts.Identifier)) return true;
      const { parent } = id;
      if (ts.isTypeQueryNode(parent)) return true;
      if (ts.isBinaryExpression(parent)) return parent.operatorToken.kind === ts.SyntaxKind.InKeyword;
      if (ts.isCallExpression(parent)) return ['hasOwn', 'keys'].includes(reflected(parent) ?? '');
      return (
        (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
        parent.expression === id &&
        onlyTested(parent)
      );
    });
}

/** Whether an identifier only names a member or a declaration. */
export function isLabel(id: ts.Identifier) {
  const { parent } = id;
  if (ts.isShorthandPropertyAssignment(parent)) return false;
  if (ts.isExportSpecifier(parent)) return !!parent.propertyName && parent.name === id;
  return (parent as ts.NamedDeclaration).name === id;
}

/** A spread is shallow. Prove that neither the source nor the combined list exposes a mutable row. */
export function recordSearch(d: ts.VariableDeclaration): Table | undefined {
  const list = d.initializer;
  if (!list || !ts.isArrayLiteralExpression(list) || !list.elements.some(ts.isSpreadElement)) return;
  const file = d.getSourceFile();
  if (!ts.isExternalModule(file) || usesEval(file)) return;
  const privateList = (decl: ts.VariableDeclaration) =>
    ts.isIdentifier(decl.name) &&
    ts.isVariableStatement(decl.parent.parent) &&
    decl.parent.parent.parent === file &&
    !!(decl.parent.flags & ts.NodeFlags.Const) &&
    !(ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Export);
  if (!privateList(d) || !ts.isIdentifier(d.name)) return;
  const references = (name: ts.Identifier) =>
    namesOf(file)
      .get(name.text)!
      .filter((id) => id !== name && !isLabel(id) && bindingsOf(id).includes(name));
  const entries: Table['entries'] = [];
  for (const item of list.elements) {
    let values: readonly ts.Expression[] = [item];
    if (ts.isSpreadElement(item)) {
      if (!ts.isIdentifier(item.expression)) return;
      const name = bindingOf(item.expression);
      const source = name?.parent;
      if (
        !name ||
        !source ||
        !ts.isVariableDeclaration(source) ||
        source.name !== name ||
        !privateList(source) ||
        source.end > d.pos ||
        !source.initializer ||
        !ts.isArrayLiteralExpression(source.initializer) ||
        references(name).some((id) => id !== item.expression)
      )
        return;
      values = source.initializer.elements;
    }
    if (values.length + entries.length > 16) return;
    for (const value of values) {
      if (!ts.isObjectLiteralExpression(value)) return;
      const row = tableOf({ initializer: value });
      if (
        !row ||
        typeof row === 'string' ||
        row.kind !== 'object' ||
        !row.entries.every(
          (e) =>
            ts.isStringLiteralLike(e.value) ||
            ts.isNumericLiteral(e.value) ||
            e.value.kind === ts.SyntaxKind.TrueKeyword ||
            e.value.kind === ts.SyntaxKind.FalseKeyword,
        )
      )
        return;
      entries.push({ value, row });
    }
  }
  if (!entries.length) return;
  const searchReads = new Map<ts.BindingName, ts.PropertyAccessExpression[]>();
  for (const id of references(d.name)) {
    const loop = id.parent;
    if (
      !ts.isForOfStatement(loop) ||
      loop.expression !== id ||
      loop.awaitModifier ||
      !ts.isVariableDeclarationList(loop.initializer) ||
      !(loop.initializer.flags & ts.NodeFlags.Const)
    )
      return;
    const name = loop.initializer.declarations[0]!.name;
    if (!ts.isIdentifier(name)) return;
    const fields: ts.PropertyAccessExpression[] = [];
    for (const use of references(name)) {
      const access = use.parent;
      if (
        !ts.isPropertyAccessExpression(access) ||
        access.expression !== use ||
        assigned(outside(access)) ||
        ts.isDeleteExpression(outside(access).parent) ||
        !entries.every((e) => e.row!.entries.some((field) => field.name === access.name.text))
      )
        return;
      fields.push(access);
    }
    searchReads.set(name, fields);
  }
  return { kind: 'array', frozen: false, entries, searchReads };
}

/** Recognize a private list whose only readers bind and immediately test or call each entry. */
export function iterationTable(d: ts.VariableDeclaration, table: Table) {
  const file = d.getSourceFile();
  if (
    table.kind !== 'array' ||
    table.entries.length > 16 ||
    !table.entries.length ||
    !ts.isIdentifier(d.name) ||
    !(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) ||
    ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export ||
    !ts.isExternalModule(file) ||
    usesEval(file)
  )
    return;
  if (table.searchReads) return { records: table.searchReads };
  const values = table.entries.map((e) => e.value);
  const functions = values.every(ts.isArrowFunction);
  const rows: { label: ts.StringLiteral; pattern: ts.RegularExpressionLiteral }[] = [];
  if (!functions)
    for (const value of values) {
      if (!ts.isArrayLiteralExpression(value) || value.elements.length !== 2) return;
      const [label, pattern] = value.elements;
      if (
        !label ||
        !ts.isStringLiteral(label) ||
        !pattern ||
        !ts.isRegularExpressionLiteral(pattern) ||
        /[gy]/.test(pattern.text.slice(pattern.text.lastIndexOf('/') + 1))
      )
        return;
      rows.push({ label, pattern });
    }
  const names = namesOf(file);
  for (const id of names.get(d.name.text)!) {
    if (id === d.name || isLabel(id) || !bindingsOf(id).includes(d.name)) continue;
    const loop = id.parent;
    if (
      !ts.isForOfStatement(loop) ||
      loop.expression !== id ||
      loop.awaitModifier ||
      !ts.isVariableDeclarationList(loop.initializer) ||
      !(loop.initializer.flags & ts.NodeFlags.Const)
    )
      return;
    const binding = loop.initializer.declarations[0]!.name;
    let item: ts.Identifier;
    if (functions && ts.isIdentifier(binding)) item = binding;
    else if (
      !functions &&
      ts.isArrayBindingPattern(binding) &&
      binding.elements.length === 2 &&
      binding.elements.every(
        (e) => ts.isBindingElement(e) && ts.isIdentifier(e.name) && !e.initializer && !e.dotDotDotToken,
      )
    )
      item = (binding.elements[1] as ts.BindingElement).name as ts.Identifier;
    else return;
    for (const use of names.get(item.text)!) {
      if (use === item || isLabel(use) || !bindingsOf(use).includes(item)) continue;
      if (functions ? !ts.isCallExpression(use.parent) || use.parent.expression !== use : !onlyTested(use)) return;
    }
  }
  return functions ? { functions: values } : { rows };
}

/** A readonly annotation does not protect returned arrays. Keep every row private and copy it on use. */
export function copiedRows(d: ts.VariableDeclaration, table: Table): Table | string | undefined {
  if (
    table.kind !== 'object' ||
    !table.entries.length ||
    !d.initializer ||
    !ts.isObjectLiteralExpression(d.initializer) ||
    !ts.isIdentifier(d.name) ||
    !table.entries.every((e) => ts.isIdentifier(e.value))
  )
    return;
  const file = d.getSourceFile();
  if (!ts.isExternalModule(file) || usesEval(file) || ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export) return;
  const references = (name: ts.Identifier) =>
    namesOf(file)
      .get(name.text)!
      .filter((id) => id !== name && !isLabel(id) && bindingsOf(id).includes(name));
  const entries: Table['entries'] = [];
  let cells = 0;
  for (const { name, value } of table.entries) {
    if (!ts.isIdentifier(value) || !ts.isPropertyAssignment(value.parent) || value.parent.parent !== d.initializer)
      return;
    const id = bindingOf(value);
    const source = id?.parent;
    if (
      !id ||
      !source ||
      !ts.isVariableDeclaration(source) ||
      source.name !== id ||
      !ts.isVariableStatement(source.parent.parent) ||
      source.parent.parent.parent !== file ||
      !(source.parent.flags & ts.NodeFlags.Const) ||
      ts.getCombinedModifierFlags(source) & ts.ModifierFlags.Export ||
      source.end > d.pos ||
      !source.initializer ||
      !ts.isArrayLiteralExpression(source.initializer) ||
      references(id).some((ref) => ref !== value)
    )
      return;
    const list = source.initializer;
    cells += list.elements.length;
    if (cells > limit || !list.elements.every(ts.isStringLiteralLike)) return;
    entries.push({ name, value: list });
  }
  for (const ref of references(d.name)) {
    const row = ref.parent;
    const access = row.parent;
    const call = access.parent;
    if (
      !ts.isElementAccessExpression(row) ||
      row.expression !== ref ||
      !ts.isPropertyAccessExpression(access) ||
      access.expression !== row ||
      access.name.text !== 'slice' ||
      !ts.isCallExpression(call) ||
      call.expression !== access ||
      call.arguments.length ||
      ts.isOptionalChain(call)
    )
      return (
        'A caller can change a shared array even if its type is readonly. Copy each row with ' +
        d.name.text +
        '[key].slice()'
      );
  }
  return { ...table, entries, copiedRows: true };
}

// A shallow freeze allows writes through aliases of a row. Check every use in
// the original file, before an isolated projection can drop an alias or write.
export function privateRows(d: ts.VariableDeclaration): boolean {
  const file = d.getSourceFile();
  if (
    !ts.isIdentifier(d.name) ||
    ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export ||
    !ts.isExternalModule(file) ||
    usesEval(file)
  )
    return false;
  return namesOf(file)
    .get(d.name.text)!
    .every((id) => {
      if (id === d.name || isLabel(id) || !bindingsOf(id).includes(d.name as ts.Identifier)) return true;
      const row = id.parent;
      if (!ts.isElementAccessExpression(row) || row.expression !== id) return false;
      const item = row.parent;
      return (
        ts.isElementAccessExpression(item) &&
        item.expression === row &&
        ts.isNumericLiteral(item.argumentExpression) &&
        !assigned(outside(item)) &&
        !ts.isDeleteExpression(outside(item).parent)
      );
    });
}

/** Why the contents of a table are unknown when a function runs. It reads the whole file, so pass the original. */
export function tableProblem(
  d: ts.VariableDeclaration,
  { kind, entries, frozen, fill, view, scratchLength }: Table,
  known: (value: ts.Expression) => boolean,
  /** A more exact reason why a value is unknown. */
  reason: (value: ts.Expression) => string | undefined = () => undefined,
  /** The names that a calculated key can have, if its type lists them. */
  keys: (key: ts.Expression) => string[] | undefined = () => undefined,
  followAliases = false,
  checkedConsumers = false,
): string | undefined {
  const file = d.getSourceFile();
  const knownEntry = (value: ts.Expression) => {
    if (kind === 'object' || kind === 'array') {
      const inner = tableOf({ initializer: value });
      if (typeof inner === 'object' && inner.kind === 'object' && inner.frozen)
        return inner.entries.every((entry) => known(entry.value));
    }
    return known(value);
  };
  const unknown = entries
    .flatMap(({ key, value, row }) => (row ? row.entries.map((e) => e.value) : key ? [key, value] : [value]))
    .find((value) => !knownEntry(value));
  if (unknown)
    return (
      reason(unknown) ??
      `The value ${unknown.getText().split('\n')[0]} is unknown. Use literals, operators, earlier constants of the file and Math or Number members`
    );
  if (!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const)) return 'Declare it with const';
  if (entries.some(({ value }) => ts.isRegularExpressionLiteral(value))) {
    const open =
      ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export || !ts.isExternalModule(file) || usesEval(file);
    if (kind !== 'object' || open || !onlyTests(d))
      return `Other code can change its regular expressions. They need an object in a file with an import or export, which is not exported and only used as in ${d.name.getText()}[key].test(s) and key in ${d.name.getText()}`;
  }
  const own = kind === 'array' || kind === 'object';
  if (!frozen && !checkedConsumers && ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export)
    return `It is exported, so code in another file can change it. ${own ? 'Write Object.freeze(...) around its value' : 'Remove the export'}`;
  if (!frozen && file.text.includes('eval') && usesEval(file)) return 'eval can change it';
  if (frozen) return;
  const names = new Set(entries.map(({ name }) => name));
  const calls = (field: ts.AccessExpression) => {
    if (kind !== 'object') return false;
    if (ts.isPropertyAccessExpression(field)) return names.has(field.name.text);
    return !!keys(field.argumentExpression)?.every((name) => names.has(name));
  };
  // A second name for a table exposes every use of that name, including writes and exports.
  const pending = new Set([d]);
  let use: ts.Identifier | undefined;
  for (const binding of pending) {
    use = namesOf(file)
      .get((binding.name as ts.Identifier).text)!
      .find((id) => {
        if (
          fill?.has(id) ||
          id === binding.name ||
          isLabel(id) ||
          !bindingsOf(id).includes(binding.name as ts.Identifier)
        )
          return false;
        if (view) return !viewUse(id, scratchLength !== undefined);
        const alias = id.parent;
        // The built-in Set copies the elements without retaining the array.
        if (
          kind === 'array' &&
          ts.isNewExpression(alias) &&
          globalName(alias.expression) === 'Set' &&
          alias.arguments?.length === 1 &&
          alias.arguments[0] === id
        )
          return false;
        if (
          followAliases &&
          ts.isVariableDeclaration(alias) &&
          alias.initializer === id &&
          ts.isIdentifier(alias.name) &&
          ts.isVariableStatement(alias.parent.parent) &&
          ts.isSourceFile(alias.parent.parent.parent) &&
          ts.getCombinedNodeFlags(alias) & ts.NodeFlags.Const &&
          !(ts.getCombinedModifierFlags(alias) & ts.ModifierFlags.Export)
        ) {
          pending.add(alias);
          return false;
        }
        return !onlyReads(id, calls);
      });
    if (use) break;
  }
  if (!use) return;
  const { line } = file.getLineAndCharacterOfPosition(use.getStart());
  if (
    kind === 'object' &&
    (ts.isPropertyAccessExpression(use.parent) || ts.isElementAccessExpression(use.parent)) &&
    ts.isBinaryExpression(use.parent.parent) &&
    use.parent.parent.left === use.parent &&
    use.parent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  )
    return `The write to ${use.parent.getText()} in line ${line + 1} can change it. Pass ${d.name.getText()} as an object parameter to each function and use that parameter in @ensures`;
  return `The code ${use.parent.getText().split('\n')[0]} in line ${line + 1} can change it or pass it on. Remove that use${own ? ', or write Object.freeze(...) around the value' : ''}`;
}

// A private numeric table can be projected without exposing either array.
// Require every reference to select one column, so no row can escape or change.
export function projectedColumn(id: ts.Identifier) {
  const access = id.parent;
  const call = access.parent;
  if (
    !ts.isPropertyAccessExpression(access) ||
    access.expression !== id ||
    access.name.text !== 'map' ||
    access.questionDotToken ||
    !ts.isCallExpression(call) ||
    call.expression !== access ||
    call.questionDotToken ||
    call.arguments.length !== 1
  )
    return;
  const fn = call.arguments[0]!;
  if (!ts.isArrowFunction(fn) || fn.modifiers?.length || fn.parameters.length !== 1 || !ts.isIdentifier(fn.body))
    return;
  const param = fn.parameters[0]!;
  if (
    !ts.isArrayBindingPattern(param.name) ||
    param.initializer ||
    param.dotDotDotToken ||
    param.name.elements.length > 2
  )
    return;
  const body = fn.body;
  if (
    param.name.elements.some(
      (e) => ts.isBindingElement(e) && (!!e.initializer || !!e.dotDotDotToken || !ts.isIdentifier(e.name)),
    )
  )
    return;
  const column = param.name.elements.findIndex(
    (e) => ts.isBindingElement(e) && ts.isIdentifier(e.name) && e.name.text === body.text,
  );
  return column < 0 ? undefined : column;
}
export function projectedPairs(d: ts.VariableDeclaration) {
  const file = d.getSourceFile();
  const init = d.initializer;
  if (
    !init ||
    !ts.isArrayLiteralExpression(init) ||
    !init.elements.length ||
    init.elements.length > limit ||
    !ts.isIdentifier(d.name) ||
    !(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) ||
    ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export ||
    !ts.isExternalModule(file) ||
    usesEval(file)
  )
    return;
  const rows: ts.ArrayLiteralExpression[] = [];
  for (const row of init.elements) {
    if (!ts.isArrayLiteralExpression(row) || row.elements.length !== 2 || !row.elements.every(ts.isNumericLiteral))
      return;
    rows.push(row);
  }
  for (const id of namesOf(file).get(d.name.text) ?? []) {
    if (id === d.name || isLabel(id) || !bindingsOf(id).includes(d.name)) continue;
    if (projectedColumn(id) === undefined) return;
  }
  return rows;
}
