import ts from 'typescript';
import { insertionAt, writesOf, descriptorValue } from './write-index.js';
export { containerWrite, insertionAt } from './write-index.js';
export { modifies } from './module-writes.js';
import type { ViewName } from './lower-views.js';
import { bindingName, lostSignature, lostStatementType } from './jsdoc-numeric.js';
import {
  accessKey,
  modifies,
  writeAt,
  isAccess,
  foreignWrites,
  isConstant,
  isPattern,
  memberKey,
  reflected,
  storing,
  unwrap,
  wrapper,
} from './module-writes.js';
import { bindingOf, bindingsOf, isGlobal, namesOf } from './scopes.js';
import { declaredType } from './string-tokens.js';

export function unwrapped(givenNode: ts.Expression) {
  let node = givenNode;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

// Where a file may state the type of a field: a class field, an assignment, a
// bare `this.key;` or an entry of a property list. `object` holds the field.
export type TypedPlace = { node: ts.Node; object: ts.Expression | ts.ClassLikeDeclaration };
/** A place that changes a field. The key is undefined if the code calculates it. */
export type FieldChange = TypedPlace & { key: string | undefined };
/** Typed places and actual changes share one traversal, but a bare annotated field only contributes a type. */
const byFile = new WeakMap<ts.SourceFile, { places: Map<string, TypedPlace[]>; changes: FieldChange[] }>();
function fieldsOf(file: ts.SourceFile) {
  const cached = byFile.get(file);
  if (cached) return cached;
  const places = new Map<string, TypedPlace[]>();
  const changes: FieldChange[] = [];
  function add(name: string | undefined, node: ts.Node, object: TypedPlace['object']) {
    if (name === undefined) return;
    const list = places.get(name);
    if (list) list.push({ node, object });
    else places.set(name, [{ node, object }]);
  }
  function access(given: ts.Expression, inner: boolean) {
    const node = unwrap(given);
    if (isAccess(node)) {
      changes.push({ node, object: node.expression, key: accessKey(node)?.text });
      if (ts.isElementAccessExpression(node)) access(node.expression, true);
    } else if (inner && ts.isIdentifier(node)) {
      const field = heldField(node);
      if (field) changes.push({ ...field, node });
    }
  }
  const { list, mentions } = writesOf(file);
  for (const write of list) {
    const { kind, key, node, object } = write;
    if (!object) continue;
    if (kind === 'definition') {
      changes.push({ key, node, object });
      if (ts.isPropertyDeclaration(node) && !(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Static))
        add(key, node, object);
    } else if (kind === 'reflection') {
      // Unknown keys and call adapters need the separate type-aware reflection check.
      if (key === undefined || write.method === 'deleteProperty' || (write.via !== 'direct' && write.via !== 'alias'))
        continue;
      add(key, node, object);
      changes.push({ key, node, object });
    } else if (kind === 'container') {
      if (!ts.isClassLike(object) && insertionAt(object)) access(object, true);
    } else if (isAccess(node)) {
      access(node, false);
      if (kind === 'assignment') add(key, node, object);
    }
  }
  for (const mention of mentions) {
    const node = unwrapped(mention);
    if (isAccess(node)) add(accessKey(node)?.text, mention, node.expression);
  }
  for (const values of places.values()) values.sort((a, b) => a.node.pos - b.node.pos);
  byFile.set(file, { places, changes });
  return { places, changes };
}

export function placesOf(file: ts.SourceFile) {
  return fieldsOf(file).places;
}

/** Whether the code changes a variable or a field where it names it, or an element of the array in it. */
export function changed(node: ts.Expression): boolean {
  const { parent } = node;
  if (wrapper(parent)) return changed(parent);
  if (ts.isElementAccessExpression(parent) && parent.expression === node) return !!insertionAt(node) || changed(parent);
  return !!writeAt(node) || !!insertionAt(node);
}

/** Whether the function of a parameter changes it. A `var` with the name of the parameter has another binding. */
export function changedParameter(parameter: ts.ParameterDeclaration): boolean {
  const visit = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node !== parameter.name && changed(node) && bindingOf(node) === parameter.name) ||
    !!ts.forEachChild(node, visit);
  return visit(parameter.parent);
}

// Whether code gives the variable itself another value, and not an element of the array in it.
export function replaces(node: ts.Node): boolean {
  const { parent } = node;
  if (wrapper(parent)) return replaces(parent);
  return !isAccess(parent) && !insertionAt(node);
}

