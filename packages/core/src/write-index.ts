import ts from 'typescript';
import { isGlobal } from './scopes.js';
import {
  accessKey,
  constantKey,
  constantValue,
  directWrite,
  isAccess,
  isPattern,
  memberKey,
  reflectedName,
  unwrap,
} from './module-writes.js';

const addingArrays = ['push', 'unshift', 'splice', 'fill'];
export const arrayWrites = new Set([...addingArrays, 'pop', 'shift', 'sort', 'reverse', 'copyWithin']);
export const mutators = new Set([...arrayWrites, 'set', 'add', 'delete', 'clear']);
const changers = new Set([...addingArrays, 'set', 'add']);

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
  const start = name === 'splice' ? 2 : name === 'set' ? 1 : 0;
  const single = name === 'fill' || name === 'set' || name === 'add';
  return {
    receiver,
    name,
    via,
    values: changers.has(name) ? given.slice(start, single ? start + 1 : undefined) : [],
    key: name === 'set' ? given[0] : undefined,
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

interface Index {
  list: Write[];
  /** Bare field references can carry a type comment without writing anything. */
  mentions: ts.Expression[];
  calls: Map<ts.CallExpression, Mutation>;
  receivers: Map<ts.Node, Mutation>;
}

const indexes = new WeakMap<ts.SourceFile, Index>();

/** An index of syntactic writes. The different passes still decide which objects may alias. */
export function writesOf(file: ts.SourceFile): Index {
  const cached = indexes.get(file);
  if (cached) return cached;
  const index: Index = { list: [], mentions: [], calls: new Map(), receivers: new Map() };
  const add = (write: Write) => index.list.push(write);
  function target(given: ts.Expression, kind: Write['kind'], value?: ts.Expression) {
    const node = unwrap(given);
    if (ts.isArrayLiteralExpression(node)) {
      for (const item of node.elements) target(item, 'pattern');
    } else if (ts.isObjectLiteralExpression(node)) {
      for (const member of node.properties) {
        if (ts.isPropertyAssignment(member)) target(member.initializer, 'pattern');
        if (ts.isShorthandPropertyAssignment(member)) target(member.name, 'pattern');
        if (ts.isSpreadAssignment(member)) target(member.expression, 'pattern');
      }
    } else if (ts.isSpreadElement(node)) target(node.expression, 'pattern');
    else if (ts.isBinaryExpression(node)) target(node.left, 'pattern');
    else if (isAccess(node))
      add({
        kind,
        node,
        object: node.expression,
        key: accessKey(node)?.text,
        keyExpression: ts.isElementAccessExpression(node) ? node.argumentExpression : undefined,
        value,
      });
    else if (ts.isIdentifier(node)) add({ kind, node, value });
  }
  function call(node: ts.CallExpression) {
    const use = invocation(node);
    if (!use) return;
    const change = mutation(use);
    if (change) {
      const { receiver, name, values, via, key } = change;
      index.calls.set(node, change);
      index.receivers.set(receiver, change);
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
    const write = directWrite(node);
    if (write && !isPattern(node)) target(write.target, write.kind, write.value);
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

export function containerWrite(call: ts.CallExpression) {
  const write = writesOf(call.getSourceFile()).calls.get(call);
  return write && changers.has(write.name) ? write : undefined;
}

/** The expression can also be an explicit receiver argument. */
export function insertionAt(node: ts.Node) {
  const write = writesOf(node.getSourceFile()).receivers.get(node);
  return write && changers.has(write.name) ? write : undefined;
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
