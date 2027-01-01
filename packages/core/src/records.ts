import ts from 'typescript';
import {
  classProblem,
  fieldProblem,
  isClassField,
  memberName,
  missingMember,
  shapeStore,
  type ClassField,
} from './class-fields.js';
import {
  aliased,
  anything,
  arraySort,
  arrayType,
  mapShape,
  setSort,
  declared,
  generic,
  hasDate,
  isDate,
  hidesNumeric,
  knownSort,
  literalValues,
  nilIn,
  nilOf,
  onlyNil,
  plain,
  primitive,
  refuseObjects,
  refuseRestricted,
  scalarAnnotation,
  canBeFalse,
  isRegExp,
  scalarUnion,
  scalarSort,
  takesScalar,
  type Policy,
} from './declared-sorts.js';
import type { ArraySort, Expr, Field, Location, Nullable, Shape, Sort } from '@verifyscript/ir';
import {
  elementSort,
  isArray,
  isGeneric,
  isNullable,
  isPair,
  holdsPair,
  nullable,
  sortParts,
  numericRefinement,
  numericSort,
  arrayInputs,
  inputsOf,
  leaves,
  objectLeaves,
} from '@verifyscript/ir';
import { strip } from './inner-functions.js';
import { numericAnnotationName } from './jsdoc-numeric.js';
import { platformFile } from './library.js';
import { builtIn } from './extensions.js';
import { webType } from './patches.js';
import { dateHint, fail as unsupported, location, Unsupported } from './unsupported.js';
import { namedConstant, valueSymbol, type Constants } from './module-scope.js';
import { frozenValue } from './constant-tables.js';
import { asDeclared, sameForEachKey } from './property-origin.js';
import { onlyArrays, readKeys, type Keys } from './read-keys.js';
import { namesOf } from './scopes.js';
import { commentType, commentReturnType } from './syntax.js';

type Fail = (node: ts.Node, reason: string) => never;

// A type such as uint8 restricts its sort. Lowering turns this into a premise
// for a parameter field and an obligation for a result field.
function refined(type: string | undefined, sort?: Sort) {
  return type && numericRefinement(type, '', { file: '', line: 0, column: 0 }, false, sort) ? { refinement: type } : {};
}

/** A member of an object type or class. A utility type such as Partial<T> can change what its declaration says. */
interface Member {
  /** `Record<K, T>` and `{ [P in K]: T }` stand for their keys, like an index signature. */
  node: ts.TypeElement | ts.ClassElement | ClassField | ts.TypeReferenceNode | ts.MappedTypeNode | ts.JSDocPropertyTag;
  optional: boolean;
  readonly: boolean;
  /** The type that TypeScript finds. It can be another one than the declaration gives, as in a generic interface. */
  type?: ts.Type;
  /** The object type that TypeScript finds the member in, with its type arguments. */
  whole?: ts.Type;
  /** The types that lead to the member. One of them can have type arguments. */
  from?: ts.TypeNode[];
  /** Whether another type can have changed the declared type, which TypeScript does not show for one such as uint8. */
  changed?: boolean | undefined;
  /** Why no function can read the member. */
  problem?: string | undefined;
  /** The type that says which keys there are, for an index signature in a utility type, `Record<K, T>` and a mapped type. */
  keys?: ts.Type;
}

type Data = ts.PropertySignature | ClassField | ts.JSDocPropertyTag;
const isData = (node: ts.Node): node is Data =>
  ts.isPropertySignature(node) || isClassField(node) || ts.isJSDocPropertyTag(node);

// Field paths join names with dots. Keep quoted keys to identifier segments and hyphens.
export function dataName(name: ts.Node): name is ts.Identifier | ts.StringLiteral {
  return (
    (ts.isIdentifier(name) || (ts.isStringLiteral(name) && /^[a-zA-Z_$][a-zA-Z0-9_$-]*$/.test(name.text))) &&
    name.text !== '__proto__'
  );
}

const keyName = (node: Member['node']) => {
  if (ts.isTypeReferenceNode(node) || ts.isMappedTypeNode(node)) return;
  if (!ts.isJSDocPropertyTag(node)) return memberName(node);
  // `@property {number} p.x` is in the type of the tag of `p`.
  return ts.isIdentifier(node.name) ? node.name : node.name.right;
};
/** The type of the values in an index signature, a `Record<K, T>` or a mapped type. */
const indexType = (node: Member['node']) =>
  ts.isTypeReferenceNode(node)
    ? node.typeArguments![1]
    : ts.isIndexSignatureDeclaration(node) || ts.isMappedTypeNode(node)
      ? node.type
      : undefined;

const declaredMember = (node: Member['node']): Member => ({
  node,
  optional: ts.isJSDocPropertyTag(node)
    ? node.isBracketed || (!!node.typeExpression && ts.isJSDocOptionalType(node.typeExpression.type))
    : 'questionToken' in node && !!node.questionToken,
  readonly:
    isData(node) &&
    ts.canHaveModifiers(node) &&
    !!node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword),
});

/** The type that a field declares. A class can leave it out. */
const typeOf = (prop: Data): ts.TypeNode | undefined => {
  if (!ts.isJSDocPropertyTag(prop)) return (ts.isBinaryExpression(prop) ? undefined : prop.type) ?? commentType(prop);
  const type = prop.typeExpression?.type;
  return type && ts.isJSDocOptionalType(type) ? type.type : type;
};

/** Whether TypeScript fills type arguments into the declared type of a member, or makes another type of it. */
function filled({ node, type, changed }: Member, checker: ts.TypeChecker): boolean {
  const given = type && isData(node) ? typeOf(node) : undefined;
  if (!given) return false;
  return (
    changed || checker.getNonNullableType(checker.getTypeFromTypeNode(given)) !== checker.getNonNullableType(type!)
  );
}

/** The members of the object in a field. */
function membersIn(member: Member, checker: ts.TypeChecker): Members | undefined {
  const type = typeOf(member.node as Data);
  if (!type || !filled(member, checker)) return type && members(type, checker);
  return typeMembers(checker.getNonNullableType(member.type!), type, [...member.from!, type], checker);
}

const hiddenNumeric =
  'A numeric type such as uint8 or int is unsupported as a type argument here. Declare the field with it directly';

const changedNumeric =
  'A mapped type can change a numeric type such as uint8 or int. Only Pick, Omit, Partial, Required, Readonly and a mapped type with the value T[K] keep it';

const isMember = (d: ts.Node): d is Member['node'] =>
  ts.isTypeElement(d) || ts.isClassElement(d) || isClassField(d) || ts.isJSDocPropertyTag(d);

/**
 * The type of the value in a field, and the null and undefined that a read can give instead, which `names` names. An
 * optional field that is absent reads as undefined, like one that holds undefined. A default replaces both.
 */
function fieldType(
  prop: ts.Node,
  name: string,
  type: ts.TypeNode,
  { optional, type: made }: Pick<Member, 'optional' | 'type'>,
  checker: ts.TypeChecker,
  fail: Fail,
  defaulted = false,
) {
  // Such a read would find the member of the prototype instead.
  if (optional && !defaulted && name in Object.prototype)
    fail(prop, `Every object has a member ${name}, so this field cannot be optional`);
  const nil = nilIn(type, checker, made);
  if (optional) nil.undefined = true;
  return {
    value: nil.null || nil.undefined || made ? scalarAnnotation(type)! : type,
    names: [nil.null && 'null', nil.undefined && 'undefined'].filter(Boolean).join(' and '),
    admit: (sort: Sort) => nullable(sort, { ...nil, undefined: nil.undefined && !defaulted }),
    ...(optional && !defaulted && { optional: true as const }),
  };
}

/** A named result of a trusted call can use the same scalar fields as a literal result.
 * No inherited or merged fields, and no type substitution that could change their refinements. */
export function namedResult(type: ts.TypeNode, checker: ts.TypeChecker) {
  if (!ts.isTypeReferenceNode(type) || type.typeArguments) return;
  let symbol = checker.getSymbolAtLocation(type.typeName);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  if (symbol?.declarations?.length !== 1) return;
  const declaration = symbol.declarations[0]!;
  if (platformFile(declaration.getSourceFile())) return;
  if (ts.isInterfaceDeclaration(declaration) && !declaration.heritageClauses && !declaration.typeParameters)
    return declaration;
  if (ts.isTypeAliasDeclaration(declaration) && !declaration.typeParameters && ts.isTypeLiteralNode(declaration.type))
    return declaration.type;
}

/** Flatten disjoint readonly fields, preserving the declaration of each field. */
export function intersectionFields(type: ts.IntersectionTypeNode, checker: ts.TypeChecker) {
  const fields: ts.PropertySignature[] = [];
  const names = new Set<string>();
  for (const part of type.types) {
    const record = ts.isTypeLiteralNode(part) ? part : namedResult(part, checker);
    if (!record?.members.length) return;
    for (const field of record.members) {
      if (
        !ts.isPropertySignature(field) ||
        !ts.isIdentifier(field.name) ||
        !field.type ||
        !field.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) ||
        names.has(field.name.text) ||
        field.name.text === '__proto__'
      )
        return;
      names.add(field.name.text);
      fields.push(field);
    }
  }
  return fields;
}

/** Required scalar properties of an inferred TypeScript result made by a literal at every return. */
export function inferredFields(type: ts.Type, checker: ts.TypeChecker, numeric: Sort): Field[] | undefined {
  if (!(type.flags & ts.TypeFlags.Object) || checker.getIndexInfosOfType(type).length) return;
  const fields: Field[] = [];
  for (const field of type.getProperties()) {
    const member = field.valueDeclaration;
    if (
      !member ||
      !(ts.isPropertyAssignment(member) || ts.isShorthandPropertyAssignment(member)) ||
      !ts.isIdentifier(member.name) ||
      field.name === '__proto__' ||
      field.name !== member.name.getText() ||
      field.flags & ts.SymbolFlags.Optional
    )
      return;
    const { flags } = checker.getTypeOfSymbol(field);
    const sort =
      flags & ts.TypeFlags.Number
        ? numeric
        : flags & ts.TypeFlags.String
          ? 'string'
          : flags & ts.TypeFlags.Boolean
            ? 'boolean'
            : flags & ts.TypeFlags.BigInt
              ? 'bigint'
              : undefined;
    if (!sort) return;
    fields.push({ name: field.name, sort });
  }
  return fields.length ? fields : undefined;
}

