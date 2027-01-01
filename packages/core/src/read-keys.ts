import ts from 'typescript';
import { marker, readParts, trustedBody } from './contract-expression.js';
import { hasDate, nilOf } from './declared-sorts.js';
import { isFunctionValue } from './inner-functions.js';
import { platformFile } from './library.js';
import { implementation, resolveSymbol, valueSymbol } from './module-scope.js';
import { pureParameters } from './module-writes.js';
import { hasNoGetter } from './property-origin.js';
import { freshSchemaObject } from './schema-providers.js';
import { namesOf } from './scopes.js';
import { returnType } from './signature-types.js';
import { topLevel } from './untrusted.js';

/** The names that code reads from an object by a literal key, and those that it reads from the value of each. */
export interface Keys extends Map<string, Keys> {}

const isAccess = (node: ts.Node): node is ts.AccessExpression =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

/** The literal key of `p.x` or `p['x']`. */
export function literalKey(node: ts.AccessExpression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
}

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
 * The locals and function literals in an argument that only picks among existing values, as `options?.in || date` does,
 * or puts them in a new object. Undefined for any other code. The parameters of the caller are left out, because they
 * can have no input.
 */
export function pickedLocals(
  node: ts.Expression,
  checker: ts.TypeChecker,
): (ts.Identifier | ts.ArrowFunction | ts.FunctionExpression)[] | undefined {
  const keyword = [ts.SyntaxKind.NullKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword];
  const others = handedOver(node)?.filter(
    (part) => !ts.isLiteralExpression(part) && !keyword.includes(part.kind) && !parameterOf(part, checker),
  );
  const plain = (part: ts.Expression): part is ts.Identifier | ts.ArrowFunction | ts.FunctionExpression =>
    isFunctionValue(part) || (ts.isIdentifier(part) && !ts.isShorthandPropertyAssignment(part.parent));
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

export function unreadInstance(param: ts.ParameterDeclaration, checker: ts.TypeChecker): boolean {
  const type = checker.getTypeAtLocation(param);
  return (
    parts(type, checker).every((t) => !!(t.flags & ts.TypeFlags.Object) && !isCallable(t)) &&
    unreadParameter(param, checker)
  );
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

/** A dictionary in a union needs no shape when the only observation is a nullish test. */
export function dictionaryPresence(param: ts.ParameterDeclaration, checker: ts.TypeChecker) {
  if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken) return false;
  const type = checker.getTypeAtLocation(param);
  if (
    !type.isUnion() ||
    // A single nullable record already carries a presence input. Its callers
    // still have to prove that evaluating the argument is safe.
    type.types.filter((t) => !(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined))).length < 2 ||
    // Strings and arrays have a numeric index too. Keep their scalar or array
    // representation, including the runtime guards for checked exports.
    !type.types.some(
      (t) =>
        t.flags & ts.TypeFlags.Object &&
        !t.getProperties().length &&
        !t.getCallSignatures().length &&
        !t.getConstructSignatures().length &&
        (t.getStringIndexType() ?? t.getNumberIndexType()),
    )
  )
    return false;
  const symbol = valueSymbol(param.name, checker);
  let tested = false;
  const accepts = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node) && node !== param.name && valueSymbol(node, checker) === symbol) {
      const { parent } = node;
      if (!ts.isBinaryExpression(parent) || !/^[!=]==?$/.test(parent.operatorToken.getText())) return false;
      const other = parent.left === node ? parent.right : parent.left;
      tested = true;
      return (
        other.kind === ts.SyntaxKind.NullKeyword || !!(checker.getTypeAtLocation(other).flags & ts.TypeFlags.Undefined)
      );
    }
    return !ts.forEachChild(node, (child) => !accepts(child));
  };
  return accepts(param.parent) && tested;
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
  // An instance passed by name needs no model of its fields, including built-in getters.
  const instance = members.every(
    (t) =>
      object(t) &&
      ((!!t.getSymbol() && !!(t.symbol.flags & ts.SymbolFlags.Class)) ||
        (builtIn(t) && !['Map', 'ReadonlyMap', 'Set', 'ReadonlySet', 'Promise'].includes(t.symbol.name))),
  );
  // A class value has construct signatures on its static side. No instance is created by passing it.
  const classValue =
    instance &&
    members.every((t) => !!(t.symbol.flags & ts.SymbolFlags.Class) && t.getConstructSignatures().length > 0);
  const optionalInstance =
    absent &&
    instance &&
    members.every(
      (t) =>
        t.symbol.declarations?.some(ts.isInterfaceDeclaration) && t.symbol.declarations.some(ts.isClassDeclaration),
    );
  let forwarded = false;
  const callable = members.some(isCallable);
  // Reading the name of a function declaration in the same module cannot run code or precede initialization.
  const initial =
    param.initializer &&
    ts.isIdentifier(param.initializer) &&
    checker.getSymbolAtLocation(param.initializer)?.valueDeclaration;
  const unusedFunction =
    callable &&
    initial &&
    ts.isFunctionDeclaration(initial) &&
    initial.body &&
    ts.isSourceFile(initial.parent) &&
    initial.getSourceFile() === param.getSourceFile();
  const uses = (part: ts.Node): boolean => {
    if (
      ts.isIdentifier(part) &&
      part !== name &&
      valueSymbol(part, checker) === valueSymbol(name as ts.Identifier, checker)
    ) {
      if (!passedOn(part, checker)) return true;
      forwarded = true;
      return false;
    }
    return !!ts.forEachChild(part, uses);
  };
  return (
    ts.isIdentifier(name) &&
    (!param.initializer || !!unusedFunction) &&
    !param.dotDotDotToken &&
    (callable || (trusted && unused) || instance) &&
    !pureParameters(parent).includes(name.text) &&
    !readParts(parent as ts.FunctionLikeDeclaration).some(uses) &&
    (trusted || forwarded || callable || optionalInstance || classValue)
  );
}

