import ts from 'typescript';
import { arrayType, nilOf, type Policy } from './declared-sorts.js';
import {
  isGeneric,
  isNullable,
  nullable,
  sortParts,
  sourceNames,
  withIndexes,
  type Expr,
  type Location,
  type Nullable,
  type Shape,
  type Sort,
  type Param,
  type When,
  listed,
  predicate,
} from '@verifyscript/ir';
import {
  elementFields,
  elementShape,
  genericUnionShapes,
  maybeElement,
  members,
  membersOf,
  pairShape,
  presentType,
  recordShape,
  type Reading,
} from './records.js';
import { numeric } from './scalar.js';
import { fail } from './unsupported.js';
import { marker } from './contract-expression.js';
import { commentType } from './syntax.js';

// A parameter such as `{ kind: 'square'; side: bigint } | { kind: 'none' }` has an input for each field of each member.
// The input of a field that the actual member lacks has any value, so each read first proves that the tag allows it.

/** The type of a field as in `scalarUnion`, or undefined if it says more than the kinds and values, as uint8 does. */
function kinds({ sort, refinement }: Shape[number], policy: Policy): string | undefined {
  if (typeof sort !== 'string' || sort === 'unknown') return refinement;
  const { base, ...nil } = sortParts(sort);
  const kind = numeric(base!) ? base === policy.defaultSort && 'number' : base;
  if (!kind || isGeneric(kind) || (refinement && !listed(refinement))) return;
  return [refinement ?? kind, nil.null && 'null', nil.undefined && 'undefined'].filter(Boolean).join('|');
}

const nilOnly = /^(null|undefined)(\|undefined)?$/;

/** The fields of the arrays in a union of arrays with fixed lengths. The length is the tag, so each needs another one. */
function pairShapes(types: ts.TypeNode[], checker: ts.TypeChecker, policy: Policy): Shape[] | undefined {
  // See `partPair` for why these know no array with a fixed length.
  if (types.length < 2 || policy.method || policy.changes) return;
  if (!types.every((type) => checker.isTupleType(checker.getTypeFromTypeNode(type)))) return;
  const shapes = types.map((type) => pairShape(type, checker, policy) ?? []);
  if (new Set(shapes.map(({ length }) => length)).size < shapes.length)
    fail(types[0]!, 'A union of arrays with a fixed length needs another length in each member');
  return shapes.map((shape) => [{ name: 'length', sort: 'number', refinement: String(shape.length) }, ...shape]);
}

/**
 * The fields of a union of object types without a tag, as in `{ x: number; native: boolean } | { x: number }`. The type
 * says nothing about a field that a member does not declare, so its value can be anything. TypeScript allows a read of it
 * after a test such as `'native' in event`.
 */
const mixed = (shapes: Shape[], names: string[], policy: Policy): Shape =>
  names.flatMap((name): Shape => {
    const fields = shapes.map((shape) => shape.find((field) => field.name === name));
    const [first] = fields;
    if (first && fields.every((f) => JSON.stringify(f) === JSON.stringify(first))) return [first];
    // An object in such a field has no input, so a read of it is an error. See `recordPath`.
    if (fields.some((f) => f && typeof f.sort !== 'string')) return [];
    const all = fields.map((f) => f && !f.optional && kinds(f, policy));
    const refinement = all.every(Boolean) && [...new Set(all)].join('|');
    return [
      {
        name,
        sort: 'unknown',
        ...(refinement ? { refinement } : { optional: true }),
        ...(fields.some((field) => !field || field.optional) && { absentInMember: true as const }),
      },
    ];
  });

