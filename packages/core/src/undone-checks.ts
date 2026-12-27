import ts from 'typescript';
import { marker } from './lowering.js';
import { setsField } from './class-fields.js';
import type { UnsetField } from './early-reads.js';
import { builtIn } from './extensions.js';
import { changed, changers, reassigned } from './field-types.js';
import { memberKey, storing, unwrap, wrapper } from './module-writes.js';

/** A store that can be wrong without a type error at the store. */
export interface HiddenMisfit {
  store: ts.Node;
  /** The declared type of a field or the result of a function, which may not fit where the code stores it. */
  message: string;
  /** What can change the field after the code has checked it. */
  by?: ts.Node;
  /** Whether the check only excludes null. */
  nullable: boolean;
}

interface Context {
  checker: ts.TypeChecker;
  /** Why `new` can leave a field without a value. */
  unset: UnsetField;
}

/** The expressions that can give a value its result, also through a variable without a type. */
function sources(
  value: ts.Expression,
  checker: ts.TypeChecker,
  /** Leave out the operands of `+`, whose result is a number or a string also if an operand is undefined. */
  asIs = false,
  seen = new Set<ts.Node>(),
): ts.Expression[] {
  if (seen.has(value)) return [];
  seen.add(value);
  const inner = (...values: ts.Expression[]) => values.flatMap((x) => sources(x, checker, asIs, seen));
  // A cast is trusted.
  if (ts.isParenthesizedExpression(value) && !ts.getJSDocType(value)) return inner(value.expression);
  if (ts.isConditionalExpression(value)) return inner(value.whenTrue, value.whenFalse);
  // The left side of these gives no null.
  if (ts.isBinaryExpression(value) && ['??', '||'].includes(value.operatorToken.getText())) return inner(value.right);
  if (ts.isBinaryExpression(value)) {
    const operator = value.operatorToken.getText();
    if (operator === '&&' || (operator === '+' && !asIs)) return inner(value.left, value.right);
    // Any other operator gives a new number, string or boolean.
    return [',', '=', '&&=', '||=', '??='].includes(operator) ? inner(value.right) : [];
  }
  const variable = ts.isIdentifier(value) && checker.getSymbolAtLocation(value)?.valueDeclaration;
  if (variable && ts.isVariableDeclaration(variable) && variable.initializer && !ts.getJSDocType(variable))
    return inner(variable.initializer);
  return [value];
}

// Operators that can give one of their values, or a text that contains it.
const passing = new Set(['+', '&&', '||', '??', ',', '=']);

/** A call or a getter, and whether an operator such as `??` replaces its result if that is missing. */
interface Result {
  value: ts.Expression;
  defined: boolean;
}

/** The calls and getters that can give a value its result, also through a variable. */
function results(
  value: ts.Expression,
  checker: ts.TypeChecker,
  defined = false,
  seen = [new Set<ts.Node>(), new Set<ts.Node>()] as const,
): Result[] {
  const visited = seen[defined ? 1 : 0];
  if (visited.has(value)) return [];
  visited.add(value);
  const inner = (...values: ts.Expression[]) => values.flatMap((x) => results(x, checker, defined, seen));
  // A cast is trusted.
  if (ts.isAssertionExpression(value) || (ts.isParenthesizedExpression(value) && ts.getJSDocType(value))) return [];
  if (wrapper(value) || ts.isAwaitExpression(value)) return inner(value.expression);
  if (ts.isConditionalExpression(value)) return inner(value.whenTrue, value.whenFalse);
  if (ts.isArrayLiteralExpression(value)) return inner(...value.elements);
  if (ts.isObjectLiteralExpression(value))
    return inner(...value.properties.flatMap((p) => (ts.isPropertyAssignment(p) ? p.initializer : [])));
  if (ts.isBinaryExpression(value)) {
    const operator = value.operatorToken.getText();
    if (!passing.has(operator)) return [];
    const kept = (side: ts.Expression) => results(side, checker, true, seen);
    // `undefined + 1` is a number, and `undefined + 'a'` a string.
    if (operator === '+') return [...kept(value.left), ...kept(value.right)];
    return [...(['??', '||'].includes(operator) ? kept(value.left) : inner(value.left)), ...inner(value.right)];
  }
  const variable = ts.isIdentifier(value) && checker.getSymbolAtLocation(value)?.valueDeclaration;
  if (variable && ts.isVariableDeclaration(variable)) return variable.initializer ? inner(variable.initializer) : [];
  return [{ value, defined }];
}

