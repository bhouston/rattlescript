import ts from 'typescript';
import { readParts, trustedBody } from './contract-expression.js';
import { hasDate, nilOf } from './declared-sorts.js';
import { platformFile } from './library.js';
import { implementation, resolveSymbol } from './module-scope.js';
import { pureParameters } from './module-writes.js';
import { hasNoGetter } from './property-origin.js';
import { namesOf } from './scopes.js';
import { topLevel } from './untrusted.js';

/**
 * The names that code reads from an object by a literal key, and those that it reads from the value of each. `*` stands
 * for the values of all the keys, which `Object.values(o)`, `Object.entries(o)` and `o[key]` read.
 */
export interface Keys extends Map<string, Keys> {}
export const allValues = '*';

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

const parts = (type: ts.Type, checker: ts.TypeChecker) => {
  const value = checker.getNonNullableType(type);
  return value.isUnion() ? value.types : [value];
};
const builtIn = (type: ts.Type) => type.symbol?.declarations?.some((d) => platformFile(d.getSourceFile()));
/** Whether a type is that of a function. JSDoc often says only `Function`. */
export const isCallable = (type: ts.Type) =>
  !!(type.flags & ts.TypeFlags.Object) &&
  (type.getCallSignatures().length > 0 || (type.symbol?.name === 'Function' && !!builtIn(type)));

const wrapped = (node: ts.Node): node is ts.ParenthesizedExpression | ts.AssertionExpression | ts.NonNullExpression =>
  ts.isParenthesizedExpression(node) ||
  ts.isAssertionExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node);

const chooses = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) &&
  [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.QuestionQuestionToken].includes(
    node.operatorToken.kind,
  );

/**
 * The values that an argument can hand over: itself, or what its choices, assertions and object literals hold, as in
 * `{ in: options?.in || date }`. Undefined if an object literal has another member, such as a spread or a method.
 */
export function handedOver(node: ts.Expression): ts.Expression[] | undefined {
  if (wrapped(node)) return handedOver(node.expression);
  const held = chooses(node)
    ? [node.left, node.right]
    : ts.isConditionalExpression(node)
      ? [node.condition, node.whenTrue, node.whenFalse]
      : ts.isObjectLiteralExpression(node)
        ? node.properties.map((p) =>
            ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text !== '__proto__'
              ? p.initializer
              : ts.isShorthandPropertyAssignment(p)
                ? p.name
                : undefined,
          )
        : undefined;
  if (!held) return [node];
  const found = held.map((part) => part && handedOver(part));
  return found.every((f) => !!f) ? found.flat() : undefined;
}

/**
 * The locals in an argument that only picks among existing values, as `options?.in || date` does, or puts them in a new
 * object. Undefined for any other code. The parameters of the caller are left out, because they can have no input.
 */
export function pickedLocals(node: ts.Expression, checker: ts.TypeChecker): ts.Identifier[] | undefined {
  const keyword = [ts.SyntaxKind.NullKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword];
  const others = handedOver(node)?.filter(
    (part) => !ts.isLiteralExpression(part) && !keyword.includes(part.kind) && !parameterOf(part, checker),
  );
  const plain = (part: ts.Expression): part is ts.Identifier =>
    ts.isIdentifier(part) && !ts.isShorthandPropertyAssignment(part.parent);
  return others?.every(plain) ? others : undefined;
}

/** Whether a key can be missing although its type does not say so, because an index signature gives it. */
const canBeMissing = ({ expression, name }: ts.PropertyAccessExpression, checker: ts.TypeChecker) =>
  parts(checker.getTypeAtLocation(expression), checker).some((type) => !checker.getPropertyOfType(type, name.text));

/** Whether an expression is a parameter, or a field of one that reading cannot fail for, as `options?.in`. */
function parameterOf(node: ts.Expression, checker: ts.TypeChecker): boolean {
  let root = node;
  while (ts.isPropertyAccessExpression(root)) {
    const { expression, name, questionDotToken } = root;
    const property = checker.getSymbolAtLocation(name);
    if (property && !hasNoGetter(property, checker)) return false;
    const nil = nilOf(checker.getTypeAtLocation(expression));
    const missing = ts.isPropertyAccessExpression(expression) && canBeMissing(expression, checker);
    if (!questionDotToken && (nil.undefined || nil.null || missing)) return false;
    root = expression;
  }
  const symbol = ts.isIdentifier(root) && valueSymbol(root, checker);
  return !!symbol && !!symbol.valueDeclaration && ts.isParameter(symbol.valueDeclaration);
}

