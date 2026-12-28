import ts from 'typescript';
import { bindingName } from './jsdoc-numeric.js';

// The node in which a declared name is visible.
function scopeOf(name: ts.Identifier): ts.Node {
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

const names = new WeakMap<ts.SourceFile, Map<string, ts.Identifier[]>>();
export function namesOf(file: ts.SourceFile) {
  const cached = names.get(file);
  if (cached) return cached;
  const found = new Map<string, ts.Identifier[]>();
  names.set(file, found);
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const list = found.get(node.text);
      if (list) list.push(node);
      else found.set(node.text, [node]);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const declarations = new WeakMap<ts.SourceFile, Map<string, ts.Identifier[]>>();
/** The identifiers that declare a name in a file. A long list of objects has the same names at each item. */
function declarationsOf(name: string, file: ts.SourceFile) {
  const found = declarations.get(file) ?? new Map<string, ts.Identifier[]>();
  declarations.set(file, found);
  const all = found.get(name) ?? (namesOf(file).get(name) ?? []).filter(bindingName);
  found.set(name, all);
  return all;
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
    const here = declared.filter((name) => scopeOf(name) === node && seen(name));
    if (here.length) return here;
    child = node;
  }
  return [];
}

/** Whether a name denotes a global where it is used, also one that the file describes with `declare`. */
export const isGlobal = (use: ts.Identifier) =>
  bindingsOf(use).every(
    (name) => ts.getCombinedModifierFlags(name.parent as ts.Declaration) & ts.ModifierFlags.Ambient,
  );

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
