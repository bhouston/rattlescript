import ts from 'typescript';
import { isClause } from './contract-expression.js';
import { isLabel } from './constant-tables.js';
import { builtIn } from './extensions.js';
import { changed, modifies } from './field-types.js';
import { isConstant, unwrap, wrapper } from './module-writes.js';
import { bindingOf, isGlobal, namesOf } from './scopes.js';

const partsOf = (type: ts.Type) => (type.isUnion() ? type.types : [type]);

/** A guard immediately preceding a returned object, including one passed to Object.freeze. */
function throwingGuard(object: ts.ObjectLiteralExpression) {
  const call = object.parent;
  const statement =
    ts.isCallExpression(call) &&
    call.arguments.length === 1 &&
    call.arguments[0] === object &&
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === 'freeze' &&
    ts.isIdentifier(call.expression.expression) &&
    call.expression.expression.text === 'Object' &&
    isGlobal(call.expression.expression)
      ? call.parent
      : call;
  if (!ts.isReturnStatement(statement) || !ts.isBlock(statement.parent)) return;
  const statements = statement.parent.statements;
  const index = statements.indexOf(statement);
  if (index < 1) return;
  const guard = statements[index - 1]!;
  if (!ts.isIfStatement(guard) || guard.elseStatement) return;
  const body = guard.thenStatement;
  const first = ts.isBlock(body) ? body.statements.at(0) : body;
  if (first && ts.isThrowStatement(first)) return guard.expression;
}

/** A Number test that establishes a property cast to number. Only a constant keeps the tested value.
 * A second read of a property can run a getter. */
export function finiteCast(value: ts.Expression, checker: ts.TypeChecker): 'isFinite' | 'isSafeInteger' | undefined {
  if (
    !ts.isAsExpression(value) ||
    value.type.kind !== ts.SyntaxKind.NumberKeyword ||
    !ts.isIdentifier(value.expression)
  )
    return;
  const property = value.parent;
  if (
    !ts.isPropertyAssignment(property) ||
    property.initializer !== value ||
    !ts.isObjectLiteralExpression(property.parent)
  )
    return;
  const name = bindingOf(value.expression);
  if (!name || !(ts.isVariableDeclaration(name.parent) || ts.isBindingElement(name.parent)) || !isConstant(name.parent))
    return;
  const choice = property.parent.parent;
  const positive = ts.isConditionalExpression(choice) && choice.whenTrue === property.parent;
  const test = positive ? choice.condition : throwingGuard(property.parent);
  if (!test) return;
  // A true conjunction passes every test. A disjunction that did not throw failed every negated test.
  const operator = positive ? ts.SyntaxKind.AmpersandAmpersandToken : ts.SyntaxKind.BarBarToken;
  const checked = (expr: ts.Expression): 'isFinite' | 'isSafeInteger' | undefined => {
    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === operator)
      return checked(expr.left) ?? checked(expr.right);
    const call = positive
      ? expr
      : ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.ExclamationToken && expr.operand;
    if (!call || !ts.isCallExpression(call) || call.arguments.length !== 1) return;
    const callee = call.expression;
    const arg = call.arguments[0]!;
    if (
      !ts.isPropertyAccessExpression(callee) ||
      !ts.isIdentifier(callee.expression) ||
      callee.expression.text !== 'Number' ||
      !isGlobal(callee.expression) ||
      !ts.isIdentifier(arg) ||
      bindingOf(arg) !== name ||
      !builtIn(checker.getSymbolAtLocation(callee.expression)?.valueDeclaration) ||
      !builtIn(checker.getResolvedSignature(call)?.declaration)
    )
      return;
    const method = callee.name.text;
    if (method === 'isFinite' || method === 'isSafeInteger') return method;
  };
  return checked(test);
}

/** The types that `typeof` tells apart: the type itself, and the flags of all its types, such as literals. */
const kinds: Record<string, { plain: ts.TypeFlags; like: ts.TypeFlags }> = {
  number: { plain: ts.TypeFlags.Number, like: ts.TypeFlags.NumberLike },
  string: { plain: ts.TypeFlags.String, like: ts.TypeFlags.StringLike },
};