/** A fresh empty local filled directly from scalar parameters before it can be observed. */
export function filledRecord(node: ts.SignatureDeclaration, checker: ts.TypeChecker, numeric: Sort) {
  if (
    !(node.flags & ts.NodeFlags.JavaScriptFile) ||
    !ts.isFunctionDeclaration(node) ||
    !node.body ||
    node.asteriskToken ||
    node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
  )
    return;
  const result = commentReturnType(node);
  const shape = result && (aliased(result, checker) ?? result);
  if (!shape || !result || !ts.isTypeLiteralNode(shape) || !shape.members.length) return;
  const fields = jsdocFields(shape, numeric);
  if (!fields) return;
  const body = node.body.statements;
  const at = body.length - shape.members.length - 2;
  const first = body[at];
  const last = body.at(-1);
  if (
    !first ||
    !ts.isVariableStatement(first) ||
    !(first.declarationList.flags & ts.NodeFlags.Const) ||
    first.declarationList.declarations.length !== 1 ||
    !last ||
    !ts.isReturnStatement(last) ||
    !last.expression ||
    !ts.isIdentifier(last.expression)
  )
    return;
  const d = first.declarationList.declarations[0]!;
  const cast = d.initializer;
  if (
    !ts.isIdentifier(d.name) ||
    checker.getSymbolAtLocation(last.expression)?.valueDeclaration !== d ||
    !cast ||
    !ts.isParenthesizedExpression(cast) ||
    !ts.getJSDocTypeTag(cast) ||
    !ts.isObjectLiteralExpression(cast.expression) ||
    cast.expression.properties.length ||
    checker.getTypeAtLocation(cast) !== checker.getTypeFromTypeNode(result)
  )
    return;
  const values = new Map<string, ts.Identifier>();
  for (const statement of body.slice(at + 1, -1)) {
    const store = ts.isExpressionStatement(statement) && statement.expression;
    if (
      !store ||
      !ts.isBinaryExpression(store) ||
      store.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isPropertyAccessExpression(store.left) ||
      !ts.isIdentifier(store.left.expression) ||
      checker.getSymbolAtLocation(store.left.expression)?.valueDeclaration !== d ||
      !ts.isIdentifier(store.right)
    )
      return;
    const parameter = checker.getSymbolAtLocation(store.right)?.valueDeclaration;
    if (!parameter || !ts.isParameter(parameter) || parameter.parent !== node) return;
    values.set(store.left.name.text, store.right);
  }
  const type = checker.getTypeFromTypeNode(result);
  for (const { name } of fields) {
    const value = values.get(name);
    const field = type.getProperty(name);
    if (!value || !field || checker.getTypeAtLocation(value) !== checker.getTypeOfSymbol(field)) return;
  }
  return { cast, fields, first, last, values };
}

/** Scalar properties of an inline JSDoc type. Methods can also return optional fields.
 * A fresh literal cannot share mutable storage with its inputs. */
export function jsdocFields(
  type: ts.TypeNode | undefined,
  numeric: Sort,
  optional = false,
  checker?: ts.TypeChecker,
): Field[] | undefined {
  if (!type || !ts.isTypeLiteralNode(type) || !type.members.length) return;
  const fields: Field[] = [];
  const names = new Set<string>();
  for (const prop of type.members) {
    if (
      !ts.isPropertySignature(prop) ||
      !ts.isIdentifier(prop.name) ||
      !prop.type ||
      (prop.questionToken && (!optional || prop.name.text in Object.prototype)) ||
      prop.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ReadonlyKeyword) ||
      prop.name.text === '__proto__' ||
      prop.name.text !== prop.name.getText() ||
      names.has(prop.name.text)
    )
      return;
    names.add(prop.name.text);
    const sort =
      checker && numericAnnotationName(prop.type, checker) === 'float64'
        ? 'float64'
        : prop.type.kind === ts.SyntaxKind.NumberKeyword
          ? numeric
          : prop.type.kind === ts.SyntaxKind.BooleanKeyword
            ? 'boolean'
            : prop.type.kind === ts.SyntaxKind.StringKeyword
              ? 'string'
              : prop.type.kind === ts.SyntaxKind.BigIntKeyword
                ? 'bigint'
                : undefined;
    if (!sort) return;
    fields.push(
      prop.questionToken
        ? { name: prop.name.text, sort: nullable(sort, { null: false, undefined: true }), optional: true }
        : { name: prop.name.text, sort },
    );
  }
  return fields;
}

// Inline records have no aliases, index signatures, getters or inherited fields.
// A two-arm union uses a literal ok flag. Only the success arm carries data.
export function recordFields(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  numeric: Sort,
  fail: Fail,
  readNamed = false,
): Field[] | undefined {
  if (!type) return;
  const tagged = ts.isUnionTypeNode(type);
  const arms = tagged ? type.types : [type];
  const named = readNamed && !tagged ? namedResult(type, checker) : undefined;
  if (!named && !arms.some(ts.isTypeLiteralNode)) return;
  // An element of an array, or none. See `recordResult`.
  if (tagged && arms.some((arm) => arm.kind === ts.SyntaxKind.UndefinedKeyword)) return;
  if (tagged && arms.length !== 2) fail(type, 'Expected two record variants');
  const fields: Field[] = [];
  const tags = new Set<boolean>();
  for (const arm of arms) {
    const record = named ?? (ts.isTypeLiteralNode(arm) ? arm : fail(arm, 'Expected inline record type'));
    let tag: boolean | undefined;
    for (const prop of record.members) {
      if (
        !ts.isPropertySignature(prop) ||
        !ts.isIdentifier(prop.name) ||
        prop.name.text === '__proto__' ||
        !prop.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) ||
        !prop.type
      )
        return fail(prop, 'Expected a readonly data field');
      const name = prop.name.text;
      if (tagged && name === 'ok') {
        const literal = ts.isLiteralTypeNode(prop.type) && prop.type.literal.kind;
        if (literal !== ts.SyntaxKind.TrueKeyword && literal !== ts.SyntaxKind.FalseKeyword)
          return fail(prop, 'Expected a literal boolean ok tag');
        tag = literal === ts.SyntaxKind.TrueKeyword;
        tags.add(tag);
        continue;
      }
      const { value, admit, optional } = fieldType(prop, name, prop.type, declaredMember(prop), checker, fail);
      // A trusted result exposes only its projected scalar fields. A caller cannot
      // read or assume absence of an omitted object, even through a local alias.
      if (named && optional && ts.isTypeLiteralNode(value)) continue;
      const numericType = numericAnnotationName(value, checker);
      const sort =
        value.kind === ts.SyntaxKind.BigIntKeyword
          ? 'bigint'
          : value.kind === ts.SyntaxKind.NumberKeyword
            ? numeric
            : value.kind === ts.SyntaxKind.BooleanKeyword
              ? 'boolean'
              : value.kind === ts.SyntaxKind.StringKeyword
                ? 'string'
                : (numericSort(numericType) ??
                  fail(
                    prop,
                    isObject(checker.getTypeFromTypeNode(value), checker)
                      ? 'A field with an object needs a result type with a name, as in type Result = { readonly item: Item }'
                      : 'Expected a scalar field type',
                  ));
      if (fields.some((f) => f.name === name)) fail(prop, 'Duplicate record field');
      fields.push({
        name,
        sort: admit(sort),
        ...refined(numericType),
        ...(optional && { optional }),
        ...(tagged && { payload: true }),
      });
    }
    if (tagged && (tag === undefined || (!tag && record.members.length !== 1)))
      fail(arm, 'Expected a success record and a bare false ok tag');
  }
  if (!fields.length || (tagged && tags.size !== 2)) fail(type, 'Invalid record result');
  if (tagged) fields.unshift({ name: 'ok', sort: 'boolean' });
  return fields;
}

/** A field of this sort without a value. */
function missing(sort: Nullable, loc: Location): Expr {
  const value = sortParts(sort).undefined ? undefined : null;
  return { kind: 'convert', target: sort, operand: { kind: 'literal', value, loc }, loc };
}

/** A value for a field that nothing can read. Zero lies in every refined numeric type. */
export function padding(sort: Sort, loc: Location): Expr {
  if (isNullable(sort)) return missing(sort, loc);
  if (sort === 'unknown') return { kind: 'convert', target: sort, operand: padding('boolean', loc), loc };
  if (isArray(sort)) return { kind: 'elements', values: [], sort, loc };
  const value = sort === 'bigint' ? 0n : sort === 'boolean' ? false : sort === 'string' ? '' : 0;
  return { kind: 'literal', loc, value, floating: sort === 'float64' || sort === 'float32' };
}

export function recordValues(
  givenNode: ts.Expression,
  fields: Field[],
  expected: (e: ts.Expression, sort: Sort) => Expr,
  fail: Fail,
  ordered = false,
): Expr[] {
  let node = givenNode;
  // A concise arrow must put its literal in parentheses.
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (!ts.isObjectLiteralExpression(node)) return fail(node, 'Return a fresh object literal');
  const props = new Map<string, ts.Expression>();
  let lastRead = -1;
  for (const p of node.properties) {
    if (
      (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) ||
      !ts.isIdentifier(p.name) ||
      props.has(p.name.text) ||
      !fields.some((f) => f.name === p.name.getText())
    )
      return fail(p, 'Expected unique declared record fields');
    // The engine evaluates fields in signature order. A later initializer
    // can change an earlier field through a method call.
    // Moving a numeric literal past another initializer has no effect.
    const value = ts.isPropertyAssignment(p) ? p.initializer : p.name;
    if (ordered && !ts.isNumericLiteral(value)) {
      const name = p.name.text;
      const index = fields.findIndex((f) => f.name === name);
      if (index <= lastRead) return fail(p, 'Return the fields in the order of the JSDoc declaration');
      lastRead = index;
    }
    props.set(p.name.text, value);
  }
  const tag = props.get('ok');
  const ok = tag?.kind === ts.SyntaxKind.TrueKeyword;
  if (fields.some((f) => f.payload) && !ok && tag?.kind !== ts.SyntaxKind.FalseKeyword)
    fail(node, 'Return an explicit ok tag');
  return fields.map(({ name, sort, payload, optional }) => {
    const value = props.get(name);
    if (payload && !ok) {
      if (value) fail(value, 'No payload on failure');
      // Padding for merging paths. A separate obligation guards every read.
      return padding(sort, expected(tag!, 'boolean').loc);
    }
    if (!value) return optional ? missing(sort as Nullable, location(node)) : fail(node, 'Missing field ' + name);
    return expected(value, sort);
  });
}

/** The members of an object type. The node that lists them shows whether a type contains itself. */
interface Members {
  owner: ts.Node;
  list: Member[];
}

const ownMembers = (owner: ts.TypeLiteralNode | ts.InterfaceDeclaration): Members => ({
  owner,
  list: owner.members.map(declaredMember),
});

const utilities = new Set(['Pick', 'Omit', 'Partial', 'Required', 'Readonly']);

/**
 * The members that a utility type of the library makes of a record. TypeScript says which there are and which can be
 * undefined. The declaration of each still has its type, whose numeric name TypeScript does not know.
 */