/** The field whose value a variable starts with, as in `const xs = p.xs` and `const { xs } = p`. */
export function heldField(
  use: ts.Expression,
  seen = new Set<ts.Node>(),
): Pick<FieldChange, 'key' | 'object'> | undefined {
  if (wrapper(use)) return heldField(use.expression, seen);
  if (ts.isPropertyAccessExpression(use) || ts.isElementAccessExpression(use))
    return { key: accessKey(use)?.text, object: use.expression };
  if (!ts.isIdentifier(use)) return;
  const name = bindingOf(use);
  if (!name || seen.has(name)) return;
  seen.add(name);
  const { parent } = name;
  if (ts.isBindingElement(parent) && ts.isObjectBindingPattern(parent.parent)) {
    const holder = parent.parent.parent;
    if (!ts.isVariableDeclaration(holder) || !holder.initializer) return;
    return { key: memberKey((parent.propertyName ?? name) as ts.PropertyName), object: holder.initializer };
  }
  if (!ts.isVariableDeclaration(parent) || !parent.initializer) return;
  return heldField(parent.initializer, seen);
}

/** Where a file changes any field in any way, with the object that holds the field. */
export function fieldChanges(file: ts.SourceFile): FieldChange[] {
  return fieldsOf(file).changes;
}

// The type that a comment gives the field at a place. The comment may precede
// any expression that starts there, or the whole statement.
export function placeType(node: ts.Node): ts.TypeNode | undefined {
  const { parent } = node;
  // The comment before these is attached to the parent.
  const inner = ts.isExpressionStatement(parent) || (modifies(parent) && parent.left === node);
  // Also in TypeScript, which ignores such a comment: this type is only compared with the declared one, to find a conflict.
  const stated = inner || ts.isExpressionStatement(node) ? ts.getJSDocType(node) : undefined;
  const type = stated ?? (inner ? undefined : declaredType(node));
  if (type) return type;
  if (inner || modifies(parent) || ts.isParenthesizedExpression(parent)) return placeType(parent);
}

/** A member of a union type. A contract can say that a field holds an array. */
export type Member = ts.TypeNode | 'null' | 'undefined' | 'Array' | ViewName;

export function unionMembers(type: ts.TypeNode): Member[] {
  if (ts.isParenthesizedTypeNode(type)) return unionMembers(type.type);
  if (ts.isUnionTypeNode(type)) return type.types.flatMap(unionMembers);
  if (ts.isJSDocNullableType(type)) return [...unionMembers(type.type), 'null'];
  if (ts.isJSDocOptionalType(type)) return [...unionMembers(type.type), 'undefined'];
  if (ts.isJSDocNonNullableType(type)) return unionMembers(type.type);
  if (type.kind === ts.SyntaxKind.UndefinedKeyword || type.kind === ts.SyntaxKind.VoidKeyword) return ['undefined'];
  return [type.getText() === 'null' ? 'null' : type];
}

/** A type that says nothing about a value. */
export const anyType = (type: ts.TypeNode) =>
  type.kind === ts.SyntaxKind.AnyKeyword ||
  type.kind === ts.SyntaxKind.UnknownKeyword ||
  ts.isJSDocAllType(type) ||
  ts.isJSDocUnknownType(type);

// The expression that a place stores in its field, if it is written there.
export function placeValue({ node }: TypedPlace): ts.Expression | undefined {
  if (ts.isPropertyDeclaration(node)) return node.initializer;
  if (ts.isCallExpression(node)) {
    const value = node.arguments[2];
    return value && reflected(node) !== 'set' ? descriptorValue(value) : value;
  }
  if (ts.isPropertyAssignment(node)) {
    return reflected(node.parent.parent) === 'defineProperties' ? descriptorValue(node.initializer) : node.initializer;
  }
  if (ts.isShorthandPropertyAssignment(node)) return node.name;
  const { parent } = node;
  if (wrapper(parent)) return placeValue({ node: parent, object: parent });
  // In `({ a: this.x = 1 } = o)`, the value is only a default.
  if (!modifies(parent) || parent.left !== node || isPattern(parent)) return;
  // Every other operator stores a number.
  const operator = parent.operatorToken.getText();
  return storing.has(operator) || operator === '+=' ? parent.right : undefined;
}

