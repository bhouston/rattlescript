import { basename, resolve } from 'node:path';
import ts from 'typescript';
import { builtIn, javascriptFile } from './extensions.js';
import { hidesNil } from './class-fields.js';
import { fieldChanges, placeValue, replaces, type FieldChange } from './field-types.js';
import { knownNumericType } from './jsdoc-numeric.js';
import { misfitsOf } from './method-source.js';
import { classesOf, classStandIns } from './class-types.js';
import { classPlace, misfitOf } from './methods.js';
import type { MethodSources } from './method-source.js';
import { changes, outsideStores } from './outside-stores.js';
import { memberKey, reflected } from './module-writes.js';
import { mayDerive } from './patches.js';
import { typeErrors } from './undone-checks.js';
import type { Location } from './ir.js';

/**
 * The problem of a field that some code gives a value of another type, for a class of the second pass. Without a field,
 * that of the invariants of the class.
 */
export type WrongStore = (cls: ts.ClassDeclaration, key?: string) => string | undefined;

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

/** The line of a node in the file that the user wrote. */
function lineOf(source: ts.SourceFile, offset: number, original: (loc: Location) => Location) {
  const { line, character } = source.getLineAndCharacterOfPosition(offset);
  return original({ file: source.fileName, line: line + 1, column: character + 1 });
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
  const placeOf = (source: ts.SourceFile, offset: number) => lineOf(source, offset, original);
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
    const file = resolve(written(resolve(given.getSourceFile().fileName)));
    const cls = program
      .getSourceFile(file)
      ?.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === given.name?.text);
    if (!cls) return;
    if (key === undefined) {
      const broken = outside.breaks(cls);
      if (!broken) return;
      const what = broken.key === undefined ? 'an array, a Map or a Set' : 'field ' + broken.key;
      return `Cannot use the invariant of ${cls.name?.text}, because ${what} is changed ${at(broken.node)}. ${move}`;
    }
    for (const { source, misfits, stores } of (wrong ??= find()))
      for (const store of stores) {
        if (!changes(store, key, checker) || !mayHold(store.object, cls, checker)) continue;
        const misfit =
          misfitOf(store.node, misfits) ??
          (hiding(store) ? { message: `${placeValue(store)!.getText()} hides that the value is missing` } : undefined);
        if (!misfit) continue;
        const place = placeOf(source, store.node.getStart());
        return `Field ${key} is given a value of another type in line ${place.line} of ${basename(place.file)}: ${misfit.message}`;
      }
    const store = numeric(cls, key) && outside.storeFrom(cls, key, small);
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

/** The members that a call such as `Object.assign(m, { set })` gives an object. The key is undefined if it is unknown. */
function replacing(node: ts.Node): { object: ts.Expression; key: string | undefined }[] {
  const call = reflected(node);
  if (!ts.isCallExpression(node) || !call) return [];
  if (!['assign', 'defineProperties', 'defineProperty', 'set', 'setPrototypeOf'].includes(call)) return [];
  const [object, ...rest] = node.arguments;
  const given = call === 'assign' ? rest : rest.slice(0, 1);
  const keys = given.flatMap((arg) =>
    ts.isObjectLiteralExpression(arg)
      ? arg.properties.map((p) => p.name && memberKey(p.name))
      : [ts.isStringLiteralLike(arg) ? arg.text : undefined],
  );
  // `Reflect.set(o, key, value, m)` changes `m`.
  const objects = [object, call === 'set' ? rest[2] : undefined].filter((o) => o !== undefined);
  return objects.flatMap((o) => keys.map((key) => ({ object: o, key })));
}

/** What can be in a field for a built-in `Map`, or another collection with this name, although it is not one. */
export type OtherMap = (name: string) => string | undefined;

/**
 * Finds the classes and values that TypeScript accepts as a collection of the platform although they have another type,
 * whose methods can do something else, the classes whose base class is unknown, and the code that replaces a method.
 */