/** The function that a call or a getter runs, with the declaration that says what it returns. */
function called(value: ts.Expression, checker: ts.TypeChecker) {
  const own = ts.isCallExpression(value) ? checker.getResolvedSignature(value)?.declaration : undefined;
  const name = ts.isCallExpression(value)
    ? value.expression
    : ts.isPropertyAccessExpression(value)
      ? value.name
      : undefined;
  const at = name && (ts.isPropertyAccessExpression(name) ? name.name : name);
  const found = at && checker.getSymbolAtLocation(at);
  const symbol = found && found.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;
  for (const node of [own, ...(symbol?.declarations ?? [])]) {
    if (!node || (!own && !ts.isGetAccessor(node))) continue;
    // TypeScript does not compare the body with the result of the overload that the call uses.
    if (ts.isFunctionLike(node) && 'body' in node && node.body)
      return { fn: node, declared: (own && !ts.isVariableDeclaration(own) ? own : node) as ts.SignatureDeclaration };
    // The type of the variable or the field says what such a function returns.
    const holds = own && (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) && node.initializer;
    if (holds && (ts.isArrowFunction(holds) || ts.isFunctionExpression(holds)))
      return { fn: holds, declared: own as ts.SignatureDeclaration };
  }
}

const nil = ts.TypeFlags.Undefined | ts.TypeFlags.Null;
const primitive =
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.StringLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.ESSymbolLike;

/**
 * Whether a type has a primitive in it that TypeScript accepts for an object of a class. It does so if the primitive has
 * every member of the class, as a number has those of `class Box {}` and of `Object`.
 */
function standsForObject(value: ts.Type, target: ts.Type, checker: ts.TypeChecker) {
  const parts = (type: ts.Type) => (type.isUnion() ? type.types : [type]);
  const isObject = ({ symbol }: ts.Type) => symbol?.name === 'Object' || !!symbol?.declarations?.some(ts.isClassLike);
  return (
    parts(target).some(isObject) &&
    parts(value).some(
      (part) =>
        part.flags & primitive &&
        parts(target).every((type) => isObject(type) || !checker.isTypeAssignableTo(part, type)),
    )
  );
}

/** The type of a value with such a primitive, among an expression and the values that can give it its result. */
function plainValue(
  value: ts.Expression,
  target: ts.Type,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
): ts.Type | undefined {
  if (seen.has(value)) return;
  seen.add(value);
  const type = checker.getTypeAtLocation(value);
  if (standsForObject(type, target, checker)) return type;
  const among = (...values: ts.Expression[]) => {
    for (const inner of values) {
      const found = plainValue(inner, target, checker, seen);
      if (found) return found;
    }
  };
  // A cast is trusted.
  if (ts.isParenthesizedExpression(value) && !ts.getJSDocType(value)) return among(value.expression);
  // The type of `test ? NaN : new Box()` is only Box.
  if (ts.isConditionalExpression(value)) return among(value.whenTrue, value.whenFalse);
  if (ts.isBinaryExpression(value) && passing.has(value.operatorToken.getText()))
    return value.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      ? among(value.left, value.right)
      : among(value.right);
  const variable = ts.isIdentifier(value) && checker.getSymbolAtLocation(value)?.valueDeclaration;
  if (!variable || !ts.isVariableDeclaration(variable) || !variable.initializer) return;
  // A check can exclude some of the values that the variable gets, and the type any is trusted.
  if (!(type.flags & ts.TypeFlags.Any) && checker.getTypeAtLocation(variable) === type)
    return among(variable.initializer);
}

/** The field that an expression reads, also as `o['x']` and through `const { x } = o`. */
function fieldRead(read: ts.Expression, checker: ts.TypeChecker) {
  if (ts.isPropertyAccessExpression(read))
    return { symbol: checker.getSymbolAtLocation(read.name), object: read.expression };
  const at = ts.isIdentifier(read) ? checker.getSymbolAtLocation(read)?.valueDeclaration : undefined;
  const pattern = at && ts.isBindingElement(at) && !at.initializer && !at.dotDotDotToken && at.parent;
  const holder = pattern && ts.isObjectBindingPattern(pattern) && pattern.parent;
  const [object, key] =
    ts.isElementAccessExpression(read) && ts.isStringLiteralLike(read.argumentExpression)
      ? [read.expression, read.argumentExpression.text]
      : holder && ts.isVariableDeclaration(holder) && holder.initializer
        ? [holder.initializer, memberKey(((at as ts.BindingElement).propertyName ?? read) as ts.PropertyName)]
        : [];
  return (
    object && key !== undefined && { symbol: checker.getPropertyOfType(checker.getTypeAtLocation(object), key), object }
  );
}

