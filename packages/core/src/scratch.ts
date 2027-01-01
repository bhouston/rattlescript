import ts from 'typescript';
import type { ClassRef, Methods } from './methods.js';

// @scratch is a module-level privacy assertion. Its object must stay
// unreachable by callers, and calls may not reenter the module. Unchecked
// code is outside isolated verification, so these are integration obligations.
export class Scratch {
  private fixed = new Set<string>();
  private objects = new Map<string, { root: string; type: ClassRef }>();
  private values = new Map<string, Map<string, string>>();

  /** The object of a private constant that the statements of the file declare. */
  declared(file: ts.SourceFile, name: string, methods: Methods) {
    const id = file.fileName + '#' + name;
    const cached = this.objects.get(id);
    if (cached) return cached;
    for (const stmt of file.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      const jsdoc = ts.getJSDocTags(stmt);
      const tags = jsdoc.map((t) => t.tagName.text);
      // `@fixed a b c` names the fields that keep the constructor arguments.
      // `@fixedXYZ` is the legacy spelling of `@fixed x y z`.
      const fixedTag = jsdoc.find((t) => t.tagName.text === 'fixed' || t.tagName.text === 'fixedXYZ');
      const fixed =
        fixedTag &&
        (fixedTag.tagName.text === 'fixedXYZ'
          ? ['x', 'y', 'z']
          : (ts.getTextOfJSDocComment(fixedTag.comment) ?? '').split(/[\s,]+/).filter(Boolean));
      if (!fixed && !tags.includes('scratch')) continue;
      const declarations = stmt.declarationList.declarations;
      const decl = declarations[0];
      if (!decl || decl.name.getText() !== name) continue;
      const value = decl.initializer;
      if (
        stmt.modifiers?.length ||
        !(stmt.declarationList.flags & ts.NodeFlags.Const) ||
        declarations.length !== 1 ||
        !value ||
        !ts.isNewExpression(value) ||
        !ts.isIdentifier(value.expression) ||
        (fixed
          ? !fixed.length ||
            new Set(fixed).size !== fixed.length ||
            fixed.some((f) => !/^[A-Za-z_]\w*$/.test(f)) ||
            value.arguments?.length !== fixed.length ||
            tags.filter((t) => t === 'fixed' || t === 'fixedXYZ').length !== 1 ||
            tags.includes('scratch')
          : value.arguments?.length)
      )
        throw new Error(
          fixed
            ? 'Expected a private @fixed const initialized with one literal argument per named field'
            : 'Expected a private @scratch const initialized with new Class()',
        );
      for (const s of file.statements) {
        if (
          (ts.isExportAssignment(s) && s.expression.getText() === name) ||
          (ts.isExportDeclaration(s) &&
            !s.moduleSpecifier &&
            s.exportClause &&
            ts.isNamedExports(s.exportClause) &&
            s.exportClause.elements.some((e) => (e.propertyName ?? e.name).text === name))
        )
          throw new Error('Cannot export a scratch object');
      }
      if (!fixed && escapes(file, name))
        throw new Error('Scratch objects cannot escape through a return or module alias');
      const type = { file, name: value.expression.text };
      const cls = methods.resolve(type);
      if (fixed) checkFixed(cls, fixed, decl);
      const root = 'scratch$$' + this.objects.size;
      const ref = { root, type };
      this.objects.set(id, ref);
      const cells = new Map<string, string>();
      // checkFixed proved that these private fields keep the constructor arguments.
      if (fixed) {
        value.arguments!.forEach((n, i) => {
          if (!ts.isNumericLiteral(n)) throw new Error('Expected literal @fixed arguments');
          cells.set(fixed[i]!, n.text);
        });
        this.fixed.add(root);
      }
      this.values.set(root, cells);
      return ref;
    }
  }

  /** The fields that nothing changes. */
  fixedFields(root: string) {
    return this.fixed.has(root) ? this.values.get(root)! : new Map<string, string>();
  }
}

// Whether code gives the object `name` to something that outlives a call: a
// result, a property, a literal or a module variable. A local alias is followed.
// Arguments may be kept by the callee, which remains an assumption.
function escapes(node: ts.Node, name: string): boolean {
  if (ts.isIdentifier(node) && node.text === name) {
    let value: ts.Node = node;
    for (;;) {
      const { parent } = value;
      const arm =
        ts.isParenthesizedExpression(parent) ||
        (ts.isConditionalExpression(parent) && parent.condition !== value) ||
        (ts.isBinaryExpression(parent) &&
          (['&&', '||', '??'].includes(parent.operatorToken.getText()) ||
            (parent.right === value && [',', '='].includes(parent.operatorToken.getText()))));
      if (!arm) break;
      if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) return true;
      value = parent;
    }
    const { parent } = value;
    if (ts.isVariableDeclaration(parent) && parent.initializer === value) {
      const block = parent.parent.parent.parent;
      if (ts.isSourceFile(block) || !ts.isIdentifier(parent.name)) return true;
      return parent.name.text !== name && escapes(block, parent.name.text);
    }
    return (
      ts.isReturnStatement(parent) ||
      ts.isYieldExpression(parent) ||
      (ts.isArrowFunction(parent) && parent.body === value) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isShorthandPropertyAssignment(parent) ||
      ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)) && parent.initializer === value)
    );
  }
  return !!ts.forEachChild(node, (child) => escapes(child, name));
}

