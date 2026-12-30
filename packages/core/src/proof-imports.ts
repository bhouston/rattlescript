import { dirname, resolve } from 'node:path';
import ts from 'typescript';
import type { Diagnostic } from '@verifyscript/ir';
import { parse, type Parsed } from './syntax.js';

// Give TypeScript one virtual source per native file, including dependencies.
// Only explicit roots are emitted. An import never loads generated JavaScript.
export function nativeSources(roots: string[], diagnostics: Diagnostic[]) {
  const files: string[] = [];
  const native = new Map<string, Parsed>();
  const visiting = new Set<string>();
  function load(path: string) {
    const key = path + '.ts';
    const reject = (message: string) => diagnostics.push({ file: path, line: 1, column: 1, message });
    if (visiting.has(path)) return reject('Circular proof import');
    if (native.has(key)) return;
    const input = ts.sys.readFile(path);
    if (input === undefined) return reject('Cannot read input file');
    const parsed = parse(path, input);
    if ('message' in parsed) {
      diagnostics.push(parsed);
      return;
    }
    if (ts.sys.fileExists(key)) throw new Error('Reserved compiler path already exists: ' + key);
    native.set(key, parsed);
    visiting.add(path);
    for (const specifier of parsed.imports ?? []) load(resolve(dirname(path), specifier));
    visiting.delete(path);
  }
  for (const path of roots) {
    if (!path.endsWith('.vts')) files.push(path);
    else {
      load(path);
      if (native.has(path + '.ts')) files.push(path + '.ts');
    }
  }
  return { files, native, load };
}

// The written module contains only a comment. Only its checked copy gains
// this import. Mark the actual node so a runtime import cannot impersonate it.
const proofImports = new WeakSet<ts.Node>();
export const proofImport = (node: ts.Node) => proofImports.has(node);

export function checkedImport(source: ts.SourceFile, load: (file: string) => void) {
  // Restrict this to one leading named import, keeping all source offsets.
  if (!source.text.includes('.vts') || !ts.isExternalModule(source)) return;
  const match = /^(\s*)\/\*\* @import (\{[\w$, \t]+\} from (['"])(\.\.?\/[\w./-]+\.vts)\3) \*\//.exec(source.text);
  if (!match) return;
  const statement = 'import ' + match[2] + ';';
  const parsed = ts.createSourceFile('import.ts', statement, ts.ScriptTarget.ES2022, true);
  const item = parsed.statements[0];
  if (
    !item ||
    !ts.isImportDeclaration(item) ||
    !item.importClause?.namedBindings ||
    !ts.isNamedImports(item.importClause.namedBindings)
  )
    return;
  // Never give executable code a binding which exists only during checking.
  const names = new Set(item.importClause.namedBindings.elements.map((e) => e.name.text));
  const used = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && names.has(node.text)) || !!ts.forEachChild(node, used);
  if (used(source)) return;
  load(resolve(dirname(source.fileName), match[4]!));
  return {
    text: (match[1] + statement).padEnd(match[0].length) + source.text.slice(match[0].length),
    mark(file: ts.SourceFile) {
      const node = file.statements.find((s) => ts.isImportDeclaration(s) && s.getText() === statement);
      if (node) proofImports.add(node);
    },
  };
}