function utilityMembers(type: ts.TypeReferenceNode, name: string, checker: ts.TypeChecker): Members | undefined {
  const record = members(type.typeArguments![0]!, checker);
  const whole = checker.getTypeFromTypeNode(type);
  if (!record) {
    // A finite Pick can leave all the index signatures of an intersection behind.
    // Require an explicit, unambiguous origin for every selected property.
    const argument = checker.getTypeFromTypeNode(type.typeArguments![0]!);
    if (name !== 'Pick' || !(argument.isIntersection() || argument.flags & ts.TypeFlags.TypeParameter)) return;
    const fields = checker.getPropertiesOfType(whole);
    if (
      !fields.length ||
      checker.getIndexInfosOfType(whole).length ||
      !fields.every(
        (field) =>
          field.declarations?.length === 1 &&
          ts.isPropertySignature(field.declarations[0]!) &&
          asDeclared(field, checker),
      )
    )
      return;
    const selected = foundMembers(type, whole, [type], checker);
    if (argument.flags & ts.TypeFlags.TypeParameter) {
      // T[K] can be narrower at a call. Use only the scalar upper bound
      // declared by the constraint, retaining its written numeric type.
      for (const member of selected.list) {
        const bound = member.type && checker.getBaseConstraintOfType(member.type);
        if (!bound || !knownSort(bound) || !plain(bound)) return;
        member.type = bound;
      }
    }
    return selected;
  }
  const made = new Map(checker.getPropertiesOfType(whole).map((f) => [f.name, f]));
  const list = record.list.flatMap((member): Member[] => {
    const key = keyName(member.node);
    // An index signature or a computed name stays.
    if (!key || !('text' in key)) return [{ ...member, keys: whole }];
    const field = made.get(key.text as string);
    if (!field) return [];
    return [
      {
        node: member.node,
        optional: !!(field.flags & ts.SymbolFlags.Optional),
        readonly: member.readonly || name === 'Readonly',
        type: checker.getTypeOfSymbol(field),
        whole,
        from: member.from ?? [type],
        changed: member.changed,
        problem: member.problem,
      },
    ];
  });
  return { owner: type, list };
}

const classAndInterface = (name: string) => `${name} is a class and an interface. Give one of them another name`;
const builtInObject = (name: string) => `${name} is a built-in object. Pass the values that the function needs instead`;

/** The members that TypeScript finds in an object type, also those of a base type, with their type arguments. */
function foundMembers(owner: ts.Node, type: ts.Type, from: ts.TypeNode[], checker: ts.TypeChecker): Members {
  const list = checker.getPropertiesOfType(type).flatMap((property): Member[] => {
    const [node, another] = (property.declarations ?? []).filter((d): d is ts.TypeElement => isMember(d));
    if (!node) return [];
    const { parent } = node;
    const declarations = ts.isInterfaceDeclaration(parent)
      ? checker.getSymbolAtLocation(parent.name)!.declarations!
      : [];
    const name = property.name;
    const problem = ts.isClassDeclaration(parent)
      ? classProblem(parent, checker)
      : another && isData(node)
        ? `${name} has several declarations. Declare it once`
        : declarations.some(ts.isClassLike)
          ? classAndInterface((parent as ts.InterfaceDeclaration).name.text)
          : declarations.some((d) => platformFile(d.getSourceFile()))
            ? `${name} belongs to a built-in object, so reading it can run a getter`
            : undefined;
    return [
      {
        node,
        optional: !!(property.flags & ts.SymbolFlags.Optional),
        // A mapped type can take readonly away. Its properties have no declaration of the value.
        readonly: !!property.valueDeclaration && declaredMember(node).readonly,
        type: checker.getTypeOfSymbol(property),
        whole: type,
        from,
        changed: !asDeclared(property, checker),
        problem,
      },
    ];
  });
  for (const { declaration, type: value } of checker.getIndexInfosOfType(type))
    if (declaration && ts.isIndexSignatureDeclaration(declaration))
      if (checker.getTypeFromTypeNode(declaration.type) === value) list.push(declaredMember(declaration));
  return { owner, list };
}

function interfaceMembers(
  type: ts.TypeNode,
  given: ts.Type,
  symbol: ts.Symbol,
  from: ts.TypeNode[],
  checker: ts.TypeChecker,
): Members {
  const { name, declarations } = symbol;
  const declaration = declarations!.find(ts.isInterfaceDeclaration)!;
  // A type query can name the value side of a merged symbol, e.g. typeof Space.
  // Its fields must come from the actual type, not from the namesake interface.
  const valueSide = declarations!.length > 1 && given !== checker.getDeclaredTypeOfSymbol(symbol);
  const platform = declarations!.filter((d) => platformFile(d.getSourceFile())).length;
  // Another library also adds to Date.
  if (platform && name === 'Date') unsupported(type, dateHint);
  // Its properties can be getters whose value changes, such as History.length.
  if (platform) unsupported(type, builtInObject(name));
  // The class does not set the fields of the interface.
  if (declarations!.some(ts.isClassLike)) unsupported(type, classAndInterface(name));
  if (
    !valueSide &&
    !declaration.heritageClauses &&
    !declaration.typeParameters &&
    declarations!.every((d) => d === declaration || ts.isVariableDeclaration(d))
  )
    return ownMembers(declaration);
  return foundMembers(declaration, given, from, checker);
}

/** The members of an object type that TypeScript makes of a declaration with type arguments. */
function typeMembers(
  type: ts.Type,
  node: ts.TypeNode,
  from: ts.TypeNode[],
  checker: ts.TypeChecker,
): Members | undefined {
  const symbol = type.getSymbol();
  const [declaration] = symbol?.declarations ?? [];
  if (!declaration || !(type.flags & ts.TypeFlags.Object)) return;
  if (checker.isArrayType(type) || checker.isTupleType(type)) return;
  // The type of the class itself, as in `typeof P`, has the same symbol as that of its instances.
  if (ts.isClassDeclaration(declaration) && type !== checker.getDeclaredTypeOfSymbol(symbol!)) return;
  if (ts.isInterfaceDeclaration(declaration)) return interfaceMembers(node, type, symbol!, from, checker);
  if (ts.isClassDeclaration(declaration) && !declaration.typeParameters)
    return classMembers(node, declaration, checker);
  if (!ts.isTypeLiteralNode(declaration) && !ts.isMappedTypeNode(declaration)) return;
  const found = foundMembers(declaration, type, from, checker);
  return found.list.length ? found : undefined;
}

/** What the instances of a class have, also from its base classes. */
function classMembers(type: ts.TypeNode, declaration: ts.ClassDeclaration, checker: ts.TypeChecker): Members {
  if (platformFile(declaration.getSourceFile())) unsupported(type, builtInObject(declaration.name!.text));
  const problem = classProblem(declaration, checker);
  if (problem) unsupported(type, problem);
  const list = checker
    .getPropertiesOfType(checker.getTypeAtLocation(declaration))
    // The members of a built-in base class can be getters. See `recordField`.
    .flatMap(({ valueDeclaration: d }) =>
      d && isMember(d) && !platformFile(d.getSourceFile()) ? [declaredMember(d)] : [],
    );
  return { owner: declaration, list };
}

/**
 * The members of a `ReturnType<typeof f>` that is an interface or an object type without type parameters. The
 * declaration of each member still has its numeric name, which TypeScript does not know.
 */
function resultMembers(type: ts.TypeReferenceNode, checker: ts.TypeChecker): Members | undefined {
  const result = checker.getTypeFromTypeNode(type);
  const symbol = result.getSymbol();
  const declaration = symbol?.declarations?.[0];
  if (!declaration) return;
  if (ts.isTypeLiteralNode(declaration)) return ownMembers(declaration);
  if (ts.isInterfaceDeclaration(declaration) && !declaration.typeParameters)
    return interfaceMembers(type, result, symbol, [type], checker);
}

// The members of an object type: an inline type literal, or a named interface,
// type alias or JSDoc typedef of one, also in a utility type such as Partial<T> or ReturnType<F>. A checked function only reads the object,
// and nothing else runs while it does, so each field is one stable value. This
// assumes own data properties, as checked exports enforce.
export function members(type: ts.TypeNode, checker: ts.TypeChecker): Members | undefined {
  if (ts.isTypeLiteralNode(type)) return ownMembers(type);
  if (ts.isIntersectionTypeNode(type)) {
    const fields = intersectionFields(type, checker);
    return fields && { owner: type, list: fields.map(declaredMember) };
  }
  if (ts.isJSDocTypeLiteral(type)) {
    const tags = type.jsDocPropertyTags ?? [];
    if (type.isArrayType || !tags.every(ts.isJSDocPropertyTag))
      unsupported(
        type,
        'Nested @param tags and an array of nested @property tags are unsupported. Write the fields in the type, as in {{ x: number }}',
      );
    return { owner: type, list: tags.map(declaredMember) };
  }
  // The keys of `keyof T` can take a getter or a question mark from T.
  if (ts.isMappedTypeNode(type)) {
    const { constraint } = type.typeParameter;
    if (!sameForEachKey(type) || !constraint || ts.isTypeOperatorNode(constraint)) return;
    return {
      owner: type,
      list: [{ node: type, optional: false, readonly: false, keys: checker.getTypeFromTypeNode(type) }],
    };
  }
  if (ts.isIndexedAccessTypeNode(type)) return typeMembers(checker.getTypeFromTypeNode(type), type, [type], checker);
  if (!ts.isTypeReferenceNode(type)) return;
  let symbol = checker.getSymbolAtLocation(type.typeName);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  // An unresolved name. TypeScript does not report one in a declaration file.
  if (!symbol?.declarations) return;
  const { declarations } = symbol;
  const declaration = declarations.find((d) => !ts.isVariableDeclaration(d)) ?? declarations[0]!;
  if (type.typeArguments && platformFile(declaration.getSourceFile())) {
    if (symbol.name === 'ReturnType') return resultMembers(type, checker);
    if (symbol.name === 'Extract' || symbol.name === 'NonNullable')
      return typeMembers(checker.getTypeFromTypeNode(type), type, [type], checker);
    // JSDoc also has Object<string, T>.
    if (/^(?:Record|Object)$/.test(symbol.name) && type.typeArguments.length === 2)
      return {
        owner: type,
        list: [{ node: type, optional: false, readonly: false, keys: checker.getTypeFromTypeNode(type) }],
      };
    return utilities.has(symbol.name) ? utilityMembers(type, symbol.name, checker) : undefined;
  }
  const given = checker.getTypeFromTypeNode(type);
  // A JSDoc name such as Number can resolve to the platform interface,
  // while TypeScript gives the annotation the primitive type.
  if (
    type.flags & ts.NodeFlags.JSDoc &&
    given.flags & (ts.TypeFlags.Number | ts.TypeFlags.String | ts.TypeFlags.Boolean)
  )
    return;
  // `Array` alone in a comment.
  if (checker.isArrayType(given)) return;
  if (ts.isInterfaceDeclaration(declaration))
    // `TemplateStringsArray` is an interface for an array.
    return arrayType(type, checker) ? undefined : interfaceMembers(type, given, symbol, [type], checker);
  if (ts.isClassDeclaration(declaration))
    return type.typeArguments ? undefined : classMembers(type, declaration, checker);
  // An alias that only leads back to itself has the flag of any. TypeScript does not report one in a package.
  if (given.flags & ts.TypeFlags.Any) return;
  // Each type parameter can have a default.
  if (ts.getEffectiveTypeParameterDeclarations(declaration as ts.TypeAliasDeclaration).length)
    return typeMembers(given, type, [type], checker);
  if (ts.isTypeAliasDeclaration(declaration)) return members(declaration.type, checker);
  if (ts.isJSDocTypedefTag(declaration) && declaration.typeExpression)
    return members(
      ts.isJSDocTypeExpression(declaration.typeExpression)
        ? declaration.typeExpression.type
        : declaration.typeExpression,
      checker,
    );
}

