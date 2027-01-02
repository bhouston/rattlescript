import ts from 'typescript';
import { beforeGuard } from './tested-casts.js';
import { builtIn } from './extensions.js';
import { changed, changers, modifies, placeValue, reassigned } from './field-types.js';
import { isConstant, literalKey, memberKey, reflected, unwrap, wrapper } from './module-writes.js';
import { bindingOf, bindingsOf, namesOf } from './scopes.js';

/** A variable, a parameter, a field, a result or a literal, with the places that its array comes from and goes to. */
interface Place {
  from: Set<Place>;
  to: Set<Place>;
  /** Whether it has the type `any`. Such a name can hold everything, so it would join arrays that have nothing in common. */
  isAny: boolean;
}

/** The places of the array that an expression gives, and of the arrays in it, as in an array of arrays or a `Map`. */
interface Arrays {
  own: Place[];
  inner: Place[];
  /** Direct elements only. A map can store [xs] without returning xs from get(). */
  direct: Place[];
}

/** A store in an element of an array. */
interface ElementStore {
  node: ts.Node;
  array: ts.Expression;
  /** The index in a tuple, if the code writes it down. */
  index: string | undefined;
  /** Expressions that supply values, excluding splice indices and other control arguments. */
  values?: readonly ts.Expression[];
  /** Why the stored value is none of `target`, or undefined if it is one. */
  misfit: (target: ts.Type) => { message: string } | undefined;
}

// Library functions whose result is a new array.
const copying = new Set(
  'all allSettled concat entries filter flat flatMap from keys map match of slice splice split structuredClone toReversed toSorted toSpliced values with'.split(
    ' ',
  ),
);
// Library methods that return the array itself.
const returning = new Set(['copyWithin', 'fill', 'reverse', 'sort']);
// Library methods that put their arguments in the object.
const adding = new Set(['add', 'fill', 'push', 'set', 'splice', 'unshift']);

const { StringLike, NumberLike, BigIntLike, BooleanLike, ESSymbolLike, VoidLike, Null, Never } = ts.TypeFlags;
const plain = StringLike | NumberLike | BigIntLike | BooleanLike | ESSymbolLike | VoidLike | Null | Never;
const anything = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
const isAnyType = (type: ts.Type) => !!(type.flags & ts.TypeFlags.Any);
const partsOf = (type: ts.Type) => (type.isUnionOrIntersection() ? type.types : [type]);
const isPlain = (type: ts.Type): boolean =>
  !!(type.flags & plain) || (type.isUnionOrIntersection() && partsOf(type).some((part) => !!(part.flags & StringLike)));

/** The values in an array, an indexed record or a standard map. */
function valueType(type: ts.Type, checker: ts.TypeChecker) {
  const indexed = type.getNumberIndexType() ?? type.getStringIndexType();
  if (indexed) return indexed;
  if (type.symbol?.name === 'Map' || type.symbol?.name === 'ReadonlyMap') return argumentsOf(type, checker)[1];
}

/** The collections that a type has at its top. */
function collectionsOf(given: ts.Type, checker: ts.TypeChecker) {
  const type = checker.getNonNullableType(checker.getBaseConstraintOfType(given) ?? given);
  return partsOf(type).filter((part) => {
    return !isPlain(part) && !!valueType(part, checker);
  });
}

/** The types of the elements of an array. A tuple has one for each place. */
const elementsOf = (list: ts.Type, checker: ts.TypeChecker) =>
  checker.isTupleType(list) ? checker.getTypeArguments(list as ts.TypeReference) : [valueType(list, checker)!];

