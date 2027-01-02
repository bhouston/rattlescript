import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';

// Each isolated JS root can load the helpers it uses from their original paths.
// TypeScript helpers, however, can only be projected when explicitly selected.
// Preserve their import components. A worker limit must never split a component.
export function isolatedUnits(files: string[]): string[][] {
  const paths = files.map((file) => resolve(file));
  if (!paths.some((file) => /\.[cm]?tsx?$/i.test(file))) return files.map((file) => [file]);
  const parent = new Map(paths.map((path) => [path, path]));
  function root(path: string) {
    let key = path;
    while (parent.get(key)! !== key) key = parent.get(key)!;
    parent.set(path, key);
    return key;
  }
  const extensions = ['', '.ts', '.mts', '.cts', '.tsx', '.js', '.mjs', '.cjs', '.jsx'];
  for (const path of paths) {
    const { importedFiles } = ts.preProcessFile(readFileSync(path, 'utf8'), true, true);
    for (const { fileName } of importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const base = resolve(dirname(path), fileName.split(/[?#]/, 1)[0]!);
      const stem = base.replace(/\.[cm]?jsx?$/i, '');
      for (const candidate of new Set([base, stem, resolve(base, 'index')])) {
        for (const extension of extensions) {
          const other = candidate + extension;
          if (parent.has(other)) parent.set(root(other), root(path));
        }
      }
    }
  }
  const groups = new Map<string, string[]>();
  paths.forEach((path, i) => {
    const key = root(path);
    const group = groups.get(key) ?? [];
    group.push(files[i]!);
    groups.set(key, group);
  });
  return [...groups.values()];
}
