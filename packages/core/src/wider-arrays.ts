import ts from 'typescript';
import { builtIn } from './extensions.js';
import { changed, changers, modifies, reassigned } from './field-types.js';
import { literalKey, reflected, unwrap, wrapper } from './module-writes.js';
import { bindingOf, bindingsOf, namesOf } from './scopes.js';

/** A place where an array of `from` gets a second name with the wider elements `to`. */
interface Widening {
  node: ts.Node;
  from: ts.Type;
  to: ts.Type;
  /** Whether a type parameter hides narrower elements, as `T extends (number | string)[]` does. */
  hides: boolean;
}

/** A store in an element of an array of `type`. */
interface ElementStore {
  node: ts.Node;
  type: ts.Type;
  /** Why the stored value is none of `target`, or undefined if it is one. */
  misfit: (target: ts.Type) => { message: string } | undefined;
}

// Library methods whose result is a new array.
const copying = new Set(
  'concat entries filter flat flatMap from keys map match of slice splice split toReversed toSorted toSpliced values with'.split(
    ' ',
  ),
);
// Library methods that keep the array and its elements as they are, with the most parameters that a callback may have
// without getting the array itself.
const reading = new Map(
  Object.entries({
    ...Object.fromEntries('at concat includes indexOf join lastIndexOf pop shift slice'.split(' ').map((m) => [m, 0])),
    ...Object.fromEntries(
      'every filter find findIndex findLast findLastIndex flatMap forEach map some'.split(' ').map((m) => [m, 2]),
    ),
    reduce: 3,
    reduceRight: 3,
  }),
);

const partsOf = (type: ts.Type) => (type.isUnionOrIntersection() ? type.types : [type]);
const isParameter = (type: ts.Type) => !!(type.flags & ts.TypeFlags.TypeParameter);
const isAny = (type: ts.Type) => !!(type.flags & ts.TypeFlags.Any);

/** The types of the elements of the arrays that a type has at its top. A tuple has one for each place. */
function elementsOf(given: ts.Type, checker: ts.TypeChecker, written = false): ts.Type[] {
  return partsOf(checker.getNonNullableType(checker.getBaseConstraintOfType(given) ?? given)).flatMap((type) => {
    const index = checker.getIndexInfoOfType(type, ts.IndexKind.Number);
    // A dictionary with a text as its key is no array.
    if (!index || (written && index.isReadonly) || checker.getIndexInfoOfType(type, ts.IndexKind.String)) return [];
    return checker.isTupleType(type) ? checker.getTypeArguments(type as ts.TypeReference) : [index.type];
  });
}

/** The type arguments of a library type such as `Map` or `Promise`. */
const argumentsOf = (type: ts.Type, checker: ts.TypeChecker) =>
  type.symbol?.declarations?.some(builtIn) && (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
    ? checker.getTypeArguments(type as ts.TypeReference)
    : [];

/** The types of the elements of all arrays in a type, also of those in an array, a `Map` or a `Set`. */
export function arrayElements(type: ts.Type, checker: ts.TypeChecker, seen = new Set<ts.Type>()): ts.Type[] {
  if (seen.has(type) || seen.size > 100) return [];
  seen.add(type);
  const own = elementsOf(type, checker);
  const inner = partsOf(checker.getNonNullableType(type)).flatMap((part) => argumentsOf(part, checker));
  return [...own, ...[...own, ...inner].flatMap((one) => arrayElements(one, checker, seen))];
}

const isName = (node: ts.Node) => 'name' in node.parent && node.parent.name === node;

/** Whether a name is in an import or an export, which uses no value. */
const isImported = ({ parent }: ts.Node) =>
  ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent);

/** Whether an expression makes an array that has no other name yet. */
function isNew(value: ts.Expression, checker: ts.TypeChecker): boolean {
  const node = unwrap(value);
  if (ts.isArrayLiteralExpression(node)) return true;
  if (ts.isNewExpression(node)) return builtIn(checker.getResolvedSignature(node)?.declaration);
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    copying.has(node.expression.name.text) &&
    builtIn(checker.getResolvedSignature(node)?.declaration)
  );
}

