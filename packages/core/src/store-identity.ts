import ts from 'typescript';

/** A fresh allocation and the field occurrences confined to it, shared by all its immutable aliases. */
interface Local {
  keys: Map<string, ts.Node>;
  fields: ts.Node[];
  escapes: boolean;
}

/** Only an own data property rules out an inherited setter, including one installed after allocation. */
function allocation(literal: ts.ObjectLiteralExpression): Local | undefined {
  const keys = new Map<string, ts.Node>();
  for (const property of literal.properties) {
    if (!ts.isPropertyAssignment(property)) return;
    const key = property.name;
    if (!ts.isIdentifier(key) && !ts.isStringLiteral(key)) return;
    if (key.text === '__proto__' || keys.has(key.text)) return;
    keys.set(key.text, key);
  }
  return { keys, fields: [...keys.values()], escapes: false };
}

/**
 * Infer which writes cannot reach an object supplied by the caller. Accept only direct const declarations in
 * the function body. Check every occurrence of their names in that body, even in nested scopes. A shadowing
 * declaration therefore loses precision safely, without relying on types or a symbol for a shorthand property.
 */
export function localStores(body: ts.Block): ts.Node[] {
  const names = new Map<string, Local>();
  const bindings = new Set<ts.Identifier>();
  const locals: Local[] = [];
  for (const statement of body.statements) {
    if (!ts.isVariableStatement(statement) || statement.modifiers?.length) continue;
    const list = statement.declarationList;
    if ((list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) continue;
    for (const { name, initializer } of list.declarations) {
      if (!ts.isIdentifier(name) || !initializer) continue;
      if (names.has(name.text)) return [];
      if (ts.isObjectLiteralExpression(initializer)) {
        const local = allocation(initializer);
        if (!local) continue;
        names.set(name.text, local);
        locals.push(local);
      } else if (ts.isIdentifier(initializer) && names.has(initializer.text)) {
        names.set(name.text, names.get(initializer.text)!);
        bindings.add(initializer);
      } else continue;
      bindings.add(name);
    }
  }
  if (!locals.length) return [];

  // Classify the use of the property too. Even a call of a function stored in a data field passes the
  // object as 'this'. Deletion can expose a setter to a later write, so it invalidates the entire group.
  function field(local: Local, id: ts.Identifier): boolean {
    const access = id.parent;
    if (!ts.isPropertyAccessExpression(access) || access.expression !== id || !local.keys.has(access.name.text))
      return false;
    const use = access.parent;
    if (ts.isBinaryExpression(use) || ts.isPostfixUnaryExpression(use) || ts.isPrefixUnaryExpression(use)) {
      local.fields.push(access.name);
      return true;
    }
    return ts.isReturnStatement(use) || ts.isVariableDeclaration(use) || ts.isTypeOfExpression(use);
  }

  function visit(node: ts.Node, nested = false): true | undefined {
    if (ts.isWithStatement(node) || (ts.isIdentifier(node) && node.text === 'eval')) return true;
    if (ts.isIdentifier(node) && !bindings.has(node)) {
      const local = names.get(node.text);
      if (local && (nested || !field(local, node))) local.escapes = true;
    }
    const capture = nested || ts.isFunctionLike(node) || ts.isClassLike(node);
    return ts.forEachChild(node, (child) => visit(child, capture));
  }
  return visit(body) ? [] : locals.flatMap((local) => (local.escapes ? [] : local.fields));
}
