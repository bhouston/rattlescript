import ts from 'typescript';

/** Whether a mapped type gives each property the type that it has, as in `{ [K in keyof T]: T[K] }` and `Pick`. */
function keepsTypes({ typeParameter, nameType, type }: ts.MappedTypeNode, checker: ts.TypeChecker): boolean {
  const named = (node: ts.TypeNode | undefined) =>
    node && ts.isTypeReferenceNode(node) && !node.typeArguments
      ? checker.getSymbolAtLocation(node.typeName)
      : undefined;
  if (nameType || !type || !ts.isIndexedAccessTypeNode(type)) return false;
  if (named(type.indexType) !== checker.getSymbolAtLocation(typeParameter.name)) return false;
  let keys = typeParameter.constraint;
  // The parameter K of Pick<T, K extends keyof T>.
  const parameter = named(keys)?.declarations?.[0];
  if (parameter && ts.isTypeParameterDeclaration(parameter)) keys = parameter.constraint;
  if (!keys || !ts.isTypeOperatorNode(keys) || keys.operator !== ts.SyntaxKind.KeyOfKeyword) return false;
  const source = named(keys.type);
  return !!source && source === named(type.objectType);
}

/** Whether a mapped type gives every key the same type, as in `{ [K in 'a' | 'b']: number }`. */
export function sameForEachKey({ typeParameter, nameType, type }: ts.MappedTypeNode): boolean {
  const usesKey = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === typeParameter.name.text) || !!ts.forEachChild(node, usesKey);
  return !nameType && !!type && !usesKey(type);
}

/** How TypeScript made a property. The links are internal to it. */
const linksOf = (property: ts.Symbol) => {
  type Links = {
    containingType?: ts.Type;
    mappedType?: { declaration: ts.MappedTypeNode };
    syntheticOrigin?: ts.Symbol;
  };
  return (property as { links?: Links }).links ?? {};
};

/**
 * Whether a property has the type that its declaration names. To TypeScript, uint8 and number are one type, so only the
 * way to the property shows it. Without the links, a property of a mapped type counts as changed.
 */
export function asDeclared(property: ts.Symbol, checker: ts.TypeChecker): boolean {
  const { containingType, mappedType, syntheticOrigin } = linksOf(property);
  // A property that TypeScript makes of those of a union or an intersection.
  if (containingType) return false;
  if (!mappedType) return !!property.valueDeclaration;
  return !!syntheticOrigin && keepsTypes(mappedType.declaration, checker) && asDeclared(syntheticOrigin, checker);
}

/**
 * Whether no type of a property declares a getter for it. A property of a mapped type counts only if the type keeps those
 * of another type, as `Readonly` does, or says itself what each one is, as `Record` does.
 */
export function hasNoGetter(property: ts.Symbol, checker: ts.TypeChecker): boolean {
  const { containingType, mappedType, syntheticOrigin } = linksOf(property);
  if (containingType?.isUnionOrIntersection())
    return containingType.types.every((type) => {
      const own = checker.getPropertyOfType(type, property.name);
      return !own || hasNoGetter(own, checker);
    });
  if (!mappedType) return !(property.flags & ts.SymbolFlags.Accessor) && !!property.declarations?.length;
  if (syntheticOrigin && !hasNoGetter(syntheticOrigin, checker)) return false;
  const { declaration } = mappedType;
  if (keepsTypes(declaration, checker)) return !!syntheticOrigin;
  return sameForEachKey(declaration);
}
