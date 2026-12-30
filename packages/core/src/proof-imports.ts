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
  return { files, native };
}