const without = new WeakMap<ts.ParameterDeclaration, boolean>();
/** The parameters that the first question has led to so far, while it is open. */
let visited: ts.ParameterDeclaration[] | undefined;
/**
 * Whether a parameter has no input, because no check reads it. In a trusted function, the contract does not mention it,
 * and it can be a function, an object or any value. Any other function can only pass it on as such an argument.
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
  // An object that must be passed has an input for each field, so that a call proves a type such as uint8.
  const data = (t: ts.Type, depth = 0): boolean =>
    depth > 5 ||
    (builtIn(t) && t.symbol.name !== 'Object') ||
    checker.getPropertiesOfType(t).every((p) => {
      const readonly = p.declarations?.every((d) => ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Readonly);
      const inner = parts(checker.getTypeOfSymbol(p), checker);
      return !!readonly && !inner.some(isCallable) && inner.filter(object).every((i) => data(i, depth + 1));
    });
  const members = parts(type, checker);
  const absent = checker.isOptionalParameter(param) || nilOf(type).undefined;
  const unused =
    !!(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) ||
    (members.every(object) && (absent || !members.every((t) => data(t))));
  const uses = (part: ts.Node): boolean =>
    ts.isIdentifier(part) && part !== name && valueSymbol(part, checker) === valueSymbol(name as ts.Identifier, checker)
      ? !passedOn(part, checker)
      : !!ts.forEachChild(part, uses);
  return (
    ts.isIdentifier(name) &&
    !param.initializer &&
    !param.dotDotDotToken &&
    (members.some(isCallable) || (trusted && unused)) &&
    !pureParameters(parent).includes(name.text) &&
    !readParts(parent as ts.FunctionLikeDeclaration).some(uses)
  );
}

/** Whether an expression is only part of an argument for a parameter that no check reads. */
function passedOn(node: ts.Expression, checker: ts.TypeChecker): boolean {
  let argument: ts.Node = node;
  while (
    wrapped(argument.parent) ||
    chooses(argument.parent) ||
    ts.isConditionalExpression(argument.parent) ||
    ts.isObjectLiteralExpression(argument.parent) ||
    ts.isPropertyAssignment(argument.parent) ||
    ts.isShorthandPropertyAssignment(argument.parent)
  )
    argument = argument.parent;
  const call = argument.parent;
  if (!ts.isCallExpression(call)) return false;
  const taken = called(call, checker)?.parameters[call.arguments.indexOf(argument as ts.Expression)];
  return !!taken && !!pickedLocals(argument as ts.Expression, checker) && unreadParameter(taken, checker);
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
  /** Whether the keys hold the values of all the keys of an object, or of an object in it. */
  const readsAll = (keys: Keys, depth = 0): boolean =>
    keys.has(allValues) || (depth < 50 && [...keys.values()].some((inner) => readsAll(inner, depth + 1)));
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
    else if (name.elements.some((element) => ts.isBindingElement(element) && readsAll(ofName(element.name))))
      keys.set(allValues, new Map());
    return keys;
  };
  /** What the code around an expression reads from its value. */
  const ofValue = (node: ts.Expression): Keys => {
    const { parent } = node;
    if (passedOn(node, checker)) return new Map();
    // An object is never the value of `o && x`.
    const and = chooses(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
    if (wrapped(parent) || (chooses(parent) && !(and && parent.left === node))) return ofValue(parent);
    if (ts.isConditionalExpression(parent) && parent.condition !== node) return ofValue(parent);
    // An element of an array is no key of it. A read of all the values of an element counts for the array, so that
    // no call passes an array of objects of another type.
    const ofElement = (keys: Keys): Keys | undefined =>
      readsAll(keys) ? new Map([[allValues, new Map()]]) : undefined;
    if (ts.isForOfStatement(parent) && parent.expression === node && ts.isVariableDeclarationList(parent.initializer)) {
      const element = parent.initializer.declarations[0];
      return (element && ofElement(ofName(element.name))) ?? new Map();
    }
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) {
      if (passedOn(parent, checker)) return new Map();
      const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
      // An array has no index signature for strings.
      const dictionary = type.getStringIndexType();
      const all = !dictionary && ts.isElementAccessExpression(parent) && ofElement(ofValue(parent));
      if (all) return all;
      const key = literalKey(parent);
      if (key !== undefined) return new Map([[key, ofValue(parent)]]);
      return new Map(dictionary ? [[allValues, new Map()]] : []);
    }
    // The names decide, not the text: `Object./* all */ values(o)` has a comment in its text.
    const method = ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression) && parent.expression;
    if (method && method.expression.getText() === 'Object' && ['values', 'entries'].includes(method.name.text))
      return new Map([[allValues, new Map()]]);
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