/** Whether a function can give an element of an array, as in `return xs[i]`, whose identity a caller can ask for. */
export function givesElement(
  node: ts.SignatureDeclaration,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  const isElement = (value: ts.Expression): boolean => {
    if (wrapped(value) || ts.isPropertyAccessExpression(value)) return isElement(value.expression);
    if (chooses(value)) return isElement(value.left) || isElement(value.right);
    if (ts.isConditionalExpression(value)) return isElement(value.whenTrue) || isElement(value.whenFalse);
    if (ts.isElementAccessExpression(value)) return true;
    if (ts.isIdentifier(value)) {
      const d = valueSymbol(value, checker)?.valueDeclaration;
      const root = d && ts.isBindingElement(d) ? ts.walkUpBindingElementsAndPatterns(d) : d;
      if (!root || !ts.isVariableDeclaration(root) || seen.has(root)) return false;
      seen.add(root);
      const fixed = ts.getCombinedNodeFlags(root) & ts.NodeFlags.Const;
      return !fixed || !root.initializer || isElement(root.initializer);
    }
    if (!ts.isCallExpression(value)) return false;
    if (freshSchemaObject(value, checker)) return false;
    const target = called(value, checker);
    return !target?.body || givesElement(target, checker, seen);
  };
  const visit = (at: ts.Node): boolean =>
    ts.isReturnStatement(at)
      ? !!at.expression && isElement(at.expression)
      : !ts.isFunctionLike(at) && !!ts.forEachChild(at, visit);
  const body = 'body' in node ? (node.body as ts.Block | ts.Expression | undefined) : undefined;
  return !!body && (ts.isBlock(body) ? visit(body) : isElement(body));
}

/** The keys of the arrays in an object of this type, and in the objects that it always has. */
export function arrayKeys(type: ts.Type, checker: ts.TypeChecker): Keys {
  let left = 1000;
  const ofType = (object: ts.Type, depth: number): Keys =>
    new Map(
      (depth > 5 || !(object.flags & ts.TypeFlags.Object) || checker.isArrayLikeType(object)
        ? []
        : checker.getPropertiesOfType(object)
      ).flatMap((field) => {
        if (--left < 0) return [];
        const own = checker.getTypeOfSymbol(field);
        if (checker.isArrayType(checker.getNonNullableType(own))) return [[field.name, new Map()]];
        const inner = ofType(own, depth + 1);
        return inner.size ? [[field.name, inner]] : [];
      }),
    );
  return ofType(type, 0);
}

/** The names of the arrays in an object that has nothing else, also in the objects in it. */
export function onlyArrays(type: ts.Type, checker: ts.TypeChecker, depth = 0): Set<string> | undefined {
  const plain =
    type.flags & ts.TypeFlags.Object && !checker.isArrayLikeType(type) && !checker.getIndexInfosOfType(type).length;
  const fields = plain && depth < 5 ? checker.getPropertiesOfType(type) : [];
  const names = new Set<string>();
  for (const field of fields) {
    const own = checker.getTypeOfSymbol(field);
    const inner = checker.isArrayType(checker.getNonNullableType(own))
      ? [field.name]
      : onlyArrays(own, checker, depth + 1);
    if (!inner) return;
    for (const name of inner) names.add(name);
  }
  return names.size ? names : undefined;
}