export function otherMaps(
  program: ts.Program,
  files: ts.SourceFile[],
  original: (loc: Location) => Location,
): OtherMap {
  const checker = program.getTypeChecker();
  const library = (type: ts.Type) => !!type.getSymbol()?.declarations?.some(builtIn);
  const namesOf = (type: ts.Type) => type.getProperties().map((p) => p.escapedName);
  const hasAll = (type: ts.Type, members: ts.__String[]) => {
    const own = new Set(namesOf(type));
    return members.every((member) => own.has(member));
  };
  const accepted = (given: ts.Type, members: ts.__String[]): boolean => {
    const type = checker.getBaseConstraintOfType(given) ?? given;
    if (type.isUnion()) return type.types.some((t) => accepted(t, members));
    // `m instanceof Map` gives `T & Map`, which has the methods of a Map unless another part has one too.
    if (type.isIntersection() && type.types.some((t) => library(t) && hasAll(t, members)))
      return type.types.some((t) => !library(t) && namesOf(t).some((member) => members.includes(member)));
    return !library(type) && hasAll(type, members);
  };
  const find = (name: string) => {
    // A file can have its own type of this name.
    const symbol = checker
      .getSymbolsInScope(program.getSourceFiles().find(builtIn)!, ts.SymbolFlags.Interface)
      .find((s) => s.name === name && s.declarations?.some(builtIn));
    const prototype = symbol && checker.getTypeOfSymbol(symbol).getProperty('prototype');
    if (!prototype) return `The type ${name} of TypeScript is not found`;
    const map = checker.getTypeOfSymbol(prototype);
    const members = namesOf(map);
    /** Whether an object that gets this member can be a map. A calculated key counts only for the type of the map. */
    const replacesMethod = (object: ts.Expression, key: string | undefined) => {
      if (key !== undefined && !members.includes(ts.escapeLeadingUnderscores(key))) return false;
      const holds = (given: ts.Type): boolean => {
        const type = checker.getBaseConstraintOfType(given) ?? given;
        if (type.isUnionOrIntersection()) return type.types.some(holds);
        if (key === undefined) return library(type) && hasAll(type, members);
        return !(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) && checker.isTypeAssignableTo(map, type);
      };
      return holds(checker.getTypeAtLocation(object));
    };
    const place = (node: ts.Node) => {
      const { file, line } = lineOf(node.getSourceFile(), node.getStart(), original);
      return `line ${line} of ${basename(file)}`;
    };
    const visit = (node: ts.Node): string | undefined => {
      if (replacing(node).some(({ object, key }) => replacesMethod(object, key)))
        return `The code in ${place(node)} can replace a method of a ${name}`;
      const base =
        ts.isClassLike(node) &&
        node.heritageClauses?.find(({ token }) => token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
      const open = ts.TypeFlags.Any | ts.TypeFlags.TypeParameter;
      const unknown = base && !!(checker.getTypeAtLocation(base).flags & open);
      const value = ts.isClassLike(node) || ts.isExpression(node);
      if (unknown || (value && accepted(checker.getTypeAtLocation(node), members))) {
        const what = ts.isClassLike(node) ? 'class' : 'value';
        return `The ${what} in ${place(node)} can ${unknown ? 'extend' : 'stand for'} a ${name}`;
      }
      return ts.forEachChild(node, visit);
    };
    for (const file of files) {
      const change = fieldChanges(file).find(
        // A store in the size, which has no setter, changes no map.
        ({ node, object, key }) =>
          key !== 'size' &&
          !ts.isClassLike(object) &&
          !ts.isIdentifier(node) &&
          replaces(node) &&
          replacesMethod(object, key),
      );
      if (change) return `The code in ${place(change.node)} can replace a method of a ${name}`;
      const found = visit(file);
      if (found) return found;
    }
  };
  const known = new Map<string, string | undefined>();
  return (name) => {
    if (!known.has(name)) known.set(name, find(name));
    return known.get(name);
  };
}
