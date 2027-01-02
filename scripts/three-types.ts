// Read the same inventory as extra-reviews.ts without changing the study checkout.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { checkerOptions, resolveImports } from '../packages/core/src/project.js';
import { sourceProgram } from '../packages/core/src/class-types.js';

const root = resolve(process.argv[2] ?? 'target');
const keys = new Set(
  readFileSync(new URL('../studies/expansion/three-baseline.txt', import.meta.url), 'utf8')
    .trim()
    .split(/\r?\n/)
    .slice(2)
    .filter((line) => !line.startsWith('rejected:')),
);
const files = [...new Set([...keys].map((key) => key.split('#')[0]!))];

function measure(numeric: boolean) {
  const options = checkerOptions();
  const host = ts.createCompilerHost(options, true);
  resolveImports(host, options, new Map());
  const paths = files.map((file) => resolve(root, 'src', file));
  const program = numeric ? sourceProgram(paths, options, host) : ts.createProgram(paths, options, host);
  const checker = program.getTypeChecker();
  const seen = new Set<string>();
  const codes = new Map<number, number>();
  let errors = 0,
    affected = 0,
    inside = 0,
    sites = 0,
    resolved = 0;
  function visit(node: ts.Node) {
    if (ts.isPropertyAccessExpression(node) || ts.isCallExpression(node) || ts.isNewExpression(node)) {
      sites++;
      if (!(checker.getTypeAtLocation(node).flags & ts.TypeFlags.Any)) resolved++;
    }
    ts.forEachChild(node, visit);
  }
  for (const [index, path] of paths.entries()) {
    const source = program.getSourceFile(path)!;
    const diagnostics = program
      .getSemanticDiagnostics(source)
      .filter((d) => d.category === ts.DiagnosticCategory.Error);
    errors += diagnostics.length;
    for (const d of diagnostics) codes.set(d.code, (codes.get(d.code) ?? 0) + 1);
    for (const statement of source.statements) {
      const cls = ts.isClassDeclaration(statement) ? statement : undefined;
      for (const node of cls?.members ?? [statement]) {
        if (
          !(ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isAccessor(node)) ||
          !node.name ||
          !node.body
        )
          continue;
        const kind = ts.isGetAccessorDeclaration(node) ? 'get.' : ts.isSetAccessorDeclaration(node) ? 'set.' : '';
        const key = files[index] + '#' + (cls ? cls.name!.text + '.' : '') + kind + node.name.getText();
        if (!keys.has(key)) continue;
        assert(!seen.has(key), key);
        seen.add(key);
        const start = ts.getJSDocCommentsAndTags(node)[0]?.getStart() ?? node.getStart();
        const count = diagnostics.filter((d) => d.start !== undefined && d.start >= start && d.start < node.end).length;
        inside += count;
        if (count) affected++;
        visit(node.body);
      }
    }
  }
  assert.equal(seen.size, keys.size, [...keys].filter((key) => !seen.has(key)).join(', '));
  return { numeric, errors, inside, affected, sites, resolved, codes: Object.fromEntries(codes) };
}

console.log(
  JSON.stringify(
    { typescript: ts.version, files: files.length, declarations: keys.size, runs: [measure(false), measure(true)] },
    null,
    2,
  ),
);
