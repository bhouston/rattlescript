import { basename, resolve } from 'node:path';
import ts from 'typescript';
import { ambient, arms, canBeUnset, hidesNil, isClassField } from './class-fields.js';
import { nameOf, returnsGiven, hasOwnChanged } from './patches.js';
import { unwrap } from './constant-tables.js';
import { hasContractTag } from './contract-expression.js';
import { nilOf } from './declared-sorts.js';
import type { Diagnostic } from '@verifyscript/ir';
import { lostStatementType } from './jsdoc-numeric.js';
import { platformFile } from './library.js';
import { classInvariants, fieldMixin, isStaticMember } from './methods.js';
import { instanceClass, isPattern, literalKey, memberKey, wrapper } from './module-writes.js';
import { resolveSymbol } from './module-scope.js';
import { reachedCode, platformResizeObserver, type FieldRead } from './reached-code.js';
import { isGlobal, isVoidZero, namesOf } from './scopes.js';
import { location } from './unsupported.js';
import { commentReturnType, commentType } from './syntax.js';

// A constructor can read a field before it sets it. The field is undefined then, although its type does not say so, and
// TypeScript finds only a direct read. This walks through the code that `new` runs, in its order, also through the
// methods, getters and functions that it calls.

type Code = ts.FunctionLikeDeclaration & { body: ts.Node };
/** A function, and whether `this` is the new object in it. */
interface Run {
  code: Code;
  self: boolean;
  /** Another function can run instead of this one. */
  guess?: boolean;
  /** The others that can run instead, as in `a ? f : g`. */
  also?: Run[];
  /** Code that is found only by its type. What it sets does not count. */
  weak?: boolean;
  /** Leading arguments supplied by bind. */
  bound?: (Known | undefined)[];
  /** The expression that gets the result. */
  call?: ts.CallExpression;
  /** For each parameter, whether it certainly gets another object than the new one. */
  others?: boolean[];
  /** The base constructor is entered by an explicit super() with no arguments. */
  emptySuper?: boolean;
}
/**
 * What a value can be: the new object, one that is possibly another object in some call, a function, or a value such as
 * `{ c: this }` that can lead to the object. Only a store through the first one certainly sets a field.
 */
type Known = 'object' | 'maybe' | 'near' | Run;
const isObject = (value: Known | undefined) => value === 'object' || value === 'maybe';
/** A field, or a variable that holds what a field had before it was set. */
type Place = string | ts.Symbol;
/**
 * The fields that are set, and `certainly` those that a form sets that the walk follows exactly. For any other form the
 * walk assumes that it sets a field, so as not to reject a read after it. Undefined after `throw` or `return`, where
 * nothing runs.
 */
type Fields = Set<Place> | undefined;
const certainly = (key: string) => '=' + key;

const both = (a: Fields, b: Fields): Fields => (a && b ? new Set([...a].filter((key) => b.has(key))) : (a ?? b));
const copy = (fields: Fields): Fields => fields && new Set(fields);
const hasBody = (node: ts.Node | undefined): node is Code =>
  !!node && ts.isFunctionLike(node) && 'body' in node && !!node.body;
const constructorOf = (cls: ts.ClassLikeDeclaration) =>
  cls.members.find((m): m is ts.ConstructorDeclaration & Code => ts.isConstructorDeclaration(m) && !!m.body);
const isGenerator = (code: Code) => 'asteriskToken' in code && !!code.asteriskToken;
const isFunctionValue = (node: ts.Node | undefined): node is ts.ArrowFunction | ts.FunctionExpression =>
  !!node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));
/** Built-in objects that run a callback before the call returns. */
const runsCallback =
  /Array|Map|Set|Iterator|Iterable|^String$|^PromiseConstructor$|^ObjectConstructor$|^Reflect$|^JSON$/;

/** Built-in functions that run a callback and keep it nowhere. Those of an iterator run it later. */
const onlyRuns =
  /^(forEach|map|flatMap|filter|some|every|find(Last)?(Index)?|(toS|s)ort|reduce(Right)?|replace(All)?|Promise)$/;

/** Built-in functions that run a callback only after the code that runs now. */
const runsLater =
  /^(setTimeout|setInterval|setImmediate|requestAnimationFrame|requestIdleCallback|queueMicrotask|then|catch|finally)$/;

/** Built-in functions that read the fields of an argument. */
const readsArgument =
  /^(Object\.(values|entries|assign|getOwnPropertyDescriptors?)|Reflect\.get|JSON\.stringify|Array\.from|structuredClone|Number|String)$/;

/** The name of a field. TypeScript puts a number before a private one. */
const fieldName = (field: ts.Symbol) => field.name.replace(/^__#\d+@/, '');

/** Whether a type leaves out undefined. The type any is trusted, as in a store. */
const hasValue = (type: ts.Type) => !!(type.flags & ts.TypeFlags.Any) || !nilOf(type).undefined;

/** A class and its base classes, up to one that is built in or cannot be told. */
function lineage(cls: ts.ClassLikeDeclaration, checker: ts.TypeChecker) {
  const chain: ts.ClassLikeDeclaration[] = [];
  for (let at: ts.Declaration | undefined = cls; at && ts.isClassLike(at) && !chain.includes(at);) {
    chain.push(at);
    const base: ts.Expression | undefined = at.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)
      ?.types[0]?.expression;
    // The mixin only defines literal fields and cannot expose the receiver.
    const mixin: false | ReturnType<typeof fieldMixin> = base && ts.isClassDeclaration(at) && fieldMixin(base, at);
    if (mixin) {
      at = mixin.parent;
      continue;
    }
    // The type also finds the class behind another name, such as `const Base = class {}` or `space.Base`.
    at =
      base && !platformFile(at.getSourceFile())
        ? checker.getTypeAtLocation(base).getConstructSignatures()[0]?.getReturnType().symbol?.valueDeclaration
        : undefined;
  }
  return chain;
}

/**
 * The members that an interface of the same name adds to a class or one of its base classes, by name, each with the
 * class. A base class that is not in the chain is trusted to set its own. Undefined if there is no such interface.
 */
function mergedMembers(chain: ts.ClassLikeDeclaration[], checker: ts.TypeChecker) {
  let found: Map<string, ts.ClassLikeDeclaration> | undefined;
  const above = chain.at(-1)!.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
  const trusted = above && checker.getTypeAtLocation(above);
  for (const cls of chain)
    for (const d of (cls.name && checker.getSymbolAtLocation(cls.name)?.declarations) ?? []) {
      if (!ts.isInterfaceDeclaration(d)) continue;
      found ??= new Map();
      const bases = (d.heritageClauses ?? []).flatMap(({ types }) => types);
      const members = d.members.flatMap((m) => (m.name && checker.getSymbolAtLocation(m.name)) ?? []);
      for (const { name } of [
        ...members,
        ...bases.flatMap((base) => checker.getPropertiesOfType(checker.getTypeAtLocation(base))),
      ])
        if (!trusted?.getProperty(name)) found.set(name, cls);
    }
  return found;
}

/** Whether a type has values of several kinds, or can be nothing. The code of a method cannot tell that for a field. */
function severalKinds(type: ts.Type, checker: ts.TypeChecker): boolean {
  const { null: canBeNull, undefined: canBeUndefined } = nilOf(type);
  if (canBeNull || canBeUndefined || type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
  const base = checker.getBaseTypeOfLiteralType(type);
  return (
    base.isUnion() && !(base.flags & ts.TypeFlags.Boolean) && base.types.some((t) => !(t.flags & ts.TypeFlags.Object))
  );
}

const { ExclamationToken, EqualsEqualsToken, EqualsEqualsEqualsToken, ExclamationEqualsToken } = ts.SyntaxKind;
const { ExclamationEqualsEqualsToken, AmpersandAmpersandToken, BarBarToken, QuestionQuestionToken } = ts.SyntaxKind;
const equal = [EqualsEqualsToken, EqualsEqualsEqualsToken];
const unequal = [ExclamationEqualsToken, ExclamationEqualsEqualsToken];

const isAccess = (node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

/** The operators that store their right side as it is. */
const storing: ts.SyntaxKind[] = [
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
];

const isCalled = (node: ts.Node) => ts.isCallExpression(node.parent) && node.parent.expression === node;

/** Whether `node.x` throws if there is no value. */
function throws(node: ts.Node): boolean {
  const { parent } = node;
  if (wrapper(parent)) return throws(parent);
  return (isAccess(parent) || ts.isCallExpression(parent)) && parent.expression === node && !parent.questionDotToken;
}

/** A bare return on a missing field satisfies a trivial postcondition without a field assumption.
 * The caller and class invariants must not rely on any effects of this method. */
function emptyReturnGuard(code: Code) {
  if (!ts.isMethodDeclaration(code) || !code.body || code.type || code.parameters.length) return;
  const [tag, ...more] = ts.getJSDocTags(code);
  if (more.length || tag?.tagName.text !== 'ensures' || tag.comment !== 'true') return;
  const first = code.body.statements[0];
  if (!first || !ts.isIfStatement(first)) return;
  const { expression: test, thenStatement: exit } = first;
  if (
    !ts.isReturnStatement(exit) ||
    exit.expression ||
    !ts.isBinaryExpression(test) ||
    test.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    !ts.isPropertyAccessExpression(test.left) ||
    test.left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
    !(
      isVoidZero(test.right) ||
      (ts.isIdentifier(test.right) && test.right.text === 'undefined' && isGlobal(test.right))
    )
  )
    return;
  return test.left;
}

/** Whether the code around an expression only tests it, so that a missing value goes no further. */
function tested(node: ts.Node): boolean {
  const { parent } = node;
  if (wrapper(parent)) return tested(parent);
  if ((ts.isPropertyAccessExpression(parent) || ts.isCallExpression(parent)) && parent.expression === node) {
    // `this.x?.close()` gives undefined.
    let chain: ts.Node = parent;
    while (ts.isOptionalChain(chain.parent) && chain.parent.expression === chain) chain = chain.parent;
    return ts.isExpressionStatement(chain.parent) || tested(chain);
  }
  if (ts.isTypeOfExpression(parent)) return true;
  // These do nothing without a timer.
  if (ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && parent.arguments[0] === node)
    return /^clear(Timeout|Interval)$/.test(parent.expression.text) && isGlobal(parent.expression);
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ExclamationToken;
  if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent))
    return parent.expression === node;
  if (ts.isConditionalExpression(parent) || ts.isForStatement(parent)) return parent.condition === node;
  if (!ts.isBinaryExpression(parent)) return false;
  const { kind } = parent.operatorToken;
  if (equal.includes(kind) || unequal.includes(kind)) return true;
  if (
    [
      ts.SyntaxKind.LessThanToken,
      ts.SyntaxKind.LessThanEqualsToken,
      ts.SyntaxKind.GreaterThanToken,
      ts.SyntaxKind.GreaterThanEqualsToken,
    ].includes(kind)
  )
    return true;
  if (kind === AmpersandAmpersandToken) return tested(parent);
  // `this.x ??= 1`
  if (kind === ts.SyntaxKind.BarBarEqualsToken || kind === ts.SyntaxKind.QuestionQuestionEqualsToken)
    return parent.left === node;
  return (kind === BarBarToken || kind === QuestionQuestionToken) && (parent.left === node || tested(parent));
}

/** Whether a statement always waits, as in `await e;`, `const r = await e;` and `r = await e;`. */
function waits(node: ts.Node): boolean {
  const isAwait = (given: ts.Expression | undefined) => !!given && ts.isAwaitExpression(unwrap(given));
  if (ts.isVariableStatement(node)) return node.declarationList.declarations.some((d) => isAwait(d.initializer));
  if (!ts.isExpressionStatement(node)) return false;
  const e = unwrap(node.expression);
  return isAwait(ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken ? e.right : e);
}

/** Own enumerable defaults copied to data fields before the options object can escape. */
function copiedDefaults(loop: ts.ForInStatement, cls: ts.ClassLikeDeclaration, checker: ts.TypeChecker): string[] {
  const ctor = constructorOf(cls);
  const body = ctor?.body;
  const first = body?.statements[0];
  if (
    !body ||
    loop !== body.statements[1] ||
    !first ||
    !ts.isVariableStatement(first) ||
    cls.heritageClauses ||
    ctor.parameters.some((p) => !!p.initializer || !ts.isIdentifier(p.name)) ||
    cls.members.some((m) => ts.isPropertyDeclaration(m) && m.initializer)
  )
    return [];
  const list = first.declarationList;
  const local = list.declarations[0];
  const init = loop.initializer;
  if (
    !(list.flags & ts.NodeFlags.Const) ||
    list.declarations.length !== 1 ||
    !local ||
    !local.initializer ||
    !ts.isObjectLiteralExpression(local.initializer) ||
    !ts.isIdentifier(local.name) ||
    !ts.isVariableDeclarationList(init) ||
    !(init.flags & ts.NodeFlags.Const) ||
    init.declarations.length !== 1
  )
    return [];
  const key = init.declarations[0]!;
  const stmt =
    ts.isBlock(loop.statement) && loop.statement.statements.length === 1
      ? loop.statement.statements[0]!
      : loop.statement;
  if (
    !ts.isIdentifier(key.name) ||
    key.initializer ||
    !ts.isExpressionStatement(stmt) ||
    !ts.isBinaryExpression(stmt.expression)
  )
    return [];
  const { left, right, operatorToken } = stmt.expression;
  const isLocal = (node: ts.Expression, decl: ts.VariableDeclaration) =>
    ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration === decl;
  if (
    operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !isLocal(loop.expression, local) ||
    !ts.isElementAccessExpression(left) ||
    left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
    !isLocal(left.argumentExpression, key) ||
    !ts.isElementAccessExpression(right) ||
    !isLocal(right.expression, local) ||
    !isLocal(right.argumentExpression, key)
  )
    return [];
  const keys: string[] = [];
  let bare = false;
  for (const p of local.initializer.properties) {
    if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) return [];
    const name = p.name.text;
    if (name === '__proto__' && p.initializer.kind === ts.SyntaxKind.NullKeyword) {
      bare = true;
      continue;
    }
    if (
      !ts.isNumericLiteral(p.initializer) ||
      !cls.members.some(
        (m) =>
          ts.isPropertyDeclaration(m) &&
          !isStaticMember(m) &&
          ts.isIdentifier(m.name) &&
          m.name.text === name &&
          !m.modifiers?.length &&
          checker.getTypeAtLocation(m).flags === ts.TypeFlags.Number,
      )
    )
      return [];
    keys.push(p.name.text);
  }
  // An inherited enumerable key could trigger a setter during iteration.
  return bare ? keys : [];
}

/** A literal initial value and bound can settle the first test without simulating the loop. */
function enters(node: ts.ForStatement, checker: ts.TypeChecker): boolean {
  const { initializer, condition } = node;
  if (!condition || condition.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (
    !initializer ||
    !ts.isVariableDeclarationList(initializer) ||
    initializer.declarations.length !== 1 ||
    !ts.isBinaryExpression(condition)
  )
    return false;
  const { name, initializer: first } = initializer.declarations[0]!;
  const { left, operatorToken, right } = condition;
  if (
    !ts.isIdentifier(name) ||
    !first ||
    !ts.isNumericLiteral(first) ||
    !ts.isNumericLiteral(right) ||
    !ts.isIdentifier(left) ||
    !checker.getSymbolAtLocation(name) ||
    checker.getSymbolAtLocation(name) !== checker.getSymbolAtLocation(left)
  )
    return false;
  const start = Number(first.text);
  const bound = Number(right.text);
  return (
    (operatorToken.kind === ts.SyntaxKind.LessThanToken && start < bound) ||
    (operatorToken.kind === ts.SyntaxKind.LessThanEqualsToken && start <= bound) ||
    (operatorToken.kind === ts.SyntaxKind.GreaterThanToken && start > bound) ||
    (operatorToken.kind === ts.SyntaxKind.GreaterThanEqualsToken && start >= bound)
  );
}

/** Use the declared parameter union. Flow narrowing can depend on an unset field. */
function exhaustive(node: ts.SwitchStatement, checker: ts.TypeChecker): boolean {
  const { clauses } = node.caseBlock;
  if (clauses.some(ts.isDefaultClause)) return true;
  const access = ts.isPropertyAccessExpression(node.expression) ? node.expression : undefined;
  const parameter = access?.expression ?? node.expression;
  if (!ts.isIdentifier(parameter)) return false;
  const d = checker.getSymbolAtLocation(parameter)?.valueDeclaration;
  if (!d || !ts.isParameter(d) || !ts.isConstructorDeclaration(d.parent) || d.questionToken || d.initializer || !d.type)
    return false;
  const type = checker.getTypeFromTypeNode(d.type);
  if (!type.isUnion()) return false;
  const keys = new Set<string | number>();
  for (const c of clauses) {
    if (!ts.isCaseClause(c)) continue;
    if (ts.isStringLiteral(c.expression)) keys.add(c.expression.text);
    if (ts.isNumericLiteral(c.expression)) keys.add(Number(c.expression.text));
  }
  if (access && (access.questionDotToken || d.parent.body?.statements[0] !== node)) return false;
  return type.types.every((part) => {
    let t: ts.Type = part;
    if (access) {
      const prop = part.getProperty(access.name.text);
      const declared = prop?.valueDeclaration;
      if (
        !prop ||
        !declared ||
        !ts.isPropertySignature(declared) ||
        declared.questionToken ||
        !(ts.getCombinedModifierFlags(declared) & ts.ModifierFlags.Readonly)
      )
        return false;
      t = checker.getTypeOfSymbol(prop);
    }
    return (t.isStringLiteral() || t.isNumberLiteral()) && keys.has(t.value);
  });
}

/** Whether the statements around an expression always calculate it, in code that `within` is the body of. */
function always(node: ts.Node, within: ts.Node): boolean {
  let at = node;
  for (; !ts.isStatement(at); at = at.parent) {
    const { parent } = at;
    const calculates =
      wrapper(parent) ||
      // The walk visits both arms independently and intersects the fields guaranteed by them.
      ts.isConditionalExpression(parent) ||
      ts.isExpressionStatement(parent) ||
      ts.isReturnStatement(parent) ||
      (ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        parent.right === at) ||
      ts.isVariableDeclaration(parent) ||
      ts.isVariableDeclarationList(parent) ||
      ts.isVariableStatement(parent);
    if (!calculates) return false;
  }
  for (; at !== within; at = at.parent)
    if (!(
      ts.isStatement(at) ||
      ts.isBlock(at) ||
      ts.isCaseOrDefaultClause(at) ||
      ts.isCaseBlock(at) ||
      ts.isCatchClause(at)
    ))
      return false;
  return true;
}

const isNil = (given: ts.Expression) => {
  const node = unwrap(given);
  return node.kind === ts.SyntaxKind.NullKeyword || node.getText() === 'undefined' || isVoidZero(node);
};

/** The function or class element around a node that has its own `this`. */
const thisOf = (node: ts.Node) =>
  ts.findAncestor(node.parent, (at) => (ts.isFunctionLike(at) && !ts.isArrowFunction(at)) || ts.isClassElement(at));

/** Names of the built-in functions that set a field which they get as a value. */
const setsFields = /^(assign|defineProperty|defineProperties|Reflect)$/;
/** Whether a node names one of them, as in `Object.assign`, `Object['assign']`, `Reflect.set` and `assign`. */
function namesSetter(node: ts.Node): boolean {
  if (ts.isIdentifier(node)) return setsFields.test(node.text);
  if (!isAccess(node)) return false;
  const name = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
  if (!ts.isIdentifier(name) && !ts.isStringLiteralLike(name)) return false;
  return setsFields.test(name.text) || (name.text === 'set' && /\bReflect\W*$/.test(node.expression.getText()));
}

/** Whether a name is part of a call of such a function, or of another one of `Reflect`. */
function isSetterCall(node: ts.Node): boolean {
  const { parent } = node;
  if (!isAccess(parent)) return isCalled(node);
  return (parent.expression === node && !namesSetter(parent)) || isCalled(parent);
}

const { StringLike, NumberLike, BooleanLike, BigIntLike } = ts.TypeFlags;
const plainValue = StringLike | NumberLike | BooleanLike | BigIntLike;
/** Whether a type is one of functions, also `Function` and an interface that extends it. A class is none: it needs `new`. */
const isCallable = (type: ts.Type, checker: ts.TypeChecker): boolean =>
  type.isIntersection()
    ? type.types.some((one) => isCallable(one, checker))
    : type.getCallSignatures().length > 0 ||
      (!type.getConstructSignatures().length &&
        !!checker
          .getPropertyOfType(type, 'apply')
          ?.declarations?.some((d) => ts.isInterfaceDeclaration(d.parent) && d.parent.name.text.endsWith('Function')));
/** Whether a value of a type can be a function. The type any is trusted. */
function canBeFunction(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (type.isUnion()) return type.types.some((one) => canBeFunction(one, checker));
  if (isCallable(type, checker)) return true;
  // `T[K] & {}`, but not `string & { tag: 1 }`
  if (type.isIntersection()) return type.types.every((one) => canBeFunction(one, checker));
  const base = type.flags & ts.TypeFlags.Instantiable ? checker.getBaseConstraintOfType(type) : type;
  if (!base || base.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.NonPrimitive | ts.TypeFlags.Instantiable)) return true;
  if (base !== type) return canBeFunction(base, checker);
  return isOpen(type, checker);
}
/**
 * Whether a value of a type is certainly no object and no function, as null and a number.
 * A callback typed as returning void can still return an object.
 */
const isPlain = (type: ts.Type): boolean =>
  type.isUnion()
    ? type.types.every(isPlain)
    : !!(type.flags & (plainValue | ts.TypeFlags.Null | ts.TypeFlags.Undefined));
