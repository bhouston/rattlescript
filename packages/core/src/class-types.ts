import ts from 'typescript';
import { hasContractTag } from './contract-expression.js';
import { builtIn, javascriptFile } from './extensions.js';
import { placeValue } from './field-types.js';
import { withNumericTypes } from './jsdoc-numeric.js';
import { classInvariants, fieldMixin } from './methods.js';
import { isPattern, memberKey, reflected, storing, unwrap } from './module-writes.js';
import { baseOf, classesIn, derives, mayDerive, replaced, unseenBase, type MemberUse } from './patches.js';
import { commentType } from './syntax.js';

/**
 * A program of the files as they are written, with their imports. An isolated run checks a projection of them
 * instead. Nobody reports the type errors of this program, and a name that it cannot resolve has the type `any`.
 */
export const sourceProgram = (files: string[], options: ts.CompilerOptions, host: ts.CompilerHost) =>
  ts.createProgram(files, options, {
    ...host,
    getSourceFile(path, format, ...rest) {
      const source = host.getSourceFile(path, format, ...rest);
      return source && javascriptFile.test(path) ? withNumericTypes(source, format) : source;
    },
  });

/** An expression of another type where the type names a class, with that type and the classes. */
export interface ClassStandIn {
  node: ts.Expression;
  own: ts.Type;
  classes: ts.ClassLikeDeclaration[];
  /** Whether it is an object literal in place of the object, and not one that holds such a value. */
  literal?: true;
}

const typesAt = new WeakMap<ts.TypeChecker, WeakMap<ts.Node, ts.Type>>();
/**
 * The type of an expression. TypeScript checks a whole list, or a whole chain such as `a || b || c`, each time that it
 * is asked for the type. Each item asks for the one of its list, so the answer is kept.
 */
export function typeAt(node: ts.Node, checker: ts.TypeChecker) {
  const known = typesAt.get(checker) ?? new WeakMap<ts.Node, ts.Type>();
  typesAt.set(checker, known);
  const type = known.get(node) ?? checker.getTypeAtLocation(node);
  known.set(node, type);
  return type;
}

/** Whether a cast gives the expression its type. */
function cast(node: ts.Expression) {
  let outer: ts.Node = node;
  while (ts.isParenthesizedExpression(outer.parent) && !commentType(outer.parent)) outer = outer.parent;
  const { parent } = outer;
  return ts.isParenthesizedExpression(parent) || ts.isAssertionExpression(parent) || ts.isSatisfiesExpression(parent);
}

/** Whether an expression is a part of one that has a cast, as in `[shape] as Square[]`. */
const inCast = (node: ts.Expression) =>
  !!ts.findAncestor(node.parent, (n) => {
    if (ts.isAssertionExpression(n) || (ts.isParenthesizedExpression(n) && commentType(n))) return true;
    // `/** @type {any} */ (shape = square)` says nothing about the value of the variable.
    const stops = ts.isStatement(n) || ts.isFunctionLike(n) || ts.isCallExpression(n) || ts.isNewExpression(n);
    return stops || (ts.isBinaryExpression(n) && storing.has(n.operatorToken.getText())) ? 'quit' : false;
  });

const optional = (property: ts.Symbol) => !!(property.flags & ts.SymbolFlags.Optional);

/** The classes that a type names. */
export function classesOf(declared: ts.Type, checker: ts.TypeChecker): ts.ClassLikeDeclaration[] {
  const type = checker.getBaseConstraintOfType(declared) ?? declared;
  if (type.isIntersection()) return type.types.flatMap((member) => classesOf(member, checker));
  // TypeScript gives every class a type parameter for `this`, so its type refers to a target.
  if ((type as ts.TypeReference).target?.isClass()) return [type.symbol.valueDeclaration as ts.ClassLikeDeclaration];
  if (!(type.flags & ts.TypeFlags.Object)) return [];
  // `Readonly<C>` and an interface that extends `C` take their members from the class, and fit where it is declared.
  const from = type.getProperties().flatMap((p) => p.declarations?.map((d) => d.parent).filter(ts.isClassLike) ?? []);
  return [...new Set(from)].filter((cls) =>
    checker
      .getTypeAtLocation(cls)
      .getProperties()
      .every((p) => {
        const own = type.getProperty(p.name);
        return own && (optional(p) || !optional(own));
      }),
  );
}

/** Whether a type names a class or one that derives from it. The type of a base does not count, since it goes by shape. */
const isInstance = (own: ts.Type, cls: ts.ClassLikeDeclaration, checker: ts.TypeChecker) =>
  classesOf(own, checker).some((c) => c === cls || derives(c, cls, checker));

const partsOf = (type: ts.Type, checker: ts.TypeChecker) => {
  const known = checker.getBaseConstraintOfType(type) ?? type;
  return known.isUnion() ? known.types : [known];
};

/** The type of the objects that `new` makes with a class. */
const madeBy = (type: ts.Type) => type.getConstructSignatures()[0]?.getReturnType();