/** The array, the operator and the kind in `typeof xs[0] !== 'number'`. */
function firstElementTest(test: ts.Expression) {
  if (!ts.isBinaryExpression(test)) return;
  const { left, right, operatorToken } = test;
  const first = ts.isTypeOfExpression(left) && left.expression;
  if (!first || !isFirst(first) || !ts.isIdentifier(first.expression) || !ts.isStringLiteral(right)) return;
  const kind = kinds[right.text];
  return kind && { array: bindingOf(first.expression), operator: operatorToken.kind, kind };
}

/** `xs[0]` */
const isFirst = (node: ts.Expression): node is ts.ElementAccessExpression =>
  ts.isElementAccessExpression(node) &&
  ts.isNumericLiteral(node.argumentExpression) &&
  node.argumentExpression.text === '0';

/** The array `xs` in `Array.isArray(xs[0]) ? xs[0] : xs`, which is never one that starts with an array. */
function unpacked(value: ts.Expression): ts.Identifier | undefined {
  if (!ts.isConditionalExpression(value) || !ts.isCallExpression(value.condition)) return;
  const { condition, whenTrue, whenFalse } = value;
  const [tested] = condition.arguments;
  const callee = condition.expression;
  return callee.getText() === 'Array.isArray' &&
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    !bindingOf(callee.expression) &&
    tested &&
    isFirst(tested) &&
    isFirst(whenTrue) &&
    ts.isIdentifier(whenFalse) &&
    [tested, whenTrue].every(({ expression }) => expression.getText() === whenFalse.text)
    ? whenFalse
    : undefined;
}

const usesOf = (binding: ts.Identifier) =>
  (namesOf(binding.getSourceFile()).get(binding.text) ?? []).filter(
    (use) => use !== binding && !isLabel(use) && bindingOf(use) === binding,
  );

const within = (outer: ts.Node | undefined) => (node: ts.Node) =>
  !!outer && node.pos >= outer.pos && node.end <= outer.end;

/** Whether a use of an array only reads a scalar from it, so no other code gets the array or an object in it. */
function reads(use: ts.Expression, checker: ts.TypeChecker): boolean {
  let node = use;
  while (
    wrapper(node.parent) ||
    ((ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) &&
      node.parent.expression === node)
  )
    node = node.parent;
  const { parent } = node;
  if (node === use) return false;
  if (ts.isTypeOfExpression(parent)) return true;
  const scalar = ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike | ts.TypeFlags.BooleanLike;
  return (
    partsOf(checker.getTypeAtLocation(node)).every(({ flags }) => flags & scalar) &&
    !(modifies(parent) && parent.left === node) &&
    (ts.isBinaryExpression(parent) || ts.isVariableDeclaration(parent) || ts.isCallExpression(parent))
  );
}

/** The types of the elements that the test of the first one leaves, or undefined if it does not tell the arrays apart. */
function otherElements(arrays: ts.Type[], { like }: { like: ts.TypeFlags }, checker: ts.TypeChecker) {
  const known = ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.Object;
  const scalar = like === ts.TypeFlags.NumberLike ? checker.getNumberType() : checker.getStringType();
  const left: ts.Type[] = [];
  for (const type of arrays) {
    if (!checker.isArrayType(type)) return;
    const parts = partsOf(checker.getTypeArguments(type as ts.TypeReference)[0]!);
    if (parts.every(({ flags }) => flags & like)) continue;
    for (const part of parts) {
      if (part.flags & like || !(part.flags & known)) return;
      if (!(part.flags & ts.TypeFlags.Object)) continue;
      // An object type such as `{}`, `{ length: number }` or `{ a?: number }` also takes a scalar.
      const required = checker.getPropertiesOfType(part).some(({ flags }) => !(flags & ts.SymbolFlags.Optional));
      if (!required || checker.isTypeAssignableTo(scalar, part)) return;
    }
    left.push(...parts);
  }
  return left;
}

/**
 * Whether the code before a store shows that a cast such as `flat as number[]` is right, although TypeScript does not
 * narrow an array by a test of its first element. Only two forms count, in a statement such as `this.xs = …`. The first
 * is directly in a function with the parameter `xs`:
 *
 *     if (typeof xs[0] === 'number') this.xs = xs as number[];
 *
 * The second replaces every other array, directly before the store:
 *
 *     let flat = xs; // or Array.isArray(xs[0]) ? xs[0] : xs, with a parameter xs
 *     if (typeof flat[0] !== 'number') {
 *       const p: number[] = [];
 *       for (…) p.push((flat[i] as Point).x);
 *       flat = p;
 *     }
 *     this.xs = flat as number[];
 *
 * Each type of the array has to be an array of only numbers or of no numbers.
 */
