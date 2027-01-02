import ts from 'typescript';
import {
  calculates,
  changed,
  changedParameter,
  changers,
  fieldChanges,
  placeValue,
  type FieldChange,
} from './field-types.js';
import { classesOf, classStandIns, misplaced, parameterAt, typeAt } from './class-types.js';
import { hasContractTag } from './contract-expression.js';
import { classInvariants, contractClass, isStaticMember, Methods } from './methods.js';
import { isAccess, memberKey, reflected, unwrap, wrapper } from './module-writes.js';
import { resolveSymbol } from './module-scope.js';
import { classesIn, derivedClasses, mayDerive } from './patches.js';
import { asDeclared } from './property-origin.js';
import { bindingOf } from './scopes.js';
import { typeErrors } from './undone-checks.js';
import { resolve } from 'node:path';
import { javascriptFile } from './extensions.js';
import { constantFits, numericAnnotationName, numericClaim, typeFits } from './jsdoc-numeric.js';
import { MethodSources } from './method-source.js';
import { topLevel } from './untrusted.js';
import { commentReturnType, commentType } from './syntax.js';

/** A field that an invariant reads. The owner is undefined if TypeScript does not know the type of the object. */
type Read = { owner?: ts.Type | undefined; key: string };

/** An argument of a call. The value is undefined for an element of a list that the call spreads. */
type Argument = { value?: ts.Expression; type: ts.Type };
type Reflection = { node: ts.CallExpression; name: string; given: Argument[] };

const mutators = new Set([
  ...changers,
  'pop',
  'shift',
  'sort',
  'reverse',
  'copyWithin',
  'set',
  'add',
  'delete',
  'clear',
]);

export const keyOf = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression) =>
  ts.isPropertyAccessExpression(node)
    ? node.name.text
    : ts.isStringLiteralLike(node.argumentExpression)
      ? node.argumentExpression.text
      : undefined;

/** Whether a change can be one of a field. */
export function changes({ key, node }: FieldChange, name: string, checker: ts.TypeChecker) {
  if (key !== undefined || !ts.isElementAccessExpression(node)) return key === name;
  return canName(node.argumentExpression, name, checker);
}

/** Whether the type of a calculated key says that it can be this name. The type string by itself does not. */
export function canName(index: ts.Expression, name: string, checker: ts.TypeChecker) {
  const given = typeAt(index, checker);
  const type = checker.getBaseConstraintOfType(given) ?? given;
  const types = type.isUnion() ? type.types : [type];
  // The key of `K extends keyof T` can be any name.
  if (type !== given && types.some(({ flags }) => flags & ts.TypeFlags.String)) return true;
  return types.some(
    (t) =>
      (t.isStringLiteral() && t.value === name) ||
      (!!(t.flags & ts.TypeFlags.TemplateLiteral) && checker.isTypeAssignableTo(checker.getStringLiteralType(name), t)),
  );
}

// `object`, or a type that depends on a type parameter.
const anyObject = ts.TypeFlags.NonPrimitive | ts.TypeFlags.InstantiableNonPrimitive;