/** Whether TypeScript knows no base of a class, as below a mixin whose parameter has no type. */
function openBase(cls: ts.ClassLikeDeclaration, checker: ts.TypeChecker): boolean {
  const base = baseOf(cls);
  if (!base) return false;
  if (checker.getTypeAtLocation(base.expression).flags & ts.TypeFlags.Any) return true;
  return classesOf(checker.getTypeAtLocation(base), checker).some((c) => c !== cls && openBase(c, checker));
}

/** The arguments of a generic type. The type of a function in one has a target too, but no arguments. */
const typeArguments = (type: ts.Type, checker: ts.TypeChecker): readonly ts.Type[] =>
  (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
    ? checker.getTypeArguments(type as ts.TypeReference)
    : [];

const object = ts.TypeFlags.Object | ts.TypeFlags.Intersection;
/** The types that hold no object. */
export const primitive =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.VoidLike |
  ts.TypeFlags.Null;

/** The arguments of a type and what it was declared with, also for an alias such as `type Box<T> = { value: T }`. */
function instanceOf(type: ts.Type, checker: ts.TypeChecker) {
  const { target } = type as ts.TypeReference;
  // The type of `this` can come after the others.
  const args = typeArguments(type, checker).slice(0, target?.typeParameters?.length);
  return args.length
    ? { of: type.symbol as ts.Symbol | undefined, args }
    : { of: type.aliasSymbol, args: type.aliasTypeArguments ?? [] };
}

const membersOf = (type: ts.Type) => (type.isUnionOrIntersection() ? type.types : [type]);

const names = (type: ts.Type) => membersOf(type).every(({ flags }) => flags & ts.TypeFlags.Literal);

/** Whether a type is a name without arguments, or a choice of such names. The code has only so many of them. */
const isNamed = (type: ts.Type, checker: ts.TypeChecker): boolean =>
  type.isUnion()
    ? type.types.every((t) => isNamed(t, checker))
    : type.flags & ts.TypeFlags.Object
      ? (type.isClassOrInterface() || !!type.aliasSymbol) && !instanceOf(type, checker).args.length
      : !(type.flags & (ts.TypeFlags.Literal | ts.TypeFlags.Intersection | ts.TypeFlags.Instantiable)) ||
        !!(type.flags & ts.TypeFlags.TypeParameter);

const parts = new WeakMap<ts.Type, Set<ts.Type>>();
/** The types that a type is written with, but not those inside a type that it names. */
function partsIn(type: ts.Type, checker: ts.TypeChecker) {
  const known = parts.get(type);
  if (known) return known;
  // The set grows in the loop. A type can contain itself, and `type Deep<T> = Box<Deep<T[]>>` has no last part.
  const all = new Set([type]);
  parts.set(type, all);
  for (const t of all) {
    if (all.size > deepest) break;
    const { args } = instanceOf(t, checker);
    for (const inner of t.isUnionOrIntersection() ? t.types : args) all.add(inner);
    if (args.length || isNamed(t, checker) || !(t.flags & ts.TypeFlags.Object)) continue;
    for (const property of t.getProperties()) all.add(checker.getTypeOfSymbol(property));
    for (const signature of t.getCallSignatures()) {
      all.add(signature.getReturnType());
      for (const parameter of signature.parameters) all.add(checker.getTypeOfSymbol(parameter));
    }
  }
  all.delete(type);
  return all;
}

/**
 * Whether one argument of a generic type is made from another one, as `T[]`, `{ value: T }` and `T & { a: true }` are
 * from `T`. Of the names in `Style<'color' | 'width'>`, a step can also leave one out.
 */
function madeFrom(type: ts.Type, before: ts.Type, checker: ts.TypeChecker): boolean {
  if (type === before) return false;
  const [now, then] = [membersOf(type), membersOf(before)];
  // `T | null` and `T | 'name'`
  const added = type.isUnion() && then.every((t) => now.includes(t)) && now.filter((t) => !then.includes(t));
  if (added && added.every(({ flags }) => flags & primitive)) return true;
  if (isNamed(type, checker)) return false;
  if (names(type)) return now.every((t) => then.includes(t));
  const all = partsIn(type, checker);
  return all.has(before) || then.every((t) => all.has(t));
}

/**
 * Whether a generic type grows without end, as in `interface Box<T> { boxes: Box<T[]> }`. Then its arguments are made
 * from those of the same generic type before it, and these from the ones before them. The answer is the place of the
 * first of the three. A chain such as `Box<Order[]>`, `Box<Customer[]>` and `Box<Shop[]>` ends, as the code names each.
 */
function growsFrom(type: ts.Type, before: ts.Type[], checker: ts.TypeChecker): number | undefined {
  const { of, args } = instanceOf(type, checker);
  if (!of || !args.length) return;
  const all = before.flatMap((t, at) => {
    const one = instanceOf(t, checker);
    return one.of === of ? [{ at, args: one.args }] : [];
  });
  const follows = (now: readonly ts.Type[], then: readonly ts.Type[]) =>
    now.some((t, i) => madeFrom(t, then[i]!, checker)) &&
    now.every((t, i) => t === then[i] || (names(t) && names(then[i]!)) || madeFrom(t, then[i]!, checker));
  for (const [i, second] of [...all.entries()].reverse())
    if (follows(args, second.args)) {
      const first = all.slice(0, i).findLast((one) => follows(second.args, one.args));
      if (first) return first.at;
    }
}

/** The type of what a function gets at a place, also for a rest parameter. */
export function parameterAt({ parameters }: ts.Signature, i: number, checker: ts.TypeChecker) {
  const parameter = parameters[Math.min(i, parameters.length - 1)];
  const d = parameter?.valueDeclaration;
  const type = parameter && checker.getTypeOfSymbol(parameter);
  if (!d || !ts.isParameter(d) || !d.dotDotDotToken) return parameters[i] && type;
  const item = type!.getProperty(String(i - parameters.length + 1));
  return item ? checker.getTypeOfSymbol(item) : type!.getNumberIndexType();
}

/** Whether a call as another signature can run this overload. */
function reaches(overload: ts.Signature, wanted: ts.Signature, checker: ts.TypeChecker) {
  const needed = overload.parameters.slice(wanted.parameters.length).filter(({ valueDeclaration: d }) => {
    return d && ts.isParameter(d) && !d.dotDotDotToken && !checker.isOptionalParameter(d);
  });
  return (
    !needed.length &&
    wanted.parameters.every((_, i) => {
      const [given, taken] = [wanted, overload].map((signature) => parameterAt(signature, i, checker));
      return !given || !taken || checker.isTypeAssignableTo(given, taken) || checker.isTypeAssignableTo(taken, given);
    })
  );
}

/**
 * The most pairs of types that one comparison looks at, how deep it goes, and how many types TypeScript makes for it. A
 * type that TypeScript made before does not count. So the answer depends on the type errors being collected first, which
 * makes most of the types.
 */
const [mostPairs, deepest, mostTypes] = [2000, 100, 200_000];
/** TypeScript has this method, but its declarations leave it out. */
const typeCount = (checker: ts.TypeChecker) => (checker as { getTypeCount?(): number }).getTypeCount?.() ?? 0;

type Misplaced = Set<Omit<ClassStandIn, 'node'>>;

type Misfits = 'none' | 'classes' | 'all';
type Compared = Map<ts.Type, Map<ts.Type, Misplaced>>;
const misplacements = new WeakMap<ts.TypeChecker, Record<Misfits, Compared>>();

/** An interface or a class of a library names no class of the checked code, unless its type arguments do. */
const ofLibrary = (type: ts.Type) =>
  type.isClassOrInterface() &&
  !type.typeParameters &&
  !!type.symbol.declarations?.every((d) => d.getSourceFile().isDeclarationFile);

/**
 * The parts of a type that fit a declared type only by their shape, with the classes that the declared type names there.
 * They can be deep inside: `{ shape: Square }` fits `{ shape: Shape }`, and so does a function that returns one.
 */
export function misplaced(
  own: ts.Type,
  declared: ts.Type,
  checker: ts.TypeChecker,
  /** Which values count if they fit nowhere: none below a cast, a class in an isolated run, all for a cast itself. */
  misfits: Misfits,
): Misplaced {
  // A type can contain itself, as in `type Tree = Tree[]`.
  const compared = { none: new Map(), classes: new Map(), all: new Map() } as Record<Misfits, Compared>;
  const typeOf = (symbol: ts.Symbol) => checker.getTypeOfSymbol(symbol);
  let pairs = 0;
  const made = typeCount(checker);
  // Where the path starts that made the last comparison stop early. From another place it would go on.
  let start = Infinity;
  // The types of `path` are those whose members lead to these two.
  const compare = (own: ts.Type, declared: ts.Type, misfits: Misfits, path: [ts.Type, ts.Type][]): Misplaced => {
    const known: Map<ts.Type, Misplaced> = compared[misfits].get(own) ?? new Map();
    if (own === declared || known.has(declared)) return known.get(declared) ?? new Set();
    if (!partsOf(own, checker).some(({ flags }) => flags & object)) return new Set();
    if (++pairs > mostPairs || path.length > deepest || typeCount(checker) > made + mostTypes) {
      start = 0;
      return new Set();
    }
    const all: Misplaced = new Set();
    compared[misfits].set(own, known.set(declared, all));
    const outer = start;
    start = Infinity;
    const next = (a: ts.Type, b: ts.Type) => compare(a, b, misfits, path);
    const grows = (type: ts.Type, side: 0 | 1) => {
      const from = growsFrom(
        type,
        path.map((pair) => pair[side]),
        checker,
      );
      if (from !== undefined) start = Math.min(start, from);
      return from !== undefined;
    };
    const inside = (part: ts.Type, place: ts.Type) => {
      const found: Misplaced[] = [];
      const along: typeof path = [...path, [part, place]];
      const next = (a: ts.Type, b: ts.Type, what = misfits) => compare(a, b, what, along);
      const indexes = checker.getIndexInfosOfType(place);
      for (const { type } of checker.getIndexInfosOfType(part))
        for (const to of indexes) found.push(next(type, to.type));
      // `getProperty` does not find a symbol, such as `Symbol.iterator`.
      const properties = new Map(place.getProperties().map((p) => [p.escapedName, p]));
      for (const value of part.getProperties()) {
        const property = properties.get(value.escapedName);
        const { name } = value;
        const to = property
          ? [typeOf(property)]
          : indexes
              .filter(({ keyType }) =>
                keyType.flags & ts.TypeFlags.Number
                  ? String(Number(name)) === name
                  : checker.isTypeAssignableTo(checker.getStringLiteralType(name), keyType),
              )
              .map(({ type }) => type);
        if (property !== value) for (const type of to) found.push(next(typeOf(value), type));
      }
      for (const wanted of place.getCallSignatures()) {
        // TypeScript accepts a function if one of its overloads fits, but the call can run another one.
        for (const signature of part.getCallSignatures()) {
          if (!reaches(signature, wanted, checker)) continue;
          found.push(next(signature.getReturnType(), wanted.getReturnType()));
          // The function gets what the declared type gives. TypeScript accepts a parameter that takes less.
          for (let i = 0; i < Math.max(signature.parameters.length, wanted.parameters.length); i++) {
            const [given, taken] = [wanted, signature].map((one) => parameterAt(one, i, checker));
            if (given && taken) found.push(next(given, taken, 'none'));
          }
        }
      }
      return found;
    };
    for (const part of partsOf(own, checker)) {
      // A value of type `any` is assumed to fit.
      if (!(part.flags & object)) continue;
      const named = partsOf(declared, checker).filter(({ flags }) => !(flags & primitive));
      if (grows(part, 0) || named.some((type) => grows(type, 1))) {
        // A builder can reveal T only at its last step. Compare its type arguments before cutting off recursion.
        const source = instanceOf(part, checker);
        for (const place of named) {
          const target = instanceOf(place, checker);
          if (!source.of || source.of !== target.of) continue;
          for (const [i, arg] of source.args.entries()) {
            const to = target.args.at(i);
            if (to) for (const wrong of next(arg, to)) all.add(wrong);
          }
        }
        continue;
      }
      const open = () => classesOf(part, checker).some((c) => openBase(c, checker));
      const target = (type: ts.Type) => (type as ts.TypeReference).target;
      // An isolated run reports no type error. An array or a `Map` can hold a class that fits nowhere.
      const other = () =>
        misfits === 'all' || open()
          ? named
          : named.filter((type) => (madeBy(part) ? madeBy(type) : target(part) && target(part) === target(type)));
      const wrongAt = (place: ts.Type): Misplaced[] => {
        if (part === place || ofLibrary(place)) return [];
        // `const C: typeof Shape = Other` gives each object that `new C()` makes the type Shape.
        const [made, as] = [madeBy(part), madeBy(place)];
        // VerifyScript checks no class of a package.
        const classes = classesOf(made && as ? as : place, checker).filter((c) => !c.getSourceFile().isDeclarationFile);
        const value = made && as ? made : part;
        const wrong = classes.length && !classes.some((c) => isInstance(value, c, checker));
        const found = wrong ? [new Set([{ own: value, classes }])] : [];
        if (made && as) return [...found, next(made, as), ...inside(part, place)];
        if (wrong) return [...found, ...inside(part, place)];
        // An array, or another object with the same generic type, such as a `Map`.
        const [from, to] = [part, place].map((type) => type.getNumberIndexType());
        if (from && to) return [next(from, to)];
        const [a, b] = [part, place] as ts.TypeReference[];
        if (!(a!.objectFlags & ts.ObjectFlags.Reference) || a!.target !== b!.target) return inside(part, place);
        const types = checker.getTypeArguments(b!);
        return checker.getTypeArguments(a!).map((type, i) => next(type, types[i]!));
      };
      // A genuine member of a union is allowed. But a second place such as `object` does not stop
      // `'b' in p` from selecting the place with a property of type B.
      const same = named.find(({ symbol }) => symbol && symbol === part.symbol);
      const first = same && checker.isTypeAssignableTo(part, same) && wrongAt(same);
      if (first && !first.some(({ size }) => size) && (same === part || named.length === 1)) continue;
      const fitting = named.filter((type) => checker.isTypeAssignableTo(part, type));
      const near = fitting.length || misfits === 'none' ? fitting : other();
      const places = near.map((place) => (first && place === same ? first : wrongAt(place)));
      // In isolated JavaScript, a nested class may have an unknown base. The container itself
      // need not fit for a matching property or return type to contain such a class.
      if (!near.length && misfits === 'classes') for (const place of named) places.push(inside(part, place));
      const every = places.every((place) => place.some(({ size }) => size));
      for (const wrong of places.flat()) for (const one of wrong) if (every || one.own !== part) all.add(one);
    }
    if (start < path.length) known.delete(declared);
    start = Math.min(start, outer);
    return all;
  };
  const caches = misplacements.get(checker) ?? { none: new Map(), classes: new Map(), all: new Map() };
  misplacements.set(checker, caches);
  const cache = caches[misfits];
  const results = cache.get(own) ?? new Map<ts.Type, Misplaced>();
  cache.set(own, results);
  if (!results.has(declared)) results.set(declared, compare(own, declared, misfits, []));
  return results.get(declared)!;
}

/**
 * The type of a choice, a list or a function that gives this value. Of two classes with the same shape, TypeScript
 * leaves one out of `[new Square(), new Shape()]`.
 */
function joined(node: ts.Expression, checker: ts.TypeChecker) {
  const { parent } = node;
  if (ts.isConditionalExpression(parent)) return node === parent.condition ? undefined : typeAt(parent, checker);
  if (ts.isBinaryExpression(parent))
    return /^(\|\||&&|\?\?)$/.test(parent.operatorToken.getText()) ? typeAt(parent, checker) : undefined;
  if (ts.isArrayLiteralExpression(parent))
    return isPattern(parent) ? undefined : typeAt(parent, checker).getNumberIndexType();
  if (ts.isYieldExpression(parent)) {
    const generator = ts.findAncestor(parent, ts.isFunctionLike);
    const made = generator && !generator.type && checker.getSignatureFromDeclaration(generator)?.getReturnType();
    return made && !parent.asteriskToken ? typeArguments(made, checker)[0] : undefined;
  }
  const fn = ts.isReturnStatement(parent) ? ts.findAncestor(parent, ts.isFunctionLike) : parent;
  if (!ts.isFunctionLike(fn) || fn.type || !(fn === parent ? ts.isArrowFunction(fn) : true)) return;
  const result = checker.getSignatureFromDeclaration(fn)?.getReturnType();
  return result && checker.getAwaitedType(result);
}

/** The type of the items of an array, a Map, a generator and the like. */
function itemsOf(type: ts.Type, checker: ts.TypeChecker) {
  const iterator = type.getProperties().find((p) => p.name.startsWith('__@iterator'));
  const made = iterator && checker.getTypeOfSymbol(iterator).getCallSignatures()[0]?.getReturnType();
  return type.getNumberIndexType() ?? (made && typeArguments(made, checker)[0]);
}

const isolatedStandIns = new WeakMap<ts.TypeChecker, Map<ts.SourceFile, ClassStandIn[]>>();
const standIns = new WeakMap<ts.TypeChecker, Map<ts.SourceFile, ClassStandIn[]>>();

/**
 * The expressions of a file that stand where a class is declared, but have another type. TypeScript compares types by
 * shape and accepts them. `Partial<C>` names no class, and neither does a union that has another place for the value. A
 * cast says that the value is an object of the class, except for an object literal.
 */
export function classStandIns(file: ts.SourceFile, checker: ts.TypeChecker, isolated = false) {
  const byChecker = isolated ? isolatedStandIns : standIns;
  const cache = byChecker.get(checker) ?? new Map<ts.SourceFile, ClassStandIn[]>();
  byChecker.set(checker, cache);
  const cached = cache.get(file);
  if (cached) return cached;
  const found: ClassStandIn[] = [];
  cache.set(file, found);
  const compare = (node: ts.Expression, own: ts.Type, declared: ts.Type | undefined, misfits: Misfits = 'none') => {
    for (const wrong of declared ? misplaced(own, declared, checker, misfits) : []) found.push({ node, ...wrong });
  };
  /** What a loop or an assignment stores in each place of a pattern, as in `[shape] = squares`. */
  const store = (target: ts.Expression, given: ts.Type | undefined): void => {
    if (!given) return;
    if (ts.isArrayLiteralExpression(target)) {
      for (const [i, item] of target.elements.entries()) {
        const at = given.getProperty(String(i));
        store(item, at ? checker.getTypeOfSymbol(at) : itemsOf(given, checker));
      }
    } else if (ts.isObjectLiteralExpression(target)) {
      for (const property of target.properties) {
        const key = property.name && memberKey(property.name);
        const value = key !== undefined && given.getProperty(key);
        const to = ts.isPropertyAssignment(property) ? property.initializer : property.name;
        if (value && ts.isExpression(to!)) store(to, checker.getTypeOfSymbol(value));
      }
    } else if (ts.isBinaryExpression(target)) store(target.left, given);
    else compare(target, given, checker.getTypeAtLocation(target));
  };
  /** A call can give a type parameter a type that fits `T extends Shape` only by its shape. */
  const constraints = (node: ts.CallExpression | ts.NewExpression) => {
    const signature = ts.isCallExpression(node) && checker.getResolvedSignature(node);
    const declaration = signature && signature.getDeclaration();
    const made = checker.getTypeAtLocation(node) as ts.TypeReference;
    const parameters: readonly ts.Type[] = declaration
      ? ts.getEffectiveTypeParameterDeclarations(declaration).map((p) => checker.getTypeAtLocation(p))
      : (!signature && made.target?.typeParameters) || [];
    const given = signature ? checker.getTypeArgumentsForResolvedSignature(signature) : typeArguments(made, checker);
    for (const [i, parameter] of parameters.entries())
      if (given?.[i]) compare(node, given[i], checker.getBaseConstraintOfType(parameter));
    // `make(...[square])`
    const call = checker.getResolvedSignature(node);
    for (const [i, arg] of (node.arguments ?? []).entries())
      if (ts.isSpreadElement(arg))
        for (const item of checker.getTypeAtLocation(arg.expression).getProperties()) {
          const to = call && /^\d+$/.test(item.name) && parameterAt(call, i + Number(item.name), checker);
          if (to) compare(arg.expression, checker.getTypeOfSymbol(item), to);
        }
  };
  /** The fields that Object.assign or a property descriptor replaces on an existing object. */
  const copied = (node: ts.CallExpression) => {
    const method = reflected(node);
    if (
      node.arguments.length < 2 ||
      !method ||
      !['assign', 'defineProperty', 'defineProperties', 'set'].includes(method)
    )
      return;
    const [receiver, ...sources] = node.arguments;
    const target = typeAt(receiver!, checker);
    const put = (source: ts.Expression, key: string, type: ts.Type, descriptor = false) => {
      const value = descriptor ? type.getProperty('value') : undefined;
      if (descriptor && !value) return;
      for (const part of partsOf(target, checker)) {
        const property = part.getProperty(key);
        if (property)
          compare(source, value ? checker.getTypeOfSymbol(value) : type, checker.getTypeOfSymbol(property), 'classes');
      }
    };
    if (method === 'assign' || method === 'defineProperties') {
      for (const source of sources)
        for (const type of partsOf(typeAt(source, checker), checker))
          for (const property of type.getProperties())
            put(source, property.name, checker.getTypeOfSymbol(property), method === 'defineProperties');
    } else {
      if (sources.length < 2) return;
      const key = sources[0]!;
      const source = sources[1]!;
      for (const name of partsOf(typeAt(key, checker), checker))
        if (name.isStringLiteral() || name.isNumberLiteral())
          put(source, String(name.value), typeAt(source, checker), method === 'defineProperty');
    }
  };
  /** A predicate is a claim about its argument. Check the value even if a variable hides it behind unknown. */
  const guarded = (node: ts.CallExpression) => {
    const signature = checker.getResolvedSignature(node);
    const predicate = signature && checker.getTypePredicateOfSignature(signature);
    if (!predicate?.type || predicate.parameterIndex === undefined) return;
    const arg = node.arguments.at(predicate.parameterIndex);
    if (!arg) return;
    const variable = ts.isIdentifier(arg) && checker.getSymbolAtLocation(arg)?.valueDeclaration;
    const value = (variable && ts.isVariableDeclaration(variable) && variable.initializer) || arg;
    compare(value, typeAt(value, checker), predicate.type);
  };
  /** A cast of a caught value can hide the object thrown in the corresponding try block. */
  const caught = (node: ts.AssertionExpression) => {
    const name = unwrap(node.expression);
    const variable = ts.isIdentifier(name) && checker.getSymbolAtLocation(name)?.valueDeclaration;
    if (!variable || !ts.isCatchClause(variable.parent)) return;
    const inspect = (part: ts.Node): void => {
      if (ts.isThrowStatement(part)) compare(part.expression, typeAt(part.expression, checker), typeAt(node, checker));
      else if (!ts.isFunctionLike(part)) ts.forEachChild(part, inspect);
    };
    inspect(variable.parent.parent.tryBlock);
  };
  /** A static method copied to another class constructs the actual receiver when it returns new this(). */
  const factory = (node: ts.CallExpression) => {
    const access = node.expression;
    if (!ts.isPropertyAccessExpression(access) && !ts.isElementAccessExpression(access)) return;
    const method = checker.getResolvedSignature(node)?.getDeclaration();
    if (
      !method ||
      !ts.isMethodDeclaration(method) ||
      !method.body ||
      !(ts.getCombinedModifierFlags(method) & ts.ModifierFlags.Static)
    )
      return;
    const constructs = (part: ts.Node): boolean => {
      if (ts.isReturnStatement(part) && part.expression) {
        const result = unwrap(part.expression);
        return ts.isNewExpression(result) && result.expression.kind === ts.SyntaxKind.ThisKeyword;
      }
      return !ts.isFunctionLike(part) && !!ts.forEachChild(part, constructs);
    };
    const instance = typeAt(access.expression, checker).getConstructSignatures().at(0)?.getReturnType();
    if (instance && constructs(method.body)) compare(access.expression, instance, typeAt(node, checker));
  };
  /** `f.call(o, a)`, `f.bind(o, a)` and `f.apply(o, [a])` give `f` the argument `a`. */
  const passes = (node: ts.CallExpression) => {
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee) || !/^(call|bind|apply)$/.test(callee.name.text)) return;
    if (!builtIn(checker.getSymbolAtLocation(callee.name)?.valueDeclaration)) return;
    const [, ...rest] = node.arguments;
    const args =
      callee.name.text !== 'apply'
        ? rest.map((arg) => [arg, checker.getTypeAtLocation(arg)] as const)
        : rest.flatMap((list) =>
            checker
              .getTypeAtLocation(list)
              .getProperties()
              .filter(({ name }) => /^\d+$/.test(name))
              .map((item) => [list, checker.getTypeOfSymbol(item)] as const),
          );
    for (const signature of checker.getTypeAtLocation(callee.expression).getCallSignatures())
      for (const [i, [arg, type]] of args.entries()) compare(arg, type, parameterAt(signature, i, checker));
  };
  /** `this` in a base class has the members that a subclass declares again. */
  const overrides = (cls: ts.ClassLikeDeclaration) => {
    const base = baseOf(cls);
    if (!base) return;
    for (const { name } of cls.members) {
      const member = name && checker.getSymbolAtLocation(name);
      if (!member || !ts.isExpression(name)) continue;
      const fixed = ts.getCombinedModifierFlags(member.valueDeclaration!) & ts.ModifierFlags.Static;
      const inherited = checker.getTypeAtLocation(fixed ? base.expression : base).getProperty(member.name);
      if (inherited) compare(name, checker.getTypeOfSymbol(member), checker.getTypeOfSymbol(inherited));
    }
  };
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (ts.isClassLike(node)) overrides(node);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) constraints(node);
    if (ts.isAssertionExpression(node)) caught(node);
    if (ts.isCallExpression(node)) {
      passes(node);
      copied(node);
      guarded(node);
      factory(node);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      (ts.isArrayLiteralExpression(node.left) || ts.isObjectLiteralExpression(node.left))
    )
      store(node.left, typeAt(node.right, checker));
    if (ts.isForOfStatement(node) && !ts.isVariableDeclarationList(node.initializer))
      store(node.initializer, itemsOf(checker.getTypeAtLocation(node.expression), checker));
    // The value of a property is an expression of its own.
    if (!ts.isExpression(node) || (ts.isPropertyAssignment(node.parent) && node.parent.name === node)) return;
    // The type of `new (test ? Shape : Other)()` and of `new (Other as typeof Shape)()` names only Shape.
    if (ts.isNewExpression(node)) {
      const classes = classesOf(checker.getTypeAtLocation(node), checker);
      // The class that a mixin returns is in its body, and `classesIn` gives the one that it extends.
      const mixed = (named: ts.Node) => !!ts.findAncestor(named, ts.isFunctionLike);
      const fits = (c: ts.ClassLikeDeclaration) =>
        classes.some(
          (named) => c === named || derives(c, named, checker) || (mixed(named) && mayDerive(named, c, checker)),
        );
      const other = classesIn(node.expression, checker)?.find((c) => c !== 'other' && !fits(c));
      if (classes.length && other) found.push({ node, own: checker.getTypeAtLocation(other as ts.Node), classes });
    }
    if (!ts.isObjectLiteralExpression(node)) {
      if (cast(node)) return;
      const own = typeAt(node, checker);
      // `{ x: 3, ...rest }` gives only a part of the object.
      const partial = inCast(node) || ts.isSpreadAssignment(node.parent);
      const { parent } = node;
      // TypeScript gives no such type for a field that the constructor of a JavaScript class declares.
      const place =
        ts.isBinaryExpression(parent) && parent.right === node && storing.has(parent.operatorToken.getText())
          ? checker.getTypeAtLocation(parent.left)
          : undefined;
      // In isolated mode TypeScript does not report incompatible arguments. Check the
      // calls of contracted methods without imposing their rules on unrelated code.
      const method =
        isolated && ts.isCallExpression(parent) && parent.expression !== node
          ? checker.getResolvedSignature(parent)?.declaration
          : undefined;
      const checked =
        method && method.getSourceFile() === file && ts.isMethodDeclaration(method) && hasContractTag(method);
      compare(node, own, checker.getContextualType(node) ?? place, partial ? 'none' : checked ? 'all' : 'classes');
      compare(node, own, joined(node, checker));
      return;
    }
    const { parent } = node;
    // The type of an entry of `Object.defineProperties` describes its value.
    if (ts.isPropertyAssignment(parent) && placeValue({ node: parent, object: node }) !== node) return;
    const own = typeAt(node, checker);
    // In `const bounds = rectangle || { x, y }`, TypeScript gives the literal the type of the
    // left side as context. The inferred union still has a separate place for that literal.
    const context = checker.getContextualType(node);
    const fallback =
      context &&
      ts.isBinaryExpression(parent) &&
      parent.right === node &&
      (parent.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) &&
      ts.isVariableDeclaration(parent.parent) &&
      !parent.parent.type &&
      !checker.getContextualType(parent) &&
      !checker.isTypeAssignableTo(own, context);
    const declared = fallback ? typeAt(parent, checker) : context;
    const members = declared?.isUnion() ? declared.types : declared ? [declared] : [];
    const classes = members.flatMap((type) => classesOf(type, checker));
    if (
      classes.length &&
      !members.some((type) => !classesOf(type, checker).length && checker.isTypeAssignableTo(own, type))
    )
      found.push({ node, own, classes, literal: true });
    if (cast(node)) return;
    compare(node, own, joined(node, checker));
    // The other values are expressions of their own.
    if (!classes.length && node.properties.some(ts.isSpreadAssignment)) compare(node, own, declared);
  };
  visit(file);
  return found;
}