export function testedCast(value: ts.Expression, checker: ts.TypeChecker): boolean {
  const name = ts.isAsExpression(value) && value.expression;
  if (!name || !ts.isIdentifier(name) || !modifies(value.parent) || value.parent.right !== value) return false;
  const store = value.parent.parent;
  const variable = bindingOf(name);
  if (!variable || !ts.isExpressionStatement(store)) return false;
  const isArrayOf = (type: ts.Type, flags: ts.TypeFlags) =>
    checker.isArrayType(type) && !!(checker.getTypeArguments(type as ts.TypeReference)[0]!.flags & flags);
  const { parent: block } = store;

  const then = ts.isBlock(block) && block.statements[0] === store ? block : store;
  const guard = then.parent;
  if (ts.isIfStatement(guard) && guard.thenStatement === then) {
    const { array, operator, kind } = firstElementTest(guard.expression) ?? {};
    const { parent } = variable;
    return (
      array === variable &&
      operator === ts.SyntaxKind.EqualsEqualsEqualsToken &&
      ts.isParameter(parent) &&
      !parent.initializer &&
      (parent.parent as ts.FunctionLikeDeclaration).body === guard.parent &&
      isArrayOf(checker.getTypeAtLocation(value), kind!.plain) &&
      !!otherElements(partsOf(checker.getTypeAtLocation(name)), kind!, checker) &&
      usesOf(variable).every((use) => use === name || within(guard.elseStatement)(use) || reads(use, checker))
    );
  }

  const test = ts.isBlock(block) && block.statements[block.statements.indexOf(store) - 1];
  if (!test || !ts.isIfStatement(test) || test.elseStatement || !ts.isBlock(test.thenStatement)) return false;
  const { array, operator, kind } = firstElementTest(test.expression) ?? {};
  if (array !== variable || operator !== ts.SyntaxKind.ExclamationEqualsEqualsToken) return false;
  if (!isArrayOf(checker.getTypeAtLocation(value), kind!.plain)) return false;
  const declaration = variable.parent;
  if (!ts.isVariableDeclaration(declaration) || declaration.type || !declaration.initializer) return false;
  if (declaration.parent.parent.parent !== block) return false;

  // Nothing else can change the variable or the array in it before the store.
  const last = test.thenStatement.statements.at(-1);
  const change = last && ts.isExpressionStatement(last) && last.expression;
  if (
    !change ||
    !ts.isBinaryExpression(change) ||
    change.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isIdentifier(change.left) ||
    !ts.isIdentifier(change.right) ||
    bindingOf(change.left) !== variable
  )
    return false;
  if (!usesOf(variable).every((use) => use === change.left || use === name || reads(use, checker))) return false;

  const start = unpacked(declaration.initializer);
  const given = start ?? declaration.initializer;
  const parameter = ts.isIdentifier(given) && bindingOf(given)?.parent;
  if (
    !parameter ||
    !ts.isParameter(parameter) ||
    parameter.initializer ||
    !usesOf(parameter.name as ts.Identifier).every(within(declaration))
  )
    return false;

  const elementsOf = (type: ts.Type) =>
    checker.isArrayType(type) ? partsOf(checker.getTypeArguments(type as ts.TypeReference)[0]!) : [];
  const isNested = (type: ts.Type) => {
    const elements = elementsOf(type);
    return elements.length > 0 && elements.every((element) => checker.isArrayType(element));
  };
  // Of an array that has only arrays, the variable holds the first one. An array in that one, or beside other elements,
  // would stay.
  const held = partsOf(checker.getTypeAtLocation(parameter.name)).flatMap((type) =>
    start && isNested(type) ? elementsOf(type) : type,
  );
  if (start && held.some((type) => elementsOf(type).some((element) => checker.isArrayType(element)))) return false;
  const left = otherElements(held, kind!, checker);
  if (!left || !otherElements(partsOf(checker.getTypeAtLocation(name)), kind!, checker)) return false;

  // The new array has only literals and members that every other element has with the right type.
  const list = bindingOf(change.right);
  const made = list?.parent;
  if (
    !list ||
    !made ||
    !ts.isVariableDeclaration(made) ||
    made.parent.parent.parent !== test.thenStatement ||
    !made.initializer ||
    !ts.isArrayLiteralExpression(made.initializer) ||
    made.initializer.elements.length
  )
    return false;
  const isShown = (item: ts.Expression) => {
    if (ts.isNumericLiteral(item) || ts.isStringLiteral(item))
      return !!(checker.getTypeAtLocation(item).flags & kind!.like);
    // `flat[i]?.x` can be undefined.
    const from = ts.isPropertyAccessExpression(item) && !ts.isOptionalChain(item) && unwrap(item.expression);
    if (!from || !ts.isElementAccessExpression(from) || !ts.isIdentifier(from.expression)) return false;
    if (bindingOf(from.expression) !== variable) return false;
    const { text } = (item as ts.PropertyAccessExpression).name;
    return left.every((part) => {
      const member = checker.getPropertyOfType(part, text);
      return !!member && partsOf(checker.getTypeOfSymbol(member)).every(({ flags }) => flags & kind!.like);
    });
  };
  return usesOf(list).every((use) => {
    if (use === change.right) return true;
    const call = use.parent.parent;
    return (
      ts.isPropertyAccessExpression(use.parent) &&
      use.parent.name.text === 'push' &&
      ts.isCallExpression(call) &&
      call.expression === use.parent &&
      ts.isExpressionStatement(call.parent) &&
      call.arguments.every(isShown)
    );
  });
}

