import ts from 'typescript';
import { isLabel, unwrap, tableLimit, type Table } from './constant-tables.js';
import { bindingOf, bindingsOf, isGlobal, namesOf } from './scopes.js';
import { usesEval } from './module-writes.js';

// Follow only callbacks that copy two bindings directly to a pair. Reject
// default values, rest patterns, async arrows and reads of captured names.
function mapping(node: ts.Expression, method: string) {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.name.text !== method ||
    node.arguments.length !== 1
  )
    return;
  const fn = node.arguments[0]!;
  if (!ts.isArrowFunction(fn) || fn.modifiers?.length || fn.parameters.length !== 1 || ts.isBlock(fn.body)) return;
  const param = fn.parameters[0]!;
  if (param.initializer || param.dotDotDotToken) return;
  return { source: unwrap(node.expression.expression), name: param.name, body: unwrap(fn.body) };
}

function bindings(pattern: ts.BindingName) {
  if (!ts.isArrayBindingPattern(pattern) || pattern.elements.length !== 2) return;
  const names: ts.Identifier[] = [];
  for (const item of pattern.elements) {
    if (!ts.isBindingElement(item) || item.dotDotDotToken || item.initializer || !ts.isIdentifier(item.name)) return;
    names.push(item.name);
  }
  return names;
}

function pair(node: ts.Expression, first: ts.Identifier, second: ts.Identifier) {
  if (!ts.isArrayLiteralExpression(node) || node.elements.length !== 2) return false;
  const [a, b] = node.elements;
  return ts.isIdentifier(a!) && bindingOf(a) === first && ts.isIdentifier(b!) && bindingOf(b) === second;
}

// Object.entries(groups).flatMap(([group, items]) => items.map(item => [item, group]))
function grouped(node: ts.Expression, named: (id: ts.Identifier) => Table | undefined) {
  const outer = mapping(node, 'flatMap');
  if (!outer) return;
  const { source } = outer;
  if (
    !ts.isCallExpression(source) ||
    !ts.isPropertyAccessExpression(source.expression) ||
    source.expression.name.text !== 'entries' ||
    !ts.isIdentifier(source.expression.expression) ||
    source.expression.expression.text !== 'Object' ||
    !isGlobal(source.expression.expression) ||
    source.arguments.length !== 1 ||
    !ts.isIdentifier(source.arguments[0]!)
  )
    return;
  const id = source.arguments[0];
  const inner = mapping(outer.body, 'map');
  const names = bindings(outer.name);
  if (
    !inner ||
    !names ||
    !ts.isIdentifier(inner.source) ||
    bindingOf(inner.source) !== names[1] ||
    !ts.isIdentifier(inner.name) ||
    !pair(inner.body, inner.name, names[0]!)
  )
    return;
  const groups = named(id);
  if (groups?.kind !== 'object') return;
  // The outer table can be frozen while each array is still writable.
  // Allow no other use of the source, and require its own inline rows.
  const declaration = bindingOf(id)?.parent;
  const file = id.getSourceFile();
  if (
    !declaration ||
    !ts.isVariableDeclaration(declaration) ||
    !declaration.initializer ||
    !ts.isObjectLiteralExpression(declaration.initializer) ||
    declaration.initializer.properties.some(ts.isSpreadAssignment) ||
    !ts.isExternalModule(file) ||
    ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export ||
    usesEval(file) ||
    namesOf(file)
      .get(id.text)!
      .some((use) => use !== id && !isLabel(use) && bindingsOf(use).includes(declaration.name as ts.Identifier))
  )
    return;
  const entries: Table['entries'] = [];
  const seen = new Set<string>();
  for (const { name, value } of groups.entries) {
    // Integer keys would enumerate in numeric order, not literal order.
    if (name === undefined || seen.has(name) || /^\d+$/.test(name) || !ts.isArrayLiteralExpression(value)) return;
    seen.add(name);
    for (const key of value.elements) {
      if (!ts.isStringLiteralLike(key)) return;
      if (entries.length >= tableLimit) return;
      entries.push({ key, value: key, part: name });
    }
  }
  return entries;
}

function spread(node: ts.Expression, named: (id: ts.Identifier) => Table | undefined) {
  let input = node;
  const map = mapping(node, 'map');
  if (map) {
    const names = bindings(map.name);
    if (
      !names ||
      !pair(map.body, names[1]!, names[0]!) ||
      !ts.isArrayLiteralExpression(map.source) ||
      map.source.elements.length !== 1 ||
      !ts.isSpreadElement(map.source.elements[0]!)
    )
      return;
    input = map.source.elements[0].expression;
  }
  if (!ts.isIdentifier(input)) return;
  const source = named(input);
  if (source?.kind !== 'Map') return;
  // A repeated key keeps its first position and its last value before iteration.
  const unique = new Map<string, Table['entries'][number]>();
  for (const entry of source.entries) {
    if (
      !entry.key ||
      !ts.isStringLiteralLike(entry.key) ||
      entry.part !== undefined ||
      !ts.isStringLiteralLike(entry.value)
    )
      return;
    unique.set(entry.key.text, entry);
  }
  return [...unique.values()].map((entry) => (map ? { key: entry.value, value: entry.key! } : entry));
}

export function mapEntries(node: ts.Expression, named: (id: ts.Identifier) => Table | undefined) {
  if (!ts.isArrayLiteralExpression(node)) return grouped(node, named);
  const entries: Table['entries'] = [];
  for (const item of node.elements) {
    if (!ts.isSpreadElement(item)) return;
    const copied = spread(unwrap(item.expression), named);
    if (!copied || entries.length + copied.length > tableLimit) return;
    entries.push(...copied);
  }
  return entries;
}
