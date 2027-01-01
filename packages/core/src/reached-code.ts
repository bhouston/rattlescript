import ts from 'typescript';
import { ambient } from './class-fields.js';
import { tableOf, tableProblem, unwrap } from './constant-tables.js';
import { platformFile } from './library.js';
import { isStaticMember } from './methods.js';
import { isAccess, memberKey, namedWrites } from './module-writes.js';
import { Unsupported } from './unsupported.js';
import { resolveSymbol } from './module-scope.js';

// Which code a node of a function can run, and which fields that code can read. This does not know the order or the
// values. It finds a function by its name and the type of its object, and gives up where any function can run.

/** Constructing a platform observer keeps its callback for later delivery. Isolated
 * JavaScript may use the DOM constructor without its type declarations. */
export function platformResizeObserver(node: ts.Node, checker: ts.TypeChecker, files: Iterable<ts.SourceFile>) {
  if (
    !ts.isNewExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    node.expression.text !== 'ResizeObserver' ||
    node.arguments?.length !== 1 ||
    !ts.isArrowFunction(node.arguments[0]!)
  )
    return false;
  const symbol = checker.getSymbolAtLocation(node.expression);
  if (symbol && !symbol.declarations?.every((d) => platformFile(d.getSourceFile()))) return false;
  for (const file of files) {
    if (file.isDeclarationFile) continue;
    try {
      const writes = namedWrites(file);
      if (writes.bindings.has('ResizeObserver') || writes.properties.has('ResizeObserver')) return false;
    } catch (error) {
      if (error instanceof Unsupported) return false;
      throw error;
    }
  }
  return true;
}

/** A function, or the initial value of a field. */
export type Body = ts.Node;
/** A read of the member `key` of an object with a type, or of any member if there is no key. */
export interface FieldRead {
  node: ts.Node;
  key?: string;
  type: ts.Type;
  /** The object that a function which is not found gets here. It can read any member. */
  given?: ts.Expression;
}
export interface Step {
  code: Body[];
  reads: FieldRead[];
  /** Whether any function of the project can run. */
  unknown?: boolean;
  /** Parameters that can run code, including a receiver that can have an accessor supplied by the caller. */
  given?: ts.Expression[];
  /** What a function or a constructor of the project gets as arguments: functions, and parameters that can be one. */
  handed?: { code: Body[]; unknown: boolean; given: ts.Expression[] };
}
interface Definition {
  /** The class, the object literal or the object of a store. */
  owner?: ts.Node;
  code?: Body;
  value?: ts.Expression;
  accessor?: boolean;
  /** Whether `Object.defineProperty` makes the member, possibly with accessors that are not found. */
  made?: boolean;
}
/** The values that the code of a file gives a variable or, by name, a member. */
type Writes = (
  file: ts.SourceFile,
) => Map<ts.Symbol | string, { at: ts.Node; value?: ts.Expression; target?: ts.Expression }[]>;

const { Any, Unknown, Null, Undefined, StringLike, NumberLike, BooleanLike, BigIntLike, ESSymbolLike } = ts.TypeFlags;
const { Never, Void } = ts.TypeFlags;
const plain = Null | Undefined | StringLike | NumberLike | BooleanLike | BigIntLike | ESSymbolLike | Never | Void;
/** Whether a value of a type is no object and no function. */
const isValue = (type: ts.Type): boolean => (type.isUnion() ? type.types.every(isValue) : !!(type.flags & plain));

/** Built-in functions that read every field of an argument. */
const readsAll =
  /^(Object\.(values|entries|assign|getOwnPropertyDescriptors?)|Reflect\.get|JSON\.stringify|structuredClone)$/;
/** Built-in functions that run a listener or a callback which they got earlier. */
const runsKept = /^(dispatchEvent|click|focus|blur|submit|requestSubmit|reset|abort|postMessage|construct|define)$/;
/** Built-in functions that only store an argument or compare it, so that no code of it runs. */
const stores =
  /^(push|unshift|add|set|has|get|delete|includes|indexOf|lastIndexOf|fill|bind|isArray|is|freeze|seal|assign|keys|values|entries|hasOwn|definePropert(y|ies)|[gs]etPrototypeOf)$/;
/** Built-in functions that run what they get only after the code that runs now. */
const later =
  /^(setTimeout|setInterval|setImmediate|requestAnimationFrame|requestIdleCallback|queueMicrotask|then|catch|finally|addEventListener|removeEventListener)$/;
