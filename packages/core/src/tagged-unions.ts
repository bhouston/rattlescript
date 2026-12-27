import ts from 'typescript';
import { aliased, arrayType, type Policy } from './declared-sorts.js';
import {
  isGeneric,
  isNullable,
  sortParts,
  sourceNames,
  type Expr,
  type Location,
  type Shape,
  type Sort,
  type When,
} from './ir.js';
import { listed, predicate } from './numeric-refinement.js';
import { elementFields, elementShape, members, recordShape, type Reading } from './records.js';
import { numeric } from './scalar.js';
import { quote } from './strings.js';
import { fail } from './unsupported.js';

// A parameter such as `{ kind: 'square'; side: bigint } | { kind: 'none' }` has an input for each field of each member.
// The input of a field that the actual member lacks has any value, so each read first proves that the tag allows it.

/** The members of a union type, also through aliases. A type that is no union is its own only member. */
function membersOf(type: ts.TypeNode, checker: ts.TypeChecker): ts.TypeNode[] {
  if (ts.isParenthesizedTypeNode(type)) return membersOf(type.type, checker);
  if (ts.isUnionTypeNode(type)) return type.types.flatMap((member) => membersOf(member, checker));
  const alias = aliased(type, checker);
  const types = alias ? membersOf(alias, checker) : [];
  return types.length > 1 ? types : [type];
}

/** The type of a field as in `scalarUnion`, or undefined if it says more than the kinds and values, as uint8 does. */
function kinds({ sort, refinement }: Shape[number], policy: Policy): string | undefined {
  if (typeof sort !== 'string' || sort === 'unknown') return refinement;
  const { base, ...nil } = sortParts(sort);
  const kind = numeric(base!) ? base === policy.defaultSort && 'number' : base;
  if (!kind || isGeneric(kind) || (refinement && !listed(refinement))) return;
  return [refinement ?? kind, nil.null && 'null', nil.undefined && 'undefined'].filter(Boolean).join('|');
}

const nilOnly = /^(null|undefined)(\|undefined)?$/;

/** The fields of a tagged union of object types, or undefined for any other type. */
export function taggedShape(type: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy): Shape | undefined {
  const types = type ? membersOf(type, checker) : [];
  if (types.length < 2) return;
  if (!types.every((member) => checker.getTypeFromTypeNode(member).flags & ts.TypeFlags.Object)) return;
  const shapes = types.map((member) => recordShape(member, checker, policy)!);
  if (shapes.includes(undefined!)) return;
  const named = (name: string) => shapes.map((shape) => shape.find((field) => field.name === name));
  const names = [...new Set(shapes.flat().map(({ name }) => name))];
  const tag = names.find((name) => {
    const fields = named(name);
    const values = fields.map((f) =>
      f && typeof f.sort === 'string' && f.sort !== 'unknown' && !isNullable(f.sort) && f.refinement
        ? listed(f.refinement)
        : undefined,
    );
    const all = values.flat();
    return (
      !all.includes(undefined) && new Set(all).size === all.length && fields.every((f) => f!.sort === fields[0]!.sort)
    );
  });
  if (!tag)
    return fail(
      type!,
      "A union of object types needs a tag, which is a field such as kind: 'square' with a different literal in each member",
    );
  const tags = named(tag).map((field) => field!.refinement!);
  const sort = named(tag)[0]!.sort as Sort;
  return [
    { name: tag, sort, refinement: tags.join('|'), tag: true },
    ...names.flatMap((name): Shape => {
      const fields = named(name);
      // A read of any other field is an error. See `recordPath`.
      if (name === tag || typeof fields.find((f) => f)!.sort !== 'string') return [];
      const alike = (given: typeof fields): Shape | undefined => {
        const field = given.find((f) => f);
        if (!field || !given.every((f) => !f || JSON.stringify(f) === JSON.stringify(field))) return;
        const values = tags.filter((_, i) => given[i]).join('|');
        return [{ ...field, ...(!given.every((f) => f) && { when: { tag, sort, values } }) }];
      };
      const same = alike(fields);
      if (same) return same;
      const cases = fields.flatMap((f, i) =>
        f ? [{ refinement: kinds(f, policy), when: { tag, sort, values: tags[i]! } }] : [],
      );
      // A type such as uint8 beside members with only null or undefined can be read in its own members.
      if (!cases.every((one): one is { refinement: string; when: When } => !!one.refinement))
        return alike(fields.map((f) => (f?.sort === 'unknown' && nilOnly.test(f.refinement!) ? undefined : f))) ?? [];
      // The type of each member says whether it can lack the field.
      const optional = fields.some((f) => f?.optional) && { optional: true as const };
      const values = cases.map(({ when }) => when.values).join('|');
      return [
        { name, sort: 'unknown', cases, ...optional, ...(!fields.every((f) => f) && { when: { tag, sort, values } }) },
      ];
    }),
  ];
}