/** The type arguments of a library type such as `Map` or `Promise`. */
const argumentsOf = (type: ts.Type, checker: ts.TypeChecker) =>
  type.symbol?.declarations?.some(builtIn) && (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
    ? checker.getTypeArguments(type as ts.TypeReference)
    : [];

/** The types in the elements of a type, or in a `Map`, a `Set` or a `Promise`. */
const contentsOf = (type: ts.Type, checker: ts.TypeChecker) => [
  ...collectionsOf(type, checker).flatMap((list) => elementsOf(list, checker)),
  ...partsOf(checker.getNonNullableType(type)).flatMap((part) => argumentsOf(part, checker)),
];

/** The arrays in the elements of an array or in a `Map`, at any depth. */
function innerCollections(type: ts.Type, checker: ts.TypeChecker, seen = new Set<ts.Type>()): ts.Type[] {
  if (seen.has(type) || seen.size > 100) return [];
  seen.add(type);
  return contentsOf(type, checker).flatMap((one) => [
    ...collectionsOf(one, checker),
    ...innerCollections(one, checker, seen),
  ]);
}

/** Whether an expression makes an array that has no other name yet. */
function isNew(value: ts.Expression, checker: ts.TypeChecker): boolean {
  const node = unwrap(value);
  if (ts.isAwaitExpression(node)) return isNew(node.expression, checker);
  if (ts.isArrayLiteralExpression(node)) return true;
  if (ts.isNewExpression(node)) return builtIn(checker.getResolvedSignature(node)?.declaration);
  return ts.isCallExpression(node) && copies(node) && builtIn(checker.getResolvedSignature(node)?.declaration);
}

const calledName = ({ expression }: ts.CallExpression | ts.NewExpression) => {
  const callee = unwrap(expression);
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : undefined;
};
const copies = (node: ts.CallExpression | ts.NewExpression) =>
  ts.isNewExpression(node) || copying.has(calledName(node) ?? '');

/** Whether a local variable holds a new array, and no code but this expression gives it to other code. */
function isOnlyName(value: ts.Expression, checker: ts.TypeChecker) {
  const node = unwrap(value);
  const name = ts.isIdentifier(node) ? bindingOf(node) : undefined;
  const from = name?.parent;
  if (!from || !ts.isVariableDeclaration(from) || !from.initializer || !isNew(from.initializer, checker)) return false;
  if (reassigned(name) || !ts.findAncestor(from, ts.isFunctionLike)) return false;
  const uses = namesOf(name.getSourceFile()).get(name.text);
  return (
    !!uses &&
    uses.every((use) => {
      const { parent } = use;
      if (use === name || use === node || !bindingsOf(use).includes(name)) return true;
      if (ts.isReturnStatement(parent) || ts.isSpreadElement(parent) || ts.isPrefixUnaryExpression(parent)) return true;
      if (ts.isElementAccessExpression(parent) || ts.isForOfStatement(parent)) return parent.expression === use;
      if (!ts.isPropertyAccessExpression(parent)) return false;
      const call = parent.parent;
      const isStatement = ts.isCallExpression(call) && ts.isExpressionStatement(call.parent);
      return !returning.has(parent.name.text) || isStatement;
    })
  );
}

/**
 * Finds a store of a value of another type in the array of a field. TypeScript lets code use an array of numbers as
 * `(number | string)[]`, and allows the store there.
 */
export function sharedArrays(
  sources: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  /** Why the value that the code gives a place, or adds to an array by a call, does not fit a type. */
  misfitAt: (place: ts.Expression, target: ts.Type) => { message: string } | undefined,
) {
  const fits = (type: ts.Type, target: ts.Type) => checker.isTypeAssignableTo(type, target);
  const typeAt = (node: ts.Node) => checker.getTypeAtLocation(node);
  const none: Arrays = { own: [], inner: [], direct: [] };
  const both = (...values: Arrays[]): Arrays => ({
    own: values.flatMap(({ own }) => own),
    inner: values.flatMap(({ inner }) => inner),
    direct: values.flatMap(({ direct }) => direct),
  });
  const places = new Map<ts.Node, Arrays>();
  /** The places of a declaration, an array literal, or a call. Those of a function are the places of its result. */
  const at = (node: ts.Node) => {
    const known = places.get(node);
    if (known) return known;
    const place = (isAny: boolean): Place => ({ from: new Set(), to: new Set(), isAny });
    // A namespace import resolves to a source file. It has no parent for getTypeAtLocation to inspect.
    const isUntyped = !ts.isSourceFile(node) && isAnyType(typeAt(node));
    const made = {
      own: [place(isUntyped)],
      inner: [place(isUntyped)],
      direct: [place(isUntyped)],
    };
    places.set(node, made);
    return made;
  };
  const join = (from: readonly Place[], to: readonly Place[]) => {
    for (const one of from)
      for (const other of to) {
        one.to.add(other);
        other.from.add(one);
      }
  };
  const flow = (from: Arrays, to: Arrays) => {
    join(from.own, to.own);
    join(from.inner, to.inner);
    join(from.direct, to.direct);
  };
  /** What an element of an array, or a value of a `Map`, gives. */
  const elementOf = ({ inner }: Arrays): Arrays => ({ own: inner, inner, direct: inner });
  const put = (value: Arrays, into: Arrays) => {
    join(value.own, into.direct);
    join(value.own, into.inner);
    join(value.inner, into.inner);
  };
  const declarations = new Map<ts.Symbol, Arrays>();
  const declared = (symbol: ts.Symbol | undefined): Arrays => {
    if (symbol && declarations.has(symbol)) return declarations.get(symbol)!;
    const real = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const value = both(...(real?.declarations ?? []).map(at));
    if (symbol) declarations.set(symbol, value);
    return value;
  };
  /** The places that the array of an expression can come from, or go to if the expression is the target of a store. */
  const valueOf = (value: ts.Expression): Arrays => {
    const node = unwrap(value);
    if (ts.isConditionalExpression(node)) return both(valueOf(node.whenTrue), valueOf(node.whenFalse));
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.getText();
      if (['??', '||', '??=', '||='].includes(operator)) return both(valueOf(node.left), valueOf(node.right));
      return ['=', '&&', '&&=', ','].includes(operator) ? valueOf(node.right) : none;
    }
    // The array of an async function is in a promise.
    if (ts.isAwaitExpression(node)) {
      const promise = valueOf(node.expression);
      return both(promise, elementOf(promise));
    }
    if (ts.isIdentifier(node)) return declared(checker.getSymbolAtLocation(node));
    if (ts.isPropertyAccessExpression(node)) return declared(checker.getSymbolAtLocation(node.name));
    if (ts.isElementAccessExpression(node)) {
      const key = literalKey(node.argumentExpression);
      const list = typeAt(node.expression);
      const field = key !== undefined && !collectionsOf(list, checker).length ? list.getProperty(key) : undefined;
      return field ? declared(field) : elementOf(valueOf(node.expression));
    }
    return ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isArrayLiteralExpression(node) ? at(node) : none;
  };

  /** The types that the code gives each type parameter. */
  const instantiations = new Map<ts.Type, Set<ts.Type>>();
  const addArguments = (parameters: readonly ts.Type[] | undefined, types: readonly ts.Type[]) =>
    parameters?.forEach((parameter, i) => {
      if (types[i] && types[i] !== parameter)
        instantiations.set(parameter, (instantiations.get(parameter) ?? new Set<ts.Type>()).add(types[i]));
    });
  /** The types that a type stands for in the calls of its function and in the objects of its class. */
  const standsFor = (type: ts.Type, seen = new Set<ts.Type>()): ts.Type[] => {
    if (seen.has(type)) return [];
    seen.add(type);
    if (!(type.flags & ts.TypeFlags.TypeParameter)) return [type];
    return [...(instantiations.get(type) ?? [])].flatMap((one) =>
      partsOf(one).flatMap((part) => standsFor(part, seen)),
    );
  };
  const addTypes = (type: ts.Type) => {
    for (const part of partsOf(type))
      if (
        part.flags & ts.TypeFlags.Object &&
        (part as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference &&
        !part.symbol?.declarations?.some(builtIn)
      )
        addArguments(
          (part as ts.TypeReference).target.typeParameters,
          checker.getTypeArguments(part as ts.TypeReference),
        );
  };
  const cachedContents = new Map<ts.Type, readonly ts.Type[]>();
  const contents = (type: ts.Type) => {
    let result = cachedContents.get(type);
    if (!result) {
      result = contentsOf(type, checker);
      cachedContents.set(type, result);
    }
    return result;
  };
  /** Notes what the type parameters of a function stand for when code calls it through another type. */
  const infer = (type: ts.Type, wanted: ts.Type, depth = 0): void => {
    if (type.flags & ts.TypeFlags.TypeParameter) return addArguments([type], [wanted]);
    if (depth >= 4) return;
    const own = contents(type);
    if (!own.length) return;
    const inside = contents(wanted);
    if (!inside.length) return;
    own.forEach((one, i) => inside[i] && infer(one, inside[i], depth + 1));
  };

  const maxDepth = 4;
  const objects = new Map<ts.Type, readonly ts.Type[]>();
  const objectsOf = (type: ts.Type) => {
    let result = objects.get(type);
    if (!result) {
      result = partsOf(checker.getNonNullableType(type)).filter((t) => !!(t.flags & ts.TypeFlags.Object));
      objects.set(type, result);
    }
    return result;
  };
  // At the depth limit, only distinct declarations can add an edge. In particular,
  // comparing the return types of every pair of overloads can otherwise make TypeScript
  // instantiate a whole recursive API again for millions of pairs of the same class.
  const canAddEdge = (a: ts.Type, b: ts.Type): boolean => {
    for (const kind of [ts.SignatureKind.Call, ts.SignatureKind.Construct])
      for (const called of checker.getSignaturesOfType(b, kind)) {
        if (!called.declaration) continue;
        for (const real of checker.getSignaturesOfType(a, kind))
          if (real.declaration && real.declaration !== called.declaration) return true;
      }
    if (a.symbol?.declarations?.some(builtIn) || b.symbol?.declarations?.some(builtIn)) return false;
    for (const field of b.getProperties()) {
      const from = a.getProperty(field.name);
      if (from && from.declarations?.[0] !== field.declarations?.[0]) return true;
    }
    return false;
  };
  const primitiveTuple = (type: ts.Type) =>
    checker.isTupleType(type) &&
    checker
      .getTypeArguments(type as ts.TypeReference)
      .every((slot) => (slot.isUnion() ? slot.types : [slot]).every((part) => !!(part.flags & plain)));
  const libraryMethod = (field: ts.Symbol) =>
    field.declarations?.length && field.declarations.every((d) => ts.isMethodSignature(d) && builtIn(d));
  const linked = new Map<ts.Type, Set<ts.Type>>();
  /** Joins the members of an object with those of the type through which other code uses it. */
  const link = (given: ts.Type, wanted: ts.Type | undefined, depth = 0): void => {
    if (!wanted || given === wanted || depth > maxDepth || linked.get(given)?.has(wanted)) return;
    if ((given.flags | wanted.flags) & plain) return;
    const fromTypes = objectsOf(given);
    if (!fromTypes.length) return;
    const toTypes = objectsOf(wanted);
    if (!toTypes.length) return;
    linked.set(given, (linked.get(given) ?? new Set()).add(wanted));
    for (const b of toTypes)
      for (const a of fromTypes) {
        if (a === b || (depth === maxDepth && !canAddEdge(a, b))) continue;
        if (!fits(a, b)) continue;
        linkCalls(a, b, depth);
        if ([a, b].some((type) => type.symbol?.declarations?.some(builtIn))) {
          if (depth === maxDepth) continue;
          const to = contentsOf(b, checker);
          contentsOf(a, checker).forEach((one, i) => link(one, to[i], depth + 1));
          continue;
        }
        const plainTuples = primitiveTuple(a) && primitiveTuple(b);
        for (const field of b.getProperties()) {
          const from = a.getProperty(field.name);
          if (!from || from === field) continue;
          if (from.declarations?.[0] !== field.declarations?.[0]) flow(declared(from), declared(field));
          // A tuple inherits Array methods but has no library symbol of its own. For primitive
          // slots those signatures carry no user array from one element to another. Track actual
          // calls in visitLibraryCall as for arrays. Still link overrides and augmentations.
          if (plainTuples && libraryMethod(from) && libraryMethod(field)) continue;
          if (depth < maxDepth) link(checker.getTypeOfSymbol(from), checker.getTypeOfSymbol(field), depth + 1);
        }
      }
  };
  /** Joins the parameters and the results of a function with those of the type through which other code calls it. */
  const linkCalls = (a: ts.Type, b: ts.Type, depth: number) => {
    for (const kind of [ts.SignatureKind.Call, ts.SignatureKind.Construct])
      for (const called of checker.getSignaturesOfType(b, kind))
        for (const real of checker.getSignaturesOfType(a, kind)) {
          if (!real.declaration || !called.declaration || real.declaration === called.declaration) continue;
          called.parameters.forEach((param, i) => {
            const to = real.parameters[i];
            if (!to) return;
            flow(declared(param), declared(to));
            const [wanted, type] = [checker.getTypeOfSymbol(param), checker.getTypeOfSymbol(to)];
            infer(type, wanted);
            link(wanted, type, depth + 1);
          });
          flow(at(real.declaration), at(called.declaration));
          if (depth < maxDepth) link(real.getReturnType(), called.getReturnType(), depth + 1);
        }
  };
  /** Gives the value to a variable, a pattern, or the target of an assignment. */
  const give = (target: ts.Node, value: Arrays, type: ts.Type): void => {
    if (ts.isIdentifier(target) && 'name' in target.parent && target.parent.name === target)
      return flow(value, at(target.parent));
    const isDefault = ts.isBinaryExpression(target) && modifies(target);
    if (isDefault) flow(valueOf(target.right), valueOf(target.left));
    if (isDefault || (ts.isExpression(target) && wrapper(target)))
      return give(isDefault ? target.left : unwrap(target as ts.Expression), value, type);
    if (ts.isArrayBindingPattern(target) || ts.isArrayLiteralExpression(target)) {
      target.elements.forEach((item, i) => {
        if (ts.isOmittedExpression(item)) return;
        const isRest = ts.isBindingElement(item) ? !!item.dotDotDotToken : ts.isSpreadElement(item);
        const to = ts.isBindingElement(item) ? item.name : ts.isSpreadElement(item) ? item.expression : item;
        const inside = contentsOf(type, checker);
        give(to, isRest ? { ...value, own: [] } : elementOf(value), inside[i] ?? inside[0] ?? type);
      });
      return;
    }
    if (ts.isObjectBindingPattern(target) || ts.isObjectLiteralExpression(target)) {
      for (const item of ts.isObjectBindingPattern(target) ? target.elements : target.properties) {
        const name = ts.isBindingElement(item) ? (item.propertyName ?? item.name) : item.name;
        const key = name && ts.isPropertyName(name) ? memberKey(name) : undefined;
        const field = key === undefined ? undefined : checker.getApparentType(type).getProperty(key);
        const to = ts.isPropertyAssignment(item) ? item.initializer : item.name;
        if (!field || !to) continue;
        if (ts.isShorthandPropertyAssignment(item)) flow(declared(field), valueOfShorthand(item));
        else give(to, declared(field), checker.getTypeOfSymbol(field));
      }
      return;
    }
    if (ts.isExpression(target)) flow(value, valueOf(target));
  };
  const valueOfShorthand = (node: ts.ShorthandPropertyAssignment) =>
    declared(checker.getShorthandAssignmentValueSymbol(node));

  interface Returns {
    fresh: boolean;
    tuples?: ts.ArrayLiteralExpression[];
  }
  const returns = new Map<ts.Node, Returns>();
  /** Fresh arrays and literal tuple positions can be tracked separately across calls. */
  const returnsOf = (code: ts.Node): Returns => {
    const known = returns.get(code);
    if (known) return known;
    const values: (ts.Expression | undefined)[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isReturnStatement(node)) values.push(node.expression);
      if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
    };
    const body = 'body' in code ? (code.body as ts.Node | undefined) : undefined;
    if (body && ts.isBlock(body)) visit(body);
    else if (body) values.push(body as ts.Expression);
    const result: Returns = {
      fresh: values.length > 0 && values.every((v) => v && (isNew(v, checker) || isOnlyName(v, checker))),
    };
    if (
      values.length &&
      values.every(
        (v): v is ts.ArrayLiteralExpression =>
          !!v && ts.isArrayLiteralExpression(v) && !v.elements.some(ts.isSpreadElement),
      )
    )
      result.tuples = values;
    returns.set(code, result);
    return result;
  };
  // A direct binding has no intervening store to the returned tuple. Follow
  // each slot through every return, including repeated references to an array.
  const bindTuple = (pattern: ts.ArrayBindingPattern, call: ts.CallExpression) => {
    const code = checker.getResolvedSignature(call)?.declaration;
    if (
      !code ||
      !checker.isTupleType(typeAt(call)) ||
      !('body' in code) ||
      !code.body ||
      ('asteriskToken' in code && code.asteriskToken) ||
      ts.getCombinedModifierFlags(code as ts.Declaration) & ts.ModifierFlags.Async
    )
      return false;
    const literals = returnsOf(code).tuples;
    if (!literals || literals.some((v) => v.elements.length < pattern.elements.length)) return false;
    if (
      pattern.elements.some(
        (item) => ts.isBindingElement(item) && (!ts.isIdentifier(item.name) || item.dotDotDotToken || item.initializer),
      )
    )
      return false;
    pattern.elements.forEach((item, i) => {
      if (!ts.isBindingElement(item)) return;
      for (const literal of literals) flow(valueOf(literal.elements[i]!), at(item));
    });
    return true;
  };
  const visitLibraryCall = (node: ts.CallExpression | ts.NewExpression) => {
    const callee = unwrap(node.expression);
    const owner = ts.isPropertyAccessExpression(callee) ? callee.expression : undefined;
    const name = calledName(node) ?? '';
    const type = typeAt(node);
    const result = at(node);
    const values = [...(owner ? [owner] : []), ...(node.arguments ?? [])].map((arg) => {
      const value = ts.isSpreadElement(arg) ? arg.expression : arg;
      return { value, arrays: ts.isSpreadElement(arg) ? elementOf(valueOf(value)) : valueOf(value) };
    });
    const isCopy = copies(node);
    for (const { value, arrays } of values) {
      if (isPlain(typeAt(value))) continue;
      if (!isPlain(type)) {
        const keeps = value === owner ? returning.has(name) : !isCopy && fits(typeAt(value), type);
        if (keeps) join(arrays.own, result.own);
        const get = value === owner && name === 'get' && checker.getResolvedSignature(node)?.declaration;
        const nativeMap = get && builtIn(get) && ['Map', 'ReadonlyMap'].includes(typeAt(value).symbol?.name ?? '');
        if (!isCopy) join(nativeMap ? arrays.direct : arrays.inner, result.own);
        join(arrays.inner, result.inner);
        join(arrays.inner, result.direct);
        if (value !== owner) {
          join(arrays.own, result.inner);
          join(arrays.own, result.direct);
        }
      }
      if (owner && value !== owner && adding.has(name)) put(arrays, valueOf(owner));
      // A callback gets the contents of the object, and can get the object itself.
      const variable = ts.isIdentifier(value) && bindingOf(value)?.parent;
      const fn = variable && ts.isVariableDeclaration(variable) && isConstant(variable) && variable.initializer;
      const callable = fn && isAnyType(typeAt(value)) ? typeAt(fn) : typeAt(value);
      for (const { declaration, parameters } of callable.getCallSignatures()) {
        if (!declaration || builtIn(declaration)) continue;
        for (const param of parameters)
          for (const other of values) {
            if (other.value === value) continue;
            flow(elementOf(other.arrays), declared(param));
            if (fits(typeAt(other.value), checker.getTypeOfSymbol(param))) flow(other.arrays, declared(param));
          }
        const given = at(declaration);
        if (!isPlain(type)) {
          const inner = [...given.own, ...given.inner];
          flow(isCopy ? { own: [], inner, direct: inner } : given, result);
        }
      }
    }
  };
  const visitCall = (node: ts.CallExpression | ts.NewExpression) => {
    const name = reflected(node);
    const [target, ...rest] = node.arguments ?? [];
    if (name === 'values' && target && ts.isCallExpression(node))
      for (const field of typeAt(target).getProperties()) put(declared(field), at(node));
    if (name === 'assign' && target)
      for (const from of rest)
        for (const field of typeAt(from).getProperties()) {
          const wanted = typeAt(target).getProperty(field.name);
          if (wanted && wanted !== field) flow(declared(field), declared(wanted));
        }
    const signature = checker.getResolvedSignature(node);
    const code = signature?.declaration;
    const types = code && 'typeParameters' in code && checker.getTypeArgumentsForResolvedSignature(signature);
    if (types && !ts.isConstructorDeclaration(code) && !ts.isJSDocSignature(code))
      addArguments(code.typeParameters?.map(typeAt), types);
    if (!code || code.getSourceFile().isDeclarationFile) return visitLibraryCall(node);
    node.arguments?.forEach((arg, i) => {
      const spread = ts.isSpreadElement(arg);
      const value = valueOf(spread ? arg.expression : arg);
      code.parameters.forEach((param, j) => {
        const isRest = ts.isParameter(param) && !!param.dotDotDotToken;
        if (spread ? j < i : isRest ? j > i : j !== i) return;
        if (isRest) put(spread ? elementOf(value) : value, at(param));
        else flow(spread ? elementOf(value) : value, at(param));
      });
    });
    if (ts.isNewExpression(node)) return;
    const result = at(code);
    if (!returnsOf(code).fresh) join(result.own, at(node).own);
    join(result.inner, at(node).inner);
    join(result.direct, at(node).direct);
  };
  const visitResult = (node: ts.Node, value: ts.Expression) => {
    const code = ts.findAncestor(node.parent, ts.isFunctionLike);
    if (!code) return;
    const isAsync = !!(ts.getCombinedModifierFlags(code as ts.Declaration) & ts.ModifierFlags.Async);
    const isGenerator = 'asteriskToken' in code && !!code.asteriskToken;
    const given = valueOf(value);
    if (ts.isYieldExpression(node) && node.asteriskToken) flow({ ...given, own: [] }, at(code));
    else if (isAsync || isGenerator) put(given, at(code));
    else flow(given, at(code));
    const signature = 'type' in code && code.type ? undefined : checker.getSignatureFromDeclaration(code);
    if (signature) link(typeAt(value), checker.getReturnTypeOfSignature(signature));
  };

  const stores: ElementStore[] = [];
  /** Whether a value comes from the same array, as in `const t = w[0]; w[0] = w[1]; w[1] = t`. */
  const isOwn = (value: ts.Expression | undefined, array: ts.Identifier, seen = new Set<ts.Node>()): boolean => {
    const node = value && unwrap(value);
    if (!node || seen.has(node)) return false;
    seen.add(node);
    if (ts.isElementAccessExpression(node)) {
      const from = unwrap(node.expression);
      return ts.isIdentifier(from) && !!bindingOf(from) && bindingOf(from) === bindingOf(array);
    }
    const name = ts.isIdentifier(node) ? bindingOf(node) : undefined;
    const from = name?.parent;
    return !!from && ts.isVariableDeclaration(from) && !reassigned(name) && isOwn(from.initializer, array, seen);
  };
  const swaps = (place: ts.Node, array: ts.Expression) => {
    const list = unwrap(array);
    if (!ts.isIdentifier(list) || (bindingOf(list) && reassigned(bindingOf(list)!))) return false;
    const { parent } = place;
    if (ts.isArrayLiteralExpression(parent) && modifies(parent.parent) && parent.parent.left === parent) {
      const right = unwrap(parent.parent.right);
      return ts.isArrayLiteralExpression(right) && isOwn(right.elements[parent.elements.indexOf(place as never)], list);
    }
    const isStore = ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
    return isStore && parent.left === place && isOwn(parent.right, list);
  };
  const explicit = (node: ts.Node, array: ts.Expression, values: readonly ts.Expression[], index?: string) => {
    const misfit = (target: ts.Type) => {
      for (const value of values) {
        const type = typeAt(unwrap(value));
        if (!fits(type, target))
          return {
            message: `Type ${checker.typeToString(type)} is not assignable to type ${checker.typeToString(target)}`,
          };
      }
    };
    stores.push({ node, array, index, misfit, values });
  };
  const visitStore = (node: ts.Node) => {
    if (
      ts.isElementAccessExpression(node) &&
      changed(node) &&
      (collectionsOf(typeAt(node.expression), checker).length || isAnyType(typeAt(node.expression)))
    ) {
      const index = literalKey(node.argumentExpression);
      let whole: ts.Node = node;
      while (wrapper(whole.parent)) whole = whole.parent;
      // A longer path such as `w[0][1] = 2` changes the inner array.
      const isPlace = !ts.isElementAccessExpression(whole.parent) && !ts.isPropertyAccessExpression(whole.parent);
      if (isPlace && index !== 'length' && !swaps(whole, node.expression))
        stores.push({ node, array: node.expression, index, misfit: (target) => misfitAt(node, target) });
    }
    if (!ts.isCallExpression(node)) return;
    const callee = unwrap(node.expression);
    if (ts.isPropertyAccessExpression(callee) && changers.has(callee.name.text)) {
      const array = callee.expression;
      const name = callee.name.text;
      const values = node.arguments.slice(name === 'splice' ? 2 : 0, name === 'fill' ? 1 : undefined);
      stores.push({ node, array, values, index: undefined, misfit: (target) => misfitAt(array, target) });
    }
    const [array, ...rest] = node.arguments;
    if (!array) return;
    if (ts.isPropertyAccessExpression(callee)) {
      const method = callee.expression;
      if (callee.name.text === 'set' && rest[0] && collectionsOf(typeAt(method), checker).length)
        explicit(node, method, [rest[0]]);
      if (callee.name.text === 'call' && ts.isPropertyAccessExpression(method) && changers.has(method.name.text)) {
        const name = method.name.text;
        explicit(node, array, rest.slice(name === 'splice' ? 2 : 0, name === 'fill' ? 1 : undefined));
      }
    }
    const name = reflected(node);
    if ((name === 'set' || name === 'defineProperty') && rest[0]) {
      const index = literalKey(rest[0]);
      const value = placeValue({ node, object: array });
      if (value && (index === undefined || /^\d+$/.test(index))) explicit(node, array, [value], index);
    }
    if (name !== 'assign' || !collectionsOf(typeAt(array), checker).length) return;
    const misfit = (target: ts.Type) => {
      const added = rest.flatMap((from) => {
        // `{ 0: 'a' }` changes the first element.
        const fields = typeAt(from)
          .getProperties()
          .filter(({ name }) => /^\d+$/.test(name));
        const lists = collectionsOf(typeAt(from), checker).flatMap((list) => elementsOf(list, checker));
        return [...lists, ...fields.map((field) => checker.getTypeOfSymbol(field))];
      });
      const wrong = added.find((type) => !fits(type, target));
      const [type, wanted] = [wrong ?? target, target].map((one) => checker.typeToString(one));
      return wrong && { message: `Type ${type} is not assignable to type ${wanted}` };
    };
    stores.push({ node, array, index: undefined, misfit });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node)) return;
    ts.forEachChild(node, visit);
    visitStore(node);
    if (ts.isClassLike(node))
      for (const base of node.heritageClauses?.flatMap(({ types }) => [...types]) ?? []) {
        // A field that a derived class declares again is the same one.
        link(typeAt(node), typeAt(base));
        addTypes(typeAt(base));
        for (const field of typeAt(base).getProperties()) {
          const own = typeAt(node).getProperty(field.name);
          if (own && own !== field) flow(declared(field), declared(own));
        }
      }
    if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isPropertyDeclaration(node)) {
      const loop = ts.isVariableDeclaration(node) ? node.parent.parent : undefined;
      if (
        ts.isVariableDeclaration(node) &&
        ts.isArrayBindingPattern(node.name) &&
        node.initializer &&
        ts.isCallExpression(node.initializer) &&
        bindTuple(node.name, node.initializer)
      )
        return;
      if (node.initializer) give(node.name, valueOf(node.initializer), typeAt(node.initializer));
      else if (loop && ts.isForOfStatement(loop))
        give(node.name, elementOf(valueOf(loop.expression)), typeAt(node.name));
      if (!ts.isIdentifier(node.name) && !ts.isPropertyName(node.name)) give(node.name, at(node), typeAt(node));
      else if (node.initializer) flow(valueOf(node.initializer), at(node));
    }
    if (ts.isBindingElement(node) && node.initializer)
      give(node.name, valueOf(node.initializer), typeAt(node.initializer));
    if (ts.isPropertyAssignment(node)) flow(valueOf(node.initializer), at(node));
    if (ts.isShorthandPropertyAssignment(node)) flow(valueOfShorthand(node), at(node));
    if (ts.isSetAccessor(node) && node.parameters[0]) flow(at(node), at(node.parameters[0]));
    if (ts.isForOfStatement(node) && ts.isExpression(node.initializer))
      give(node.initializer, elementOf(valueOf(node.expression)), typeAt(node.initializer));
    if (ts.isReturnStatement(node) && node.expression) visitResult(node.expression, node.expression);
    if (ts.isArrowFunction(node) && ts.isExpression(node.body)) visitResult(node.body, node.body);
    if (ts.isYieldExpression(node) && node.expression) visitResult(node, node.expression);
    if (!ts.isExpression(node)) return;
    if (ts.isBinaryExpression(node) && modifies(node)) give(node.left, valueOf(node.right), typeAt(node.right));
    if (ts.isArrayLiteralExpression(node))
      for (const item of node.elements)
        put(ts.isSpreadElement(item) ? elementOf(valueOf(item.expression)) : valueOf(item), at(node));
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) visitCall(node);
    // The name in `{ w: [1] }` is no value.
    if ((wrapper(node) && !ts.isAssertionExpression(node)) || ('name' in node.parent && node.parent.name === node))
      return;
    const own = typeAt(node);
    if (own.flags & plain) return;
    addTypes(own);
    if (ts.isAssertionExpression(node)) link(typeAt(node.expression), own);
    link(own, checker.getContextualType(node));
  };

  const reach = (start: readonly Place[], way: 'from' | 'to') => {
    const found = new Set(start);
    for (const place of found) for (const next of place[way]) if (!next.isAny) found.add(next);
    return found;
  };
  /** A predicate can also hide a wrong value sent through an alias of the same array type. */
  const guardedWrite = (store: ElementStore, target: ts.Type) => {
    const { node } = store;
    const values =
      store.values ?? (ts.isElementAccessExpression(node) ? [placeValue({ node, object: node.expression })] : []);
    for (const value of values) {
      const before = value && beforeGuard(unwrap(value), checker);
      if (before && (isAnyType(before) || !fits(before, target)))
        return {
          message:
            'The value stored in the collection relies on an unchecked type guard. Test the value directly instead',
        };
    }
  };
  // Index each store once. A large project can ask about hundreds of fields.
  let byPlace: Map<Place, ElementStore[]> | undefined;
  type AffectsRead = (value: ts.Expression, element: ts.Type) => boolean;
  const findStore = (field: ts.Symbol, target: ts.Type, affectsRead?: AffectsRead) => {
    const wanted = { own: collectionsOf(target, checker), inner: innerCollections(target, checker) };
    if (!wanted.own.length && !wanted.inner.length) return;
    if (!byPlace) {
      sources.forEach(visit);
      linked.clear();
      objects.clear();
      cachedContents.clear();
      byPlace = new Map();
      for (const store of stores)
        for (const place of valueOf(store.array).own) {
          const list = byPlace.get(place) ?? [];
          list.push(store);
          byPlace.set(place, list);
        }
    }
    for (const part of ['own', 'inner'] as const) {
      if (!wanted[part].length) continue;
      const roots = declared(field);
      const names = reach([...reach(part === 'own' ? roots.own : [...roots.inner, ...roots.direct], 'from')], 'to');
      for (const name of names)
        for (const store of byPlace.get(name) ?? []) {
          const { node, array, index, misfit } = store;
          const held = collectionsOf(typeAt(array), checker).flatMap((list) =>
            elementsOf(list, checker).flatMap(partsOf),
          );
          // A structural method alone, or an untyped element of a registry, imposes no element type.
          if (!held.length) held.push(checker.getAnyType());
          const isOpen = held.some((type) => type.flags & ts.TypeFlags.TypeParameter);
          const stored = isOpen ? held.flatMap((type) => standsFor(type)) : held;
          for (const list of wanted[part]) {
            const elements = elementsOf(list, checker);
            const exact = checker.isTupleType(list) && index !== undefined ? elements[Number(index)] : undefined;
            for (const given of exact ? [exact] : elements) {
              const element = checker.getBaseConstraintOfType(given) ?? given;
              // An array of numbers can get the type `(number | string)[]`, but not `string[]`.
              if (element.flags & anything || !partsOf(element).every((one) => stored.some((type) => fits(one, type))))
                continue;
              const guarded = guardedWrite(store, element);
              if (guarded) return { store: node, element, ...guarded };
              // TypeScript checks a store under the same type. An array of `T` gets values of the types that code gives `T`.
              if (stored.every((type) => !isAnyType(type) && fits(type, element))) continue;
              const wrong = misfit(element);
              if (!wrong) continue;
              if (
                affectsRead &&
                store.values?.length &&
                store.values.every((value) => ts.isObjectLiteralExpression(value) && !affectsRead(value, element))
              )
                continue;
              return { store: node, element, message: wrong.message };
            }
          }
        }
    }
    return;
  };
  const results = new Map<ts.Symbol, Map<ts.Type, ReturnType<typeof findStore>>>();
  /** Why an array in a field of the type `target` can get a value of another type, with the store. */
  return (field: ts.Symbol, target: ts.Type, affectsRead?: AffectsRead) => {
    if (affectsRead) return findStore(field, target, affectsRead);
    const known = results.get(field) ?? new Map<ts.Type, ReturnType<typeof findStore>>();
    results.set(field, known);
    if (!known.has(target)) known.set(target, findStore(field, target));
    return known.get(target);
  };
}