/** The object types around a field, and how many fields may still be read. */
export interface Reading {
  /** A numeric typed array field in a record that lives on the heap. */
  heapView?: (type: ts.Type) => string | undefined;
  /** Every return makes a new literal from scalar inputs or expressions. Only the latter still need cast checks. */
  freshResult?: 'inputs' | 'expressions';
  open: ts.Node[];
  /** A nullable readonly edge with a finite set of reads below it. */
  follow?: boolean;
  budget: { left: number; selected?: boolean };
  /** The keys that the function reads. Without them, a key of an index signature cannot be read. */
  keys?: () => Keys | undefined;
  /** Reject a type with a field that cannot be read. */
  all?: boolean;
  /** A plain array field at the outer level of a union may be tested as an unknown value. */
  opaqueArrays?: boolean;
  /** Whether a field can be an array: in a parameter that is one object, and in the objects that it always has. */
  arrays?: boolean;
  /** A required parameter can have a function in place of the entire record. */
  besideFunction?: boolean;
  /** The parameter itself may be omitted even when its annotation excludes undefined. */
  omitted?: boolean;
  /** In an element of an array, the fields with an array whose length can be read. */
  lengths?: () => Set<string>;
  /** The fields of a field whose type is a tagged union. See `taggedShape`. */
  unions?: (type: ts.TypeNode, reading: Reading, nil: boolean) => Shape | undefined;
}

export function reading(keys?: () => Keys): Reading {
  let found: Keys | undefined;
  return { open: [], budget: { left: 1000 }, ...(keys && { keys: () => (found ??= keys()) }) };
}

// A checked export validates these fields at the boundary. Leave them out of the proof inputs so that a
// caller inside the project can still pass an object described by just the fields the function needs.
const unread = new WeakMap<Shape, Shape>();
export const unreadFields = (shape: Shape): Shape => unread.get(shape) ?? [];

/** Why a key of an index signature that a function reads is not in the shape. */
const refused = new WeakMap<Shape, Map<string, string>>();
export const explain = (shape: Shape, reasons: Map<string, string>) => refused.set(shape, reasons);
export const reasonOf = (shape: Shape, key: string) => refused.get(shape)?.get(key);
export function refuseKey(node: ts.Node, shape: Shape, key: string) {
  const reason = reasonOf(shape, key);
  if (reason) unsupported(node, reason);
}

export const recordShape = (
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  reading?: Reading,
): Shape | undefined => {
  if (!type) return;
  const found = members(type, checker);
  const limit = reading?.budget.left;
  try {
    return shapeOf(found, type, checker, policy, reading);
  } catch (e) {
    // An imported interface can have thousands of nested fields. Retry only a
    // top-level input with known reads, keeping the same limit on the projection.
    if (
      !(e instanceof Unsupported) ||
      !reading?.keys ||
      reading.open.length ||
      reading.all ||
      policy.changes ||
      reading.budget.left >= 0 ||
      !limit ||
      !reading.keys()?.size
    )
      throw e;
    return shapeOf(found, type, checker, policy, { ...reading, budget: { left: limit, selected: true } });
  }
};

/** Only for callers that already represent absence separately. A generic alias
 * or an indexed access can hide a union with null or undefined inside one node. */
export function presentRecordShape(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  around: Reading,
): Shape | undefined {
  if (!type) return;
  const given = checker.getTypeFromTypeNode(type);
  if (given.isUnion() && (ts.isIndexedAccessTypeNode(type) || (ts.isTypeReferenceNode(type) && type.typeArguments))) {
    const own = checker.getNonNullableType(given);
    if (own !== given && own.getSymbol()?.declarations?.some(ts.isTypeLiteralNode))
      return shapeOf(typeMembers(own, type, [type], checker), type, checker, policy, around);
  }
  return recordShape(type, checker, policy, around);
}

/** Inspect each instantiated arm of a generic union with explicit object members.
 * Keep the source of type arguments so fieldType can reject hidden numeric refinements.
 */
export function genericUnionShapes(
  type: ts.TypeNode,
  checker: ts.TypeChecker,
  policy: Policy,
  around?: Reading,
): Shape[] | undefined {
  if (!ts.isTypeReferenceNode(type) || !type.typeArguments?.length) return;
  const given = checker.getTypeFromTypeNode(type);
  if (!given.isUnion()) return;
  const alias = given.aliasSymbol?.declarations?.[0];
  if (
    !alias ||
    !ts.isTypeAliasDeclaration(alias) ||
    !alias.typeParameters ||
    !ts.isUnionTypeNode(alias.type) ||
    !alias.type.types.every(ts.isTypeLiteralNode)
  )
    return;
  const shapes = given.types.map((t) => shapeOf(typeMembers(t, type, [type], checker), type, checker, policy, around));
  return shapes.every((s): s is Shape => !!s) ? shapes : undefined;
}

// Keep the origin of a record input for reporting. A class field and a plain field have the same solver sort.
const instance = new WeakMap<Shape[number], string>();
function rememberClass(field: Shape[number], node: ts.Node) {
  if (isClassField(node)) {
    const owner = ts.findAncestor(node, ts.isClassLike)?.name?.text;
    if (owner) instance.set(field, owner + '.' + field.name);
  }
  return field;
}

/** Class fields used as inputs to a free function, including fields of nested records. */
export function instanceFields(sort: Sort | Shape): string[] {
  if (typeof sort === 'string') return [];
  return sort.flatMap((field) => {
    const own = instance.get(field);
    const inner = instanceFields(field.sort);
    return own ? [own, ...inner] : inner;
  });
}

function shapeOf(
  found: Members | undefined,
  type: ts.TypeNode,
  checker: ts.TypeChecker,
  policy: Policy,
  {
    open,
    budget,
    all,
    keys,
    arrays,
    lengths,
    unions,
    freshResult,
    follow,
    opaqueArrays,
    heapView,
  }: Reading = reading(),
): Shape | undefined {
  if (!found) return;
  const { owner, list } = found;
  if (open.includes(owner) && !(follow && keys?.()?.size)) unsupported(type, 'Recursive record types are unsupported');
  if (!list.length) unsupported(type, 'Expected a record with at least one field');
  const shape: Shape = [];
  let problem: Unsupported | undefined;
  let indexed = false;
  const reasons = new Map<string, string>();
  const omitted: Shape = [];
  refused.set(shape, reasons);
  const named = (key: string) =>
    list.some(({ node }) => {
      const own = keyName(node);
      return own && (ts.isIdentifier(own) || ts.isStringLiteralLike(own)) && own.text === key;
    });
  for (const member of list) {
    const index = !!keys && !!indexType(member.node);
    if (index) indexed = true;
    const read = index ? [...(keys()?.keys() ?? [])].filter((key) => !named(key)) : [undefined];
    for (const key of read) {
      const name = key ?? keyName(member.node)?.getText();
      try {
        const inner = keys && name !== undefined ? () => keys()?.get(name) : undefined;
        if (budget.selected && keys && !inner?.()) continue;
        // A call has to give a package function its optional fields too. See `packageRecord`.
        const field = recordField(
          member,
          checker,
          policy,
          {
            open: [...open, owner],
            ...(freshResult && { freshResult }),
            budget,
            ...(all && { all }),
            ...(inner && { keys: inner }),
            ...(arrays && { arrays }),
            ...(opaqueArrays && { opaqueArrays }),
            ...(lengths && { lengths }),
            ...(unions && { unions }),
            ...(heapView && { heapView }),
          },
          all,
          key,
        );
        rememberClass(field, member.node);
        // An object without an input is there only for the code that names it.
        // One that can be missing is there only for a function that asks. A call could not give it from another type.
        // The same goes for an array, which a call has to give by its name.
        if ((field.nil || field.array) && keys && !inner?.()) {
          reasons.set(field.name, `Read ${field.name} by name, as in p.${field.name}`);
          if (!collectionFields([field]) && !holdsPair(field.sort)) omitted.push(field);
        } else if (typeof field.sort === 'string' || field.sort.length || inner?.()) shape.push(field);
        else {
          if (unread.has(field.sort)) omitted.push(field);
          indexed = true;
        }
      } catch (e) {
        // Only a function that uses the field has to know why it is missing. See `refuseKey`.
        if (!(e instanceof Unsupported) || budget.left < 0 || all) throw e;
        if (key === undefined) problem ??= e;
        if (name !== undefined) reasons.set(name, e.message);
      }
    }
  }
  if (omitted.length) unread.set(shape, omitted);
  // A parameter that the function only passes on or does not use needs no field.
  if (!shape.length && !indexed && !keys) throw problem!;
  return shape;
}

/** The type of a field of a class. An error if the field is not plain data in every instance. */
function plainField(field: ClassField, id: ts.Node, checker: ts.TypeChecker, policy: Policy): ts.Type {
  const type = checker.getTypeOfSymbol(checker.getSymbolAtLocation(id)!);
  const problem = policy.instances ? undefined : fieldProblem(field, type, checker);
  if (problem) unsupported(field, problem);
  return type;
}

/** A field of a class or pattern without a declared type. It has the one that TypeScript infers. */
function inferredField(
  id: ts.Identifier,
  given: ts.Type,
  { optional }: Pick<Member, 'optional'>,
  checker: ts.TypeChecker,
  policy: Policy,
  defaulted: boolean,
): Shape[number] {
  const type = checker.getNonNullableType(given);
  let base: Sort;
  try {
    base = primitive(type, id);
  } catch {
    return unsupported(
      id,
      `Declare the type of ${id.text}. Without one, only number, bigint, boolean and string fields can be read`,
    );
  }
  const nil = given.isUnion() ? nilOf(given) : { null: false, undefined: false };
  if (defaulted) nil.undefined = false;
  else if (optional) nil.undefined = true;
  const sort = base === 'number' ? policy.defaultSort : base;
  return {
    name: id.text,
    sort: nullable(sort, nil),
    ...refined(literalValues(type), sort),
    ...(optional && !defaulted && { optional }),
  };
}

