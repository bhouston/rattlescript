import ts from 'typescript';
import { builtIn, javascriptFile } from './extensions.js';
import { placeValue } from './field-types.js';
import { withNumericTypes } from './jsdoc-numeric.js';
import { classInvariants } from './methods.js';
import { baseOf, classesIn, derives, mayDerive, replaced, unseenBase, type MemberUse } from './patches.js';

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
}

/** Whether a cast gives the expression its type. */
function cast(node: ts.Expression) {
  let outer: ts.Node = node;
  while (ts.isParenthesizedExpression(outer.parent) && !ts.getJSDocType(outer.parent)) outer = outer.parent;
  const { parent } = outer;
  return ts.isParenthesizedExpression(parent) || ts.isAssertionExpression(parent) || ts.isSatisfiesExpression(parent);
}

/** Whether an expression is a part of one that has a cast, as in `[shape] as Square[]`. */
const inCast = (node: ts.Expression) =>
  !!ts.findAncestor(node.parent, (n) => {
    if (ts.isAssertionExpression(n) || (ts.isParenthesizedExpression(n) && ts.getJSDocType(n))) return true;
    return ts.isStatement(n) || ts.isFunctionLike(n) || ts.isCallExpression(n) || ts.isNewExpression(n)
      ? 'quit'
      : false;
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

/** The part of a type that fits a declared type only by its shape, with the classes that the declared type names there. */
function misplaced(
  own: ts.Type,
  declared: ts.Type,
  checker: ts.TypeChecker,
  /** Whether a value that fits nowhere is no mistake, as below a cast. */
  trusted: boolean,
  // A type can contain itself, as in `type Tree = Tree[]`.
  compared = new Map<ts.Type, Set<ts.Type>>(),
): Omit<ClassStandIn, 'node'> | undefined {
  const known = compared.get(own) ?? new Set();
  if (own === declared || known.has(declared)) return;
  compared.set(own, known.add(declared));
  for (const part of partsOf(own, checker)) {
    // A value of type `any` is assumed to fit.
    if (!(part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) continue;
    const named = partsOf(declared, checker);
    const fitting = named.filter((type) => checker.isTypeAssignableTo(part, type));
    // An isolated run reports no type error, so a class can fit nowhere.
    const open = classesOf(part, checker).some((c) => openBase(c, checker));
    const places = fitting.length || trusted ? fitting : open ? named : madeBy(part) ? named.filter(madeBy) : [];
    const found = places.map((where) => {
      // `const C: typeof Shape = Other` gives each object that `new C()` makes the type Shape.
      const [made, as] = [madeBy(part), madeBy(where)];
      const [value, place] = made && as ? [made, as] : [part, where];
      // RattleScript checks no class of a package.
      const classes = classesOf(place, checker).filter((c) => !c.getSourceFile().isDeclarationFile);
      if (classes.length)
        return classes.some((c) => isInstance(value, c, checker)) ? undefined : { own: value, classes };
      // An array, or another object with the same generic type, such as a `Map`.
      const [from, to] = [value, place].map((type) => type.getNumberIndexType());
      if (from && to) return misplaced(from, to, checker, trusted, compared);
      const [a, b] = [value, place] as ts.TypeReference[];
      if (!a!.target || a!.target !== b!.target) return;
      const types = checker.getTypeArguments(b!);
      return checker
        .getTypeArguments(a!)
        .map((type, i) => misplaced(type, types[i]!, checker, trusted, compared))
        .find(Boolean);
    });
    if (found.length && found.every(Boolean)) return found[0];
  }
}

const standIns = new WeakMap<ts.TypeChecker, Map<ts.SourceFile, ClassStandIn[]>>();

/**
 * The expressions of a file that stand where a class is declared, but have another type. TypeScript compares types by
 * shape and accepts them. `Partial<C>` names no class, and neither does a union that has another place for the value. A
 * cast says that the value is an object of the class, except for an object literal.
 */
export function classStandIns(file: ts.SourceFile, checker: ts.TypeChecker) {
  const cache = standIns.get(checker) ?? new Map<ts.SourceFile, ClassStandIn[]>();
  standIns.set(checker, cache);
  const cached = cache.get(file);
  if (cached) return cached;
  const found: ClassStandIn[] = [];
  cache.set(file, found);
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isExpression(node)) return;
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
      const declared = !cast(node) && checker.getContextualType(node);
      // `{ x: 3, ...rest }` gives only a part of the object.
      const trusted = inCast(node) || ts.isSpreadAssignment(node.parent);
      const wrong = declared && misplaced(checker.getTypeAtLocation(node), declared, checker, trusted);
      if (wrong) found.push({ node, ...wrong });
      return;
    }
    const { parent } = node;
    // The type of an entry of `Object.defineProperties` describes its value.
    if (ts.isPropertyAssignment(parent) && placeValue({ node: parent, object: node }) !== node) return;
    const declared = checker.getContextualType(node);
    if (!declared) return;
    const members = declared.isUnion() ? declared.types : [declared];
    const classes = members.flatMap((type) => classesOf(type, checker));
    const own = classes.length && checker.getTypeAtLocation(node);
    if (own && !members.some((type) => !classesOf(type, checker).length && checker.isTypeAssignableTo(own, type)))
      found.push({ node, own, classes });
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
export function standInForClass(standIns: ClassStandIn[], members: MemberUse[], checker: ts.TypeChecker) {
  for (const { node, own, classes } of standIns) {
    const literal = ts.isObjectLiteralExpression(node);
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
      const missing = member && !value && !optional(member);
      if (data ? accessor || (replaces && (missing || classInvariants(cls).length)) : replaces) {
        const name = classes[0]!.name?.text ?? 'The type';
        const advice = data ? '. If plain objects are meant, declare an interface' : '';
        const type = checker.typeToString(own);
        const wanted = checker.getTypeAtLocation(node).getConstructSignatures().length
          ? `that class or one that extends it, not ${type}`
          : `an object made with new, not ${literal ? 'an object literal' : 'a value of type ' + type}`;
        const unseen = classesOf(own, checker).map((c) => {
          const other = replaced(c);
          return other ? '. ' + other : unseenBase(c, checker);
        });
        const message = `${name} is a class, and a checked method uses its member ${key}, so this must be ${wanted}${unseen.find(Boolean) ?? advice}`;
        return { node, message };
      }
    }
  }
}