/** The operator of a place that calculates the new value from the old one, as in `this.x++` and `this.x -= 1`. */
export function calculates(node: ts.Node): string | undefined {
  const { parent } = node;
  if (wrapper(parent)) return calculates(parent);
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
    return ts.tokenToString(parent.operator);
  const operator = modifies(parent) && parent.left === node ? parent.operatorToken.getText() : '=';
  return storing.has(operator) ? undefined : operator;
}

// The type of a cast, as in `/** @type {T} */ (value)`.
export function castType(node: ts.Expression) {
  const tag = ts.isParenthesizedExpression(node) ? ts.getJSDocTypeTag(node) : undefined;
  return tag?.parent.parent === node ? tag.typeExpression.type : undefined;
}

// What a variable is assigned after its declaration, or undefined if no
// variable of its name is written again.
export function reassigned(name: ts.Identifier): ts.Expression[] | undefined {
  const file = name.getSourceFile();
  if (!foreignWrites(file).bindings.has(name.text)) return;
  return namesOf(file)
    .get(name.text)!
    .flatMap(({ parent }) =>
      ts.isBinaryExpression(parent) &&
      storing.has(parent.operatorToken.getText()) &&
      ts.isIdentifier(parent.left) &&
      bindingsOf(parent.left).includes(name)
        ? parent.right
        : [],
    );
}

/** The arguments for a parameter, or undefined if other code can call its function, too. */
export function argumentsFor(name: ts.Identifier, checksUses = false): ts.Expression[] | undefined {
  const parameter = name.parent;
  if (
    !ts.isParameter(parameter) ||
    parameter.dotDotDotToken ||
    parameter.initializer ||
    (!checksUses && reassigned(name))
  )
    return;
  const at = parameter.parent.parameters.indexOf(parameter);
  return callsOf(parameter.parent)?.flatMap((call) => call.arguments[at] ?? []);
}

/** The calls of a function, or undefined if other code can call it, too. */
export function callsOf(code: ts.SignatureDeclaration): ts.CallExpression[] | undefined {
  // A function expression can call itself by a name of its own.
  if (ts.isFunctionExpression(code) && code.name) return;
  let place: ts.Node = code;
  while (wrapper(place.parent)) place = place.parent;
  const owner = ts.isFunctionDeclaration(code) ? code : place.parent;
  if (!ts.isFunctionDeclaration(owner) && !(ts.isVariableDeclaration(owner) && isConstant(owner))) return;
  const source = owner.getSourceFile();
  const isExported = ts.getCombinedModifierFlags(owner) & ts.ModifierFlags.Export;
  if (!owner.name || !ts.isIdentifier(owner.name) || isExported || !ts.isExternalModule(source)) return;
  const found: ts.CallExpression[] = [];
  for (const use of namesOf(source).get(owner.name.text) ?? []) {
    const call = use.parent;
    // The name of a member, as in `this.put()`, is no use of the function. That in `{ put }` is one.
    const isMember = 'name' in call && call.name === use && !ts.isShorthandPropertyAssignment(call);
    if (ts.isExportSpecifier(call)) return;
    if (isMember || bindingOf(use) !== owner.name) continue;
    if (!ts.isCallExpression(call) || call.expression !== use || call.arguments.some(ts.isSpreadElement)) return;
    found.push(call);
  }
  return found;
}

// Reject a type comment that TypeScript drops from the declaration of a value.
export function rejectLostValueType(name: ts.Identifier) {
  const { parent } = name;
  const lost = ts.isParameter(parent)
    ? lostSignature(parent.parent)
    : ts.isVariableDeclaration(parent) && ts.isVariableStatement(parent.parent.parent)
      ? lostStatementType(parent.parent.parent)
      : undefined;
  if (lost) throw new Error(lost);
}

