import ts from 'typescript';
import { expect, test } from 'vitest';
import { localStores } from '../packages/core/src/store-identity.js';

function confined(code: string) {
  const source = ts.createSourceFile('sample.js', 'function run(arg) {' + code + '}', ts.ScriptTarget.Latest, true);
  const body = (source.statements[0] as ts.FunctionDeclaration).body!;
  return localStores(body).map((key) => key.getText());
}

test('only the group that escapes loses its identity', () => {
  expect(confined('const a = {x: 0}, b = {y: 0}, c = b; a.x = arg; c.y++; return a')).toEqual(['y', 'y']);
});

test.each([
  'const t = arg; t.x = arg;',
  'const t = new Object(); t.x = arg;',
  'const t = {}; t.x = arg;',
  'const t = { __proto__: arg, x: 0 }; t.x = arg;',
  'const t = { set x(n) {} }; t.x = arg;',
  'const t = { x: 0, ...arg }; t.x = arg;',
  'const t = { [arg]: 0 }; t.x = arg;',
  'const t = { x: 0 }; delete t.x; t.x = arg;',
  'const t = { x: 0 }; t[arg] = arg;',
  'const t = { x: 0 }; t.x = arg; return { t };',
  'const t = { x: 0 }; const a = t; return () => a.x;',
  'const t = { x: 0 }; let a = t; a.x = arg;',
  'const t = { x: 0 }; const a = t; arg.y = a;',
  'const t = { x: 0 }; const a = t; arg(a);',
  'const t = { x: arg }; (t.x)();',
  'const t = { x: 0 }; eval("arg(t)");',
  'const t = { x: 0 }; with(arg) { t.x = arg; }',
  'const t = { x: 0 }; { const t = arg; t.x = arg; }',
])('keeps the ordinary audit for %s', (code) => {
  expect(confined(code)).toEqual([]);
});