/** What an index signature, `Record<K, T>` or a mapped type says about a key that a function reads. */
function indexedField({ node, keys }: Member, key: string, checker: ts.TypeChecker) {
  if (!/^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(key) || key === '__proto__')
    unsupported(
      node,
      `The key ${JSON.stringify(key)} is unsupported. Only a plain name other than __proto__ can be read`,
    );
  // `getProperty` also finds the members of Object.prototype.
  const declared = keys && checker.getPropertiesOfType(keys).find(({ name }) => name === key);
  const all = keys
    ? !!checker.getIndexInfoOfType(keys, ts.IndexKind.String)
    : (node as ts.IndexSignatureDeclaration).parameters[0]?.type?.kind === ts.SyntaxKind.StringKeyword;
  if (!declared && !all) unsupported(node, 'Only an index signature with keys of type string is supported');
  if (!declared && key in Object.prototype)
    unsupported(
      node,
      `Every object has a member ${key}, which a read gives where the key is missing. Declare the field by name`,
    );
  return {
    name: key,
    type: indexType(node)!,
    optional: !declared || !!(declared.flags & ts.SymbolFlags.Optional),
    found: declared && checker.getTypeOfSymbol(declared),
  };
}

/**
 * The field that a member of an object type declares. A constant default replaces undefined in a `defaulted` one. `key`
 * is the name that a function reads from an index signature.
 */
function recordField(
  given: Member,
  checker: ts.TypeChecker,
  policy: Policy,
  reading?: Reading,
  defaulted = false,
  key?: string,
): Shape[number] {
  const { node: prop } = given;
  const indexed = key === undefined ? undefined : indexedField(given, key, checker);
  const member = indexed ? { ...given, optional: indexed.optional, type: indexed.found } : given;
  if (given.problem) unsupported(prop, given.problem);
  if (ts.isAccessor(prop) && ts.isClassLike(prop.parent))
    unsupported(
      prop,
      `${prop.name.getText()} is a getter or setter, so using it runs code. Pass its value as a parameter of its own`,
    );
  if (platformFile(prop.getSourceFile()))
    unsupported(prop, `${keyName(prop)?.getText()} belongs to a built-in object, so reading it can run a getter`);
  // The methods of a class do not count as fields.
  if (reading && !ts.isMethodDeclaration(prop) && --reading.budget.left < 0)
    unsupported(
      prop,
      'The type has too many nested fields. Declare a type with only the fields that the function reads',
    );
  if (!indexed && indexType(prop))
    unsupported(prop, 'Index signatures are unsupported here. Declare each field by name');
  if (!indexed && !isData(prop)) return unsupported(prop, 'Expected a data field, not a method or signature');
  const id = keyName(prop);
  if (!indexed && (!id || (!ts.isIdentifier(id) && !ts.isPropertySignature(prop)) || !dataName(id)))
    return unsupported(prop, 'Expected a plain field name other than __proto__');
  const name = indexed?.name ?? (id as ts.Identifier | ts.StringLiteral).text;
  if (reading?.freshResult !== 'inputs' && (indexed || (isData(prop) && !isClassField(prop)))) {
    const { parent } = prop;
    const own =
      given.keys ??
      given.whole ??
      (ts.isJSDocTypeLiteral(parent) ? checker.getTypeFromTypeNode(parent) : checker.getTypeAtLocation(parent));
    const wrong = shapeStore(own, name, checker, reading?.freshResult === 'expressions');
    if (wrong) unsupported(prop, wrong);
  }
  const missing = missingMember(prop, checker);
  if (missing) unsupported(prop, `The object can be one of a class that leaves ${name} without a value. ${missing}`);
  const propType = indexed?.type ?? typeOf(prop as Data);
  if (isClassField(prop)) {
    const own = plainField(prop, id!, checker, policy);
    if (!propType) return inferredField(id as ts.Identifier, member.type ?? own, member, checker, policy, defaulted);
  }
  if (!propType) return unsupported(prop, 'Expected a field with a type');
  const { value, names, admit, optional } = fieldType(prop, name, propType, member, checker, unsupported, defaulted);
  const mark = optional && {
    optional,
    ...(indexed && !nilIn(propType, checker).undefined && { indexed: true as const }),
  };
  // The value of a key can be anything, like a parameter of the same type.
  if (indexed && anything(checker.getTypeFromTypeNode(propType))) return { name, sort: 'unknown', ...mark };
  // The declaration says no more what the type is where TypeScript fills in type arguments.
  const written = filled(member, checker) ? undefined : value;
  const numericType = numericAnnotationName(written, checker);
  const sort = numericSort(numericType);
  if (sort) return { name, sort: admit(sort), ...refined(numericType), ...mark };
  const whole = member.type ?? checker.getTypeFromTypeNode(propType);
  if (
    whole.flags & ts.TypeFlags.TypeParameter &&
    !whole.getConstraint() &&
    !optional &&
    !indexed &&
    !defaulted &&
    !policy.changes &&
    !policy.method &&
    !reading?.all
  ) {
    return { name, sort: scalarSort(whole, prop, written, checker, policy) };
  }
  // A package function could change an object in the field, or call a function there. A field that the function does not
  // read has no input, so that a caller can pass a value of any type there. In an object that can change, a field has one
  // type in all functions, and a write could end what a test has found.
  if (!policy.changes && !policy.method && !reading?.all && !indexed && !optional && hasDate(whole)) {
    const kinds = scalarUnion(whole, undefined, true);
    if (kinds) {
      refuseRestricted(written, checker, policy);
      return { name, sort: 'unknown', refinement: kinds };
    }
  }
  if (anything(whole) && !policy.changes && !reading?.all && (!reading?.keys || reading.keys()))
    return { name, sort: 'unknown', ...mark };
  // Preserve array alternatives in a readonly field or an indexed read.
  // For an index signature, keep a missing key beside the declared alternatives.
  if (written && !policy.changes && !reading?.all && (indexed || reading?.arrays)) {
    const kinds = scalarUnion(whole, sortParts(admit('boolean')), false, true);
    if (kinds) {
      refuseRestricted(written, checker, policy);
      return { name, sort: 'unknown', refinement: kinds, ...mark };
    }
  }
  const view = written && reading?.heapView?.(checker.getNonNullableType(whole));
  if (view && !indexed && !nilOf(whole).null) {
    return { name, sort: 'object', refinement: view, ...((optional || nilOf(whole).undefined) && { optional: true }) };
  }
  const list = names ? presentType(propType, checker) : propType;
  if (written && reading?.arrays && reading.keys && !isClassField(prop) && !indexed) {
    const map = mapShape(list, checker, policy, false, (value) => valueShape(value, checker, policy));
    const set = setSort(list, checker, policy);
    if (map || set)
      return {
        name,
        array: true,
        collection: map ? 'Map' : 'Set',
        sort: map ?? elementSort(set!),
        ...(names && { nil: admit('boolean') as Nullable }),
        ...mark,
      };
  }
  const explicitArray = written && arrayType(list, checker);
  const array = written ? !!explicitArray : checker.isArrayType(checker.getNonNullableType(whole));
  if (
    explicitArray &&
    reading?.opaqueArrays &&
    reading.open.length === 1 &&
    !policy.changes &&
    anything(checker.getTypeFromTypeNode(explicitArray.element))
  )
    return { name, sort: 'unknown', ...mark };
  // An array inside an element is an object of which only the length is known.
  const length: Shape = [{ name: 'length', sort: 'number', refinement: 'uint32' }];
  // Keep presence only. Unlike an ordinary record, an element can have live getters.
  const browserElement =
    names &&
    reading?.arrays &&
    reading.keys &&
    !policy.changes &&
    checker
      .getNonNullableType(whole)
      .getSymbol()
      ?.declarations?.some((d) => webType(d) && ts.isInterfaceDeclaration(d) && d.name.text === 'HTMLElement');
  const nested = browserElement
    ? []
    : array && (reading?.lengths?.().has(name) || (reading?.arrays && ofPage(whole, checker)))
      ? length
      : ((written ? reading?.unions?.(written, { open: reading.open, budget: reading.budget }, !!names) : undefined) ??
        (written && !reading?.all ? partPair(list, checker, policy) : undefined) ??
        shapeOf(
          written ? members(written, checker) : membersIn(member, checker),
          value,
          checker,
          policy,
          reading && names
            ? { ...reading, arrays: false, follow: member.readonly && !indexed && !policy.changes }
            : reading,
        ));
  if (nested && names) {
    const nil = admit('boolean');
    if (!isNullable(nil) || defaulted)
      unsupported(prop, 'A nested object that can be null or undefined is unsupported here');
    return { name, sort: nested, nil, ...mark };
  }
  if (nested) return { name, sort: nested };
  if (array && reading?.arrays) {
    const elements = written
      ? arrayField(list!, propType, checker, policy, reading)
      : filledArray(member, propType, checker, policy);
    return { name, ...elements, array: true, ...(names && { nil: admit('boolean') as Nullable }), ...mark };
  }
  const templateInput = !!reading?.keys && member.readonly && !policy.changes;
  return scalarField(
    name,
    propType,
    member,
    { written, names, admit, ...mark },
    checker,
    policy,
    defaulted,
    templateInput,
  );
}

/** Whether the elements of an array are browser objects, or can also be null or undefined. */
function ofPage(array: ts.Type, checker: ts.TypeChecker): boolean {
  const element = checker.getIndexTypeOfType(checker.getNonNullableType(array), ts.IndexKind.Number);
  const declarations = element && checker.getNonNullableType(element).getSymbol()?.declarations;
  return !!declarations?.some(webType);
}

