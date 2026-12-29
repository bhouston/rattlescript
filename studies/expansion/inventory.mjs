import { deepStrictEqual, strictEqual } from 'node:assert';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

// Include anonymous functions, callbacks and arrows. For example, Ramda
// exports many functions by passing a function expression to a curry helper.
export function inventory(cwd, roots) {
  const files = new Set();
  function collect(path) {
    if (statSync(path).isDirectory()) {
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        if (
          entry.isSymbolicLink() ||
          /^(tests?\.|test-)/.test(entry.name) ||
          /^(node_modules|tests?|__tests__|__fixtures__)$/.test(entry.name)
        )
          continue;
        collect(join(path, entry.name));
      }
    } else if (/\.[cm]?[jt]sx?$/.test(path) && !/\.(d|test|spec|bench)\.[cm]?[jt]sx?$/.test(path)) files.add(path);
  }
  for (const root of roots) collect(join(cwd, root));
  let count = 0;
  function visit(node) {
    if (ts.isFunctionLike(node) && node.body && !ts.isConstructorDeclaration(node)) count++;
    ts.forEachChild(node, visit);
  }
  for (const path of files) visit(ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest));
  return { count, files };
}

export function checkInventory(cwd, project, report) {
  const { count: total, files } = inventory(cwd, project.roots);
  strictEqual(total, project.total, 'Production inventory changed');
  deepStrictEqual(report.diagnostics, []);
  const contracts = report.summaries.filter((s) => s.postconditions > s.trivialPostconditions);
  const proofs = contracts.map((s) => {
    const path = relative(cwd, s.file);
    let source = project.strip?.find((file) => file.output === path)?.source ?? path;
    // Class checks may report the virtual JavaScript module for a TS file.
    if (!files.has(join(cwd, source)) && source.endsWith('.ts.js')) source = source.slice(0, -3);
    if (!files.has(join(cwd, source))) throw new Error('Proof outside production inventory ' + path);
    return source + '#' + s.name;
  });
  strictEqual(new Set(proofs).size, proofs.length, 'Duplicate proof');
  deepStrictEqual(proofs.toSorted(), project.proofs.toSorted());
  const verified = [...report.verified];
  for (const { name } of contracts) {
    const i = verified.indexOf(name);
    if (i === -1) throw new Error('Missing proof for ' + name);
    verified.splice(i, 1);
  }
  console.log(proofs.length, 'of', total, 'functions and methods');
}
