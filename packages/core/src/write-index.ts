import ts from 'typescript';
import { bindingOf, isGlobal } from './scopes.js';

export const wrapper = (
  node: ts.Node,
): node is ts.ParenthesizedExpression | ts.AssertionExpression | ts.SatisfiesExpression | ts.NonNullExpression =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node);

export function unwrap(givenNode: ts.Expression): ts.Expression {
  let node = givenNode;
  while (wrapper(node)) node = node.expression;
  return node;
}

export function literalKey(node: ts.Expression) {
  return ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) ? node.text : undefined;
}

/** The name of a member, or undefined for a key known only at run time. */
export function memberKey(name: ts.PropertyName) {
  return ts.isComputedPropertyName(name) ? literalKey(name.expression) : name.text;
}

export type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;
export const isAccess = (node: ts.Node): node is Access =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

/** The name of the member that an access reads, or undefined for a key known only at run time. */
export function accessKey(node: Access) {
  if (ts.isPropertyAccessExpression(node)) return node.name;
  const key = node.argumentExpression;
  return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key : undefined;
}

/** A known property name. Some checks can also resolve a computed expression by its type. */
export const keyOf = (node: Access, resolve?: (key: ts.Expression) => string | undefined) =>
  accessKey(node)?.text ??
  (ts.isElementAccessExpression(node) && resolve ? resolve(node.argumentExpression) : undefined);

/** The value that a constant such as `assign` in `const assign = Object.assign` names, or the node itself. */
export function constantValue(given: ts.Expression): ts.Expression {
  const node = unwrap(given);
  const name = ts.isIdentifier(node) ? bindingOf(node) : undefined;
  const constant = name && ts.isVariableDeclaration(name.parent) && isConstant(name.parent) && name.parent.initializer;
  return constant ? unwrap(constant) : node;
}

export const isConstant = (node: ts.Declaration) => !!(ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const);

/** The member of `Object` or `Reflect` that a node calls, also by the name of a constant that holds it. */
export function reflected(node: ts.Node) {
  if (!ts.isCallExpression(node)) return;
  return reflectedName(node.expression);
}

export function reflectedName(expression: ts.Expression) {
  const callee = constantValue(expression);
  const name = ts.isIdentifier(callee) ? bindingOf(callee) : undefined;
  if (name && ts.isBindingElement(name.parent) && isConstant(name.parent)) {
    // `const { assign } = Object`
    const { propertyName, dotDotDotToken, parent } = name.parent;
    const from = !dotDotDotToken && ts.isVariableDeclaration(parent.parent) && parent.parent.initializer;
    const key = propertyName ?? name;
    if (!from || !reflects(from)) return;
    return ts.isComputedPropertyName(key) ? constantKey(key.expression) : key.text;
  }
  if (!isAccess(callee) || !reflects(callee.expression)) return;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : constantKey(callee.argumentExpression);
}

/** The text of a key, also of one in a constant, as in `Object[key]` with `const key = 'assign'`. */
export function constantKey(key: ts.Expression): string | undefined {
  let node = constantValue(key);
  const seen = new Set<ts.Expression>();
  while (ts.isIdentifier(node) && !seen.has(node)) {
    seen.add(node);
    node = constantValue(node);
  }
  return literalKey(node);
}

/** A direct receiver. A check that relies on the built-in also needs the global binding. */
export function reflectionReceiver(node: ts.Expression): node is ts.Identifier {
  return ts.isIdentifier(node) && (node.text === 'Object' || node.text === 'Reflect');
}

/** Whether an expression is `Object` or `Reflect`, or one that another module may export. */
function reflects(expression: ts.Expression) {
  // A name counts by itself, as one of a local constant can be the built-in.
  const own = unwrap(expression);
  const given = reflectionReceiver(own) ? own : constantValue(own);
  const object = isAccess(given) ? accessKey(given) : given;
  return !!object && 'text' in object && ['Object', 'Reflect'].includes(object.text as string);
}

