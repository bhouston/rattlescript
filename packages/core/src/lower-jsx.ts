import ts from 'typescript';
import type { Scope } from './loop-inference.js';
import type { Stmt } from '@verifyscript/ir';
import { convert, executable, type Lowering } from './lowering.js';
import { fail, jsxUnsupported, location } from './unsupported.js';

function ungroup(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ? ungroup(node.expression) : node;
}

/** Limit the result to two cases. In particular, no catch can turn a failure of the factory into a return. */
export function jsxFactory(node: ts.Node, jsx: ts.Node, checker: ts.TypeChecker, options: ts.CompilerOptions) {
  const file = node.getSourceFile();
  if (
    !(ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)) ||
    !node.body ||
    !file.fileName.endsWith('.tsx') ||
    node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
  )
    return fail(jsx, jsxUnsupported);
  let empty = 0;
  const elements: (ts.JsxElement | ts.JsxSelfClosingElement)[] = [];
  const visit = (part: ts.Node) => {
    if (ts.isFunctionLike(part)) return;
    if (ts.isTryStatement(part)) fail(part, 'Catching a JSX factory exception is unsupported');
    if (ts.isReturnStatement(part)) {
      const value = part.expression && ungroup(part.expression);
      if (value?.kind === ts.SyntaxKind.NullKeyword) empty++;
      else if (value && (ts.isJsxSelfClosingElement(value) || ts.isJsxElement(value))) elements.push(value);
      else fail(jsx, jsxUnsupported);
      return;
    }
    ts.forEachChild(part, visit);
  };
  visit(node.body);
  if (!empty || !elements.length) fail(jsx, jsxUnsupported);
  // Diagnose a spread or a component tag even if the enclosing component has an opaque props type.
  for (const element of elements) jsxInputs(element);
  const unsupported = 'Use the React JSX runtime without custom factories, import sources or JSX pragmas';
  if (
    options.jsxFactory ||
    options.reactNamespace ||
    options.jsxFragmentFactory ||
    (options.jsxImportSource && options.jsxImportSource !== 'react') ||
    /@jsx\b|@jsx(?:ImportSource|Runtime|Frag)\b/i.test(file.text)
  )
    fail(jsx, unsupported);
  if (options.jsx === ts.JsxEmit.ReactJSX) return 'react/jsx-runtime';
  if (options.jsx === ts.JsxEmit.ReactJSXDev) return 'react/jsx-dev-runtime';
  const importsReact = (element: ts.Node) => {
    const binding = checker.resolveName('React', element, ts.SymbolFlags.Value | ts.SymbolFlags.Alias, false);
    const decl = binding?.declarations?.at(0);
    const clause = decl && (ts.isImportClause(decl) ? decl : ts.isNamespaceImport(decl) ? decl.parent : undefined);
    return (
      clause &&
      clause.phaseModifier === undefined &&
      ts.isImportDeclaration(clause.parent) &&
      ts.isStringLiteral(clause.parent.moduleSpecifier) &&
      clause.parent.moduleSpecifier.text === 'react'
    );
  };
  if (options.jsx === ts.JsxEmit.React && elements.every(importsReact)) return 'React.createElement';
  return fail(jsx, unsupported);
}

/** The true used for a successful factory call is private to this proof. */
export function checkJsxResult(
  body: ts.Expression,
  param: ts.ParameterDeclaration,
  checker: ts.TypeChecker,
  kind = 'JSX',
) {
  const symbol = checker.getSymbolAtLocation(param.name);
  if (!symbol || !ts.isIdentifier(param.name)) fail(param, 'Expected a named ' + kind + ' result');
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) {
      const { parent } = node;
      if (
        !ts.isBinaryExpression(parent) ||
        !['===', '!=='].includes(parent.operatorToken.getText()) ||
        (parent.left === node ? parent.right : parent.left).kind !== ts.SyntaxKind.NullKeyword
      )
        fail(node, 'Compare the ' + kind + ' result directly with null using === or !==');
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
}

function checkPropName(prop: ts.Node, name: string | undefined) {
  if (name === undefined || ['key', 'ref', '__proto__'].includes(name))
    fail(prop, 'Namespaced JSX attributes, key, ref and __proto__ are unsupported');
}

/**
 * The values of `{...{ a, b: x }}`. JavaScript evaluates all of them, in this order, even those that a later prop with
 * the same name replaces. A getter, a method, a computed name and another spread can run code or give any name.
 */
function spreadInputs({ expression }: ts.JsxSpreadAttribute): ts.Expression[] {
  const literal = ungroup(expression);
  if (!ts.isObjectLiteralExpression(literal))
    return fail(expression, 'JSX spreads of anything but an object literal are unsupported. List the props instead');
  return literal.properties.map((p) => {
    if (
      !(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) ||
      !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
    )
      return fail(p, 'JSX spreads of an object literal support only plain properties, such as cx or cx: value');
    checkPropName(p, p.name.text);
    return ts.isPropertyAssignment(p) ? p.initializer : p.name;
  });
}

function jsxInputs(node: ts.JsxElement | ts.JsxSelfClosingElement) {
  const opening = ts.isJsxElement(node) ? node.openingElement : node;
  if (!ts.isIdentifier(opening.tagName) || !/^[a-z]/.test(opening.tagName.text))
    fail(opening, 'Use an intrinsic JSX element, such as <path />');
  const inputs: ts.Expression[] = [];
  for (const prop of opening.attributes.properties) {
    if (ts.isJsxSpreadAttribute(prop)) {
      inputs.push(...spreadInputs(prop));
      continue;
    }
    checkPropName(prop, ts.isIdentifier(prop.name) ? prop.name.text : undefined);
    const init = prop.initializer;
    if (!init || ts.isStringLiteral(init)) continue;
    if (!ts.isJsxExpression(init) || !init.expression) fail(init, 'Expected a scalar JSX prop');
    inputs.push(init.expression);
  }
  if (ts.isJsxElement(node))
    for (const child of node.children) {
      if (ts.isJsxText(child)) continue;
      if (!ts.isJsxExpression(child) || child.dotDotDotToken) fail(child, 'Expected text or a scalar JSX child');
      if (child.expression) inputs.push(child.expression);
    }
  return inputs;
}

/** Evaluate each expression once, in source order, before the possibly throwing factory call. */
export function returnedJsx(
  lowering: Lowering,
  expression: ts.Expression,
  scope: Scope,
  name: string,
): Stmt[] | undefined {
  const node = ungroup(expression);
  if (!ts.isJsxElement(node) && !ts.isJsxSelfClosingElement(node)) return;
  const inputs = jsxInputs(node);
  const values = inputs.map((input) => {
    const value = lowering.expression(input, scope, executable);
    if (!['number', 'float64', 'float32', 'boolean', 'string', 'bigint', 'null', 'undefined'].includes(value.sort))
      fail(input, 'Expected a scalar JSX prop or child');
    return value;
  });
  const loc = location(node);
  return [
    {
      kind: 'external',
      receiver: 'React',
      loc,
      args: values.map((value) => value.expr),
      spec: {
        name,
        params: values.map(({ sort }, i) => ({ name: 'arg' + i, sort })),
        fields: new Set(),
        float64: lowering.float64,
        sort: 'void',
        requires: [],
        ensures: [],
        throws: true,
        declaration: {
          ...loc,
          name,
          declaration:
            name + ' may throw. On normal return it produces a non-null element without changing program values.',
        },
      },
    },
    {
      kind: 'return',
      loc,
      expr: convert({ sort: 'boolean', expr: { kind: 'literal', value: true, loc } }, lowering.fn.sort, node),
    },
  ];
}
