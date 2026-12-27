import { basename, resolve } from 'node:path';
import ts from 'typescript';
import { javascriptFile } from './extensions.js';
import { hidesNil } from './class-fields.js';
import { fieldChanges, placeValue, type FieldChange } from './field-types.js';
import { knownNumericType } from './jsdoc-numeric.js';
import { misfitsOf } from './method-source.js';
import { classesOf, classStandIns } from './class-types.js';
import { classPlace, misfitOf, type ClassRef } from './methods.js';
import type { MethodSources } from './method-source.js';
import { changes, outsideStores } from './outside-stores.js';
import { mayDerive } from './patches.js';
import { typeErrors } from './undone-checks.js';
import type { Location } from './ir.js';

/**
 * The problem of a field that some code gives a value of another type, for a class of the second pass or the name of an
 * interface. Without a field, that of the invariants of the class.
 */
export type WrongStore = (type: ts.ClassDeclaration | ClassRef, key?: string) => string | undefined;

// For a store in a field or an array that is read-only, or a `delete` of such a field, TypeScript reports only that.
// The last code is for a derived class that declares a field with another type.
const otherCodes = new Set([2540, 2542, 2704, 2416]);
// A property that does not exist gives undefined, and a cast can be wrong. In JavaScript, TypeScript often does not know
// a property that is there.
const typescriptCodes = new Set([2339, 2352, 2551, 7053]);

/** Whether the object of a store may be an instance of a class or share its fields. */
function mayHold(object: FieldChange['object'], cls: ts.ClassDeclaration, checker: ts.TypeChecker): boolean {
  const related = (other: ts.ClassLikeDeclaration) =>
    other === cls || mayDerive(other, cls, checker) || mayDerive(cls, other, checker);
  if (ts.isClassLike(object)) return related(object);
  const holds = (type: ts.Type): boolean => {
    if (type.isUnionOrIntersection()) return type.types.some(holds);
    if (type.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Unknown | ts.TypeFlags.NonPrimitive)) return true;
    // The class of an object of type `any` is unknown, and such a store is assumed to fit.
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    const declarations = type.getSymbol()?.declarations ?? [];
    const other = declarations.find(ts.isClassLike);
    if (other) return related(other);
    // Any object of its shape may stand for an interface.
    return !!cls.typeParameters || checker.isTypeAssignableTo(checker.getTypeAtLocation(cls), type);
  };
  const type = checker.getTypeAtLocation(object);
  return holds(checker.getBaseConstraintOfType(type) ?? type);
}

/** Whether the object of a store may be one that the code uses as `shape`, which is no class. */
function mayFit(object: FieldChange['object'], shape: ts.Type, checker: ts.TypeChecker): boolean {
  const fits = (type: ts.Type): boolean => {
    if (type.isUnion()) return type.types.some(fits);
    if (type.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Unknown | ts.TypeFlags.NonPrimitive)) return true;
    if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return false;
    return checker.isTypeAssignableTo(type, shape) || checker.isTypeAssignableTo(shape, type);
  };
  const type = checker.getTypeAtLocation(object);
  return (ts.isClassLike(object) && !!object.typeParameters) || fits(checker.getBaseConstraintOfType(type) ?? type);
}

const wordsOf = (node: ts.Node) => node.getFullText().match(/[\w$]+/g) ?? [];

/**
 * Finds the stores of a value of another type in a field, in any code of the files, and each store outside the classes
 * with contracts that can break an invariant or the range of a numeric type.
 */
