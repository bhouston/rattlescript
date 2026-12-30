import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const matches = (name: string, module: string) =>
  name.endsWith('*') ? module.startsWith(name.slice(0, -1)) : name === module;

test.each([
  ['core', 'packages/core/src'],
  ['intermediate language', 'packages/ir/src'],
])('the source map lists every module of the %s once, and no others', (title, folder) => {
  const page = readFileSync('packages/docs/docs/internals/source-map.md', 'utf8');
  const section = page.split('## Modules of the ' + title)[1]!.split('\n## ')[0]!;
  const rows = section.split('\n').filter((line) => line.startsWith('| ') && line.includes('`'));
  const names = rows.flatMap((row) => [...row.split('|')[2]!.matchAll(/`([^`]+)`/g)].map((match) => match[1]!));
  const modules = readdirSync(folder).map((file) => file.replace(/(?:\.d)?\.[jt]s$/, ''));
  expect(new Set(modules.filter((module) => names.filter((name) => matches(name, module)).length !== 1))).toEqual(
    new Set(),
  );
  expect(names.filter((name) => !modules.some((module) => matches(name, module)))).toEqual([]);
});