/** Any assignment, including one that computes the stored value, such as `+=`. */
export function modifies(node: ts.Node): node is ts.BinaryExpression {
  if (!ts.isBinaryExpression(node)) return false;
  const { kind } = node.operatorToken;
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

/** The expression a write targets, before expanding a pattern. Also works on synthesized statements. */
function classify(node: ts.Node) {
  if (modifies(node))
    return {
      kind: 'assignment' as const,
      target: node.left,
      value: storing.has(ts.tokenToString(node.operatorToken.kind)!) ? node.right : undefined,
    };
  if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
  )
    return { kind: 'update' as const, target: node.operand };
  if (ts.isDeleteExpression(node)) return { kind: 'delete' as const, target: node.expression };
  if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer))
    return { kind: 'loop' as const, target: node.initializer };
}

// An array or object literal on the left of an assignment or of `for ... of`, or what it assigns, as `n` in `({ n } = q)`.
export function isPattern(node: ts.Node): boolean {
  const write = writeAt(node);
  return (
    write?.kind === 'loop' ||
    (write?.kind === 'assignment' &&
      ts.isBinaryExpression(write.target.parent) &&
      write.target.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)
  );
}

// Other assignment operators store a number or a string.
export const storing: ReadonlySet<string> = new Set(['=', '??=', '||=', '&&=']);

const addingArrays = ['push', 'unshift', 'splice', 'fill'];
export const arrayWrites = new Set([...addingArrays, 'pop', 'shift', 'sort', 'reverse', 'copyWithin']);
const keyed = new Set(['set', 'getOrInsert', 'getOrInsertComputed']);
export const collectionWrites = new Set([...keyed, 'add', 'delete', 'clear']);
export const mutators = new Set([...arrayWrites, ...collectionWrites]);
export const reflectedWrites = new Set(['assign', 'defineProperties', 'defineProperty', 'deleteProperty', 'set']);
const changers = new Set([...addingArrays, ...keyed, 'add']);

/** Values of an explicit list, including a list saved in a local constant. */
function elements(expression: ts.Expression) {
  let list = unwrap(expression);
  const seen = new Set<ts.Expression>();
  while (ts.isIdentifier(list) && !seen.has(list)) {
    seen.add(list);
    list = constantValue(list);
  }
  if (ts.isArrayLiteralExpression(list)) return list.elements;
  if (!ts.isCallExpression(list)) return;
  const method = unwrap(list.expression);
  if (!isAccess(method) || accessKey(method)?.text !== 'of') return;
  const owner = unwrap(method.expression);
  if (ts.isIdentifier(owner) && owner.text === 'Array' && isGlobal(owner)) return list.arguments;
}

/** A list can spread the same list twice. Preserve the first two positions for keys and
 * splice offsets, then visit each spread only once to avoid exponential expansion. */
function expanded(args: readonly ts.Expression[]) {
  const result: ts.Expression[] = [];
  const visited = new Map<readonly ts.Expression[], number>();
  function visit(list: readonly ts.Expression[]) {
    const position = Math.min(result.length, 2);
    if (visited.get(list) === position) return;
    visited.set(list, position);
    for (const arg of list) {
      const nested = ts.isSpreadElement(arg) && elements(arg.expression);
      if (nested) visit(nested);
      else result.push(arg);
    }
  }
  visit(args);
  return result;
}

export function storedElements(expression: ts.Expression) {
  const list = elements(expression);
  return list && expanded(list);
}

/** Resolve explicit receivers and literal argument lists before classifying the method. */
function invocation(call: ts.CallExpression) {
  let method = unwrap(call.expression);
  let receiver: ts.Expression | undefined;
  let args: readonly ts.Expression[] = call.arguments;
  const key = isAccess(method) && accessKey(method)?.text;
  let via: 'direct' | 'call' | 'apply' | 'Reflect.apply' = 'direct';
  const reflection = reflectedName(method);
  if (key === 'call' || key === 'apply' || reflection === 'apply') {
    via = reflection === 'apply' ? 'Reflect.apply' : key === 'call' ? 'call' : 'apply';
    const fn = via === 'Reflect.apply' ? args[0] : isAccess(method) && method.expression;
    if (!fn) return;
    method = unwrap(fn);
    const at = via === 'Reflect.apply' ? 1 : 0;
    receiver = args.at(at);
    const given = args.at(at + 1);
    args = via === 'call' ? args.slice(1) : ((given && elements(given)) ?? []);
  } else if (isAccess(method)) receiver = method.expression;
  return { receiver, method, args, via, reflection: via === 'direct' ? reflection : reflectedName(method) };
}