/** Why a field that gives a value can be undefined, as with `size!: number` that nothing sets. TypeScript reports nothing. */
function unsetField(read: ts.Expression, { checker, unset }: Context): string | undefined {
  const { symbol, object } = fieldRead(read, checker) || {};
  const cls = symbol?.valueDeclaration && ts.findAncestor(symbol.valueDeclaration, ts.isClassDeclaration);
  if (!object || !cls?.name) return;
  if (checker.isTypeAssignableTo(checker.getUndefinedType(), checker.getTypeOfSymbol(symbol!))) return;
  // `earlyReads` follows the order in which `new` sets the fields of its object, which no parameter holds.
  const holder = ts.isIdentifier(object) && checker.getSymbolAtLocation(object)?.valueDeclaration;
  const making = ts.findAncestor(read, (n) => ts.isConstructorDeclaration(n) || ts.isPropertyDeclaration(n));
  if (making && !(holder && ts.isParameter(holder))) return;
  const own = object.kind === ts.SyntaxKind.ThisKeyword;
  const code = own && ts.findAncestor(read, (n) => ts.isFunctionLike(n) && !ts.isArrowFunction(n));
  if (code && 'body' in code && setsField(code.body as ts.Block | undefined, symbol!.name, read)) return;
  return unset(cls.getSourceFile().fileName, cls.name.text, symbol!.name);
}

/** The results of `typeof` for the values of a type, or undefined if any is possible. */
function typeofs(type: ts.Type): Set<string> | undefined {
  const found = new Set<string>();
  for (const part of type.isUnion() ? type.types : [type]) {
    const name = [
      [ts.TypeFlags.NumberLike, 'number'],
      [ts.TypeFlags.StringLike, 'string'],
      [ts.TypeFlags.BooleanLike, 'boolean'],
      [ts.TypeFlags.BigIntLike, 'bigint'],
      [ts.TypeFlags.ESSymbolLike, 'symbol'],
      [ts.TypeFlags.Undefined, 'undefined'],
      [ts.TypeFlags.Null, 'object'],
    ].find(([flag]) => part.flags & (flag as ts.TypeFlags))?.[1] as string | undefined;
    if (name) found.add(name);
    // An object type such as `{}` or `{ length: number }` also accepts a number or a string.
    else return;
  }
  return found;
}

const exits = (node: ts.Statement): boolean =>
  ts.isBlock(node) ? node.statements.some(exits) : ts.isReturnStatement(node) || ts.isThrowStatement(node);

/**
 * Whether a call by an overload never gets to a place in the function, because of a check such as `typeof a === 'number'`
 * before it. Without a place, it is the end of the function.
 */
function unreachable(
  fn: ts.SignatureDeclaration & { body?: ts.Node },
  declared: ts.SignatureDeclaration,
  checker: ts.TypeChecker,
  place?: ts.Node,
) {
  if (fn === declared) return false;
  const kinds = (name: ts.Identifier) => {
    const at = checker.getSymbolAtLocation(name)?.valueDeclaration;
    const index = fn.parameters.findIndex((p) => p === at);
    const [own, given] = [fn.parameters[index], declared.parameters[index]];
    if (!own || !given || own.initializer || own.dotDotDotToken || given.dotDotDotToken || reassigned(name)) return;
    // The type of an optional parameter includes undefined.
    return typeofs(checker.getTypeAtLocation(given.name));
  };
  /** Whether the types of the overload exclude that a test has a result. */
  const excludes = (given: ts.Expression, holds: boolean): boolean => {
    const test = unwrap(given);
    if (ts.isPrefixUnaryExpression(test))
      return test.operator === ts.SyntaxKind.ExclamationToken && excludes(test.operand, !holds);
    if (!ts.isBinaryExpression(test)) return false;
    const operator = test.operatorToken.getText();
    if (operator === (holds ? '&&' : '||')) return excludes(test.left, holds) || excludes(test.right, holds);
    if (!['===', '==', '!==', '!='].includes(operator)) return false;
    if (!ts.isTypeOfExpression(test.left) || !ts.isStringLiteralLike(test.right)) return false;
    const name = unwrap(test.left.expression);
    const found = ts.isIdentifier(name) && kinds(name);
    if (!found) return false;
    const has = found.has(test.right.text);
    return operator.startsWith('=') === holds ? !has : has && found.size === 1;
  };
  const passed = (statements: readonly ts.Statement[]) =>
    statements.some((s) => ts.isIfStatement(s) && exits(s.thenStatement) && excludes(s.expression, false));
  if (!place) return !!fn.body && ts.isBlock(fn.body) && passed(fn.body.statements);
  for (let at = place; at !== fn; at = at.parent) {
    const { parent } = at;
    if (ts.isIfStatement(parent) && at !== parent.expression)
      if (excludes(parent.expression, at === parent.thenStatement)) return true;
    if (ts.isConditionalExpression(parent) && at !== parent.condition)
      if (excludes(parent.condition, at === parent.whenTrue)) return true;
    if (ts.isBlock(parent) && passed(parent.statements.filter((s) => s.end <= at.pos))) return true;
  }
  return false;
}