/**
 * The fields of the elements of an array, as `elementShape` gives them, where the elements can also have a tagged
 * union as their type. Each element then has its own tag.
 */
export function elementsShape(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
): Shape | undefined {
  let element = arrayType(type, checker)?.element;
  while (element && ts.isParenthesizedTypeNode(element)) element = element.type;
  const union = element && taggedShape(element, checker, policy);
  return union ? elementFields(union, element!) : elementShape(type, checker, policy);
}

/** T for `T | null`, `?T` or an optional parameter of type T. Undefined for a union with several other members. */
export function presentType(type: ts.TypeNode | undefined, checker: ts.TypeChecker): ts.TypeNode | undefined {
  let given = type;
  while (given && (ts.isParenthesizedTypeNode(given) || ts.isJSDocNullableType(given) || ts.isJSDocOptionalType(given)))
    given = given.type;
  const { Null, Undefined } = ts.TypeFlags;
  const [object, ...others] = (given ? membersOf(given, checker) : []).filter(
    (member) => !(checker.getTypeFromTypeNode(member).flags & (Null | Undefined)),
  );
  return others.length ? undefined : object;
}

/** The fields of an object that can be null or undefined. */
export const nullableShape = (
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  reading?: Reading,
) => recordShape(presentType(type, checker), checker, policy, reading);

// A top-level interface or type alias of an object type runs no code and is
// accepted silently. Other type declarations are reported.
export function recordDeclaration(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (ts.isInterfaceDeclaration(node)) return !!node.heritageClauses || node.members.length > 0;
  try {
    if (!ts.isTypeAliasDeclaration(node)) return false;
    const policy: Policy = { mixed: false, floating: true, defaultSort: 'float64' };
    if (taggedShape(node.type, checker, policy) || members(node.type, checker)?.list.length) return true;
    return !!nullableShape(node.type, checker, policy);
  } catch {
    return false;
  }
}

/**
 * Whether a statement says with the type `never` that it cannot run, as `const x: never = s`, `s satisfies never` and
 * `return assertNever(s)` do. TypeScript decides this from the types, so the solver has to prove it.
 */
export function claimsNever(node: ts.Statement, checker: ts.TypeChecker): boolean {
  if (ts.isVariableStatement(node))
    return node.declarationList.declarations.some(
      (d) => d.initializer && (never(d.type ?? ts.getJSDocType(d), checker) || saysNever(d.initializer, checker)),
    );
  if (ts.isReturnStatement(node) && node.expression && ruledOut(node.expression, checker)) {
    // A value that fits the result can be returned as it is, with a better message if it is undefined.
    const symbol = checker.getSymbolAtLocation(node.expression);
    const result = checker.getContextualType(node.expression);
    if (!symbol || !result || !checker.isTypeAssignableTo(checker.getTypeOfSymbol(symbol), result)) return true;
  }
  return (
    (ts.isExpressionStatement(node) || ts.isReturnStatement(node) || ts.isThrowStatement(node)) &&
    !!node.expression &&
    saysNever(node.expression, checker)
  );
}

const never = (type: ts.TypeNode | undefined, checker: ts.TypeChecker) =>
  !!type && !!(checker.getTypeFromTypeNode(type).flags & ts.TypeFlags.Never);

/** Whether an expression is a variable that TypeScript has ruled out, as in the last branch over a union, or a cast to `never`. */
function ruledOut(node: ts.Expression, checker: ts.TypeChecker): boolean {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node))
    return (
      never(ts.isAsExpression(node) ? node.type : ts.getJSDocType(node), checker) || ruledOut(node.expression, checker)
    );
  return ts.isIdentifier(node) && !!(checker.getTypeAtLocation(node).flags & ts.TypeFlags.Never);
}