/** Whether a value of a type can be an object that is no function. */
function canBeObject(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (type.isUnion()) return type.types.some((one) => canBeObject(one, checker));
  const base = type.flags & ts.TypeFlags.Instantiable ? checker.getBaseConstraintOfType(type) : type;
  if (base && base !== type) return canBeObject(base, checker);
  const { Never, ESSymbolLike } = ts.TypeFlags;
  return !isPlain(type) && !(type.flags & (Never | ESSymbolLike)) && !isCallable(type, checker);
}
/** Whether a type names no member, as `object` and `Partial<T>`, so that an object of it can have any. No class is one. */
const isOpen = (type: ts.Type, checker: ts.TypeChecker) =>
  !!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive)) &&
  !checker.getPropertiesOfType(type).length &&
  !type.getConstructSignatures().length &&
  !checker.getIndexInfosOfType(type).length;
const isGeneric = (type: ts.Type): boolean =>
  !!(type.flags & ts.TypeFlags.Instantiable) || (type.isUnionOrIntersection() && type.types.some(isGeneric));

/**
 * The names of the fields that a call of such a function sets. `()` stands for any field that can get a function, and `*`
 * for one that the types do not show.
 */
function definedKeys(node: ts.CallExpression, checker: ts.TypeChecker): string[] {
  const callee = unwrap(node.expression);
  if (!namesSetter(callee)) return [];
  const [, first, second] = node.arguments;
  const several = /(assign|defineProperties)\W*$/.test(callee.getText());
  if (node.arguments[0] && ts.isSpreadElement(node.arguments[0])) return ['*', '()'];
  if (!several) {
    const key = first && checker.getTypeAtLocation(first);
    const keys = key?.isUnion() ? key.types : [key];
    if (keys.every((one) => one?.isStringLiteral())) return keys.map((one) => (one as ts.StringLiteralType).value);
    // `Reflect.set(o, key, f)`, `{ value: f }` and `{ get: () => f }`
    const type = second && checker.getTypeAtLocation(second);
    const given = ['value', 'get'].flatMap((name) => {
      const part = type?.getProperty(name);
      const of = part && checker.getTypeOfSymbol(part);
      return name === 'get' ? (of?.getCallSignatures().map((one) => one.getReturnType()) ?? []) : (of ?? []);
    });
    const types = given.length ? given : type ? [type] : [];
    const any = types.some((one) => one.flags & ts.TypeFlags.Any);
    return any || types.some((one) => canBeFunction(one, checker)) ? ['*', '()'] : ['*'];
  }
  // The type of `{ size: 1, ...more }` does not show that `more` can have any field, so each spread counts of its own.
  const seen = new Set<ts.Node>();
  const parts = (arg: ts.Expression): ts.Expression[] => {
    const source = unwrap(arg);
    if (seen.has(source)) return [arg];
    seen.add(source);
    if (ts.isConditionalExpression(source)) return [source.whenTrue, source.whenFalse].flatMap(parts);
    if (ts.isBinaryExpression(source)) return [source.left, source.right].flatMap(parts);
    const d = ts.isIdentifier(source) && resolveSymbol(source, checker)?.valueDeclaration;
    if (d && ts.isVariableDeclaration(d) && d.initializer) return [arg, ...parts(d.initializer)];
    if (!ts.isObjectLiteralExpression(source)) return [arg];
    const spreads = source.properties.filter(ts.isSpreadAssignment);
    return [arg, ...spreads.flatMap(({ expression }) => parts(expression))];
  };
  return node.arguments
    .slice(1)
    .flatMap(parts)
    .flatMap((arg) => {
      const given = checker.getTypeAtLocation(ts.isSpreadElement(arg) ? arg.expression : arg);
      const type = (ts.isSpreadElement(arg) && given.getNumberIndexType()) || given;
      const literal = ts.isObjectLiteralExpression(unwrap(arg));
      // An object does not have the methods of its class as fields.
      const own = checker
        .getPropertiesOfType(type)
        .filter(
          ({ valueDeclaration: d }) => !d || !ts.isMethodDeclaration(d) || ts.isObjectLiteralExpression(d.parent),
        );
      const index = type.getStringIndexType();
      const open =
        isGeneric(type) ||
        (!literal && isOpen(type, checker)) ||
        (index && (/defineProperties/.test(callee.getText()) || canBeFunction(index, checker)));
      return [...own.map(({ name }) => name), ...(literal && !open ? [] : ['*']), ...(open ? ['()'] : [])];
    });
}

/** A place that code stores something in: the value, if it is written there, and the object that gets the field. */
interface Write {
  at: ts.Node;
  value?: ts.Expression;
  target?: ts.Expression;
}

/**
 * The values that the code of a file gives each variable after its declaration, or undefined where it is not written
 * out, and by name the fields that it sets, with the names of `definedKeys`. `mixed` has the names of the fields that can
 * get an object that is not written there, as in `{ all: this }`, and `{}` if a field with an unknown name can.
 */
type Writes = Map<ts.Symbol | string, Write[]> & { mixed?: Set<string> };
const written = new WeakMap<ts.TypeChecker, Map<ts.SourceFile, Writes>>();
function writesOf(file: ts.SourceFile, checker: ts.TypeChecker): Writes {
  const files = written.get(checker) ?? new Map<ts.SourceFile, Writes>();
  written.set(checker, files);
  const cached = files.get(file);
  if (cached) return cached;
  const writes: Writes = new Map();
  const mixed = (writes.mixed = new Set<string>());
  files.set(file, writes);
  /** Note that a field gets a value. `at` has the type of one that is not written out. */
  const put = (name: string | undefined, value: ts.Expression | undefined, at?: ts.Node) => {
    if (value && isFresh(value)) return;
    if (name !== undefined) {
      const type = value && checker.getTypeAtLocation(unwrap(value));
      if (!type || !isPlain(type)) mixed.add(name);
    } else if (!value && !at) mixed.add('{}');
    else if (canBeObject(checker.getTypeAtLocation(value ?? at!), checker)) mixed.add('{}');
  };
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    const add = (key: ts.Symbol | string, value?: ts.Expression, target?: ts.Expression) => {
      const all = writes.get(key) ?? [];
      writes.set(key, all);
      all.push({ at: node, ...(value && { value }), ...(target && { target }) });
    };
    if (
      ts.isPropertyDeclaration(node) &&
      node.initializer &&
      ts.isClassLike(node.parent) &&
      node.parent.heritageClauses &&
      lineage(node.parent, checker).some(givesOther)
    )
      add(memberKey(node.name) ?? '()', node.initializer);
    if (ts.isPropertyAssignment(node)) put(memberKey(node.name), node.initializer);
    else if (ts.isPropertyDeclaration(node) && node.initializer) put(memberKey(node.name), node.initializer);
    else if (ts.isAccessor(node)) put(memberKey(node.name), undefined);
    else if (
      ts.isShorthandPropertyAssignment(node) ||
      (ts.isParameter(node) && ts.isParameterPropertyDeclaration(node, node.parent))
    )
      mixed.add(node.name.getText());
    else if (ts.isIdentifier(node) && node.text === 'fromEntries') mixed.add('{}');
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && setsFields.test(node.text) && !isSetterCall(node))
      add('*');
    // `Object.assign` that is not called there can get any object.
    if (isAccess(node) && namesSetter(node) && !isCalled(node)) add('()');
    // Another prototype gives the object other methods.
    if (
      (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      /^(?:setPrototypeOf|__proto__)$/.test(node.text) &&
      !ts.isPropertyAssignment(node.parent)
    ) {
      const { parent: callee } = node;
      const call = isAccess(callee) && ts.isCallExpression(callee.parent) && callee.parent;
      const to = call && call.expression === callee ? call.arguments[0] : undefined;
      add('()', undefined, to && !ts.isSpreadElement(to) ? to : undefined);
    }
    // `const { assign: set } = Object`
    if (ts.isBindingElement(node) && node.propertyName && namesSetter(node.propertyName)) add('()');
    if (ts.isCallExpression(node)) {
      const [first, descriptors] = node.arguments;
      if (descriptors && node.expression.getText() === 'Object.create') {
        if (ts.isObjectLiteralExpression(descriptors)) {
          for (const p of descriptors.properties) mixed.add((p.name && memberKey(p.name)) ?? '{}');
        } else mixed.add('{}');
      }
      const several = /assign\W*$/.test(node.expression.getText());
      // Not in `Object.assign(...list)` and `Reflect.set(o, k, f, other)`, which stores into the other object.
      const target = first && !ts.isSpreadElement(first) && (several || node.arguments.length < 4) ? first : undefined;
      for (const key of definedKeys(node, checker)) {
        add(key, undefined, target);
        // `Object.assign` only copies fields that other code has set.
        if (key !== '*' && key !== '()') mixed.add(key);
        else if (!several) mixed.add('{}');
      }
    }
    if (!ts.isIdentifier(node) && !isAccess(node)) return;
    let at: ts.Node = node;
    while (wrapper(at.parent)) at = at.parent;
    const { parent } = at;
    const assigned =
      ts.isBinaryExpression(parent) &&
      parent.left === at &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
    const counted =
      (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
      [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(parent.operator);
    if (!assigned && !counted && !isPattern(at)) return;
    const plain = assigned && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && !isPattern(parent);
    const value = plain ? parent.right : undefined;
    if (ts.isIdentifier(node)) {
      const symbol = resolveSymbol(node, checker);
      if (symbol) add(symbol, value);
      return;
    }
    if (ts.isPropertyAccessExpression(node)) {
      put(node.name.text, value);
      return add(node.name.text, value, node.expression);
    }
    const key = checker.getTypeAtLocation(node.argumentExpression);
    if (key.flags & ts.TypeFlags.NumberLike) return;
    const symbol = node.argumentExpression.getText();
    if (/^Symbol\.\w+$/.test(symbol)) add(`[${symbol}]`, value, node.expression);
    put(key.isStringLiteral() ? key.value : undefined, value, node);
    if (key.isStringLiteral()) return add(key.value, value, node.expression);
    const type = checker.getTypeAtLocation(value ?? node);
    const any = !!(type.flags & ts.TypeFlags.Any);
    // `o[k] = JSON.parse(text)` is trusted, unless the place is one for functions.
    const place = any ? checker.getTypeAtLocation(node) : type;
    if (place.flags & ts.TypeFlags.Any) add('*', value, node.expression);
    else if (!makesObject(value) && canBeFunction(place, checker)) add('()', value, node.expression);
    else if (any) add('*', value, node.expression);
  };
  visit(file);
  return writes;
}

/** Whether the constructor of a class can return another object. */
function givesOther(cls: ts.ClassLikeDeclaration): boolean {
  const returns = (node: ts.Node): boolean =>
    ts.isReturnStatement(node)
      ? !!node.expression
      : !ts.isFunctionLike(node) && !ts.isClassLike(node) && !!ts.forEachChild(node, returns);
  return cls.members.some((m) => ts.isConstructorDeclaration(m) && !!m.body && returns(m.body));
}

/** Whether an expression makes an object, so that it is no other one. */
function makesObject(given: ts.Expression | undefined): boolean {
  const node = given && unwrap(given);
  return !!node && (ts.isObjectLiteralExpression(node) || /^Object\.create\(null\)$/.test(node.getText()));
}

/** Whether an expression makes an object without the values of another one and without `this`. */
function isFresh(given: ts.Expression): boolean {
  const mixes = (node: ts.Node): boolean =>
    ts.isSpreadAssignment(node) || node.kind === ts.SyntaxKind.ThisKeyword || !!ts.forEachChild(node, mixes);
  return makesObject(given) && !mixes(given);
}

// Even a truthiness test can install an own undefined field through a getter.
const getters = new WeakMap<ts.SourceFile, Set<string>>();
function plainGuard(files: Iterable<ts.SourceFile>, key: string) {
  for (const file of files) {
    if (file.isDeclarationFile) continue;
    let keys = getters.get(file);
    if (!keys) {
      const seen = new Set<string>();
      const visit = (node: ts.Node): void => {
        if (ts.isGetAccessorDeclaration(node)) seen.add(memberKey(node.name) ?? '*');
        if (
          (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
          /^(?:definePropert(?:y|ies)|__defineGetter__)$/.test(node.text)
        )
          seen.add('*');
        ts.forEachChild(node, visit);
      };
      visit(file);
      keys = seen;
      getters.set(file, keys);
    }
    if (keys.has(key) || keys.has('*')) return false;
  }
  return true;
}

/** The names of fields in some files that can get an object that is not written there. */
const mixedNames = new WeakMap<Iterable<ts.SourceFile>, Set<string>>();
function mixedIn(files: Iterable<ts.SourceFile>, checker: ts.TypeChecker): Set<string> {
  const known =
    mixedNames.get(files) ??
    new Set([...files].flatMap((at) => (at.isDeclarationFile ? [] : [...writesOf(at, checker).mixed!])));
  mixedNames.set(files, known);
  return known;
}

/**
 * Whether an object that code stores into is certainly no other one: a literal, or a dictionary that is written as
 * `this.all`, `made.all` or `all` and that only literals make. Only the names decide, so each other form counts as any
 * object: an alias, a dictionary in another one, or one of a parameter.
 */
function isDictionary(to: ts.Expression, files: Iterable<ts.SourceFile>, checker: ts.TypeChecker): boolean {
  if (makesObject(to)) return true;
  const constant = (node: ts.Expression, makes: (value: ts.Expression) => boolean) => {
    const d = ts.isIdentifier(node) && resolveSymbol(node, checker)?.valueDeclaration;
    if (!d || d.getSourceFile().isDeclarationFile) return false;
    if (ts.isClassDeclaration(d)) return makes === isMade;
    if (!ts.isVariableDeclaration(d) || !(ts.getCombinedNodeFlags(d) & ts.NodeFlags.BlockScoped)) return false;
    if (writesOf(d.getSourceFile(), checker).get(resolveSymbol(node, checker)!)) return false;
    return !!d.initializer && makes(unwrap(d.initializer));
  };
  const isMade = (value: ts.Expression) => isFresh(value) || ts.isNewExpression(value);
  if (!ts.isPropertyAccessExpression(to)) return constant(to, isFresh);
  const holder = unwrap(to.expression);
  if (holder.kind !== ts.SyntaxKind.ThisKeyword && !constant(holder, isMade)) return false;
  const declared = checker.getSymbolAtLocation(to)?.declarations;
  if (!declared?.every((d) => !d.getSourceFile().isDeclarationFile && !ts.isTypeElement(d))) return false;
  const mixed = mixedIn(files, checker);
  return !mixed.has(to.name.text) && !mixed.has('{}');
}

/**
 * Whether a variable has the same value wherever its declaration ran: nothing writes to it again, or each write gives
 * it `this`, or one write gives it a function. Another value can differ from call to call, as `o` in
 * `(o) => { t = o; }`. A parameter has the value of its call.
 */
function isFixed(symbol: ts.Symbol, checker: ts.TypeChecker): boolean {
  const named = symbol.declarations?.filter(
    (d) => ts.isVariableDeclaration(d) || ts.isParameter(d) || ts.isBindingElement(d) || ts.isFunctionDeclaration(d),
  );
  const [d] = named ?? [];
  if (!d || named!.length > 1) return false;
  const writes = writesOf(d.getSourceFile(), checker).get(symbol) ?? [];
  if (!ts.isVariableDeclaration(d)) return !writes.length;
  if (!ts.isVariableDeclarationList(d.parent) || ts.isForOfStatement(d.parent.parent)) return false;
  // Another object can have written to a variable of the module.
  if (writes.some(({ value, at }) => !value || thisOf(at) !== thisOf(d))) return false;
  const values = [d.initializer, ...writes.map(({ value }) => value)].filter((value) => value && !isNil(value));
  if (values.length < 2 && (!values[0] || values[0] === d.initializer || isFunctionValue(values[0]))) return true;
  return values.every((value) => givesThis(value!, checker));
}

/** Literal keys passed to a local arrow that is only called directly, as in createRT(name, 'texturePositions'). */
function localKeys(node: ts.Node, checker: ts.TypeChecker) {
  if (!ts.isElementAccessExpression(node) || !ts.isIdentifier(node.argumentExpression)) return;
  const key = node.argumentExpression;
  const param = checker.getSymbolAtLocation(key)?.valueDeclaration;
  if (!param || !ts.isParameter(param) || !ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken)
    return;
  const fn = param.parent;
  if (!ts.isArrowFunction(fn) || ts.findAncestor(node, ts.isFunctionLike) !== fn) return;
  const decl = fn.parent;
  if (!ts.isVariableDeclaration(decl) || decl.initializer !== fn || !ts.isIdentifier(decl.name)) return;
  const list = decl.parent;
  if (
    !ts.isVariableDeclarationList(list) ||
    !(list.flags & ts.NodeFlags.Const) ||
    !ts.isVariableStatement(list.parent) ||
    !ts.isBlock(list.parent.parent)
  )
    return;
  const names = namesOf(node.getSourceFile());
  if (names.has('eval')) return;
  // Restrict every use to a subscript. Even a destructuring reassignment would invalidate the keys.
  for (const use of names.get(key.text) ?? []) {
    if (use === param.name || use.pos < fn.pos || use.end > fn.end) continue;
    if (!ts.isElementAccessExpression(use.parent) || use.parent.argumentExpression !== use) return;
  }
  const index = fn.parameters.indexOf(param);
  const keys = new Set<string>();
  for (const use of names.get(decl.name.text) ?? []) {
    if (use === decl.name) continue;
    const call = use.parent;
    if (!ts.isCallExpression(call) || call.expression !== use || call.arguments.some(ts.isSpreadElement)) return;
    const arg = call.arguments[index];
    if (!arg || !ts.isStringLiteral(arg)) return;
    keys.add(arg.text);
  }
  return keys.size ? keys : undefined;
}

/** A wrapper factory with no executable work except creating a closure. */
function returnsClosure(code: Code) {
  if (
    !ts.isFunctionDeclaration(code) ||
    code.asteriskToken ||
    ts.getCombinedModifierFlags(code) & ts.ModifierFlags.Async ||
    code.parameters.some((p) => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)
  )
    return false;
  const statements = code.body.statements;
  const last = statements.at(-1);
  return (
    !!last &&
    ts.isReturnStatement(last) &&
    !!last.expression &&
    (ts.isArrowFunction(last.expression) || ts.isFunctionExpression(last.expression)) &&
    statements
      .slice(0, -1)
      .every(
        (s) =>
          ts.isVariableStatement(s) &&
          s.declarationList.declarations.every((d) => ts.isIdentifier(d.name) && !d.initializer),
      )
  );
}

/** Whether a variable is a parameter or got its value from one, so that a function made in another call has another. */
function isOfCall(symbol: ts.Symbol | undefined, checker: ts.TypeChecker): boolean {
  const d = symbol?.valueDeclaration;
  if (!d || !ts.isVariableDeclaration(d)) return true;
  const from = (given: ts.Expression): boolean => {
    const node = unwrap(given);
    if (ts.isBinaryExpression(node)) return from(node.right);
    if (ts.isCallExpression(node) && isAccess(node.expression)) return from(node.expression.expression);
    // A function that is written there is the same code in each call.
    if (!ts.isIdentifier(node)) return node.kind !== ts.SyntaxKind.ThisKeyword && !isFunctionValue(node);
    const other = resolveSymbol(node, checker);
    // Only an earlier variable, so that this ends.
    return !other?.valueDeclaration || other.valueDeclaration.pos >= d.pos || isOfCall(other, checker);
  };
  const writes = writesOf(d.getSourceFile(), checker).get(symbol) ?? [];
  return [d.initializer, ...writes.map(({ value }) => value)].some((value) => value && !isNil(value) && from(value));
}

/** The function or class element around a node. */
const codeOf = (node: ts.Node) => ts.findAncestor(node.parent, (at) => ts.isFunctionLike(at) || ts.isClassElement(at));

/** `this`, or a constant for it. */
function givesThis(given: ts.Expression, checker: ts.TypeChecker): boolean {
  const node = unwrap(given);
  if (node.kind === ts.SyntaxKind.ThisKeyword) return true;
  const d = ts.isIdentifier(node) && resolveSymbol(node, checker)?.valueDeclaration;
  return (
    !!d &&
    ts.isVariableDeclaration(d) &&
    ts.isVariableDeclarationList(d.parent) &&
    !!(d.parent.flags & ts.NodeFlags.Const) &&
    !!d.initializer &&
    thisOf(d) === thisOf(node) &&
    unwrap(d.initializer).kind === ts.SyntaxKind.ThisKeyword
  );
}

interface EarlyRead {
  node: ts.Node;
  key: string;
}

const setInConstructor = (key: string) =>
  `with a statement such as this.${key} = … on every path through the constructor`;
const onlyInterface = (cls: string, key: string, type = '') =>
  `Only an interface says that ${cls} has the member ${key}${type}. Declare the field ${key} in the class`;
const undeclaredField = (cls: string, key: string) =>
  `${key} can be undefined in a new ${cls}, because only an interface declares it. Declare the field ${key} in the class with an initializer, or assign it ${setInConstructor(key)}`;

/** Why a field of a class at the top level of a file can have no value in a new object. */
export type UnsetField = (
  file: string,
  cls: string,
  key: string,
  /**
   * What reads the field: a proof, or code that copies the value. Code in the constructor of the class itself is
   * followed, so there only the reads at an unknown time count.
   */
  by?: 'copy' | 'making',
) => string | undefined;

/** No value from the derived object can reach a root consisting only of receiver-independent
 * methods. Keep the refusal for every override, computed member or possible field collision. */
function independentRoot(base: ts.ClassLikeDeclaration, derived: ts.ClassLikeDeclaration) {
  if (
    !ts.isClassDeclaration(base) ||
    !base.members.length ||
    base.heritageClauses ||
    ts.getDecorators(base)?.length ||
    classInvariants(base).length
  )
    return false;
  const keys = new Set<string>();
  for (const member of base.members) {
    if (
      !ts.isMethodDeclaration(member) ||
      !ts.isIdentifier(member.name) ||
      !member.body ||
      member.parameters.length ||
      ts.getDecorators(member)?.length ||
      /\b(?:this|super)\b/.test(member.getFullText())
    )
      return false;
    const [line] = member.body.statements;
    if (
      member.body.statements.length !== 1 ||
      !line ||
      !ts.isReturnStatement(line) ||
      !line.expression ||
      !(
        ts.isLiteralExpression(line.expression) ||
        line.expression.kind === ts.SyntaxKind.TrueKeyword ||
        line.expression.kind === ts.SyntaxKind.FalseKeyword
      )
    )
      return false;
    keys.add(member.name.text);
  }
  function collision(node: ts.Node): boolean {
    if (ts.isElementAccessExpression(node) || ts.isComputedPropertyName(node)) return true;
    if (ts.isPropertyAccessExpression(node) && keys.has(node.name.text)) return true;
    if (ts.isClassElement(node) && node.name && keys.has(memberKey(node.name) ?? '')) return true;
    return !!ts.forEachChild(node, collision);
  }
  return !collision(derived);
}

/**
 * The classes whose objects can have a field without a value because of a read in the constructor, each with that read,
 * and the fields that the constructor does not certainly set. An object of a derived class can stand for one of its base
 * class.
 */
export function earlyReads(files: Iterable<ts.SourceFile>, checker: ts.TypeChecker) {
  const found = new Map<ts.ClassLikeDeclaration, Diagnostic>();
  const fields = new Map<string, string>();
  const idOf = (file: string, cls: string | undefined, key: string) => [resolve(file), cls, key].join('\n');
  /** The members of the classes to which an interface adds an index signature, so that code can read any name. */
  const indexed = new Map<string, Set<string>>();
  /** The fields that code which the walk does not follow can read too early. */
  const exposed = new Map<string, string>();
  const left = new Map<ts.ClassLikeDeclaration, Map<string, string>>();
  /** Why a proof can use no field of a class. */
  const stopped = new Map<string, string>();
  let index: ReturnType<typeof reachedCode> | undefined;
  const reached = () => (index ??= reachedCode(files, checker, (file) => writesOf(file, checker)));
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isClassLike(node)) return;
    const chain = lineage(node, checker);
    const first = walk(node, chain, checker, files);
    const { unset: keys, members } = first;
    const certainRead =
      first.early ?? (first.waited ? walk(node, chain, checker, files, undefined, keys).early : undefined);
    const wide = certainRead ? undefined : walk(node, chain, checker, files, reached, keys);
    const early = certainRead ?? wide!.early;
    if (members && ts.isSourceFile(node.parent)) indexed.set(idOf(node.parent.fileName, node.name?.text, ''), members);
    for (const [key, message] of [...(wide?.abandoned ?? []), ...keys, ...(wide?.exposed ?? [])])
      for (const at of chain) {
        left.set(at, (left.get(at) ?? new Map<string, string>()).set(key, message));
        if (ts.isSourceFile(at.parent))
          for (const map of wide?.exposed.has(key) || wide?.abandoned.has(key) ? [exposed, fields] : [fields])
            map.set(idOf(at.parent.fileName, at.name?.text, key), message);
      }
    // Any field can get a value that this code calculates from the missing one.
    const [unknown] = wide?.exposed.values() ?? [];
    if (unknown && ts.isSourceFile(node.parent)) stopped.set(idOf(node.parent.fileName, node.name?.text, ''), unknown);
    if (!early) return;
    if (independentFields(chain, early.key)) chain.pop();
    const message = `\`${early.key}\` is read before the constructor sets it, so a field can be undefined although its type does not say so. Set \`${early.key}\` first`;
    for (const at of chain)
      if (
        !found.has(at) &&
        !at.getSourceFile().isDeclarationFile &&
        !(chain.length === 2 && at !== node && independentRoot(at, node))
      ) {
        found.set(at, { ...location(early.node), message });
        // An isolated check of a function has only the names of its classes.
        if (ts.isSourceFile(at.parent)) stopped.set(idOf(at.parent.fileName, at.name?.text, ''), message);
      }
  };
  for (const file of files) if (!file.isDeclarationFile) visit(file);
  const member = missingMembers(files, checker, left);
  const unset: UnsetField = (file, cls, key, by) => {
    if (by === 'making') return exposed.get(idOf(file, cls, key));
    const known = indexed.get(idOf(file, cls, ''));
    if (known && !known.has(key)) return onlyInterface(cls, key);
    return (
      (by ? undefined : stopped.get(idOf(file, cls, ''))) ??
      fields.get(idOf(file, cls, key)) ??
      member.named(file, cls, key)
    );
  };
  return { early: found, unset, member: member.of, uninitialized: member.uninitialized };
}

