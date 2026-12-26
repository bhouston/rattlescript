import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-merged-members-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
async function check(files: Record<string, string>, isolated = false) {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  const report = await verify([join(folder, Object.keys(files)[0]!)], { isolated });
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message).join('\n') };
}

const direct = 'export interface P { y: number }';
const read = `/** @ensures result !== undefined */
  r(): number { return this.y; }`;
const program = (merged: string, body: string, doc = '') => `${merged}
${doc}
export class P {
  x: number = 0;
  ${body}
}
`;
const undeclared = 'y can be undefined in a new P, because only an interface declares it';

describe('a member that only an interface declares has no value', () => {
  test.each([
    ['a direct member', direct, read],
    ['an inherited member', 'interface HasY { y: number }\nexport interface P extends HasY {}', read],
    ['a member of a mapped type', "export interface P extends Record<'y', number> {}", read],
    ['a member of a class', 'class Q { y: number = 1; }\nexport interface P extends Q {}', read],
    ['a getter of the interface', 'export interface P { get y(): number }', read],
    ['a parameter', direct, '/** @ensures result !== undefined */\n  r(p: P): number { return p.y; }'],
    ['a local', direct, '/** @ensures result !== undefined */\n  r(): number { const p = this; return p.y; }'],
    [
      'a getter',
      direct,
      'get g(): number { return this.y; }\n  /** @ensures result !== undefined */\n  r(): number { return this.g; }',
    ],
    ['one path through the constructor', direct, `constructor(q: boolean) { if (q) this.y = 1; }\n  ${read}`],
    ['another method that sets it', direct, `init(): void { this.y = 1; }\n  ${read}`],
  ])('%s', async (_, merged, body) => {
    const { verified, messages } = await check({ 'p.ts': program(merged, body) });
    expect(verified).not.toContain('P.r');
    expect(messages).toContain(undeclared);
  });

  test('a method that nothing sets', async () => {
    const body = '/** @ensures result === 1 */\n  r(): number { return this.m === undefined ? 2 : 1; }';
    const { verified, messages } = await check({ 'p.ts': program('export interface P { m(): number }', body) });
    expect(verified).toEqual([]);
    expect(messages).toContain('m can be undefined in a new P');
  });

  test('an invariant', async () => {
    const body = 'constructor() { this.x = 1; }\n  /** @ensures this.y >= 0 */\n  r(): void {}';
    const { verified, messages } = await check({ 'p.ts': program(direct, body, '/** @invariant this.y >= 0 */') });
    expect(verified).toEqual([]);
    expect(messages).toContain(undeclared);
  });

  test('a field without a value in the class, with the interface first', async () => {
    const { verified, messages } = await check({ 'p.ts': program(direct, `y!: number;\n  ${read}`) });
    expect(verified).toEqual([]);
    expect(messages).toContain('y can be undefined in a new P');
  });

  test('a method of another class', async () => {
    const other = `export class C {
  n: number = 0;
  /** @ensures result !== undefined */
  r(p: P): number { return p.y; }
}
`;
    const { verified, messages } = await check({ 'p.ts': program(direct, read) + other });
    expect(verified).toEqual([]);
    expect(messages).toContain(undeclared);
  });
});

test.each(['y?: number', 'y: number | null', 'y: number | string', 'y: any'])(
  'the class must declare %s itself',
  async (member) => {
    const body = `constructor() { this.y = 5; }
  /** @ensures this.y >= 0 || this.y < 0 || Number.isNaN(this.y) */
  r(): void {}`;
    const { verified, messages } = await check({ 'p.ts': program(`export interface P { ${member} }`, body) });
    expect(verified).toEqual([]);
    expect(messages).toContain('Only an interface says that P has the member y');
  },
);

test('the class must declare a member of an index signature itself', async () => {
  const merged = 'interface Any { [key: string]: any }\nexport interface P extends Any {}';
  const { verified, messages } = await check({ 'p.ts': program(merged, read) });
  expect(verified).toEqual([]);
  expect(messages).toContain('Only an interface says that P has the member y');
  const other = '/** @ensures Object.is(result, this.x) */\n  r(): number { return this.x; }';
  expect(await check({ 'p.ts': program(merged, other) })).toEqual({ verified: ['P.r'], messages: '' });
});

describe('a class that sets the member itself is checked', () => {
  const same = `/** @ensures Object.is(result, this.y) */
  r(): number { return this.y; }`;
  const unread = '/** @ensures Object.is(result, this.x) */\n  r(): number { return this.x; }';
  test.each([
    ['in the constructor', direct, `constructor() { this.y = 5; }\n  ${same}`],
    [
      'an inherited member',
      'interface HasY { y: number }\nexport interface P extends HasY {}',
      `constructor() { this.y = 5; }\n  ${same}`,
    ],
    ['with a field', direct, `y: number = 5;\n  ${same}`],
    ['no method reads it', direct, unread],
    ['the interface adds nothing', 'export interface P {}', unread],
    ['the interface repeats a field', 'interface HasX { x: number }\nexport interface P extends HasX {}', unread],
    ['a method stores it first', direct, '/** @ensures this.y === 3 */\n  r(): void { this.y = 3; }'],
  ])('%s', async (_, merged, body) => {
    expect(await check({ 'p.ts': program(merged, body) })).toEqual({ verified: ['P.r'], messages: '' });
  });
});

describe('a JavaScript file with a declaration file', () => {
  const files = (constructor: string) => ({
    'p.js': `/** @typedef {import("./o.js").HasY} HasY */
export class P {
  constructor() { ${constructor} }
  /**
   * @returns {number}
   * @ensures Object.is(result, this.y) && result !== undefined
   */
  r() { return this.y; }
}
`,
    'o.d.ts': "export interface HasY { y: number }\ndeclare module './p.js' { interface P extends HasY {} }\n",
  });
  test.each([false, true])('isolated: %s', async (isolated) => {
    const missing = await check(files('this.x = 0;'), isolated);
    expect(missing.verified).toEqual([]);
    expect(missing.messages).toContain(undeclared);
    expect(await check(files('this.x = 0; this.y = 1;'), isolated)).toEqual({ verified: ['P.r'], messages: '' });
  });
});