function mutation(invocationInfo: NonNullable<ReturnType<typeof invocation>>) {
  const { receiver, via, args } = invocationInfo;
  const method = via === 'direct' ? invocationInfo.method : constantValue(invocationInfo.method);
  if (!receiver || !isAccess(method)) return;
  const name = accessKey(method)?.text;
  if (!name || !mutators.has(name) || (name === 'set' && invocationInfo.reflection === 'set')) return;
  const given = expanded(args);
  const start = name === 'splice' ? 2 : keyed.has(name) ? 1 : 0;
  const single = name === 'fill' || keyed.has(name) || name === 'add';
  let values = changers.has(name) ? given.slice(start, single ? start + 1 : undefined) : [];
  // A computed insertion stores the result of calling the second argument with the key.
  if (name === 'getOrInsertComputed') {
    const argument = values.at(0);
    const callback = argument && constantValue(argument);
    const body =
      callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) ? callback.body : undefined;
    const result =
      body && ts.isBlock(body)
        ? body.statements.length === 1 && ts.isReturnStatement(body.statements[0]!) && body.statements[0]!.expression
        : body;
    values = result ? [result] : [];
  }
  return {
    receiver,
    method,
    name,
    via,
    values,
    unknownResult: name === 'getOrInsertComputed' && !values.length,
    key: keyed.has(name) ? given[0] : undefined,
  };
}

type Via = 'direct' | 'call' | 'apply' | 'Reflect.apply' | 'alias';
type Mutation = NonNullable<ReturnType<typeof mutation>>;
interface Write {
  kind: 'assignment' | 'pattern' | 'update' | 'loop' | 'delete' | 'container' | 'reflection' | 'definition';
  node: ts.Node;
  object?: ts.Expression | ts.ClassLikeDeclaration;
  key?: string;
  keyExpression?: ts.Expression;
  value?: ts.Expression;
  via?: Via;
  method?: string;
  values?: readonly ts.Expression[];
}

type Operation = NonNullable<ReturnType<typeof classify>> & {
  /** Each leaf of a pattern, once. Keys and default expressions are reads. */
  leaves: ts.Expression[];
};
interface Index {
  /** The operation as it appears in the syntax tree and each target nested inside it. */
  operations: Map<ts.Node, Operation>;
  targets: Map<ts.Node, Operation>;
  list: Write[];
  /** Bare field references can carry a type comment without writing anything. */
  mentions: ts.Expression[];
  calls: Map<ts.CallExpression, Mutation>;
  reflections: Map<ts.CallExpression, { name: string; args: readonly ts.Expression[] }>;
  receivers: Map<ts.Node, ts.CallExpression>;
}

const indexes = new WeakMap<ts.SourceFile, Index>();