export function wrongStores(
  program: ts.Program,
  files: ts.SourceFile[],
  /** The path of the file that the user wrote. */
  written: (path: string) => string,
  /** The place in the file that the user wrote. */
  original: (loc: Location) => Location,
  generated: NonNullable<MethodSources['generated']>,
): WrongStore {
  const checker = program.getTypeChecker();
  const placeOf = (source: ts.SourceFile, offset: number) => {
    const { line, character } = source.getLineAndCharacterOfPosition(offset);
    return original({ file: source.fileName, line: line + 1, column: character + 1 });
  };
  const find = () =>
    files.flatMap((source) => {
      const line = (offset: number) => placeOf(source, offset).line;
      const codes = javascriptFile.test(source.fileName) ? otherCodes : new Set([...otherCodes, ...typescriptCodes]);
      const errors = typeErrors(source, checker).map((error) =>
        codes.has(error.code) ? { ...error, code: 2322 } : error,
      );
      const misfits = misfitsOf(source, checker, errors, line);
      const stores = fieldChanges(source);
      return misfits.length || stores.some(hiding) ? [{ source, misfits, stores }] : [];
    });
  /** Whether a store such as `this.x = undefined!` hides a type error. The walk through a constructor finds its own. */
  const hiding = (store: FieldChange) => {
    if (ts.isClassLike(store.object)) return false;
    const code = store.object.kind === ts.SyntaxKind.ThisKeyword && ts.findAncestor(store.node, ts.isFunctionLike);
    if (code && ts.isConstructorDeclaration(code)) return false;
    const value = placeValue(store);
    return !!value && ts.isExpression(store.node) && hidesNil(value, checker.getTypeAtLocation(store.node), checker);
  };
  let wrong: ReturnType<typeof find> | undefined;
  const outside = outsideStores(files, checker, generated);
  const at = (node: ts.Node) => {
    const place = placeOf(node.getSourceFile(), node.getStart());
    return `in line ${place.line} of ${basename(place.file)} by code that is not checked`;
  };
  const move = 'Move the change to a method of a class with contracts';
  const shapes = new Map<string, ((object: FieldChange['object']) => boolean) | undefined>();
  /** Whether an object may be one that the code uses as the interface or the alias of that name. */
  const shapeOf = (source: ts.SourceFile, name: string) => {
    const id = `${source.fileName} ${name}`;
    if (!shapes.has(id)) {
      const symbol = checker
        .getSymbolsInScope(source, ts.SymbolFlags.Type | ts.SymbolFlags.Alias)
        .find((found) => found.name === name);
      const type = symbol && checker.getDeclaredTypeOfSymbol(checker.getExportSymbolOfSymbol(symbol));
      const generic = type && (type.aliasTypeArguments ?? (type as ts.InterfaceType).typeParameters);
      shapes.set(id, type && ((object) => !!generic || mayFit(object, type, checker)));
    }
    return shapes.get(id);
  };
  const numeric = (cls: ts.ClassDeclaration, key: string) =>
    checker
      .getTypeAtLocation(cls)
      .getProperty(key)
      ?.declarations?.some((d) =>
        wordsOf(ts.findAncestor(d, (node) => ts.isStatement(node) || ts.isClassElement(node)) ?? d).some(
          (word) => word !== 'float64' && knownNumericType(word),
        ),
      );
  return (given, key) => {
    const [from, name] = 'file' in given ? [given.file, given.name] : [given.getSourceFile(), given.name?.text];
    const source = program.getSourceFile(resolve(written(resolve(from.fileName))));
    if (!source) return;
    const cls = source.statements.find(
      (s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === name,
    );
    const shape = cls || !name ? undefined : shapeOf(source, name);
    if (!cls && !shape) return;
    const mayBe = ({ object }: FieldChange) => (cls ? mayHold(object, cls, checker) : shape!(object));
    if (key === undefined) {
      const broken = cls && outside.breaks(cls);
      if (!broken) return;
      const what = broken.key === undefined ? 'an array, a Map or a Set' : 'field ' + broken.key;
      return `Cannot use the invariant of ${name}, because ${what} is changed ${at(broken.node)}. ${move}`;
    }
    for (const { source, misfits, stores } of (wrong ??= find()))
      for (const store of stores) {
        if (!changes(store, key, checker) || !mayBe(store)) continue;
        const misfit =
          misfitOf(store.node, misfits) ??
          (hiding(store) ? { message: `${placeValue(store)!.getText()} hides that the value is missing` } : undefined);
        if (!misfit) continue;
        const place = placeOf(source, store.node.getStart());
        return `Field ${key} is given a value of another type in line ${place.line} of ${basename(place.file)}: ${misfit.message}`;
      }
    const store = cls && numeric(cls, key) && outside.storeFrom(cls, key, small);
    if (store) return `Field ${key} is changed ${at(store)}, which can break the range of its type. ${move}`;
  };
}

/** Whether a new object gets 0 or 1, which each numeric type has. */
const small = ({ node }: FieldChange) =>
  /^[01]$/.test(
    (ts.isPropertyDeclaration(node)
      ? node.initializer
      : ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? node.parent.right
        : undefined
    )?.getText() ?? '',
  );

/** The other classes whose type the code gives to an object of a class, both by their `classPlace`. */
export type SeenAs = (cls: string) => ReadonlySet<string>;

/** Finds where TypeScript accepts an object of one class as one of another class, because the shape is the same. */
export function seenAs(files: ts.SourceFile[], checker: ts.TypeChecker): SeenAs {
  const related = (a: ts.ClassLikeDeclaration, b: ts.ClassLikeDeclaration) =>
    a === b || mayDerive(a, b, checker) || mayDerive(b, a, checker);
  const find = () => {
    const classes: ts.ClassLikeDeclaration[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isClassLike(node)) classes.push(node);
      ts.forEachChild(node, visit);
    };
    files.forEach(visit);
    const steps = files
      .flatMap((file) => classStandIns(file, checker))
      // An object that the code writes is of no class.
      .filter(({ own }) => !((own.getSymbol()?.flags ?? 0) & ts.SymbolFlags.ObjectLiteral))
      .map(({ own, classes: to }) => ({ from: classesOf(own, checker), to }));
    return { classes, steps };
  };
  let found: ReturnType<typeof find> | undefined;
  const known = new Map<string, Set<string>>();
  return (place) => {
    const before = known.get(place);
    if (before) return before;
    const places = new Set<string>();
    known.set(place, places);
    const { classes, steps } = (found ??= find());
    const seen = classes.filter((c) => classPlace(c) === place);
    const rest = new Set(steps);
    // An object can get a type in more than one step. One of an interface can be of any class.
    for (const cls of seen)
      for (const step of rest)
        if (!step.from.length || step.from.some((from) => related(from, cls))) {
          rest.delete(step);
          seen.push(...step.to);
          for (const c of classes) if (step.to.some((to) => related(c, to))) places.add(classPlace(c));
        }
    return places;
  };
}
