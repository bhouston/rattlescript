import ts from 'typescript';
import { bindingName } from './jsdoc-numeric.js';

// The node in which a declared name is visible.
export function scopeOf(name: ts.Identifier): ts.Node {
  let node: ts.Node = name.parent;
  while (ts.isBindingElement(node) || ts.isBindingName(node)) node = node.parent;
  if (ts.isParameter(node) || ts.isFunctionExpression(node) || ts.isClassExpression(node))
    return ts.isParameter(node) ? node.parent : node;
  const hoisted =
    ts.isVariableDeclaration(node) &&
    ts.isVariableDeclarationList(node.parent) &&
    !(node.parent.flags & ts.NodeFlags.BlockScoped);
  return ts.findAncestor(
    node.parent,
    (n) =>
      ts.isSourceFile(n) ||
      ts.isFunctionLike(n) ||
      ts.isClassStaticBlockDeclaration(n) ||
      (!hoisted &&
        (ts.isBlock(n) ||
          ts.isCaseBlock(n) ||
          ts.isCatchClause(n) ||
          ts.isForStatement(n) ||
          ts.isForInStatement(n) ||
          ts.isForOfStatement(n))),
  )!;
}

function add<K>(index: Map<K, ts.Identifier[]>, key: K, id: ts.Identifier) {
  const list = index.get(key);
  if (list) list.push(id);
  else index.set(key, [id]);
}

const names = new WeakMap<ts.SourceFile, Map<string, ts.Identifier[]>>();
export function namesOf(file: ts.SourceFile) {
  const cached = names.get(file);
  if (cached) return cached;
  const found = new Map<string, ts.Identifier[]>();
  names.set(file, found);
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) add(found, node.text, node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

// Index declarations by scope once per name. A file can have many unrelated locals named i.
const declarations = new WeakMap<ts.Identifier[], Map<ts.Node, ts.Identifier[]>>();
function declarationsOf(name: string, file: ts.SourceFile) {
  const uses = namesOf(file).get(name);
  if (!uses) return;
  const cached = declarations.get(uses);
  if (cached) return cached;
  const scopes = new Map<ts.Node, ts.Identifier[]>();
  for (const id of uses) if (bindingName(id)) add(scopes, scopeOf(id), id);
  declarations.set(uses, scopes);
  return scopes;
}

// The declaration that a use of a name refers to, or undefined for a global or
// a name that is declared twice in one scope.
export function bindingOf(use: ts.Identifier): ts.Identifier | undefined {
  const here = bindingsOf(use);
  return here.length === 1 ? here[0] : undefined;
}

const bindings = new WeakMap<ts.Identifier, ts.Identifier[]>();
/** The declarations that a use of a name may refer to: several if one scope declares it again. */
export function bindingsOf(use: ts.Identifier): ts.Identifier[] {
  const cached = bindings.get(use) ?? findBindings(use);
  bindings.set(use, cached);
  return cached;
}

const findBindings = (use: ts.Identifier) => bindingsFrom(use.text, use, use);

/**
 * The declarations that a name refers to in code that stands in `from`, in or before its child `inside`. A clause of a
 * comment is such code: it is no node of the file, and it is read where its call goes.
 */
export function bindingsFrom(text: string, from: ts.Node, inside: ts.Node): ts.Identifier[] {
  const declared = declarationsOf(text, from.getSourceFile());
  if (!declared?.size) return [];
  let child = inside;
  // The function that has the decorator which contains the use. The decorator runs outside it.
  let decorated: ts.Node | undefined;
  for (let node: ts.Node = from; node; node = node.parent) {
    if (ts.isDecorator(node)) decorated = ts.isParameter(node.parent) ? node.parent.parent : node.parent;
    // The parameters of a function do not see the variables of its body, and a computed name sees neither.
    const seen = (name: ts.Identifier) =>
      !ts.isFunctionLike(node) ||
      name === from ||
      child === (node as ts.FunctionLikeDeclaration).body ||
      (!ts.isComputedPropertyName(child) && node !== decorated && name.end <= node.parameters.end);
    const here = declared.get(node)?.filter(seen);
    if (here?.length) return here;
    child = node;
  }
  return [];
}

/** Whether a file only describes a declaration, with `declare` or in `declare global`. */
export const isAmbient = (d: ts.Node) =>
  !!(ts.getCombinedModifierFlags(d as ts.Declaration) & ts.ModifierFlags.Ambient) ||
  !!ts.findAncestor(d, ({ flags }) => !!(flags & ts.NodeFlags.GlobalAugmentation));

/** Whether a name denotes a global where it is used, also one that the file only describes. */
export const isGlobal = (use: ts.Identifier) => bindingsOf(use).every((name) => isAmbient(name.parent));

/** Whether an expression is `void 0`, which gives undefined. Any other operand of `void` could run code. */
export function isVoidZero(node: ts.Node): boolean {
  if (!ts.isVoidExpression(node)) return false;
  let operand: ts.Expression = node.expression;
  while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
  return ts.isNumericLiteral(operand);
}

/** Whether a name is a `var` of the file, also one inside a block. */
export const isFileVar = (use: ts.Identifier) =>
  bindingsOf(use).some((name) => {
    let node: ts.Node = name.parent;
    while (ts.isBindingElement(node) || ts.isBindingName(node)) node = node.parent;
    return (
      ts.isVariableDeclaration(node) &&
      !(ts.getCombinedNodeFlags(node) & ts.NodeFlags.BlockScoped) &&
      ts.isSourceFile(scopeOf(name))
    );
  });