/** The type of a value that a function returns although its declared type says something else. */
function wrongResult(
  { value, defined }: Result,
  context: Context,
  seen = [new Set<ts.Node>(), new Set<ts.Node>()] as const,
): string | undefined {
  const { checker } = context;
  const { fn, declared } = called(value, checker) ?? {};
  const visited = seen[defined ? 1 : 0];
  if (!fn?.body || visited.has(fn) || ('asteriskToken' in fn && fn.asteriskToken)) return;
  visited.add(fn);
  const signature = checker.getSignatureFromDeclaration(declared as ts.SignatureDeclaration);
  if (!signature) return;
  const awaits = !!(ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async);
  const typeOf = (type: ts.Type) => (awaits && checker.getAwaitedType(type)) || type;
  const target = typeOf(checker.getReturnTypeOfSignature(signature));
  if (target.flags & ts.TypeFlags.Void) return;
  // The type parameters of an overload are not those of the function, so only the other types can be compared.
  const generic = declared !== fn && !!(signature.typeParameters ?? fn.typeParameters);
  const fits = (type: ts.Type) =>
    generic
      ? (type.isUnion() ? type.types : [type]).every(
          (part) => !(part.flags & (primitive | nil)) || checker.isTypeAssignableTo(part, target),
        )
      : checker.isTypeAssignableTo(type, target);
  const wrong = (result: ts.Expression | undefined, at: ts.Node): string | undefined => {
    if (unreachable(fn, declared!, checker, at)) return;
    const arms = result && unwrap(result);
    if (arms && ts.isConditionalExpression(arms) && declared !== fn)
      return wrong(arms.whenTrue, arms.whenTrue) ?? wrong(arms.whenFalse, arms.whenFalse);
    if (!result && defined) return;
    const given = result ? typeOf(checker.getTypeAtLocation(result)) : checker.getUndefinedType();
    const type = defined ? checker.getNonNullableType(given) : given;
    if (!fits(type) || standsForObject(type, target, checker)) return checker.typeToString(type);
    const plain = result && plainValue(result, target, checker);
    if (plain) return checker.typeToString(plain);
    if (result && !defined && !checker.isTypeAssignableTo(checker.getUndefinedType(), target))
      if (sources(result, checker, true).some((read) => unsetField(read, context))) return 'undefined';
    for (const inner of result ? results(result, checker, defined) : []) {
      const found = wrongResult(inner, context, seen);
      if (found) return found;
    }
  };
  const visit = (node: ts.Node): string | undefined =>
    ts.isReturnStatement(node)
      ? wrong(node.expression, node)
      : ts.isFunctionLike(node)
        ? undefined
        : ts.forEachChild(node, visit);
  if (!ts.isBlock(fn.body)) return wrong(fn.body, fn.body);
  // TypeScript also asks for a `return` if the declared result includes undefined.
  const allows = (type: ts.Type) => !awaits && checker.isTypeAssignableTo(checker.getUndefinedType(), type);
  // It does not ask if only the function itself allows undefined, and not its overload or the type of its variable.
  const own = declared !== fn && checker.getSignatureFromDeclaration(fn as ts.SignatureDeclaration);
  const empty = (type: ts.Type) => checker.isTypeAssignableTo(checker.getUndefinedType(), typeOf(type));
  const silent =
    own &&
    !unreachable(fn, declared!, checker) &&
    fn.flags & ts.NodeFlags.HasImplicitReturn &&
    empty(checker.getReturnTypeOfSignature(own)) &&
    !empty(target);
  const ends = !defined && (silent || (!allows(target) && endsWithout(fn, checker)));
  return visit(fn.body) ?? (ends ? 'undefined' : undefined);
}