/** An index of syntactic writes. The different passes still decide which objects may alias. */
export function writesOf(file: ts.SourceFile): Index {
  const cached = indexes.get(file);
  if (cached) return cached;
  const index: Index = {
    operations: new Map(),
    targets: new Map(),
    list: [],
    mentions: [],
    calls: new Map(),
    reflections: new Map(),
    receivers: new Map(),
  };
  const add = (write: Write) => index.list.push(write);
  function target(node: ts.Expression, operation: Operation, kind: Write['kind'] = operation.kind): void {
    index.targets.set(node, operation);
    if (wrapper(node)) return target(node.expression, operation, kind);
    const value = kind === 'pattern' ? undefined : operation.value;
    const part = (item: ts.Expression) => target(item, operation, 'pattern');
    if (ts.isArrayLiteralExpression(node)) {
      for (const item of node.elements) part(item);
    } else if (ts.isObjectLiteralExpression(node)) {
      for (const member of node.properties) {
        index.targets.set(member, operation);
        if (ts.isPropertyAssignment(member)) part(member.initializer);
        if (ts.isShorthandPropertyAssignment(member)) part(member.name);
        if (ts.isSpreadAssignment(member)) part(member.expression);
      }
    } else if (ts.isSpreadElement(node)) part(node.expression);
    else if (ts.isBinaryExpression(node)) part(node.left);
    else if (isAccess(node)) {
      operation.leaves.push(node);
      add({
        kind,
        node,
        object: node.expression,
        key: accessKey(node)?.text,
        keyExpression: ts.isElementAccessExpression(node) ? node.argumentExpression : undefined,
        value,
      });
    } else if (ts.isIdentifier(node)) {
      operation.leaves.push(node);
      add({ kind, node, value });
    }
  }
  function call(node: ts.CallExpression) {
    const use = invocation(node);
    if (!use) return;
    const change = mutation(use);
    if (change) {
      const { receiver, name, values, via, key } = change;
      index.calls.set(node, change);
      index.receivers.set(receiver, node);
      add({
        kind: 'container',
        node,
        object: receiver,
        via,
        method: name,
        values,
        keyExpression: key,
        value: values.length === 1 ? values[0] : undefined,
      });
      return;
    }
    const name = use.reflection;
    if (!name) return;
    index.reflections.set(node, { name, args: use.args });
    const [object, key, value, receiver] = use.args as readonly (ts.Expression | undefined)[];
    if (!object) return;
    const via = use.via === 'direct' && ts.isIdentifier(use.method) ? 'alias' : use.via;
    const base: Write = { kind: 'reflection' as const, node, object, via, method: name };
    if (name === 'assign' || name === 'defineProperties') {
      for (const list of use.args.slice(1)) {
        if (!ts.isObjectLiteralExpression(list)) {
          add(base);
          continue;
        }
        for (const p of list.properties) {
          const raw = ts.isPropertyAssignment(p)
            ? p.initializer
            : ts.isShorthandPropertyAssignment(p)
              ? p.name
              : undefined;
          add({
            ...base,
            node: p,
            key: p.name && memberKey(p.name),
            keyExpression: p.name && ts.isComputedPropertyName(p.name) ? p.name.expression : undefined,
            value: name === 'assign' ? raw : descriptorValue(raw),
          });
        }
      }
    } else if (name === 'set' || name === 'deleteProperty' || name === 'defineProperty') {
      add({
        ...base,
        object: name === 'set' ? (receiver ?? object) : object,
        key: key && constantKey(key),
        keyExpression: key,
        value: name === 'defineProperty' ? descriptorValue(value) : name === 'set' ? value : undefined,
      });
    }
  }
  function visit(node: ts.Node): void {
    const operation = classify(node);
    if (operation) {
      const write: Operation = { ...operation, leaves: [] };
      index.operations.set(node, write);
      // A default in a pattern already belongs to the enclosing assignment.
      if (!index.targets.has(node)) target(write.target, write);
    }
    if (ts.isPropertyDeclaration(node))
      add({ kind: 'definition', node, object: node.parent, key: memberKey(node.name), value: node.initializer });
    if (ts.isParameterPropertyDeclaration(node, node.parent))
      add({ kind: 'definition', node, object: node.parent.parent, key: node.name.getText() });
    if (ts.isExpressionStatement(node) && isAccess(unwrap(node.expression))) index.mentions.push(node.expression);
    if (ts.isCallExpression(node)) call(node);
    ts.forEachChild(node, visit);
  }
  visit(file);
  indexes.set(file, index);
  return index;
}

/** The operation at this node, before expanding patterns. Synthesized operations can lack a source file. */
export function directWrite(node: ts.Node) {
  return node.pos < 0 || !node.parent ? classify(node) : writesOf(node.getSourceFile()).operations.get(node);
}

/** Whether a name or access is targeted, including through a wrapper or a nested pattern. */
export function writeAt(node: ts.Node) {
  return node.pos < 0 || !node.parent ? undefined : writesOf(node.getSourceFile()).targets.get(node);
}

export function containerWrite(call: ts.CallExpression) {
  const write = writesOf(call.getSourceFile()).calls.get(call);
  return write && changers.has(write.name) ? write : undefined;
}

/** The expression can also be an explicit receiver argument. */
export function insertionAt(node: ts.Node) {
  const call = writesOf(node.getSourceFile()).receivers.get(node);
  return call && containerWrite(call);
}

export function descriptorValue(descriptor?: ts.Expression): ts.Expression | undefined {
  if (!descriptor || !ts.isObjectLiteralExpression(descriptor)) return;
  const value = descriptor.properties.find((p) => p.name && memberKey(p.name) === 'value');
  if (!value) return;
  return ts.isPropertyAssignment(value)
    ? value.initializer
    : ts.isShorthandPropertyAssignment(value)
      ? value.name
      : undefined;
}