const given = new WeakMap<ts.Node, boolean>();
/**
 * Whether callers can read the arrays in the object that a function returns, because its contract reads one or the
 * object has nothing else. A read that this leaves out is an error, because the result then has no arrays. See
 * `objectResult`.
 */
export function givesArrays(fn: ts.SignatureDeclaration, checker: ts.TypeChecker): boolean {
  const known = given.get(fn);
  if (known !== undefined) return known;
  const { body } = fn as ts.FunctionLikeDeclaration;
  const type = returnType(fn, checker);
  const arrays = arrayKeys(type, checker);
  const reads = (all: Keys, read: Keys): boolean =>
    [...all].some(([key, inner]) => read.has(key) && (!inner.size || reads(inner, read.get(key)!)));
  // An object with only arrays has no other model.
  const only = !!onlyArrays(type, checker);
  const read = (clause: ts.Statement) => {
    const result = resultOf(clause, checker);
    return !!result && reads(arrays, readKeys(result.name, checker, false));
  };
  const found = arrays.size > 0 && !!body && (only || (ts.isBlock(body) && body.statements.some(read)));
  given.set(fn, found);
  return found;
}

/** The keys that the callers of a function can read from the object that it returns. See `objectResult`. */
function returnedKeys(node: ts.Expression, checker: ts.TypeChecker): Keys {
  const { parent } = node;
  const fn = ts.isReturnStatement(parent) ? ts.findAncestor(parent, ts.isFunctionLike) : parent;
  const declared =
    fn && (ts.isFunctionDeclaration(fn) || (ts.isArrowFunction(fn) && ts.isVariableDeclaration(fn.parent)));
  if (!declared) return new Map();
  return givesArrays(fn, checker) && !givesElement(fn, checker)
    ? arrayKeys(returnType(fn, checker), checker)
    : new Map();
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

/** The parameter of an `ensures` clause that stands for the result. */
const resultOf = (clause: ts.Expression | ts.Statement, checker: ts.TypeChecker) => {
  const call = ts.isExpressionStatement(clause) ? clause.expression : clause;
  const post = ts.isCallExpression(call) && marker(checker, call) === 'ensures' ? call.arguments[0] : undefined;
  return post && ts.isArrowFunction(post) ? post.parameters[0] : undefined;
};

/**
 * Whether an expression is a parameter, a top-level constant, the result of a function or an object in a field of one,
 * also by the name of a `const`. No element of an array is, nor what a callback gets. The arrays in a result have
 * lengths of their own, or none that code can read. See `objectResult`.
 */
function outsideArrays(node: ts.Expression, checker: ts.TypeChecker): boolean {
  if (wrapped(node)) return outsideArrays(node.expression, checker);
  if (ts.isCallExpression(node)) return !!called(node, checker);
  if (isAccess(node)) return literalKey(node) !== undefined && outsideArrays(node.expression, checker);
  const declaration = ts.isIdentifier(node) && valueSymbol(node, checker)?.valueDeclaration;
  return !!declaration && declaredOutside(declaration, checker);
}

function declaredOutside(declaration: ts.Declaration, checker: ts.TypeChecker): boolean {
  let root: ts.Node = declaration;
  while (ts.isBindingElement(root)) {
    if (ts.isArrayBindingPattern(root.parent)) return false;
    root = root.parent.parent;
  }
  if (ts.isParameter(root))
    return (
      !ts.findAncestor(root.parent.parent, ts.isFunctionLike) ||
      (ts.isCallExpression(root.parent.parent) && resultOf(root.parent.parent, checker) === root)
    );
  if (!ts.isVariableDeclaration(root) || !(ts.getCombinedNodeFlags(root) & ts.NodeFlags.Const)) return false;
  if (!root.initializer) return false;
  return !ts.findAncestor(root, ts.isFunctionLike) || outsideArrays(root.initializer, checker);
}

/**
 * The names of the fields of elements whose length a function or one that it calls reads, as in
 * `orders[i].items.length`, also by another name of the field. A read that this leaves out is an error, because it has
 * no input.
 */
export function lengthsRead(fn: ts.Node, checker: ts.TypeChecker): Set<string> {
  const found = new Set<string>();
  const seen = new Set<ts.Node>();
  const nameField = (node: ts.Expression): void => {
    if (wrapped(node)) return nameField(node.expression);
    const key = isAccess(node) ? literalKey(node) : undefined;
    if (key !== undefined && !outsideArrays(node, checker)) found.add(key);
    const d = ts.isIdentifier(node) && valueSymbol(node, checker)?.valueDeclaration;
    if (d && ts.isBindingElement(d) && !declaredOutside(d, checker)) found.add((d.propertyName ?? d.name).getText());
    if (d && ts.isVariableDeclaration(d) && d.initializer && !ts.isIdentifier(d.initializer)) nameField(d.initializer);
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node) &&
      (node.name.text === 'length' ||
        (node.name.text === 'some' &&
          ts.isCallExpression(node.parent) &&
          checker.isArrayType(checker.getTypeAtLocation(node.expression))))
    )
      nameField(node.expression);
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'flatMap'
    ) {
      const arrow = node.arguments[0];
      if (arrow && ts.isArrowFunction(arrow) && !ts.isBlock(arrow.body)) nameField(arrow.body);
    }
    const target = ts.isCallExpression(node) && called(node, checker);
    if (target && !seen.has(target)) {
      seen.add(target);
      visit(target);
    }
    ts.forEachChild(node, visit);
  };
  visit(fn);
  return found;
}

