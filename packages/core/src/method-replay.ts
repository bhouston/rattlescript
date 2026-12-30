import type { Diagnostic } from '@verifyscript/ir';
import { replayArrays } from '@verifyscript/ir';
import ts from 'typescript';
import { isAsync } from './lower-await.js';
import { literal } from './regression.js';

// Only print a small, pure expression language. Never splice the original
// JSDoc into executable code. Snapshot old(field) before calling the method.
function predicate(text: string, bindings: Map<string, string>, fields: Set<string>, setup: string[]) {
  const source = ts.createSourceFile('post.js', '(' + text + ')', ts.ScriptTarget.ES2022, true);
  const stmt = source.statements[0];
  if (source.statements.length !== 1 || !ts.isExpressionStatement(stmt)) return;
  const ops = new Set(['+', '-', '*', '/', '&', '<', '>', '<=', '>=', '===', '!==', '&&', '||']);
  function print(node: ts.Expression): string | undefined {
    if (ts.isParenthesizedExpression(node)) return print(node.expression);
    if (ts.isNumericLiteral(node)) return String(Number(node.text));
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return node.getText();
    if (ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword) return bindings.get(node.getText());
    if (ts.isPropertyAccessExpression(node) && fields.has(node.getText())) {
      const root = bindings.get(node.expression.getText());
      if (root) return root + '[' + JSON.stringify(node.name.text) + ']';
    }
    if (ts.isBinaryExpression(node) && ops.has(node.operatorToken.getText())) {
      const a = print(node.left),
        b = print(node.right);
      if (a && b) return '(' + a + ' ' + node.operatorToken.getText() + ' ' + b + ')';
    }
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText();
      if (name === 'old' && node.arguments.length === 1 && fields.has(node.arguments[0].getText())) {
        const field = print(node.arguments[0]);
        if (!field) return;
        const id = 'before' + setup.length;
        setup.push('const ' + id + ' = ' + field + ';');
        return id;
      }
      if (node.arguments.length === 2) {
        const a = print(node.arguments[0]),
          b = print(node.arguments[1]);
        if (a && b && name === 'Object.is') return 'Object.is(' + a + ', ' + b + ')';
        if (a && b && name === 'implies') return '(!(' + a + ') || (' + b + '))';
      }
    }
  }
  return print(stmt.expression);
}

/** `partial` says that the counterexample leaves out the values and the distinct objects that do not matter to it. */
export function methodReplay(textSource: string, d: Diagnostic, specifier: string, index: number, partial = false) {
  const source = ts.createSourceFile(d.file, textSource, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const model = { ...d.counterexample };
  const offset = source.getPositionOfLineAndCharacter(d.line - 1, d.column - 1);
  for (const cls of source.statements) {
    if (!ts.isClassDeclaration(cls) || !cls.name) continue;
    const flags = ts.getCombinedModifierFlags(cls);
    const named = source.statements.some(
      (stmt) =>
        ts.isExportDeclaration(stmt) &&
        !stmt.moduleSpecifier &&
        stmt.exportClause &&
        ts.isNamedExports(stmt.exportClause) &&
        stmt.exportClause.elements.some((item) => !item.propertyName && item.name.text === cls.name!.text),
    );
    if (!named && (!(flags & ts.ModifierFlags.Export) || flags & ts.ModifierFlags.Default)) continue;
    for (const method of cls.members) {
      if (!ts.isMethodDeclaration(method) || !ts.isIdentifier(method.name) || !method.body || isAsync(method)) continue;
      const tag = ts
        .getJSDocTags(method)
        .find((t) => t.tagName.text === 'ensures' && t.getStart() <= offset && offset < t.end);
      if (typeof tag?.comment !== 'string') continue;
      const bindings = new Map<string, string>([['result', 'result']]);
      const roots = ['this'];
      const args: string[] = [];
      for (const param of method.parameters) {
        const key = param.name.getText();
        args.push(key);
        const type = ts.getJSDocType(param)?.getText();
        if (type === cls.name.text) roots.push(key);
        else {
          const value = literal(
            type ?? '',
            model[key],
            d.counterexample && replayArrays.get(d.counterexample)?.get(key),
          );
          if (!value) return;
          bindings.set(key, value);
        }
      }
      const aliased = (a: string, b: string) => [model[`alias.${a}.${b}`], model[`alias.${b}.${a}`]].includes('true');
      const mentioned = [...(method.body.getText() + tag.comment).matchAll(/\b(\w+)\.(\w+)\b/g)];
      for (const [, , field] of partial ? mentioned.filter(([, root]) => roots.includes(root!)) : [])
        for (const root of roots)
          model[`${root}.${field}`] ??=
            roots.flatMap((other) => (aliased(other, root) ? (model[`${other}.${field}`] ?? []) : []))[0] ?? '0';
      const setup: string[] = [];
      const fields = new Set<string>();
      const shared = new Map<string, string[]>();
      for (const [i, root] of roots.entries()) {
        const values: string[] = [];
        for (const [key, raw] of Object.entries(model)) {
          if (!key.startsWith(root + '.')) continue;
          const field = key.slice(root.length + 1);
          const value = literal('number', raw);
          if (!value || !/^[A-Za-z_]\w*$/.test(field)) return;
          fields.add(key);
          values.push('[' + JSON.stringify(field) + ']: ' + value);
        }
        if (!values.length) return;
        let ref = 'object' + i;
        for (const other of roots.slice(0, i))
          if (aliased(other, root)) ref = bindings.get(other)!;
          else if (!partial && model['alias.' + other + '.' + root] !== 'false') return;
        if (ref === 'object' + i) {
          setup.push('const ' + ref + ' = { ' + values.join(', ') + ' };');
          shared.set(ref, values);
        } else {
          // Each root of a mutator must supply the complete set of numeric
          // fields. Never discard a field from a later alias.
          const previous = shared.get(ref)!;
          if (previous.length !== values.length || values.some((v) => !previous.includes(v))) return;
        }
        bindings.set(root, ref);
      }
      function unsupported(n: ts.Node): boolean {
        return (
          ts.isCallExpression(n) ||
          ts.isElementAccessExpression(n) ||
          ts.isPrivateIdentifier(n) ||
          ts.isThrowStatement(n) ||
          (ts.isPropertyAccessExpression(n) && !fields.has(n.getText())) ||
          !!ts.forEachChild(n, unsupported)
        );
      }
      if (unsupported(method.body)) return;
      const text = tag.comment
        .trim()
        .replace(/^[A-Za-z_]\w*\s*:\s*/, '')
        .replace(/;$/, '');
      const check = predicate(text, bindings, fields, setup);
      if (!check) return;
      const name = cls.name.text;
      const member = method.name.text;
      const call = ['this', ...args].map((key) => bindings.get(key)).join(', ');
      return `import { ${JSON.stringify(name)} as subject${index} } from ${JSON.stringify(specifier)};
test(${JSON.stringify(name + '.' + member)}, () => {
  ${setup.join('\n  ')}
  const result = subject${index}.prototype[${JSON.stringify(member)}].call(${call});
  assert.ok(${check});
});
`;
    }
  }
}