// Whether a name denotes a global or a member of a package wherever the file uses it.
export function foreignName(file: ts.SourceFile, name: string) {
  return namesOf(file)
    .get(name)!
    .filter(bindingName)
    .every((id) => {
      const imported = ts.findAncestor(id, ts.isImportDeclaration);
      return (
        // A path that starts with # is one of this package.
        !!imported && ts.isStringLiteral(imported.moduleSpecifier) && !/^[.#]/.test(imported.moduleSpecifier.text)
      );
    });
}

/** A module-local constant whose only use as a value is the one we are examining. */
function privateInitial(read: ts.Expression) {
  if (!ts.isIdentifier(read)) return;
  const name = bindingOf(read);
  const d = name?.parent;
  if (
    !d ||
    !ts.isVariableDeclaration(d) ||
    !isConstant(d) ||
    !d.initializer ||
    d.name !== name ||
    !ts.isVariableStatement(d.parent.parent) ||
    !ts.isSourceFile(d.parent.parent.parent) ||
    ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export
  )
    return;
  for (const use of namesOf(read.getSourceFile()).get(name.text) ?? [])
    if (use !== name && use !== read && !ts.isTypeQueryNode(use.parent)) return;
  return unwrap(d.initializer);
}

/** Whether a test on a string loop key excludes this field. A type predicate alone says nothing about its implementation. */
function rejectsKey(test: ts.Expression, binding: ts.Identifier, key: string): boolean {
  if (ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    return rejectsKey(test.left, binding, key) && rejectsKey(test.right, binding, key);
  if (!ts.isCallExpression(test) || !ts.isIdentifier(test.expression) || test.arguments.length !== 1) return false;
  const argument = test.arguments[0]!;
  if (!ts.isIdentifier(argument) || bindingOf(argument) !== binding) return false;
  const name = bindingOf(test.expression);
  const fn = name?.parent;
  if (
    !fn ||
    !ts.isFunctionDeclaration(fn) ||
    !ts.isSourceFile(fn.parent) ||
    !fn.body ||
    !name ||
    fn.asteriskToken ||
    ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async ||
    fn.parameters.length !== 1 ||
    reassigned(name)
  )
    return false;
  const param = fn.parameters[0]!;
  if (!ts.isIdentifier(param.name) || param.dotDotDotToken || param.initializer) return false;
  const reads = (node: ts.Expression) => ts.isIdentifier(node) && bindingOf(node) === param.name;
  const body = fn.body.statements;
  const result = body.at(-1);
  if (!result || !ts.isReturnStatement(result) || !result.expression) return false;
  let call = result.expression;
  // A conjunction can only pass when its right operand does. Limit the left operand to a type test.
  const typeTest = (node: ts.Expression) =>
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
    ts.isTypeOfExpression(node.left) &&
    reads(node.left.expression) &&
    ts.isStringLiteral(node.right);
  if (body.length === 2) {
    const first = body[0]!;
    if (!ts.isIfStatement(first) || first.elseStatement || !typeTest(first.expression)) return false;
    const arm = first.thenStatement;
    const exit = ts.isBlock(arm) && arm.statements.length === 1 ? arm.statements[0]! : arm;
    if (!ts.isReturnStatement(exit) || exit.expression?.kind !== ts.SyntaxKind.FalseKeyword) return false;
  } else if (body.length !== 1) return false;
  if (
    ts.isBinaryExpression(call) &&
    call.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
    typeTest(call.left)
  )
    call = call.right;
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || call.arguments.length !== 1)
    return false;
  const method = call.expression;
  const value = call.arguments[0]!;
  if (method.name.text === 'startsWith' && reads(method.expression) && ts.isStringLiteral(value))
    return !key.startsWith(value.text);
  if (method.name.text !== 'has' || !reads(value)) return false;
  const set = privateInitial(method.expression);
  if (
    !set ||
    !ts.isNewExpression(set) ||
    !ts.isIdentifier(set.expression) ||
    set.expression.text !== 'Set' ||
    !isGlobal(set.expression) ||
    set.arguments?.length !== 1
  )
    return false;
  const entries = privateInitial(set.arguments[0]!);
  return (
    !!entries &&
    ts.isArrayLiteralExpression(entries) &&
    entries.elements.every((item) => ts.isStringLiteral(item) && item.text !== key)
  );
}

/** A guarded write under a for-in key only reaches the keys that pass the guard. */
export function filteredKey(node: ts.ElementAccessExpression, key: string) {
  const index = node.argumentExpression;
  if (
    !ts.isIdentifier(index) ||
    !ts.isBinaryExpression(node.parent) ||
    node.parent.left !== node ||
    !ts.isExpressionStatement(node.parent.parent)
  )
    return false;
  const statement = node.parent.parent;
  const arm = ts.isBlock(statement.parent) ? statement.parent : statement;
  const test = arm.parent;
  if (!ts.isIfStatement(test) || test.thenStatement !== arm) return false;
  const binding = bindingOf(index);
  return (
    !!binding &&
    ts.isVariableDeclaration(binding.parent) &&
    isConstant(binding.parent) &&
    ts.isForInStatement(binding.parent.parent.parent) &&
    ts.isExternalModule(node.getSourceFile()) &&
    rejectsKey(test.expression, binding, key)
  );
}
