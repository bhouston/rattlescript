import ts from 'typescript';
import { checksOf } from './checked-values.js';
import { modifies } from './field-types.js';
import { platformFile } from './library.js';
import { isAccess, isPattern, literalKey, memberKey, storing, unwrap, wrapper } from './module-writes.js';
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
/** A value that code gives a variable, or the member `at` of the object in it. */
type Flow = Given & {
  at: readonly string[];
  /** The place of an argument in the list of a rest parameter, if it is known. */
  index?: number | undefined;
  /** Whether the code copies only the members of the value, as `Object.assign` does. */
  members?: boolean;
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

/**
 * The variable at the start of an expression such as `q.a[0].b`, or the field with a Map or a Set, with the names of the
 * members after it.
 */
function rootOf(value: ts.Expression, checker: ts.TypeChecker) {
  const at: string[] = [];
  let node = unwrap(value);
  for (; isAccess(node); node = unwrap(node.expression)) {
    const field = ts.isPropertyAccessExpression(node) && checker.getSymbolAtLocation(node.name)?.valueDeclaration;
    if (field && collection.test(checker.getTypeAtLocation(node).symbol?.name)) return { d: field, at };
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
  if (ts.isTypeReferenceNode(type) && checker.getTypeAtLocation(type).flags & ts.TypeFlags.TypeParameter) return true;
  return !!ts.forEachChild(type, (child) => ts.isTypeNode(child) && isGeneric(child, checker));
}

type Code = ts.FunctionLikeDeclaration & { body: ts.Node };
const hasBody = (node: ts.Node | undefined): node is Code =>
  !!node && ts.isFunctionLike(node) && 'body' in node && !!node.body;

/** The values that a function returns. */
function returned({ body }: Code): ts.Expression[] {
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
    more: Pick<Flow, 'index' | 'members'> = {},
  ) => {
    const id = to && [idOf(to), idOf(given.value), given.from, '', at, '', more.index].join();
    if (!to || !id || seen.has(id)) return;
    seen.add(id);
    flows.set(to, [...(flows.get(to) ?? []), { ...given, at, ...more }]);
    count++;
  };
  const overrides = new Map<string, Code[]>();
  for (const cls of files.flatMap(derivedClasses))
    for (const m of cls.members) {
      const name = hasBody(m) && m.name && memberKey(m.name as ts.PropertyName);
      if (name) overrides.set(name, [...(overrides.get(name) ?? []), m as Code]);
    }

  /** The functions that an expression can hold. */
  const functionsOf = (given: ts.Expression, visited = new Set<ts.Node>()): Code[] => {
    const node = unwrap(given);
    if (visited.has(node)) return [];
    visited.add(node);
    if (hasBody(node)) return [node];
    const name = ts.isIdentifier(node) ? node : ts.isPropertyAccessExpression(node) ? node.name : undefined;
    const d = name && ts.isIdentifier(name) ? declarationOf(name, checker) : undefined;
    if (!d) return [];
    const own = (d as { initializer?: ts.Expression }).initializer;
    const inner = [...(own ? [own] : []), ...(flows.get(d) ?? []).map(({ value }) => value)];
    const written = checker.getSymbolAtLocation(name!)?.declarations?.filter(hasBody) ?? (hasBody(d) ? [d] : []);
    const cls = d.parent;
    const others = ts.isClassLike(cls)
      ? (overrides.get(name!.text) ?? []).filter(
          ({ parent }) => ts.isClassLike(parent) && parent !== cls && mayDerive(parent, cls, checker),
        )
      : [];
    return [
      ...(hasBody(d) ? [d] : []),
      ...written,
      ...others,
      ...inner.flatMap((value) => functionsOf(value, visited)),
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
  };
  const pass = (node: ts.CallExpression | ts.NewExpression) => {
    const args = [...(node.arguments ?? [])];
    const { library, code } = calledBy(node);
    for (const { parameters } of code)
      for (const [i, arg] of args.entries())
        for (const [j, p] of parameters.entries())
          // A list can give a value to each parameter from there on.
          if (j === i || (j < i && p.dotDotDotToken) || (j > i && args.slice(0, i + 1).some(ts.isSpreadElement))) {
            const isKnown = p.dotDotDotToken && !args.slice(0, i + 1).some(ts.isSpreadElement);
            add(p, { value: spreadOf(arg), from: [] }, [], { index: isKnown ? i - j : undefined });
          }
    if (!library) return;
    const [receiver] = receiverOf(node);
    const name = isAccess(node.expression) && ts.isPropertyAccessExpression(node.expression) && node.expression.name;
    const first = name ? adding.get(name.text) : undefined;
    const copies = name && name.text === 'assign' && receiver?.getText() === 'Object';
    const target = first !== undefined ? receiver : copies ? args[0] : undefined;
    const to = target && rootOf(target, checker);
    if (to)
      for (const arg of args.slice(first ?? 1))
        add(to.d, { value: spreadOf(arg), from: [] }, to.at, { members: !!copies });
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
  files.forEach(collect);
  let before: number;
  // A function that a parameter holds is known only after the calls that pass it.
  do {
    before = count;
    calls.forEach(pass);
  } while (count > before);

  /** A read of a value, or of what a path of members reads from it. */
  type Read = readonly [value: ts.Expression | ts.BindingPattern, path: readonly string[]];
  const partsOf = (type: ts.Type) => (type.isUnion() ? type.types : [type]);
  const related = (a: ts.Type, b: ts.Type) => {
    const [first, second] = [a, b].map((type) => checker.getBaseTypeOfLiteralType(type));
    return checker.isTypeAssignableTo(first!, second!) || checker.isTypeAssignableTo(second!, first!);
  };
  const typeOf = (node: ts.Node) => checker.getNonNullableType(checker.getTypeAtLocation(node));
  const nothing =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.ESSymbolLike |
    ts.TypeFlags.Void |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Null;
  /** How many members a path can read from a value of a type: none if the type shows that the first one is not there. */
  const depthOf = (type: ts.Type, name: string, level = 0): number => {
    if (type.isUnion()) return Math.max(...type.types.map((part) => depthOf(part, name, level)));
    if (type.flags & nothing) return 0;
    const member = checker.getPropertyOfType(type, name);
    // ponytail: a type that contains itself has no longest path, so this follows four members, and two of a package.
    if (member) return member.declarations?.some((d) => !d.getSourceFile().isDeclarationFile) ? 4 : 2;
    const inside = type.getNumberIndexType() ?? type.getStringIndexType();
    if (inside) return level < 5 ? depthOf(inside, name, level + 1) : 0;
    const own = !!type.symbol?.declarations?.some((d) => !platformFile(d.getSourceFile()));
    // ponytail: the type any and a Map can have each member, so this follows two there.
    return own && checker.getPropertiesOfType(type).length ? 0 : 2;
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
  /** The reads of a member whose name is not known, or of an element. */
  const anyMember = (value: ts.Expression, path: readonly string[]): Read[] => [
    [value, path],
    ...checker
      .getPropertiesOfType(typeOf(value))
      .filter((member) => !declaredInPlatform(member))
      .map(({ name }): Read => [value, [name, ...path]]),
  ];
  /** Whether a name is only a key of a dictionary, and no member of its type. */
  const inDictionary = (type: ts.Type, name: string) =>
    !checker.getPropertyOfType(type, name) && !!type.getStringIndexType();
  /** Why a path of members reads `undefined` from a value, because a copy of the members of another one can put it there. */
  const lost = (node: ts.Expression, [name, ...rest]: readonly string[], isDefined: boolean) => {
    if (name === undefined || rest.length) return;
    const found = lostMembers(node, checker).get(name);
    if (found && !(isDefined && found.unset)) return `${found.message}, ${placeOf(node)}`;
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
  /** What a declaration gives the variable of a name, and what other code does. */
  const givenToVariable = (d: ts.Declaration, path: readonly string[]): Read[] => {
    const own = (flows.get(d) ?? [])
      // A read of the whole object also reads the member.
      .filter(({ at }) => at.every((name, i) => i >= path.length || name === path[i]))
      .map(({ at, value, from }): Read => [value, [...from, ...path.slice(at.length)]]);
    if (ts.isVariableDeclaration(d)) {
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
  /** The places that a read can get its value from. */
  const sourcesOf = (node: ts.Node, path: readonly string[]): Read[] => {
    const all = (...values: ts.Expression[]) => values.map((value): Read => [value, path]);
    if (ts.isAwaitExpression(node) || ts.isSpreadElement(node)) return all(node.expression);
    if (ts.isConditionalExpression(node)) return all(node.whenTrue, node.whenFalse);
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.getText();
      if (operator === ',' || storing.has(operator)) return all(node.right);
      // A sum with a text is a text whatever the other value is.
      const isText = !!(checker.getTypeAtLocation(node).flags & ts.TypeFlags.StringLike);
      return ['??', '||', '&&'].includes(operator) || (operator === '+' && !isText) ? all(node.left, node.right) : [];
    }
    if (ts.isArrayLiteralExpression(node)) return all(...node.elements);
    if (ts.isObjectLiteralExpression(node)) {
      const [name, ...rest] = path;
      const found: Read[] = [];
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
        found.push(...values.map((value): Read => [value, rest]));
        if (name !== undefined && key === name) break;
      }
      return found;
    }
    if (ts.isCallExpression(node)) {
      const { declared, code } = calledBy(node);
      if (code.length) return all(...code.flatMap(returned));
      if (!isGeneric(declared?.type, checker)) return [];
      const [first] = node.arguments;
      if (first && /^Object\.(values|entries)$/.test(node.expression.getText())) return anyMember(first, path);
      return all(
        ...receiverOf(node),
        ...node.arguments.filter((arg) => !hasBody(unwrap(arg))),
        ...node.arguments.flatMap((arg) => functionsOf(spreadOf(arg))).flatMap(returned),
      );
    }
    if (ts.isNewExpression(node)) return calledBy(node).library ? all(...(node.arguments ?? [])) : [];
    if (ts.isIdentifier(node)) {
      const d = declarationOf(node, checker);
      return d ? givenToVariable(d, path) : [];
    }
    if (!isAccess(node)) return [];
    const key = ts.isPropertyAccessExpression(node) ? node.name.text : literalKey(node.argumentExpression);
    const given = ts.isElementAccessExpression(node) ? argumentsAt(node) : undefined;
    if (given) return given.map(({ value, from }): Read => [value, [...from, ...path]]);
    const isElement = ts.isElementAccessExpression(node) && !ts.isStringLiteralLike(node.argumentExpression);
    if (isElement || key === undefined || inDictionary(typeOf(node.expression), key))
      return anyMember(node.expression, path);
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
      ...added.map(({ value, from }): Read => [value, [...from, ...path]]),
      ...all(...(getters ?? []).flatMap(returned)),
    ];
  };

  /** Whether any member can be lost. */
  const membersLost = (node: ts.Expression) => {
    const d = ts.isIdentifier(node) ? declarationOf(node, checker) : undefined;
    return lostMembers(node, checker).size > 0 || !!(d && flows.get(d)?.some(({ members }) => members));
  };
  const origins = new Map<ts.Expression, ts.Expression[]>();
  /** The expressions that give a value, on the way from its origin to a place. */
  const originsOf = (value: ts.Expression): ts.Expression[] => {
    const cached = origins.get(value);
    if (cached) return cached;
    const found: ts.Expression[] = [];
    const reads: Read[] = [[value, []]];
    const visited = new Set<string>();
    for (const [given, path] of reads) {
      const node = ts.isExpression(given) ? unwrap(given) : given;
      const id = [idOf(node), ...path].join();
      if (visited.has(id) || (path.length && path.length > depthOf(typeOf(node), path[0]!))) continue;
      visited.add(id);
      if (!path.length && ts.isExpression(node)) found.push(node);
      reads.push(...sourcesOf(node, path));
    }
    origins.set(value, found);
    return found;
  };

  const copied = (
    wrong: WrongField,
    /** Whether a class has a field of a name that some code gives a value of another type, also in an object in it. */
    hasWrong: (name: string) => boolean,
  ) => {
    const harmless = new Set<ts.Node>();
    /** Whether a value can come from such a field, whatever the objects are. This is fast, and seldom true. */
    const canCopy = (value: ts.Expression, from: readonly string[]) => {
      if (from.some(hasWrong)) return true;
      const nodes = new Set<ts.Node>([value]);
      for (const given of nodes) {
        const node = ts.isExpression(given) ? unwrap(given) : given;
        if (harmless.has(node)) continue;
        if (ts.isExpression(node) && membersLost(node)) return true;
        for (const [next, path] of sourcesOf(node, [])) {
          if (path.some(hasWrong)) return true;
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
        for (const next of sourcesOf(node, path))
          reads.push({
            read: next,
            isDefined: isDefined || !!checked || (!path.length && replacesMissing(node, next[0])),
          });
      }
      for (const id of visited) clean.add(id);
    };
  };
  return { copied, originsOf };
}
