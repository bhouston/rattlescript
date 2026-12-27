// Counts what stops the control function in each file, from the saved output of run.mjs.
// Usage: node studies/projects/stops.mjs <project>=<results.json>=<checkout>...
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const study = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'contracts.json'), 'utf8'));
const parsed = new Map();
const parse = (path) => {
  if (!parsed.has(path))
    parsed.set(path, ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true));
  return parsed.get(path);
};

// The kind of an error that stops every function of a file, or undefined for one that only makes the command fail.
function stopper(path, line, message) {
  if (/^TS(2693|2702|2713) /.test(message)) return 'TypeScript error in a JSDoc link';
  if (/^TS\d+ .*(GPU|Temporal)/s.test(message)) return 'TypeScript error for a type of a newer TypeScript';
  if (/^TS\d+ /.test(message)) return 'other TypeScript error';
  if (/^Top-level (constants|let)/.test(message)) return 'module constant or variable';
  if (!message.startsWith('Unsupported top-level statement')) return undefined;
  const file = parse(path);
  const at = (position) => file.getLineAndCharacterOfPosition(position).line + 1;
  const statement = file.statements.find((s) => at(s.getStart()) <= line && line <= at(s.end));
  return statement && ts.isEnumDeclaration(statement) ? 'enum' : undefined;
}

const causes = new Map();
const add = (cause, project) => {
  const projects = causes.get(cause) ?? new Map();
  causes.set(cause, projects.set(project, (projects.get(project) ?? 0) + 1));
};
for (const argument of process.argv.slice(2)) {
  const [project, results, folder] = argument.split('=');
  const checkout = resolve(folder);
  const { tsconfig, source } = study[project];
  const { options } = ts.getParsedCommandLineOfConfigFile(
    join(checkout, tsconfig),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} },
  );
  const host = ts.createCompilerHost(options);
  // The files that a file reaches without `import type`.
  const reached = (start) => {
    const found = new Set([start]);
    for (const path of found)
      for (const node of parse(path).statements) {
        if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier) continue;
        const clause = ts.isImportDeclaration(node) ? node.importClause : node;
        const names = clause && (ts.isImportDeclaration(node) ? clause.namedBindings : clause.exportClause);
        if (ts.isExportDeclaration(node) ? node.isTypeOnly : clause?.phaseModifier === ts.SyntaxKind.TypeKeyword)
          continue;
        if (!clause?.name && names?.elements?.length && names.elements.every((e) => e.isTypeOnly)) continue;
        const { resolvedModule } = ts.resolveModuleName(node.moduleSpecifier.text, path, options, host);
        if (resolvedModule && !/node_modules|\.d\.[mc]?ts$/.test(resolvedModule.resolvedFileName))
          found.add(resolvedModule.resolvedFileName);
      }
    return found;
  };
  const controls = new Map(JSON.parse(readFileSync(results, 'utf8')).map((r) => [r.file, r.control]));
  for (const [file, control] of controls) {
    if (control.status === 'verified') continue;
    add('Files', project);
    const used = reached(join(checkout, source, file));
    const found = new Set();
    for (const { at, message } of [...(control.file ?? []), ...(control.imports ?? [])]) {
      const [, path, line] = /^(.+):(\d+)$/.exec(at);
      const cause = stopper(resolve(checkout, path), Number(line), message);
      if (cause) found.add(cause).add(used.has(resolve(checkout, path)) ? '' : 'in a file reached only by import type');
    }
    found.delete('');
    if (!found.size) found.add('unknown');
    for (const cause of found) add(cause, project);
  }
}
const rows = [...causes].map(([cause, projects]) => [[...projects.values()].reduce((a, b) => a + b), cause, projects]);
for (const [n, cause, projects] of rows.toSorted((a, b) => b[0] - a[0]))
  console.log(`${String(n).padStart(4)} ${cause} (${[...projects].map(([p, k]) => `${p} ${k}`).join(', ')})`);
