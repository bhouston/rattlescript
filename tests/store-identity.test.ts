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

test('one helper can initialize two fresh allocations through aliases', () => {
  const effects = confined(`
    const init = (p, n) => { p.x = n; p.y = p.x; };
    const a = { x: 0, y: 0 }, b = { x: 1, y: 2 };
    const alias = b;
    init(a, 1);
    init(alias, -2);
    return b.y;
  `);
  expect(effects).toContain('init(a, 1)');
  expect(effects).toContain('init(alias, -2)');
});

const setup = 'const t = { x: 0 }, a = t; const put = (p) => { p.x = 1; }; put(a);';
test.each([
  'put(arg);',
  'put();',
  'put.call(null, a);',
  'put?.(t);',
  'const f = put; f(arg);',
  'return put;',
  'return { put };',
  'return () => put(arg);',
  'arg(put);',
  'arg(t);',
  'return t;',
  'return () => a.x;',
  'const other = {}; put(other);',
  'const other = { x: 0 }; put(other); return other;',
  'delete t.x;',
  'eval("put(arg)");',
  'with (arg) { put(t); }',
  '{ const put = arg; put(a); }',
  '{ const t = arg; put(t); }',
])('any unsupported use keeps all writes and calls in the audit: %s', (extra) => {
  expect(confined(setup + extra)).toEqual([]);
});

test.each([
  'let put = (p) => { p.x = 1; }; put(t);',
  'const put = async (p) => { p.x = 1; }; put(t);',
  'const put = (p = arg) => { p.x = 1; }; put(t);',
  'const put = (p) => { p.x = 1; return p; }; put(t);',
  'const put = (p) => { p.x = () => p; }; put(t);',
  'const put = (p) => { p.x = arg; }; put(t);',
  'const put = (p) => { p.x = arg(p); }; put(t);',
  'const put = (p) => { p.x = p; }; put(t);',
  'const put = (p) => { p.x = p.missing; }; put(t);',
  'const put = (p) => { p[arg] = 1; }; put(t);',
  'const put = (p) => { p.y = 1; }; put(t);',
  'const put = (p) => { p.x = p.x; }; t.x = arg; put(t);',
  'const put = (p, n) => { p.x = n; }; put(t, () => 1);',
  'const put = (p, n) => { p.x = n; }; put(t, t);',
  'const put = (p, n) => { p.x = n; }; put(t, arg());',
  'const put = (p, n) => { p.x = n; }; put(t, (delete t.x, 1));',
  'const put = (p) => { p.x = 1; }; put(...[t]);',
  'put(t); const put = (p) => { p.x = 1; }; put(t);',
])('does not infer helper effects for %s', (code) => {
  expect(confined('const t = { x: 0 };' + code)).toEqual([]);
});

test('a nested call shares its receiver through aliases and can forward a scalar result', () => {
  const effects = confined(`
    const read = p => p.src;
    const set = (p, n) => { const q = p; q.x = n; return q.x; };
    const copy = p => { const a = p, b = a; b.y = set(a, read(b)); };
    const one = { src: 1, x: 0, y: 0 }, two = { src: false, x: 0, y: 0 };
    copy(one);
    copy(two);
  `);
  expect(effects).toEqual(expect.arrayContaining(['copy(one)', 'copy(two)', 'set(a, read(b))', 'read(b)']));
  expect(effects.filter((x) => x === 'x')).toHaveLength(3);
  expect(effects.filter((x) => x === 'y')).toHaveLength(3);
});

const chain = `
  const read = p => p.src;
  const put = (p, n) => { p.x = n; };
  const copy = p => { put(p, read(p)); };
  const tmp = { src: 1, x: 0 };
  copy(tmp);
`;
test.each([
  'const other = { src: 0 }; copy(other);',
  'const other = { x: 0 }; copy(other);',
  'const other = { src: arg, x: 0 }; copy(other);',
  'const other = { src: 0, x: 0 }; copy(other); return other;',
  'tmp.src = arg;',
  'const alias = tmp; alias.src = arg;',
  'put(arg, 3);',
  'return read;',
  'return () => put(arg, 1);',
  'const unused = p => { put(p, 1); };',
  'const unrelated = () => put(arg, 1); unrelated();',
  'const indirect = copy; indirect(arg);',
  'const leak = x => x; leak(tmp);',
])('checks every path into a reused helper: %s', (extra) => {
  expect(confined(chain + extra)).toEqual([]);
});

test.each([
  'const get = p => p;',
  'const get = p => { const a = p; return a; };',
  'const get = p => { arg.x = p.x; return 0; };',
  'const get = p => arg.x;',
  'const get = p => p[arg];',
  'const get = p => p.missing;',
  'const get = p => { p.x = 2; };',
  'const get = p => { p.x = p; return 0; };',
  'const get = p => get(p);',
  'const get = p => later(p); const later = p => p.x;',
  'const get = p => { const x = p; return () => x; };',
  'const get = async p => p.x;',
  'const get = p => { throw p; };',
  'const get = p => { delete p.x; return 0; };',
])('a call in a store needs a known scalar result and confined effects: %s', (decl) => {
  expect(confined(decl + 'const use = p => { p.x = get(p); }; const tmp = {x: 1}; use(tmp);')).toEqual([]);
});

test('a parameter or local with the callee name cannot select the outer summary', () => {
  const begin = 'const put = p => { p.x = 0; }; const tmp = { x: 1 };';
  expect(confined(begin + 'const wrap = put => { put(put); }; wrap(tmp);')).toEqual([]);
  expect(confined(begin + 'const wrap = p => { const put = p; put(p); }; wrap(tmp);')).toEqual([]);
  expect(confined(begin + 'const wrap = (p, put) => { put(p); }; wrap(tmp, 1);')).toEqual([]);
});

test('a diamond of helpers visits the shared body once per allocation', () => {
  const levels = Array.from({ length: 30 }, (_, i) => `const h${i + 1} = p => { h${i}(p); h${i}(p); };`).join('\n');
  const effects = confined('const h0 = p => { p.x = 1; };' + levels + 'const a = {x: 0}; h30(a);');
  expect(effects).toHaveLength(63);
});
