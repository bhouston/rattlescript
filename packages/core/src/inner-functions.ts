import ts from 'typescript';
import { unreached } from './contract-expression.js';
import type { Scope } from './loop-inference.js';
import type { Lowering } from './lowering.js';
import { fail } from './unsupported.js';
import { commentType } from './syntax.js';

/** A function inside a checked one, or one that a call passes. */
export type Inner = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration;

const lowerings = new WeakMap<Lowering, Set<Inner>>();
/** The functions inside the checked one whose calls are being lowered, also in a function that is lowered on its own. */
export function active(lowering: Lowering): Set<Inner> {
  const root = lowering.outer ?? lowering;
  const set = lowerings.get(root) ?? new Set();
  lowerings.set(root, set);
  return set;
}

const calls = new WeakMap<Lowering, Set<Inner>>();
export const calledFunctions = (lowering: Lowering) => calls.get(lowering);

export function noteCall(lowering: Lowering, node: ts.CallExpression, fn: Inner) {
  const root = lowering.outer ?? lowering;
  const running = active(lowering);
  // Even dead calls are lowered. A nested call counts only if its caller
  // also has a path from the checked function.
  const called = calls.get(root) ?? new Set<Inner>();
  if (!unreached(node) && [...running].every((outer) => called.has(outer))) calls.set(root, called.add(fn));
}

export function strip(node: ts.Expression): ts.Expression {
  let inner = node;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  return inner;
}

export const isFunctionValue = (node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node);

/** The function that a declaration gives a name for good: a `const` or a function declaration. */
export function declares(d: ts.Node): Inner | undefined {
  if (ts.isFunctionDeclaration(d)) return d;
  if (
    !ts.isVariableDeclaration(d) ||
    !ts.isIdentifier(d.name) ||
    !d.initializer ||
    !ts.isVariableDeclarationList(d.parent) ||
    (d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const
  )
    return;
  const value = strip(d.initializer);
  return isFunctionValue(value) ? value : undefined;
}

/** A second local const can name an earlier arrow in the same function body.
 * Looking only one declaration back rules out cycles and aliases of mutable functions. */
export function localAlias(lowering: Lowering, d: ts.Node) {
  if (
    lowering.projected ||
    !ts.isVariableDeclaration(d) ||
    !ts.isIdentifier(d.name) ||
    !d.initializer ||
    !ts.isIdentifier(d.initializer) ||
    d.type ||
    commentType(d) ||
    !ts.isVariableDeclarationList(d.parent) ||
    (d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
    !ts.isVariableStatement(d.parent.parent) ||
    d.parent.parent.parent !== lowering.declaration.body
  )
    return;
  const [target, ...others] = lowering.checker.getSymbolAtLocation(d.initializer)?.declarations ?? [];
  if (
    !target ||
    others.length ||
    target.end >= d.pos ||
    !ts.isVariableDeclaration(target) ||
    !ts.isVariableDeclarationList(target.parent) ||
    !ts.isVariableStatement(target.parent.parent) ||
    target.parent.parent.parent !== lowering.declaration.body
  )
    return;
  const fn = declares(target);
  return fn && ts.isArrowFunction(fn) ? fn : undefined;
}

/**
 * The function inside the checked one that a name means. A name without one declaration that can be followed has none,
 * and then no caller treats it as a function that is known.
 */
export function named(lowering: Lowering, id: ts.Identifier): Inner | undefined {
  const { checker } = lowering;
  // A function inside a function is lowered with the names of the outermost one.
  const { declaration } = lowering.outer ?? lowering;
  const symbol = ts.isShorthandPropertyAssignment(id.parent) ? undefined : checker.getSymbolAtLocation(id);
  const [d, ...others] = symbol?.declarations ?? [];
  if (!d || others.length) return;
  const fn = declares(d) ?? localAlias(lowering, d);
  if (!fn || fn === declaration || !ts.findAncestor(d.parent, (n) => n === declaration)) return;
  // In a script, a function declaration in a block gives its value to a function of the same name around the block.
  const twin = (node: ts.Node): boolean =>
    (ts.isFunctionDeclaration(node) && node !== d && node.name?.text === id.text) || !!ts.forEachChild(node, twin);
  if (ts.isFunctionDeclaration(d) && twin(declaration))
    fail(id, `Two functions inside the function are named ${id.text}. Give each a name of its own`);
  return fn;
}

/** Whether the declaration of a function inside the checked one has run where the name is used. */
export function declared(lowering: Lowering, id: ts.Identifier, fn: Inner, scope: Scope): boolean {
  // A function declaration has its value from the start of its block. What it reads is looked up where it is called.
  return ts.isFunctionDeclaration(fn) || scope.has('#' + lowering.irName(id));
}

export const early = (id: ts.Identifier) =>
  fail(id, `${id.text} is used here before its declaration has run. Declare it first`);

/** The arrow function that an argument of an array method names, or the argument itself. */
export function callbackArgument(lowering: Lowering, arg: ts.Expression | undefined, scope: Scope) {
  const id = arg && strip(arg);
  const fn = id && ts.isIdentifier(id) ? named(lowering, id) : undefined;
  if (!fn) return arg;
  if (!ts.isArrowFunction(fn))
    fail(arg!, `Declare ${id!.getText()} as a const with an arrow function to pass it to an array method`);
  if (!declared(lowering, id as ts.Identifier, fn, scope)) early(id as ts.Identifier);
  if (lowering.projected)
    fail(arg!, 'A function inside a method or inside a function checked with --isolated is unsupported');
  return fn;
}

/** Whether an argument is a function: one that is written there, or the name of one. */
export const givesFunction = (lowering: Lowering, node: ts.Expression): boolean => {
  const value = strip(node);
  return (
    isFunctionValue(value) || (ts.isIdentifier(value) && (!!named(lowering, value) || !!lowering.signatureOf(value)))
  );
};