/** The least length of a list that a test such as `list.length > 1` shows, or 0. */
function leastLength(test: ts.Expression, list: ts.Identifier): number {
  if (ts.isParenthesizedExpression(test)) return leastLength(test.expression, list);
  if (!ts.isBinaryExpression(test)) return 0;
  const { left, right, operatorToken } = test;
  if (operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    return Math.max(leastLength(left, list), leastLength(right, list));
  if (
    !ts.isPropertyAccessExpression(left) ||
    left.name.text !== 'length' ||
    !ts.isIdentifier(left.expression) ||
    bindingOf(left.expression) !== list ||
    !ts.isNumericLiteral(right)
  )
    return 0;
  if (operatorToken.kind === ts.SyntaxKind.GreaterThanToken) return Math.floor(Number(right.text)) + 1;
  return operatorToken.kind === ts.SyntaxKind.GreaterThanEqualsToken ? Math.ceil(Number(right.text)) : 0;
}

/**
 * The types of `args[1]` after `if (args.length > 1)`, for a rest parameter with a union of tuples. TypeScript narrows
 * such a union only by an exact length, so its type still has `undefined` from the shorter tuples.
 */
export function testedItem(value: ts.Expression, checker: ts.TypeChecker): ts.Type[] | undefined {
  if (
    !ts.isElementAccessExpression(value) ||
    !ts.isIdentifier(value.expression) ||
    !ts.isNumericLiteral(value.argumentExpression)
  )
    return;
  const list = bindingOf(value.expression);
  const rest = list?.parent;
  if (!list || !rest || !ts.isParameter(rest) || !rest.dotDotDotToken) return;
  let least = 0;
  for (let node: ts.Node = value; !ts.isFunctionLike(node); node = node.parent)
    if (ts.isIfStatement(node.parent) && node.parent.thenStatement === node)
      least = Math.max(least, leastLength(node.parent.expression, list));
  if (!least) return;
  // Each call makes a new list, so its length stays if the function only reads it.
  const isRead = ({ parent }: ts.Node) =>
    ((ts.isElementAccessExpression(parent) && !ts.isCallExpression(parent.parent)) ||
      (ts.isPropertyAccessExpression(parent) && parent.name.text === 'length')) &&
    !changed(parent);
  if (!usesOf(list).every(isRead)) return;
  const index = Number(value.argumentExpression.text);
  const found: ts.Type[] = [];
  for (const type of partsOf(checker.getTypeAtLocation(list))) {
    if (!checker.isTupleType(type)) return;
    const { target } = type as ts.TupleTypeReference;
    const open = target.combinedFlags & ts.ElementFlags.Variable;
    if (!open && checker.getTypeArguments(type as ts.TupleTypeReference).length < least) continue;
    const item = checker.getPropertyOfType(type, String(index));
    if (open || !item) return;
    found.push(checker.getTypeOfSymbol(item));
  }
  // TypeScript compares an overload with the parameters of the code only loosely.
  const fn = rest.parent;
  const at = fn.parameters.indexOf(rest) + index;
  const fits = (overload: ts.SignatureDeclaration) => {
    if (overload.parameters.some((p) => p.dotDotDotToken)) return false;
    const given = overload.parameters[at];
    return !given || found.some((type) => checker.isTypeAssignableTo(checker.getTypeAtLocation(given), type));
  };
  return found.length && overloadsOf(fn).every(fits) ? found : undefined;
}

/** The overloads that callers of a function see in place of its own parameters. */
function overloadsOf(fn: ts.SignatureDeclaration) {
  const { parent } = fn;
  const others: readonly ts.Node[] = ts.isClassLike(parent)
    ? parent.members
    : ts.isSourceFile(parent) || ts.isModuleBlock(parent) || ts.isBlock(parent)
      ? parent.statements
      : [];
  return others.filter(
    (other): other is ts.SignatureDeclaration =>
      ts.isFunctionLike(other) &&
      other.kind === fn.kind &&
      !('body' in other && other.body) &&
      other.name?.getText() === fn.name?.getText(),
  );
}

/** A predicate whose body tests exactly the primitive type it claims, on both outcomes. */
function primitiveTest(signature: ts.Signature, predicate: ts.TypePredicate) {
  const fn = signature.declaration;
  if (!fn || !('body' in fn) || !fn.body || predicate.kind !== ts.TypePredicateKind.Identifier) return false;
  const body = fn.body;
  // Generated contract clauses are comments in the original predicate.
  const statements = ts.isBlock(body) ? body.statements.filter((statement) => !isClause(statement)) : [];
  const only = statements.length === 1 ? statements[0] : undefined;
  const result = only && ts.isReturnStatement(only) ? only.expression : body;
  if (!result || !ts.isBinaryExpression(result) || result.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken)
    return false;
  const { left, right } = result;
  if (!ts.isTypeOfExpression(left) || !ts.isIdentifier(left.expression) || !ts.isStringLiteral(right)) return false;
  const parameter = fn.parameters[predicate.parameterIndex];
  return (
    parameter &&
    !parameter.initializer &&
    !parameter.dotDotDotToken &&
    bindingOf(left.expression) === parameter.name &&
    !!(predicate.type.flags & (kinds[right.text]?.plain ?? 0))
  );
}

/** The type a store might receive if an unchecked guard lies about its result. */
export function beforeGuard(value: ts.Expression, checker: ts.TypeChecker): ts.Type | undefined {
  const predicateOf = (signature: ts.Signature | undefined) => {
    if (!signature) return;
    const predicate = checker.getTypePredicateOfSignature(signature);
    if (predicate && !primitiveTest(signature, predicate)) return predicate;
  };
  const guardedCallback = (call: ts.CallExpression) => {
    const callback = call.arguments[0];
    return callback && checker.getTypeAtLocation(callback).getCallSignatures().some(predicateOf);
  };
  if (ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression)) {
    const { name, expression } = value.expression;
    if (!['filter', 'find'].includes(name.text) || !guardedCallback(value)) return;
    const type = checker.getTypeAtLocation(expression);
    return name.text === 'find' ? type.getNumberIndexType() : type;
  }
  const object = ts.isPropertyAccessExpression(value) ? value.expression : value;
  if (!ts.isIdentifier(object)) return;
  const binding = bindingOf(object);
  if (!binding) return;
  const narrow = checker.getTypeAtLocation(object);
  const declared = checker.getTypeAtLocation(binding);
  if (declared === narrow) return;
  for (const use of namesOf(object.getSourceFile()).get(object.text) ?? []) {
    if (use.pos >= object.pos || bindingOf(use) !== binding) continue;
    const parent = use.parent;
    const method = ts.isPropertyAccessExpression(parent) && parent.expression === use;
    const call = method ? parent.parent : parent;
    if (!ts.isCallExpression(call)) continue;
    const predicate = predicateOf(checker.getResolvedSignature(call));
    if (method) {
      if (call.expression !== parent) continue;
      const narrowsThis = predicate && predicate.parameterIndex === undefined;
      if (!narrowsThis && !(parent.name.text === 'every' && guardedCallback(call))) continue;
    } else if (!predicate || predicate.parameterIndex === undefined || call.arguments[predicate.parameterIndex] !== use)
      continue;
    if (!ts.isPropertyAccessExpression(value)) return declared;
    const field = checker.getPropertyOfType(declared, value.name.text);
    return field ? checker.getTypeOfSymbol(field) : checker.getUnknownType();
  }
}