const isThis = (n: ts.Node) => n.kind === ts.SyntaxKind.ThisKeyword;

// `@fixed` cells are sound only if construction stores each literal argument
// unchanged and no module code writes or leaks the constant (#209).
function checkFixed(cls: ts.ClassDeclaration, fixed: string[], decl: ts.VariableDeclaration) {
  // The constructor must be exactly `this.f_i = p_i;` per named field. A
  // default never runs because every argument is a literal.
  const ctors = cls.members.filter(ts.isConstructorDeclaration);
  const ctor = ctors[0];
  const params = ctor?.parameters ?? [];
  const stores = ctor?.body?.statements ?? [];
  const stored = (s: ts.Statement, i: number) =>
    ts.isExpressionStatement(s) &&
    ts.isBinaryExpression(s.expression) &&
    s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(s.expression.left) &&
    isThis(s.expression.left.expression) &&
    s.expression.left.name.text === fixed[i] &&
    ts.isIdentifier(s.expression.right) &&
    s.expression.right.text === params[i]?.name.getText();
  // Members that run during class definition or construction must not
  // intercept the stores. A static block may only set prototype flags.
  const inert = (m: ts.ClassElement) =>
    ts.isMethodDeclaration(m) ||
    ts.isConstructorDeclaration(m) ||
    (ts.isClassStaticBlockDeclaration(m) &&
      m.body.statements.every(
        (s) =>
          ts.isExpressionStatement(s) &&
          ts.isBinaryExpression(s.expression) &&
          s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(s.expression.left) &&
          ts.isPropertyAccessExpression(s.expression.left.expression) &&
          isThis(s.expression.left.expression.expression) &&
          s.expression.left.expression.name.text === 'prototype' &&
          !fixed.includes(s.expression.left.name.text) &&
          (s.expression.right.kind === ts.SyntaxKind.TrueKeyword ||
            s.expression.right.kind === ts.SyntaxKind.FalseKeyword),
      ));
  if (
    cls.heritageClauses?.length ||
    ctors.length !== 1 ||
    params.length !== fixed.length ||
    params.some((p) => p.dotDotDotToken ?? !ts.isIdentifier(p.name)) ||
    stores.length !== fixed.length ||
    !stores.every(stored) ||
    !cls.members.every(inert)
  )
    throw new Error('A @fixed class constructor must store each argument unchanged in its named field, in order');

  // Other code may only read a field or pass the constant to a `this` method
  // inside a function. Callee writes are checked on verified call paths.
  const name = decl.name.getText();
  const use = (id: ts.Identifier) => {
    const p = id.parent;
    if (
      ts.isPropertyAccessExpression(p) &&
      p.expression === id &&
      !ts.isCallExpression(p.parent) &&
      !(
        ts.isBinaryExpression(p.parent) &&
        p.parent.left === p &&
        p.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        p.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      ) &&
      !ts.isPrefixUnaryExpression(p.parent) &&
      !ts.isPostfixUnaryExpression(p.parent) &&
      !ts.isDeleteExpression(p.parent)
    )
      return true;
    return (
      ts.isCallExpression(p) &&
      p.arguments.includes(id) &&
      ts.isPropertyAccessExpression(p.expression) &&
      (isThis(p.expression.expression) ||
        (ts.isPropertyAccessExpression(p.expression.expression) && isThis(p.expression.expression.expression)))
    );
  };
  const visit = (n: ts.Node, inFunction: boolean): void => {
    if (
      ts.isIdentifier(n) &&
      n.text === name &&
      n !== decl.name &&
      !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
      !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) &&
      !(inFunction && use(n))
    )
      throw new Error('A @fixed constant may only be read or passed to a this method inside a function');
    ts.forEachChild(n, (c) => visit(c, inFunction || ts.isFunctionLike(n)));
  };
  visit(decl.getSourceFile(), false);
}

/** A two-statement fluent update. The normal lowering checks the field and the argument type. */
export function fluentField(method: ts.MethodDeclaration, previous?: string) {
  const statements = method.body?.statements;
  const param = method.parameters[0];
  if (
    !statements ||
    statements.length !== 2 ||
    method.parameters.length !== 1 ||
    !param ||
    param.initializer ||
    param.dotDotDotToken ||
    !ts.isIdentifier(param.name)
  )
    return;
  const [first, last] = statements;
  if (
    !ts.isReturnStatement(last!) ||
    last!.expression?.kind !== ts.SyntaxKind.ThisKeyword ||
    !ts.isExpressionStatement(first!) ||
    !ts.isBinaryExpression(first!.expression)
  )
    return;
  const { left, right, operatorToken } = first!.expression;
  if (
    !ts.isPropertyAccessExpression(left) ||
    left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
    !ts.isIdentifier(left.name) ||
    !ts.isIdentifier(right) ||
    right.text !== param.name.text
  )
    return;
  const field = left.name.text;
  const cls = method.parent;
  if (
    field === '__proto__' ||
    method.asteriskToken ||
    !ts.isClassDeclaration(cls) ||
    cls.heritageClauses ||
    cls.members.some(
      (m) => m.name && (ts.isComputedPropertyName(m.name) || (!ts.isPropertyDeclaration(m) && m.name.text === field)),
    )
  )
    return;
  if (
    operatorToken.kind === ts.SyntaxKind.EqualsToken ||
    (field === previous && operatorToken.kind === ts.SyntaxKind.PlusEqualsToken)
  )
    return field;
}