/** Those that store or compare their second argument. */
const keepsSecond = /^(push|unshift|add|set|delete|bind|is|assign|setPrototypeOf)$/;
/** Methods of a list that convert its elements. */
const convertsItems = /^(join|sort|toSorted|toString|toLocaleString)$/;
const conversions = ['toString', 'valueOf', '[Symbol.toPrimitive]'];
/** The operators that give one of their operands, or that compare without a conversion. The others convert objects. */
const { SyntaxKind } = ts;
const keeping = new Set<ts.SyntaxKind>([
  SyntaxKind.EqualsToken,
  SyntaxKind.CommaToken,
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.QuestionQuestionToken,
  SyntaxKind.AmpersandAmpersandEqualsToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken,
]);
const comparing = new Set<ts.SyntaxKind>([
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.InstanceOfKeyword,
  SyntaxKind.InKeyword,
]);

/** The accessors in `Object.defineProperty(o, 'x', { get: () => 1 })`, or undefined if the call does not show them. */
function describedAccessors({ expression, arguments: [, , given] }: ts.CallExpression): Body[] | undefined {
  const as = given && unwrap(given);
  if (!expression.getText().endsWith('defineProperty') || !as || !ts.isObjectLiteralExpression(as)) return;
  const found: Body[] = [];
  for (const p of as.properties) {
    const key = p.name && memberKey(p.name);
    if (key === undefined) return;
    if (key !== 'get' && key !== 'set') continue;
    const code = ts.isPropertyAssignment(p) ? unwrap(p.initializer) : p;
    if (!ts.isMethodDeclaration(code) && !ts.isArrowFunction(code) && !ts.isFunctionExpression(code)) return;
    found.push(code);
  }
  return found;
}

