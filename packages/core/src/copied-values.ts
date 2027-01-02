import ts from 'typescript';
import { typeAt } from './class-types.js';
import { checksOf } from './checked-values.js';
import { modifies, placesOf, placeValue } from './field-types.js';
import { platformFile } from './library.js';
import { isAccess, isPattern, literalKey, memberKey, reflected, storing, unwrap, wrapper } from './module-writes.js';
import { derivedClasses, mayDerive } from './patches.js';
import { bindingOf, namesOf } from './scopes.js';
import { element, lostMembers, undefinedMembers } from './undone-checks.js';

// Where a value comes from: through variables, parameters, patterns, arrays, spreads and the results of calls.

/** An expression that gives a place its value, or a member of it. The elements of an array and of a Map have no name. */
export interface Given {
  value: ts.Expression;
  /** The members that the place gets from the value, as `['a', 'b']` for `x` in `({ a: { b: x } } = value)`. */
  from: readonly string[];
}
/**
 * Why a value that TypeScript did not compare with its place, or what a path of members reads from it, can have another type.
 * With `isDefined`, other code replaces `undefined`.
 */
type Why = (path: readonly string[], isDefined: boolean) => string | undefined;
/** A value that code gives a variable, or the member `at` of the object in it. */
type Flow = Given & {
  at: readonly string[];
  /** The place of an argument in the list of a rest parameter, if it is known. */
  index?: number | undefined;
  /** Whether the code copies only the members of the value, as `Object.assign` does. */
  members?: boolean;
  /** Whether the value is only a key of a Map, which `get` and `values` never return. */
  isKey?: boolean;
  why?: Why | undefined;
};
/** A value that code puts in an object, without a key for an element or a calculated name. */
type MemberStore = Given & {
  object: ts.Expression | ts.ClassLikeDeclaration;
  key: string | undefined;
  /** Whether the code copies all members of the value, as `Object.assign` does. */
  copies?: boolean;
};
/** Why a field, or what a path of members reads from the object in it, can have a value of another type. */
type WrongField = (field: ts.Symbol, path: readonly string[]) => string | undefined;

/** The methods that put an argument in an array, a Map or a Set, and the place of the first such argument. */
const adding = new Map([
  ['push', 0],
  ['unshift', 0],
  ['fill', 0],
  ['splice', 2],
  ['set', 0],
  ['add', 0],
]);

/** The values that an assignment, a pattern or the head of a loop gives a place. */
export function givenTo(place: ts.Node, from: readonly string[] = []): Given[] {
  const { parent } = place;
  if (wrapper(parent) || ts.isSpreadElement(parent) || ts.isArrayLiteralExpression(parent))
    return givenTo(parent, from);
  if (modifies(parent) && parent.left === place) {
    const operator = parent.operatorToken.getText();
    const own = storing.has(operator) || operator === '+=' ? [{ value: parent.right, from }] : [];
    // In `[x = 1] = xs`, the right side is only a default.
    return isPattern(parent) ? [...own, ...givenTo(parent, from)] : own;
  }
  if (ts.isForOfStatement(parent) && parent.initializer === place) return [{ value: parent.expression, from }];
  if (ts.isPropertyAssignment(parent) && parent.initializer === place)
    return givenTo(parent.parent, [memberKey(parent.name) ?? [], from].flat(2));
  if (ts.isShorthandPropertyAssignment(parent) && parent.name === place) {
    const { objectAssignmentInitializer: value } = parent;
    return [...(value ? [{ value, from }] : []), ...givenTo(parent.parent, [parent.name.text, ...from])];
  }
  return ts.isSpreadAssignment(parent) ? givenTo(parent.parent, from) : [];
}

const collection = /^(Weak)?(Map|Set)$/;

/** The name of a method of a Map, if a declaration of the platform is one. */
function methodOfMap(declared: ts.Node | undefined) {
  if (!declared || !ts.isMethodSignature(declared) || !platformFile(declared.getSourceFile())) return;
  const { parent } = declared;
  // A ReadonlyMap is often an object of the program itself, which can return a key as a value.
  return ts.isInterfaceDeclaration(parent) && /^(Weak)?Map$/.test(parent.name.text)
    ? declared.name.getText()
    : undefined;
}

/**
 * The variable at the start of an expression such as `q.a[0].b`, or the field with a Map or a Set, with the names of the
 * members after it.
 */
function rootOf(value: ts.Expression, checker: ts.TypeChecker) {
  const at: string[] = [];
  let node = unwrap(value);
  for (; isAccess(node); node = unwrap(node.expression)) {
    const field = ts.isPropertyAccessExpression(node) && checker.getSymbolAtLocation(node.name)?.valueDeclaration;
    if (field && collection.test(typeAt(node, checker).symbol?.name)) return { d: field, at };
    if (ts.isPropertyAccessExpression(node)) at.unshift(node.name.text);
    else if (ts.isStringLiteralLike(node.argumentExpression)) at.unshift(node.argumentExpression.text);
  }
  const d = ts.isIdentifier(node) ? declarationOf(node, checker) : undefined;
  return d && (ts.isVariableDeclaration(d) || ts.isParameter(d) || ts.isBindingElement(d)) ? { d, at } : undefined;
}

function declarationOf(name: ts.Identifier, checker: ts.TypeChecker) {
  const symbol = ts.isShorthandPropertyAssignment(name.parent)
    ? checker.getShorthandAssignmentValueSymbol(name.parent)
    : checker.getSymbolAtLocation(name);
  const found = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return found?.valueDeclaration;
}

/** Whether a declared type contains a type parameter, so that a value of it comes from another value. */
function isGeneric(type: ts.Node | undefined, checker: ts.TypeChecker): boolean {
  if (!type) return true;
  if ([ts.SyntaxKind.AnyKeyword, ts.SyntaxKind.UnknownKeyword, ts.SyntaxKind.ThisType].includes(type.kind)) return true;
  if (ts.isTypeReferenceNode(type) && typeAt(type, checker).flags & ts.TypeFlags.TypeParameter) return true;
  return !!ts.forEachChild(type, (child) => ts.isTypeNode(child) && isGeneric(child, checker));
}

type Code = ts.FunctionLikeDeclaration & { body: ts.Node };
const hasBody = (node: ts.Node | undefined): node is Code =>
  !!node && ts.isFunctionLike(node) && 'body' in node && !!node.body;

/** The values that a function returns. */
function returnsOf({ body }: Code): ts.Expression[] {
  if (!ts.isBlock(body)) return [body as ts.Expression];
  const found: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isReturnStatement(node) || ts.isYieldExpression(node)) && node.expression) found.push(node.expression);
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

const receiverOf = (node: ts.CallExpression | ts.NewExpression) => {
  const callee = unwrap(node.expression);
  return isAccess(callee) ? [callee.expression] : [];
};

const spreadOf = (arg: ts.Expression) => (ts.isSpreadElement(arg) ? arg.expression : arg);

const declaredInPlatform = (symbol: ts.Symbol) => !!symbol.declarations?.some((d) => platformFile(d.getSourceFile()));