/** The fields of a tagged union of object types, or undefined for any other type. With `nil`, null and undefined can be beside them. */
export function taggedShape(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  nil = false,
  around?: Reading,
  splitFields = false,
): Shape | undefined {
  const { Null, Undefined } = ts.TypeFlags;
  const types = (type ? membersOf(type, checker) : []).filter(
    (member) => !nil || !(checker.getTypeFromTypeNode(member).flags & (Null | Undefined)),
  );
  const shapes =
    types.length === 1
      ? genericUnionShapes(types[0]!, checker, policy, around)
      : types.every((member) => checker.getTypeFromTypeNode(member).flags & ts.TypeFlags.Object)
        ? (pairShapes(types, checker, policy) ?? types.map((member) => recordShape(member, checker, policy, around)!))
        : undefined;
  if (!shapes || shapes.length < 2) return;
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
  if (!tag && !names.some((name) => named(name).every((f) => f?.refinement && !f.optional && listed(f.refinement))))
    return mixed(shapes, names, policy);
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
      if (name === tag) return [];
      const alike = (given: typeof fields): Shape | undefined => {
        const field = given.find((f) => f);
        if (!field || !given.every((f) => !f || JSON.stringify(f) === JSON.stringify(field))) return;
        const values = tags.filter((_, i) => given[i]).join('|');
        return [{ ...field, ...(!given.every((f) => f) && { when: { tag, sort, values } }) }];
      };
      const same = alike(fields);
      if (same) return same;
      // A scalar z and the leaves z.q of a required object occupy disjoint inputs.
      // Keep each half guarded by its own tag, including in caller projections.
      if (splitFields && fields.every((f) => !f || (!f.optional && !f.nil && !f.array && !f.when))) {
        const scalar = alike(fields.map((f) => (typeof f?.sort === 'string' ? f : undefined)));
        const object = alike(fields.map((f) => (typeof f?.sort === 'object' ? f : undefined)));
        if (scalar && object) return [...scalar, ...object];
      }
      // A read of such a field is an error. See `recordPath`.
      if (fields.some((f) => f && typeof f.sort !== 'string')) return [];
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

/** Lets a field of an object have a tagged union as its type. No member of that union can have one in turn. */
export const withUnions = (checker: ts.TypeChecker, policy: Policy): Pick<Reading, 'unions'> => ({
  unions: (type, around, nil) => taggedShape(type, checker, policy, nil, around),
});

/**
 * The fields of the elements of an array, as `elementShape` gives them, where the elements can also have a tagged
 * union as their type. Each element then has its own tag.
 */
export function elementsShape(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  lengths?: () => Set<string>,
  unions = true,
): Shape | undefined {
  let element = arrayType(type, checker)?.element;
  while (element && ts.isParenthesizedTypeNode(element)) element = element.type;
  const union = element && taggedShape(element, checker, policy, true);
  if (!union)
    return elementShape(type, checker, policy, {
      ...(lengths && { lengths }),
      ...(unions && withUnions(checker, policy)),
    });
  const fields = elementFields(union, element!);
  const nil = nilOf(checker.getTypeFromTypeNode(element!));
  return nil.null || nil.undefined ? maybeElement(fields, nullable('boolean', nil) as Nullable) : fields;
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
      (d) => d.initializer && (never(d.type ?? commentType(d), checker) || saysNever(d.initializer, checker)),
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
      never(ts.isAsExpression(node) ? node.type : commentType(node), checker) || ruledOut(node.expression, checker)
    );
  return ts.isIdentifier(node) && !!(checker.getTypeAtLocation(node).flags & ts.TypeFlags.Never);
}

/** A call to a plain throwing helper must be proved unreachable, like an explicit throw. */
export function throwingHelper(node: ts.Node, checker: ts.TypeChecker): boolean {
  return (
    (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)) &&
    !node.asteriskToken &&
    !node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) &&
    node.type?.kind === ts.SyntaxKind.NeverKeyword &&
    !!node.body &&
    ts.isBlock(node.body) &&
    !!node.body.statements.length &&
    ts.isThrowStatement(node.body.statements.at(-1)!) &&
    node.body.statements
      .slice(0, -1)
      .every(
        (s) =>
          ts.isExpressionStatement(s) &&
          ts.isCallExpression(s.expression) &&
          marker(checker, s.expression) === 'ensures',
      )
  );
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
  const declaration = checker.getResolvedSignature(node)?.declaration;
  if (declaration && throwingHelper(declaration, checker)) return true;
  const parameters = declaration?.parameters;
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

/**
 * A condition on an input that counts only where the input has a value: `when` says so, and the tag of `when` can be an
 * input that has a value only sometimes too. In an array of records, each element has its own tag.
 */
export function wherePresent(when: When | undefined, condition: Expr, inputs: readonly Param[] = []): Expr {
  if (!when) return condition;
  const each = when.tag.includes('[]') && condition.kind === 'quantifier';
  const expr = each
    ? { ...condition, body: ifPresent(when, condition.body, condition.name) }
    : ifPresent(when, condition);
  return wherePresent(inputs.find(({ name }) => name === when.tag)?.when, expr, inputs);
}

/** The values of a tag, for a message. */
export const tagValues = ({ sort, values }: When) =>
  sort === 'unknown'
    ? values === 'NonCallableObject'
      ? 'a non-callable object'
      : values === 'object'
        ? 'an object'
        : 'an array'
    : listed(values)!
        .map((value) => (typeof value === 'bigint' ? value + 'n' : JSON.stringify(value)))
        .join(' or ');

/** The text for the name of a field, without that of an array which has none in the source. */
export const shown = (name: string) => withIndexes(sourceNames(name).replace(/^#[^.]*\./, ''));

/** The message for a read of a value that can be missing. */
export const canBe = (name: string, sort: Sort) => {
  const nil = sortParts(sort);
  const text = shown(name);
  // The checker gives a name to a value without one.
  return `${text.startsWith('#') ? 'This value' : text} can be ${sort === 'unknown' ? 'a value that is not an array' : [nil.null && 'null', nil.undefined && 'undefined'].filter(Boolean).join(' or ')}`;
};

/** What to report for a read of a field that its object may not have. */
export const onlyIf = (name: string, when: When) =>
  isNullable(when.sort)
    ? canBe(when.tag, when.sort)
    : `${shown(name)} can be read only if ${shown(when.tag)} is ${tagValues(when)}`;

/** A value that can be used only where `test` holds. */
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