/** Whether a type has the names of a type parameter, such as `Record<K, number>`. */
const openMapped = (type: ts.Type) =>
  !!((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped) &&
  !type.getProperties().length &&
  !type.getStringIndexType() &&
  !type.getNumberIndexType();

const dictionary = (type: ts.Type): boolean =>
  type.isUnionOrIntersection() ? type.types.some(dictionary) : !!type.getStringIndexType();

// Every object fits a dictionary of `any` without a conversion.
const narrow = (type: ts.Type): boolean => {
  if (type.isUnionOrIntersection()) return type.types.some(narrow);
  const value = type.getStringIndexType();
  return !!value && !(value.flags & ts.TypeFlags.Any);
};

const partsOf = (type: ts.Type) => (type.isUnion() ? type.types : [type]);

/** Whether a type has members but no index signature. Each object fits `{}`, so that type says nothing. */
const shaped = (type: ts.Type): boolean =>
  type.isUnion()
    ? type.types.some(shaped)
    : !dictionary(type) && !!(type.flags & ts.TypeFlags.StructuredType) && type.getProperties().length > 0;

/** Whether an expression can pass an object on. `{ ...o }` copies it, and each arm of a condition counts by itself. */
const passes = (node: ts.Node): node is ts.Expression =>
  ts.isExpression(node) &&
  !ts.isSpreadAssignment(node.parent) &&
  !ts.isConditionalExpression(node) &&
  !ts.isBinaryExpression(node);

const storers = new Set(['assign', 'defineProperties', 'defineProperty', 'deleteProperty', 'set']);

/** The name of a function that a declaration file gives an interface or a namespace, whatever name the code uses. */
function declaredName(type: ts.Type, isOwner: (name: string) => boolean) {
  const declaration = type.getCallSignatures()[0]?.declaration;
  if (!declaration?.getSourceFile().isDeclarationFile || !('name' in declaration) || !declaration.name) return;
  const owner = ts.findAncestor(
    declaration,
    (n): n is ts.InterfaceDeclaration | ts.ModuleDeclaration =>
      ts.isInterfaceDeclaration(n) || ts.isModuleDeclaration(n),
  );
  return owner && isOwner(owner.name.text) ? declaration.name.getText() : undefined;
}
const builtinName = (type: ts.Type) =>
  declaredName(type, (owner) => owner === 'ObjectConstructor' || owner === 'Reflect');

// The type of an alias can still name the built-in declaration, even across imports.
function reflectedTarget(call: ts.CallExpression, typeOf: (node: ts.Expression) => ts.Type) {
  const name = builtinName(typeOf(call.expression));
  if (name) return { name, args: call.arguments, apply: false };
  const callee = unwrap(call.expression);
  if (!isAccess(callee)) return;
  const how = keyOf(callee);
  if (how !== 'call' && how !== 'apply') return;
  const target = builtinName(typeOf(callee.expression));
  if (target) return { name: target, args: call.arguments.slice(1), apply: how === 'apply' };
}

/** Stores through aliases whose types are available only in the ordinary program. */
export function indirectStores(program: ts.Program) {
  type Store = { node: ts.CallExpression; name: string; args: readonly ts.Expression[] | undefined };
  const cache = new Map<ts.SourceFile, Store[]>();
  const checker = program.getTypeChecker();
  return (path: string): Store[] => {
    const file = program.getSourceFile(path);
    if (!file) return [];
    const known = cache.get(file);
    if (known) return known;
    const stores: Store[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && !reflected(node)) {
        const target = reflectedTarget(node, (value) => typeAt(value, checker));
        if (target && storers.has(target.name)) {
          const { name, args, apply } = target;
          const list = args[0];
          // A spread may include both the thisArg and the target of call or apply.
          const spread = node.arguments[0] && ts.isSpreadElement(node.arguments[0]);
          const given = apply ? (list && ts.isArrayLiteralExpression(list) ? list.elements : undefined) : args;
          stores.push({ node, name, args: spread ? undefined : given });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    cache.set(file, stores);
    return stores;
  };
}

/** Whether an assignment replaces the value of an expression without reading it. */
function replacedBy(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent) && parent.left === node)
    return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  if (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) return parent.initializer === node;
  return (
    (wrapper(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent)) &&
    !(ts.isPropertyAssignment(parent) && parent.initializer !== node) &&
    replacedBy(parent)
  );
}

const texts = new WeakMap<ts.SourceFile, Set<string>>();
/** The words in the text of a file. */
function wordsOf(file: ts.SourceFile) {
  let words = texts.get(file);
  if (!words) texts.set(file, (words = new Set(file.text.match(/[\w$]+/g))));
  return words;
}

/** The type of the objects of a class, with `any` for each type argument, which is that of its `prototype`. */
export function anyArguments(cls: ts.ClassLikeDeclaration, checker: ts.TypeChecker) {
  const type = typeAt(cls, checker);
  const constructor = ts.isClassExpression(cls) ? type : checker.getTypeOfSymbolAtLocation(type.symbol, cls);
  const prototype = checker.getPropertyOfType(constructor, 'prototype');
  return prototype ? checker.getTypeOfSymbolAtLocation(prototype, cls) : type;
}

const functionOf = (node: ts.Node) => ts.findAncestor(node.parent, (n) => ts.isFunctionLike(n) || ts.isSourceFile(n));

/**
 * The stores in code outside the classes with contracts. No other check covers all such code: a project check leaves
 * out the functions without a contract, and no check reads the initializer of a constant, a class expression or a
 * static member. So a store that can break what a checked method assumes about an object has to stop that method.
 *
 * With `apart` it looks only in those files, which no import connects with the others and no check reads.
 * With `everywhere` it looks in the checked methods too, because their check does not cover the static members of a class.
 */
export function outsideStores(
  files: ts.SourceFile[],
  program: ts.Program,
  generated: NonNullable<MethodSources['generated']>,
  apart?: ts.SourceFile[],
  /** The search in the files apart, which can break the range of a field too. */
  elsewhere?: { rangeStore(read: Read, cls: ts.ClassLikeDeclaration, type: string): ts.Node | undefined },
  everywhere = false,
  assumeNoExternalAliasing = false,
) {
  const checker = program.getTypeChecker();
  const searched = apart ?? files;
  // One comparison can add many pairs to TypeScript's cache. Leave space for that work
  // and for reporting the failure. Never treat an unfinished search as proof of disjointness.
  let comparisons = 0;
  const checkSpace = () => {
    if ((comparisons++ & 4095) !== 0) return;
    checkStoreSpace(
      program.getRelationCacheSizes(),
      typeof process === 'undefined' ? undefined : process.getBuiltinModule?.('node:v8')?.getHeapStatistics(),
    );
  };
  checkSpace();
  // Only the texts matter: the base classes are found by name, and no type, library or other finding is read.
  const sources = new MethodSources(
    {},
    ts.createCompilerHost({}),
    () => undefined,
    () => {
      throw new Error('No library is read in the search for a base class');
    },
    { classes: { generated } },
  );
  const keeping = new Map<ts.ClassDeclaration, boolean>();
  /**
   * Whether a class or one of its base classes has an invariant, which each of its members is checked to keep. The
   * method checker finds the base classes, so a base class that it cannot find leaves the members in the search.
   */
  const keepsInvariant = (cls: ts.ClassDeclaration) => {
    let keeps = keeping.get(cls);
    if (keeps === undefined) {
      const file = cls.getSourceFile();
      // The method checker reads the JavaScript form of a TypeScript file, so the question is about that form.
      const path = resolve(file.fileName) + '.js';
      const text = generated.get(path)?.text;
      const form = javascriptFile.test(file.fileName)
        ? file
        : text === undefined
          ? undefined
          : ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
      try {
        keeps =
          classInvariants(cls).length > 0 ||
          (!!cls.name && !!form && new Methods([], sources).invariants({ file: form, name: cls.name.text }).length > 0);
      } catch {
        keeps = false;
      }
      keeping.set(cls, keeps);
    }
    return keeps;
  };
  /** Whether code is in a method that is checked: one with a contract, or any of a class that keeps an invariant. */
  const checkedMember = (node: ts.Node) => {
    const cls = topLevel(node);
    const member = !apart && !everywhere && contractClass(cls) && ts.findAncestor(node, (n) => n.parent === cls);
    if (!member || !ts.isClassElement(member) || isStaticMember(member)) return false;
    const all = keepsInvariant(cls);
    // The check of the constructor covers the first value of a field, but no function in it.
    return ts.isPropertyDeclaration(member) ? all && node === member : all || hasContractTag(member);
  };
  const known = (type: ts.Type) => !(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));
  const classes = new Map<ts.Type, ts.ClassLikeDeclaration | undefined>();
  const classOf = (type: ts.Type) => {
    if (!classes.has(type)) classes.set(type, type.getSymbol()?.declarations?.find(ts.isClassLike));
    return classes.get(type);
  };
  const related = (a: ts.ClassLikeDeclaration, b: ts.ClassLikeDeclaration) =>
    a === b || mayDerive(a, b, checker) || mayDerive(b, a, checker);
  const constraint = (type: ts.Type) => checker.getBaseConstraintOfType(type) ?? type;
  const typeOf = (node: ts.Node) => constraint(typeAt(node, checker));
  type Tag = { name: string; value: string | number };
  const memberNames = new Map<ts.Type, { all: Map<string, ts.Symbol>; required: ts.Symbol[]; tags?: Tag[] }>();
  const namesIn = (type: ts.Type) => {
    let names = memberNames.get(type);
    if (!names) {
      const members = type.getProperties();
      const required = members.filter((p) => !(p.flags & ts.SymbolFlags.Optional) && !(p.name in Object.prototype));
      names = { all: new Map(members.map((p) => [p.name, p])), required };
      memberNames.set(type, names);
    }
    return names;
  };
  /**
   * Whether a plain object type lacks a required member or gives it a different literal tag.
   * TypeScript keeps each answer, which is too much for all the pairs of a large project.
   */
  const lacks = (from: ts.Type, to: ts.Type) => {
    if (!(from.flags & to.flags & ts.TypeFlags.Object) || from.getCallSignatures().length) return false;
    if (from.getConstructSignatures().length || openMapped(from)) return false;
    const { all } = namesIn(from);
    const target = namesIn(to);
    if (target.required.some(({ name }) => !all.has(name))) return true;
    target.tags ??= target.required.flatMap((member) => {
      const type = checker.getTypeOfSymbol(member);
      return type.isStringLiteral() || type.isNumberLiteral() ? [{ name: member.name, value: type.value }] : [];
    });
    return target.tags.some(({ name, value }) => {
      const type = checker.getTypeOfSymbol(all.get(name)!);
      return (type.isStringLiteral() || type.isNumberLiteral()) && value !== type.value;
    });
  };
  const assignable = (from: ts.Type, to: ts.Type) => {
    checkSpace();
    return !lacks(from, to) && checker.isTypeAssignableTo(from, to);
  };
  const fits = (a: ts.Type, b: ts.Type) => assignable(a, b) || assignable(b, a);

  // The type of a type parameter is not known, and neither is that of a member which a mapped type makes.
  const generic = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && !!((checker.getSymbolAtLocation(node)?.flags ?? 0) & ts.SymbolFlags.TypeParameter)) ||
    !!ts.forEachChild(node, (child) => generic(child) || undefined);

  let extending: ts.ClassLikeDeclaration[] | undefined;
  const subclasses = () => (extending ??= [...files, ...(apart ?? [])].flatMap(derivedClasses));
  const families = new Map<ts.ClassLikeDeclaration, ts.Type[]>();
  /** Whether an object of a class, or of a subclass, can have a type that names no class. */
  function fitsClass(cls: ts.ClassLikeDeclaration, other: ts.Type) {
    const own = anyArguments(cls, checker);
    let family = families.get(cls);
    if (!family) {
      const derived = subclasses().filter((sub) => sub !== cls && mayDerive(sub, cls, checker));
      family = [own, ...derived.map((sub) => anyArguments(sub, checker))];
      families.set(cls, family);
    }
    const members = other.getProperties();
    if (!members.length || other.getCallSignatures().length) return false;
    const typeOfMember = (type: ts.Type, name: string) => {
      const member = checker.getPropertyOfType(type, name);
      return member && checker.getTypeOfSymbol(member);
    };
    return family.some((type) => {
      let shared = false;
      const all = members.every((p) => {
        // The base class of a mixin is a parameter, so its type has none of the members of this class.
        const member = typeOfMember(type, p.name) ?? typeOfMember(own, p.name);
        if (!member) return p.flags & ts.SymbolFlags.Optional;
        shared = true;
        return fits(member, checker.getTypeOfSymbol(p)) || !p.declarations || p.declarations.some(generic);
      });
      return all && shared;
    });
  }

  /** Whether a type such as `{}` or `ThisType<C>` has no member, so that it says nothing about an object. */
  const saysNothing = (type: ts.Type) =>
    !!(type.flags & ts.TypeFlags.Object) &&
    !classOf(type) &&
    !type.getProperties().length &&
    !type.getCallSignatures().length &&
    !type.getConstructSignatures().length &&
    !checker.getIndexInfosOfType(type).length;
  /** The types of a union or an intersection, without the ones in `C & ThisType<C>` that say nothing beside the others. */
  const partsThatSay = (type: ts.UnionOrIntersectionType) => {
    const said = type.isIntersection() ? type.types.filter((part) => !saysNothing(part)) : [];
    return said.length && said.every(({ flags }) => flags & ts.TypeFlags.Object) ? said : type.types;
  };

  const strictNulls = !checker.isTypeAssignableTo(checker.getUndefinedType(), checker.getStringType());
  /** Whether an object of one type may be the object of the other. TypeScript compares objects by shape. */
  function overlaps(type: ts.Type, owner: ts.Type, depth = 0): boolean {
    // A type can contain itself, as in `type Tree = Tree[]`.
    if (!known(owner) || !known(type) || depth > 9) return true;
    if (type.isUnionOrIntersection()) return partsThatSay(type).some((t) => overlaps(t, owner, depth + 1));
    if (owner.isUnionOrIntersection()) return partsThatSay(owner).some((t) => overlaps(type, t, depth + 1));
    if (type.flags & anyObject || openMapped(type)) return true;
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    // A conversion can have an optional union as its result. Only an object type remains on the left.
    // Every string literal presents the members of String to it, and likewise for numbers.
    if (strictNulls && owner.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) return false;
    const compared =
      owner.flags === ts.TypeFlags.StringLiteral
        ? checker.getStringType()
        : owner.flags === ts.TypeFlags.NumberLiteral
          ? checker.getNumberType()
          : owner;
    const [a, b] = [classOf(type), classOf(compared)];
    if (a && b) return related(a, b);
    if (fits(type, compared)) return true;
    // An interface can fit a generic class for some arguments, but no array or `Map` is an object of one.
    const [cls, other] = a ? [a, compared] : [b, type];
    const container = checker.isArrayLikeType(other) || isCollection(other);
    if (cls && !container) return fitsClass(cls, other);
    if (cls?.typeParameters) return !!cls.heritageClauses;
    // `T[]` can be any array, and `Map<K, V>` any `Map`.
    const [from, to] = [type, compared] as ts.TypeReference[];
    if (!from!.target || from!.target !== to!.target) return false;
    const elements = checker.getTypeArguments(to!);
    return checker
      .getTypeArguments(from!)
      .every((t, i) => fits(t, elements[i]!) || overlaps(t, elements[i]!, depth + 1));
  }

  type Conversions = Map<ts.Type, Set<ts.Type>>;
  let given: { named: Conversions; shapes: Conversions } | undefined;
  /**
   * The types that the code gives to values of another type, with a cast, by their shape or with a type error. TypeScript
   * accepts a shape such as `{ count: number }` as a dictionary, but not the class that fits the shape.
   */
  const conversions = () => {
    if (given) return given;
    const named: Conversions = new Map();
    const shapes: Conversions = new Map();
    const convert = (from: ts.Type, to: ts.Type | undefined, found: Conversions) => {
      if (!to || from === to || !known(from) || !known(to)) return;
      const types = found.get(from);
      if (types) types.add(to);
      else found.set(from, new Set([to]));
    };
    const add = (value: ts.Expression, to: ts.Type | undefined, found = named) => convert(typeOf(value), to, found);
    // Match the fields of an argument or a holder of callbacks. An array passes its elements.
    const members = (from: ts.Type, to: ts.Type, pair: (a: ts.Type, b: ts.Type) => void) => {
      if (from === to || !(from.flags & ts.TypeFlags.Object) || !(to.flags & ts.TypeFlags.Object)) return;
      const item = from.getNumberIndexType();
      const other = item && to.getNumberIndexType();
      if (item && other) pair(item, other);
      for (const member of to.getProperties()) {
        if (!member.declarations?.some((d) => !d.getSourceFile().isDeclarationFile)) continue;
        const value = from.getProperty(member.name);
        if (value && value !== member) pair(checker.getTypeOfSymbol(value), checker.getTypeOfSymbol(member));
      }
    };
    const asDictionary = (from: ts.Type, to: ts.Type) => {
      if (narrow(to) && shaped(constraint(from))) convert(constraint(from), to, shapes);
    };
    const pass = (from: ts.Type, to: ts.Type) => {
      asDictionary(from, to);
      members(from, to, asDictionary);
    };
    /** A callback takes the arguments of its declared signature and gives its result to the caller. */
    const signatures = (own: ts.Type, expected: ts.Type) => {
      if (own === expected) return;
      for (const kind of [ts.SignatureKind.Call, ts.SignatureKind.Construct])
        for (const taken of checker.getSignaturesOfType(own, kind))
          for (const type of partsOf(expected))
            for (const given of checker.getSignaturesOfType(type, kind)) {
              if (taken === given) continue;
              for (let i = 0; i < Math.max(taken.parameters.length, given.parameters.length); i++) {
                const from = parameterAt(given, i, checker);
                const to = parameterAt(taken, i, checker);
                if (from && to) pass(from, to);
              }
              pass(taken.getReturnType(), given.getReturnType());
            }
    };
    const callback = (own: ts.Type, expected: ts.Type) => {
      signatures(own, expected);
      for (const type of partsOf(expected)) members(own, type, signatures);
    };
    /** A cast can also give the parts of a value another type. On the left of an assignment it runs backwards. */
    const cast = (from: ts.Type, to: ts.Type) => {
      convert(from, to, shaped(from) && !classOf(from) ? shapes : named);
      for (const { own, classes } of misplaced(from, to, checker, 'all'))
        for (const cls of classes) convert(constraint(own), typeAt(cls, checker), named);
    };
    for (const file of searched) {
      for (const { node, own, classes } of classStandIns(file, checker))
        for (const cls of classes) {
          convert(constraint(own), typeAt(cls, checker), named);
          // A value with the type `{ count: number }` can be an object of any class with that shape. A literal is a new
          // object, but what it holds can be any object.
          const written = own.symbol?.declarations?.find(ts.isObjectLiteralExpression);
          if (!(written && makes(node, written)) && (own !== typeAt(node, checker) || !literal(node)))
            convert(constraint(own), typeAt(cls, checker), shapes);
        }
      const errors = new Set(typeErrors(file, checker).map(({ start }) => start));
      const visit = (node: ts.Node): void => {
        if (wrapper(node) && !wrapper(node.parent)) {
          const to = typeOf(node);
          // `(this.item as null) = null` gives the item no other type. It stores a value of the second type in it.
          // `??=`, `||=` and `&&=` do both.
          const target = replacedBy(node);
          const stored =
            target ||
            (ts.isBinaryExpression(node.parent) &&
              node.parent.left === node &&
              node.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
              node.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment);
          for (let value: ts.Expression = node; wrapper(value);) {
            value = value.expression;
            const from = typeOf(value);
            if (stored || (isAccess(node.parent) && node.parent.expression === node && replacedBy(node.parent))) {
              cast(to, from);
              if (stored && ts.isBinaryExpression(node.parent)) cast(typeOf(unwrap(node.parent.right)), from);
              if (stored && to.flags & ts.TypeFlags.TypeParameter) convert(to, from, shapes);
            }
            if (!target) {
              cast(from, to);
              // `const n = (place = value as any)` gives n the value of the right side, whatever the type of place.
              const d = !known(from) && ts.isIdentifier(value) && resolveSymbol(value, checker)?.valueDeclaration;
              if (d && ts.isVariableDeclaration(d) && d.initializer) {
                const start = unwrap(d.initializer);
                const assigned = ts.isBinaryExpression(start) && start.operatorToken.kind === ts.SyntaxKind.EqualsToken;
                cast(typeOf(assigned ? unwrap(start.right) : start), to);
              }
            }
          }
        }
        if (ts.isCallExpression(node)) {
          const signature = checker.getResolvedSignature(node);
          const guard = signature && checker.getTypePredicateOfSignature(signature);
          const arg = guard && guard.parameterIndex !== undefined && node.arguments[guard.parameterIndex];
          if (arg && guard.type) cast(typeOf(arg), guard.type);
          // A static method can run with an instance as its `this`.
          const call = node.expression;
          const [receiver] = node.arguments;
          if (receiver && isAccess(call) && /^(call|apply|bind)$/.test(keyOf(call) ?? '') && isAccess(call.expression))
            add(receiver, typeOf(call.expression.expression));
          // `Object.assign(counter, { label })` can give the result extra members even where there is no
          // contextual type, as in a generic call or a list that passes each element to a callback.
          const result = typeOf(node);
          if (result.isIntersection()) for (const part of result.types) convert(part, result, named);
        }
        // TypeScript reports a wrong value at the value, or where the statement or the declaration of it starts.
        if (
          ts.isExpression(node) &&
          node.kind !== ts.SyntaxKind.NullKeyword &&
          [node, node.parent].some((at) => errors.has(at.getStart())) &&
          !replacedBy(node)
        ) {
          // The error may be elsewhere in the statement. Passing an object to an optional
          // parameter does not convert it to undefined, nor can a literal null hold an object.
          const expected = checker.getContextualType(node);
          const concrete = expected?.isUnion() && checker.getNonNullableType(expected);
          add(
            node,
            concrete && checker.isTypeAssignableTo(checker.getNonNullableType(typeOf(node)), concrete)
              ? concrete
              : expected,
          );
        }
        const context = passes(node) && checker.getContextualType(node);
        const to = context && !literal(node) && context;
        if (to && shaped(typeOf(node)) && (narrow(to) || (shaped(to) && !classOf(to) && !classOf(typeOf(node)))))
          add(node, to, shapes);
        // The object of `Object.assign(counter, { label })` can have a type that needs a label, which no class has.
        if (to && typeOf(node).isIntersection()) add(node, checker.getNonNullableType(to));
        // A literal is fresh, but a callback in it can still receive an existing object.
        if (context) callback(typeOf(node), context);
        if (ts.isClassLike(node))
          for (const clause of node.heritageClauses ?? [])
            for (const base of clause.types) callback(typeOf(node), typeOf(base));
        ts.forEachChild(node, visit);
      };
      ts.forEachChild(file, visit);
    }
    return (given = { named, shapes });
  };

  /** Whether a variable starts with an object that the code writes there, which is no object of a class. */
  const literal = (object: ts.Expression): boolean => {
    let node = object;
    while (wrapper(node)) node = node.expression;
    if (ts.isObjectLiteralExpression(node)) return true;
    const declaration = ts.isIdentifier(node) && bindingOf(node)?.parent;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return false;
    return !!(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) && literal(declaration.initializer);
  };

  /** The expressions of which one gives the value of another, as the items of a list and the results of a function. */
  function choicesOf(node: ts.Node): ts.Expression[] | undefined {
    if (wrapper(node)) return [(node as ts.AsExpression).expression];
    if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse];
    if (ts.isArrayLiteralExpression(node)) return [...node.elements];
    if (ts.isBinaryExpression(node) && /^(\|\||&&|\?\?)$/.test(node.operatorToken.getText()))
      return [node.left, node.right];
    if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) return [node.body];
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      const results: ts.Expression[] = [];
      const visit = (at: ts.Node): void => {
        if (ts.isReturnStatement(at) && at.expression) results.push(at.expression);
        if (!ts.isFunctionLike(at) && !ts.isClassLike(at)) ts.forEachChild(at, visit);
      };
      visit(node.body);
      return results;
    }
    // `list.map((x) => ({ x }))`
    const [given] = ts.isCallExpression(node) ? node.arguments : [];
    if (!given || !ts.isFunctionLike(given)) return;
    const called = typeAt((node as ts.CallExpression).expression, checker);
    return declaredName(called, (owner) => owner.endsWith('Array')) === 'map' ? [given] : undefined;
  }

  /** Whether an object of the type of a literal in an expression is always the one that the literal makes. */
  function makes(node: ts.Expression, object: ts.ObjectLiteralExpression): boolean {
    if (node === object) return true;
    const inside = (at: ts.Node) => !!ts.findAncestor(object, (n) => n === at);
    if (ts.isObjectLiteralExpression(node)) {
      const holder = node.properties.find(inside);
      return !!holder && ts.isPropertyAssignment(holder) && makes(holder.initializer, object);
    }
    const all = choicesOf(node);
    return !!all?.some(inside) && all.every((one) => (inside(one) ? makes(one, object) : makesAll(one)));
  }
  /** Whether each object in an expression is made there, or stands where a class is declared, which counts by itself. */
  const makesAll = (node: ts.Expression): boolean =>
    ts.isObjectLiteralExpression(node)
      ? node.properties.every((p) => ts.isPropertyAssignment(p) && makesAll(p.initializer))
      : !(typeOf(node).flags & (ts.TypeFlags.StructuredType | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) ||
        partsOf(checker.getContextualType(node) ?? checker.getVoidType()).some((t) => classesOf(t, checker).length) ||
        !!choicesOf(node)?.every(makesAll);

  /** Whether a type names the class or the interface of another. `object` and a shape name none. */
  const names = (type: ts.Type, other: ts.Type): boolean => {
    if (type.isUnionOrIntersection()) return type.types.some((t) => names(t, other));
    if (other.isUnionOrIntersection()) return other.types.some((t) => names(type, t));
    const [a, b] = [classOf(type), classOf(other)];
    return a && b ? related(a, b) : type === other || (type.isClassOrInterface() && type.symbol === other.symbol);
  };

  /**
   * Whether code can have an object under a type if other code has it under the second one. A dictionary such as
   * `Record<string, unknown>` gets a narrower type only with a conversion, which counts by itself.
   */
  const sees = (type: ts.Type, other: ts.Type): boolean => {
    checkSpace();
    if (other.isIntersection() && checker.isTypeAssignableTo(other, type)) return true;
    if (!dictionary(other)) return overlaps(type, other);
    if (type.isUnion()) return type.types.some((t) => sees(t, other));
    if (type.isIntersection()) return type.types.every((t) => sees(t, other));
    if (assignable(other, type)) return true;
    // `Record<string, T>` can be any dictionary with values that fit `T`.
    const [value, own] = [type.getStringIndexType(), other.getStringIndexType()];
    const limit = value && partsOf(value).find(({ flags }) => flags & ts.TypeFlags.Instantiable);
    return !!limit && (!own || checker.isTypeAssignableTo(own, constraint(limit)) || constraint(limit) === limit);
  };

  /** Keeps the answers about pairs of types, for types that `maySame` compares again for each owner. */
  const remembered = (compare: (type: ts.Type, other: ts.Type) => boolean) => {
    const answers = new Map<ts.Type, Map<ts.Type, boolean>>();
    return (type: ts.Type, other: ts.Type) => {
      let known = answers.get(type);
      if (!known) answers.set(type, (known = new Map()));
      let answer = known.get(other);
      if (answer === undefined) known.set(other, (answer = compare(type, other)));
      return answer;
    };
  };
  /**
   * Takes the types of a list that fit another type out of the ones that are left. The answers are bits, because the
   * same types of the conversions are compared with thousands of others.
   */
  const taking = (list: ts.Type[], compare: (type: ts.Type, other: ts.Type) => boolean) => {
    const size = Math.ceil(list.length / 32);
    const rows = new Map<ts.Type, { asked: Uint32Array; fits: Uint32Array }>();
    const places = (word: number, bits: number) => {
      const found: number[] = [];
      for (let rest = bits; rest; rest &= rest - 1) found.push(word * 32 + 31 - Math.clz32(rest & -rest));
      return found;
    };
    return () => {
      const left = new Uint32Array(size).fill(~0);
      if (list.length % 32) left[size - 1] = 2 ** (list.length % 32) - 1;
      return (other: ts.Type): ts.Type[] => {
        let row = rows.get(other);
        if (!row) rows.set(other, (row = { asked: new Uint32Array(size), fits: new Uint32Array(size) }));
        const { asked, fits: fitting } = row;
        const taken: ts.Type[] = [];
        for (let word = 0; word < size; word++) {
          const bits = left[word]!;
          for (const i of places(word, bits & ~asked[word]!))
            if (compare(list[i]!, other)) fitting[word]! |= 1 << (i % 32);
          asked[word]! |= bits;
          for (const i of places(word, bits & fitting[word]!)) taken.push(list[i]!);
          left[word]! &= ~fitting[word]!;
        }
        return taken;
      };
    };
  };
  let takingNamed: ReturnType<typeof taking> | undefined;
  let takingShapes: ReturnType<typeof taking> | undefined;
  const seesGiven = remembered(sees);
  const disguises = new Map<ts.Type, Set<ts.Type>>();
  const namedDisguises = new Map<ts.Type, Set<ts.Type>>();
  /** Whether an object of one type may be the object of the other, also under a type that the code gives it. */
  function maySame(type: ts.Type, owner: ts.Type | undefined, namedOnly = false): boolean {
    checkSpace();
    if (!owner || (namedOnly ? names(type, owner) : overlaps(type, owner))) return true;
    const cache = namedOnly ? namedDisguises : disguises;
    let others = cache.get(owner);
    if (!others) {
      const found = (others = new Set([owner]));
      const { named, shapes } = conversions();
      takingNamed ??= taking(
        [...named.keys()],
        (from, other) => names(from, other) || (dictionary(from) && dictionary(other) && sees(from, other)),
      );
      takingShapes ??= taking([...shapes.keys()], (from, other) => overlaps(from, other));
      const [takeNamed, takeShapes] = [takingNamed(), takingShapes()];
      const add = (types: Set<ts.Type>) => {
        for (const to of [...types].flatMap(partsOf))
          if (!found.has(to) && (namedOnly || to.isIntersection() || !overlaps(to, owner))) found.add(to);
      };
      // An object can get a type in more than one step.
      for (const other of found) {
        for (const from of takeNamed(other)) add(named.get(from)!);
        if (!namedOnly && !dictionary(other)) for (const from of takeShapes(other)) add(shapes.get(from)!);
      }
      cache.set(owner, others);
    }
    for (const other of others) if ((namedOnly ? names : other === owner ? sees : seesGiven)(type, other)) return true;
    return false;
  }

  const shapes = new Map<string, ts.Type>();
  const shapeKeys = new Map<ts.Type, string>();
  const typeIds = new Map<ts.Type, number>();
  const shapeKey = (type: ts.Type, depth = 0): string => {
    let key = shapeKeys.get(type);
    if (key !== undefined) return key;
    if (!typeIds.has(type)) typeIds.set(type, typeIds.size);
    key = String(typeIds.get(type));
    const { symbol } = type;
    const isLiteral =
      !!(type.flags & ts.TypeFlags.Object) &&
      !!symbol &&
      !!(symbol.flags & ts.SymbolFlags.ObjectLiteral) &&
      !!symbol.valueDeclaration &&
      ts.isObjectLiteralExpression(symbol.valueDeclaration) &&
      !type.getCallSignatures().length &&
      !type.getConstructSignatures().length &&
      !checker.getIndexInfosOfType(type).length;
    if (isLiteral && depth < 9)
      key = JSON.stringify(
        type
          .getProperties()
          .map((p) => [p.name, p.flags & ts.SymbolFlags.Optional, shapeKey(checker.getTypeOfSymbol(p), depth + 1)])
          .toSorted(([a], [b]) => (a! < b! ? -1 : 1)),
      );
    shapeKeys.set(type, key);
    return key;
  };
  let converted: Set<ts.Type> | undefined;
  /**
   * One type for all the object literals with the same members, which TypeScript gives a type each. A table can have
   * thousands of them. A type that the code converts stays apart, because `maySame` looks for that very type.
   */
  const shapeOf = (type: ts.Type): ts.Type => {
    if (!converted) {
      const { named, shapes: given } = conversions();
      converted = new Set([named, given].flatMap((all) => [...all].flatMap(([from, to]) => [from, ...to])));
    }
    if (converted.has(type)) return type;
    const key = shapeKey(type);
    const shape = shapes.get(key);
    if (!shape) shapes.set(key, type);
    return shape ?? type;
  };

  const isContainer = (type: ts.Type) => checker.isArrayLikeType(type) || isCollection(type);
  /**
   * Whether an expression in a file apart can have the object as its value. For writes to fields that
   * an invariant reads, the field name alone is enough on an object of type `any`. For method replacements
   * and type errors the file must name the class or the types must show how the object can reach the store.
   */
  function holds(
    object: ts.Node,
    owner: ts.Type | undefined,
    cls: ts.ClassLikeDeclaration,
    namesField: boolean,
    given = typeOf(object),
    namedOnly = false,
  ): boolean {
    // Only discount a potential alias through a parameter outside the import group.
    // A parameter that explicitly names the class remains visible.
    if (apart && assumeNoExternalAliasing && ts.isIdentifier(object) && !classOf(given)) {
      const declared = resolveSymbol(object, checker)?.valueDeclaration;
      if (declared && ts.isParameter(declared)) return false;
    }
    // `Object.assign` can give the functions of an object literal to any class.
    const mixin =
      object.kind === ts.SyntaxKind.ThisKeyword &&
      (!known(given) || !!((given.getSymbol()?.flags ?? 0) & ts.SymbolFlags.ObjectLiteral));
    if (mixin) return namesField;
    const unclear = () => {
      if (!namesField) return false;
      const words = wordsOf(object.getSourceFile());
      const base = owner && classOf(owner);
      return (
        (!!owner?.symbol && words.has(owner.symbol.name)) ||
        [cls, ...(base ? [base] : []), ...subclasses()].some(
          (other) =>
            !!other.name && words.has(other.name.text) && (related(other, cls) || (base && related(other, base))),
        )
      );
    };
    const may = (type: ts.Type, of: ts.Type | undefined): boolean => {
      if (type.isUnionOrIntersection()) return type.types.some((t) => may(t, of));
      if (of?.isUnionOrIntersection()) return of.types.some((t) => may(type, t));
      if (!of || !known(of) || !known(type) || type.flags & anyObject || openMapped(type)) return unclear();
      if (!(type.flags & ts.TypeFlags.Object)) return false;
      const [a, b] = [classOf(type), classOf(of)];
      if (a && b) return related(a, b);
      if (isContainer(type) || isContainer(of)) return fits(type, of) && unclear();
      if (dictionary(type) || !(type.getProperties().length || type.getCallSignatures().length)) return unclear();
      const named = b ?? a;
      return fits(type, of) || (!!named && fitsClass(named, b ? type : of));
    };
    if (may(given, owner)) return true;
    // A call can give a method another receiver, but it cannot do that with a class constructor.
    // The base classes (including an unknown base) already count in `may`.
    if (namedOnly && object.kind === ts.SyntaxKind.ThisKeyword) {
      const scope = ts.findAncestor(object, (n) => ts.isFunctionLike(n) && !ts.isArrowFunction(n));
      if (scope && ts.isConstructorDeclaration(scope) && classOf(given) === scope.parent) return false;
    }
    // A cast elsewhere does not change the object of `const c = new C()`. An unknown constructor,
    // including one that can return a different object, still needs the full search.
    if (namedOnly && ts.isIdentifier(object)) {
      const d = resolveSymbol(object, checker)?.valueDeclaration;
      if (
        d &&
        ts.isVariableDeclaration(d) &&
        ts.isIdentifier(d.name) &&
        ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const
      ) {
        const value = d.initializer && unwrap(d.initializer);
        const made = value && ts.isNewExpression(value) && classesIn(value.expression, checker);
        if (made && made.length && made.every((c) => c !== 'other')) return made.some((c) => related(c, cls));
      }
    }
    // For a method name in an unrelated file, follow the actual types along a chain of casts.
    // Connecting every shape would let unrelated casts link any two classes in the project.
    if (namesField && owner && !isContainer(owner) && maySame(given, owner, namedOnly)) return true;
    return (
      ts.isExpression(object) &&
      wrapper(object) &&
      holds(object.expression, owner, cls, namesField, undefined, namedOnly)
    );
  }

  /** Whether a key can be the name. The type of a calculated one can list its names. */
  const named = (key: ts.Type, name: string) => {
    const type = constraint(key);
    return (type.isUnion() ? type.types : [type]).some((t) =>
      t.isStringLiteral() ? t.value === name : !(t.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.ESSymbolLike)),
    );
  };
  // A calculated key of a value of type `any` is assumed not to be the name of a field.
  const writes = (change: FieldChange, key: string) =>
    changes(change, key, checker) ||
    (change.key === undefined &&
      ts.isElementAccessExpression(change.node) &&
      known(typeOf(change.object)) &&
      named(typeAt(change.node.argumentExpression, checker), key));

  /** Whether a value may have a member. */
  function mayHave({ value, type }: Argument, key: string): boolean {
    if (value && ts.isObjectLiteralExpression(value))
      return value.properties.some((p) =>
        ts.isSpreadAssignment(p)
          ? mayHave(argument(p.expression), key)
          : (p.name && memberKey(p.name) ? memberKey(p.name) : key) === key,
      );
    const has = (given: ts.Type): boolean => {
      const t = constraint(given);
      if (t.isUnionOrIntersection()) return t.types.some(has);
      if (!known(t) || t.flags & anyObject || checker.getPropertyOfType(t, key)) return true;
      // Such as `{}`, `Object`, `Record<string, number>` and `Partial<T>`.
      const open = !!t.getStringIndexType() || !t.getProperties().length || t.getSymbol()?.name === 'Object';
      return !!(t.flags & ts.TypeFlags.Object) && open;
    };
    return has(type);
  }

  const argument = (value: ts.Expression): Argument => ({ value, type: typeAt(value, checker) });
  const spread = (list: ts.Expression): Argument[] => {
    if (ts.isArrayLiteralExpression(list)) return argumentsOf(list.elements);
    const type = typeOf(list);
    const types = checker.isTupleType(type) ? checker.getTypeArguments(type as ts.TypeReference) : undefined;
    // A list of unknown length can hold the object, the key and the value.
    return (types ?? Array<ts.Type>(3).fill(type.getNumberIndexType() ?? type)).map((t) => ({ type: t }));
  };
  const argumentsOf = (list: readonly ts.Expression[]) =>
    list.flatMap((node) => (ts.isSpreadElement(node) ? spread(node.expression) : [argument(node)]));
  /** The function of `Object` or `Reflect` that a call uses, also under another name, and what it gets. */
  function reflection(call: ts.CallExpression): Reflection | undefined {
    const { expression: callee } = call;
    if (isAccess(callee) && /^__define[GS]etter__$/.test(keyOf(callee) ?? ''))
      return { node: call, name: 'defineProperty', given: argumentsOf([callee.expression, ...call.arguments]) };
    const direct = reflected(call);
    if (direct) return { node: call, name: direct, given: argumentsOf(call.arguments) };
    const target = reflectedTarget(call, typeOf);
    if (!target) return;
    const { name, args, apply } = target;
    return { node: call, name, given: apply ? args.flatMap(spread) : argumentsOf(args) };
  }

  let stores: FieldChange[] | undefined;
  let calls: Reflection[] | undefined;
  const allChanges = () => (stores ??= searched.flatMap(fieldChanges).filter(({ node }) => !checkedMember(node)));
  /** The calls of `Object.assign`, `Reflect.set` and similar functions. */
  const reflections = () => {
    if (calls) return calls;
    const found: Reflection[] = [];
    const visit = (node: ts.Node): void => {
      const call = ts.isCallExpression(node) && !checkedMember(node) && reflection(node);
      if (call && storers.has(call.name)) found.push(call);
      ts.forEachChild(node, visit);
    };
    searched.forEach(visit);
    return (calls = found);
  };

  /** A place that can give the field of an object of the type another value. */
  function storeOf(
    { owner, key }: Read,
    cls: ts.ClassLikeDeclaration,
    ignored: (change: FieldChange) => boolean = () => false,
    // When tracking a freshly allocated field, require a connection to its owner for indirect keys.
    trackOwner = false,
  ): ts.Node | undefined {
    const possible = (type: ts.Type, explicit: boolean) => (explicit && !classOf(type)) || maySame(type, owner, true);
    const direct = allChanges().find(
      (change) =>
        writes(change, key) &&
        (!trackOwner || possible(typeOf(change.object), change.key === key)) &&
        !(owner && classOf(owner) && !ts.isClassLike(change.object) && literal(change.object)) &&
        // The name of the field is a stronger sign than a key of a `Record`, which mostly holds other names.
        (apart
          ? holds(change.object, owner, cls, change.key === key)
          : maySame(typeOf(change.object), owner) || (change.key === key && dictionary(typeOf(change.object)))) &&
        !ignored(change),
    );
    if (direct) return direct.node;
    return reflections().find(({ node, name, given: [object, ...rest] }) => {
      const target = name === 'set' && rest[2] ? rest[2] : object;
      if (!target) return false;
      const type = constraint(target.type);
      const namesField = () =>
        name === 'assign' || name === 'defineProperties'
          ? rest.some((value) => !!checker.getPropertyOfType(constraint(value.type), key))
          : !!rest[0]?.type.isStringLiteral();
      if (trackOwner && !possible(type, namesField())) return false;
      if (!(apart ? holds(target.value ?? node, owner, cls, namesField(), type) : maySame(type, owner))) return false;
      // This changes an object that the code makes there.
      if (target.value && ts.isObjectLiteralExpression(target.value)) return false;
      if (name === 'assign' || name === 'defineProperties') return rest.some((value) => mayHave(value, key));
      return !!rest[0] && named(rest[0].type, key);
    })?.node;
  }

  /** Whether a variable holds an array that the function makes itself and gives to no other code before it returns. */
  function fresh(node: ts.Expression) {
    const name = ts.isIdentifier(node) && bindingOf(node);
    const declaration = name && name.parent;
    if (!name || !declaration || !ts.isVariableDeclaration(declaration)) return false;
    const { initializer } = declaration;
    if (!initializer || !(ts.isArrayLiteralExpression(initializer) || ts.isNewExpression(initializer))) return false;
    const own = functionOf(name);
    const kept = (use: ts.Node): boolean => {
      if (ts.isIdentifier(use) && use !== name && use.text === name.text && bindingOf(use) === name) {
        const { parent } = use;
        const member = isAccess(parent) && parent.expression === use;
        // `return reversed ? dates.reverse() : dates`
        const value = ts.isConditionalExpression(parent) && parent.condition !== use ? parent : use;
        if (!member && !(ts.isReturnStatement(value.parent) && !!own && !ts.isSourceFile(own))) return false;
        if (functionOf(use) !== own) return false;
      }
      return !ts.forEachChild(use, (child) => !kept(child) || undefined);
    };
    return !!own && kept(own);
  }

  let elements: { object: ts.Expression; node: ts.Node }[] | undefined;
  /** A place that changes an array, a `Map` or a `Set` of the type. Any code can hold the one in a field. */
  function changeIn(container: ts.Type, reads: Read[], cls: ts.ClassDeclaration) {
    if (!elements) {
      const found: { object: ts.Expression; node: ts.Node }[] = [];
      const visit = (node: ts.Node): void => {
        ts.forEachChild(node, visit);
        if (!isAccess(node)) return;
        // `Array.prototype.push.call(xs, 1)` and `xs.push.bind(xs)`
        const [self] = ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent.arguments : [];
        if (self && !ts.isArrayLiteralExpression(self) && ['call', 'apply', 'bind'].includes(keyOf(node) ?? '')) {
          const name = declaredName(typeOf(node.expression), () => true);
          if (name && mutators.has(name) && !checkedMember(node) && !fresh(self)) found.push({ object: self, node });
        }
        let use: ts.Node = node;
        while (wrapper(use.parent)) use = use.parent;
        const { parent } = use;
        const call = ts.isCallExpression(parent) && parent.expression === use;
        const key = keyOf(node);
        const changesIt = call ? !!key && mutators.has(key) : key === 'length' || key === undefined;
        const index = ts.isElementAccessExpression(node) && typeAt(node.argumentExpression, checker);
        // The key of an object, not the index of an array.
        if (index && index.flags & ts.TypeFlags.StringLike) return;
        if (changesIt && (call || changed(node)) && !checkedMember(node) && !fresh(node.expression))
          found.push({ object: node.expression, node });
      };
      searched.forEach(visit);
      elements = found;
    }
    return elements.find(({ object }) => {
      if (!apart) return maySame(typeOf(object), container);
      // The array of the field, or one of its type if the file names the class.
      if (holds(object, container, cls, true)) return true;
      let field = object;
      while (wrapper(field)) field = field.expression;
      const from = isAccess(field) ? field : undefined;
      return !!from && reads.some(({ owner, key }) => key === keyOf(from) && holds(from.expression, owner, cls, true));
    })?.node;
  }

  /** The fields and containers that the invariants of a class read, also through getters and functions. */
  function readsOf(cls: ts.ClassDeclaration) {
    const reads: Read[] = [];
    const containers: ts.Type[] = [];
    const seen = new Set<ts.Node>();
    const add = (given: ts.Type | undefined, key: string): ts.Type | undefined => {
      const owner = given && known(given) ? checker.getNonNullableType(given) : undefined;
      reads.push({ owner, key });
      const member = owner && checker.getPropertyOfType(checker.getApparentType(owner), key);
      member?.declarations?.forEach(run);
      if (!member) return;
      const type = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(member, cls));
      const element = type.getNumberIndexType();
      if (known(type) && !(type.flags & ts.TypeFlags.StringLike) && (element || isCollection(type))) {
        containers.push(type);
        // A clause such as `boundedSequence(this.items, n)` reads the fields of the elements.
        if (element && known(element) && element.flags & ts.TypeFlags.Object)
          for (const p of element.getProperties()) reads.push({ owner: element, key: p.name });
      }
      return type;
    };
    /** Reads the body of a getter, a method or a function. */
    function run(declaration: ts.Node) {
      const fn = ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
      if (!fn || seen.has(fn) || !ts.isFunctionLike(fn) || !('body' in fn) || !fn.body) return;
      seen.add(fn);
      const visit = (node: ts.Node): void => {
        if (isAccess(node)) {
          const key = keyOf(node);
          if (key !== undefined) add(typeOf(node.expression), key);
        }
        if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
          const key = memberKey((node.propertyName ?? node.name) as ts.PropertyName);
          if (key !== undefined) add(typeOf(node.parent), key);
        }
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression))
          resolveSymbol(node.expression, checker)?.declarations?.forEach(run);
        ts.forEachChild(node, visit);
      };
      visit(fn.body);
    }
    const self = typeAt(cls, checker);
    /** The type of an expression in a clause, which is text of its own. */
    const read = (node: ts.Node): ts.Type | undefined => {
      if (node.kind === ts.SyntaxKind.ThisKeyword) return self;
      if (wrapper(node)) return read(node.expression);
      if (isAccess(node)) {
        const owner = read(node.expression);
        const key = keyOf(node);
        if (key !== undefined) return add(owner, key);
        read((node as ts.ElementAccessExpression).argumentExpression);
        return owner?.getNumberIndexType();
      }
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const { text } = node.expression;
        const symbol = checker
          .getSymbolsInScope(cls, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
          .find((s) => s.name === text);
        const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        target?.declarations?.forEach(run);
      }
      ts.forEachChild(node, (child) => void read(child));
      return undefined;
    };
    // Inferred invariants appear only in the JavaScript projection.
    const rewritten = generated.get(resolve(cls.getSourceFile().fileName) + '.js');
    if (cls.name) for (const key of rewritten?.fixedViews.get(cls.name.text) ?? []) add(self, key);
    for (const { comment } of classInvariants(cls))
      read(
        ts.createSourceFile(
          'invariant.ts',
          `(${ts.getTextOfJSDocComment(comment) ?? ''})`,
          ts.ScriptTarget.Latest,
          true,
        ),
      );
    return { reads, containers };
  }

  /**
   * Whether a store gives a new object of a class its first value. An object gets into the reach of an invariant only
   * through a store in another field that it reads.
   */
  function initial({ node }: FieldChange, cls: ts.ClassDeclaration) {
    const own = ts.findAncestor(node, ts.isClassLike);
    const derived = own?.heritageClauses?.some(({ token }) => token === ts.SyntaxKind.ExtendsKeyword);
    if (!own || derived || related(own, cls)) return false;
    if (ts.isPropertyDeclaration(node) || ts.isParameter(node)) return true;
    const maker = functionOf(node);
    if (!maker || !ts.isConstructorDeclaration(maker) || maker.parent !== own) return false;
    if (!isAccess(node) || node.expression.kind !== ts.SyntaxKind.ThisKeyword) return false;
    // No other code gets the object before the constructor ends.
    const keeps = (part: ts.Node): boolean =>
      part.kind === ts.SyntaxKind.ThisKeyword
        ? isAccess(part.parent) &&
          !(ts.isCallExpression(part.parent.parent) && part.parent.parent.expression === part.parent)
        : !ts.forEachChild(part, (child) => !keeps(child) || undefined);
    return own.members.every((m) => (m === maker || ts.isPropertyDeclaration(m) ? keeps(m) : true));
  }

  const typeNodeOf = (d: ts.Declaration) => (d as ts.VariableDeclaration).type ?? commentType(d);
  /** The numeric type that a declaration names directly. */
  const numericType = (d: ts.Declaration | undefined) => d && numericAnnotationName(typeNodeOf(d), checker);

  // By the type of the object too: a store in one subclass breaks a field of the base class, but not one of another subclass.
  const wrong: Read[] = [];
  const assumed: Read[] = [];
  /**
   * Whether a value is certainly one of a numeric type. TypeScript only knows that it is a number. The type of a
   * parameter is an assumption about each call. The one of another field holds only if no store can break it.
   */
  function valueFits(given: ts.Expression, type: string): boolean {
    let value = given;
    while (wrapper(value)) value = value.expression;
    if (ts.isConditionalExpression(value)) return valueFits(value.whenTrue, type) && valueFits(value.whenFalse, type);
    if (ts.isBinaryExpression(value) && ['||', '??'].includes(value.operatorToken.getText()))
      return valueFits(value.left, type) && valueFits(value.right, type);
    const constant = constantFits(value, type);
    if (constant !== undefined) return constant;
    if (ts.isCallExpression(value)) {
      const callee = checker.getResolvedSignature(value)?.declaration;
      if (!callee || ts.isJSDocSignature(callee) || !hasContractTag(callee)) return false;
      const name = numericAnnotationName(callee.type ?? commentReturnType(callee), checker);
      return !!name && typeFits(name, type);
    }
    if (isAccess(value) && keyOf(value) === 'length' && checker.isArrayType(typeOf(value.expression)))
      return typeFits('uint32', type);
    const symbol = isAccess(value)
      ? checker.getPropertyOfType(typeOf(value.expression), keyOf(value) ?? '')
      : ts.isIdentifier(value) && resolveSymbol(value, checker);
    const declaration = symbol && asDeclared(symbol, checker) && symbol.valueDeclaration;
    if (!declaration) return false;
    if (ts.isVariableDeclaration(declaration))
      return (
        !!(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) &&
        !!declaration.initializer &&
        ts.isIdentifier(declaration.name) &&
        valueFits(declaration.initializer, type)
      );
    const own = numericType(declaration);
    if (!own || !typeFits(own, type)) return false;
    if (ts.isParameter(declaration))
      return !changedParameter(declaration) && (!declaration.initializer || valueFits(declaration.initializer, type));
    // Nothing looks for the values of an interface, and no check covers the result of a getter here.
    const cls = ts.findAncestor(declaration, ts.isClassLike);
    if (!isAccess(value) || ts.isAccessor(declaration) || !cls) return false;
    // Fields that get their values only from each other are fine. One wrong field ends what was assumed about others.
    const read = { owner: typeOf(value.expression), key: keyOf(value)! };
    const same = ({ owner, key }: Read) => owner === read.owner && key === read.key;
    if (wrong.some(same)) return false;
    if (assumed.some(same)) return true;
    assumed.push(read);
    if (!rangeStore(read, cls, own) && !elsewhere?.rangeStore(read, cls, own)) return true;
    wrong.push(read);
    assumed.length = 0;
    return false;
  }
  /** A store that can give a field a value outside its numeric type. */
  const rangeStore = (
    read: Read,
    cls: ts.ClassLikeDeclaration,
    type: string | undefined,
    ignored: (change: FieldChange) => boolean = () => false,
  ) =>
    storeOf(read, cls, (change) => {
      const { node } = change;
      if (ignored(change)) return true;
      // The types that code outside the classes with contracts gives its values have no check.
      if (apart || !contractClass(topLevel(node))) return false;
      // Without a type of its own, the field has no range.
      if (!type || (ts.isPropertyDeclaration(node) && !node.initializer)) return true;
      if (calculates(node)) return false;
      const value = placeValue(change);
      return !!value && valueFits(value, type);
    });

  const isInstance = (type: ts.Type, cls: ts.ClassLikeDeclaration) => {
    const of = classOf(type);
    return !!of && related(of, cls) && !type.getConstructSignatures().length;
  };
  const asInstance = new Map<ts.ClassLikeDeclaration, boolean>();
  /** Whether code gives the class itself, not an instance, the type of an instance or none, as in `const o: any = Grid`. */
  function usedAsInstance(cls: ts.ClassLikeDeclaration): boolean {
    const hides = (type: ts.Type | undefined) => !!type && (!known(type) || isInstance(type, cls));
    const visit = (node: ts.Node): boolean => {
      if ((ts.isIdentifier(node) && ts.isExpression(node)) || node.kind === ts.SyntaxKind.ThisKeyword) {
        let use = node as ts.Expression;
        const type = typeOf(use);
        const of = type.getConstructSignatures().length ? classOf(type) : undefined;
        if (of && related(of, cls))
          for (; ; use = use.parent as ts.Expression) {
            if (hides(typeOf(use)) || hides(checker.getContextualType(use))) return true;
            if (!wrapper(use.parent)) break;
          }
      }
      return !!ts.forEachChild(node, (child) => visit(child) || undefined);
    };
    if (!asInstance.has(cls)) asInstance.set(cls, searched.some(visit));
    return asInstance.get(cls)!;
  }

  type Broken = { node: ts.Node; key?: string } | undefined;
  const broken = new Map<ts.ClassDeclaration, Broken>();
  return {
    /**
     * Whether an expression in a file apart can have an object of a class as its value. Without a class, it is any object
     * that the code does not write there.
     */
    holds: (object: FieldChange['object'], cls?: ts.ClassDeclaration) =>
      !(!ts.isClassLike(object) && literal(object)) &&
      (!cls || holds(object, typeAt(cls, checker), cls, true, undefined, true)),
    rangeStore,
    /** A store that can give a static member of a class another value. */
    staticStore(cls: ts.ClassDeclaration, key: string) {
      const owner = checker.getTypeOfSymbolAtLocation(typeAt(cls, checker).symbol, cls);
      return storeOf({ owner, key }, cls, ({ node, object }) => {
        // `staticChange` finds the static members that a subclass declares.
        if (ts.isPropertyDeclaration(node) || ts.isParameter(node)) return true;
        // An instance can have a field of the same name.
        return isInstance(typeOf(object), cls) && !usedAsInstance(cls);
      });
    },
    replacementOf: (read: Read, cls: ts.ClassDeclaration, ignored: (change: FieldChange) => boolean) =>
      storeOf(read, cls, ignored, true),
    maySame,
    shapeOf,
    /** A store in code that is not checked and that can break the numeric type of a field. */
    storeFrom(cls: ts.ClassDeclaration, owner: ts.Type, key: string, ignored: (change: FieldChange) => boolean) {
      const [type] = (owner.getProperty(key)?.declarations ?? []).flatMap((d) => numericClaim(typeNodeOf(d)) ?? []);
      return rangeStore({ owner, key }, cls, type, ignored);
    },
    /** A place that can break an invariant of the class, and the field that it changes. */
    breaks(cls: ts.ClassDeclaration): Broken {
      if (!broken.has(cls)) broken.set(cls, this.find(cls));
      return broken.get(cls);
    },
    find(cls: ts.ClassDeclaration): Broken {
      const { reads, containers } = readsOf(cls);
      for (const read of reads) {
        const node = storeOf(read, cls, (change) => initial(change, cls));
        if (node) return { node, key: read.key };
      }
      for (const container of containers) {
        const node = changeIn(container, reads, cls);
        if (node) return { node };
      }
    },
  };
}

const isCollection = (type: ts.Type) => ['Map', 'Set'].includes(type.getSymbol()?.name ?? '');

/** Stop the store search before a V8 Map reaches 2^24 entries or the heap runs out. */
export function checkStoreSpace(
  sizes: ReturnType<ts.Program['getRelationCacheSizes']>,
  heap?: { heap_size_limit: number; used_heap_size: number },
) {
  for (const [name, size] of Object.entries(sizes))
    if (size >= 16_000_000)
      throw new Error(`Stopped checking stores because the TypeScript ${name} cache reached ${size} entries`);
  if (heap && heap.heap_size_limit - heap.used_heap_size < Math.min(256 * 1024 ** 2, heap.heap_size_limit / 20))
    throw new Error('Stopped checking stores because the Node.js heap is nearly full');
}
