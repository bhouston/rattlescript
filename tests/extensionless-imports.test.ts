// The methods of a JavaScript class follow an import without an extension, as `./b` for ./b.js.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-extensionless-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
async function check(files: Record<string, string>, isolated: boolean) {
  const dir = join(root, 'p' + count++);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text + '\n');
  }
  return (await verify([join(dir, 'a.js')], { isolated })).verified;
}

const user = (imports: string, post = 'Object.is(result, s.x)', body = 'return s.x;', more = '') => `${imports}
export class A {
  /**
   * @param {Size} s
   * @returns {number}
   * @ensures ${post}
   */
  m(s) { ${body} }
}
${more}`;
const size = (x = 0) => `export class Size { constructor() { this.x = ${x}; } }`;
const named = "import { Size } from './lib/size';";
const getter = "let n = 0;\nObject.defineProperty(Size.prototype, 'x', { get() { return n++; }, set(v) {} });";
const both = [false, true];

test.each<[string, Record<string, string>]>([
  ['a class', { 'a.js': user(named), 'lib/size.js': size() }],
  ['the index file of a folder', { 'a.js': user("import { Size } from './lib';"), 'lib/index.js': size() }],
  ['@import', { 'a.js': user("/** @import { Size } from './lib/size' */"), 'lib/size.js': size() }],
  [
    'a default export',
    {
      'a.js': user("import Size from './lib/size';"),
      'lib/size.js': size().replace('export', 'export default'),
    },
  ],
  [
    'a constant that another file exports again',
    {
      'a.js': user(named + "\nimport { K } from './k';", 'result === 3', 'return K;'),
      'lib/size.js': size(),
      'k.js': "export { K } from './lib/k';",
      'lib/k.js': 'export const K = 3;',
    },
  ],
])('follows an import without an extension: %s', async (_, files) => {
  for (const isolated of both) expect(await check(files, isolated)).toEqual(['A.m']);
});

test.each<[string, Record<string, string>]>([
  ['a wrong contract', { 'a.js': user(named, 'Object.is(result, s.x + 1)'), 'lib/size.js': size() }],
  ['a getter', { 'a.js': user(named), 'lib/size.js': 'let n = 0;\nexport class Size { get x() { return n++; } }' }],
  ['a patch in the file of the class', { 'a.js': user(named), 'lib/size.js': size() + '\n' + getter }],
  ['a patch in the checked file', { 'a.js': user(named, undefined, undefined, getter), 'lib/size.js': size() }],
])('rejects %s behind an import without an extension', async (_, files) => {
  for (const isolated of both) expect(await check(files, isolated)).toEqual([]);
});

test.each<[string, Record<string, string>]>([
  ['a TypeScript file', { 'lib/size.ts': 'export class Size { x: number = 1; }' }],
  ['another kind of JavaScript file', { 'lib/size.mjs': size(1) }],
  ['a folder', { 'lib/size/index.js': size(1) }],
])('rejects an import that can also mean %s', async (_, other) => {
  const files = { 'a.js': user(named, 'result === 0', 'const own = new Size(); return own.x;'), 'lib/size.js': size() };
  for (const isolated of both) {
    expect(await check(files, isolated)).toEqual(['A.m']);
    expect(await check({ ...files, ...other }, isolated)).toEqual([]);
  }
});