/** The type errors of a file, also those that a comment such as `@ts-ignore` hides. */
export function typeErrors(source: ts.SourceFile, checker: ts.TypeChecker) {
  const file = source as ts.SourceFile & { checkJsDirective?: object };
  const { checkJsDirective } = file;
  file.checkJsDirective = undefined;
  try {
    return (checker as ts.TypeChecker & { getDiagnostics(file: ts.SourceFile): ts.Diagnostic[] }).getDiagnostics(file);
  } finally {
    file.checkJsDirective = checkJsDirective;
  }
}

/** Whether TypeScript reports that a function with a declared result can end without a `return`. */
function endsWithout(fn: ts.SignatureDeclaration, checker: ts.TypeChecker) {
  const type = fn.type ?? ts.getJSDocReturnType(fn);
  if (!type || !(fn.flags & ts.NodeFlags.HasImplicitReturn)) return false;
  return typeErrors(fn.getSourceFile(), checker).some(
    ({ code, start }) => (code === 2355 || code === 2366) && type.pos <= start! && start! <= type.end,
  );
}

/** Whether a node runs code that is not written in it, other than a built-in function. */
function runsCode(node: ts.Node, checker: ts.TypeChecker) {
  if (ts.isAwaitExpression(node) || ts.isYieldExpression(node) || ts.isTaggedTemplateExpression(node)) return true;
  if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return false;
  if (ts.isCallExpression(node) && marker(checker, node)) return false;
  const passesCode = node.arguments?.some(
    (arg) => !ts.isFunctionLike(arg) && checker.getTypeAtLocation(arg).getCallSignatures().length,
  );
  return passesCode || !builtIn(checker.getResolvedSignature(node)?.declaration);
}

/** The first node after a check of `read` and before `read` that can change the field. */
function undoing(read: ts.PropertyAccessExpression, checker: ts.TypeChecker): ts.Node | undefined {
  const name = read.getText();
  // ponytail: any use counts as a check, also if a real check follows the call. Few functions use the field, run other
  // code and then store the field, and a constant avoids it. Follow the control flow if that rejects too much.
  let used = false;
  let loop = read.pos;
  const visit = (node: ts.Node): ts.Node | undefined => {
    if (node.pos >= Math.max(loop, read.end)) return;
    // What a loop runs after the store comes before it in the next round.
    if (used && ts.isIterationStatement(node, false) && node.end >= read.end) loop = Math.max(loop, node.end);
    const inner = ts.forEachChild(node, visit);
    if (inner) return inner;
    const field = ts.isPropertyAccessExpression(node) && node.name.text === read.name.text ? node : undefined;
    if (field && field !== read && field.getText() === name) used = true;
    else if (used && node.end <= loop && ((field && field !== read && changed(field)) || runsCode(node, checker)))
      return node;
  };
  const body = ts.findAncestor(read, ts.isFunctionLike);
  return body && visit(body);
}

/** The type that the base class gives a field. `this.x = 1` in the constructor of a JavaScript class declares it again. */
function inherited(target: ts.Expression, checker: ts.TypeChecker) {
  if (!ts.isPropertyAccessExpression(target) || target.expression.kind !== ts.SyntaxKind.ThisKeyword) return;
  const cls = ts.findAncestor(target, ts.isClassLike);
  const own = cls && checker.getTypeAtLocation(cls);
  const base = own?.isClassOrInterface() ? checker.getBaseTypes(own)[0] : undefined;
  const field = base && checker.getPropertyOfType(base, target.name.text);
  return field && checker.getTypeOfSymbolAtLocation(field, target);
}

const textual = (type: ts.Type) =>
  (type.isUnion() ? type.types : [type]).some(({ flags }) => flags & ts.TypeFlags.StringLike);

