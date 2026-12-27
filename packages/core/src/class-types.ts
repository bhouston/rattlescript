import ts from 'typescript';
import { builtIn, javascriptFile } from './extensions.js';
import { placeValue } from './field-types.js';
import { withNumericTypes } from './jsdoc-numeric.js';
import { classInvariants } from './methods.js';
import { wrapper } from './module-writes.js';
import { mayDerive, type MemberUse } from './patches.js';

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

/** Whether a class derives from another one as its type says. The type of a base such as `X as any` says nothing. */
function extendsType(cls: ts.ClassLikeDeclaration, from: ts.ClassLikeDeclaration, checker: ts.TypeChecker): boolean {
  const base = cls.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
  if (!base) return false;
  let { expression }: { expression: ts.Expression } = base;
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  if (wrapper(expression)) return true;
  const type = checker.getTypeAtLocation(base);
  return (type.isIntersection() ? type.types : [type]).some(({ symbol }) => {
    const d = (symbol as ts.Symbol | undefined)?.valueDeclaration;
    if (!d) return true;
    if (d.getSourceFile().isDeclarationFile) return false;
    return !ts.isClassLike(d) || d === from || extendsType(d, from, checker);
  });
}

const isInstance = (own: ts.Type, cls: ts.ClassLikeDeclaration, checker: ts.TypeChecker) =>
  classesOf(own, checker).some((c) => c === cls || extendsType(c, cls, checker));

const partsOf = (type: ts.Type, checker: ts.TypeChecker) => {
  const known = checker.getBaseConstraintOfType(type) ?? type;
  return known.isUnion() ? known.types : [known];
};

/** The part of a type that fits a declared type only by its shape, with the classes that the declared type names there. */
function misplaced(
  own: ts.Type,
  declared: ts.Type,
  checker: ts.TypeChecker,
  // A type can contain itself, as in `type Tree = Tree[]`.
  compared = new Map<ts.Type, Set<ts.Type>>(),
): Omit<ClassStandIn, 'node'> | undefined {
  const known = compared.get(own) ?? new Set();
  if (own === declared || known.has(declared)) return;
  compared.set(own, known.add(declared));
  for (const part of partsOf(own, checker)) {
    // A value of type `any` is assumed to fit.
    if (!(part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) continue;
    const places = partsOf(declared, checker).filter((type) => checker.isTypeAssignableTo(part, type));
    const found = places.map((place) => {
      // RattleScript checks no class of a package.
      const classes = classesOf(place, checker).filter((c) => !c.getSourceFile().isDeclarationFile);
      if (classes.length) return classes.some((c) => isInstance(part, c, checker)) ? undefined : { own: part, classes };
      // An array, or another object with the same generic type, such as a `Map`.
      const [from, to] = [part, place].map((type) => type.getNumberIndexType());
      if (from && to) return misplaced(from, to, checker, compared);
      const [a, b] = [part, place] as ts.TypeReference[];
      if (!a!.target || a!.target !== b!.target) return;
      const types = checker.getTypeArguments(b!);
      return checker
        .getTypeArguments(a!)
        .map((type, i) => misplaced(type, types[i]!, checker, compared))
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
    if (!ts.isObjectLiteralExpression(node)) {
      const declared = !cast(node) && checker.getContextualType(node);
      const wrong = declared && misplaced(checker.getTypeAtLocation(node), declared, checker);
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
        const kind = literal ? 'an object literal' : 'a value of type ' + checker.typeToString(own);
        const message = `${name} is a class, and a checked method uses its member ${key}, so this must be an object made with new, not ${kind}${advice}`;
        return { node, message };
      }
    }
  }
}