/** Finds out why a value can be a copy of one in a field that some code gives a value of another type. */
export function copiedValues(
  files: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  /** The place of a node for a message, as in `in line 3 of a.ts`. */
  placeOf: (node: ts.Node) => string,
  /** The problem of what a path of members reads from a value of a type that code gives a place of another type. */
  mismatchAt: (type: ts.Type, target: ts.Type, path: readonly string[]) => { message: string } | undefined,
  /** Whether an object of one type may be one of the other. */
  maySame: (type: ts.Type, other: ts.Type) => boolean = () => false,
  /** One type for all the object literals with the same members. */
  shapeOf: (type: ts.Type) => ts.Type = (type) => type,
) {
  const flows = new Map<ts.Declaration, Flow[]>();
  let count = 0;
  const seen = new Set<string>();
  const ids = new Map<ts.Node, number>();
  const idOf = (node: ts.Node) => ids.get(node) ?? (ids.set(node, ids.size), ids.size - 1);
  const add = (
    to: ts.Declaration | undefined,
    given: Given,
    at: readonly string[] = [],
    more: Pick<Flow, 'index' | 'members' | 'isKey' | 'why'> = {},
  ) => {
    const id = to && [idOf(to), idOf(given.value), given.from, '', at, '', more.index].join();
    if (!to || !id || seen.has(id)) return;
    seen.add(id);
    const list = flows.get(to) ?? [];
    list.push({ ...given, at, ...more });
    flows.set(to, list);
    count++;
  };
  const overrides = new Map<string, Code[]>();
  for (const cls of files.flatMap(derivedClasses))
    for (const m of cls.members) {
      const name = hasBody(m) && m.name && memberKey(m.name as ts.PropertyName);
      if (name) overrides.set(name, [...(overrides.get(name) ?? []), m as Code]);
    }
  /** Whether the program has an object that can stand for a Map with its own methods, which can return a key as a value. */
  let hasOwnMap = false;
  const isOwnMap = (node: ts.Node) => {
    if (!ts.isClassLike(node) && !ts.isObjectLiteralExpression(node)) return false;
    const members = checker.getPropertiesOfType(typeAt(node, checker));
    return (
      // TypeScript asks for this member in each object of type Map or WeakMap.
      members.some(({ name }) => name.startsWith('__@toStringTag')) &&
      members.some((member) => ['get', 'set', 'values'].includes(member.name) && !declaredInPlatform(member))
    );
  };
  /** The Map that a call of `get` or `values` reads, if it gives no key. */
  // ponytail: the keys still count if the map has a second name, as in `const m = this.rows`.
  const readMap = (node: ts.Node) => {
    if (hasOwnMap || !ts.isCallExpression(node)) return;
    const [map] = receiverOf(node);
    if (!map || !['get', 'values'].includes(methodOfMap(calledBy(node).library) ?? '')) return;
    const type = checker.getNonNullableType(typeAt(map, checker));
    // A union and a subclass have no type arguments of a Map.
    if (!/^(Weak)?Map$/.test(type.symbol?.name) || !declaredInPlatform(type.symbol)) return;
    const value = checker.getTypeArguments(type as ts.TypeReference)[1];
    // For a value of an open type, the map and the key show that its type is not known.
    const open = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter;
    return value && !(value.flags & open) ? unwrap(map) : undefined;
  };
  const isAny = (node: ts.Node) => !!(typeAt(node, checker).flags & ts.TypeFlags.Any);
  /** A method and the ones of subclasses that replace it. */
  const withOverrides = (method: Code, name: string) => {
    const cls = method.parent;
    if (!ts.isClassLike(cls)) return [method];
    const others = (overrides.get(name) ?? []).filter(
      ({ parent }) => ts.isClassLike(parent) && parent !== cls && mayDerive(parent, cls, checker),
    );
    return [method, ...others];
  };
  // Resolve receivers together with argument flows below. Looking one up here can ask for
  // the same method again, as in r = r.next() or r = wrap(r.next).
  type Member = { declaration: ts.Declaration; name: string };
  const receivers = new Map<ts.Expression, { name: string | undefined; members: Map<string, Member> }>();
  /**
   * The methods that a call through the type `any`, or through a cast, can run: those of the objects that the code gives the
   * receiver. A calculated name can select any compatible method on that object.
   */
  const hiddenMethods = (access: ts.Expression, visited: Set<ts.Node>): Code[] => {
    if (!isAccess(access)) return [];
    const name = ts.isPropertyAccessExpression(access) ? access.name.text : constantKey(access.argumentExpression);
    if (!isAny(access.expression) && unwrap(access.expression) === access.expression) return [];
    const receiver = receivers.get(access.expression) ?? { name, members: new Map<string, Member>() };
    receivers.set(access.expression, receiver);
    return [...receiver.members.values()].flatMap(({ declaration, name }) => {
      if (hasBody(declaration)) return withOverrides(declaration, name);
      const value = (declaration as { initializer?: ts.Expression }).initializer;
      return value ? traceFunctions(value, visited) : [];
    });
  };
  const constantKey = (key: ts.Expression) => {
    const type = typeAt(key, checker);
    return type.isStringLiteral() ? type.value : literalKey(key);
  };

  // Cache only complete searches. A recursive step in a cycle can see a partial result.
  const functions = new Map<ts.Expression, Code[]>();
  let knownCount = 0;
  /** The functions that an expression can hold, until a call supplies another argument or member. */
  const functionsOf = (given: ts.Expression): Code[] => {
    if (knownCount !== count) {
      functions.clear();
      knownCount = count;
    }
    const known = functions.get(given);
    if (known) return known;
    const found = traceFunctions(given, new Set());
    functions.set(given, found);
    return found;
  };
  const traceFunctions = (given: ts.Expression, visited: Set<ts.Node>): Code[] => {
    const node = unwrap(given);
    if (visited.has(node)) return [];
    visited.add(node);
    if (hasBody(node)) return [node];
    const name = ts.isIdentifier(node) ? node : ts.isPropertyAccessExpression(node) ? node.name : undefined;
    const d = name && ts.isIdentifier(name) ? declarationOf(name, checker) : undefined;
    const hidden = d && hasBody(d) ? [] : hiddenMethods(node, visited);
    if (!d) return hidden;
    if (ts.isClassLike(d))
      return d.members.filter(
        (m): m is Code & ts.ConstructorDeclaration => ts.isConstructorDeclaration(m) && hasBody(m),
      );
    const own = (d as { initializer?: ts.Expression }).initializer;
    const inner = [...(own ? [own] : []), ...(flows.get(d) ?? []).map(({ value }) => value)];
    const written = checker.getSymbolAtLocation(name!)?.declarations?.filter(hasBody) ?? (hasBody(d) ? [d] : []);
    return [
      ...hidden,
      ...(hasBody(d) ? withOverrides(d, name!.text) : []),
      ...written,
      ...inner.flatMap((value) => traceFunctions(value, visited)),
    ];
  };
  const declarations = new Map<ts.Node, ts.SignatureDeclaration | ts.JSDocSignature | undefined>();
  /** The functions that a call runs, or its declaration if it is one of the platform. */
  const calledBy = (node: ts.CallExpression | ts.NewExpression) => {
    const declared = declarations.has(node) ? declarations.get(node) : checker.getResolvedSignature(node)?.declaration;
    declarations.set(node, declared);
    const library = declared && platformFile(declared.getSourceFile()) ? declared : undefined;
    const own = hasBody(declared) ? [declared] : [];
    return { declared, library, code: library ? [] : [...new Set([...own, ...functionsOf(node.expression)])] };
  };

  const typeOfParameter = (p: ts.ParameterDeclaration) => {
    const type = typeAt(p, checker);
    return p.dotDotDotToken ? (type.getNumberIndexType() ?? type) : type;
  };
  // The same array element can be reached through many nested literals. The answer also
  // depends on which parameter, member and default the argument reaches.
  type Comparison = {
    target: ts.Type;
    path: readonly string[];
    isDefined: boolean;
    result: { message: string } | undefined;
  };
  const comparisons = new Map<ts.Expression, Comparison[]>();
  let comparisonCount = 0;
  let complete = false;
  const compareOrigins = (value: ts.Expression, target: ts.Type, path: readonly string[], isDefined: boolean) => {
    const prior = comparisons.get(value) ?? [];
    const same = prior.find(
      (entry) =>
        entry.target === target &&
        entry.isDefined === isDefined &&
        entry.path.length === path.length &&
        entry.path.every((name, i) => name === path[i]),
    );
    if (same) return same.result;
    // On a recursive read, keep the enclosing literal's type mismatch until its
    // members prove that it fits. A cycle alone cannot establish that.
    const entry: Comparison = {
      target,
      path,
      isDefined,
      result: { message: 'Cannot establish the type of a recursive argument' },
    };
    prior.push(entry);
    comparisons.set(value, prior);
    let result;
    for (const origin of findOrigins(value)) {
      if (origin === value || isAny(origin)) continue;
      result = misfit(origin, target, path, isDefined);
      if (result) break;
    }
    entry.result = result;
    if (!complete || comparisonCount >= 50_000 || prior.length > 32) {
      prior.splice(prior.indexOf(entry), 1);
      if (!prior.length) comparisons.delete(value);
    } else comparisonCount++;
    return entry.result;
  };
  /** The same as `mismatchAt` for the type of a value, member by member for an object or an array that is written there. */
  const misfit = (
    value: ts.Expression,
    target: ts.Type,
    path: readonly string[],
    isDefined: boolean,
  ): { message: string } | undefined => {
    if (ts.isParenthesizedExpression(value)) return misfit(value.expression, target, path, isDefined);
    if (ts.isConditionalExpression(value))
      return misfit(value.whenTrue, target, path, isDefined) ?? misfit(value.whenFalse, target, path, isDefined);
    const given = typeAt(value, checker);
    // The code can show what a value of type `any` is.
    if (given.flags & ts.TypeFlags.Any) return compareOrigins(value, target, path, isDefined);
    // A default replaces only undefined. In particular, null still reaches the store.
    const found =
      isDefined && !path.length
        ? partsOf(given)
            .filter((part) => !(part.flags & ts.TypeFlags.Undefined))
            .map((part) => mismatchAt(part, target, path))
            .find(Boolean)
        : mismatchAt(given, target, path);
    if (!found) return;
    // The type of a new object is wider than its value: `{ mode: string }` for `{ mode: 'on' }`.
    if (ts.isArrayLiteralExpression(value) && !value.elements.some(ts.isSpreadElement)) {
      const lists = partsOf(target).flatMap((part) => part.getNumberIndexType() ?? []);
      if (lists.some((item) => !value.elements.some((one) => misfit(one, item, path, false)))) return;
    }
    if (ts.isObjectLiteralExpression(value) && value.properties.every(ts.isPropertyAssignment)) {
      const [name, ...rest] = path;
      const fits = partsOf(target).some((part) => {
        if (!(part.flags & ts.TypeFlags.Object)) return false;
        return checker.getPropertiesOfType(part).every((member) => {
          if (name !== undefined && member.name !== name) return true;
          const own = value.properties.findLast((p) => p.name && memberKey(p.name) === member.name);
          if (!own) return !!(member.flags & ts.SymbolFlags.Optional);
          const wanted = checker.getTypeOfSymbol(member);
          return !misfit((own as ts.PropertyAssignment).initializer, wanted, rest, false);
        });
      });
      if (fits) return;
    }
    return found;
  };
  const wrongResults = new Map<ts.Node, string>();
  /** Compares an argument that TypeScript did not compare with the type of its parameter. */
  const unchecked = (
    call: ts.Node,
    p: ts.ParameterDeclaration,
    value: ts.Expression | undefined,
    isList = false,
    position?: number,
  ) => {
    const declared = p.type ?? ts.getJSDocType(p);
    if (!declared || hasTypeParameter(declared)) return;
    const says = (message: string) =>
      `The call ${placeOf(call)} gives the parameter ${p.name.getText()} a value of another type: ${message}`;
    const target = typeOfParameter(p);
    const why: Why = (path, isDefined) => {
      const replaced = isDefined || !!p.initializer || checker.isOptionalParameter(p);
      if (!value) {
        const missing = replaced || path.length ? undefined : mismatchAt(checker.getUndefinedType(), target, path);
        return missing && says(missing.message);
      }
      if (!isList) {
        const found = misfit(value, target, path, replaced);
        return found && says(found.message);
      }
      // A fixed tuple slot supplies only its own type. An ordinary array or a rest
      // parameter can supply any element of the list.
      const list = typeAt(value, checker);
      const slot =
        position !== undefined && checker.isTupleType(list) && checker.getPropertyOfType(list, String(position));
      const item = slot ? checker.getTypeOfSymbol(slot) : list.getNumberIndexType();
      const found = item && mismatchAt(item, target, path);
      return found && says(found.message);
    };
    // The function itself has no wrong value, but what it returns.
    const message = value && ts.isFunctionLike(unwrap(value)) ? why([], false) : undefined;
    if (message) wrongResults.set(unwrap(value!), message);
    return why;
  };
  const hasTypeParameter = (node: ts.Node): boolean =>
    (ts.isTypeReferenceNode(node) && !!(typeAt(node, checker).flags & ts.TypeFlags.TypeParameter)) ||
    !!ts.forEachChild(node, hasTypeParameter);
  /** The function, the arguments and the list of arguments of a call such as `f.call(o, 1)` and `Reflect.apply(f, o, xs)`. */
  const appliedBy = (node: ts.CallExpression | ts.NewExpression) => {
    const callee = unwrap(node.expression);
    if (!ts.isCallExpression(node)) return;
    if (
      ts.isCallExpression(callee) &&
      ts.isPropertyAccessExpression(callee.expression) &&
      callee.expression.name.text === 'bind'
    ) {
      const code = functionsOf(callee.expression.expression);
      if (code.length)
        return { code, args: written([...callee.arguments.slice(1), ...node.arguments]), isUnchecked: true };
    }
    if (!ts.isPropertyAccessExpression(callee)) return;
    const name = callee.name.text;
    const isReflect = name === 'apply' && callee.expression.getText() === 'Reflect';
    if (!isReflect && name !== 'call' && name !== 'apply') return;
    const fn = isReflect ? node.arguments[0] : callee.expression;
    const code = fn ? functionsOf(fn) : [];
    if (!code.length) return;
    const list = name === 'apply' ? node.arguments[isReflect ? 2 : 1] : undefined;
    const args = name === 'call' ? written(node.arguments.slice(1)) : list ? inList(list) : [];
    return { code, args, isUnchecked: isReflect || isAny(callee) };
  };
  /** The values of a list of arguments. A value in a list that is not written there keeps the list. */
  const inList = (list: ts.Expression): { value: ts.Expression; isList?: boolean }[] => {
    const node = unwrap(list);
    return ts.isArrayLiteralExpression(node) ? written(node.elements) : [{ value: list, isList: true }];
  };
  const written = (values: readonly ts.Expression[]) =>
    values.flatMap((value) => (ts.isSpreadElement(value) ? inList(value.expression) : [{ value }]));

  const calls: (ts.CallExpression | ts.NewExpression)[] = [];
  const collect = (node: ts.Node): void => {
    ts.forEachChild(node, collect);
    if (ts.isIdentifier(node) || isAccess(node)) {
      const to = isPattern(node) || (modifies(node.parent) && node.parent.left === node) || wrapper(node.parent);
      const values = to ? givenTo(node) : [];
      const root = values.length ? rootOf(node, checker) : undefined;
      if (root) for (const value of values) add(root.d, value, root.at);
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) calls.push(node);
    hasOwnMap ||= isOwnMap(node);
  };
  const pass = (node: ts.CallExpression | ts.NewExpression) => {
    const args = [...(node.arguments ?? [])];
    const applied = appliedBy(node);
    const { declared, library, code } = calledBy(node);
    // TypeScript knows no signature of a call through `any`, and a cast can give a wrong one.
    const isUnchecked = applied?.isUnchecked ?? (!declared || !hasBody(declared));
    const given = applied?.args ?? written(args);
    const list = given.findIndex(({ isList }) => isList);
    for (const { parameters } of applied?.code ?? code)
      for (const [j, p] of parameters.entries()) {
        const isKnown = list < 0 || j < list;
        for (const [i, { value, isList }] of given.entries())
          // A list can give a value to each parameter from there on.
          if (j === i || (j < i && p.dotDotDotToken) || (j > i && !isKnown && i >= list)) {
            // Only the first spread starts at a known parameter position.
            const position = i === list && !p.dotDotDotToken ? j - i : undefined;
            const why = isUnchecked || isAny(value) ? unchecked(node, p, value, isList, position) : undefined;
            add(p, { value, from: [] }, [], {
              index: p.dotDotDotToken && (list < 0 || i < list) ? i - j : undefined,
              why,
            });
          }
        if (isUnchecked && isKnown && j >= given.length && !p.dotDotDotToken && ts.isIdentifier(p.name)) {
          const why = unchecked(node, p, undefined);
          if (why?.([], false)) add(p, { value: p.name, from: [] }, [], { why });
        }
      }
    if (!library) return;
    const [receiver] = receiverOf(node);
    const name = isAccess(node.expression) && ts.isPropertyAccessExpression(node.expression) && node.expression.name;
    const first = name ? adding.get(name.text) : undefined;
    const copies = name && name.text === 'assign' && receiver?.getText() === 'Object';
    const target = first !== undefined ? receiver : copies ? args[0] : undefined;
    const to = target && rootOf(target, checker);
    if (to)
      for (const [i, arg] of args.slice(first ?? 1).entries()) {
        const isKey = !i && !ts.isSpreadElement(arg) && methodOfMap(library) === 'set';
        add(to.d, { value: spreadOf(arg), from: [] }, to.at, { members: !!copies, isKey });
      }
    // The functions that a method of an array gets run on its elements.
    const values = [...(receiver ? [receiver] : []), ...args.map(spreadOf).filter((arg) => !hasBody(unwrap(arg)))];
    for (const [i, arg] of args.entries()) {
      const fns = functionsOf(spreadOf(arg));
      const declared = library.parameters[i];
      const type = fns.length && declared && ts.isParameter(declared) ? declared.type : undefined;
      const wanted = type && ts.isFunctionTypeNode(type) ? type.parameters : undefined;
      for (const { parameters } of fns)
        for (const [j, p] of parameters.entries())
          if (!wanted || isGeneric(wanted[j]?.type, checker))
            for (const value of values) if (value !== arg) add(p, { value, from: [] });
    }
  };
  // Only the search for origins groups alternative names at one position of a path.
  type Keys = readonly string[];
  type Path<K extends Keys = never> = readonly (string | K)[];
  /** A read of a value, or of what a path of members reads from it. */
  type Read<K extends Keys = never> = readonly [
    value: ts.Expression | ts.BindingPattern,
    path: Path<K>,
    why?: Why | undefined,
  ];
  const partsOf = (type: ts.Type) => (type.isUnion() ? type.types : [type]);
  const related = (a: ts.Type, b: ts.Type) => {
    const [first, second] = [a, b].map((type) => checker.getBaseTypeOfLiteralType(type));
    return checker.isTypeAssignableTo(first!, second!) || checker.isTypeAssignableTo(second!, first!);
  };
  const typeOf = (node: ts.Node) => checker.getNonNullableType(typeAt(node, checker));
  const nothing =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.ESSymbolLike |
    ts.TypeFlags.Void |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Null;
  // A call can acquire more candidate functions, but their bodies and the types
  // of the values in this program stay fixed throughout the traversal.
  const results = new Map<Code, ts.Expression[]>();
  const returned = (fn: Code) => {
    const known = results.get(fn);
    if (known) return known;
    const found = returnsOf(fn);
    results.set(fn, found);
    return found;
  };
  const maxMemberDepth = 4;
  /** The fewest expressions in a search that is worth sharing. */
  const minHub = 500;
  /** How many members a path can read from a value of a type: none if the type shows that the first one is not there. */
  const memberDepth = (type: ts.Type, name: string, level = 0): number => {
    if (type.isUnion()) return Math.max(...type.types.map((part) => memberDepth(part, name, level)));
    if (type.flags & nothing) return 0;
    const member = checker.getPropertyOfType(type, name);
    // ponytail: a type that contains itself has no longest path, so this follows four members, and two of a package.
    if (member) return member.declarations?.some((d) => !d.getSourceFile().isDeclarationFile) ? maxMemberDepth : 2;
    const inside = type.getNumberIndexType() ?? type.getStringIndexType();
    if (inside) return level < 5 ? memberDepth(inside, name, level + 1) : 0;
    const own = !!type.symbol?.declarations?.some((d) => !platformFile(d.getSourceFile()));
    // ponytail: the type any and a Map can have each member, so this follows two there.
    return own && checker.getPropertiesOfType(type).length ? 0 : 2;
  };
  // Only cache a complete search. An indexed type nested inside another has
  // fewer levels left before the cycle guard in memberDepth.
  const depths = new Map<ts.Type, Map<string, number>>();
  const depthOf = (type: ts.Type, name: string) => {
    let cache = depths.get(type);
    if (!cache) depths.set(type, (cache = new Map()));
    const known = cache.get(name);
    if (known !== undefined) return known;
    const found = memberDepth(type, name);
    cache.set(name, found);
    return found;
  };
  /** The arguments that `args[0]` can read from a rest parameter, if no code can move them to another place in the list. */
  const argumentsAt = (node: ts.ElementAccessExpression) => {
    const { expression: list, argumentExpression: index } = node;
    const d = ts.isIdentifier(list) ? declarationOf(list, checker) : undefined;
    const place = ts.isNumericLiteral(index) ? Number(index.text) : undefined;
    if (place === undefined || !d || !ts.isParameter(d) || !d.dotDotDotToken || !ts.isIdentifier(d.name)) return;
    const uses = namesOf(d.getSourceFile()).get(d.name.text)!;
    const isRead = ({ parent }: ts.Node) =>
      parent === d ||
      (ts.isElementAccessExpression(parent) && !ts.isCallExpression(parent.parent)) ||
      (ts.isPropertyAccessExpression(parent) && parent.name.text === 'length') ||
      ts.isSpreadElement(parent);
    if (!uses.every((use) => bindingOf(use) !== d.name || isRead(use))) return;
    return (flows.get(d) ?? []).filter((flow) => flow.index === undefined || flow.index === place);
  };
  const keysByType = new Map<ts.Type, Keys>();
  const keysOf = (value: ts.Expression) => {
    const type = typeOf(value);
    let keys = keysByType.get(type);
    if (!keys) {
      keys = checker
        .getPropertiesOfType(type)
        .filter((member) => !declaredInPlatform(member))
        .map((member) => member.name);
      keysByType.set(type, keys);
    }
    return keys;
  };
  /** The reads of a member whose name is not known, or of an element. */
  const anyMember = (value: ts.Expression, path: readonly string[]): Read[] => {
    const reads: Read[] = [[value, path]];
    // Both walks discard longer paths in depthOf. A cyclic read such as x = x[key] would
    // otherwise queue a fifth level of every combination of keys just to discard it.
    if (path.length < maxMemberDepth) for (const key of keysOf(value)) reads.push([value, [key, ...path]]);
    return reads;
  };
  /** Whether a name is only a key of a dictionary, and no member of its type. */
  const inDictionary = (type: ts.Type, name: string) =>
    !checker.getPropertyOfType(type, name) && !!type.getStringIndexType();
  /** Why a path of members reads `undefined` from a value, because a copy of the members of another one can put it there. */
  const lost = (node: ts.Expression, [name, ...rest]: readonly string[], isDefined: boolean) => {
    if (name === undefined || rest.length) return;
    const found = lostMembers(node, checker).get(name);
    if (found && !(isDefined && found.unset)) return `${found.message}, ${placeOf(node)}`;
    if (ts.isCallExpression(node)) {
      for (const fn of calledBy(node).code) {
        if (!fn.typeParameters?.length) continue;
        for (const result of returned(fn)) {
          const loss = lostMembers(unwrap(result), checker, [], { call: node, parameters: fn.parameters }).get(name);
          if (loss && !(isDefined && loss.unset)) return `${loss.message}, ${placeOf(node)}`;
        }
      }
    }
    const d = ts.isIdentifier(node) ? declarationOf(node, checker) : undefined;
    for (const { value, at, members } of (d && flows.get(d)) ?? []) {
      if (!members || at.length) continue;
      const declared = (key: string) => {
        const member = checker.getPropertyOfType(typeOf(node), key);
        return member && checker.getTypeOfSymbol(member);
      };
      const lost = undefinedMembers(value, typeOf(node), declared, checker).find((one) => one.name === name);
      if (lost && !(isDefined && lost.unset))
        return `${lost.node.getText()} can have ${lost.what} in its member ${name} ${placeOf(value)}`;
    }
  };
  /** Whether the code between a value and the place that gets it replaces `undefined`, as in `value ?? 1` and `value + 1`. */
  const replacesMissing = (node: ts.Node, value: ts.Node) => {
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.getText();
      return operator === '+' || (['??', '||'].includes(operator) && value === node.left);
    }
    const d = ts.isIdentifier(node) ? declarationOf(node, checker) : undefined;
    const initializer = d && (ts.isParameter(d) || ts.isBindingElement(d)) ? d.initializer : undefined;
    // A default does not count for a later assignment to the variable.
    return !!initializer && value !== initializer && !modifies(value.parent);
  };
  const allows = (key: string | Keys, name: string) => (typeof key === 'string' ? key === name : key.includes(name));
  const variables = new Map<ts.Node, ts.Declaration | undefined>();
  /** The declaration that a name refers to. The searches ask for the same names again and again. */
  const variableOf = (node: ts.Node) => {
    if (!ts.isIdentifier(node)) return;
    if (!variables.has(node)) variables.set(node, declarationOf(node, checker));
    return variables.get(node);
  };
  /** What a declaration gives the variable of a name, and what other code does. */
  const givenToVariable = <K extends Keys>(d: ts.Declaration, path: Path<K>, keys = true): Read<K>[] => {
    const own = (flows.get(d) ?? [])
      .filter(({ isKey }) => keys || !isKey)
      // A read of the whole object also reads the member.
      .filter(({ at }) => at.every((name, i) => i >= path.length || allows(path[i]!, name)))
      .map(({ at, value, from, why }): Read<K> => [value, [...from, ...path.slice(at.length)], why]);
    if (ts.isVariableDeclaration(d)) {
      if (ts.isCatchClause(d.parent)) {
        const visit = (node: ts.Node) => {
          if (ts.isThrowStatement(node)) own.push([node.expression, path]);
          else if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
        };
        visit(d.parent.parent.tryBlock);
      }
      const loop = d.parent.parent;
      const value = d.initializer ?? (ts.isForOfStatement(loop) ? loop.expression : undefined);
      return value ? [...own, [value, path]] : own;
    }
    if (!ts.isBindingElement(d) && !ts.isParameter(d)) return own;
    if (d.initializer) own.push([d.initializer, path]);
    // The type of a pattern says which object it reads.
    if (ts.isParameter(d)) return ts.isIdentifier(d.name) ? own : [...own, [d.name, path]];
    const isMember = ts.isObjectBindingPattern(d.parent) && !d.dotDotDotToken;
    const name = isMember ? memberKey((d.propertyName ?? d.name) as ts.PropertyName) : undefined;
    const isNamed = name !== undefined && !inDictionary(typeOf(d.parent), name);
    return [...own, ...givenToVariable(d.parent.parent, isNamed ? [name, ...path] : path)];
  };
  /** The places that a read can get its value from. Without `keys`, the keys that code sets in a Map do not count. */
  const sourcesOf = <K extends Keys = never>(
    node: ts.Node,
    path: Path<K>,
    computed: (value: ts.Expression, path: Path<K>) => Read<K>[],
    keys = true,
  ): Read<K>[] => {
    const all = (...values: ts.Expression[]) => values.map((value): Read<K> => [value, path]);
    if (ts.isAwaitExpression(node) || ts.isSpreadElement(node)) return all(node.expression);
    if (ts.isConditionalExpression(node)) return all(node.whenTrue, node.whenFalse);
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.getText();
      if (operator === ',' || storing.has(operator)) return all(node.right);
      // A sum with a text is a text whatever the other value is.
      const isText = !!(typeAt(node, checker).flags & ts.TypeFlags.StringLike);
      return ['??', '||', '&&'].includes(operator) || (operator === '+' && !isText) ? all(node.left, node.right) : [];
    }
    if (ts.isArrayLiteralExpression(node)) return all(...node.elements);
    if (ts.isObjectLiteralExpression(node)) {
      const [name, ...rest] = path;
      if (name !== undefined && typeof name !== 'string')
        return name.flatMap((key) => sourcesOf<K>(node, [key, ...rest], computed));
      const found: Read<K>[] = [];
      // The last property with a name replaces the ones before it.
      for (const p of node.properties.toReversed()) {
        if (ts.isSpreadAssignment(p)) {
          found.push([p.expression, path]);
          continue;
        }
        const key = memberKey(p.name);
        if (name !== undefined && key !== undefined && key !== name) continue;
        const own = ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : p;
        const values = ts.isExpression(own) ? [own] : hasBody(own) ? returned(own) : [];
        found.push(...values.map((value): Read<K> => [value, rest]));
        if (name !== undefined && key === name) break;
      }
      return found;
    }
    if (ts.isCallExpression(node)) {
      const { declared, code } = calledBy(node);
      if (code.length)
        return code.flatMap((fn) => {
          const wrong = wrongResults.get(fn);
          return returned(fn).map((value): Read<K> => [value, path, wrong ? () => wrong : undefined]);
        });
      if (!isGeneric(declared?.type, checker)) return [];
      const [first] = node.arguments;
      const text = node.expression.getText();
      // The text is no part of the value that it describes.
      if (text === 'JSON.parse') return [];
      if (first && /^Object\.(values|entries)$/.test(text)) return computed(first, path);
      return all(
        ...receiverOf(node),
        ...node.arguments.filter((arg) => !hasBody(unwrap(arg))),
        ...node.arguments.flatMap((arg) => functionsOf(spreadOf(arg))).flatMap(returned),
      );
    }
    if (ts.isNewExpression(node)) return calledBy(node).library ? all(...(node.arguments ?? [])) : [];
    if (ts.isIdentifier(node)) {
      const d = variableOf(node);
      return d ? givenToVariable(d, path, keys) : [];
    }
    if (!isAccess(node)) return [];
    const key = ts.isPropertyAccessExpression(node) ? node.name.text : literalKey(node.argumentExpression);
    const given = ts.isElementAccessExpression(node) ? argumentsAt(node) : undefined;
    if (given) return given.map(({ value, from, why }): Read<K> => [value, [...from, ...path], why]);
    const isElement = ts.isElementAccessExpression(node) && !ts.isStringLiteralLike(node.argumentExpression);
    if (isElement || key === undefined || inDictionary(typeOf(node.expression), key))
      return computed(node.expression, path);
    const symbol = ts.isPropertyAccessExpression(node)
      ? checker.getSymbolAtLocation(node.name)
      : checker.getPropertyOfType(typeOf(node.expression), key);
    // The length of an array is a number, whatever its elements are.
    if (symbol && declaredInPlatform(symbol)) return [];
    const getters = symbol?.declarations?.filter(
      (d): d is ts.GetAccessorDeclaration & Code => ts.isGetAccessor(d) && hasBody(d),
    );
    const added = symbol?.valueDeclaration ? (flows.get(symbol.valueDeclaration) ?? []) : [];
    return [
      [node.expression, [key, ...path]],
      ...added.filter(({ isKey }) => keys || !isKey).map(({ value, from }): Read<K> => [value, [...from, ...path]]),
      ...all(...(getters ?? []).flatMap(returned)),
    ];
  };

  /** Whether any member can be lost. */
  const membersLost = (node: ts.Expression) => {
    const d = ts.isIdentifier(node) ? declarationOf(node, checker) : undefined;
    return (
      (ts.isCallExpression(node) && calledBy(node).code.some((fn) => fn.typeParameters?.length)) ||
      lostMembers(node, checker).size > 0 ||
      !!(d && flows.get(d)?.some(({ members }) => members))
    );
  };
  // Keep a computed key together until a literal needs to resolve its properties in order.
  // Independent computed reads would otherwise form the Cartesian product of all the names.
  const grouped = (value: ts.Expression, path: Path<Keys>): Read<Keys>[] => {
    const reads: Read<Keys>[] = [[value, path]];
    if (path.length < maxMemberDepth) {
      const keys = keysOf(value);
      if (keys.length) reads.push([value, [keys, ...path]]);
    }
    return reads;
  };
  const covers = (prefix: string | Keys, key: string | Keys) =>
    prefix === key || (typeof key === 'string' ? allows(prefix, key) : key.every((name) => allows(prefix, name)));
  /** What the code puts in the members and the elements of objects, under each name. */
  const memberStores = () => {
    const found = new Map<string | undefined, MemberStore[]>();
    const put = (store: MemberStore) => {
      const list = found.get(store.key);
      if (list) list.push(store);
      else found.set(store.key, [store]);
    };
    const visit = (node: ts.Node): void => {
      ts.forEachChild(node, visit);
      if (isAccess(node)) {
        const key = ts.isPropertyAccessExpression(node) ? node.name.text : constantKey(node.argumentExpression);
        // An index such as 0 is the place of an element.
        for (const given of givenTo(node))
          put({ ...given, object: node.expression, key: key && /^\d+$/.test(key) ? undefined : key });
      }
      if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && !isPattern(node.parent))
        put({
          // A descriptor without a data value still has an initializer in the descriptor map.
          value:
            placeValue({ node, object: node.parent }) ?? (ts.isPropertyAssignment(node) ? node.initializer : node.name),
          from: [],
          object: node.parent,
          key: memberKey(node.name),
        });
      if (!ts.isCallExpression(node)) return;
      const [target, ...rest] = node.arguments;
      if (target && reflected(node) === 'assign')
        for (const arg of rest) put({ value: spreadOf(arg), from: [], object: target, key: undefined, copies: true });
      const callee = node.expression;
      const first = ts.isPropertyAccessExpression(callee) ? adding.get(callee.name.text) : undefined;
      if (first !== undefined && isAccess(callee) && holdsElements(typeAt(callee.expression, checker)))
        for (const arg of node.arguments.slice(first))
          put({ value: spreadOf(arg), from: [], object: callee.expression, key: undefined });
    };
    for (const file of files) {
      visit(file);
      for (const [key, places] of placesOf(file))
        for (const { node, object } of places) {
          const value = placeValue({ node, object });
          // The walk above finds the assignments and the members of literals.
          if (value && (ts.isPropertyDeclaration(node) || ts.isCallExpression(node)))
            put({ value, from: [], object, key });
        }
    }
    return found;
  };
  const openType = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.NonPrimitive | ts.TypeFlags.TypeParameter;
  /** Whether a type says nothing about its object, as `any` and `{}` do. */
  const isOpen = (type: ts.Type) =>
    !!(type.flags & openType) ||
    (!!(type.flags & ts.TypeFlags.Object) &&
      !type.getProperties().length &&
      !type.getCallSignatures().length &&
      !checker.getIndexInfosOfType(type).length);
  /** Whether an object of a type can have elements, or members that its type does not name. */
  const holdsElements = (type: ts.Type): boolean =>
    type.isUnionOrIntersection()
      ? type.types.some(holdsElements)
      : isOpen(type) || !!checker.getIndexInfosOfType(type).length || collection.test(type.symbol?.name);
  const rootsByNode = new Map<ts.Node, ts.Node[]>();
  /** The variables, the fields and the new objects that an expression can name. */
  const rootsOf = (expression: ts.Node) => {
    // All the mentions of a variable name the same objects.
    const node = variableOf(expression) ?? expression;
    const known = rootsByNode.get(node);
    if (known) return known;
    const found = new Set<ts.Node>();
    for (const origin of ts.isExpression(expression) ? rootOrigins(expression) : [expression]) {
      const name = ts.isPropertyAccessExpression(origin) ? origin.name : origin;
      const own = variableOf(name);
      found.add(own ?? (origin.kind === ts.SyntaxKind.ThisKeyword ? thisOf(origin) : origin));
    }
    // After deduplication we only iterate these roots. Keep the entries without the hash table.
    const roots = [...found];
    rootsByNode.set(node, roots);
    return roots;
  };
  const thisOf = (node: ts.Node) => ts.findAncestor(node, ts.isClassLike) ?? node;
  const limits = new Map<ts.Node, ts.Type>();
  // TypeScript makes a new type for some expressions on each call. Its cache of compared types then grows with each pair.
  const limitOf = (node: ts.Node) => {
    let type = limits.get(node);
    if (!type) {
      type = typeOf(node);
      limits.set(node, (type = shapeOf(checker.getBaseConstraintOfType(type) ?? type)));
    }
    return type;
  };
  const objectOf = ({ object }: MemberStore) => (ts.isExpression(object) ? unwrap(object) : object);
  const sameTyped = new Map<ts.Type, Map<MemberStore[], number[]>>();
  const typesOfStores = new Map<MemberStore[], Map<ts.Type, number[]>>();
  /** The stores of a list to an object of a type that can be the given one. Neither type is open. */
  const storesByType = (own: ts.Type, list: MemberStore[]) => {
    let lists = sameTyped.get(own);
    if (!lists) sameTyped.set(own, (lists = new Map()));
    let places = lists.get(list);
    if (!places) {
      let byType = typesOfStores.get(list);
      if (!byType) {
        typesOfStores.set(list, (byType = new Map()));
        for (const [i, store] of list.entries()) {
          const other = limitOf(objectOf(store));
          if (isOpen(other)) continue;
          const same = byType.get(other);
          if (same) same.push(i);
          else byType.set(other, [i]);
        }
      }
      places = [...byType].flatMap(([other, same]) => (maySame(own, other) ? same : [])).sort((a, b) => a - b);
      lists.set(list, places);
    }
    return places;
  };
  type Index = Map<ts.Node, number[] | Uint32Array>;
  const storesByRoot = new Map<MemberStore[], { open: Index; all?: Index }>();
  const indexRoots = (list: MemberStore[], openOnly: boolean) => {
    const index: Index = new Map();
    for (const [i, store] of list.entries()) {
      const object = objectOf(store);
      if (openOnly && !isOpen(limitOf(object))) continue;
      for (const root of rootsOf(object)) {
        const places = index.get(root);
        if (!places) index.set(root, [i]);
        else if (places instanceof Uint32Array) places[i >>> 5]! |= 1 << (i & 31);
        else {
          places.push(i);
          // Dense roots can repeat thousands of store positions in common.
          // Pack them once when the bitmap is smaller than the position list.
          if (places.length >= Math.max(32, Math.ceil(list.length / 32))) {
            const bits = new Uint32Array(Math.ceil(list.length / 32));
            for (const pos of places) bits[pos >>> 5]! |= 1 << (pos & 31);
            index.set(root, bits);
          }
        }
      }
    }
    return index;
  };
  // Different mentions of a variable share the same array of roots. Reuse their
  // matches within one index, never across lists, open modes or graph changes.
  const rootMatches = new Map<Index, Map<ts.Node[], number[]>>();
  let cachedPositions = 0;
  const matchingPositions = (index: Index, roots: ts.Node[]) => {
    if (roots.length === 1) {
      const only = index.get(roots[0]!);
      if (!(only instanceof Uint32Array)) return only;
    }
    const cache = rootMatches.get(index);
    const known = cache?.get(roots);
    if (known) return known;
    const positions = new Set<number>();
    let union: Uint32Array | undefined;
    for (const root of roots) {
      const matches = index.get(root);
      if (!matches) continue;
      if (matches instanceof Uint32Array) {
        union ??= new Uint32Array(matches.length);
        for (let word = 0; word < matches.length; word++) union[word]! |= matches[word]!;
      } else for (const i of matches) positions.add(i);
    }
    if (union) {
      for (const [word, bits] of union.entries())
        for (let rest = bits; rest; rest &= rest - 1) positions.add(word * 32 + 31 - Math.clz32(rest & -rest));
    }
    const result = [...positions];
    // Count empty results too. Retaining every dense union can otherwise
    // require space proportional to the product of reads and stores.
    if (cachedPositions + result.length < 100_000) {
      cachedPositions += 1 + result.length;
      if (cache) cache.set(roots, result);
      else rootMatches.set(index, new Map([[roots, result]]));
    }
    return result;
  };
  type Search = { sources: Set<ts.Type | ts.Node[]>; positions: Set<number> };
  /** Return each matching store once per search path, in original list order. */
  const aliasedStores = (node: ts.Node, list: MemberStore[], seen: Search) => {
    if (seen.positions.size === list.length) return [];
    const own = limitOf(node);
    const open = isOpen(own);
    let roots = storesByRoot.get(list);
    if (!roots) storesByRoot.set(list, (roots = { open: indexRoots(list, true) }));
    const index = open ? (roots.all ??= indexRoots(list, false)) : roots.open;
    const places: number[] = [];
    const add = (indices: number[] | undefined) => {
      if (!indices) return;
      for (const i of indices) {
        if (seen.positions.has(i)) continue;
        seen.positions.add(i);
        places.push(i);
      }
    };
    if (index.size) {
      const origins = rootsOf(node);
      if (!seen.sources.has(origins)) {
        seen.sources.add(origins);
        add(matchingPositions(index, origins));
      }
    }
    if (!open && !seen.sources.has(own)) {
      seen.sources.add(own);
      add(storesByType(own, list));
    }
    return places.sort((a, b) => a - b).map((i) => list[i]!);
  };
  const noStores: MemberStore[] = [];
  let stored: ReturnType<typeof memberStores> | undefined;
  // The copies of all the members of an object are in a list of their own.
  let unnamed: MemberStore[][] = [];
  let everyStore: MemberStore[][] = [];
  /** The types and the origins whose stores one search already has, for each list and path. */
  type Searched = Map<MemberStore[], Map<string, Search>>;
  /** What a path can read from an object because code puts it there, also under another name of the object. */
  const putIn = (node: ts.Expression | ts.BindingPattern, path: Path<Keys>, searched: Searched): Read<Keys>[] => {
    if (!stored) {
      stored = memberStores();
      const apart = (list: MemberStore[]) => [list.filter((one) => !one.copies), list.filter((one) => one.copies)];
      unnamed = apart(stored.get(undefined) ?? noStores);
      everyStore = apart([...stored.values()].flat());
    }
    const [name, ...rest] = path;
    const own = typeOf(node);
    if (own.flags & nothing || (name === undefined && !holdsElements(own))) return [];
    const lists =
      name !== undefined
        ? [...[name].flat().map((key) => stored!.get(key) ?? noStores), ...unnamed]
        : isOpen(own) || own.getStringIndexType()
          ? everyStore
          : unnamed;
    const open = isOpen(limitOf(node));
    return lists.flatMap((list) => {
      // Many expressions have the same type or the same origin, and one search needs their stores once. Only a copy
      // of all the members depends on the name that the path asks for.
      if (!list.length) return [];
      const place = JSON.stringify([open, list[0]?.copies ? path : rest]);
      let places = searched.get(list);
      if (!places) searched.set(list, (places = new Map()));
      let had = places.get(place);
      if (!had) places.set(place, (had = { sources: new Set(), positions: new Set() }));
      return aliasedStores(node, list, had).map(({ value, from, copies }): Read<Keys> =>
        copies && name === undefined ? copiedRead(value) : [value, copies ? path : [...from, ...rest]],
      );
    });
  };
  /** A copy of the members of an object is another object. Only what the members hold is still the same. */
  const copiedRead = (value: ts.Expression): Read<Keys> => {
    const keys = holdsElements(typeOf(value)) ? [] : keysOf(value);
    return [value, keys.length ? [keys] : []];
  };
  const wholeSources = (node: ts.Node): Read<Keys>[] => {
    if (ts.isCallExpression(node) && reflected(node) === 'assign') {
      const [target, ...rest] = node.arguments;
      return [...(target ? [[target, []] as const] : []), ...rest.map((arg) => copiedRead(spreadOf(arg)))];
    }
    const spreads = ts.isObjectLiteralExpression(node) ? node.properties.filter(ts.isSpreadAssignment) : [];
    return sourcesOf<Keys>(node, [], grouped).map((read) =>
      spreads.some(({ expression }) => expression === read[0]) ? copiedRead(read[0] as ts.Expression) : read,
    );
  };
  // Keep paths with different first names apart. A computed first key can cover
  // several names, so check it too. An empty path covers every member.
  type Visits = {
    type: ts.Type;
    named: Map<string, Path<Keys>[]>;
    computed: Path<Keys>[];
    prefixes?: Read<Keys>[];
  };
  const isCovered = ({ named, computed }: Visits, path: Path<Keys>) => {
    const coversPath = (prefix: Path<Keys>) =>
      prefix.length <= path.length && prefix.every((key, i) => covers(key, path[i]!));
    const [first] = path;
    return computed.some(coversPath) || (typeof first === 'string' && !!named.get(first)?.some(coversPath));
  };
  /** One search. `from` is the step that led to a read, and `hits` counts how often a value is found again. */
  type Step = { node: ts.Node; isWhole: boolean; from: Step | undefined; leads?: true };
  type Walk = { found: ts.Expression[]; whole: Set<ts.Node>; visited: Map<ts.Node, Visits>; hub?: Hub | undefined };
  /**
   * A search that others share. Values of type `any` connect thousands of expressions, and almost each search gets to
   * all of them. An expression in `core` leads to the start of this search and the start leads to it, so both have the
   * same origins.
   */
  type Hub = Walk & { start: ts.Expression; core: Set<ts.Node>; types?: Set<ts.Type> };
  // Following stores under other names adds edges. A walk that only
  // computes roots must never borrow those additional origins.
  const searches = () => ({ hub: undefined as Hub | undefined, rejected: new Set<ts.Expression>(), largeWalks: 0 });
  let direct = searches();
  let aliases = searches();
  const maxCandidates = 8;
  const walkFrom = (
    value: ts.Expression,
    aliased: boolean,
    own?: Hub,
    hits?: Map<ts.Node, number>,
    shared?: Hub,
  ): Walk => {
    const found: ts.Expression[] = [];
    const whole = new Set<ts.Node>();
    const expanded = new Set<ts.Node>();
    const searched: Searched = new Map();
    const visited = new Map<ts.Node, Visits>();
    const target = own ?? shared;
    let joined: Hub | undefined;
    // All the steps that lead to an expression in the core lead to the start of the hub.
    const leadsToHub = (from: Step | undefined) => {
      for (let step = from; step && target && !step.leads; step = step.from) {
        step.leads = true;
        if (step.isWhole && (own ? whole : target.whole).has(step.node)) target.core.add(step.node);
      }
    };
    let pending: [read: Read<Keys>, from: Step | undefined][] = [[[value, []], undefined]];
    while (pending.length) {
      const reads = pending;
      pending = [];
      for (const [[given, path], from] of reads) {
        if (path.length > maxMemberDepth) continue;
        const node = ts.isExpression(given) ? unwrap(given) : given;
        const first = path[0];
        if (first === undefined && target?.core.has(node)) {
          leadsToHub(from);
          if (shared) joined = shared;
        }
        if (whole.has(node) || joined?.whole.has(node)) {
          hits?.set(node, (hits.get(node) ?? 0) + 1);
          continue;
        }
        const step: Step | undefined = target && { node, isWhole: first === undefined, from };
        const add = (next: Read<Keys>[]) => {
          for (const read of next) pending.push([read, step]);
        };
        if (first === undefined) {
          whole.add(node);
          visited.delete(node);
          if (ts.isExpression(node)) found.push(node);
          // All the mentions of a variable get the same values, and many stores can give it one.
          const variable = variableOf(node);
          if (!variable || !expanded.has(variable))
            add(aliased ? wholeSources(node) : sourcesOf<Keys>(node, path, grouped));
          if (variable) expanded.add(variable);
          if (aliased) add(putIn(node, path, searched));
          continue;
        }

        const other = joined?.visited.get(node);
        if (other && isCovered(other, path)) continue;
        let seen = visited.get(node);
        if (!seen) {
          seen = { type: typeOf(node), named: new Map(), computed: [] };
          visited.set(node, seen);
        }
        if (isCovered(seen, path)) continue;
        let checked = path;
        if (typeof first === 'string') {
          if (path.length > depthOf(seen.type, first)) continue;
          const named = seen.named.get(first);
          if (named) named.push(path);
          else seen.named.set(first, [path]);
        } else {
          const keys = first.filter((key) => path.length <= depthOf(seen.type, key));
          if (!keys.length) continue;
          seen.computed.push(path);
          if (keys.length !== first.length) checked = [keys, ...path.slice(1)];
        }

        if (aliased) add(putIn(node, checked, searched));
        // Literals and variable assignments consume path components. Other reads
        // only prepend names. Resolve those prefixes once per node and search.
        if (ts.isObjectLiteralExpression(node) || ts.isIdentifier(node)) {
          add(sourcesOf<Keys>(node, checked, grouped));
          continue;
        }
        const prefixes = (seen.prefixes ??= sourcesOf<Keys>(node, [], grouped));
        add(
          prefixes
            .filter(([, prefix]) => prefix.length + checked.length <= maxMemberDepth)
            .map(([next, prefix]) => [next, prefix.length ? [...prefix, ...checked] : checked]),
        );
      }
    }
    return { found, whole, visited, hub: joined };
  };
  /** The expressions that give a value, on the way from its origin to a place. */
  // A shared walk can change which mismatch appears first. Keep exact walks in discovery
  // order and bound the total number of references retained for large arguments.
  const exactOrigins = new Map<ts.Expression, ts.Expression[]>();
  let cachedOrigins = 0;
  const findOrigins = (value: ts.Expression) => {
    const cached = exactOrigins.get(value);
    if (cached) return cached;
    const found = walkFrom(value, false).found;
    if (complete && cachedOrigins + found.length < 100_000) {
      exactOrigins.set(value, found);
      cachedOrigins += 1 + found.length;
    }
    return found;
  };
  /** The origins of a value, also through another name of an object. Searches can share a part. */
  const sharedWalk = (value: ts.Expression, aliased: boolean): Walk => {
    const state = aliased ? aliases : direct;
    const { hub, rejected, largeWalks } = state;
    const hits = hub || largeWalks >= 3 || rejected.size >= maxCandidates ? undefined : new Map<ts.Node, number>();
    const walk = walkFrom(value, aliased, undefined, hits, hub);
    if (!hits || walk.whole.size < minHub) return walk;
    state.largeWalks++;
    // A frequently read value can be a leaf. Try the next most frequent open expression
    // until one reaches a large part of the graph. Bound the extra searches per graph.
    for (const [start] of [...hits].sort((a, b) => b[1] - a[1])) {
      if (!ts.isExpression(start) || rejected.has(start) || !isOpen(limitOf(start))) continue;
      const own: Hub = { start, core: new Set([start]), found: [], whole: new Set(), visited: new Map() };
      Object.assign(own, walkFrom(start, aliased, own));
      if (own.whole.size >= minHub) {
        state.hub = own;
        break;
      }
      rejected.add(start);
      if (rejected.size >= maxCandidates) break;
    }
    return walk;
  };
  const aliasedOrigins = (value: ts.Expression) => sharedWalk(value, true);
  const rootOrigins = (value: ts.Expression) => {
    const { found, hub } = sharedWalk(value, false);
    return hub ? found.concat(hub.found) : found;
  };
  files.forEach(collect);
  let countedRoots = -1;
  // The origins stay the same until a place gets another value or an access another function.
  const forgetRoots = () => {
    if (count === countedRoots) return;
    countedRoots = count;
    rootsByNode.clear();
    storesByRoot.clear();
    rootMatches.clear();
    cachedPositions = 0;
    direct = searches();
    aliases = searches();
  };
  const typesOf = (found: ts.Expression[]) =>
    new Set(found.flatMap((origin) => (isAny(origin) ? [] : partsOf(typeOf(origin)))));
  let before: number;
  // A function that a parameter holds is known only after the calls that pass it.
  do {
    before = count;
    calls.forEach(pass);
    // The calls can have given a container another name.
    forgetRoots();
    // Many origins can have the very same member. Only a new method or initializer
    // can change the functions that hiddenMethods finds for this access.
    for (const [receiver, { name, members }] of receivers) {
      const size = members.size;
      const addMember = (symbol: ts.Symbol | undefined) => {
        // A property of an instantiated type can have a fresh symbol at each lookup.
        // Use the declaration and the name used to resolve overrides for convergence.
        if (!symbol) return;
        for (const declaration of symbol.declarations ?? []) {
          if (!hasBody(declaration) && !(declaration as { initializer?: ts.Expression }).initializer) continue;
          const key = idOf(declaration) + ':' + symbol.name;
          if (!members.has(key)) members.set(key, { declaration, name: symbol.name });
        }
      };
      const { found, hub: shared } = aliasedOrigins(receiver);
      const own = typesOf(found);
      const types = shared ? new Set([...own, ...(shared.types ??= typesOf(shared.found))]) : own;
      for (const type of types) {
        if (name !== undefined) addMember(checker.getPropertyOfType(type, name));
        else checker.getPropertiesOfType(type).forEach(addMember);
      }
      count += members.size - size;
    }
  } while (count > before);
  forgetRoots();
  // Only now can complete argument checks and their origin lists outlive a query.
  complete = true;

  const origins = new Map<ts.Expression, Walk>();
  /** Whether a test holds for an origin of a value, also through another name of an object. */
  const someOrigin = (value: ts.Expression, test: (origin: ts.Expression) => boolean) => {
    let walk = origins.get(value);
    if (!walk) {
      const { found, hub: shared } = aliasedOrigins(value);
      origins.set(value, (walk = { found, whole: new Set(), visited: new Map(), hub: shared }));
    }
    return walk.found.some(test) || !!walk.hub?.found.some(test);
  };

  const isAnyType = (type: ts.Type | undefined) => !!type && !!(type.flags & ts.TypeFlags.Any);
  /** Whether a type says nothing about its elements, as `any[]`, `Record<string, any>` and `Map<string, any>` do. */
  const hasAnyElements = (type: ts.Type): boolean =>
    partsOf(checker.getNonNullableType(type)).some((part) => {
      if (isAnyType(part)) return false;
      if (isAnyType(part.getNumberIndexType()) || isAnyType(part.getStringIndexType())) return true;
      const { symbol } = part;
      const isOther = !symbol || symbol.name === 'Promise' || !declaredInPlatform(symbol);
      return !isOther && checker.getTypeArguments(part as ts.TypeReference).some(isAnyType);
    });
  /** Whether a path of members, or an element before it, leads through elements of the type any. */
  const readsAnyElement = (type: ts.Type, path: readonly string[], isElement: boolean): boolean => {
    let known = anyElementReads.get(type);
    if (!known) anyElementReads.set(type, (known = new Map()));
    const key = JSON.stringify([isElement, path]);
    let reads = known.get(key);
    if (reads === undefined) known.set(key, (reads = findsAnyElement(type, path, isElement)));
    return reads;
  };
  const anyElementReads = new Map<ts.Type, Map<string, boolean>>();
  const findsAnyElement = (type: ts.Type, path: readonly string[], isElement: boolean): boolean => {
    if (isElement && hasAnyElements(type)) return true;
    const [name, ...rest] = path;
    if (name === undefined) return false;
    return partsOf(checker.getNonNullableType(type)).some((part) => {
      const member = checker.getPropertyOfType(part, name);
      if (member) {
        const own = checker.getTypeOfSymbol(member);
        return (checker.isTupleType(part) && isAnyType(own)) || readsAnyElement(own, rest, false);
      }
      return isAnyType(part.getStringIndexType()) || (!isAnyType(part) && hasAnyElements(part));
    });
  };
  /** Whether a declaration without a type names an element of a list, a Map or a record that says nothing about it. */
  const namesAnyElement = (d: ts.Declaration): boolean => {
    if (ts.isBindingElement(d)) {
      const key = ts.isObjectBindingPattern(d.parent) && !d.dotDotDotToken ? (d.propertyName ?? d.name) : undefined;
      const name = key && memberKey(key as ts.PropertyName);
      return readsAnyElement(typeAt(d.parent, checker), name === undefined ? [] : [name], !key);
    }
    if (ts.isVariableDeclaration(d)) {
      const loop = d.parent.parent;
      return ts.isForOfStatement(loop) && hasAnyElements(typeAt(loop.expression, checker));
    }
    // `xs.forEach((x) => ...)`
    const call = ts.isParameter(d) && !d.type && !ts.getJSDocType(d) ? outer(d.parent) : undefined;
    return !!call && ts.isCallExpression(call) && readsPlatform(call);
  };
  const outer = (node: ts.Node): ts.Node => (wrapper(node.parent) ? outer(node.parent) : node.parent);
  /** Whether an expression makes a list with the type any[] that holds only what the code there gives it, as `new Array(n).fill(0)`. */
  const isFresh = (node: ts.Node): boolean => {
    if (ts.isNewExpression(node)) return true;
    if (ts.isArrayLiteralExpression(node)) return !node.elements.length;
    if (!ts.isCallExpression(node) || !calledBy(node).library) return false;
    const callee = unwrap(node.expression);
    if (ts.isIdentifier(callee)) return callee.text === 'Array';
    return ts.isPropertyAccessExpression(callee) && callee.name.text === 'fill' && isFresh(unwrap(callee.expression));
  };
  /** Whether a call runs a built-in method of an object with such elements, as `xs.pop()` and `map.get(key)` do. */
  const readsPlatform = (call: ts.CallExpression) =>
    !!calledBy(call).library && receiverOf(call).some((node) => hasAnyElements(typeAt(node, checker)));
  /** The reads without such an element. */
  const typed = new Set<string>();
  /**
   * The read of an element of the type any that gives a value, on any way from it to the value. TypeScript lets such an
   * element go to a place of each type. A test of a variable gives it another type at the next use, and ends the search.
   */
  const uncheckedElement = (value: ts.Expression, from: readonly string[] = [], isElement = false) => {
    const reads: { read: Read; isElement: boolean }[] = [{ read: [value, from], isElement }];
    const visited = new Set<string>();
    for (const { read, isElement } of reads) {
      const [given, path] = read;
      const node = ts.isExpression(given) ? unwrap(given) : given;
      const id = [idOf(node), ...path, isElement].join();
      if (visited.has(id) || typed.has(id) || path.length > maxMemberDepth) continue;
      visited.add(id);
      const type = typeAt(node, checker);
      const named = ts.isIdentifier(node) ? declarationOf(node, checker) : undefined;
      // The name in `import * as other` stands for a file, which has no type of its own.
      const d = named && !ts.isSourceFile(named) ? named : undefined;
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
        // `other.first` reads the variable `first` of that file.
        const holder = declarationOf(node.expression, checker);
        const variable =
          holder && ts.isSourceFile(holder) ? declarationOf(node.name as ts.Identifier, checker) : undefined;
        if (variable && ts.isVariableDeclaration(variable) && ts.isIdentifier(variable.name))
          reads.push({ read: [variable.name, path], isElement });
      }
      // A use with another type than an `any` or `unknown` variable comes after a test.
      const open = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
      if (d && !(type.flags & open) && typeAt(d, checker).flags & open) continue;
      // A cast says what the value is. The check trusts it, as in every other store.
      const shown = typeAt(given, checker);
      if (
        node !== given &&
        (type.flags & open ? !(shown.flags & open) : hasAnyElements(type) && !hasAnyElements(shown))
      )
        continue;
      if (!isFresh(node) && readsAnyElement(type, path, isElement)) return node;
      if (isAnyType(type)) {
        if (d && namesAnyElement(d)) return node;
        if (ts.isCallExpression(node) && readsPlatform(node)) return node;
        const key = isAccess(node) ? keyOfAccess(node) : undefined;
        if (isAccess(node) && readsAnyElement(typeAt(node.expression, checker), key ? [key] : [], !key)) return node;
      }
      // What a built-in function makes of a list has the type that TypeScript finds from the functions in the call.
      const isMade = ts.isCallExpression(node) && !!calledBy(node).library;
      const next =
        isFresh(node) && isMade
          ? [...receiverOf(node), ...node.arguments].map((one): Read => [one, path])
          : isMade
            ? node.arguments
                .flatMap((arg) => functionsOf(spreadOf(arg)).flatMap(returned))
                .map((one): Read => [one, path])
            : sourcesOf(node, path, (one, path): Read[] => [[one, path]]);
      for (const one of next) {
        // `xs[i]` reads an element of `xs`, and every other way keeps what is read.
        const isRead = isAccess(node) && one[0] === node.expression && one[1].length === path.length;
        reads.push({ read: one, isElement: isRead || (isElement && one[1].length === path.length) });
      }
    }
    for (const id of visited) typed.add(id);
  };
  const keyOfAccess = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression) =>
    ts.isPropertyAccessExpression(node) ? node.name.text : literalKey(node.argumentExpression);

  const copied = (
    wrong: WrongField,
    /** Whether a class has a field of a name that some code gives a value of another type, also in an object in it. */
    hasWrong: (name: string) => boolean,
  ) => {
    const harmless = new Set<ts.Node>();
    const readsOf = (node: ts.Node, path: readonly string[]) => {
      const map = readMap(node);
      return sourcesOf(map ?? node, path, anyMember, !map);
    };
    /** Whether a value can come from such a field, whatever the objects are. This is fast, and seldom true. */
    const canCopy = (value: ts.Expression, from: readonly string[]) => {
      if (from.some(hasWrong)) return true;
      const nodes = new Set<ts.Node>([value]);
      for (const given of nodes) {
        const node = ts.isExpression(given) ? unwrap(given) : given;
        if (harmless.has(node)) continue;
        if (ts.isExpression(node) && membersLost(node)) return true;
        for (const [next, path, why] of readsOf(node, [])) {
          if (path.some(hasWrong) || why?.([], false)) return true;
          nodes.add(next);
        }
      }
      for (const node of nodes) harmless.add(node);
      return false;
    };
    /** The reads without a copy, for the same fields with a wrong value. */
    const clean = new Set<string>();
    /** Why a member that a path reads from an object of a class can have a value of another type. */
    const inObject = (node: ts.Node, path: readonly string[], to: ts.Type | undefined) => {
      const read: { symbol: ts.Symbol; at: number }[] = [];
      const steps: string[] = [];
      let type = path.length ? typeOf(node) : undefined;
      const elementOf = (of: ts.Type) => {
        steps.push(element);
        return of.getNumberIndexType() ?? of.getStringIndexType();
      };
      for (const name of path) {
        // The path has no name for an element of an array.
        // ponytail: an array can contain itself, so this looks in five.
        for (let depth = 0; type && depth < 5 && !checker.getPropertyOfType(type, name); depth++)
          type = elementOf(type);
        const symbol = type && checker.getPropertyOfType(type, name);
        steps.push(name);
        if (symbol) read.push({ symbol, at: steps.length });
        type = symbol && checker.getNonNullableType(checker.getTypeOfSymbol(symbol));
      }
      const isList = (of: ts.Type) => !!(of.getNumberIndexType() ?? of.getStringIndexType());
      if (to && type && isList(type) && !isList(to)) type = elementOf(type);
      // A value keeps its type on the way. If the types have nothing in common, only the paths are too rough.
      if (to && type && !partsOf(type).some((part) => partsOf(to).some((other) => related(part, other)))) return;
      for (const { symbol, at } of read) {
        const found = wrong(symbol, steps.slice(at));
        if (found) return found;
      }
    };
    /** With `isElement`, only the elements of the array that the path reads count. */
    return (value: ts.Expression, from: readonly string[] = [], isElement = false): string | undefined => {
      if (!canCopy(value, from)) return;
      // A spread can leave a member undefined when the destination allows it or never reads it.
      let destination = checker.getContextualType(value);
      let allowsMissing = false;
      for (const name of from) {
        if (!destination) break;
        if (checker.isArrayType(destination)) destination = destination.getNumberIndexType() ?? destination;
        const member = checker.getPropertyOfType(destination, name);
        destination = member ? checker.getTypeOfSymbol(member) : destination.getStringIndexType();
        allowsMissing = !destination || checker.isTypeAssignableTo(checker.getUndefinedType(), destination);
      }
      const reads: { read: Read; isDefined: boolean }[] = [{ read: [value, from], isDefined: allowsMissing }];
      let to: ts.Type | undefined = typeOf(value);
      for (const name of from) {
        const member: ts.Symbol | undefined = to && checker.getPropertyOfType(to, name);
        to = member && checker.getNonNullableType(checker.getTypeOfSymbol(member));
      }
      if (isElement && to) to = to.getNumberIndexType() ?? to.getStringIndexType() ?? to;
      const goal = to && !(to.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) ? to : undefined;
      const kind = goal && checker.typeToString(goal);
      const visited = new Set<string>();
      for (const { read, isDefined } of reads) {
        const [given, path] = read;
        const node = ts.isExpression(given) ? unwrap(given) : given;
        const id = [idOf(node), ...path, kind, isDefined].join();
        if (visited.has(id) || clean.has(id)) continue;
        visited.add(id);
        if (path.length && path.length > depthOf(typeOf(node), path[0]!)) continue;
        // An object is no number or text itself, and its members are read by a path.
        if (!path.length && ts.isObjectLiteralExpression(node) && goal && partsOf(goal).every((p) => p.flags & nothing))
          continue;
        const found = inObject(node, path, goal) ?? (ts.isExpression(node) && lost(node, path, isDefined));
        if (found) return found;
        const checked = ts.isIdentifier(node) && path.length <= 1 && checksOf(node)?.(path[0]);
        for (const next of readsOf(node, path)) {
          const [source, inner, why] = next;
          const isReplaced = isDefined || !!checked || (!path.length && replacesMissing(node, source));
          const wrong = why?.(inner, isReplaced);
          if (wrong) return wrong;
          reads.push({ read: next, isDefined: isReplaced });
        }
      }
      for (const id of visited) clean.add(id);
    };
  };
  return { copied, someOrigin, uncheckedElement, hasAnyElements };
}