/** The field for a value that is no object, or an error. */
function scalarField(
  name: string,
  propType: ts.TypeNode,
  member: Partial<Member>,
  {
    written,
    names,
    admit,
    ...mark
  }: { written: ts.TypeNode | undefined; names: string; admit: (sort: Sort) => Sort; optional?: true; indexed?: true },
  checker: ts.TypeChecker,
  policy: Policy,
  defaulted = false,
  templateInput = false,
): Shape[number] {
  const whole = member.type ?? checker.getTypeFromTypeNode(propType);
  const refuseHidden = () => {
    const from = [...(member.from ?? []), propType];
    if (!written && from.some((type) => hidesNumeric(type, checker)))
      unsupported(propType, member.changed ? changedNumeric : hiddenNumeric);
  };
  if (onlyNil(whole) && !defaulted) {
    const nil = nilOf(whole);
    const values = [nil.null && 'null', (nil.undefined || mark.optional) && 'undefined'].filter(Boolean);
    if (values.length) return { name, sort: 'unknown', refinement: values.join('|'), ...mark };
  }
  const type = checker.getNonNullableType(whole);
  const union = scalarUnion(type, sortParts(admit('boolean')), false, false, undefined, templateInput);
  if (union) {
    refuseHidden();
    refuseRestricted(written, checker, policy);
    return { name, sort: 'unknown', refinement: union, ...mark };
  }
  refuseObjects(type, propType);
  let base: Sort;
  try {
    base = primitive(type, propType, names);
  } catch {
    if (anything(whole))
      unsupported(
        propType,
        `A field of type ${propType.getText()} is unsupported. Declare a scalar type, or pass the value as a parameter of its own`,
      );
    return unsupported(
      propType,
      !member.node
        ? `An element of an array with a fixed length must be a number, a bigint, a boolean, a string, null or undefined, not ${propType.getText()}`
        : 'Record fields must be number, int, float64, float32, bigint, boolean, string or a nested record' +
            (checker.isArrayType(type) || checker.isTupleType(type)
              ? '. An array in a field can be read only in a parameter that is one plain object, null or undefined and that no call here changes, or in an object that a function always returns and whose arrays its contract reads. Give the function the array as a parameter of its own'
              : ''),
    );
  }
  if (base === 'number') refuseHidden();
  const own = declared(base, written, checker, policy);
  return { name, sort: admit(own), ...refined(literalValues(type), own), ...mark };
}

/**
 * The fields 0, 1, … of an array with a fixed length, such as `readonly [number, number]`. Undefined for any other type.
 * No other object has a field with such a name.
 */
export function pairShape(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  result = false,
): Shape | undefined {
  if (!type) return;
  if (
    ts.isParenthesizedTypeNode(type) ||
    (ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.ReadonlyKeyword)
  )
    return pairShape(type.type, checker, policy, result);
  if (!ts.isTupleTypeNode(type)) return pairShape(aliased(type, checker), checker, policy, result);
  if (!type.elements.length) unsupported(type, 'An array that is always empty is unsupported');
  return type.elements.map((element, i) => {
    const named = ts.isNamedTupleMember(element);
    if (
      ts.isRestTypeNode(element) ||
      ts.isOptionalTypeNode(element) ||
      (named && (element.dotDotDotToken || element.questionToken))
    )
      unsupported(
        element,
        'An array type with an optional or a rest element is unsupported. Declare an array such as number[], or list each element',
      );
    const own = named ? element.type : element;
    const name = String(i);
    const { value, names, admit } = fieldType(element, name, own, { optional: false }, checker, unsupported);
    const numericType = numericAnnotationName(value, checker);
    const sort = numericSort(numericType);
    if (sort) return { name, sort: admit(sort), ...refined(numericType) };
    if (result && !policy.method && !policy.changes) {
      if (ts.isFunctionTypeNode(own)) return { name, sort: [], callback: true };
      const list = !names && arraySort(own, checker, policy, 'parameter');
      if (list) return { name, sort: elementSort(list), array: true };
      if (value && members(value, checker)) {
        const nested = recordShape(value, checker, policy, reading());
        if (nested) return { name, sort: nested, ...(names && { nil: admit('boolean') as Nullable }) };
      }
    }
    return scalarField(name, own, {}, { written: value, names, admit }, checker, policy);
  });
}

/**
 * The same for an array in a field or in another array. A method, or a function that changes an object, reads none there,
 * because another name such as `xs: number[]` could lead to it and change its elements.
 */
const partPair = (type: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy) =>
  policy.method || policy.changes ? undefined : pairShape(type, checker, policy);

const plainElements = 'An array in a field needs elements that are scalars or objects of one plain type';

/** The elements of an array in a field, which has the same inputs as an array parameter. See `arrayInputs`. */
function arrayField(
  written: ts.TypeNode,
  type: ts.TypeNode,
  checker: ts.TypeChecker,
  policy: Policy,
  reading: Reading,
): Pick<Shape[number], 'sort' | 'refinement'> {
  if (policy.floating && !policy.mixed) unsupported(type, 'Array parameters are unsupported in float64 mode');
  const item = arrayType(written, checker)?.element;
  const tagged = item && reading.unions?.(item, { open: reading.open, budget: reading.budget }, false);
  if (tagged) return { sort: elementFields(tagged, item!) };
  if (reading.keys && item && item !== written && arrayType(item, checker) && !policy.method && !policy.changes) {
    const nil = nilOf(checker.getTypeFromTypeNode(item));
    if (!nil.null && !nil.undefined)
      return { sort: [{ name: 'length', sort: 'number', refinement: 'NonNegativeInteger' }] };
  }
  const shape = elementShape(written, checker, policy);
  if (shape) return { sort: shape };
  const array = arraySort(written, checker, policy, 'parameter');
  const sort = array && elementSort(array);
  if (!sort || isGeneric(sortParts(sort).base)) return unsupported(type, plainElements);
  const { element } = arrayType(written, checker)!;
  const given = checker.getTypeFromTypeNode(element);
  const values = isRegExp(given) ? 'RegExp' : literalValues(checker.getNonNullableType(given));
  return { sort, ...refined(numericAnnotationName(scalarAnnotation(element), checker) ?? values, sort) };
}

/** The same where a type argument says what the elements are, as in `rows: T[]`. */
function filledArray(
  member: Member,
  type: ts.TypeNode,
  checker: ts.TypeChecker,
  policy: Policy,
): Pick<Shape[number], 'sort' | 'refinement'> {
  if (policy.floating && !policy.mixed) unsupported(type, 'Array parameters are unsupported in float64 mode');
  const [element] = checker.getTypeArguments(checker.getNonNullableType(member.type!) as ts.TypeReference);
  const from = [...(member.from ?? []), type];
  const shape = shapeOf(typeMembers(element!, type, from, checker), type, checker, policy);
  if (shape) return { sort: elementFields(shape, type) };
  const nil = nilOf(element!);
  if (nil.null || nil.undefined || generic(element!) || element!.flags & ts.TypeFlags.Object)
    return unsupported(type, plainElements);
  const base = primitive(element!, type);
  if (base === 'number' && from.some((one) => hidesNumeric(one, checker)))
    unsupported(type, member.changed ? changedNumeric : hiddenNumeric);
  const sort = base === 'number' ? policy.defaultSort : base;
  return { sort, ...refined(literalValues(element!), sort) };
}

/** Say at a use why a declared field is not in the shape of its record. */
export function missingField(
  node: ts.Node,
  declaration: ts.Node | undefined,
  checker: ts.TypeChecker,
  // A type such as Partial<T> can say something else than the declaration.
  {
    optional = !!declaration && isMember(declaration) && declaredMember(declaration).optional,
    type,
    changed,
  }: Partial<Member> = {},
  given?: string,
): never {
  const member =
    declaration && isMember(declaration)
      ? { ...declaredMember(declaration), optional, ...(type && { type, from: [], changed }) }
      : undefined;
  let scalar = false;
  if (member)
    try {
      const { nil, sort } = recordField(member, checker, { mixed: false, floating: true, defaultSort: 'float64' });
      if (nil) unsupported(node, given ?? 'This object can be null or undefined. Give it a name and test it first');
      scalar = typeof sort === 'string';
    } catch (e) {
      if (e instanceof Unsupported) unsupported(node, e.message);
      throw e;
    }
  const other =
    given ??
    (member && filled(member, checker)
      ? hiddenNumeric
      : scalar
        ? 'The object comes from a value whose type does not declare this field, so nothing is known about it. Declare the field there too'
        : 'Recursive record types are unsupported');
  return unsupported(
    node,
    member ? other : 'Nothing declares this field by name, as in { x: number }, so it cannot be read',
  );
}

/** The types that the readable fields of a class declare. */
export const classFieldTypes = (cls: ts.ClassDeclaration, checker: ts.TypeChecker) =>
  checker.getPropertiesOfType(checker.getTypeAtLocation(cls)).flatMap(({ valueDeclaration: d }) => {
    const type = d && isClassField(d) && readableField(d, checker) && typeOf(d);
    return type ? [type] : [];
  });

/** Whether a function can read the field or a part of it, so that the names in its type matter. */
export function readableField(prop: Data, checker: ts.TypeChecker): boolean {
  try {
    // A pattern can read an object in which every field is optional.
    const type = typeOf(prop);
    // A type argument decides what it is.
    if (type && generic(checker.getTypeFromTypeNode(type))) return true;
    if (type && (members(type, checker) || arrayType(type, checker))) return true;
    return !!recordField(
      declaredMember(prop),
      checker,
      { mixed: false, floating: true, defaultSort: 'float64' },
      undefined,
      true,
    );
  } catch {
    return false;
  }
}

/**
 * The fields of an object that a package function takes. Its body is not checked, so it can read every field
 * and rely on the range of each, and only `readonly` says that it writes to none.
 * A call must give each field a value that is not undefined, because a declaration does not show the defaults.
 */
export function packageRecord(
  param: ts.ParameterDeclaration,
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
): Shape | undefined {
  const shape = recordShape(type, checker, policy, { open: [], budget: { left: 1000 }, all: true });
  const written = writableField(() => type && members(type, checker), checker);
  if (!written) return shape;
  const path = ts.isIdentifier(param.name) ? `${param.name.text}.${written}` : written;
  unsupported(param, `it can change the field ${path}. Only readonly fields are supported`);
}

/**
 * The fields of the elements of an array that a package function takes. As for `packageRecord`, it can read each field
 * of each element, and only `readonly` says that it writes to none. `checkTrusted` has refused an array that can change.
 */
export function packageElements(
  param: ts.ParameterDeclaration,
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
): Shape | undefined {
  let element = arrayType(type, checker)?.element;
  while (element && ts.isParenthesizedTypeNode(element)) element = element.type;
  const found = element && members(element, checker);
  // Any other array has scalars, or elements that `elementShape` refuses, such as a union.
  if (!element || !found) {
    // Such an element can have a type that lets the function change it.
    if (element && checker.isTupleType(checker.getNonNullableType(checker.getTypeFromTypeNode(element)))) return;
    return elementShape(type, checker, policy);
  }
  const shape = shapeOf(found, element, checker, policy, { open: [], budget: { left: 1000 }, all: true })!;
  const written = writableField(() => found, checker);
  if (written)
    unsupported(
      param,
      `it can change the field ${written} of an object in ${param.name.getText()}. Only readonly fields are supported`,
    );
  const fields = elementFields(shape, element);
  // The function could rely on a field that has no input.
  if (leaves('', fields).length !== leaves('', shape).length) unsupported(param, mixedElement);
  return fields;
}

/** The path of a field that a function which gets the record could write to. */
function writableField(
  find: () => Members | undefined,
  checker: ts.TypeChecker,
  open: ts.Node[] = [],
): string | undefined {
  let found: Members | undefined;
  try {
    found = find();
  } catch {
    // No function can read such a field.
  }
  if (!found || open.includes(found.owner)) return;
  const { owner } = found;
  for (const member of found.list) {
    const { node: prop, readonly } = member;
    if (!isData(prop)) continue;
    const name = keyName(prop)!.getText();
    if (!readonly) return name;
    const nested = writableField(() => membersIn(member, checker), checker, [...open, owner]);
    if (nested) return name + '.' + nested;
  }
}