/** Whether a value has a function that its type does not write out, such as `read: cart.read`. It can be one of the class. */
const borrows = (own: ts.Type, checker: ts.TypeChecker) =>
  own.getProperties().some((p) => {
    const d = p.valueDeclaration;
    const written = d && ts.isPropertyAssignment(d) ? d.initializer : d;
    return (
      !(written && ts.isFunctionLike(written) && 'body' in written && written.body) &&
      checker.getTypeOfSymbol(p).getCallSignatures().length
    );
  });

/** Whether a member is the `size` of a Map or a Set, which is a getter although its type does not say so. */
const collectionSize = (d: ts.Declaration) =>
  builtIn(d) && ts.isInterfaceDeclaration(d.parent) && /^(Readonly)?(Map|Set)$/.test(d.parent.name.text);

/**
 * The first value that can stand for an object whose members a checked class uses, with a message. A plain value of a
 * field is what an object of the class would hold, unless the class has an invariant. What a method only uses of `this`
 * matters if the value can hold that method.
 */
export function standInForClass(
  standIns: ClassStandIn[],
  members: MemberUse[],
  checker: ts.TypeChecker,
  elsewhere?: ReadonlySet<ts.SourceFile>,
) {
  for (const { node, own, classes, literal } of standIns) {
    const holdsMethod = borrows(own, checker);
    for (const { cls, key, data, self } of members) {
      if (self && !holdsMethod) continue;
      // An object of a base class has the members that the subclass inherits.
      if (!literal && isInstance(own, cls, checker)) continue;
      const value = own.getProperty(key);
      const named = literal || classes.some((c) => checker.getTypeAtLocation(c).getProperty(key));
      const accessor =
        named &&
        value?.declarations?.some((d) => (!literal || d.parent === node) && (ts.isAccessor(d) || collectionSize(d)));
      // What a contract reads is only known by name, so it can be of any class or no member at all.
      const member = checker.getTypeAtLocation(cls).getProperty(key);
      const replaces = member && classes.some((c) => c === cls || mayDerive(c, cls, checker));
      // A getter of an unrelated class in a separate group can have the same name as this field.
      if (!replaces && elsewhere?.has(node.getSourceFile())) continue;
      const missing = member && !value && !optional(member);
      if (data ? accessor || (replaces && (missing || classInvariants(cls).length)) : replaces) {
        const name = classes[0]!.name?.text ?? 'The type';
        const advice = data ? '. If plain objects are meant, declare an interface' : '';
        const type = checker.typeToString(own);
        const given = checker.getTypeAtLocation(node);
        const wanted = given.getConstructSignatures().length
          ? `this must be that class or one that extends it, not ${type}`
          : `${literal || partsOf(given, checker).includes(own) ? 'this' : 'what this holds or returns'} must be an object made with new, not ${literal ? 'an object literal' : 'a value of type ' + type}`;
        const unseen = classesOf(own, checker).map((c) => {
          // JavaScript constructor functions can have a class type, without a class declaration's members.
          if (!ts.isClassLike(c)) return '. Its constructor is not declared as a class';
          const other = replaced(c);
          return other ? '. ' + other : unseenBase(c, checker);
        });
        const message = `${name} is a class, and a checked method uses its member ${key}, so ${wanted}${unseen.find(Boolean) ?? advice}`;
        return { node, message };
      }
    }
  }
}

/** Whether the class projection consumes the arrow as a literal field mixin. */
export function localFieldMixin(node: ts.ArrowFunction) {
  return (
    ts.isClassExpression(node.body) &&
    node
      .getSourceFile()
      .statements.some(
        (stmt) =>
          ts.isClassDeclaration(stmt) &&
          stmt.heritageClauses?.some(
            (c) =>
              c.token === ts.SyntaxKind.ExtendsKeyword &&
              c.types[0] &&
              fieldMixin(c.types[0].expression, stmt)?.arrow === node,
          ),
      )
  );
}