/** Whether an expression says so in a part that always runs. */
function saysNever(node: ts.Expression, checker: ts.TypeChecker): boolean {
  const says = (part: ts.Expression) => saysNever(part, checker);
  if (ts.isSatisfiesExpression(node) && never(node.type, checker)) return true;
  if (ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node) || ts.isVoidExpression(node))
    return says(node.expression);
  if (ts.isTemplateExpression(node)) return node.templateSpans.some((span) => says(span.expression));
  if (ts.isConditionalExpression(node)) return says(node.condition) || (says(node.whenTrue) && says(node.whenFalse));
  if (ts.isBinaryExpression(node))
    return says(node.left) || (!/^(?:&&|\|\||\?\?)=?$/.test(node.operatorToken.getText()) && says(node.right));
  // No field can be read from it, so only a cast allows this.
  if (ts.isPropertyAccessExpression(node)) return ruledOut(node.expression, checker);
  if ((!ts.isCallExpression(node) && !ts.isNewExpression(node)) || ts.isOptionalChain(node)) return false;
  const parameters = checker.getResolvedSignature(node)?.declaration?.parameters;
  // The code of a class does not know the types of the functions outside it.
  const anyway = !parameters || node.expression.getText() === 'JSON.stringify';
  return !!node.arguments?.some(
    (value, i) =>
      (parameters?.[i] && takesNever(parameters[i], checker)) || (anyway && ruledOut(value, checker)) || says(value),
  );
}

export const takesNever = (parameter: ts.Node, checker: ts.TypeChecker) =>
  !!(checker.getTypeAtLocation(parameter).flags & ts.TypeFlags.Never);

/** Whether the tag says that a field is present. */
export const present = (when: When, tag: Expr): Expr =>
  isNullable(when.sort)
    ? { kind: 'binary', op: '!=', left: tag, right: { kind: 'literal', value: null, loc: tag.loc }, loc: tag.loc }
    : predicate(when.values, tag, when.sort)!;

/** A condition on a field that counts only if the field is present. `element` names the index in an array of records. */
export function ifPresent(when: When, condition: Expr, element?: string): Expr {
  const { loc } = condition;
  const tag: Expr = element
    ? { kind: 'index', name: when.tag, index: { kind: 'var', name: element, loc }, loc }
    : { kind: 'var', name: when.tag, loc };
  const absent: Expr = { kind: 'unary', op: '!', operand: present(when, tag), loc };
  return { kind: 'binary', op: '||', left: absent, right: condition, loc };
}

/** The values of a tag, for a message. */
export const tagValues = ({ values }: When) =>
  listed(values)!
    .map((value) => (typeof value === 'bigint' ? value + 'n' : JSON.stringify(value)))
    .join(' or ');

/** Whether the tag has one of the values, given the tag as a counterexample shows it. */
export const shows = ({ sort, values }: When, tag: string) =>
  isNullable(sort)
    ? tag !== 'null' && tag !== 'undefined'
    : listed(values)!.some(
        (value) =>
          (typeof value === 'string' ? quote(value.split('').map((c) => c.charCodeAt(0))) : String(value)) === tag,
      ) ||
      (tag === '-0' && listed(values)!.includes(0));

/** A value that can be used only where `test` holds. */
/** The message for a read of a value that can be missing. */
export const canBe = (name: string, sort: Sort) => {
  const nil = sortParts(sort);
  // The checker gives a name to a value without one.
  return `${name.startsWith('#') ? 'This value' : sourceNames(name)} can be ${[nil.null && 'null', nil.undefined && 'undefined'].filter(Boolean).join(' or ')}`;
};

export function checked(name: string, value: Expr, test: Expr, message: string, loc: Location): Expr {
  const trivial: Expr = { kind: 'literal', value: true, loc };
  return { kind: 'binding', name, value: trivial, check: { expr: test, message }, body: value, loc };
}

/** A conditional with a branch that says that it cannot run is the other branch, once the test is proved. */
export function onlyBranch(node: ts.ConditionalExpression, checker: ts.TypeChecker) {
  if (saysNever(node.whenFalse, checker)) return { value: node.whenTrue, holds: true };
  if (saysNever(node.whenTrue, checker)) return { value: node.whenFalse, holds: false };
  return undefined;
}