/** The name of the property that an element of an object pattern reads. */
export const propertyKey = (element: ts.BindingElement) => (element.propertyName ?? element.name).getText();

/** The fields that a destructured parameter binds, in the order of the pattern. */
export function patternShape(
  pattern: ts.ObjectBindingPattern,
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  parent?: Member,
): Shape {
  // A mapped type can change the type of a field, so a nested pattern never falls back to the declared type.
  const found = parent ? membersIn(parent, checker) : type && members(type, checker);
  if (type && !found) refuseObjects(checker.getTypeFromTypeNode(type), pattern);
  const infer =
    !type &&
    !parent &&
    ts.isParameter(pattern.parent) &&
    pattern.elements.length > 0 &&
    pattern.elements.every((e) => !!e.initializer);
  if (!found && !infer)
    return unsupported(
      pattern,
      'A destructured parameter needs an inline object type, an interface or a type alias of one',
    );
  const keys = new Set<string>();
  return pattern.elements.flatMap((element): Shape => {
    const { name, propertyName, initializer } = element;
    if (element.dotDotDotToken)
      unsupported(element, 'Rest elements are unsupported. Name each field, or take the whole object as a parameter');
    if (propertyName && !ts.isIdentifier(propertyName))
      unsupported(propertyName, 'Destructure fields by a plain name. Computed and quoted keys are unsupported');
    if (ts.isArrayBindingPattern(name))
      unsupported(name, 'Array patterns are unsupported. Name the array and read its elements by index');
    const key = propertyKey(element);
    if (keys.has(key)) unsupported(element, `The pattern reads ${key} twice. Bind it once`);
    keys.add(key);
    if (initializer && key in Object.prototype)
      unsupported(element, `Every object has a member ${key}, so its default is never used`);
    if (!found) {
      if (!ts.isIdentifier(name)) return unsupported(name, 'Give each scalar field its own name and default');
      const wrong = shapeStore(checker.getTypeAtLocation(pattern), key, checker);
      if (wrong) return unsupported(element, wrong);
      const field = inferredField(name, checker.getTypeAtLocation(name), { optional: true }, checker, policy, true);
      return [{ ...field, name: key }];
    }
    const own = found.list.find(({ node }) => {
      const id = keyName(node);
      return id && ts.isIdentifier(id) && id.text === key;
    });
    const member = own ?? found.list.find(({ node }) => indexType(node));
    const prop = member?.node;
    if (ts.isObjectBindingPattern(name)) {
      if (initializer) unsupported(initializer, 'A nested pattern cannot have a default. Give its fields defaults');
      if (!prop || !isData(prop) || member.optional) return missingField(element, prop, checker, member);
      if (isClassField(prop)) plainField(prop, memberName(prop)!, checker, policy);
      if (member.problem) unsupported(element, member.problem);
      return [rememberClass({ name: key, sort: patternShape(name, typeOf(prop), checker, policy, member) }, prop)];
    }
    // The pattern reads the field, whether the function uses the name or not.
    if (!member || ts.isAccessor(member.node)) return missingField(element, prop, checker, member);
    let field: Shape[number];
    try {
      const inner = { ...reading(() => readKeys(name, checker)), open: [found.owner], arrays: true };
      field = rememberClass(
        recordField(member, checker, policy, inner, !!initializer, own ? undefined : key),
        member.node,
      );
    } catch (e) {
      // Like a field of a record, it is an error only where the function uses it.
      if (e instanceof Unsupported && !initializer && own) return [];
      throw e;
    }
    // Like a field of a record, an array has an input only for the code that uses it.
    const symbol = checker.getSymbolAtLocation(name);
    const uses = namesOf(name.getSourceFile()).get(name.text) ?? [];
    if (field.array && !uses.some((use) => use !== name && valueSymbol(use, checker) === symbol)) return [];
    if (
      initializer &&
      field.array &&
      field.sort === 'string' &&
      ts.isArrayLiteralExpression(initializer) &&
      initializer.elements.every(ts.isStringLiteralLike) &&
      (!field.nil || !isNullable(field.nil)) &&
      !(key in Object.prototype)
    ) {
      return [{ name: field.name, sort: field.sort, array: true }];
    }
    if (initializer && (field.array || typeof field.sort !== 'string'))
      unsupported(initializer, 'Only number, bigint, boolean and string fields can have a default');
    return [field];
  });
}

/** Whether a function reads an array in a field of a parameter, which has integers as positions. */
export function readsFieldArray(
  { name }: ts.ParameterDeclaration,
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
): boolean {
  const policy: Policy = { mixed: true, floating: true, defaultSort: 'float64' };
  try {
    const shape = ts.isObjectBindingPattern(name)
      ? patternShape(name, type, checker, policy)
      : recordShape(type, checker, policy, { ...reading(() => readKeys(name, checker)), arrays: true });
    return !!shape && inputsOf('', shape).some(({ sort }) => isArray(sort));
  } catch (e) {
    // The parameter is an error of its own.
    if (e instanceof Unsupported) return false;
    throw e;
  }
}

/** The names that a destructured parameter binds, with the field of each. Those without a readable field are left out. */
export function bindings(pattern: ts.ObjectBindingPattern, shape: Shape): [id: ts.Identifier, field: Shape[number]][] {
  return pattern.elements.flatMap((element) => {
    const field = shape.find((f) => f.name === propertyKey(element));
    if (!field) return [];
    if (ts.isIdentifier(element.name)) return [[element.name, field] as [ts.Identifier, Shape[number]]];
    return bindings(element.name as ts.ObjectBindingPattern, field.sort as Shape);
  });
}

/** The object that a parameter with a name takes if the call gives none, as in `options = {}`. */
export function objectLiteralDefault(
  { name, initializer }: ts.ParameterDeclaration,
  checker: ts.TypeChecker,
  constants: Constants,
) {
  const value = initializer && ts.isIdentifier(name) && strip(initializer);
  if (!value) return;
  if (ts.isObjectLiteralExpression(value)) return value;
  const declaration = namedConstant(value, checker, constants);
  const frozen = declaration?.initializer && frozenValue(declaration.initializer);
  if (frozen?.frozen && ts.isObjectLiteralExpression(frozen.node)) return frozen.node;
}

/** Empty binding patterns can repeat. Keep their record shapes and unnamed field inputs separate. */
export function parameterKey(param: ts.ParameterDeclaration): string {
  const text = param.name.getText();
  if (ts.isIdentifier(param.name)) return text;
  const list = param.parent.parameters;
  const index = list.indexOf(param);
  return list.slice(0, index).some((p) => p.name.getText() === text) ? text + '#' + index : text;
}

/**
 * The inputs of a destructured parameter, in the order of the shape. A field without a name in the pattern, which only
 * a package function has, takes its path.
 */
export function patternInputs(
  pattern: ts.BindingPattern,
  shape: Shape,
  path = pattern.getText(),
): ReturnType<typeof leaves> {
  return shape.flatMap((field) => {
    const element = ts.isArrayBindingPattern(pattern)
      ? pattern.elements.at(Number(field.name))
      : pattern.elements.find((item) => propertyKey(item) === field.name);
    const name = element && ts.isBindingElement(element) ? element.name : undefined;
    const inner = path + '.' + field.name;
    if (name && ts.isObjectBindingPattern(name)) return patternInputs(name, field.sort as Shape, inner);
    const id = name ? name.getText() : inner;
    const { sort, refinement } = field;
    if (field.array) return arrayInputs(id, field) as ReturnType<typeof leaves>;
    return typeof sort === 'string'
      ? [{ name: id, sort, ...(refinement && { refinement }) }]
      : objectLeaves(id, { ...field, sort });
  });
}

export const mixedElement =
  'A field with different scalar types, such as string | number, of the type unknown or any, or with only null or undefined is unsupported in an array of objects and in a new object';
/** The fields of an element. An array has no input for a field with different scalar types. See `recordPath`. */
export function elementFields(shape: Shape, element: ts.Node): Shape {
  const known = (fields: Shape): Shape => {
    const read = fields.flatMap((field) => {
      if (field.array) return [];
      if (typeof field.sort === 'string') return field.sort === 'unknown' && field.refinement !== 'Date' ? [] : [field];
      const sort = known(field.sort);
      if (!sort.length && !field.nil) return [];
      const copy = { ...field, sort };
      const own = instance.get(field);
      if (own) instance.set(copy, own);
      return [copy];
    });
    // Without one of its elements, an array would have another length.
    return isPair(fields) && read.length < fields.length ? [] : read;
  };
  const left = known(shape);
  // An object with only arrays has no field that an element shows.
  return left.length || !shape.length || inputsOf('', shape).some(({ sort }) => isArray(sort))
    ? left
    : unsupported(element, mixedElement);
}

/** Whether each value of a type is an object other than an array. */
export const isObject = (type: ts.Type, checker: ts.TypeChecker): boolean =>
  type.isUnionOrIntersection()
    ? type.types.every((t) => isObject(t, checker))
    : !!(type.flags & ts.TypeFlags.Object) && !checker.isArrayType(type) && !checker.isTupleType(type);

/** The fields of an object that keeps its identity. One with only arrays has none, unless the code reads a length. */
export function objectShape(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  also: Pick<Reading, 'lengths' | 'unions' | 'freshResult'> = {},
): Shape | undefined {
  const arrays = type && onlyArrays(checker.getTypeFromTypeNode(type), checker);
  if (arrays && ![...arrays].some((name) => also.lengths?.().has(name))) return [];
  return recordShape(type, checker, policy, { ...reading(), ...also });
}

/** The object type of the elements of an array parameter. The function only reads them, like a record. */
export function elementShape(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  also: Pick<Reading, 'lengths' | 'unions'> = {},
): Shape | undefined {
  let element = arrayType(type, checker)?.element;
  while (element && ts.isParenthesizedTypeNode(element)) element = element.type;
  if (!element) return;
  const given = checker.getTypeFromTypeNode(element);
  if (!policy.method && !policy.changes && isDate(given)) return;
  // `arraySort` takes a list of patterns.
  if (isRegExp(given)) return;
  const nil = nilOf(given);
  const missing = nil.null || nil.undefined;
  const present = missing ? presentType(element, checker) : element;
  const shape = partPair(present, checker, policy) ?? objectShape(present, checker, policy, also);
  if (shape && missing) return maybeElement(elementFields(shape, element), nullable('boolean', nil) as Nullable);
  if (shape) return elementFields(shape, element);
  if (anything(given) || !isObject(checker.getNonNullableType(given), checker)) return;
  if (missing) unsupported(element, 'Elements that can be null or undefined need the type of one plain object');
  refuseObjects(given, element);
  if (given.isIntersection())
    unsupported(
      element,
      `${element.getText()} is unsupported for the elements of an array. Declare an interface or object type with its fields`,
    );
  return;
}