/** Finds where the code can store a value of another type in an array through a second name with wider elements. */
export function widerArrays(
  sources: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  /** Why the value that the code gives a place, or adds to an array by a call, does not fit a type. */
  misfitAt: (place: ts.Expression, target: ts.Type) => { message: string } | undefined,
) {
  const fits = (type: ts.Type, target: ts.Type) => checker.isTypeAssignableTo(type, target);
  const outer = (node: ts.Node): ts.Node => (wrapper(node.parent) ? outer(node.parent) : node);
  const usesOf = (name: ts.Identifier) =>
    namesOf(name.getSourceFile())
      .get(name.text)!
      .filter((use) => use !== name && bindingsOf(use).includes(name));

  const functions = new Map<string, ts.Node[]>();
  let isIndexed = false;
  /** The members of all classes and object literals with this name. */
  const membersNamed = (name: string) => {
    const visit = (node: ts.Node): void => {
      if ((ts.isClassElement(node) || ts.isObjectLiteralElementLike(node)) && node.name) {
        const key = node.name.getText();
        functions.set(key, [...(functions.get(key) ?? []), node]);
      }
      ts.forEachChild(node, visit);
    };
    if (!isIndexed) sources.forEach(visit);
    isIndexed = true;
    return functions.get(name) ?? [];
  };
  /** The parameters that can get the argument of a call, or undefined if other code can get it. */
  const takers = (arg: ts.Node): ts.ParameterDeclaration[] | undefined => {
    const call = arg.parent;
    if (!ts.isCallExpression(call) && !ts.isNewExpression(call)) return;
    const at = call.arguments?.indexOf(arg as ts.Expression) ?? -1;
    if (at < 0 || call.arguments!.slice(0, at).some(ts.isSpreadElement)) return;
    const code = checker.getResolvedSignature(call)?.declaration;
    const callee = unwrap(call.expression);
    const found = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(callee) ? callee.name : callee);
    const symbol = found && found.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;
    const named = symbol?.valueDeclaration;
    if (!code || (!named && callee.kind !== ts.SyntaxKind.SuperKeyword)) return;
    const initial = (node: ts.Node) =>
      (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) &&
      node.initializer
        ? unwrap(node.initializer)
        : node;
    let bodies: ts.Node[];
    if (ts.isConstructorDeclaration(code)) bodies = !named || ts.isClassLike(named) ? [code] : [];
    else if (ts.isPropertyAccessExpression(callee) && named && !ts.isVariableDeclaration(named))
      bodies = ts.isFunctionDeclaration(named) ? [named] : membersNamed(callee.name.text).map(initial);
    else {
      const constant = named && ts.isVariableDeclaration(named) && ts.getCombinedNodeFlags(named) & ts.NodeFlags.Const;
      bodies = named && (ts.isFunctionDeclaration(named) || constant) ? [initial(named)] : [];
    }
    const params = bodies.map((body) =>
      ts.isFunctionLike(body) && 'body' in body && body.body ? body.parameters[at] : undefined,
    );
    if (!params.length || params.some((p) => !p || !ts.isParameter(p))) return;
    return params as ts.ParameterDeclaration[];
  };
  const harmless = new Map<ts.Node, boolean>();
  /** Whether no code stores in the array through this variable or gives it another name through which code can do so. */
  const isOnlyRead = (declared: ts.ParameterDeclaration | ts.VariableDeclaration): boolean => {
    const { name } = declared;
    const known = harmless.get(declared);
    if (known !== undefined) return known;
    if (!ts.isIdentifier(name) || (ts.isParameter(declared) && (declared.dotDotDotToken || declared.modifiers)))
      return false;
    // A function that calls itself adds no other use.
    harmless.set(declared, true);
    const result = usesOf(name).every(isRead);
    harmless.set(declared, result);
    return result;
  };
  const isRead = (use: ts.Expression): boolean => {
    if (changed(use)) return false;
    const node = outer(use) as ts.Expression;
    const { parent } = node;
    if (ts.isElementAccessExpression(parent)) return parent.expression === node;
    if (ts.isPropertyAccessExpression(parent)) {
      const call = parent.parent;
      if (parent.name.text === 'length') return true;
      const most = reading.get(parent.name.text);
      if (most === undefined || !ts.isCallExpression(call) || call.expression !== parent) return false;
      return call.arguments.every((arg) => {
        const type = checker.getTypeAtLocation(arg);
        const takesFew = type.getCallSignatures().every(({ parameters }) => {
          const last = parameters.at(-1)?.valueDeclaration;
          return parameters.length <= most && !(last && ts.isParameter(last) && last.dotDotDotToken);
        });
        return takesFew && !(most && isAny(type));
      });
    }
    if (ts.isSpreadElement(parent) || ts.isTypeOfExpression(parent) || ts.isPrefixUnaryExpression(parent)) return true;
    if (ts.isForOfStatement(parent)) return parent.expression === node;
    if (ts.isIfStatement(parent) || ts.isExpressionStatement(parent)) return true;
    if (ts.isBinaryExpression(parent)) return /^[!=]==?$/.test(parent.operatorToken.getText());
    if (ts.isVariableDeclaration(parent)) return isOnlyRead(parent);
    if (!ts.isCallExpression(parent) && !ts.isNewExpression(parent)) return false;
    // A library function such as `console.log` or `Array.isArray` stores nothing in an argument of the type `any`.
    const type = checker.getContextualType(node);
    if (builtIn(checker.getResolvedSignature(parent)?.declaration)) {
      const changing = ts.isCallExpression(parent) && reflected(parent) && parent.arguments[0] === node;
      return !!type && !changing && (isAny(type) || !elementsOf(type, checker, true).length);
    }
    return !!takers(node)?.every(isOnlyRead);
  };
  /** Whether a local variable holds a new array, and this expression alone gives it to other code. */
  const isOnlyName = (value: ts.Expression) => {
    const name = ts.isIdentifier(value) ? bindingOf(value) : undefined;
    const from = name?.parent;
    if (!from || !ts.isVariableDeclaration(from) || !from.initializer || !isNew(from.initializer, checker))
      return false;
    if (reassigned(name) || !ts.findAncestor(from, ts.isFunctionLike)) return false;
    return usesOf(name).every((use) => {
      const { parent } = use;
      if (use === value || ts.isSpreadElement(parent)) return true;
      if (ts.isElementAccessExpression(parent)) return parent.expression === use;
      if (ts.isForOfStatement(parent)) return parent.expression === use;
      return ts.isPropertyAccessExpression(parent) && (parent.name.text === 'length' || changers.has(parent.name.text))
        ? parent.name.text !== 'fill'
        : isRead(use);
    });
  };

  const findWidenings = () => {
    const found: Widening[] = [];
    type Pair = Omit<Widening, 'node'>;
    const compared = new Map<ts.Type, Map<ts.Type, Pair[]>>();
    /** Each part of the two types where the one has an array and the other one has wider elements there. */
    const compare = (given: ts.Type, wanted: ts.Type): Pair[] => {
      const known = compared.get(given) ?? new Map<ts.Type, Pair[]>();
      compared.set(given, known);
      const before = known.get(wanted);
      if (before) return before;
      const pairs: Pair[] = [];
      known.set(wanted, pairs);
      const seen = new Map<ts.Type, Set<ts.Type>>();
      const queue = [{ own: given, as: wanted, depth: 0 }];
      for (const { own, as, depth } of queue) {
        if (own === as || isAny(own) || isAny(as) || seen.get(own)?.has(as)) continue;
        seen.set(own, (seen.get(own) ?? new Set()).add(as));
        // A type can contain itself with other type arguments, and so have no end.
        const add = (a: ts.Type | undefined, b: ts.Type | undefined) => {
          if (a && b && depth < 8) queue.push({ own: a, as: b, depth: depth + 1 });
        };
        const mine = elementsOf(own, checker);
        for (const from of mine) {
          const hides = isParameter(own) || partsOf(from).some(isParameter);
          for (const to of elementsOf(as, checker, true))
            if (!isAny(from) && !isAny(to) && (hides || !fits(to, from))) pairs.push({ from, to, hides });
          for (const to of elementsOf(as, checker)) add(from, to);
        }
        for (const b of partsOf(checker.getNonNullableType(as)))
          for (const a of partsOf(checker.getNonNullableType(own))) {
            if (a === b || !(a.flags & b.flags & ts.TypeFlags.Object) || !fits(a, b)) continue;
            // The caller gives the function an array of the type that it knows.
            for (const called of b.getCallSignatures())
              for (const real of a.getCallSignatures()) {
                called.parameters.forEach((param, i) => {
                  const to = real.parameters[i];
                  if (to) add(checker.getTypeOfSymbol(param), checker.getTypeOfSymbol(to));
                });
                add(real.getReturnType(), called.getReturnType());
              }
            const library = [a, b].map((type) => !!type.symbol?.declarations?.some(builtIn));
            if (library.includes(true)) {
              const to = argumentsOf(b, checker);
              // Any part of an array can be any part of another type, such as an `Iterable`.
              argumentsOf(a, checker).forEach((from, i) =>
                a.symbol === b.symbol ? add(from, to[i]) : to.forEach((one) => add(from, one)),
              );
              continue;
            }
            for (const field of b.getProperties()) {
              const from = a.getProperty(field.name);
              if (from && from !== field) add(checker.getTypeOfSymbol(from), checker.getTypeOfSymbol(field));
            }
          }
      }
      return pairs;
    };
    const add = (node: ts.Node, own: ts.Type, as: ts.Type | undefined, whole = true) => {
      if (!as || own === as) return;
      if (whole || !elementsOf(own, checker).length) for (const pair of compare(own, as)) found.push({ node, ...pair });
      // Only the elements can have another name.
      else
        for (const from of elementsOf(own, checker))
          for (const to of elementsOf(as, checker)) for (const pair of compare(from, to)) found.push({ node, ...pair });
    };
    /** Whether the code gives the value to a variable or a parameter through which nothing stores in the array. */
    const goesToReader = (value: ts.Expression) => {
      const node = outer(value);
      const { parent } = node;
      if (ts.isVariableDeclaration(parent)) return isOnlyRead(parent);
      return (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && !!takers(node)?.every(isOnlyRead);
    };
    const visit = (node: ts.Node): void => {
      if (ts.isTypeNode(node) || ts.isImportDeclaration(node)) return;
      ts.forEachChild(node, visit);
      if (ts.isClassLike(node))
        for (const base of node.heritageClauses?.flatMap(({ types }) => [...types]) ?? [])
          add(node, checker.getTypeAtLocation(node), checker.getTypeAtLocation(base));
      if (ts.isForOfStatement(node) && ts.isExpression(node.initializer))
        for (const from of elementsOf(checker.getTypeAtLocation(node.expression), checker))
          add(node.initializer, from, checker.getTypeAtLocation(node.initializer));
      if (ts.isSpreadElement(node) && (ts.isCallExpression(node.parent) || ts.isNewExpression(node.parent))) {
        const at = node.parent.arguments!.indexOf(node);
        for (const param of checker.getResolvedSignature(node.parent)?.parameters.slice(at) ?? []) {
          const type = checker.getTypeOfSymbolAtLocation(param, node);
          const d = param.valueDeclaration;
          const wanted = d && ts.isParameter(d) && d.dotDotDotToken ? elementsOf(type, checker) : [type];
          for (const from of elementsOf(checker.getTypeAtLocation(node.expression), checker))
            for (const to of wanted) add(node, from, to);
        }
      }
      // The name in `{ w: [1] }` is no value, but that in `{ w }` is one.
      if (!ts.isExpression(node) || (!ts.isShorthandPropertyAssignment(node.parent) && isName(node))) return;
      const whole = () => !isNew(node, checker) && !isOnlyName(node) && !goesToReader(node);
      if (ts.isAssertionExpression(node))
        add(node, checker.getTypeAtLocation(node.expression), checker.getTypeAtLocation(node), whole());
      // The parts of these have the same target.
      else if (wrapper(node) || ts.isConditionalExpression(node)) return;
      if (ts.isBinaryExpression(node) && ['??', '||', '&&', ','].includes(node.operatorToken.getText())) return;
      if (ts.isArrayLiteralExpression(node) && !node.elements.some(ts.isSpreadElement)) return;
      if (ts.isObjectLiteralExpression(node) && !node.properties.some(ts.isSpreadAssignment)) return;
      const as = checker.getContextualType(node);
      if (!as) return;
      const own = checker.getTypeAtLocation(node);
      if (own !== as) add(node, own, as, whole());
    };
    sources.forEach(visit);
    return found;
  };

  /** Whether a value comes from the same array, as in `const t = w[0]; w[0] = w[1]; w[1] = t`. */
  const isOwn = (value: ts.Expression | undefined, array: ts.Identifier): boolean => {
    const node = value && unwrap(value);
    if (!node) return false;
    if (ts.isElementAccessExpression(node)) {
      const from = unwrap(node.expression);
      return ts.isIdentifier(from) && !!bindingOf(from) && bindingOf(from) === bindingOf(array);
    }
    const name = ts.isIdentifier(node) ? bindingOf(node) : undefined;
    const declared = name?.parent;
    return !!declared && ts.isVariableDeclaration(declared) && !reassigned(name) && isOwn(declared.initializer, array);
  };
  const swaps = (place: ts.Node, array: ts.Expression) => {
    const list = unwrap(array);
    if (!ts.isIdentifier(list) || (bindingOf(list) && reassigned(bindingOf(list)!))) return false;
    const { parent } = place;
    if (ts.isArrayLiteralExpression(parent) && modifies(parent.parent) && parent.parent.left === parent) {
      const right = unwrap(parent.parent.right);
      return ts.isArrayLiteralExpression(right) && isOwn(right.elements[parent.elements.indexOf(place as never)], list);
    }
    const isPlain = ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
    return isPlain && parent.left === place && isOwn(parent.right, list);
  };
  const findStores = () => {
    const found: ElementStore[] = [];
    const visit = (node: ts.Node): void => {
      ts.forEachChild(node, visit);
      const add = (array: ts.Expression, misfit: ElementStore['misfit']) => {
        for (const type of elementsOf(checker.getTypeAtLocation(array), checker, true))
          if (!isAny(type)) found.push({ node, type, misfit });
      };
      if (ts.isElementAccessExpression(node) && literalKey(node.argumentExpression) !== 'length') {
        // A longer path such as `w[0][1] = 2` changes the inner array.
        const whole = outer(node);
        const isPlace = !ts.isElementAccessExpression(whole.parent) && !ts.isPropertyAccessExpression(whole.parent);
        if (isPlace && changed(node) && !swaps(whole, node.expression))
          add(node.expression, (target) => misfitAt(node, target));
      }
      if (!ts.isCallExpression(node)) return;
      const callee = unwrap(node.expression);
      if (ts.isPropertyAccessExpression(callee) && changers.has(callee.name.text))
        add(callee.expression, (target) => misfitAt(callee.expression, target));
      const [to, ...rest] = node.arguments;
      if (to && reflected(node) === 'assign')
        add(to, (target) => {
          const given = rest.flatMap((from) => elementsOf(checker.getTypeAtLocation(from), checker));
          const wrong = given.find((type) => !fits(type, target));
          return (
            wrong && {
              message: `Type ${checker.typeToString(wrong)} is not assignable to type ${checker.typeToString(target)}`,
            }
          );
        });
    };
    sources.forEach(visit);
    return found;
  };

  /** The types that the code gives each type parameter. */
  const findArguments = () => {
    const found = new Map<ts.Type, Set<ts.Type>>();
    const add = (parameters: readonly ts.Type[] | undefined, given: readonly ts.Type[]) =>
      parameters?.forEach((parameter, i) => {
        if (given[i] && given[i] !== parameter) found.set(parameter, (found.get(parameter) ?? new Set()).add(given[i]));
      });
    /** The generic functions that the code uses as a value, so that a call through another name can choose the types. */
    const values = new Set<ts.Node>();
    const seen = new Set<ts.Type>();
    const visit = (node: ts.Node): void => {
      ts.forEachChild(node, visit);
      if (ts.isIdentifier(node) && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
        const name = checker.getSymbolAtLocation(node);
        const symbol = name && name.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(name) : name;
        for (const code of symbol?.declarations ?? [])
          if (ts.isFunctionDeclaration(code) && code.name !== node && code.typeParameters && !isImported(node))
            values.add(code);
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const signature = checker.getResolvedSignature(node);
        const code = signature?.declaration;
        const given = signature && checker.getTypeArgumentsForResolvedSignature(signature);
        // The parameters of `new Pool(…)` are those of the class, which the type of the object has.
        if (given && code && !ts.isJSDocSignature(code) && !ts.isConstructorDeclaration(code))
          add(
            code.typeParameters?.map((one) => checker.getTypeAtLocation(one)),
            given,
          );
      }
      if (!ts.isExpression(node) && !ts.isExpressionWithTypeArguments(node)) return;
      for (const type of partsOf(checker.getTypeAtLocation(node))) {
        if (seen.has(type) || !((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference)) continue;
        seen.add(type);
        const { target } = type as ts.TypeReference;
        if (!target.symbol?.declarations?.some(builtIn))
          add(target.typeParameters, checker.getTypeArguments(type as ts.TypeReference));
      }
    };
    sources.forEach(visit);
    return { found, values };
  };
  let given: ReturnType<typeof findArguments> | undefined;
  /** The types that a type parameter can stand for, or undefined if a call through another name can choose any. */
  const standsFor = (parameter: ts.Type, seen = new Set<ts.Type>()): ts.Type[] | undefined => {
    if (seen.has(parameter)) return [];
    seen.add(parameter);
    const owner = parameter.symbol?.declarations?.[0]?.parent;
    // A class or an object can have such a function for one of an interface, whose parameter has a name of its own.
    if (!owner || !(ts.isClassLike(owner) || ts.isInterfaceDeclaration(owner) || ts.isFunctionDeclaration(owner)))
      return;
    given ??= findArguments();
    if (given.values.has(owner)) return;
    const found: ts.Type[] = [];
    for (const type of given.found.get(parameter) ?? [])
      for (const part of partsOf(type)) {
        const real = isParameter(part) ? standsFor(part, seen) : [part];
        if (!real) return;
        found.push(...real);
      }
    return found;
  };
  /** Whether an array of `type` can have elements of the type `from`. */
  const holds = (type: ts.Type, from: ts.Type) => {
    if (fits(from, type)) return true;
    const parts = partsOf(type);
    if (!parts.some(isParameter)) return false;
    const real = parts.map((part) => (isParameter(part) ? standsFor(part) : [part]));
    return partsOf(from).every((part) => real.some((types) => !types || types.some((one) => fits(part, one))));
  };
  let stores: ElementStore[] | undefined;
  let widenings: Widening[] | undefined;
  const results = new Map<ts.Type, { store: ts.Node; widening: ts.Node; message: string } | undefined>();
  /** A store that can give an array of `target` a value of another type, and where that array gets the wider type. */
  return (target: ts.Type) => {
    if (results.has(target)) return results.get(target);
    results.set(target, undefined);
    if (isAny(target) || target.flags & ts.TypeFlags.Unknown) return;
    const comes = ({ from, to, hides }: Widening) =>
      !fits(to, target) &&
      (fits(from, target) || (hides && fits(target, checker.getBaseConstraintOfType(from) ?? from)));
    for (const { node, type, misfit } of (stores ??= findStores())) {
      const wrong = misfit(target);
      if (!wrong) continue;
      const way = (widenings ??= findWidenings()).find((one) => comes(one) && holds(type, one.to));
      if (!way) continue;
      const result = { store: node, widening: way.node, message: wrong.message };
      results.set(target, result);
      return result;
    }
    return;
  };
}
