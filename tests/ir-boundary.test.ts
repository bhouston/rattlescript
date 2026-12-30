import { readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import ts from 'typescript';
import { expect, test } from 'vitest';

const root = 'packages/ir/';
const manifest = JSON.parse(readFileSync(root + 'package.json', 'utf8'));
const dependencies = Object.keys(manifest.dependencies);

test('the intermediate language depends on neither the TypeScript compiler nor another package of the repository', () => {
  const all = { ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies };
  expect(Object.keys(all).filter((name) => /^(?:typescript|verifyscript|@verifyscript\/.*)$/.test(name))).toEqual([]);
});

test.each([
  ['src', []],
  ['tests', ['vitest']],
])('packages/ir/%s imports only its own files and its dependencies', (folder, tools) => {
  const allowed = [...dependencies, ...tools];
  const files = readdirSync(root + folder, { recursive: true, encoding: 'utf8' }).filter((file) =>
    /\.[jt]s$/.test(file),
  );
  expect(files).not.toEqual([]);
  const outside = files.flatMap((file) => {
    const { importedFiles } = ts.preProcessFile(readFileSync(root + folder + '/' + file, 'utf8'), true, true);
    return importedFiles
      .map(({ fileName }) => fileName)
      .filter((name) =>
        name.startsWith('.')
          ? !new URL(name, `file:///ir/${folder}/${file}`).pathname.match(/^\/ir\/(?:src|tests)\//)
          : !isBuiltin(name) && !allowed.some((one) => name === one || name.startsWith(one + '/')),
      )
      .map((name) => file + ': ' + name);
  });
  expect(outside).toEqual([]);
});