// A derived class can copy an unset field into one of its own fields without changing
// the independent, initialized data read by its base. Check every store, not just the
// first early read. Unknown members, overrides and escapes keep the usual rejection.
function independentFields(chain: ts.ClassLikeDeclaration[], key: string) {
  const [child, base] = chain;
  if (
    chain.length !== 2 ||
    !base ||
    !child ||
    base.heritageClauses ||
    chain.some((cls) => !ts.isClassDeclaration(cls) || !!ts.getDecorators(cls)?.length || !!classInvariants(cls).length)
  )
    return false;
  const literal = (e: ts.Expression) =>
    ts.isNumericLiteral(e) ||
    ts.isStringLiteralLike(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword;
  const named = (e: ts.Expression, fields: Set<string>) =>
    ts.isPropertyAccessExpression(e) && e.expression.kind === ts.SyntaxKind.ThisKeyword && fields.has(e.name.text);
  const roots = new Set<string>();
  const fields = new Set<string>();
  for (const m of base.members) {
    if (
      !m.name ||
      !ts.isIdentifier(m.name) ||
      roots.has(m.name.text) ||
      (ts.canHaveModifiers(m) && ts.getModifiers(m)?.length) ||
      (ts.canHaveDecorators(m) && ts.getDecorators(m)?.length)
    )
      return false;
    roots.add(m.name.text);
    if (ts.isPropertyDeclaration(m) && m.initializer && literal(m.initializer)) fields.add(m.name.text);
    else if (!ts.isMethodDeclaration(m)) return false;
  }
  if (!fields.size || roots.has(key)) return false;
  for (const m of base.members) {
    if (!ts.isMethodDeclaration(m)) continue;
    const line = m.body?.statements[0];
    if (
      !line ||
      m.body!.statements.length !== 1 ||
      m.parameters.length ||
      !ts.isReturnStatement(line) ||
      !line.expression ||
      !(literal(line.expression) || named(line.expression, fields))
    )
      return false;
  }
  const own = new Set<string>();
  for (const m of child.members) {
    if (ts.isConstructorDeclaration(m)) continue;
    if (
      !ts.isPropertyDeclaration(m) ||
      m.modifiers?.length ||
      !ts.isIdentifier(m.name) ||
      roots.has(m.name.text) ||
      m.name.text in Object.prototype ||
      own.has(m.name.text)
    )
      return false;
    own.add(m.name.text);
  }
  if (!own.has(key)) return false;
  const local = (value: ts.Expression) => literal(value) || named(value, own);
  for (const m of child.members) {
    if (ts.isPropertyDeclaration(m)) {
      if (m.initializer && !local(m.initializer)) return false;
      continue;
    }
    if (!ts.isConstructorDeclaration(m) || !m.body || m.parameters.length || m.modifiers?.length) return false;
    for (const line of m.body.statements) {
      if (!ts.isExpressionStatement(line)) return false;
      const expr = line.expression;
      if (ts.isCallExpression(expr) && expr.expression.kind === ts.SyntaxKind.SuperKeyword && !expr.arguments.length)
        continue;
      if (
        !ts.isBinaryExpression(expr) ||
        expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !named(expr.left, own) ||
        !local(expr.right)
      )
        return false;
    }
  }
  return true;
}

/** Expressions that can hold an object which was made elsewhere. The others contain such an expression. */
const holdsObject = (node: ts.Node): node is ts.Expression =>
  ts.isIdentifier(node) ||
  node.kind === ts.SyntaxKind.ThisKeyword ||
  isAccess(node) ||
  ts.isCallExpression(node) ||
  ts.isNewExpression(node);

/**
 * The members of interfaces and of types such as `{ x: number }` that can be missing, because the code uses an object of
 * a class as one of the type, and the constructor of the class can leave the field without a value.
 */
function missingMembers(
  files: Iterable<ts.SourceFile>,
  checker: ts.TypeChecker,
  left: ReadonlyMap<ts.ClassLikeDeclaration, ReadonlyMap<string, string>>,
) {
  const keys = new Map([...left.values()].flatMap((fields) => [...fields]));
  let missing: Map<ts.Node, string> | undefined;
  const find = () => {
    const found = new Map<ts.Node, string>();
    const uses = new Map<ts.Type, Set<ts.Type>>();
    const use = (given: ts.Type, to: ts.Type): void => {
      const from = checker.getBaseConstraintOfType(given) ?? given;
      if (from === to || uses.get(from)?.has(to)) return;
      if (from.isUnion()) return from.types.forEach((type) => use(type, to));
      if (to.isUnionOrIntersection()) return to.types.forEach((type) => use(from, type));
      if (!(from.flags & to.flags & ts.TypeFlags.Object || from.isIntersection())) return;
      uses.set(from, (uses.get(from) ?? new Set()).add(to));
      // The elements of an array, and what a `Map` or a `Promise` holds.
      const [a, b] = [from, to].map((type) =>
        (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
          ? checker.getTypeArguments(type as ts.TypeReference)
          : [],
      );
      if (a!.length === b!.length) a!.forEach((type, i) => use(type, b![i]!));
    };
    const visit = (node: ts.Node): void => {
      if (holdsObject(node) && !ts.isExpressionStatement(node.parent)) {
        const to = checker.getContextualType(node);
        if (to) use(checker.getTypeAtLocation(node), to);
      }
      ts.forEachChild(node, visit);
    };
    for (const file of files) if (!file.isDeclarationFile) visit(file);
    const why = (type: ts.Type, key: string): string | undefined => {
      if (type.isIntersection()) return type.types.map((part) => why(part, key)).find(Boolean);
      const cls = type.symbol?.valueDeclaration;
      if (cls && ts.isClassLike(cls)) return left.get(cls)?.get(key);
      const declaration = type.getProperty(key)?.valueDeclaration;
      return declaration && found.get(declaration);
    };
    // An object can get a type in more than one step.
    for (let size = -1; size !== found.size;) {
      size = found.size;
      for (const [from, types] of uses)
        for (const key of keys.keys()) {
          const message = why(from, key);
          if (!message) continue;
          for (const to of types) {
            const property = to.getProperty(key);
            const at = property?.valueDeclaration;
            if (!at || !ts.isPropertySignature(at) || found.has(at) || property.flags & ts.SymbolFlags.Optional)
              continue;
            if (hasValue(checker.getTypeOfSymbol(property))) found.set(at, message);
          }
        }
    }
    return found;
  };
  const of = (declaration: ts.Node) => {
    const name = ts.isPropertySignature(declaration) && memberKey(declaration.name);
    return name && keys.has(name) ? (missing ??= find()).get(declaration) : undefined;
  };
  const sources = new Map([...files].map((file) => [resolve(file.fileName), file]));
  /** A member of an interface or a type alias that a file names. */
  const named: UnsetField = (path, name, key) => {
    const file = keys.has(key) && sources.get(resolve(path));
    if (!file) return;
    let symbol = checker
      .getSymbolsInScope(file, ts.SymbolFlags.Type | ts.SymbolFlags.Alias)
      .find((s) => s.name === name);
    symbol &&= checker.getExportSymbolOfSymbol(symbol);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol && checker.getDeclaredTypeOfSymbol(symbol).getProperty(key)?.valueDeclaration;
    return declaration && of(declaration);
  };
  return { of, named, uninitialized: keys };
}

/**
 * The first read of a field of a new object of a class that may not be set yet, and the fields that `new` can leave,
 * each with a message. The first walk follows only names and calls that are sure. A `wide` one also follows what can
 * happen, such as each value that a variable can have. Only its early read counts, so it can only reject more.
 * After an `await`, only the fields in `late` count as set: those that `new` can leave. Without `late`, all do.
 */
function walk(
  cls: ts.ClassLikeDeclaration,
  chain: ts.ClassLikeDeclaration[],
  checker: ts.TypeChecker,
  files: Iterable<ts.SourceFile>,
  reached?: () => ReturnType<typeof reachedCode>,
  late?: ReadonlyMap<string, string>,
): {
  waited: boolean;
  early?: EarlyRead;
  unset: Map<string, string>;
  exposed: Map<string, string>;
  abandoned: Map<string, string>;
  members?: Set<string>;
} {
  const wide = !!reached;
  let waited = false;
  const fields = new Set<string>();
  const promised = new Set<string>();
  /** Fields without a type that get a value which can be undefined, such as an optional parameter. */
  const optional = new Set<string>();
  /** A field and the field of another object that it copies. TypeScript gives such a circular value the type undefined. */
  const copies: [to: string, from: string][] = [];
  const type = checker.getTypeAtLocation(cls);
  // The name of a class expression has the type of the constructor.
  const instance = ts.isClassExpression(cls) ? type.getConstructSignatures()[0]?.getReturnType() : type;
  // TypeScript does not count a store as a declaration if the class declares the field, or with `??=`.
  const stores: { name: ts.MemberName | ts.StringLiteralLike; store: ts.BinaryExpression }[] = [];
  const collect = (node: ts.Node): void => {
    // TypeScript drops a @type after the opening brace. A bare this.x statement still gives x no value,
    // even when the field is missing from the instance type altogether.
    if (ts.isExpressionStatement(node) && isAccess(node.expression) && node.flags & ts.NodeFlags.JavaScriptFile) {
      const access = node.expression;
      const key = ts.isPropertyAccessExpression(access) ? access.name.text : literalKey(access.argumentExpression);
      if (key !== undefined && !instance?.getProperty(key) && lostStatementType(node)) {
        const owner = instanceClass(access.expression);
        if (owner && chain.includes(owner)) {
          const member = ts.findAncestor(node, ts.isClassElement)!;
          if (!ts.isClassStaticBlockDeclaration(member) && !isStaticMember(member)) fields.add(key);
        }
      }
    }
    if (ts.isBinaryExpression(node) && storing.includes(node.operatorToken.kind)) {
      const left = unwrap(node.left);
      const name = ts.isElementAccessExpression(left)
        ? left.argumentExpression
        : ts.isPropertyAccessExpression(left) && left.name;
      if (name && (ts.isMemberName(name) || ts.isStringLiteralLike(name))) stores.push({ name, store: node });
    }
    ts.forEachChild(node, collect);
  };
  for (const c of chain) if (!ambient(c)) collect(c);
  const merged = mergedMembers(chain, checker);
  /** Merged members without a field in the class, and those whose type a method cannot tell. */
  const undeclared = new Set<string>();
  const unclear = new Map<string, string>();
  const inChain = (d: ts.Node) => {
    const owner = ts.findAncestor(d, ts.isClassLike);
    return !!owner && chain.includes(owner);
  };
  for (const property of instance ? checker.getPropertiesOfType(instance) : []) {
    const written = property.declarations?.find(inChain);
    const adds = !written && merged?.get(property.name);
    if (adds && !ambient(adds)) {
      const { name } = property;
      const type = checker.getTypeOfSymbol(property);
      fields.add(name);
      undeclared.add(name);
      if (severalKinds(type, checker))
        unclear.set(name, onlyInterface(nameOf(adds), name, `, with the type ${checker.typeToString(type)}`));
      continue;
    }
    // The declaration of an interface with the name of the class can come first.
    const d = written ?? property.valueDeclaration;
    // In JavaScript, a statement `this.x;` with a type declares the field, and gives it no value.
    if (!d || !(isClassField(d) || isAccess(d)) || property.flags & ts.SymbolFlags.Optional) continue;
    // A base class that is not in the chain is trusted to set its fields, and so is one without a source.
    const owner = ts.findAncestor(d, ts.isClassLike)!;
    // A statement `C.prototype.x;` is outside the class, and gives no value either.
    const onPrototype = property.declarations!.every(
      (one) =>
        isAccess(one) && ts.isExpressionStatement(one.parent) && one.expression.kind !== ts.SyntaxKind.ThisKeyword,
    );
    if (!onPrototype && (!chain.includes(owner) || ambient(owner))) continue;
    const given = (ts.isBinaryExpression(d) || isAccess(d) ? undefined : d.type) ?? commentType(d);
    const declared = given && checker.getTypeFromTypeNode(given);
    if (declared && (declared.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || nilOf(declared).undefined)) continue;
    const key = fieldName(property);
    fields.add(key);
    const own: ts.BinaryExpression[] = (property.declarations ?? []).filter(ts.isBinaryExpression);
    for (const { name, store } of declared ? [] : stores)
      if (name.text === key && !own.includes(store) && checker.getSymbolAtLocation(name)?.valueDeclaration === d)
        own.push(store);
    for (const { right } of declared ? [] : own) {
      const stored = checker.getTypeAtLocation(right);
      // Such a field is never used as a number, and `this.data.count` throws without a value.
      const nilOrObject = ts.TypeFlags.Object | ts.TypeFlags.Null | ts.TypeFlags.Undefined;
      if (stored.isUnion() && stored.types.every(({ flags }) => flags & nilOrObject)) continue;
      for (const value of arms(right)) {
        const got = checker.getTypeAtLocation(value);
        if (hasValue(got)) continue;
        const from = checker.getSymbolAtLocation(value);
        const source = from?.valueDeclaration;
        const circular = !!(got.flags & ts.TypeFlags.Undefined) && !!source && ts.isBinaryExpression(source);
        if (circular && chain.includes(ts.findAncestor(source, ts.isClassLike)!)) copies.push([key, fieldName(from!)]);
        else optional.add(key);
      }
    }
    // A class that objects are made of has another declaration.
    if (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Abstract) promised.add(key);
  }
  const adds = merged && instance && checker.getIndexInfosOfType(instance).length;
  const members = adds ? new Set(checker.getPropertiesOfType(instance).map(fieldName)) : undefined;
  if (!fields.size)
    return { waited, abandoned: new Map(), exposed: new Map(), unset: new Map(), ...(members && { members }) };

  let found: EarlyRead | undefined;
  /** The fields that code which the walk does not follow can read before they are set, each with a message. */
  const exposed = new Map<string, string>();
  // A throw can leave the object in the hands of another function even though new returns no value.
  const abandoned = new Map<string, string>();
  let caught = false;
  let set: Fields = new Set();
  const names = new Map<ts.Symbol, Known>();
  const contents = new Map<string, Known>();
  /** Whether a variable of the module or a static field holds the object, so that any code can reach it. */
  let escaped = false;
  /** Whether other code can have the object. The walk understands only the uses of `this` that `keeps` lists. */
  let leaked = false;
  /** The functions made so far that use the object. Other code can run them. */
  const capturing = new Set<ts.Node>();
  /** Whether one of them is anywhere but in `keptIn`: the fields of the object, constants and parameters that hold one. */
  let released = false;
  /** Whether a built-in function runs one of them later, also if the constructor throws. */
  let scheduled = false;
  const keptIn = new Set<ts.Symbol | string>();
  /** The parameters of the code that runs which certainly have another object. */
  let strangers = new Set<ts.Symbol>();
  /** Variables that got the value of a field before it was set. */
  const held = new Map<ts.Symbol, string>();
  // A present fallback local need not have got its value from the missing field.
  const fallbackLocals = new Set<ts.Symbol>();
  const running = new Set<ts.Node>();
  const argumentsOf = new Map<ts.Node, (Known | undefined)[]>();
  const recursive = new Map<Code, Set<string>>();
  // A function stored in a field can run later even after that field also got another value.
  const callbacks = new Map<ts.Symbol | string, Map<Code, Run>>();
  const getters = new Map<string, Run>();
  const setters = new Map<string, Run>();
  const callbackKey = (access: ts.PropertyAccessExpression | ts.ElementAccessExpression) => {
    const key = keyOf(access);
    if (key === undefined) return;
    const property = checker.getSymbolAtLocation(access);
    if (property) return property;
    // Even an object of type any can have properties assigned and called in the same scope.
    const owner = unwrap(access.expression);
    const variable = ts.isIdentifier(owner) && symbolOf(owner)?.valueDeclaration;
    return variable ? [variable.getSourceFile().fileName, variable.pos, key].join(':') : key;
  };
  /** The body of the code that runs, if it certainly runs on the new object. */
  let body: ts.Node | undefined;
  /** A synchronous method called as a statement, whose return value the caller discards. */
  let discarded: Code | undefined;
  /** Whether a member that is checked runs. Its proof takes in the code of the members that it calls. */
  let checked = false;
  let emptyReturn: ts.Node | undefined;
  /** The unmodified parameter of a setter called with a value known to be present. */
  let setterValue: ts.Symbol | undefined;
  const invariant = chain.some((at) => ts.isClassDeclaration(at) && classInvariants(at).length > 0);
  /** Whether a member has a contract, or has to keep the invariant of its class. */
  const isChecked = (code: ts.Node) =>
    hasContractTag(code) ||
    (invariant && !ts.isConstructorDeclaration(code) && chain.includes(code.parent as ts.ClassLikeDeclaration));
  /** The members that are fields of the object, so not the methods of the class. */
  const replaced = new Set<string>();
  /** A calculated write to the new object can supply any method. */
  let patched = false;
  /** Those that a statement of the constructor itself sets. */
  const placed = new Set<string>();
  const deleted = new Set<string>();
  const sources = new Set(chain.map((at) => at.getSourceFile()));
  const surely = (node: ts.Node) => !!body && always(node, body);
  /** Fields that get a value such as `undefined!`, with its text. */
  const hidden = new Map<string, string>();
  /** Whether a field gets a value that its type does not have. It counts as not set then. */
  const hides = (key: string, value: ts.Expression) => {
    const property = fields.has(key) && instance && checker.getPropertyOfType(instance, key);
    if (!property) return false;
    const type = checker.getTypeOfSymbol(property);
    const seen = new Set<ts.Node>();
    const missing = (given: ts.Expression): boolean => {
      if (seen.has(given)) return false;
      seen.add(given);
      if (hidesNil(given, type, checker)) return true;
      return arms(given).some((node) => {
        const d = ts.isIdentifier(node) && symbolOf(node)?.valueDeclaration;
        return (
          !!d &&
          ts.isVariableDeclaration(d) &&
          !!d.initializer &&
          !!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) &&
          missing(d.initializer)
        );
      });
    };
    if (!missing(value)) return false;
    hidden.set(key, value.getText());
    set?.delete(key);
    set?.delete(certainly(key));
    return true;
  };
  // A later call can see the object through a new variable or field, or call a new function.
  // Invalidate cached calls only for a new possibility, never for a new instance of the same closure.
  const seenValues = new Map<ts.Symbol | string, Set<ts.Node | string>>();
  let revision = 0;
  function remember(place: ts.Symbol | string, value: Known | undefined) {
    if (!wide || !value) return;
    const seen = seenValues.get(place) ?? new Set<ts.Node | string>();
    seenValues.set(place, seen);
    const size = seen.size;
    if (typeof value === 'object') {
      seen.add(value.code);
      for (const other of value.also ?? []) seen.add(other.code);
    } else seen.add(value);
    if (seen.size !== size) revision++;
  }
  const done = new Map<ts.Node, Map<string, { fields: Fields }>>();
  // The states at each `return` of the code that runs, and at each `break` of its loops.
  let exits: Fields[] = [];
  let breaks: { label?: string; states: Fields[] }[] = [];

  const missing = (key: Place) => !!set && !set.has(key) && (typeof key !== 'string' || fields.has(key));
  /** Functions that give an object without the fields of a field that is not set. */
  const spreading = new Map<Code, string>();
  /**
   * Whether an object literal spreads a value that can be undefined by its type, as in `{ size: 1, ...o.options }`, which
   * adds no fields then. The literal has to fit without them. TypeScript errors can be suppressed, and an isolated check
   * leaves out those of code without a contract, so this compares the types itself. A proof takes the field as set, so
   * no code with a contract can do this.
   */
  function spreads(node: ts.Node, key: string): boolean {
    const spread = node.parent;
    if (checked || invariant || !ts.isSpreadAssignment(spread)) return false;
    const type = checker.getTypeAtLocation(node);
    if (!type.isUnion() || !type.types.some(({ flags }) => flags & ts.TypeFlags.Undefined)) return false;
    const to = resultType(spread.parent, key);
    // Of a union, or of a type parameter, the required fields are not known.
    const parts = to?.isIntersection() ? to.types : [to];
    if (!to || !parts.every((part) => part && part.flags & ts.TypeFlags.Object)) return false;
    /** The fields that have a value. Another spread can replace each one before it, also with undefined. */
    let given = new Set<string>();
    for (const p of spread.parent.properties) {
      if (p === spread) continue;
      if (ts.isSpreadAssignment(p)) {
        const value = checker.getTypeAtLocation(p.expression);
        const kept = nilOf(value).undefined ? [] : checker.getPropertiesOfType(value);
        given = new Set(kept.filter((f) => !nilOf(checker.getTypeOfSymbol(f)).undefined).map((f) => f.name));
      } else if (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) {
        const value = checker.getTypeAtLocation(ts.isPropertyAssignment(p) ? p.initializer : p.name);
        const name = memberKey(p.name);
        // A calculated key can replace any property.
        if (name === undefined) return false;
        if (!nilOf(value).undefined) given.add(name);
      } else return false;
    }
    // The field can have a value on another path. TypeScript accepts one such as `{ size: undefined }` for `{ size?: number }`.
    const canClear = (value: ts.Type, name: string) => {
      const field = checker.getPropertyOfType(value, name);
      return !!field && nilOf(checker.getTypeOfSymbol(field)).undefined;
    };
    const values = type.types.filter(({ flags }) => !(flags & ts.TypeFlags.Undefined));
    if (!values.every((value) => value.flags & ts.TypeFlags.Object && !checker.getIndexInfosOfType(value).length))
      return false;
    return checker
      .getPropertiesOfType(to)
      .every(
        ({ flags, name }) =>
          flags & ts.SymbolFlags.Optional || (given.has(name) && !values.some((value) => canClear(value, name))),
      );
  }
  /** The type of the field, or of the declared result of a function, that directly gets a value which fits it. */
  function resultType(node: ts.Expression, key: string): ts.Type | undefined {
    const { parent } = node;
    if (ts.isParenthesizedExpression(parent) && !ts.getJSDocTags(parent).length) return resultType(parent, key);
    const field = ts.isPropertyDeclaration(parent)
      ? parent.name
      : ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        isAccess(parent.left) &&
        ts.isExpressionStatement(parent.parent) &&
        parent.left;
    const code = ts.isReturnStatement(parent) ? ts.findAncestor(parent, ts.isFunctionLike) : parent;
    let to: ts.Type | undefined;
    if (field) to = checker.getTypeAtLocation(field);
    else if (
      hasBody(code) &&
      (ts.isFunctionDeclaration(code) || isFunctionValue(code)) &&
      (code.body === node || ts.isReturnStatement(parent)) &&
      (code.type ?? commentReturnType(code)) &&
      !isGenerator(code) &&
      !(ts.getCombinedModifierFlags(code) & ts.ModifierFlags.Async)
    ) {
      const signature = checker.getSignatureFromDeclaration(code);
      to = signature && checker.getReturnTypeOfSignature(signature);
      // Each call of the function has to store the result where it fits too.
      spreading.set(code, key);
    }
    const from = checker.getTypeAtLocation(node);
    if (to && !((to.flags | from.flags) & ts.TypeFlags.Any) && checker.isTypeAssignableTo(from, to)) return to;
  }
  const read = (node: ts.Node, place: Place) => {
    if (!missing(place) || node === emptyReturn) return;
    if (spreads(node, typeof place === 'string' ? place : held.get(place)!)) return;
    if (throws(node)) {
      set!.add(place);
      return;
    }
    const key = typeof place === 'string' ? place : held.get(place)!;
    // A proof takes the field as set, so that the code behind the test seems to be unreachable.
    const code =
      tested(node) &&
      ts.findAncestor(
        node,
        (n) =>
          ts.isClassElement(n) ||
          ((ts.isFunctionDeclaration(n) || ts.isVariableStatement(n)) && ts.isSourceFile(n.parent)),
      );
    if (!code || checked || isChecked(code)) found ??= { node, key };
  };
  const readAll = (node: ts.Node) => {
    // `this[key]()` throws if the field that it calls is missing. This says nothing about the other fields.
    if (!throws(node)) fields.forEach((key) => read(node, key));
  };
  /** The member with a name, and of an accessor pair the getter, unless that is skipped. */
  const member = (key: string, from = 0, skip = ts.SyntaxKind.SetAccessor) => {
    for (const at of chain.slice(from))
      for (const m of at.members)
        if (
          m.name &&
          m.kind !== skip &&
          !isStaticMember(m) &&
          memberKey(m.name) === key &&
          !(ts.isMethodDeclaration(m) && !m.body)
        )
          return m;
  };
  const literal = (node: ts.Expression) => {
    const value = unwrap(node);
    if (ts.isStringLiteralLike(value) || ts.isNumericLiteral(value)) return value.text;
    const type = checker.getTypeAtLocation(value);
    return type.isStringLiteral() || type.isNumberLiteral() ? String(type.value) : undefined;
  };
  const keyOf = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression) => {
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    return literal(node.argumentExpression);
  };
  /** The variable that a name reads, also in `{ x }`. */
  const symbolOf = (node: ts.Identifier) => resolveSymbol(node, checker);
  /** Whether the new object also has a type, such as `{ x: number }`. */
  const fits = (type: ts.Type) => wide && !!instance && checker.isTypeAssignableTo(instance, type);
  /** Read a property of a value that can be the new object. */
  function readNear(node: ts.Node, given: ts.Type, key: string | undefined) {
    const type = checker.getNonNullableType(given);
    if (type.isUnion()) {
      for (const one of type.types) readNear(node, one, key);
      return;
    }
    if (key === undefined) return;
    // A Map without type arguments and an untyped rest parameter give any. There is no
    // declaration for the read, but this value is already known to lead to the object.
    if (!(wide && type.flags & ts.TypeFlags.Any)) {
      const d = type.getProperty(key)?.valueDeclaration;
      if (!d || (wide && ts.isPropertyDeclaration(d) && isStaticMember(d))) return;
      if (!(inChain(d) || undeclared.has(key) || fits(type))) return;
    }
    const before = copy(set);
    get(node, key);
    set = before;
  }

  /** What one of several values can be. */
  function either(values: ts.Expression[], self: boolean): Known | undefined {
    const all = values.map((value) => known(value, self));
    if (wide && all.length > 1) return all.reduce(orElse);
    return all.some((value) => value === 'object' || value === 'near') ? 'near' : maybeOther(all.find(Boolean));
  }
  /** What a value can be that is one of two. */
  function orElse(a: Known | undefined, b: Known | undefined): Known | undefined {
    if ([a, b].some((value) => isObject(value) || value === 'near')) return 'near';
    if (typeof a !== 'object' || typeof b !== 'object') return weaken(a ?? b);
    return a.code === b.code ? maybeOther(a) : { ...a, guess: true, also: [...(a.also ?? []), b, ...(b.also ?? [])] };
  }
  const weaken = (value: Known | undefined): Known | undefined =>
    typeof value === 'object' ? { ...value, guess: true, weak: true } : value;
  const maybeOther = (value: Known | undefined): Known | undefined =>
    typeof value === 'object' ? { ...value, guess: true } : value;
  const leads = (values: readonly ts.Expression[], self: boolean) => {
    const value = either([...values], self);
    return value === 'near' ? value : undefined;
  };

  // Only the syntax is shared. Each call can return different objects through its parameters.
  const returnedValues = new Map<Code, ts.Expression[]>();
  function returnExpressions(code: Code) {
    const cached = returnedValues.get(code);
    if (cached) return cached;
    const result: ts.Expression[] = [];
    function collect(node: ts.Node): void {
      if (ts.isReturnStatement(node) && node.expression) result.push(node.expression);
      if (!ts.isFunctionLike(node) && !ts.isClassLike(node)) ts.forEachChild(node, collect);
    }
    if (ts.isBlock(code.body)) collect(code.body);
    else result.push(code.body as ts.Expression);
    returnedValues.set(code, result);
    return result;
  }
  const answering = new Set<ts.Node>();
  /** What the call of a function or a getter can give. */
  function resultOf({ code, self, also }: Run): Known | undefined {
    // ponytail: a result of a result is followed three deep, as each call can lead to several others.
    if (answering.size > 2 || answering.has(code) || isGenerator(code)) return;
    if (ts.getCombinedModifierFlags(code) & ts.ModifierFlags.Async) return;
    answering.add(code);
    const outer = values;
    values = new Map();
    const all: (Known | undefined)[] = [];
    for (const value of returnExpressions(code)) {
      const what = known(value, self);
      all.push(what === 'object' && unwrap(value).kind !== ts.SyntaxKind.ThisKeyword ? 'near' : what);
    }
    answering.delete(code);
    values = outer;
    all.push(...(also ?? []).map(resultOf));
    return all.length > 1 ? all.reduce(orElse) : all[0];
  }

  /** The function that a call runs. */
  function calleeOf(node: ts.CallExpression, self: boolean): Known | undefined {
    const value = known(node.expression, self);
    if (!wide || typeof value === 'object') return value;
    // TypeScript also knows `ns.take`, `{ take }`, `const { take } = U` and `fs[0]`.
    const signature = checker.getResolvedSignature(node)?.declaration;
    const code = hasBody(signature)
      ? signature
      : signature &&
        checker
          .getSymbolAtLocation((signature as ts.FunctionDeclaration).name ?? signature)
          ?.declarations?.find(hasBody);
    if (!code || ts.isConstructorDeclaration(code) || platformFile(code.getSourceFile())) return value;
    return weaken({ code, self: ts.isArrowFunction(code) && self && within(code) });
  }

  /** The answers of `known` for the parts of one expression, so that a chain of calls takes no longer than its length. */
  let values: Map<ts.Node, Known | undefined> | undefined;
  function known(given: ts.Expression, self: boolean): Known | undefined {
    if (!wide) return find(given, self);
    const first = !values;
    values ??= new Map();
    if (!values.has(given)) values.set(given, find(given, self));
    const value = values.get(given);
    if (first) values = undefined;
    return value;
  }

  function find(given: ts.Expression, self: boolean): Known | undefined {
    const node = unwrap(given);
    if (node.kind === ts.SyntaxKind.ThisKeyword) return self ? 'object' : undefined;
    if (isFunctionValue(node)) return { code: node, self: ts.isArrowFunction(node) && self };
    if (
      wide &&
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'arguments'
    ) {
      const code = thisOf(node);
      const args = code && argumentsOf.get(code);
      if (args) return args[Number(keyOf(node))] ?? (args.some(Boolean) ? 'near' : undefined);
    }
    if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      const value = symbol && names.get(symbol);
      if (isObject(value)) return 'object';
      if (value) return isFixed(symbol!, checker) ? maybeOther(value) : weaken(value);
      const d = symbol?.declarations?.find(
        (at) => hasBody(at) || (ts.isVariableDeclaration(at) && isFunctionValue(at.initializer)),
      );
      const code = d && ts.isVariableDeclaration(d) ? d.initializer : d;
      if (!hasBody(code) || platformFile(code.getSourceFile())) return;
      const run: Run = {
        code,
        self: false,
        guess: ts.isVariableDeclaration(d!) && !(d.parent.flags & ts.NodeFlags.Const),
      };
      return isFixed(symbol!, checker) ? run : weaken(run);
    }
    // `f.bind(this)`
    if (ts.isCallExpression(node) && isAccess(node.expression) && keyOf(node.expression) === 'bind') {
      const bound = known(node.expression.expression, self);
      if (typeof bound !== 'object') return;
      const [first, ...rest] = node.arguments;
      const fn: Run = {
        ...bound,
        ...(wide && rest.length && { bound: [...(bound.bound ?? []), ...passed(rest, self)] }),
        self: ts.isArrowFunction(bound.code) ? bound.self : !!first && known(first, self) === 'object',
      };
      return rest.length || (first && !sure(first, self)) ? weaken(fn) : fn;
    }
    if (ts.isConditionalExpression(node)) return either([node.whenTrue, node.whenFalse], self);
    if (ts.isBinaryExpression(node))
      return node.operatorToken.kind === ts.SyntaxKind.CommaToken ||
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? known(node.right, self)
        : [AmpersandAmpersandToken, BarBarToken, QuestionQuestionToken].includes(node.operatorToken.kind)
          ? either([node.left, node.right], self)
          : undefined;
    if (ts.isArrayLiteralExpression(node))
      return leads(
        node.elements.map((e) => (ts.isSpreadElement(e) ? e.expression : e)),
        self,
      );
    if (ts.isObjectLiteralExpression(node))
      return leads(
        node.properties.flatMap((p) =>
          ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : [],
        ),
        self,
      );
    if (wide && ts.isCallExpression(node)) {
      const callee = calleeOf(node, self);
      const result = typeof callee === 'object' && resultOf(callee);
      if (result) return result;
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const of = isAccess(node.expression) ? [node.expression.expression] : [];
      return leads([...of, ...(node.arguments ?? [])], self);
    }
    if (!isAccess(node)) return;
    const key = keyOf(node);
    if (
      key !== undefined &&
      (node.expression.kind === ts.SyntaxKind.SuperKeyword || known(node.expression, self) === 'object')
    ) {
      const own = ts.findAncestor(node, ts.isClassLike);
      const at = node.expression.kind === ts.SyntaxKind.SuperKeyword ? chain.indexOf(own!) + 1 : 0;
      const m = member(key, at);
      if (!m || ts.isPropertyDeclaration(m)) {
        const held = contents.get(key);
        if (isObject(held)) return 'object';
        return maybeOther(held);
      }
      if (wide && ts.isGetAccessorDeclaration(m) && hasBody(m)) return resultOf({ code: m, self: true });
      return ts.isMethodDeclaration(m) && hasBody(m) ? { code: m, self: true, guess: replaced.has(key) } : undefined;
    }
    const near = known(node.expression, self) === 'near';
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node.expression));
    const d = checker
      .getSymbolAtLocation(node)
      ?.declarations?.map((at) => (ts.isPropertyAssignment(at) ? unwrap(at.initializer) : at))
      .find(hasBody);
    const own = chain.includes(d?.parent as ts.ClassLikeDeclaration);
    const m = near && key !== undefined && (own || fits(type)) ? member(key) : undefined;
    const method = m && ts.isMethodDeclaration(m) && hasBody(m) ? weaken({ code: m, self: true }) : undefined;
    if (method && (!d || own)) return method;
    if (!d || platformFile(d.getSourceFile()) || !(ts.isMethodDeclaration(d) || isFunctionValue(d)))
      return near ? 'near' : undefined;
    const other: Run = { code: d, self: ts.isArrowFunction(d) && self && within(d), guess: true };
    return method ? orElse(other, method) : other;
  }

  /** Whether an expression that is the new object in the walk is certainly that object, so that a store sets its field. */
  function sure(given: ts.Expression, self: boolean): boolean {
    const node = unwrap(given);
    if (node.kind === ts.SyntaxKind.ThisKeyword) return self;
    if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      if (!symbol || names.get(symbol) !== 'object' || !isFixed(symbol, checker)) return false;
      return codeOf(node) === codeOf(symbol.valueDeclaration!) || !isOfCall(symbol, checker);
    }
    if (ts.isBinaryExpression(node))
      return (
        [ts.SyntaxKind.CommaToken, ts.SyntaxKind.EqualsToken].includes(node.operatorToken.kind) &&
        sure(node.right, self)
      );
    // `this.setX(1).setY(2)`
    if (!ts.isCallExpression(node) || !isAccess(node.expression) || !sure(node.expression.expression, self))
      return false;
    const key = keyOf(node.expression);
    const m = key === undefined || replaced.has(key) ? undefined : member(key);
    return !!m && ts.isMethodDeclaration(m) && !m.asteriskToken;
  }
  /** Whether `this` in some code is an object that `new` makes for a class outside the chain. */
  const isOtherNew = (code: ts.Node | undefined) =>
    !!code &&
    (ts.isConstructorDeclaration(code) || (ts.isPropertyDeclaration(code) && !isStaticMember(code))) &&
    !chain.includes(code.parent as ts.ClassLikeDeclaration) &&
    !lineage(code.parent as ts.ClassLikeDeclaration, checker).some(givesOther);
  /** Whether a store can be one into the new object, or into a constant. The one that a node is part of runs later. */
  const reaches = ({ at, value, target }: Write, node?: ts.Node, constant?: ts.Symbol) => {
    if (value && ts.findAncestor(node, (outer) => outer === value)) return false;
    if (!target) return true;
    const to = unwrap(target);
    if (constant && ts.isIdentifier(to) && resolveSymbol(to, checker) === constant) return true;
    if (to.kind === ts.SyntaxKind.ThisKeyword && isOtherNew(thisOf(at))) return false;
    return !isDictionary(to, files, checker);
  };
  /** How many stores in some files can set a field with a name. */
  const storesOf = (key: string, all: Iterable<ts.SourceFile>, node?: ts.Node, constant?: ts.Symbol) =>
    [...all]
      .flatMap((at) => (!at.isDeclarationFile && writesOf(at, checker).get(key)) || [])
      .filter((write) => reaches(write, node, constant)).length;
  const isStored = (key: string, all: Iterable<ts.SourceFile>, node?: ts.Node, constant?: ts.Symbol) =>
    storesOf(key, all, node, constant) + storesOf('()', all, undefined, constant) > 0;

  /** Whether a field certainly has the function of its initializer, or of the one statement that sets it. */
  function keepsFunction(key: string) {
    if (storesOf('*', sources) + storesOf('()', sources)) return false;
    return storesOf(key, files) === (placed.has(key) ? 1 : 0);
  }

  /**
   * Whether an expression certainly holds the function that the walk finds for it, so that what a call stores counts. The
   * source text decides, as the walk does not see each store. An object that is not the new one can have any function.
   */
  function holds(given: ts.Expression, self: boolean): boolean {
    const node = unwrap(given);
    if (isFunctionValue(node)) return true;
    if (ts.isConditionalExpression(node)) return holds(node.whenTrue, self) && holds(node.whenFalse, self);
    // `f.bind(this)`
    if (ts.isCallExpression(node))
      return isAccess(node.expression) && keyOf(node.expression) === 'bind' && holds(node.expression.expression, self);
    if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      const d = symbol?.valueDeclaration;
      if (!d || !isFixed(symbol, checker)) return false;
      return ts.isFunctionDeclaration(d) || codeOf(node) === codeOf(d) || !isOfCall(symbol, checker);
    }
    if (!isAccess(node)) return false;
    const key = keyOf(node);
    if (key === undefined) return false;
    if (node.expression.kind === ts.SyntaxKind.SuperKeyword) return true;
    if (known(node.expression, self) === 'object') {
      if (patched) return false;
      const m = member(key);
      if (!m || ts.isPropertyDeclaration(m)) return keepsFunction(key);
      if (!replaced.has(key)) return ts.isMethodDeclaration(m) && !isStored(key, sources, node);
      // `this.m = this.m.bind(this)`
      const held = contents.get(key);
      return typeof held === 'object' && held.code === m && held.self && !held.weak && keepsFunction(key);
    }
    // A static method by the name of its class, or a function in an object that a constant holds.
    const of = ts.isIdentifier(node.expression) && symbolOf(node.expression)?.valueDeclaration;
    const d = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!of || !d) return false;
    const literal =
      ts.isVariableDeclaration(of) && ts.getCombinedNodeFlags(of) & ts.NodeFlags.Const && of.initializer
        ? unwrap(of.initializer)
        : undefined;
    if (d.parent !== of && (d.parent !== literal || !ts.isObjectLiteralExpression(literal))) return false;
    if (literal && (literal as ts.ObjectLiteralExpression).properties.some(ts.isSpreadAssignment)) return false;
    const code = ts.isPropertyAssignment(d) ? d.initializer : d;
    return (
      (ts.isMethodDeclaration(code) || isFunctionValue(code)) &&
      !isStored(key, [...sources, d.getSourceFile()], undefined, symbolOf(node.expression as ts.Identifier))
    );
  }
  /** The function that a call runs. If it can be another one, what it stores does not count. */
  const certain = (value: Known | undefined, given: ts.Expression, self: boolean) =>
    typeof value === 'object' && !value.weak && !holds(given, self) ? weaken(value) : value;

  /** What a variable or a parameter gets from an expression. */
  const valueOf = (given: ts.Expression, self: boolean): Known | undefined => {
    const value = known(given, self);
    return value === 'object' && !sure(given, self) ? 'maybe' : certain(value, given, self);
  };
  /** Whether an expression certainly has a value, so that the default of a parameter does not take its place. */
  function isPresent(given: ts.Expression, self: boolean, seen: ts.Symbol[] = []): boolean {
    const node = unwrap(given);
    if (node.kind === ts.SyntaxKind.ThisKeyword || isFunctionValue(node)) return true;
    if (ts.isConditionalExpression(node))
      return isPresent(node.whenTrue, self, seen) && isPresent(node.whenFalse, self, seen);
    if (ts.isCallExpression(node))
      return (
        sure(node, self) ||
        // `f?.bind(this)` can be missing.
        (!ts.isOptionalChain(node) && isAccess(node.expression) && keyOf(node.expression) === 'bind')
      );
    if (isAccess(node)) {
      const m = known(node.expression, self) === 'object' && member(keyOf(node) ?? '');
      return !!m && ts.isMethodDeclaration(m);
    }
    const symbol = ts.isIdentifier(node) && symbolOf(node);
    const d = symbol && symbol.valueDeclaration;
    if (!d || !ts.isVariableDeclaration(d)) return !!d && ts.isFunctionDeclaration(d);
    if (seen.includes(symbol)) return false;
    const writes = writesOf(d.getSourceFile(), checker).get(symbol) ?? [];
    return [{ value: d.initializer }, ...writes].every(
      ({ value }) => !!value && isPresent(value, self, [...seen, symbol]),
    );
  }
  // A tuple may supply several arguments. Its elements are possible aliases only,
  // since even a list in a constant can be changed before the call.
  const spreadValues = (list: ts.Expression, self: boolean) => {
    const type = checker.getTypeAtLocation(list);
    const size = checker.isTupleType(type) ? checker.getTypeArguments(type as ts.TypeReference).length : 1;
    return Array<Known | undefined>(size).fill(leads([list], self));
  };
  /** The arguments of a call. A default, or a list of other arguments before it, can take the place of one. */
  const passed = (args: ts.Expression[], self: boolean, runs: Run[] = []) =>
    args.flatMap((arg, i): Known | undefined | (Known | undefined)[] => {
      if (wide && ts.isSpreadElement(arg)) return spreadValues(arg.expression, self);
      const value = valueOf(arg, self);
      const moved = args.slice(0, i).some(ts.isSpreadElement);
      const other = moved || (runs.some(({ code }) => code.parameters[i]?.initializer) && !isPresent(arg, self));
      return other ? (value === 'object' ? 'maybe' : weaken(value)) : value;
    });
  /** Run code whose stores count only if an expression is certainly the new object. */
  const through = (given: ts.Expression, self: boolean, code: () => void) => (sure(given, self) ? code() : maybe(code));

  /** Visit an expression whose value is used. What the calculation of the new object stores does not count. */
  function look(given: ts.Expression, self: boolean) {
    if (known(given, self) !== 'object') visit(given, self);
    else if (unwrap(given).kind !== ts.SyntaxKind.ThisKeyword && !ts.isIdentifier(unwrap(given)))
      maybe(() => visit(given, self));
  }

  /** Whether code is inside code that runs. */
  const within = (code: ts.Node) =>
    !!ts.findAncestor(code, (at) => running.has(at) || chain.includes(at as ts.ClassLikeDeclaration));

  const textOf = (value: Known | undefined): string | undefined =>
    typeof value === 'object'
      ? [value.code.pos, value.self, value.weak, ...(value.also ?? []).map(textOf)].join('/')
      : value;

  // The very first call on a fresh receiver can distinguish an absent own
  // property from one explicitly set to undefined. A bare field is already own.
  function initialTest(code: Code, call: ts.CallExpression | undefined, uncertain: boolean) {
    if (
      !call ||
      call.arguments[0]?.kind !== ts.SyntaxKind.ThisKeyword ||
      !ts.isFunctionDeclaration(code) ||
      call.arguments.slice(1).some((a) => !ts.isIdentifier(a)) ||
      !ts.isBlock(code.body) ||
      checked ||
      invariant ||
      code.parameters.some((p) => !!p.initializer || !!p.dotDotDotToken || !ts.isIdentifier(p.name)) ||
      !code.parameters.length ||
      (!ts.isIdentifier(call.expression) &&
        !(ts.isPropertyAccessExpression(call.expression) && ts.isIdentifier(call.expression.expression)))
    )
      return;
    const line = code.body.statements[0];
    if (
      !line ||
      !ts.isIfStatement(line) ||
      !ts.isPrefixUnaryExpression(line.expression) ||
      line.expression.operator !== ExclamationToken ||
      !ts.isCallExpression(line.expression.operand)
    )
      return;
    const test = line.expression.operand;
    const [object, key] = test.arguments;
    const fn = test.expression;
    if (
      !object ||
      !ts.isIdentifier(object) ||
      !key ||
      !ts.isStringLiteralLike(key) ||
      test.arguments.length !== 2 ||
      checker.getSymbolAtLocation(object)?.valueDeclaration !== code.parameters[0] ||
      !ts.isPropertyAccessExpression(fn) ||
      fn.name.text !== 'hasOwn' ||
      !ts.isIdentifier(fn.expression) ||
      fn.expression.text !== 'Object' ||
      !isGlobal(fn.expression)
    )
      return;
    const ctor = ts.findAncestor(call, ts.isConstructorDeclaration);
    if (!ctor || !ts.isConstructorDeclaration(ctor)) return;
    // Calls through a namespace import have an immutable receiver. Unlike an
    // arbitrary object member, the exported binding cannot be a getter that
    // runs code on the new instance before the helper starts.
    if (uncertain) {
      const callee = call.expression;
      const symbol = code.name && checker.getSymbolAtLocation(code.name);
      if (
        !ts.isPropertyAccessExpression(callee) ||
        !ts.isIdentifier(callee.expression) ||
        !checker.getSymbolAtLocation(callee.expression)?.declarations?.some(ts.isNamespaceImport) ||
        !symbol ||
        resolveSymbol(callee, checker)?.valueDeclaration !== code ||
        !isFixed(symbol, checker)
      )
        return;
    }
    // A derived class initializes its own fields only after super returns.
    const startAt = chain.indexOf(ctor.parent);
    if (startAt < 0) return;
    const active = chain.slice(startAt);
    if (
      !ctor.body ||
      ctor.parameters.some((p) => !!p.initializer || !!p.modifiers?.length || !ts.isIdentifier(p.name)) ||
      chain.at(-1)?.heritageClauses?.some((c) => c.token === ts.SyntaxKind.ExtendsKeyword)
    )
      return;
    const lines = ctor.body.statements;
    const start = lines[0];
    if (
      active.length > 1 &&
      (!start ||
        !ts.isExpressionStatement(start) ||
        !ts.isCallExpression(start.expression) ||
        start.expression.expression.kind !== ts.SyntaxKind.SuperKeyword ||
        start.expression.arguments.length)
    )
      return;
    const offset = active.length > 1 ? 1 : 0;
    const guard = lines[offset];
    const skip =
      guard &&
      ts.isIfStatement(guard) &&
      !guard.elseStatement &&
      ts.isPropertyAccessExpression(guard.expression) &&
      unwrap(guard.expression.expression).kind === ts.SyntaxKind.ThisKeyword &&
      !isGetter(guard.expression.name.text) &&
      ts.isBlock(guard.thenStatement) &&
      guard.thenStatement.statements.length === 1 &&
      ts.isThrowStatement(guard.thenStatement.statements[0]!);
    if (skip && !plainGuard(files, guard.expression.name.text)) return;
    const statement = lines[offset + (skip ? 1 : 0)];
    if (!statement || !ts.isExpressionStatement(statement)) return;
    const expr = statement.expression;
    if (
      expr !== call &&
      !(
        ts.isBinaryExpression(expr) &&
        expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        (ts.isIdentifier(expr.left) || (ts.isPropertyAccessExpression(expr.left) && isThis(expr.left.expression))) &&
        expr.right === call
      )
    )
      return;
    if (
      active.some(
        (c) =>
          !!ts.getDecorators(c)?.length ||
          c.members.some(
            (m) =>
              (ts.isConstructorDeclaration(m) && m !== ctor) ||
              (ts.isPropertyDeclaration(m) && !isStaticMember(m)) ||
              (ts.canHaveDecorators(m) && ts.getDecorators(m)?.length),
          ),
      )
    )
      return;
    return hasOwnChanged(files) ? undefined : line;
  }
  let firstOwn: ts.IfStatement | undefined;
  let omittedIn: Code | undefined;
  /** Run code with its arguments. */
  function run(
    { code, self, guess, also, weak, bound, call, others, emptySuper }: Run,
    given: (Known | undefined)[],
    sure = false,
    present?: ts.Symbol,
  ): void {
    if (!set || found) return;
    const args = bound ? [...bound, ...given] : given;
    if (weak)
      return maybe(() =>
        run(
          { code, self, guess: true, ...(also && { also }), ...(call && { call }), ...(bound && { bound: [] }) },
          args,
        ),
      );
    if (also) {
      const before = set;
      const states = [{ code, self, guess: true }, ...also].map((one): Fields => {
        set = copy(before);
        run(one, args);
        return set;
      });
      set = states.reduce(both);
      return;
    }
    // Other code does not have the object.
    if (!self && !escaped && !args.some(Boolean) && !within(code)) {
      if (leaked || released) possible(code, [code]);
      return;
    }
    if (args.some(isObject) || self) sources.add(code.getSourceFile());
    const ignoresResult =
      !!call &&
      ts.isExpressionStatement(call.parent) &&
      ts.isMethodDeclaration(code) &&
      !isGenerator(code) &&
      !(ts.getCombinedModifierFlags(code) & ts.ModifierFlags.Async);
    const initial = !bound && initialTest(code, call, !!guess || leaked);
    const id = [
      !!initial,
      ignoresResult,
      patched,
      leaked,
      capturing.size,
      caught,
      running.has(code),
      sources.size,
      ...[...set].filter((key) => typeof key === 'string'),
      '',
      ...[...held.keys()].filter(missing).map((symbol) => symbol.valueDeclaration?.pos),
      '',
      ...args.map(textOf),
      others,
      emptySuper,
      revision,
      self,
      sure,
      guess,
      !!present,
      checked,
    ].join();
    // A recursive call may see different arguments or captured values. A
    // call that is already being checked cannot establish that a field is set.
    const active = running.has(code);
    if (active && !wide) return;
    const before = done.get(code)?.get(id);
    const settle = () => {
      const key = spreading.get(code);
      if (key === undefined) return;
      // An overload or a function type can declare another result.
      if (!call || checker.getResolvedSignature(call)?.declaration !== code || !resultType(call, key))
        found ??= { node: call ?? code, key };
    };
    if (before) {
      set = active ? both(set, before.fields) : copy(before.fields);
      settle();
      return;
    }
    // A recursive call can keep adding arguments or building closures. Only follow a
    // new way of passing the object to a parameter on the current stack.
    const key = active
      ? code.parameters.map((_, i) => (isObject(args[i]) ? 'o' : args[i] === 'near' ? 'n' : '-')).join('')
      : undefined;
    if (key !== undefined) {
      const contexts = recursive.get(code) ?? new Set<string>();
      if (contexts.has(key)) return;
      recursive.set(code, contexts);
      contexts.add(key);
    }
    running.add(code);
    const previous = argumentsOf.get(code);
    argumentsOf.set(code, args);
    const start = copy(set);
    const outer = [
      exits,
      breaks,
      body,
      checked,
      setterValue,
      emptyReturn,
      caught,
      omittedIn,
      discarded,
      firstOwn,
    ] as const;
    firstOwn = initial || undefined;
    caught ||= !!(ts.getCombinedModifierFlags(code) & ts.ModifierFlags.Async);
    emptyReturn = checked || invariant ? undefined : emptyReturnGuard(code);
    omittedIn = emptySuper ? code : undefined;
    setterValue = present;
    checked ||= isChecked(code);
    body = sure ? code.body : undefined;
    discarded = ignoresResult ? code : undefined;
    exits = [];
    breaks = [];
    const known = new Set(strangers);
    code.parameters.forEach((p, i) => {
      const symbol = ts.isIdentifier(p.name) && checker.getSymbolAtLocation(p.name);
      if (symbol && others?.[i] && !p.dotDotDotToken) strangers.add(symbol);
      else if (symbol) strangers.delete(symbol);
      const rest = wide && p.dotDotDotToken && args.slice(i).some(Boolean) ? 'near' : undefined;
      const value =
        rest ?? args[i] ?? (wide && i >= args.length && p.initializer ? valueOf(p.initializer, self) : undefined);
      if (symbol) begin(symbol, value);
      if (!symbol) pattern(p.name as ts.BindingPattern, value);
      if (p.initializer && !(rest ?? args[i])) maybe(() => look(p.initializer!, self));
      if (wide && !symbol) visit(p.name, self);
      if (wide) noteUses(p, self);
    });
    if (wide && !ts.isBlock(code.body)) noteUses(code.body, self);
    visit(code.body, self);
    set = exits.reduce(both, set);
    // The rest of an async function or a generator runs later.
    if (ts.getCombinedModifierFlags(code) & ts.ModifierFlags.Async || isGenerator(code)) set = both(start, set);
    // Another function, which does not throw, can run instead of this one.
    if (guess) set ??= start;
    [exits, breaks, body, checked, setterValue, emptyReturn, caught, omittedIn, discarded, firstOwn] = outer;
    strangers = known;
    if (previous) argumentsOf.set(code, previous);
    else argumentsOf.delete(code);
    if (key === undefined) running.delete(code);
    else {
      recursive.get(code)!.delete(key);
      set = both(start, set);
    }
    done.set(code, (done.get(code) ?? new Map()).set(id, { fields: copy(set) }));
    settle();
  }

  /** Run code that is possibly skipped. */
  function maybe(code: () => void) {
    const before = copy(set);
    code();
    set = both(before, set);
  }

  /** Count a field as set where a test shows that it has a value. */
  function assume(given: ts.Expression, holds: boolean, self: boolean): void {
    const node = unwrap(given);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ExclamationToken) assume(node.operand, !holds, self);
    else if (ts.isIdentifier(node) && holds) {
      const symbol = symbolOf(node);
      if (symbol && missing(symbol) && !fallbackLocals.has(symbol)) set?.add(held.get(symbol)!);
      if (symbol) set?.add(symbol);
    } else if (isAccess(node) && holds && known(node.expression, self) === 'object' && sure(node.expression, self))
      set?.add(missingField(node, self) ?? '');
    else if (ts.isBinaryExpression(node)) {
      const { kind } = node.operatorToken;
      if (kind === (holds ? AmpersandAmpersandToken : BarBarToken))
        for (const side of [node.left, node.right]) assume(side, holds, self);
      const right = unwrap(node.right);
      const nil =
        right.kind === ts.SyntaxKind.NullKeyword
          ? ts.SyntaxKind.NullKeyword
          : isVoidZero(right)
            ? 'undefined'
            : ts.isIdentifier(right) && right.text;
      const strict = kind === EqualsEqualsEqualsToken || kind === ExclamationEqualsEqualsToken;
      // A comparison constrains only its operand. In `(a && x) !== undefined`, x need not even run.
      const left = unwrap(node.left);
      if (
        ts.isTypeOfExpression(left) &&
        ts.isStringLiteralLike(right) &&
        ['number', 'boolean', 'string', 'bigint', 'symbol', 'function'].includes(right.text) &&
        (holds ? equal : unequal).includes(kind)
      ) {
        if (isAccess(unwrap(left.expression))) assume(left.expression, true, self);
        return;
      }
      if (!isAccess(left) && !ts.isIdentifier(left)) return;
      const field = missingField(left, self);
      if (nil === 'undefined' || (nil === ts.SyntaxKind.NullKeyword && !strict)) {
        // A field initialized with null! also passes a strict test against undefined.
        if ((holds ? unequal : equal).includes(kind) && !(strict && field && hidden.has(field)))
          assume(left, true, self);
      }
      // A field read before its first store can still be undefined despite its declared type.
      // Comparing two such reads (including a saved local) cannot establish either one.
      if (missingField(right, self) !== undefined) return;
      const other = nilOf(checker.getTypeAtLocation(right));
      if ((holds ? equal : unequal).includes(kind) && strict && !other.undefined && !other.null) {
        assume(left, true, self);
        // If the setter returns here because the field already equals its argument,
        // this path supplies the field just as surely as the assignment on the other path.
        if (
          setterValue &&
          self &&
          field &&
          ts.isIfStatement(node.parent) &&
          node.parent.parent === body &&
          ts.isPropertyAccessExpression(left) &&
          left.expression.kind === ts.SyntaxKind.ThisKeyword &&
          left.name.text === field &&
          !isGetter(field) &&
          ts.isIdentifier(right) &&
          symbolOf(right) === setterValue
        )
          set?.add(certainly(field));
      }
    }
  }

  const isGetter = (key: string) => member(key)?.kind === ts.SyntaxKind.GetAccessor;
  /** The key of a member in a pattern, also of `[K]` with a constant `K`. */
  const nameIn = (name: ts.PropertyName) => {
    return ts.isComputedPropertyName(name) ? literal(name.expression) : memberKey(name);
  };

  /** Read the names in `const { x } = this`. */
  function pattern(node: ts.BindingPattern, value: Known | undefined) {
    if (value === 'maybe') return maybe(() => pattern(node, 'object'));
    if (value !== 'object' && value !== 'near') return;
    for (const e of node.elements) {
      if (ts.isOmittedExpression(e)) continue;
      const symbol = ts.isIdentifier(e.name) && checker.getSymbolAtLocation(e.name);
      if (value === 'near' && symbol) names.set(symbol, value);
      else if (value === 'near') pattern(e.name as ts.BindingPattern, value);
      const name = e.propertyName ?? (e.name as ts.Identifier);
      const key = wide ? nameIn(name) : memberKey(name);
      if (value === 'near') readNear(e, checker.getTypeAtLocation(node), key);
      else if (e.dotDotDotToken) readAll(e);
      else if (key !== undefined) {
        // A literal default replaces undefined, but not null or a getter that performs a read.
        const fallback = e.initializer && unwrap(e.initializer);
        if (!fallback || !ts.isLiteralExpression(fallback) || hidden.has(key) || isGetter(key)) get(e, key);
        if (wide) {
          const m = member(key);
          const part =
            m && ts.isMethodDeclaration(m) && hasBody(m) ? weaken({ code: m, self: false }) : contents.get(key);
          if (symbol) begin(symbol, part);
          else pattern(e.name as ts.BindingPattern, part);
        }
      }
    }
  }

  function get(node: ts.Node, key: string, from = 0) {
    const m = member(key, from);
    const getter = getters.get(key);
    if (getter) maybe(() => run(getter, []));
    if (m && ts.isGetAccessorDeclaration(m) && hasBody(m)) {
      const field = !hasContractTag(m) && returned(m);
      if (field) read(node, field);
      else run({ code: m, self: true }, []);
    } else if (!ts.isExpressionStatement(node.parent)) read(node, key); // Nothing uses the value of a statement `this.x;`.
  }

  /** The field that a getter only returns. */
  function returned({ body }: ts.GetAccessorDeclaration) {
    const { statements } = body!;
    const [statement] = statements;
    const value = statements.length === 1 && ts.isReturnStatement(statement!) && statement.expression;
    if (!value || !ts.isPropertyAccessExpression(value) || known(value.expression, true) !== 'object') return;
    const m = member(value.name.text);
    return !m || ts.isPropertyDeclaration(m) ? value.name.text : undefined;
  }

  /** The field whose missing value an expression gives. */
  function missingField(given: ts.Expression, self: boolean): string | undefined {
    const node = unwrap(given);
    if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      return symbol && held.has(symbol) && missing(symbol) ? held.get(symbol) : undefined;
    }
    if (!isAccess(node) || known(node.expression, self) !== 'object') return;
    const key = keyOf(node);
    const m = key === undefined ? undefined : member(key);
    const field = m && ts.isGetAccessorDeclaration(m) ? (hasContractTag(m) ? undefined : returned(m)) : key;
    return field !== undefined && missing(field) ? field : undefined;
  }

  /** Give a variable a value. A missing one is an error only where the code uses the variable. */
  function store(symbol: ts.Symbol, value: ts.Expression, self: boolean, first = false) {
    const what = valueOf(value, self);
    const source = unwrap(value);
    const fallback =
      !what &&
      first &&
      ts.isBinaryExpression(source) &&
      source.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
      ts.isPropertyAccessExpression(source.right) &&
      !isGetter(source.right.name.text) &&
      missingField(source.right, self) !== undefined;
    if (fallback) look(source.left, self);
    const field = missingField(fallback ? source.right : value, self);
    if (field === undefined) {
      look(value, self);
    } else {
      const other = ts.isIdentifier(source) && symbolOf(source);
      if (fallback || (other && fallbackLocals.has(other))) fallbackLocals.add(symbol);
      held.set(symbol, field);
      set?.delete(symbol);
      return;
    }
    // A const arrow never holds a missing field. Keep it out of the cached field sets.
    const local = first && typeof what === 'object' && calledHere(symbol);
    if (!local) set?.add(symbol);
    if (first) begin(symbol, what, local);
    else hold(symbol, what);
  }

  /** A const function called only in its own block cannot change the behavior of a cached
   * call elsewhere. The call of the local function still checks its body and captures. */
  function calledHere(symbol: ts.Symbol) {
    const d = symbol.valueDeclaration;
    if (
      !d ||
      !ts.isVariableDeclaration(d) ||
      !ts.isIdentifier(d.name) ||
      !d.initializer ||
      !ts.isArrowFunction(d.initializer) ||
      !ts.isVariableDeclarationList(d.parent) ||
      !(d.parent.flags & ts.NodeFlags.Const) ||
      !ts.isVariableStatement(d.parent.parent)
    )
      return false;
    const block = d.parent.parent.parent;
    if (!ts.isBlock(block) || !ts.isFunctionLike(block.parent)) return false;
    const name = d.name;
    function escapes(node: ts.Node): boolean {
      if (ts.isIdentifier(node) && node !== name && node.text === name.text) {
        return (
          !ts.isCallExpression(node.parent) ||
          node.parent.expression !== node ||
          ts.findAncestor(node, ts.isFunctionLike) !== block.parent
        );
      }
      return !!ts.forEachChild(node, escapes);
    }
    return !escapes(block);
  }

  /** Give a variable or a parameter its first value. A function that is made earlier can still use the value before. */
  function begin(symbol: ts.Symbol, value: Known | undefined, local = false) {
    if (!local) remember(symbol, value);
    const before = names.get(symbol);
    const what = value ?? (before === 'object' ? 'maybe' : weaken(before));
    if (what) names.set(symbol, what);
    shares(symbol, value);
  }

  /** Note what a variable holds. After a second value it can be either. */
  function hold(symbol: ts.Symbol, value: Known | undefined) {
    const d = symbol.valueDeclaration;
    const start = d && ts.isVariableDeclaration(d) && d.initializer;
    remember(symbol, value);
    const before = names.get(symbol);
    const mixed = wide && before !== value && (before || (start && !isNil(start)));
    const what = mixed ? orElse(before, value) : value;
    if (what) names.set(symbol, what);
    shares(symbol, value);
  }
  function shares({ valueDeclaration: d }: ts.Symbol, value: Known | undefined) {
    if (d && isShared(d) && (isObject(value) || value === 'near')) escaped = wide;
  }
  /** Whether a variable or a class belongs to the module. */
  const isShared = (d: ts.Declaration) => !ts.findAncestor(d.parent, ts.isFunctionLike);

  /** Note that a variable or a class can hold the object, as after `list.push(this)` or `C.last = this`. */
  function keep(node: ts.Expression) {
    const symbol = ts.isIdentifier(node) && resolveSymbol(node, checker);
    const d = symbol && symbol.valueDeclaration;
    if (!d || !(ts.isVariableDeclaration(d) || ts.isClassLike(d)) || names.has(symbol)) return;
    remember(symbol, 'near');
    names.set(symbol, 'near');
    if (isShared(d)) escaped = true;
  }

  /** `this`, or a constant that holds it in the same function. */
  function isThis(given: ts.Expression): boolean {
    const node = unwrap(given);
    if (node.kind === ts.SyntaxKind.ThisKeyword) return true;
    const d = ts.isIdentifier(node) && resolveSymbol(node, checker)?.valueDeclaration;
    if (!d || !ts.isVariableDeclaration(d) || !ts.isVariableDeclarationList(d.parent)) return false;
    const code = (at: ts.Node) => ts.findAncestor(at, ts.isFunctionLike);
    return (
      !!(d.parent.flags & ts.NodeFlags.Const) &&
      !!d.initializer &&
      unwrap(d.initializer).kind === ts.SyntaxKind.ThisKeyword &&
      code(d) === code(node)
    );
  }

  function assign(target: ts.Expression, self: boolean, value?: Known, from?: ts.Type, loose = false) {
    const node = unwrap(target);
    /** Store a part of the value, as in `[t] = [this]` and `({ g } = { g: () => this.x })`. */
    const give = (to: ts.Expression, key?: string, otherwise?: ts.Expression) => {
      const part = key === undefined ? undefined : from?.getProperty(key);
      const type = part ? checker.getTypeOfSymbol(part) : from?.getNumberIndexType();
      const code = (type?.isUnion() ? type.types : [type])
        .flatMap((one) => one?.getCallSignatures() ?? [])
        .map((signature) => signature.declaration)
        .find((d) => hasBody(d));
      const fn = hasBody(code) && !platformFile(code.getSourceFile()) && code;
      const near = value === 'near' ? value : undefined;
      const given: Known | undefined = fn
        ? { code: fn, self: ts.isArrowFunction(fn) && self && within(fn), guess: true, weak: true }
        : near;
      assign(to, self, otherwise ? orElse(given, known(otherwise, self)) : given, type);
    };
    if (wide && isAccess(node) && typeof value === 'object') {
      const key = callbackKey(node);
      if (key !== undefined) {
        const all = callbacks.get(key) ?? new Map<Code, Run>();
        all.set(value.code, value);
        callbacks.set(key, all);
        remember(key, value);
        if (node.expression.kind === ts.SyntaxKind.ThisKeyword && !self) escaped = true;
      }
    }
    const above =
      isAccess(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword
        ? chain.indexOf(ts.findAncestor(node, ts.isClassLike)!) + 1
        : 0;
    if (isAccess(node) && !above && known(node.expression, self) === 'object' && !sure(node.expression, self) && !loose)
      maybe(() => assign(target, self, value, from, true));
    else if (isAccess(node) && (above || known(node.expression, self) === 'object')) {
      if (!above) look(node.expression, self);
      if (ts.isElementAccessExpression(node)) visit(node.argumentExpression, self);
      const key = keyOf(node);
      if (key === undefined) {
        if (typeof value === 'object' || !from || !isPlain(from)) patched = true;
        return;
      }
      // `Object.defineProperty` can give the object a setter that is not found.
      outside(node, self);
      const hidden = setters.get(key);
      if (hidden) maybe(() => run(hidden, [value]));
      const m = member(key, above, ts.SyntaxKind.GetAccessor);
      const { parent } = target;
      const exact =
        ts.isBinaryExpression(parent) &&
        parent.left === target &&
        surely(parent) &&
        (above > 0 || isThis(node.expression));
      if (m && ts.isSetAccessorDeclaration(m) && hasBody(m)) {
        const input = exact && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right;
        const source = input && ts.isIdentifier(input) && symbolOf(input);
        const param = source && source.valueDeclaration;
        const present =
          input &&
          (ts.isNumericLiteral(input) ||
            (param &&
              ts.isParameter(param) &&
              ts.isConstructorDeclaration(param.parent) &&
              param.parent.body === body &&
              !param.questionToken &&
              !param.initializer &&
              !!(checker.getTypeOfSymbol(source).flags & ts.TypeFlags.NumberLike) &&
              isFixed(source, checker)));
        const name = m.parameters.at(0)?.name;
        const argument = present && name && ts.isIdentifier(name) && symbolOf(name);
        run({ code: m, self: true }, [value], exact, argument && isFixed(argument, checker) ? argument : undefined);
      } else if (
        ts.isBinaryExpression(parent) &&
        parent.left === target &&
        ts.isIdentifier(parent.right) &&
        parent.right.text === 'undefined' &&
        isGlobal(parent.right) &&
        checker.getTypeAtLocation(node.expression).flags & ts.TypeFlags.Any
      ) {
        set?.delete(key);
        set?.delete(certainly(key));
        replaced.add(key);
      } else if (!ts.isBinaryExpression(parent) || parent.left !== target || !hides(key, parent.right)) {
        set?.add(key);
        if (exact) set?.add(certainly(key));
        replaced.add(key);
        // Only a statement of the constructor itself certainly replaces the function that the field had.
        const statement = parent.parent;
        const always =
          exact &&
          ts.isExpressionStatement(statement) &&
          statement.parent === body &&
          ts.isConstructorDeclaration(statement.parent.parent);
        remember(key, value);
        const before = contents.get(key);
        const what = typeof before === 'object' && typeof value === 'object' ? orElse(before, value) : value;
        if (always) placed.add(key);
        if (always && value) contents.set(key, value);
        else if (before || value) contents.set(key, weaken(what ?? before)!);
      }
    } else if (isAccess(node)) {
      // `o.c = this`
      const symbol = ts.isIdentifier(node.expression) && resolveSymbol(node.expression, checker);
      const local = symbol && symbol.valueDeclaration && ts.isVariableDeclaration(symbol.valueDeclaration);
      const leads = isObject(value) || value === 'near';
      if (local && leads) {
        remember(symbol, 'near');
        names.set(symbol, 'near');
      }
      if (wide && leads) keep(node.expression);
      outside(node, self);
      visit(node.expression, self);
      if (ts.isElementAccessExpression(node)) visit(node.argumentExpression, self);
    } else if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      if (symbol) hold(symbol, value);
    } else if (ts.isArrayLiteralExpression(node))
      for (const [i, e] of node.elements.entries())
        if (ts.isSpreadElement(e)) assign(e.expression, self, value === 'near' ? value : undefined, from);
        else give(e, String(i));
    else if (ts.isObjectLiteralExpression(node)) {
      for (const p of node.properties) {
        if (wide) readIn(p, node, value);
        if (ts.isPropertyAssignment(p)) give(p.initializer, nameIn(p.name));
        else if (ts.isSpreadAssignment(p)) assign(p.expression, self, value === 'near' ? value : undefined, from);
        else if (ts.isShorthandPropertyAssignment(p)) {
          if (p.objectAssignmentInitializer) maybe(() => visit(p.objectAssignmentInitializer!, self));
          give(p.name, p.name.text, p.objectAssignmentInitializer);
        }
      }
    } else if (ts.isBinaryExpression(node)) {
      maybe(() => visit(node.right, self));
      assign(node.left, self, orElse(value, known(node.right, self)), from);
    } else visit(node, self);
  }

  /** Read the member of `this` that `({ x: y } = this)` stores. */
  function readIn(p: ts.ObjectLiteralElementLike, node: ts.ObjectLiteralExpression, value: Known | undefined) {
    const key = p.name && nameIn(p.name);
    const given = ts.isShorthandPropertyAssignment(p)
      ? p.objectAssignmentInitializer
      : ts.isPropertyAssignment(p) && ts.isBinaryExpression(p.initializer);
    if (value === 'maybe') maybe(() => readIn(p, node, 'object'));
    else if (value === 'near') readNear(p, checker.getTypeAtLocation(node), key);
    else if (value === 'object' && !p.name) readAll(p);
    else if (value === 'object' && key !== undefined && (!given || isGetter(key))) get(p, key);
  }

  /** Run `new` for a class that is not the one of the object, or one of its base classes. */
  function create(line: ts.ClassLikeDeclaration[], given: (Known | undefined)[]) {
    for (const at of line)
      if (within(at))
        for (const m of at.members)
          if (ts.isPropertyDeclaration(m) && !isStaticMember(m) && m.initializer)
            maybe(() => visit(m.initializer!, false));
    const code = line.map(constructorOf).find(Boolean);
    if (code) run({ code, self: false, weak: true }, given);
  }

  /** Arguments of apply are taken from a list. */
  function applied(given: ts.Expression | undefined, self: boolean) {
    const list = given && unwrap(given);
    if (!wide || !list) return [];
    return ts.isArrayLiteralExpression(list) ? passed([...list.elements], self) : spreadValues(list, self);
  }

  /** Implicit calls made by primitive conversion and iteration. Their stores are not certain. */
  function convert() {
    for (const cls of chain)
      for (const code of cls.members)
        if (hasBody(code) && code.name && ['valueOf', 'toString', '[Symbol.toPrimitive]'].includes(code.name.getText()))
          maybe(() => run({ code, self: true }, []));
  }
  function iterate(given: ts.Expression, self: boolean) {
    const node = unwrap(given);
    const own = known(node, self) === 'object';
    const members = own
      ? chain.flatMap((c) => [...c.members])
      : ts.isObjectLiteralExpression(node)
        ? node.properties
        : [];
    for (const code of members)
      if (hasBody(code) && code.name?.getText() === '[Symbol.iterator]') maybe(() => run({ code, self: own }, []));
  }

  /** Whether `this.f()` gives the object to a function that the walk does not follow and that can use its receiver. */
  function givesReceiver(
    node: ts.CallExpression | ts.TaggedTemplateExpression,
    target: Known | undefined,
    self: boolean,
  ): boolean {
    const callee = unwrap(ts.isCallExpression(node) ? node.expression : node.tag);
    if (!reached || leaked || !isAccess(callee) || (typeof target === 'object' && !target.weak)) return false;
    const of = callee.expression;
    if (of.kind === ts.SyntaxKind.SuperKeyword ? !self : !isObject(known(of, self))) return false;
    const d = checker.getResolvedSignature(node)?.declaration;
    if (d && platformFile(d.getSourceFile()) && !replaced.has(keyOf(callee) ?? '')) {
      // A built-in method can return its receiver, give it to a callback or make it reachable from an argument.
      const args = ts.isCallExpression(node) ? [...node.arguments] : [];
      return !(
        (ts.isExpressionStatement(node.parent) || isPlain(checker.getTypeAtLocation(node))) &&
        (/^(add|remove)EventListener$/.test(keyOf(callee) ?? '') ||
          args.every((arg) => isPlain(checker.getTypeAtLocation(arg))))
      );
    }
    const usesReceiver = (at: ts.Node): boolean =>
      at.kind === ts.SyntaxKind.ThisKeyword ||
      at.kind === ts.SyntaxKind.SuperKeyword ||
      (ts.isIdentifier(at) && at.text === 'eval') ||
      !!ts.forEachChild(at, usesReceiver);
    // A store under a key that is not known can replace the function.
    if (patched) {
      expose(node, unseen());
      return true;
    }
    return !reached()
      .functions(callee)
      ?.every((code) => ts.isArrowFunction(code) || !usesReceiver(code));
  }
  /** `this.f()` gives the object to a plain function in a field. One that `bind` gave another receiver is not told apart. */
  const withReceiver = (fn: Run, callee: ts.Expression, self: boolean): Run => {
    if (!wide || !isAccess(callee) || !isObject(known(callee.expression, self))) return fn;
    const also = [fn, ...(fn.also ?? [])]
      .filter((one) => !one.self && !ts.isArrowFunction(one.code))
      .map(({ code, bound }): Run => ({ code, self: true, guess: true, ...(bound && { bound }) }));
    return also.length ? { ...fn, also: [...(fn.also ?? []), ...also] } : fn;
  };

  function call(node: ts.CallExpression | ts.NewExpression, self: boolean) {
    const sharedBeforeCall = escaped;
    const releasedBeforeCall = released;
    const leakedBeforeCall = leaked;
    const callee = unwrap(node.expression);
    // `f(...[a, b])` is `f(a, b)`.
    const args = [...(node.arguments ?? [])].flatMap((arg) =>
      wide && ts.isSpreadElement(arg) && ts.isArrayLiteralExpression(arg.expression)
        ? [...arg.expression.elements]
        : arg,
    );
    if (callee.kind === ts.SyntaxKind.SuperKeyword) {
      for (const arg of args) visit(arg, self);
      const own = ts.findAncestor(node, ts.isClassLike)!;
      const at = chain.indexOf(own);
      if (at < 0) {
        if (wide) create(lineage(own, checker).slice(1), passed(args, self));
        return;
      }
      const always = surely(node);
      const code = chain
        .slice(at + 1)
        .map(constructorOf)
        .find(Boolean);
      construct(
        at + 1,
        passed(args, self, code ? [{ code, self: true }] : []),
        always,
        (to) => othersIn(to, args),
        node.arguments?.length === 0,
      );
      initialize(chain[at]!, always);
      return;
    }
    const resolved = certain(ts.isCallExpression(node) ? calleeOf(node, self) : known(callee, self), callee, self);
    const target =
      typeof resolved === 'object' && ts.isCallExpression(node) ? withReceiver(resolved, callee, self) : resolved;
    if (isAccess(callee)) {
      if (typeof target === 'object') {
        if (callee.expression.kind !== ts.SyntaxKind.SuperKeyword) look(callee.expression, self);
      } else visit(callee, self);
    } else if (!target) visit(callee, self);
    for (const arg of args) if (!isFunctionValue(arg)) look(arg, self);
    if (!set) return;
    if (ts.isCallExpression(node) && (binds.has(node) || givesReceiver(node, target, self))) leaked = true;
    // An argument can expose the object during evaluation, as in callback(this.start()).
    if (wide && ((!leakedBeforeCall && leaked) || (!releasedBeforeCall && released))) outside(node, self);
    const values = passed(args, self, typeof target === 'object' ? [target, ...(target.also ?? [])] : []);
    if (wide && isAccess(callee)) {
      if (callbacks.size) {
        const key = callbackKey(callee);
        if (key !== undefined) for (const fn of callbacks.get(key)?.values() ?? []) maybe(() => run(fn, values));
      }
      if (keyOf(callee) === 'join' && leads([callee.expression], self)) convert();
      if (keyOf(callee) === 'apply' && ts.isIdentifier(callee.expression) && callee.expression.text === 'Reflect') {
        const [fn, receiver] = values;
        if (typeof fn === 'object')
          maybe(() =>
            run({ ...fn, self: ts.isArrowFunction(fn.code) ? fn.self : isObject(receiver) }, applied(args[2], self)),
          );
        return;
      }
    }
    if (
      wide &&
      ts.isNewExpression(node) &&
      args[0] &&
      ts.isIdentifier(callee) &&
      ['Set', 'Map', 'WeakSet', 'WeakMap'].includes(callee.text)
    )
      iterate(args[0], self);
    // `f.call(this, x)`
    if (isAccess(callee) && ['call', 'apply'].includes(keyOf(callee) ?? '')) {
      const fn = certain(known(callee.expression, self), callee.expression, self);
      if (typeof fn === 'object') {
        const bound = args[0] && known(args[0], self) === 'object';
        const code = (): void =>
          run(
            { ...fn, self: ts.isArrowFunction(fn.code) ? fn.self : !!bound },
            keyOf(callee) === 'call' ? passed(args.slice(1), self, [fn, ...(fn.also ?? [])]) : applied(args[1], self),
          );
        if (bound) through(args[0]!, self, code);
        else code();
        return;
      }
    }
    if (ts.isCallExpression(node) && args[0] && known(args[0], self) === 'object' && isAccess(callee)) {
      let found = false;
      through(args[0], self, () => (found = defines(node, keyOf(callee), args)));
      if (found) return;
    }
    if (wide && isAccess(callee) && values.some((value) => isObject(value) || value === 'near'))
      keep(callee.expression);
    if (typeof target === 'object') {
      const method = ts.isPropertyAccessExpression(callee) && ts.isMethodDeclaration(target.code) && callee;
      const exact =
        method &&
        (method.expression.kind === ts.SyntaxKind.SuperKeyword ||
          (isThis(method.expression) && !replaced.has(method.name.text)));
      const others = wide && !target.bound ? othersIn(target.code, args) : undefined;
      const direct = {
        ...target,
        ...(ts.isCallExpression(node) && { call: node }),
        ...(others && { others }),
      };
      const code = () => run(direct, values, exact && !ts.isOptionalChain(node) && surely(node));
      if (isAccess(callee) && known(callee.expression, self) === 'object') through(callee.expression, self, code);
      else code();
      return;
    }
    if (wide && ts.isNewExpression(node)) {
      const own = checker.getTypeAtLocation(node).symbol?.valueDeclaration;
      if (own && ts.isClassLike(own) && !platformFile(own.getSourceFile())) create(lineage(own, checker), values);
    } else if (ts.isNewExpression(node) && values.some(Boolean)) {
      const d = ts.isIdentifier(callee)
        ? resolveSymbol(callee, checker)?.declarations?.find(ts.isClassLike)
        : undefined;
      const code = d && constructorOf(d);
      if (code) run({ code, self: false }, values);
    }
    const d = checker.getResolvedSignature(node)?.declaration;
    // `Object.values(this)`
    const object = args[values.findIndex(isObject)];
    if (object && d && platformFile(d.getSourceFile()) && readsArgument.test(callee.getText())) {
      // JSON omits absent fields. Keep checking calls that can invoke user code through a hook or a nested object.
      const plainJSON =
        callee.getText() === 'JSON.stringify' &&
        args.length === 1 &&
        isThis(object) &&
        ts.isExpressionStatement(node.parent) &&
        !checked &&
        !patched &&
        !sharedBeforeCall &&
        !replaced.has('toJSON') &&
        !getters.size &&
        instance &&
        !instance.getProperty('toJSON') &&
        instance.getProperties().every((p) => p.flags & ts.SymbolFlags.Method || isPlain(checker.getTypeOfSymbol(p)));
      if (!plainJSON) readAll(object);
    }
    const of = isAccess(callee) ? leads([callee.expression], self) : undefined;
    const place = d && ts.findAncestor(d, ts.isInterfaceDeclaration);
    if (
      place &&
      platformFile(place.getSourceFile()) &&
      runsCallback.test(place.name.text) &&
      !place.name.text.startsWith('Weak')
    )
      for (const [i, value] of values.entries())
        if (typeof value === 'object') {
          const name = isAccess(callee) && keyOf(callee);
          // A dense element of a fresh array guarantees at least one synchronous invocation.
          const list = isAccess(callee) && callee.expression;
          const definite =
            i === 0 &&
            name === 'forEach' &&
            place.name.text === 'Array' &&
            list &&
            ts.isArrayLiteralExpression(list) &&
            list.elements.some((e) => !ts.isOmittedExpression(e) && !ts.isSpreadElement(e)) &&
            args.length === 1 &&
            ts.isArrowFunction(value.code) &&
            value.code === args[0] &&
            !of;
          const reduce = name === 'reduce' || name === 'reduceRight';
          const callback =
            wide && i === 0 && !reduce && isObject(values[1]) && !ts.isArrowFunction(value.code)
              ? { ...value, self: true }
              : value;
          const invoke = () =>
            run(
              callback,
              value.code.parameters.map((_, j) => (wide && reduce && !j ? (values[1] ?? of) : of)),
            );
          if (definite) invoke();
          else maybe(invoke);
        }
  }

  /** A private module literal used only as this source still has its own enumerable properties. */
  function defaults(arg: ts.Expression) {
    if (!ts.isIdentifier(arg)) return;
    const file = arg.getSourceFile();
    const d = symbolOf(arg)?.valueDeclaration;
    if (
      !d ||
      !ts.isVariableDeclaration(d) ||
      !ts.isIdentifier(d.name) ||
      !d.initializer ||
      !ts.isObjectLiteralExpression(d.initializer) ||
      !ts.isVariableDeclarationList(d.parent) ||
      !(d.parent.flags & ts.NodeFlags.Const) ||
      !ts.isVariableStatement(d.parent.parent) ||
      d.parent.parent.parent !== file ||
      d.parent.parent.modifiers?.length ||
      !ts.isExternalModule(file)
    )
      return;
    const names = namesOf(file);
    if (names.has('eval') || names.get(arg.text)?.some((use) => use !== d.name && use !== arg)) return;
    if (
      d.initializer.properties.every(
        (p) =>
          ts.isPropertyAssignment(p) &&
          ts.isIdentifier(p.name) &&
          p.name.text !== '__proto__' &&
          ts.isNumericLiteral(p.initializer),
      )
    )
      return d.initializer.properties;
  }

  /** `Object.assign(this, { x })` and `Object.defineProperty(this, 'x', { value })`. */
  function defines(node: ts.CallExpression, name: string | undefined, args: ts.Expression[]): boolean {
    const object = (node.expression as ts.PropertyAccessExpression).expression;
    if (!ts.isIdentifier(object) || (object.text !== 'Object' && object.text !== 'Reflect')) return false;
    const exact = surely(node) && isThis(args[0]!);
    // An accessor that is not found gets the object as its receiver.
    const describes = (given: ts.Expression | undefined): boolean => {
      const as = given && unwrap(given);
      return (
        !!as &&
        ts.isObjectLiteralExpression(as) &&
        as.properties.every((p) => {
          const key = p.name && memberKey(p.name);
          if (key !== 'get' && key !== 'set') return key !== undefined;
          return hasBody(p) || (ts.isPropertyAssignment(p) && isFunctionValue(unwrap(p.initializer)));
        })
      );
    };
    const all = name === 'defineProperties' && args[1] && unwrap(args[1]);
    if (
      wide &&
      (name === 'defineProperty'
        ? !describes(args[2])
        : name === 'defineProperties' &&
          !(
            all &&
            ts.isObjectLiteralExpression(all) &&
            all.properties.every((p) => ts.isPropertyAssignment(p) && describes(p.initializer))
          ))
    )
      leaked = true;
    const define = (key: string, value: boolean) => {
      set?.add(key);
      if (exact && value) set?.add(certainly(key));
      replaced.add(key);
    };
    if (name === 'defineProperty' && args[1] && ts.isStringLiteralLike(args[1])) {
      const [, { text: key }, as] = args as [ts.Expression, ts.StringLiteralLike, ts.Expression?];
      const value =
        !!as &&
        ts.isObjectLiteralExpression(as) &&
        as.properties.some(
          (p) =>
            (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
            memberKey(p.name) === 'value' &&
            hasValue(checker.getTypeAtLocation(ts.isPropertyAssignment(p) ? p.initializer : p.name)),
        );
      if (wide && as && ts.isObjectLiteralExpression(as)) {
        for (const p of as.properties)
          if (p.name && ['get', 'set'].includes(memberKey(p.name) ?? '')) {
            const accessor = ts.isPropertyAssignment(p)
              ? known(p.initializer, true)
              : hasBody(p)
                ? { code: p, self: true }
                : undefined;
            if (typeof accessor === 'object')
              (memberKey(p.name) === 'get' ? getters : setters).set(key, { ...accessor, self: true });
          }
      }
      define(key, value);
      // It replaces the value that the field has.
      if (!value) {
        set?.delete(certainly(key));
        if (as && ts.isObjectLiteralExpression(as) && !as.properties.some((p) => p.name && memberKey(p.name) === 'get'))
          set?.delete(key);
      }
    } else if (name === 'assign' || name === 'defineProperties') {
      for (const arg of args.slice(1)) {
        const type = checker.getTypeAtLocation(arg);
        // An options parameter may have extra members. A source of type any may have no keys at all.
        const source = unwrap(arg);
        const d = ts.isIdentifier(source) && symbolOf(source)?.valueDeclaration;
        if (type.flags & ts.TypeFlags.Any || (d && ts.isParameter(d))) patched = true;
        const literal = ts.isObjectLiteralExpression(arg)
          ? arg.properties
          : name === 'assign' && object.text === 'Object' && isGlobal(object) && args.length === 2
            ? (defaults(arg) ?? [])
            : [];
        for (const p of checker.getPropertiesOfType(type)) {
          const setter = name === 'assign' && member(p.name, 0, ts.SyntaxKind.GetAccessor);
          if (setter && ts.isSetAccessorDeclaration(setter) && hasBody(setter)) {
            maybe(() => run({ code: setter, self: true }, []));
            continue;
          }
          if (
            p.flags & ts.SymbolFlags.Property &&
            !(p.flags & ts.SymbolFlags.Optional) &&
            hasValue(checker.getTypeOfSymbol(p))
          ) {
            const own = literal.find((m) => m.name && memberKey(m.name) === p.name);
            if (
              name === 'defineProperties' &&
              own &&
              ts.isPropertyAssignment(own) &&
              ts.isObjectLiteralExpression(own.initializer) &&
              !own.initializer.properties.some(
                (m) =>
                  (m.name && memberKey(m.name) === 'get') ||
                  (ts.isPropertyAssignment(m) &&
                    memberKey(m.name) === 'value' &&
                    hasValue(checker.getTypeAtLocation(m.initializer))),
              )
            ) {
              set?.delete(p.name);
              set?.delete(certainly(p.name));
              replaced.add(p.name);
            } else define(p.name, name === 'assign' && !!own);
          }
        }
      }
    } else if (name === 'deleteProperty') {
      remove(args[1] && ts.isStringLiteralLike(args[1]) ? args[1].text : undefined);
    } else return false;
    return true;
  }

  function loop(code: () => void, once = false) {
    const states: Fields[] = [];
    breaks.push({ states });
    const before = copy(set);
    code();
    // The next round starts with what this one leaves in a variable.
    const after = set;
    set = states.reduce(both, both(before, set));
    code();
    set = both(after, set);
    breaks.pop();
    set = states.reduce(both, once ? set : (both(before, set) ?? before));
  }

  /** The code that runs the parameters of the constructors, whose values nobody knows. */
  const isGiven = (node: ts.Expression) => {
    const value = known(node, false);
    return typeof value !== 'object' || value.weak;
  };
  /** Whether an expression names the new object, in the code that runs. */
  const isObjectName = (node: ts.Node, self: boolean) =>
    node.kind === ts.SyntaxKind.ThisKeyword
      ? self
      : ts.isIdentifier(node) && names.size > 0 && isObject(names.get(symbolOf(node)!));
  /** Whether a use of the object gives it to no other code, so that the walk still knows each name for it. */
  function keeps(node: ts.Node): boolean {
    const { parent } = node;
    // Binding the argument does not pass it on. The walk visits the defaults and body separately.
    if (ts.isParameter(parent) && parent.name === node) return true;
    if (wrapper(parent)) return keeps(parent);
    // An unknown key on a helper argument can run a getter, even when the argument has type any.
    if (ts.isElementAccessExpression(parent) && node.kind !== ts.SyntaxKind.ThisKeyword && keyOf(parent) === undefined)
      return false;
    if (isAccess(parent)) return parent.expression === node;
    if (ts.isVariableDeclaration(parent)) {
      const symbol = ts.isIdentifier(parent.name) && checker.getSymbolAtLocation(parent.name);
      if (ts.isObjectBindingPattern(parent.name)) return true;
      return parent.initializer !== node || (!!symbol && isFixed(symbol, checker));
    }
    if (ts.isExpressionStatement(parent) || ts.isTypeOfExpression(parent)) return true;
    // A fluent method can return this without giving any other code access to it.
    if (discarded && ts.isReturnStatement(parent) && ts.findAncestor(parent, ts.isFunctionLike) === discarded)
      return true;
    // An object passes each of these tests, so its value goes no further.
    if (ts.isIfStatement(parent) || ts.isPrefixUnaryExpression(parent)) return tested(node);
    if (ts.isConditionalExpression(parent)) return parent.condition === node;
    if (ts.isBinaryExpression(parent)) {
      const { kind } = parent.operatorToken;
      if (kind === AmpersandAmpersandToken && parent.left === node) return true;
      // `this == 1` converts the object.
      const other = parent.left === node ? parent.right : parent.left;
      if (kind === EqualsEqualsToken || kind === ExclamationEqualsToken) return isNil(unwrap(other));
      return equal.includes(kind) || unequal.includes(kind);
    }
    // A function that the walk follows with its arguments.
    if (!ts.isCallExpression(parent)) return false;
    // `f.bind(this)` runs nothing, and gives the object only to that function.
    if (isAccess(parent.expression) && keyOf(parent.expression) === 'bind' && parent.arguments[0] === node) {
      const code = reached!().functions(parent.expression.expression);
      for (const one of code ?? []) capturing.add(one);
      track(parent, true);
      return !!code && parent.arguments.length === 1;
    }
    // These give their first argument back.
    if (
      /^Object\.(assign|definePropert(y|ies)|freeze|seal)$/.test(parent.expression.getText()) &&
      parent.arguments[0] === node
    )
      return ts.isExpressionStatement(parent.parent);
    return !unfollowed && !!parameterOf(node, parent);
  }
  /** The parameter that gets an argument, if the walk follows the function and each use of the parameter. */
  function parameterOf(node: ts.Node, { expression, arguments: args }: ts.CallExpression): ts.Symbol | undefined {
    const i = args.indexOf(node as ts.Expression);
    const target = certain(known(expression, false), expression, false);
    if (i < 0 || typeof target !== 'object' || target.weak || target.also || target.bound) return;
    if (args.some(ts.isSpreadElement)) return;
    const p = target.code.parameters[i];
    const symbol = p && ts.isIdentifier(p.name) && !p.dotDotDotToken && checker.getSymbolAtLocation(p.name);
    if (symbol && isFixed(symbol, checker) && !/\barguments\b/.test(target.code.body.getText())) return symbol;
  }
  /** Note where a function that uses the object goes. Only code that the walk follows can run it while it is kept. */
  function track(node: ts.Node, self: boolean): void {
    const { parent } = node;
    if (released) return;
    if (wrapper(parent)) return track(parent, self);
    if (ts.isFunctionDeclaration(node)) {
      const symbol = node.name && !isShared(node) && checker.getSymbolAtLocation(node.name);
      if (symbol) return void keptIn.add(symbol);
    }
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) && !isShared(parent)) {
      const symbol = checker.getSymbolAtLocation(parent.name);
      if (symbol && isFixed(symbol, checker)) return void keptIn.add(symbol);
    }
    if (ts.isPropertyDeclaration(parent) && !isStaticMember(parent) && chain.includes(parent.parent)) {
      const key = memberKey(parent.name);
      if (key !== undefined) return void keptIn.add(key);
    }
    if (ts.isBinaryExpression(parent)) {
      const { left, operatorToken } = parent;
      const key =
        ts.isPropertyAccessExpression(left) && isObjectName(left.expression, self) ? left.name.text : undefined;
      const stored = operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isExpressionStatement(parent.parent);
      if (key !== undefined && stored) return void keptIn.add(key);
    }
    if (ts.isExpressionStatement(parent) || ts.isTypeOfExpression(parent) || ts.isPrefixUnaryExpression(parent)) return;
    if (ts.isIfStatement(parent)) return;
    if (isAccess(parent) && parent.expression === node && ['call', 'apply', 'bind'].includes(keyOf(parent) ?? '')) {
      // `f.bind(this)` gives another function that uses the object.
      if (!isCalled(parent)) released = true;
      else if (keyOf(parent) === 'bind') track(parent.parent, self);
      return;
    }
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
      if (parent.expression === node) return;
      const d = checker.getResolvedSignature(parent)?.declaration;
      const place = d && ts.findAncestor(d, ts.isInterfaceDeclaration)?.name.text;
      const callee = unwrap(parent.expression);
      const name = isAccess(callee) ? keyOf(callee) : callee.getText();
      const platform = !!d && platformFile(d.getSourceFile());
      // This runs it only during the call, which the walk follows.
      if (platform && parent.arguments?.[0] === node && onlyRuns.test(name ?? '') && !/Iter/.test(place ?? '')) return;
      if (platform && runsLater.test(name ?? '')) return void (scheduled = true);
      if (platformResizeObserver(parent, checker, files)) return void (scheduled = true);
      const symbol = ts.isCallExpression(parent) && parameterOf(node, parent);
      if (symbol) return void keptIn.add(symbol);
    }
    released = true;
  }
  const isStore = (node: ts.Node) =>
    ts.isBinaryExpression(node.parent) &&
    node.parent.left === node &&
    node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  const isDeclarationName = ({ parent }: ts.Node) =>
    ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isFunctionDeclaration(parent);
  const deferred = new Set<ts.ConditionalExpression>();
  const binds = new Set<ts.CallExpression>();
  const noted = new Set<ts.Node>();
  /** Whether `noteUses` looks at code that the walk does not go through now. */
  let unfollowed = false;
  /** Note the uses of the object in a statement or an initial value, and the functions there that use it. */
  function noteUses(node: ts.Node, self: boolean, code?: ts.Node) {
    if (leaked && code) return;
    if (ts.isTypeNode(node)) return;
    if (
      ts.isStatement(node) &&
      !code &&
      ![
        ts.SyntaxKind.ExpressionStatement,
        ts.SyntaxKind.VariableStatement,
        ts.SyntaxKind.ClassDeclaration,
        ts.SyntaxKind.FunctionDeclaration,
      ].includes(node.kind)
    ) {
      // Each statement in it is visited later.
      const note = (child: ts.Node): void => {
        if (ts.isCaseBlock(child) || ts.isCaseClause(child) || ts.isCatchClause(child)) ts.forEachChild(child, note);
        else if (!ts.isStatement(child)) noteUses(child, self);
      };
      ts.forEachChild(node, note);
      return;
    }
    // A function with `super.m()` uses the object too.
    if (isObjectName(node, self) || (code && self && node.kind === ts.SyntaxKind.SuperKeyword)) {
      if (code) {
        track(code, self);
        capturing.add(code);
      }
      // In this.x = test ? this : f(), the store cannot expose this to f(). Keep the exposure for the
      // assignment itself (including setters) and all subsequent calls. Never defer a closure capture.
      const choice = node.parent;
      if (
        !code &&
        node.kind === ts.SyntaxKind.ThisKeyword &&
        ts.isConditionalExpression(choice) &&
        choice.condition !== node &&
        ts.isBinaryExpression(choice.parent) &&
        choice.parent.right === choice &&
        choice.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isExpressionStatement(choice.parent.parent) &&
        ts.isPropertyAccessExpression(choice.parent.left) &&
        choice.parent.left.expression.kind === ts.SyntaxKind.ThisKeyword
      )
        deferred.add(choice);
      else if (!keeps(node)) {
        // Looking up the method and its bind property precedes giving bind the receiver.
        const call = node.parent;
        if (
          !code &&
          node.kind === ts.SyntaxKind.ThisKeyword &&
          ts.isCallExpression(call) &&
          call.arguments.length === 1 &&
          call.arguments[0] === node &&
          ts.isPropertyAccessExpression(call.expression) &&
          call.expression.name.text === 'bind' &&
          ts.isPropertyAccessExpression(call.expression.expression) &&
          call.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
          ts.isBinaryExpression(call.parent) &&
          call.parent.right === call &&
          ts.isPropertyAccessExpression(call.parent.left) &&
          call.parent.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
          call.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isExpressionStatement(call.parent.parent)
        )
          binds.add(call);
        else leaked = true;
      }
      return;
    }
    if (isAccess(node) && keptIn.size && isObjectName(node.expression, self)) {
      const key = keyOf(node);
      if (key === undefined || (keptIn.has(key) && !isStore(node))) track(node, self);
    }
    if (ts.isPropertyAccessExpression(node)) return noteUses(node.expression, self, code);
    if (ts.isObjectBindingPattern(node) && keptIn.size) released = true;
    // A function that runs a parameter which holds such a function uses the object too.
    if (code && ts.isIdentifier(node) && capturing.size && !capturing.has(code)) {
      const held = names.get(symbolOf(node)!);
      if (typeof held === 'object' && [held, ...(held.also ?? [])].some((one) => capturing.has(one.code))) {
        capturing.add(code);
        track(code, self);
      }
    }
    // A function that is declared further below.
    const d = ts.isIdentifier(node) && symbolOf(node)?.valueDeclaration;
    if (d && ts.isFunctionDeclaration(d) && !isShared(d) && !noted.has(d)) {
      noted.add(d);
      noteUses(d, self);
      noted.delete(d);
    }
    if (ts.isIdentifier(node) && keptIn.size && keptIn.has(symbolOf(node)!) && !isDeclarationName(node))
      track(node, self);
    const own = ts.isFunctionLike(node) && !ts.isArrowFunction(node);
    const inner = ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node) || ts.isPropertyDeclaration(node);
    ts.forEachChild(node, (child) =>
      noteUses(child, self && !own && !ts.isClassElement(node), inner ? (code ?? node) : code),
    );
  }
  /** The fields that are not set yet and that no other code can read as far as the walk has come. */
  const unseen = () => [...fields].filter((key) => missing(key) && !exposed.has(key));
  /** The missing fields that a read can give, if its object can be the new one. */
  function readsMissing({ node, key, type }: FieldRead, unset: string[]): string[] {
    const names = key === undefined ? unset : unset.filter((name) => name === key);
    if (!names.length || (key !== undefined && throws(node)) || !canBeInstance(type)) return [];
    // A key that is not known can also run an accessor.
    const runs = key === undefined && chain.some(({ members }) => members.some(ts.isAccessor));
    if (!runs && isAccess(node) && tested(node)) {
      const code = ts.findAncestor(node, ts.isClassElement) ?? ts.findAncestor(node, ts.isFunctionDeclaration);
      if (!code || !isChecked(code)) return [];
    }
    return names;
  }
  const instances = new Map<ts.Type, boolean>();
  function canBeInstance(given: ts.Type): boolean {
    const cached = instances.get(given);
    if (cached !== undefined) return cached;
    const type = checker.getBaseConstraintOfType(given) ?? given;
    const can =
      !!(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) ||
      (type.isUnion()
        ? type.types.some(canBeInstance)
        : !isPlain(type) && !!instance && checker.isTypeAssignableTo(instance, type));
    instances.set(given, can);
    return can;
  }
  /** Whether an expression names a class of the project, so that no derived class can take its place. */
  const isClassName = (node: ts.Expression) => {
    const d = ts.isIdentifier(node) && resolveSymbol(node, checker)?.valueDeclaration;
    return !!d && ts.isClassDeclaration(d) && !d.getSourceFile().isDeclarationFile;
  };
  /** A plain helper only stores parameters in its own fields. The caller omits the argument that could cause a throw. */
  function storesOnly(node: ts.NewExpression) {
    if (!isClassName(node.expression) || node.arguments?.some(ts.isSpreadElement)) return false;
    const symbol = resolveSymbol(node.expression, checker);
    const cls = symbol?.valueDeclaration;
    if (
      !cls ||
      !ts.isClassDeclaration(cls) ||
      cls.heritageClauses ||
      ts.getDecorators(cls)?.length ||
      writesOf(cls.getSourceFile(), checker).has(symbol)
    )
      return false;
    const ctor = constructorOf(cls);
    if (
      !ctor ||
      ctor.parameters.some((p) => !!p.modifiers || !!p.initializer || !ts.isIdentifier(p.name) || !!p.dotDotDotToken)
    )
      return false;
    const own = new Set<string>();
    for (const member of cls.members) {
      if (member === ctor) continue;
      if (!ts.isPropertyDeclaration(member) || member.initializer || member.modifiers || !ts.isIdentifier(member.name))
        return false;
      own.add(member.name.text);
    }
    return ctor.body.statements.every((line) => {
      if (
        ts.isIfStatement(line) &&
        !line.elseStatement &&
        skippedForOmission(line, line.expression, ctor, node.arguments?.length ?? 0)
      )
        return true;
      if (!ts.isExpressionStatement(line) || !ts.isBinaryExpression(line.expression)) return false;
      const { left, operatorToken, right } = line.expression;
      return (
        operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(left) &&
        left.expression.kind === ts.SyntaxKind.ThisKeyword &&
        own.has(left.name.text) &&
        ts.isIdentifier(right) &&
        ctor.parameters.some((p) => checker.getSymbolAtLocation(p.name) === checker.getSymbolAtLocation(right))
      );
    });
  }
  /** Look at the code that a node can run and that the walk does not follow, once other code can have the object. */
  function outside(node: ts.Node, self: boolean) {
    if (!reached || !set || platformResizeObserver(node, checker, files)) return;
    // The walk runs the base class.
    if (
      !(leaked || capturing.size) ||
      (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword)
    )
      return;
    const unset = unseen();
    if (!unset.length) return;
    const of = isAccess(node) ? node.expression : undefined;
    const callee = ts.isCallExpression(node) ? certain(calleeOf(node, self), node.expression, self) : undefined;
    const exact = typeof callee === 'object' && !callee.weak;
    // Calls of the returned closure still see the callback in capturing. Argument expressions are visited separately.
    if (
      exact &&
      !callee.also &&
      !callee.bound &&
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.arguments.length === 1 &&
      ts.isArrowFunction(node.arguments[0]!) &&
      returnsClosure(callee.code)
    )
      return;
    const step = reached().step(node);
    const { reads, given, handed } = step;
    // The walk goes through the code that gets these arguments, so it finds each call of one.
    const follows = ts.isNewExpression(node) ? isClassName(node.expression) : exact;
    const passedOn = follows ? [] : handed!.given.map((one) => known(one, self));
    // Other code can run each function that it gets.
    const code = follows
      ? step.code
      : [
          ...step.code,
          ...handed!.code,
          ...passedOn.flatMap((one) =>
            typeof one === 'object' ? [one, ...(one.also ?? [])].map(({ code }) => code) : [],
          ),
        ];
    const unknown =
      step.unknown || (!follows && (handed!.unknown || passedOn.some((one) => typeof one !== 'object' || one.weak)));
    if (
      !caught &&
      (leaked || released || scheduled) &&
      (ts.isThrowStatement(node) || (reached().canThrow(code) && !(ts.isNewExpression(node) && storesOnly(node))))
    ) {
      const { file, line } = location(node);
      for (const key of unset) {
        if (abandoned.has(key)) continue;
        abandoned.set(
          key,
          `The constructor can throw before setting \`${key}\` in line ${line} of ${basename(file)} after other code got the object. Set \`${key}\` first`,
        );
      }
    }
    const own = !!of && known(of, self) === 'object';
    if (leaked && !(of && isOther(of)))
      for (const one of reads) {
        // The walk follows a read of a known field.
        if (one.given || (own && one.key !== undefined)) continue;
        expose(node, readsMissing(one, unset));
      }
    const followed = new Set<ts.Node>(
      typeof callee === 'object' ? [callee.code, ...(callee.also ?? []).map((one) => one.code)] : [],
    );
    const args = ts.isNewExpression(node) ? passed([...(node.arguments ?? [])], self) : [];
    // The walk runs the others.
    const rest = code.filter(
      (one) =>
        !followed.has(one) &&
        !(own && chain.includes(one.parent as ts.ClassLikeDeclaration)) &&
        !(ts.isConstructorDeclaration(one) && args.some(Boolean)),
    );
    const any = (unknown && !exact) || given?.some((part) => known(part, self) !== 'object' && isGiven(part));
    // If a function that is not found throws, the callbacks that wait for a promise still run.
    const waiting = scheduled && !caught && (any || reached().canThrow(code, true));
    possible(node, rest, any || waiting, waiting);
  }
  function expose(node: ts.Node, keys: string[]) {
    const { file, line } = location(node);
    for (const key of keys)
      exposed.set(
        key,
        `\`${key}\` can be read before the constructor sets it, because line ${line} of ${basename(file)} runs code that gets the new object and that the check cannot follow. Set \`${key}\` first`,
      );
  }
  /** Look at code that possibly runs, and if it can be any function, also at each one that uses the object. */
  function possible(node: ts.Node, others: ts.Node[], any = false, waiting = false) {
    const unset = unseen();
    if (!reached || !unset.length || !(any || others.length)) return;
    // Each function that uses the object is still where only the walk finds it.
    if (!leaked && !released && !waiting) return;
    const all = reached().reach(others);
    if (leaked && (any || all.unknown)) return expose(node, unset);
    if (!leaked && !any && !all.unknown && !all.code.some((one) => capturing.has(one))) return;
    if (!leaked) {
      // Such a function, or a method that it calls, can give the object to other code.
      unfollowed = true;
      const note = (child: ts.Node): void => {
        if (ts.isStatement(child) || ts.isExpression(child)) noteUses(child, true);
        if (!ts.isFunctionLike(child) && !ts.isExpression(child)) ts.forEachChild(child, note);
      };
      for (const one of reached().reach([...capturing]).code)
        if (capturing.has(one) || chain.includes(one.parent as ts.ClassLikeDeclaration)) ts.forEachChild(one, note);
      unfollowed = false;
      if (leaked) return possible(node, others, any);
    }
    for (const one of leaked ? all.reads : reached().reach([...capturing]).reads) {
      // As long as other code does not have the object, a call such as `console.log()` cannot give it away.
      if (one.given && (leaked || (one.given.kind !== ts.SyntaxKind.ThisKeyword && !canLead(one.given)))) continue;
      expose(node, readsMissing(one, unset));
    }
  }
  /** Whether an expression can give the new object while no other code has it: not if it starts at another one. */
  function canLead(given: ts.Expression): boolean {
    let node = unwrap(given);
    while (isAccess(node)) node = unwrap(node.expression);
    if (!ts.isIdentifier(node)) return true;
    const symbol = symbolOf(node);
    return !!symbol?.valueDeclaration && !platformFile(symbol.valueDeclaration.getSourceFile()) && !isOther(node);
  }
  /** For each parameter of a function, whether a call certainly gives it another object than the new one. */
  const othersIn = (code: Code, args: ts.Expression[]) =>
    code.parameters.map(({ initializer }, i) => {
      const given = args[i] ?? initializer;
      if (args.slice(0, i + 1).some(ts.isSpreadElement) || !given) return false;
      return isOther(given) && (!initializer || isOther(initializer));
    });
  /** Whether an expression is certainly not the new object: a parameter of its constructor, or a new object. */
  function isOther(given: ts.Expression): boolean {
    const node = unwrap(given);
    if (makesObject(node) || ts.isNewExpression(node)) return true;
    const symbol = ts.isIdentifier(node) && symbolOf(node);
    const d = symbol && symbol.valueDeclaration;
    if (!d || !isFixed(symbol, checker)) return false;
    if (ts.isParameter(d)) return strangers.has(symbol);
    // The rest of a pattern is a new object.
    if (ts.isBindingElement(d)) return !!d.dotDotDotToken;
    return ts.isVariableDeclaration(d) && !!d.initializer && isOther(d.initializer);
  }

  /** An omitted argument leaves a plain parameter undefined until its first use. */
  function skippedForOmission(
    node: ts.Node,
    test: ts.Expression,
    constructor: Code | undefined = omittedIn,
    supplied = 0,
  ) {
    if (!constructor || node.parent !== constructor.body || !ts.isBinaryExpression(test)) return false;
    const { left, right, operatorToken } = test;
    if (operatorToken.kind !== ExclamationEqualsEqualsToken || !ts.isIdentifier(left) || !ts.isIdentifier(right))
      return false;
    const symbol = checker.getSymbolAtLocation(right);
    const parameter = checker.getSymbolAtLocation(left);
    if (!symbol || !checker.isUndefinedSymbol(symbol) || parameter?.declarations?.length !== 1) return false;
    const [declaration] = parameter.declarations;
    if (
      !declaration ||
      !ts.isParameter(declaration) ||
      declaration.parent !== constructor ||
      declaration.dotDotDotToken
    )
      return false;
    if (constructor.parameters.indexOf(declaration) < supplied) return false;
    if (constructor.parameters.some((p) => !!p.initializer || !ts.isIdentifier(p.name))) return false;
    // A function below the test can run before it, including assignments through destructuring or direct eval.
    // Require every reference to the parameter to be within this guarded statement.
    const used = (at: ts.Node): boolean => {
      if (at === node) return false;
      if (ts.isIdentifier(at)) return at.text === 'eval' || at.text === left.text;
      return !!ts.forEachChild(at, used);
    };
    return !used(constructor.body);
  }

  function visit(node: ts.Node, self: boolean): void {
    if (found || !set) return;
    if (wide) {
      if (ts.isStatement(node)) noteUses(node, self);
      outside(node, self);
      if (found) return;
    }
    if (waits(node)) {
      ts.forEachChild(node, (child) => visit(child, self));
      waited = true;
      // A constructor can have thrown before it set its last fields. The proofs that read any other field that is
      // missing are refused through `unset`. A variable can still hold a missing value.
      for (const key of late?.keys() ?? fields) if (fields.has(key)) set?.add(key);
      return;
    }
    if (ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword) {
      const symbol = ts.isIdentifier(node) && names.size + held.size ? symbolOf(node) : undefined;
      if (symbol && held.has(symbol)) read(node, symbol);
      if (symbol ? !isObject(names.get(symbol)) : node.kind !== ts.SyntaxKind.ThisKeyword || !self) return;
      // Each of these runs a method of the object, such as `valueOf`.
      const { parent } = node;
      const converts = ts.isPrefixUnaryExpression(parent) && parent.operator !== ExclamationToken;
      if (converts || ts.isTemplateSpan(parent) || ts.isForOfStatement(parent)) readAll(node);
      return;
    }
    if (wide && ts.isClassLike(node))
      for (const m of node.members)
        if (ts.isClassStaticBlockDeclaration(m)) maybe(() => visit(m.body, false));
        else if (ts.isPropertyDeclaration(m) && isStaticMember(m) && m.initializer) visit(m.initializer, false);
    if (ts.isTypeNode(node) || ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    const next = (child: ts.Node | undefined) => child && visit(child, self);
    if (
      wide &&
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)
    ) {
      next(node.operand);
      assign(node.operand, self);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      if (ts.isCallExpression(node) && ts.isOptionalChain(node)) maybe(() => call(node, self));
      else call(node, self);
    } else if (isAccess(node)) {
      const isSuper = node.expression.kind === ts.SyntaxKind.SuperKeyword;
      if (!isSuper && known(node.expression, self) !== 'object') {
        if (known(node.expression, self) === 'near')
          readNear(node, checker.getTypeAtLocation(node.expression), keyOf(node));
        // `o?.[this.m()]`
        if (ts.isOptionalChain(node)) maybe(() => ts.forEachChild(node, next));
        else ts.forEachChild(node, next);
      } else {
        if (!isSuper) look(node.expression, self);
        if (ts.isElementAccessExpression(node)) next(node.argumentExpression);
        const key = keyOf(node);
        const from = isSuper ? chain.indexOf(ts.findAncestor(node, ts.isClassLike)!) + 1 : 0;
        if (key !== undefined && isSuper) get(node, key, from);
        else if (key !== undefined) through(node.expression, self, () => get(node, key));
        else if (wide)
          for (const { node: at, key: name } of reached!().step(node).reads) {
            if (name !== undefined) maybe(() => get(at, name, from));
            else {
              const keys = at === node && localKeys(node, checker);
              if (!keys) readAll(at);
              else for (const field of keys) maybe(() => get(at, field, from));
            }
          }
      }
    } else if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      const lazy = [AmpersandAmpersandToken, BarBarToken, QuestionQuestionToken];
      const lazyStore = [
        ts.SyntaxKind.AmpersandAmpersandEqualsToken,
        ts.SyntaxKind.BarBarEqualsToken,
        ts.SyntaxKind.QuestionQuestionEqualsToken,
      ];
      if (op === ts.SyntaxKind.EqualsToken) {
        const target = unwrap(node.left);
        const symbol = ts.isIdentifier(target) && resolveSymbol(target, checker);
        if (symbol && ts.isExpressionStatement(node.parent)) {
          store(symbol, node.right, self);
          return;
        }
        next(node.right);
        assign(node.left, self, valueOf(node.right, self), checker.getTypeAtLocation(node.right));
      } else if (lazyStore.includes(op)) {
        next(node.left);
        maybe(() => next(node.right));
        const target = unwrap(node.left);
        const symbol = ts.isIdentifier(target) && symbolOf(target);
        if (symbol) hold(symbol, valueOf(node.right, self));
        else if (op !== ts.SyntaxKind.AmpersandAmpersandEqualsToken) assign(node.left, self);
      } else if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment) {
        next(node.left);
        next(node.right);
        assign(node.left, self);
      } else {
        next(node.left);
        if (lazy.includes(op))
          maybe(() => {
            if (op !== QuestionQuestionToken) assume(node.left, op === AmpersandAmpersandToken, self);
            next(node.right);
          });
        else next(node.right);
        if (
          wide &&
          [
            ts.SyntaxKind.PlusToken,
            ts.SyntaxKind.LessThanToken,
            ts.SyntaxKind.LessThanEqualsToken,
            ts.SyntaxKind.GreaterThanToken,
            ts.SyntaxKind.GreaterThanEqualsToken,
          ].includes(op) &&
          [node.left, node.right].some((e) => known(e, self) === 'object')
        )
          convert();
      }
    } else if (ts.isSpreadElement(node) || ts.isSpreadAssignment(node)) {
      if (known(node.expression, self) === 'object') readAll(node);
      else next(node.expression);
    } else if (ts.isVariableDeclaration(node)) {
      if (!node.initializer) return;
      const value = known(node.initializer, self);
      const symbol = ts.isIdentifier(node.name) && checker.getSymbolAtLocation(node.name);
      if (symbol) {
        store(symbol, node.initializer, self, true);
        return;
      }
      next(node.initializer);
      if (wide && ts.isArrayBindingPattern(node.name)) iterate(node.initializer, self);
      pattern(node.name as ts.BindingPattern, value);
      if (wide || value !== 'object') next(node.name);
    } else if (wide && ts.isBindingElement(node)) {
      if (node.initializer) maybe(() => next(node.initializer));
      if (!ts.isIdentifier(node.name)) next(node.name);
    } else if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
      const [test, yes, no] = ts.isIfStatement(node)
        ? [node.expression, node.thenStatement, node.elseStatement]
        : [node.condition, node.whenTrue, node.whenFalse];
      if (node === firstOwn && !checked) {
        next(test);
        return next(yes);
      }
      next(test);
      if (skippedForOmission(node, test)) return next(no);
      const before = copy(set);
      // At the top level of a constructor only one arm can run. Retain either leak after the join.
      const separate =
        ts.isIfStatement(node) && ts.isBlock(node.parent) && ts.isConstructorDeclaration(node.parent.parent);
      const previous = leaked;
      assume(test!, true, self);
      next(yes);
      const thenLeak = leaked;
      if (separate) leaked = previous;
      const after = set;
      set = before;
      assume(test!, false, self);
      // If this direct test is false, the field is already truthy. Only
      // retain that fact when the other branch certainly fills the field.
      if (
        self &&
        ts.isIfStatement(node) &&
        !no &&
        ts.isPrefixUnaryExpression(node.expression) &&
        node.expression.operator === ExclamationToken &&
        ts.isPropertyAccessExpression(node.expression.operand)
      ) {
        const access = node.expression.operand;
        const key = access.name.text;
        if (
          access.expression.kind === ts.SyntaxKind.ThisKeyword &&
          !isGetter(key) &&
          !getters.has(key) &&
          !setters.has(key) &&
          !(key in Object.prototype) &&
          after?.has(certainly(key))
        )
          set?.add(certainly(key));
      }
      next(no);
      set = both(after, set);
      leaked ||= thenLeak;
      if (ts.isConditionalExpression(node) && deferred.has(node)) leaked = true;
    } else if (ts.isIterationStatement(node, false)) {
      if (ts.isDoStatement(node)) loop(() => ts.forEachChild(node, next), true);
      else if (ts.isForStatement(node)) {
        next(node.initializer);
        next(node.condition);
        loop(() => [node.statement, node.incrementor].forEach(next), enters(node, checker));
      } else {
        next((node as ts.WhileStatement).expression);
        if (wide && ts.isForOfStatement(node)) iterate(node.expression, self);
        loop(
          () => {
            if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
              if (ts.isVariableDeclarationList(node.initializer)) {
                const { name } = node.initializer.declarations[0]!;
                const symbol = ts.isIdentifier(name) && checker.getSymbolAtLocation(name);
                const of = leads([node.expression], self);
                if (!symbol) pattern(name as ts.BindingPattern, of);
                else if (of) names.set(symbol, of);
              } else {
                const items = checker.getTypeAtLocation(node.expression).getNumberIndexType();
                assign(node.initializer, self, leads([node.expression], self), items);
              }
            }
            next((node as ts.WhileStatement).statement);
          },
          ts.isWhileStatement(node) && node.expression.kind === ts.SyntaxKind.TrueKeyword,
        );
        if (self && ts.isForInStatement(node))
          for (const key of copiedDefaults(node, cls, checker)) {
            set?.add(key);
            set?.add(certainly(key));
            replaced.add(key);
          }
      }
    } else if (ts.isSwitchStatement(node)) {
      next(node.expression);
      const before = copy(set);
      const states: Fields[] = [];
      breaks.push({ states });
      let end: Fields;
      const { clauses } = node.caseBlock;
      for (const clause of clauses) {
        set = copy(end ? both(before, end) : before);
        clause.forEachChild(next);
        end = set;
      }
      breaks.pop();
      if (exhaustive(node, checker)) set = states.reduce(both, end);
      else set = both(before, states.reduce(both, end));
    } else if (ts.isTryStatement(node)) {
      const before = copy(set);
      const outer = caught;
      caught ||= !!node.catchClause;
      next(node.tryBlock);
      caught = outer;
      if (node.catchClause) {
        const after = set;
        set = copy(before);
        next(node.catchClause);
        set = both(after, set);
      }
      if (node.finallyBlock) {
        const after = set;
        set = copy(before);
        next(node.finallyBlock);
        set = after && set && new Set([...after, ...[...set].filter((key) => !before!.has(key))]);
      }
    } else if (ts.isReturnStatement(node)) {
      next(node.expression);
      const code = node.expression && self && thisOf(node);
      // The new object of a constructor that returns another one is lost.
      const lost = code && ts.isConstructorDeclaration(code) && code.parent === cls && returnsGiven(cls);
      if (!lost) exits.push(set);
      set = undefined;
    } else if (ts.isThrowStatement(node)) {
      next(node.expression);
      set = undefined;
    } else if (ts.isBreakOrContinueStatement(node)) {
      for (const { states } of node.label || !ts.isBreakStatement(node) ? breaks : breaks.slice(-1))
        states.push(copy(set));
      set = undefined;
    } else if (ts.isTaggedTemplateExpression(node)) {
      // The tag gets each value as an argument. Nothing turns one into a string.
      next(node.tag);
      const values = ts.isTemplateExpression(node.template)
        ? node.template.templateSpans.map(({ expression }) => expression)
        : [];
      for (const value of values) look(value, self);
      const tag = certain(known(node.tag, self), node.tag, self);
      if (givesReceiver(node, tag, self)) {
        leaked = true;
        outside(node, self);
      }
      if (typeof tag !== 'object') return;
      const callee = unwrap(node.tag);
      const code = () =>
        run(withReceiver(tag, callee, self), [undefined, ...passed([node.tag, ...values], self, [tag]).slice(1)]);
      if (isAccess(callee) && known(callee.expression, self) === 'object') through(callee.expression, self, code);
      else code();
    } else if (ts.isLabeledStatement(node)) loop(() => next(node.statement), true);
    else if (ts.isDeleteExpression(node)) {
      const target = unwrap(node.expression);
      const of = isAccess(target) && known(target.expression, self);
      if (of === 'object') remove(keyOf(target as ts.PropertyAccessExpression));
    } else ts.forEachChild(node, next);
  }

  /** Delete a field, or any field. */
  function remove(key: string | undefined) {
    for (const field of key === undefined ? fields : [key]) deleted.add(field);
    if (key !== undefined) set?.delete(key);
  }

  /** Run the initializers of the fields that a class declares. */
  function initialize(own: ts.ClassLikeDeclaration, sure: boolean) {
    for (const m of own.members) {
      if (!ts.isPropertyDeclaration(m) || isStaticMember(m)) continue;
      if (
        m.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.DeclareKeyword || kind === ts.SyntaxKind.AbstractKeyword)
      )
        continue;
      const key = memberKey(m.name);
      const value = m.initializer && valueOf(m.initializer, true);
      if (wide && m.initializer) noteUses(m.initializer, true);
      if (m.initializer) visit(m.initializer, true);
      if (key === undefined) continue;
      // Without an initializer, the field keeps the value of the base class in some versions of JavaScript.
      const kept = value ?? (m.initializer ? undefined : weaken(contents.get(key)));
      if (kept) contents.set(key, kept);
      else contents.delete(key);
      replaced.add(key);
      if (m.initializer && !hides(key, m.initializer)) {
        set?.add(key);
        if (sure) set?.add(certainly(key));
      } else {
        set?.delete(key);
        set?.delete(certainly(key));
      }
    }
    for (const p of constructorOf(own)?.parameters ?? [])
      if (ts.isParameterPropertyDeclaration(p, p.parent)) {
        set?.add(p.name.getText());
        contents.delete(p.name.getText());
        if (sure) set?.add(certainly(p.name.getText()));
      }
  }

  /** Run `new` from the class at a place of the chain on. */
  function construct(
    at: number,
    args: (Known | undefined)[],
    sure: boolean,
    others?: (code: Code) => boolean[],
    emptySuper = false,
  ) {
    const own = chain[at];
    const heir = chain[at - 1];
    // A base class without a source can run the members that this class replaces, now and later.
    if (
      reached &&
      heir?.heritageClauses?.some((c) => c.token === ts.SyntaxKind.ExtendsKeyword) &&
      (!own || ambient(own))
    ) {
      const code = reached()
        .overrides(heir)
        ?.filter((one) => chain.includes(one.parent as ts.ClassLikeDeclaration));
      for (const one of code ?? []) capturing.add(one);
      // The base class can keep the object.
      released ||= !!code?.length;
      if (code) possible(heir, code);
      else {
        leaked = true;
        for (const key of unseen())
          exposed.set(
            key,
            `The base class of ${nameOf(heir)} cannot be told, so it can read \`${key}\` before it is set`,
          );
      }
    }
    if (!own) return;
    const code = constructorOf(own);
    if (!code) construct(at + 1, args, sure, others, emptySuper);
    if (!code || !own.heritageClauses?.some((c) => c.token === ts.SyntaxKind.ExtendsKeyword)) initialize(own, sure);
    if (code) run({ code, self: true, emptySuper, ...(others && { others: others(code) }) }, args, sure);
  }

  // The arguments are older than the new object.
  construct(0, [], true, ({ parameters }) => parameters.map(() => true));
  // The fields left on throwing paths are recorded separately in abandoned.
  const lacks = (key: string) =>
    deleted.has(key) || optional.has(key) || (!set!.has(certainly(key)) && !promised.has(key));
  const left = new Set(set ? [...fields].filter(lacks) : []);
  for (const _ of copies) for (const [to, from] of copies) if (left.has(from) || !fields.has(from)) left.add(to);
  const message = (key: string) =>
    undeclared.has(key)
      ? undeclaredField(nameOf(cls), key)
      : hidden.has(key)
        ? `${key} is ${hidden.get(key)} in a new ${nameOf(cls)}, which hides that the value is missing. Give it a value, or add null or undefined to its type`
        : canBeUnset(key, cls, setInConstructor(key));
  return {
    ...(found && { early: found }),
    exposed,
    abandoned,
    ...(members && { members }),
    waited,
    unset: new Map([...[...left].map((key): [string, string] => [key, message(key)]), ...unclear]),
  };
}