/** Comparisons suggest fields to include in the shape. They need not hold at the read.
 * chosenField separately proves that the key selects one of the fields there. */
function comparedKeys(key: ts.Identifier, checker: ts.TypeChecker): Set<string> {
  const found = new Set<string>();
  const symbol = valueSymbol(key, checker);
  if (!symbol) return found;
  for (const use of namesOf(key.getSourceFile()).get(key.text) ?? []) {
    const test = use.parent;
    if (!ts.isBinaryExpression(test) || test.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) continue;
    const other = test.left === use ? test.right : test.left;
    if (ts.isStringLiteralLike(other) && !(other.text in Object.prototype) && valueSymbol(use, checker) === symbol)
      found.add(other.text);
  }
  return found;
}

/**
 * The keys that a function reads from a parameter, also in its contracts, by other names and in the functions that it
 * passes the object to. A read that this leaves out is an error, because it has no input. `returned` says whether a
 * return of the object reads what the callers can read. Without it, no answer depends on that of another function.
 */
export function readKeys(parameter: ts.BindingName, checker: ts.TypeChecker, returned = true): Keys {
  // Functions can call each other in a cycle. The keys of each name grow until a pass adds none.
  const known = new Map<ts.Symbol, Keys>();
  const lengths = new Map<ts.Node, Set<string>>();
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
    if (passedOn(node, checker)) return new Map();
    // The left side of && is the value only where it is no object.
    const and = chooses(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
    if (
      wrapped(parent) ||
      (chooses(parent) && !(and && parent.left === node)) ||
      (ts.isConditionalExpression(parent) && parent.condition !== node)
    )
      return ofValue(parent);
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) {
      if (passedOn(parent, checker)) return new Map();
      const key = literalKey(parent);
      if (key !== undefined) return new Map([[key, ofValue(parent)]]);
      if (ts.isElementAccessExpression(parent)) {
        // A key narrowed to a finite set can read any one of these fields.
        // chosenField still checks that the actual key belongs to the set.
        const given = checker.getTypeAtLocation(parent.argumentExpression);
        const options = given.isUnion() ? given.types : [given];
        if (options.every((t) => t.isStringLiteral())) {
          const nested = ofValue(parent);
          return new Map(options.map((t) => [t.value, nested]));
        }
        const at = parent.argumentExpression;
        if (
          given.flags & ts.TypeFlags.String &&
          ts.isIdentifier(at) &&
          checker.getTypeAtLocation(node).getStringIndexType()
        ) {
          const names = comparedKeys(at, checker);
          if (names.size) {
            const nested = ofValue(parent);
            return new Map([...names].map((name) => [name, nested]));
          }
        }
      }
      return new Map();
    }
    // An array field of a record prepended to a spread can supply a
    // length column even when the only read is through the new array.
    if (ts.isArrayLiteralExpression(parent) && parent.elements.some(ts.isSpreadElement)) {
      const fn = ts.findAncestor(parent, ts.isFunctionLike);
      if (fn) {
        const type = checker.getTypeAtLocation(node);
        const keys: Keys = new Map();
        const read = lengths.get(fn) ?? lengthsRead(fn, checker);
        lengths.set(fn, read);
        for (const key of read) {
          const field = type.getProperty(key);
          if (field && checker.isArrayType(checker.getTypeOfSymbolAtLocation(field, node)))
            keys.set(key, new Map([['length', new Map()]]));
        }
        return keys;
      }
    }
    if (ts.isVariableDeclaration(parent) && parent.initializer === node) return ofName(parent.name);
    if ((ts.isPropertyAssignment(parent) && parent.initializer === node) || ts.isShorthandPropertyAssignment(parent))
      return (ts.isIdentifier(parent.name) && ofValue(parent.parent).get(parent.name.text)) || new Map();
    if (ts.isReturnStatement(parent) || ts.isArrowFunction(parent))
      return returned ? returnedKeys(node, checker) : new Map();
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