/** The declared type of what an assignment writes. The type at the place itself is wider or narrower. */
function targetType(node: ts.Expression, checker: ts.TypeChecker): ts.Type | undefined {
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return targetType(node.expression, checker);
  const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
  if (symbol) return checker.getTypeOfSymbol(symbol);
  if (!ts.isElementAccessExpression(node)) return;
  const object = checker.getTypeAtLocation(node.expression);
  const key = checker.getTypeAtLocation(node.argumentExpression);
  const property = key.isStringLiteral() && checker.getPropertyOfType(object, key.value);
  return property ? checker.getTypeOfSymbol(property) : checker.getIndexTypeOfType(object, ts.IndexKind.Number);
}

/** How a value that TypeScript accepts for a type can be wrong. */
export function hiddenIn(
  node: ts.Node,
  value: ts.Expression,
  target: ts.Type,
  context: Context,
  /** Whether `+=` adds the value, so that a missing one gives a number or a string. */
  added = false,
) {
  const { checker } = context;
  const found: HiddenMisfit[] = [];
  const plain = plainValue(value, target, checker);
  if (plain)
    found.push({
      store: node,
      message: `a value of type ${checker.typeToString(plain)} is no object of type ${checker.typeToString(target)}`,
      nullable: false,
    });
  for (const result of results(value, checker, added)) {
    const type = wrongResult(result, context);
    if (type)
      found.push({
        store: node,
        message: `${result.value.getText()} has the type ${checker.typeToString(checker.getTypeAtLocation(result.value))}, but the function can return a value of type ${type}`,
        nullable: false,
      });
  }
  if (!added && !checker.isTypeAssignableTo(checker.getUndefinedType(), target))
    for (const read of sources(value, checker, true)) {
      const unset = unsetField(read, context);
      if (unset) found.push({ store: node, message: unset, nullable: false });
    }
  for (const read of sources(value, checker)) {
    const symbol = ts.isPropertyAccessExpression(read) && checker.getSymbolAtLocation(read.name);
    if (!symbol) continue;
    const declared = checker.getTypeOfSymbol(symbol);
    if (checker.isTypeAssignableTo(declared, target)) continue;
    if (!checker.isTypeAssignableTo(checker.getTypeAtLocation(read), target)) continue;
    const by = undoing(read as ts.PropertyAccessExpression, checker);
    if (!by) continue;
    const rest = (declared.isUnion() ? declared.types : [declared]).filter(({ flags }) => !(flags & ts.TypeFlags.Null));
    found.push({
      store: node,
      message: `${read.getText()} has the type ${checker.typeToString(declared)}`,
      by,
      nullable: rest.every((type) => checker.isTypeAssignableTo(type, target)),
    });
  }
  return found;
}

/**
 * The stores that can be wrong without a type error there. TypeScript keeps what a check says about a field, although
 * a call that follows can change the field, and it takes the declared result of a function for the one that it returns.
 */
export function hiddenMisfits(file: ts.SourceFile, context: Context) {
  const { checker } = context;
  const found: HiddenMisfit[] = [];
  const store = (node: ts.Node, value: ts.Expression, target: ts.Type, added = false) =>
    found.push(...hiddenIn(node, value, target, context, added));
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    // TypeScript accepts `mode += 'x'` for any type of strings, also for `'on' | 'off'`.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) {
      const type = targetType(node.left, checker);
      if (type && !checker.isTypeAssignableTo(checker.getBaseTypeOfLiteralType(type), type) && textual(type))
        found.push({
          store: node.left,
          message: `the result has the type string, not ${checker.typeToString(type)}`,
          nullable: false,
        });
    }
    if (ts.isPropertyDeclaration(node) && node.initializer)
      store(node, node.initializer, checker.getTypeAtLocation(node));
    if (ts.isBinaryExpression(node) && changed(node.left)) {
      // The other operators give a number for any operand, or a type error.
      const operator = node.operatorToken.getText();
      if (storing.has(operator) || operator === '+=')
        store(node.left, node.right, checker.getTypeAtLocation(node.left), operator === '+=');
      const type = inherited(node.left, checker);
      const value = checker.getTypeAtLocation(node.right);
      if (type && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && !checker.isTypeAssignableTo(value, type)) {
        const message = `the base class gives it the type ${checker.typeToString(type)}, not ${checker.typeToString(value)}`;
        found.push({ store: node.left, message, nullable: false });
      }
    }
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    if (changers.has(node.expression.name.text))
      for (const arg of node.arguments) {
        const target = checker.getContextualType(arg);
        if (target) store(node, arg, target);
      }
  };
  visit(file);
  return found;
}