/**
 * The shape of the elements of a parameter that is an array of arrays, as in `ring: number[][]`: the length of each.
 * What a row holds follows from which array it is. See `cellOf`.
 */
export function rowShape(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  requireReadonly = false,
  allowLengths = false,
): Shape | undefined {
  const outer = arrayType(type, checker);
  // Bare JSDoc Array and unions of array kinds use their own type node as a placeholder.
  // It gives no evidence that the elements are themselves arrays.
  if (outer && outer.type === outer.element) return;
  const row = type && ts.isJSDocVariadicType(type) ? type.type : outer?.element;
  if (requireReadonly && !arrayType(row, checker)?.readonly) return;
  if (row) {
    const given = checker.getTypeFromTypeNode(row);
    const nil = nilOf(given);
    if ((nil.null || nil.undefined) && checker.isArrayType(checker.getNonNullableType(given))) {
      // Expose only the length under a presence guard. A cell read would also
      // have to guard the row identity before indexing it.
      return maybeElement(
        [{ name: 'length', sort: 'number', refinement: 'NonNegativeInteger' }],
        nullable('boolean', nil) as Nullable,
      );
    }
  }
  const element = arrayType(row, checker)?.element;
  if (!element) return;
  // Nothing would check the range where a call passes such an array.
  const range = numericAnnotationName(element, checker);
  if (range && !['int', 'number'].includes(range))
    unsupported(element, `The numbers in an array of arrays need the type number or int, not ${range}`);
  const sort = arraySort(row, checker, policy, 'parameter');
  const of = sort && (elementSort(sort) as Exclude<Sort, 'object'>);
  // Rows of unknown values and records still have a length. Without a row sort
  // the checker cannot lower an indexed cell read.
  const item = checker.getTypeFromTypeNode(element);
  if (allowLengths && (of === 'unknown' || (!of && !checker.isArrayType(item) && item.flags & ts.TypeFlags.Object)))
    return [{ name: 'length', sort: 'number', refinement: 'NonNegativeInteger' }];
  if (!of || of === 'unknown' || of === 'float32' || isNullable(of)) return;
  return [{ name: 'length', sort: 'number', refinement: 'NonNegativeInteger', row: of }];
}

/** The fields of the values of a Map that are objects of one plain type. Two keys can have the same object. */
export function valueShape(type: ts.TypeNode, checker: ts.TypeChecker, policy: Policy): Shape | undefined {
  const given = checker.getTypeFromTypeNode(type);
  if (anything(given) || !isObject(given, checker)) return;
  const shape = objectShape(type, checker, policy);
  return shape && elementFields(shape, type);
}

/** The members of a union type, also through aliases. A type that is no union is its own only member. */
export function membersOf(type: ts.TypeNode, checker: ts.TypeChecker): ts.TypeNode[] {
  if (ts.isParenthesizedTypeNode(type)) return membersOf(type.type, checker);
  if (ts.isUnionTypeNode(type)) return type.types.flatMap((member) => membersOf(member, checker));
  // The library's Readonly distributes over unions and leaves each field's declared
  // numeric type intact. Keep the wrapper for a single record to preserve readonly.
  let alias = aliased(type, checker);
  if (
    !alias &&
    ts.isTypeReferenceNode(type) &&
    type.typeArguments?.length === 1 &&
    checker.getTypeFromTypeNode(type).isUnion()
  ) {
    const symbol = checker.getSymbolAtLocation(type.typeName);
    const declaration = symbol?.declarations?.[0];
    if (symbol?.name === 'Readonly' && declaration && platformFile(declaration.getSourceFile()))
      alias = type.typeArguments[0];
  }
  const types = alias ? membersOf(alias, checker) : [];
  return types.length > 1 ? types : [type];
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

/**
 * The array in a union with scalars, such as `string | readonly string[] | undefined`, and the kinds of all members for
 * `predicate`. There is none for more than one array, or for elements of any other type than one plain scalar.
 */
export function arrayUnion(
  type: ts.TypeNode | undefined,
  given: ts.Type,
  checker: ts.TypeChecker,
  policy: Policy,
): { sort: ArraySort; kinds: string } | undefined {
  const kinds = type && scalarUnion(given, nilOf(given), false, true);
  if (!kinds) return;
  const arrays = membersOf(type, checker).flatMap((member) => arrayType(member, checker) ?? []);
  const element = arrays.length === 1 && checker.getTypeFromTypeNode(arrays[0]!.element);
  if (!element || !knownSort(element) || !plain(element)) return;
  refuseRestricted(type, checker, policy);
  const sort = arraySort(arrays[0]!.type, checker, policy, 'parameter');
  return sort && { sort, kinds };
}

/**
 * The object in a union with scalars, such as `{ min: number } | number | undefined`, and the kinds of all members for
 * `predicate`. For a parameter, several objects can share the same scalar fields.
 */
export function objectUnion(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  reading?: Reading,
  parameter = false,
): { sort: Shape; nil: 'unknown'; kinds: string } | undefined {
  const given = type && checker.getTypeFromTypeNode(type);
  if (!given?.isUnion()) return;
  // A callback need not supply any of the record fields. Keep a separate
  // presence test for them, even though TypeScript's object includes functions.
  if (
    reading?.besideFunction &&
    given.types.length === 2 &&
    given.types.some((t) => scalarUnion(t, undefined, true) === 'Function')
  ) {
    const members = membersOf(type!, checker);
    const record = members.find((m) => !checker.getTypeFromTypeNode(m).getCallSignatures().length);
    if (!record || members.length !== 2) return;
    const held = checker.getTypeFromTypeNode(record);
    if (!isObject(held, checker) || takesScalar(held, checker) || held.getSymbol()?.declarations?.some(builtIn)) return;
    const sort = recordShape(record, checker, policy, reading);
    if (!sort?.length || sort.some((f) => typeof f.sort !== 'string' || f.array || f.when)) return;
    return { sort, nil: 'unknown', kinds: 'Function|NonCallableObject' };
  }
  const objects = given.types.filter((t) => t.flags & ts.TypeFlags.Object);
  if (!objects.length || (!parameter && objects.length !== 1)) return;
  const nil = nilOf(given);
  if (reading?.omitted) nil.undefined = true;
  const kinds = scalarUnion(given, nil, false, false, objects);
  if (!kinds) return;
  for (const held of objects) {
    if (!isObject(held, checker) || held.getCallSignatures().length) return;
    if (held.getSymbol()?.declarations?.some(builtIn)) return;
    // A scalar in the place of the object would not have the kind `object`.
    // An optional parameter already has an explicit missing case. Fields may
    // all be optional there if no primitive is assignable to the record.
    if (takesScalar(held, checker) || (!reading?.omitted && canBeFalse(held, checker))) return;
  }
  const members = membersOf(type!, checker);
  const object = members.filter((member) => checker.getTypeFromTypeNode(member).flags & ts.TypeFlags.Object);
  if (object.length !== objects.length) return;
  const shapes = object.map((member) => recordShape(member, checker, policy, reading));
  const [first, ...others] = shapes;
  if (!first || others.includes(undefined)) return;
  // A member missing a field can supply any value at that key. Keep only identical scalar fields.
  const sort = !others.length
    ? first
    : first.filter(
        (field) =>
          typeof field.sort === 'string' &&
          others.every((shape) => shape!.some((other) => JSON.stringify(field) === JSON.stringify(other))),
      );
  if (others.length && !sort.length) return;
  for (const member of members) if (!object.includes(member)) refuseRestricted(member, checker, policy);
  return { sort, nil: 'unknown', kinds };
}

/** The shape of an element that can be null or undefined: a field without a name, which `elementPath` opens. */
export const maybeElement = (sort: Shape, nil: Nullable): Shape => [{ name: '', sort, nil }];

/** What an element that can be null or undefined is, for the shape of the elements of an array. */
export const maybeOf = (shape: Shape) =>
  shape[0]?.name === '' ? { sort: shape[0].sort as Shape, nil: shape[0].nil! } : undefined;

/** Whether a record parameter contains a Map or Set. */
export function collectionFields(shape: readonly Pick<Shape[number], 'collection' | 'sort'>[]): boolean {
  return shape.some((field) => !!field.collection || (typeof field.sort !== 'string' && collectionFields(field.sort)));
}

/** A const alias of a parameter, cast through unknown to a list of optional properties. */
export function extraCast(d: ts.VariableDeclaration, checker: ts.TypeChecker) {
  const cast = d.initializer;
  if (
    !cast ||
    !ts.isAsExpression(cast) ||
    !ts.isTypeLiteralNode(cast.type) ||
    !ts.isAsExpression(cast.expression) ||
    cast.expression.type.kind !== ts.SyntaxKind.UnknownKeyword ||
    !ts.isIdentifier(cast.expression.expression) ||
    d.type ||
    !ts.isIdentifier(d.name) ||
    !ts.isVariableDeclarationList(d.parent) ||
    !(d.parent.flags & ts.NodeFlags.Const)
  )
    return;
  const source = cast.expression.expression;
  const param = checker.getSymbolAtLocation(source)?.valueDeclaration;
  if (
    !param ||
    !ts.isParameter(param) ||
    !ts.isFunctionDeclaration(param.parent) ||
    !param.parent.body ||
    d.parent.parent.parent !== param.parent.body
  )
    return;
  const names: string[] = [];
  for (const member of cast.type.members) {
    if (
      !ts.isPropertySignature(member) ||
      !ts.isIdentifier(member.name) ||
      !member.questionToken ||
      member.name.text in Object.prototype
    )
      return;
    names.push(member.name.text);
  }
  if (names.length) return { source, param, names };
}

/** The cast promises nothing about a field outside the parameter type. Read the same arbitrary value through every alias. */
export function extraFields(param: ts.ParameterDeclaration, shape: Shape, checker: ts.TypeChecker) {
  const fn = param.parent;
  if (!ts.isFunctionDeclaration(fn) || !fn.body || !ts.isIdentifier(param.name)) return;
  const type = checker.getTypeAtLocation(param);
  if (type.isUnionOrIntersection() || type.isClass() || type.getStringIndexType()) return;
  for (const statement of fn.body.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const d of statement.declarationList.declarations) {
      const cast = extraCast(d, checker);
      if (cast?.param !== param) continue;
      for (const name of cast.names) {
        if (type.getProperty(name) || shape.some((f) => f.name === name)) continue;
        const problem = shapeStore(type, name, checker);
        if (problem) unsupported(d, problem);
        shape.push({ name, sort: 'unknown', optional: true });
      }
    }
  }
}
