import type { Diagnostic } from '@verifyscript/ir';
import { replayArrays } from '@verifyscript/ir';
import ts from 'typescript';
import { isAsync } from './lower-await.js';
import { literal, type ReplayPlan } from './regression.js';
import { commentType } from './syntax.js';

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
      if (/^Number\.is(?:Finite|Integer|NaN|SafeInteger)$/.test(name) && node.arguments.length === 1) {
        const value = print(node.arguments[0]!);
        return value && `${name}(${value})`;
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

const expressionOf = (clause: string) =>
  clause
    .trim()
    .replace(/^[A-Za-z_]\w*\s*:\s*/, '')
    .replace(/;$/, '');

/**
 * The call of a method that a counterexample describes. `partial` says that the counterexample leaves out the values
 * and the distinct objects that do not matter to it.
 */
function methodCall(textSource: string, d: Diagnostic, partial: boolean) {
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
        const type = commentType(param)?.getText();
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
        if (!values.length && !partial) return;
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
      const check = predicate(expressionOf(tag.comment), bindings, fields, setup);
      if (!check) return;
      const requires = ts
        .getJSDocTags(method)
        .filter(({ tagName }) => tagName.text === 'requires')
        .map(({ comment }) => predicate(expressionOf(String(comment)), bindings, fields, setup));
      for (const { tagName, comment } of ts.getJSDocTags(cls))
        if (tagName.text === 'invariant')
          for (const root of roots) {
            const own = [...fields].filter((key) => key.startsWith(root + '.'));
            const names = new Set(own.map((key) => 'this' + key.slice(root.length)));
            const holder = new Map([['this', bindings.get(root)!]]);
            requires.push(predicate(expressionOf(String(comment)), holder, names, setup));
          }
      const call = ['this', ...args].map((key) => bindings.get(key)).join(', ');
      return { name: cls.name.text, member: method.name.text, code: method.getText(), setup, call, check, requires };
    }
  }
}

/** A test that calls the method of a counterexample. */
export function methodReplay(textSource: string, d: Diagnostic, specifier: string, index: number, partial = false) {
  const found = methodCall(textSource, d, partial);
  if (!found) return;
  const { name, member, setup, call, check } = found;
  return `import { ${JSON.stringify(name)} as subject${index} } from ${JSON.stringify(specifier)};
test(${JSON.stringify(name + '.' + member)}, () => {
  ${setup.join('\n  ')}
  const result = subject${index}.prototype[${JSON.stringify(member)}].call(${call});
  assert.ok(${check});
});
`;
}

/** The same call for `vsc replay`. */
export function methodPlan(textSource: string, d: Diagnostic): ReplayPlan {
  // The call itself shows whether the values that are left out matter.
  const found = methodCall(textSource, d, true);
  if (!found) return { reason: 'unsupported-isolated-method' };
  const { name, member, code, setup, call, check, requires } = found;
  if (requires.includes(undefined)) return { reason: 'unsupported-precondition' };
  const path = [name, 'prototype', member];
  const guard = requires.join(' && ') || 'true';
  return { name: `${name}.${member}`, path, code, setup: setup.join('\n  '), args: call, check, guard };
}
