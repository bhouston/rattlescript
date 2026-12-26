import ts from 'typescript';
import { readParts, trustedBody } from './contract-expression.js';
import { hasDate, nilOf } from './declared-sorts.js';
import { implementation, resolveSymbol } from './module-scope.js';
import { pureParameters } from './module-writes.js';
import { namesOf } from './scopes.js';
import { topLevel } from './untrusted.js';

/** The names that code reads from an object by a literal key, and those that it reads from the value of each. */
export interface Keys extends Map<string, Keys> {}

/** The literal key of `p.x` or `p['x']`. */
export function literalKey(node: ts.AccessExpression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
}

/** The binding that a name reads, also in the shorthand `{ name }`. */
export const valueSymbol = (node: ts.Identifier, checker: ts.TypeChecker) =>
  ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : checker.getSymbolAtLocation(node);

/** The function of the project that a call runs. */
function called({ expression }: ts.CallExpression, checker: ts.TypeChecker) {
  const declaration = resolveSymbol(
    ts.isPropertyAccessExpression(expression) ? expression.name : expression,
    checker,
  )?.valueDeclaration;
  const node = declaration && (implementation(declaration) ?? declaration);
  if (node && ts.isFunctionDeclaration(node)) return node;
  const value = node && ts.isVariableDeclaration(node) ? node.initializer : undefined;
  return value && ts.isArrowFunction(value) ? value : undefined;
}

const isCallable = (type: ts.Type) => {
  const types = type.isUnion() ? type.types : [type];
  const values = types.filter((t) => !(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)));
  return !!values.length && values.every((t) => t.flags & ts.TypeFlags.Object && t.getCallSignatures().length);
};

/** Whether an expression is a parameter that is a function, or a property of a parameter that is one, as `options?.in`. */
export function functionGiven(node: ts.Expression, checker: ts.TypeChecker): boolean {
  let root = node;
  while (ts.isPropertyAccessExpression(root)) root = root.expression;
  const symbol = ts.isIdentifier(root) && valueSymbol(root, checker);
  return !!symbol && !!symbol.valueDeclaration && ts.isParameter(symbol.valueDeclaration)
    ? isCallable(checker.getTypeAtLocation(node))
    : false;
}

const without = new WeakMap<ts.ParameterDeclaration, boolean>();
/** The parameters that the first question has led to so far, while it is open. */
let visited: ts.ParameterDeclaration[] | undefined;
/**
 * Whether a parameter has no input, because no check reads it. It can be undefined. In a trusted function it is a
 * function or an object that the contract does not mention. Any other function can only pass it on as such an argument.
 */
export function unreadParameter(param: ts.ParameterDeclaration, checker: ts.TypeChecker): boolean {
  const known = without.get(param);
  if (known !== undefined) return known;
  const first = !visited;
  visited ??= [];
  visited.push(param);
  // Functions that pass it to each other in a cycle do not read it.
  without.set(param, true);
  let found = false;
  try {
    found = isUnread(param, checker);
  } finally {
    // One parameter that is read makes each one false that led to it, up to the first. So if the first is true, all are.
    // If not, an answer can rest on the assumption above.
    if (first && !found) for (const p of visited) if (without.get(p)) without.delete(p);
    if (first) visited = undefined;
    without.set(param, found);
  }
  return found;
}

function isUnread(param: ts.ParameterDeclaration, checker: ts.TypeChecker): boolean {
  const { name, parent } = param;
  const type = checker.getTypeAtLocation(param);
  const trusted = !!trustedBody(topLevel(parent));
  const object = (t: ts.Type) =>
    !!(t.flags & ts.TypeFlags.Object) && !hasDate(t) && !checker.isArrayType(t) && !checker.isTupleType(t);
  const value = checker.getNonNullableType(type);
  const uses = (part: ts.Node): boolean =>
    ts.isIdentifier(part) && part !== name && valueSymbol(part, checker) === valueSymbol(name as ts.Identifier, checker)
      ? !passedOn(part, checker)
      : !!ts.forEachChild(part, uses);
  return (
    ts.isIdentifier(name) &&
    !param.initializer &&
    !param.dotDotDotToken &&
    (checker.isOptionalParameter(param) || nilOf(type).undefined) &&
    (isCallable(type) || (trusted && (value.isUnion() ? value.types : [value]).every(object))) &&
    !pureParameters(parent).includes(name.text) &&
    !readParts(parent as ts.FunctionLikeDeclaration).some(uses)
  );
}

/** Whether an expression is only an argument for a parameter that no check reads. */
function passedOn(node: ts.Expression, checker: ts.TypeChecker): boolean {
  const { parent } = node;
  if (!ts.isCallExpression(parent) || !functionGiven(node, checker)) return false;
  const taken = called(parent, checker)?.parameters[parent.arguments.indexOf(node)];
  return !!taken && unreadParameter(taken, checker);
}

/**
 * The keys that a function reads from a parameter, also in its contracts, by other names and in the functions that it
 * passes the object to. A read that this leaves out is an error, because it has no input.
 */
export function readKeys(parameter: ts.BindingName, checker: ts.TypeChecker): Keys {
  // Functions can call each other in a cycle. The keys of each name grow until a pass adds none.
  const known = new Map<ts.Symbol, Keys>();
  let seen = new Set<ts.Symbol>();
  let grown: boolean;
  // A recursive type has keys without end, and no shape.
  let left = 10_000;
  const add = (into: Keys, from: Keys, depth = 0): boolean => {
    let added = false;
    if (depth > 50) return added;
    for (const [key, inner] of from) {
      if (!into.has(key)) {
        if (--left < 0) return added;
        into.set(key, new Map());
        added = true;
      }
      if (add(into.get(key)!, inner, depth + 1)) added = true;
    }
    return added;
  };
  const ofName = (name: ts.BindingName): Keys => {
    if (ts.isIdentifier(name)) {
      const symbol = checker.getSymbolAtLocation(name)!;
      const keys: Keys = known.get(symbol) ?? new Map();
      known.set(symbol, keys);
      if (seen.has(symbol)) return keys;
      seen.add(symbol);
      for (const use of namesOf(name.getSourceFile()).get(name.text) ?? [])
        if (use !== name && valueSymbol(use, checker) === symbol && add(keys, ofValue(use))) grown = true;
      return keys;
    }
    const keys: Keys = new Map();
    if (ts.isObjectBindingPattern(name))
      for (const { propertyName, name: inner } of name.elements) {
        const key = propertyName ?? inner;
        if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) add(keys, new Map([[key.text, ofName(inner)]]));
      }
    return keys;
  };
  /** What the code around an expression reads from its value. */
  const ofValue = (node: ts.Expression): Keys => {
    const { parent } = node;
    if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent)) return ofValue(parent);
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) {
      if (passedOn(parent, checker)) return new Map();
      const key = literalKey(parent);
      return new Map(key === undefined ? [] : [[key, ofValue(parent)]]);
    }
    if (ts.isVariableDeclaration(parent) && parent.initializer === node) return ofName(parent.name);
    if ((ts.isPropertyAssignment(parent) && parent.initializer === node) || ts.isShorthandPropertyAssignment(parent))
      return (ts.isIdentifier(parent.name) && ofValue(parent.parent).get(parent.name.text)) || new Map();
    const target = ts.isCallExpression(parent) ? called(parent, checker) : undefined;
    const taken = target?.parameters[(parent as ts.CallExpression).arguments.indexOf(node)];
    return taken ? ofName(taken.name) : new Map();
  };
  do {
    grown = false;
    seen = new Set();
    ofName(parameter);
  } while (grown && left > 0);
  return ofName(parameter);
}
