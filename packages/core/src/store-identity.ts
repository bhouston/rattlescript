import ts from 'typescript';
import { helperEffects, literal, type HelperEffects } from './helper-effects.js';

/** A fresh allocation and the field occurrences confined to it, shared by all its immutable aliases. */
interface Local {
  keys: Map<string, ts.Node>;
  fields: ts.Node[];
  scalar: Set<string>;
  escapes: boolean;
}

/** Only an own data property rules out an inherited setter, including one installed after allocation. */
function allocation(object: ts.ObjectLiteralExpression): Local | undefined {
  const keys = new Map<string, ts.Node>();
  const scalar = new Set<string>();
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property)) return;
    const key = property.name;
    if (!ts.isIdentifier(key) && !ts.isStringLiteral(key)) return;
    if (key.text === '__proto__' || keys.has(key.text)) return;
    keys.set(key.text, key);
    if (literal(property.initializer)) scalar.add(key.text);
  }
  return { keys, scalar, fields: [...keys.values()], escapes: false };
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
  const helpers = new Map<string, HelperEffects>();
  const used = new Set<string>();
  const calls: { call: ts.CallExpression; target: HelperEffects; local: Local }[] = [];
  for (const statement of body.statements) {
    // Resolve only direct calls after all bindings have been initialized. Any other occurrence of a selected
    // helper, including a call before the declaration, causes the whole call set to fail the scan below.
    if (ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression)) {
      const call = statement.expression;
      const [arg, ...rest] = call.arguments;
      const callee = call.expression;
      if (!ts.isIdentifier(callee) || !call.arguments.length || !ts.isIdentifier(arg) || call.questionDotToken)
        continue;
      const target = helpers.get(callee.text);
      const local = names.get(arg.text);
      if (!target || !local || target.arity !== call.arguments.length || !rest.every(literal)) continue;
      calls.push({ call, target, local });
      bindings.add(callee);
      bindings.add(arg);
      used.add(callee.text);
      continue;
    }
    if (!ts.isVariableStatement(statement) || statement.modifiers?.length) continue;
    const list = statement.declarationList;
    if ((list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) continue;
    for (const { name, initializer } of list.declarations) {
      if (!ts.isIdentifier(name) || !initializer) continue;
      if (names.has(name.text) || helpers.has(name.text)) return [];
      if (ts.isArrowFunction(initializer)) {
        const target = helperEffects(initializer, helpers);
        if (!target) continue;
        helpers.set(name.text, target);
      } else if (ts.isObjectLiteralExpression(initializer)) {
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

  // Follow only the edges of helpers reached from a known allocation. A call in an unused wrapper
  // must still count as an unknown use of its callee. Check each (body, allocation) pair once.
  const checked = new Map<HelperEffects, Set<Local>>();
  const confinedCalls = new Set<ts.CallExpression>();
  for (const { call, target, local } of calls) {
    confinedCalls.add(call);
    const instances = checked.get(target) ?? new Set<Local>();
    if (instances.has(local)) continue;
    instances.add(local);
    checked.set(target, instances);
    if (target.writes.some((key) => !local.keys.has(key.text))) return [];
    for (const [inner, callee] of target.calls) {
      used.add(callee.name.text);
      bindings.add(callee.name);
      calls.push({ call: inner, target: callee.target, local });
    }
  }

  // Classify the use of the property too. Even a call of a function stored in a data field passes the
  // object as 'this'. Deletion can expose a setter to a later write, so it invalidates the entire group.
  function field(local: Local, id: ts.Identifier): boolean {
    const access = id.parent;
    if (!ts.isPropertyAccessExpression(access) || access.expression !== id || !local.keys.has(access.name.text))
      return false;
    const use = access.parent;
    if (ts.isBinaryExpression(use) || ts.isPostfixUnaryExpression(use) || ts.isPrefixUnaryExpression(use)) {
      // A helper may read only fields whose initializers and direct writes preserve scalar values.
      if (
        !ts.isBinaryExpression(use) ||
        (use.left === access && (use.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !literal(use.right)))
      )
        local.scalar.delete(access.name.text);
      local.fields.push(access.name);
      return true;
    }
    return ts.isReturnStatement(use) || ts.isVariableDeclaration(use) || ts.isTypeOfExpression(use);
  }

  function visit(node: ts.Node, nested = false): true | undefined {
    if (ts.isWithStatement(node) || (ts.isIdentifier(node) && node.text === 'eval')) return true;
    if (ts.isIdentifier(node) && !bindings.has(node)) {
      if (used.has(node.text)) return true;
      const local = names.get(node.text);
      if (local && (nested || !field(local, node))) local.escapes = true;
    }
    const capture = nested || ts.isFunctionLike(node) || ts.isClassLike(node);
    return ts.forEachChild(node, (child) => visit(child, capture));
  }
  if (visit(body)) return [];
  // A helper has one body shared by all of its calls. Exclude its writes only after every actual argument
  // is known to be confined and every property access has been checked against that allocation.
  for (const [target, instances] of checked) {
    for (const local of instances) {
      if (local.escapes) return [];
      for (const read of target.reads) if (!local.scalar.has(read)) return [];
    }
  }
  const confined = locals.flatMap((local) => (local.escapes ? [] : local.fields));
  for (const call of confinedCalls) confined.push(call);
  for (const target of checked.keys()) for (const write of target.writes) confined.push(write);
  return confined;
}