export function reachedCode(files: Iterable<ts.SourceFile>, checker: ts.TypeChecker, writesOf: Writes) {
  const all = [...files].filter((file) => !file.isDeclarationFile);
  const byName = new Map<string, Definition[]>();
  const classes: ts.ClassLikeDeclaration[] = [];
  const define = (name: string, definition: Definition) => byName.set(name, [...(byName.get(name) ?? []), definition]);
  const nameOf = (name: ts.PropertyName) => memberKey(name) ?? name.getText();
  const collect = (node: ts.Node): void => {
    ts.forEachChild(node, collect);
    if (ts.isClassLike(node)) classes.push(node);
    const owner = node.parent;
    if (ts.isMethodDeclaration(node) || ts.isAccessor(node)) {
      if (node.body) define(nameOf(node.name), { owner, code: node, accessor: ts.isAccessor(node) });
    } else if (ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) {
      if (node.initializer) define(nameOf(node.name), { owner, value: node.initializer });
    } else if (ts.isShorthandPropertyAssignment(node)) define(node.name.text, { owner, value: node.name });
  };
  for (const file of all) {
    collect(file);
    for (const [name, writes] of writesOf(file))
      if (typeof name === 'string')
        for (const { at, value, target } of writes) {
          const owner = target && { owner: target };
          const call = ts.isCallExpression(at) && !/assign\W*$/.test(at.expression.getText()) ? at : undefined;
          const own = call && describedAccessors(call);
          define(name, { ...owner, ...(value && { value }), made: !!call && !own });
          for (const code of own ?? []) define(name, { ...owner, code, accessor: true });
        }
  }

  const typeOf = (node: ts.Node) => checker.getTypeAtLocation(node);
  /** Whether a type says nothing about an object, as any and an unlimited type parameter. */
  const anyObject = (type: ts.Type): boolean => {
    // Only a type parameter can lack a constraint. TypeScript gives none for an object type either.
    const base = checker.getBaseConstraintOfType(type) ?? (type.flags & ts.TypeFlags.Instantiable ? undefined : type);
    if (!base || base.flags & (Any | Unknown | ts.TypeFlags.NonPrimitive)) return true;
    return !base.isUnion() && !!checker.getIndexInfosOfType(base).length && !checker.getPropertiesOfType(base).length;
  };
  /** Whether an object of one type can be one of the other. */
  const related = (a: ts.Type, b: ts.Type): boolean => {
    if ((a.flags | b.flags) & (Any | Unknown)) return true;
    if (a.isUnion()) return a.types.some((one) => related(one, b));
    if (b.isUnion()) return b.types.some((one) => related(a, one));
    const [x, y] = [a, b].map((type) => checker.getBaseConstraintOfType(type) ?? type) as [ts.Type, ts.Type];
    return checker.isTypeAssignableTo(x, y) || checker.isTypeAssignableTo(y, x);
  };

  const loose = ({ owner }: Definition) => !!owner && anyObject(typeOf(owner));
  /** Whether an object of a type can have a member. A static member is one of the class itself. */
  const canHave = (type: ts.Type, { owner, code, value }: Definition): boolean => {
    if (!owner) return true;
    const member = code ?? value?.parent;
    if (!ts.isClassLike(owner) || !member || !ts.isClassElement(member) || !isStaticMember(member))
      return related(typeOf(owner), type);
    if (type.isUnion()) return type.types.some((one) => canHave(one, { owner, code, value }));
    const made = type.getConstructSignatures()[0]?.getReturnType();
    if (made) return related(typeOf(owner), made);
    const symbol = checker.getSymbolAtLocation(owner.name ?? owner);
    return !symbol || related(checker.getTypeOfSymbolAtLocation(symbol, owner), type);
  };

  /** The functions that a call can run. A callee without a function type holds one of type any, which fits each type. */
  const callees = (callee: ts.Expression) => (isValue(typeOf(callee)) ? undefined : functions(callee));
  /** The functions that a value can be, or undefined if it can be one that is not found. */
  function functions(given: ts.Expression, seen = new Set<ts.Node>()): Body[] | undefined {
    const node = unwrap(given);
    if (seen.has(node)) return [];
    seen.add(node);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return [node];
    if (ts.isClassExpression(node)) return [];
    if (ts.isConditionalExpression(node)) return join([node.whenTrue, node.whenFalse], seen);
    if (ts.isBinaryExpression(node) && keeping.has(node.operatorToken.kind)) return join([node.left, node.right], seen);
    const type = typeOf(node);
    if (isValue(type)) return [];
    if (ts.isCallExpression(node) && isAccess(node.expression) && /\Wbind$/.test(node.expression.getText()))
      return functions(node.expression.expression, seen);
    let symbol = ts.isIdentifier(node) ? resolveSymbol(node, checker) : undefined;
    if (isAccess(node)) {
      // `import * as ns`, then `ns.take`
      const of = unwrap(node.expression);
      const module = ts.isIdentifier(of) && checker.getSymbolAtLocation(of)?.declarations?.some(ts.isNamespaceImport);
      const key = keyOf(node);
      if (key === undefined) return;
      if (!module) return called(typeOf(of), key, node, seen);
      const member = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
      symbol = member && member.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(member) : member;
    }
    const d = symbol?.declarations?.find((at) => !ts.isTypeNode(at) && !ts.isInterfaceDeclaration(at));
    if (d && ts.isClassLike(d)) return [];
    if (d && ts.isFunctionDeclaration(d)) {
      const code = symbol!.declarations!.filter((at) => ts.isFunctionDeclaration(at) && at.body);
      if (!code.length) return platformFile(d.getSourceFile()) ? [] : undefined;
      const writes = writesOf(d.getSourceFile()).get(symbol!);
      return writes ? undefined : code;
    }
    if (d && ts.isVariableDeclaration(d) && ts.isIdentifier(d.name)) {
      if (platformFile(d.getSourceFile())) return [];
      if (d.getSourceFile().isDeclarationFile || !ts.isVariableDeclarationList(d.parent)) return;
      const values = [d.initializer, ...(writesOf(d.getSourceFile()).get(symbol!) ?? []).map(({ value }) => value)];
      if (ts.isForOfStatement(d.parent.parent) || values.slice(1).some((value) => !value)) return;
      return join(
        values.flatMap((value) => value ?? []),
        seen,
      );
    }
    // `const { take } = U`
    if (d && ts.isBindingElement(d) && ts.isObjectBindingPattern(d.parent) && !d.initializer && !d.dotDotDotToken) {
      const key = patternKey(d);
      if (key !== undefined && !writesOf(d.getSourceFile()).get(symbol!)) return called(typeOf(d.parent), key, d, seen);
    }
    // An object that no code can call.
    const signatures = [type, ...(type.isUnion() ? type.types : [])].flatMap((one) => one.getCallSignatures());
    const { flags } = type;
    return !signatures.length && flags & ts.TypeFlags.Object && checker.getPropertiesOfType(type).length
      ? []
      : undefined;
  }
  const join = (values: ts.Expression[], seen: Set<ts.Node>): Body[] | undefined => {
    const each = values.map((value) => functions(value, seen));
    return each.every((code) => code) ? (each as Body[][]).flat() : undefined;
  };

  const patternKey = (node: ts.BindingElement) => {
    const name = node.propertyName ?? node.name;
    if (ts.isIdentifier(name)) return name.text;
    return ts.isComputedPropertyName(name)
      ? literal(name.expression)
      : ts.isBindingName(name)
        ? undefined
        : memberKey(name);
  };
  const keyOf = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression) =>
    ts.isPropertyAccessExpression(node) ? node.name.text : literal(node.argumentExpression);
  const literal = (given: ts.Expression) => {
    const key = unwrap(given);
    if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) return key.text;
    const type = typeOf(key);
    return type.isStringLiteral() || type.isNumberLiteral() ? String(type.value) : undefined;
  };

  /** A const for-in key can name only the entries of an unchanged object table.
   * As for other table reads, the program must leave Object.prototype alone. */
  const loopKeys = (key: ts.Expression) => {
    if (!ts.isIdentifier(key)) return;
    const variable = resolveSymbol(key, checker)?.valueDeclaration;
    if (!variable || !ts.isVariableDeclaration(variable) || !ts.isVariableDeclarationList(variable.parent)) return;
    const loop = variable.parent.parent;
    if (
      !(variable.parent.flags & ts.NodeFlags.Const) ||
      !ts.isForInStatement(loop) ||
      !ts.isIdentifier(loop.expression)
    )
      return;
    const d = resolveSymbol(loop.expression, checker)?.valueDeclaration;
    if (
      !d ||
      !ts.isVariableDeclaration(d) ||
      !ts.isIdentifier(d.name) ||
      !ts.isExternalModule(d.getSourceFile()) ||
      !ts.isSourceFile(d.parent.parent.parent)
    )
      return;
    const table = tableOf(d);
    if (typeof table === 'object' && table.kind === 'object' && !tableProblem(d, table, ts.isNumericLiteral))
      return table.entries.map(({ name }) => name!);
  };

  /** A caller can supply its own accessors, methods and conversion hooks even for a named class. */
  function fromCaller(given: ts.Expression, seen = new Set<ts.Symbol>()): boolean {
    const node = unwrap(given);
    if (isValue(typeOf(node))) return false;
    if (isAccess(node)) return fromCaller(node.expression, seen);
    if (ts.isConditionalExpression(node)) return fromCaller(node.whenTrue, seen) || fromCaller(node.whenFalse, seen);
    if (ts.isBinaryExpression(node) && keeping.has(node.operatorToken.kind))
      return fromCaller(node.left, seen) || fromCaller(node.right, seen);
    const symbol = ts.isIdentifier(node) && resolveSymbol(node, checker);
    const d = symbol && symbol.valueDeclaration;
    if (!d || !symbol || seen.has(symbol)) return false;
    seen.add(symbol);
    if (ts.isParameter(d)) return ts.isConstructorDeclaration(d.parent);
    if (!ts.isVariableDeclaration(d)) return false;
    if (d.initializer && fromCaller(d.initializer, seen)) return true;
    return !!writesOf(d.getSourceFile())
      .get(symbol)
      ?.some(({ value }) => value && fromCaller(value, seen));
  }

  /** As `members`, for a call. An object of type any can come from other code, with another function of that name. */
  const called = (type: ts.Type, key: string, node: ts.Node, seen: Set<ts.Node>) =>
    anyObject(type) ? undefined : members(type, key, node, seen);
  /** The functions that a member of an object can be. */
  function members(type: ts.Type, key: string, node?: ts.Node, seen = new Set<ts.Node>()): Body[] | undefined {
    const found: Body[] = [];
    let known = false;
    const symbol = node && checker.getSymbolAtLocation(node);
    const d = symbol?.declarations?.[0];
    const platform = !!d && platformFile(d.getSourceFile());
    // Code that replaces the method of a class under a key known only at run time is not supported. If the type of its
    // object names no class, this does not count as such code.
    const method = platform || (!!d && ts.isMethodDeclaration(d) && ts.isClassLike(d.parent));
    const calculated = [...(byName.get('()') ?? []), ...(byName.get('*') ?? [])].filter(
      (one) => !method || !loose(one),
    );
    for (const one of [...(byName.get(key) ?? []), ...calculated]) {
      const { code, value, accessor } = one;
      if (accessor || !canHave(type, one)) continue;
      const functionsOf = code ? [code] : value && functions(value, seen);
      if (!functionsOf) return;
      known = true;
      found.push(...functionsOf);
    }
    if (known) return found;
    return platform ? found : undefined;
  }
  const find = (found: Definition[], type: ts.Type): Body[] | undefined => {
    const all = found.filter((one) => canHave(type, one));
    return all.some(({ made }) => made) ? undefined : all.flatMap(({ code }) => code ?? []);
  };
  const allAccessors = [...byName].flatMap(([name, all]) =>
    all.filter(({ accessor, made }) => accessor || made).map((one) => ({ name, ...one })),
  );
  /** The accessors with a name, or undefined if one is not found. */
  const accessors = (type: ts.Type, key: string) =>
    find(
      allAccessors.filter(
        ({ name, owner }) =>
          name === key ||
          // As in `members`, a store under a calculated key counts for an object only if the types show it.
          ((name === '()' || name === '*') && (!owner || !anyObject(typeOf(owner)) || anyObject(type))),
      ),
      type,
    );
  /** The accessors with any name that meet a condition, or undefined if one is not found. */
  const anyAccessor = (type: ts.Type, meets: (one: Definition) => boolean) => find(allAccessors.filter(meets), type);
  /** Whether an accessor is one of the object itself, so that code which reads all fields runs it. */
  const isOwn = ({ owner }: Definition) =>
    !owner || !(ts.isClassLike(owner) || (isAccess(owner) && keyOf(owner) === 'prototype'));
  const kindOf = (code: Body) =>
    ts.isGetAccessor(code)
      ? 'get'
      : ts.isSetAccessor(code)
        ? 'set'
        : (ts.isMethodDeclaration(code) || ts.isPropertyAssignment(code.parent)) &&
          (ts.isMethodDeclaration(code) ? code : (code.parent as ts.PropertyAssignment)).name.getText();
  const isGetter = ({ code, made }: Definition) => made || (!!code && kindOf(code) !== 'set');
  const isSetter = ({ code, made }: Definition) => made || (!!code && kindOf(code) !== 'get');
  /** The methods with some names that the project defines, or undefined if the function in such a field is not found. */
  function methods(type: ts.Type, keys: string[]): Body[] | undefined {
    if (isValue(type)) return [];
    const all = keys.map((key) =>
      byName.get(key)?.some(({ owner }) => !owner || related(typeOf(owner), type)) ? members(type, key) : [],
    );
    return all.every((code) => code) ? (all as Body[][]).flat() : undefined;
  }

  /** The types of a value and of the objects in it: the elements of a list, and with `deep` also those of the members. */
  function inner(from: ts.Type, deep: boolean): ts.Type[] {
    const types = new Set([from]);
    for (const type of types) {
      // ponytail: a type with more parts counts as any object.
      if (types.size > 300) return [checker.getAnyType()];
      if (isValue(type)) continue;
      if (type.isUnionOrIntersection()) type.types.forEach((one) => types.add(one));
      const items = checker.getIndexInfosOfType(type).map((info) => info.type);
      const platform = type.symbol?.declarations?.some((d) => platformFile(d.getSourceFile()));
      if (deep && !platform)
        items.push(...checker.getPropertiesOfType(type).map((one) => checker.getTypeOfSymbol(one)));
      if (deep && platform) items.push(...checker.getTypeArguments(type as ts.TypeReference));
      items.forEach((one) => types.add(one));
    }
    return [...types].filter((type) => !isValue(type));
  }

  /** The code that `new` runs for each class that an expression can be, or undefined if a class is not found. */
  function constructed(given: ts.Expression): Body[] | undefined {
    const node = unwrap(given);
    const made = checker.getTypeAtLocation(node).getConstructSignatures()[0]?.getReturnType();
    const d = made?.symbol?.valueDeclaration;
    if (!d || made.flags & (Any | Unknown)) return;
    if (platformFile(d.getSourceFile())) return [];
    if (d.getSourceFile().isDeclarationFile || !ts.isClassLike(d)) return;
    const symbol =
      ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) ? checker.getSymbolAtLocation(node) : undefined;
    const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const direct = target?.valueDeclaration === d;
    const possible = direct ? [d] : classes.filter((cls) => cls === d || related(made, typeOf(cls)));
    return possible.flatMap(parts);
  }
  const base = (cls: ts.ClassLikeDeclaration) => {
    const from = cls.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
    const d =
      from && checker.getTypeAtLocation(from).getConstructSignatures()[0]?.getReturnType().symbol?.valueDeclaration;
    return d && ts.isClassLike(d) && !d.getSourceFile().isDeclarationFile ? d : undefined;
  };
  /** The initial values of the fields of a class and its base classes, and their constructors. */
  function parts(cls: ts.ClassLikeDeclaration): Body[] {
    const found: Body[] = [];
    const seen = new Set<ts.Node>();
    for (let at: ts.ClassLikeDeclaration | undefined = cls; at && !seen.has(at); at = base(at)) {
      seen.add(at);
      for (const m of at.members)
        if ((ts.isConstructorDeclaration(m) && m.body) || (ts.isPropertyDeclaration(m) && m.initializer)) found.push(m);
    }
    return found;
  }

  /**
   * The members that a base class without a source can run, because it has members with the same names. Undefined if the
   * base class is not found.
   */
  function overrides(cls: ts.ClassLikeDeclaration): Body[] | undefined {
    const from = cls.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
    const made = from && checker.getTypeAtLocation(from).getConstructSignatures()[0]?.getReturnType();
    const d = made?.symbol?.valueDeclaration ?? made?.symbol?.declarations?.[0];
    const source = d?.getSourceFile();
    if (!made || !d || !source || !(source.isDeclarationFile || ambient(d))) return;
    if (platformFile(source)) return [];
    return checker
      .getPropertiesOfType(made)
      .flatMap(({ name }) =>
        (byName.get(name) ?? []).flatMap(({ owner, code }) =>
          code && owner && ts.isClassLike(owner) && related(typeOf(owner), typeOf(cls)) ? [code] : [],
        ),
      );
  }

  /** Whether a use of `this` can give it to other code, as `list.push(this)`, `helper(this)` and `return this` do. */
  function gives(node: ts.Node): boolean {
    const { parent } = node;
    if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isNonNullExpression(parent))
      return gives(parent);
    if (ts.isBinaryExpression(parent)) return keeping.has(parent.operatorToken.kind) && parent.right === node;
    return !(
      isAccess(parent) ||
      ts.isExpressionStatement(parent) ||
      ts.isTypeOfExpression(parent) ||
      ts.isVariableDeclaration(parent)
    );
  }
  const steps = new Map<ts.Node, Step>();
  /** What the evaluation of one node runs and reads, apart from its parts. */
  function step(node: ts.Node): Step {
    const cached = steps.get(node);
    if (cached) return cached;
    const code: Body[] = [];
    const reads: FieldRead[] = [];
    const given: ts.Expression[] = [];
    const handed = { code: [] as Body[], unknown: false, given: [] as ts.Expression[] };
    let unknown = false;
    const add = (found: Body[] | undefined) => {
      if (found) code.push(...found);
      else unknown = true;
    };
    const runs = (part: ts.Expression) => {
      if (isParameter(part)) return given.push(part);
      const found = fromCaller(part) ? undefined : callees(part);
      // A function of the project with that name can still be the one that runs.
      const key = !found && isAccess(part) && keyOf(part);
      if (key) code.push(...(members(typeOf((part as ts.PropertyAccessExpression).expression), key) ?? []));
      // That function can read any member of its receiver.
      if (!found && isAccess(part)) {
        const given = (part as ts.PropertyAccessExpression).expression;
        reads.push({ node, type: typeOf(given), given });
      }
      add(found);
    };
    const converts = (part: ts.Expression, deep = false) => {
      unknown ||= fromCaller(part);
      inner(typeOf(part), deep).forEach((type) => add(methods(type, deep ? [...conversions, 'toJSON'] : conversions)));
    };
    const iterates = (type: ts.Type) => add(methods(type, ['[Symbol.iterator]', '[Symbol.asyncIterator]']));
    const itemOf = (type: ts.Type) => checker.getIndexTypeOfType(type, ts.IndexKind.Number) ?? checker.getAnyType();
    /** Follow `[a, b] = list` and `({ size: this.size } = options)`, where the right side has the type. */
    const takesApart = (to: ts.Node, type: ts.Type): void => {
      if (ts.isBinaryExpression(to)) return takesApart(to.left, type);
      if (ts.isArrayLiteralExpression(to)) {
        iterates(type);
        for (const one of to.elements) takesApart(ts.isSpreadElement(one) ? one.expression : one, itemOf(type));
      }
      if (!ts.isObjectLiteralExpression(to)) return;
      for (const p of to.properties) {
        const key = p.name && memberKey(p.name);
        add(key === undefined ? anyAccessor(type, p.name ? isGetter : isOwn) : accessors(type, key));
        // A default takes the place of a missing value.
        const hasDefault = ts.isShorthandPropertyAssignment(p)
          ? p.objectAssignmentInitializer
          : ts.isPropertyAssignment(p) && ts.isBinaryExpression(p.initializer);
        if (!hasDefault) reads.push({ node: p, type, ...(key !== undefined && { key }) });
        const member = key !== undefined && checker.getPropertyOfType(type, key);
        if (ts.isPropertyAssignment(p))
          takesApart(p.initializer, member ? checker.getTypeOfSymbol(member) : checker.getAnyType());
      }
    };
    if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node)) {
      const callee = unwrap(ts.isTaggedTemplateExpression(node) ? node.tag : node.expression);
      const d = checker.getResolvedSignature(node)?.declaration;
      // A project can lack the types of `setTimeout`.
      const undeclared = ts.isIdentifier(callee) && !checker.getSymbolAtLocation(callee) && later.test(callee.text);
      const platform = undeclared || (!!d && platformFile(d.getSourceFile()));
      const args = ts.isTaggedTemplateExpression(node) ? [] : [...(node.arguments ?? [])];
      if (callee.kind === ts.SyntaxKind.SuperKeyword) {
        const own = ts.findAncestor(node, ts.isClassLike)!;
        const above = base(own);
        if (above) add(parts(above));
        else add(overrides(own));
      } else if (ts.isNewExpression(node)) add(constructed(callee));
      else if (platform && isAccess(callee) && ['call', 'apply'].includes(keyOf(callee) ?? '')) runs(callee.expression);
      else if (
        !platform ||
        (isAccess(callee) &&
          !(d && ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Static) &&
          byName.has(keyOf(callee) ?? ''))
      )
        runs(callee);
      if (platform && args[0] && callee.getText() === 'Object.assign') add(anyAccessor(typeOf(args[0]), isSetter));
      const built = platform ? (isAccess(callee) ? (keyOf(callee) ?? '') : callee.getText()) : '';
      if (runsKept.test(built)) unknown = true;
      if (isAccess(callee) && convertsItems.test(built)) converts(callee.expression);
      if (callee.getText() === 'Reflect.apply' && args[0]) runs(args[0]);
      // An element of the page can run these at once.
      if (platform)
        for (const name of ['connectedCallback', 'disconnectedCallback', 'attributeChangedCallback'])
          code.push(...(byName.get(name) ?? []).flatMap((one) => one.code ?? []));
      // A function can run once any code has it.
      for (const arg of args) {
        const part = ts.isSpreadElement(arg) ? arg.expression : arg;
        const type = typeOf(part);
        if (platform && !isValue(type)) {
          const name = callee.getText();
          const deep = /^(JSON\.stringify|structuredClone|Response\.json)$/.test(name);
          // `JSON.stringify` leaves out a missing field, so without its result only the code that it runs counts.
          const unused = name === 'JSON.stringify' && ts.isExpressionStatement(node.parent);
          if (name === 'Array.from') add(accessors(type, 'length'));
          // `Object.assign` does not read its first argument.
          if (readsAll.test(name) && !(name === 'Object.assign' && arg === args[0]))
            for (const one of inner(type, deep)) {
              add(anyAccessor(one, isOwn));
              if (!unused) reads.push({ node: arg, type: one });
            }
          // Some of these convert a key or an index, as in `Reflect.has(o, key)` and `'text'.includes(part)`.
          const text = isAccess(callee) && isValue(typeOf(callee.expression));
          const isKey =
            arg === args[1] && (/^(Object|Reflect)\.(?!assign|is\b|set)/.test(name) || !keepsSecond.test(built));
          if (text || isKey || name === 'Reflect.set' || !stores.test(built)) {
            converts(part, deep);
            iterates(typeOf(part));
          }
        }
        const callable = (one: ts.Type | undefined) => !!one?.getNonNullableType().getCallSignatures().length;
        // A value of type any can be a function where a built-in function takes one.
        const called =
          callable(type) ||
          (type.isUnion() && type.types.some(callable)) ||
          (platform && !!(type.flags & Any) && callable(checker.getContextualType(part)));
        if (!called || built === 'bind' || later.test(built)) continue;
        // `console` writes the text of a function.
        if (platform && isAccess(callee) && callee.expression.getText() === 'console') continue;
        if (platform) runs(part);
        else if (isParameter(part)) handed.given.push(part);
        else {
          const found = functions(part);
          handed.code.push(...(found ?? []));
          handed.unknown ||= !found;
        }
      }
    } else if (node.kind === ts.SyntaxKind.ThisKeyword) {
      if (gives(node)) reads.push({ node, type: typeOf(node), given: node as ts.Expression });
    } else if (isAccess(node)) {
      if (fromCaller(node.expression)) given.push(node.expression);
      const type = typeOf(node.expression);
      const key = keyOf(node);
      const { parent } = node;
      const stored =
        ts.isBinaryExpression(parent) &&
        parent.left === node &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
      if (key === undefined) {
        converts((node as ts.ElementAccessExpression).argumentExpression);
        // An element of a list.
        if (!(typeOf((node as ts.ElementAccessExpression).argumentExpression).flags & NumberLike)) {
          add(anyAccessor(type, stored ? isSetter : isWritten(node) ? () => true : isGetter));
          if (!stored) {
            const keys = loopKeys((node as ts.ElementAccessExpression).argumentExpression);
            if (keys) for (const key of keys) reads.push({ node, type, key });
            else reads.push({ node, type });
          }
        }
      } else if (!isValue(type)) {
        add(accessors(type, key));
        if (!stored) reads.push({ node, key, type });
      }
    } else if (ts.isBindingElement(node)) {
      const type = typeOf(node.parent);
      const key = patternKey(node);
      if (ts.isObjectBindingPattern(node.parent)) {
        if (key !== undefined && !node.dotDotDotToken) {
          add(accessors(type, key));
          reads.push({ node, key, type });
        } else {
          add(anyAccessor(type, isOwn));
          reads.push({ node, type });
        }
      } else iterates(typeOf(node.parent));
    } else if (ts.isSpreadAssignment(node)) {
      add(anyAccessor(typeOf(node.expression), isOwn));
      reads.push({ node, type: typeOf(node.expression) });
    } else if (ts.isSpreadElement(node)) iterates(typeOf(node.expression));
    else if (ts.isForOfStatement(node)) {
      iterates(typeOf(node.expression));
      takesApart(node.initializer, itemOf(typeOf(node.expression)));
    } else if (ts.isYieldExpression(node)) {
      if (node.asteriskToken) iterates(typeOf(node.expression!));
    } else if (ts.isAwaitExpression(node)) add(methods(typeOf(node.expression), ['then']));
    else if (ts.isDeleteExpression(node)) {
      const of = unwrap(node.expression);
      if (ts.isElementAccessExpression(of)) converts(of.argumentExpression);
    } else if (ts.isTemplateSpan(node) || ts.isComputedPropertyName(node)) converts(node.expression);
    else if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
      if (node.operator !== SyntaxKind.ExclamationToken) converts(node.operand);
    } else if (ts.isBinaryExpression(node)) {
      const { kind } = node.operatorToken;
      if (!keeping.has(kind) && !comparing.has(kind)) for (const part of [node.left, node.right]) converts(part);
      if (kind === SyntaxKind.InKeyword) converts(node.left);
      if (kind === SyntaxKind.EqualsToken) {
        takesApart(node.left, typeOf(node.right));
        // A typed array converts what it gets.
        if (ts.isElementAccessExpression(node.left) && /.Array$/.test(typeOf(node.left.expression).symbol?.name ?? ''))
          converts(node.right);
      }
      if (kind === ts.SyntaxKind.InstanceOfKeyword)
        for (const { code: test } of byName.get('[Symbol.hasInstance]') ?? []) add(test && [test]);
    }
    const result = { code, reads, ...(unknown && { unknown }), ...(given.length && { given }), handed };
    steps.set(node, result);
    return result;
  }
  /** Whether a statement such as `o[k] += 1` or `o[k]++` also writes what it reads. */
  const isWritten = ({ parent }: ts.Node) =>
    ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent) || ts.isBinaryExpression(parent);
  const isParameter = (given: ts.Expression) => {
    const node = unwrap(given);
    const d = ts.isIdentifier(node) && resolveSymbol(node, checker)?.valueDeclaration;
    return !!d && ts.isParameter(d);
  };

  const inside = new Map<Body, Step>();
  /** What the code of a function runs and reads itself, also in the functions that it contains. */
  function within(body: Body): Step {
    const cached = inside.get(body);
    if (cached) return cached;
    const result: Step = { code: [], reads: [] };
    inside.set(body, result);
    const visit = (node: ts.Node): void => {
      if (ts.isTypeNode(node)) return;
      const { code, reads, unknown, handed } = step(node);
      result.code.push(...code, ...handed!.code);
      result.reads.push(...reads);
      result.unknown ||= unknown || handed!.unknown;
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(body, visit);
    return result;
  }
  /** Everything that some code can run and read. */
  function reach(from: Body[]): Step {
    const seen = new Set(from);
    const reads: FieldRead[] = [];
    let unknown = false;
    for (const body of seen) {
      const part = within(body);
      reads.push(...part.reads);
      unknown ||= part.unknown ?? false;
      for (const code of part.code) seen.add(code);
    }
    return { code: [...seen], reads, unknown };
  }
  // Even a helper with no reference to the new object can interrupt its construction.
  const throws = new Map<Body, { direct: boolean; notFound: boolean; calls: Body[] }>();
  const noThrow = new Set<Body>();
  const noUnknownOrThrow = new Set<Body>();
  /** Whether code has a `throw` that leaves it or, with `any`, runs a function that is not found. */
  function canThrow(from: Body[], any = false): boolean {
    if (!from.length) return false;
    const safe = any ? noUnknownOrThrow : noThrow;
    const seen = new Set(from);
    for (const body of seen) {
      if (safe.has(body)) continue;
      if (ts.isFunctionLike(body) && ts.getCombinedModifierFlags(body) & ts.ModifierFlags.Async) continue;
      let cached = throws.get(body);
      if (!cached) {
        const calls: Body[] = [];
        let notFound = false;
        const visit = (node: ts.Node): boolean => {
          if (ts.isTypeNode(node) || ts.isFunctionLike(node)) return false;
          if (ts.isThrowStatement(node)) return true;
          if (ts.isTryStatement(node) && node.catchClause)
            return visit(node.catchClause) || (!!node.finallyBlock && visit(node.finallyBlock));
          const { code, unknown, given, handed } = step(node);
          notFound ||= !!(unknown || given?.length || handed!.unknown);
          calls.push(...code, ...handed!.code);
          return !!ts.forEachChild(node, visit);
        };
        const direct = !!ts.forEachChild(body, visit);
        cached = { direct, notFound, calls };
        throws.set(body, cached);
      }
      if (cached.direct || (any && cached.notFound)) return true;
      for (const call of cached.calls) seen.add(call);
    }
    // Only after the whole graph passes is every member of a cycle known to be safe.
    for (const body of seen) safe.add(body);
    return false;
  }
  return { step, reach, overrides, functions: callees, canThrow };
}
