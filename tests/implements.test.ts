import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-implements-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
/** Check the first of the files. */
async function check(source: string, others: Record<string, string> = {}) {
  const folder = join(root, String(count++));
  mkdirSync(folder);
  for (const [name, text] of Object.entries({ 'main.ts': source, ...others })) writeFileSync(join(folder, name), text);
  const { verified, diagnostics } = await verify([join(folder, 'main.ts')]);
  return { verified: verified.toSorted(), messages: diagnostics.map((d) => d.message) };
}

const hasX = 'interface HasX { x: number }\n';
const cls = (implemented: string, members = '', before = hasX) => `${before}export class P ${implemented} {
  x: number;
  constructor() { this.x = 0; }
  /** @ensures Object.is(result, this.x) */
  get1(): number { return this.x; }
  ${members}
}
`;

describe('a class with implements', () => {
  test.each([
    ['an interface', cls('implements HasX')],
    ['two interfaces', cls('implements HasX, HasY', 'y = 2;', `${hasX}interface HasY { y: number }\n`)],
    ['type arguments', cls('implements Has<number>', '', 'interface Has<T> { x: T }\n')],
    ['another class', cls('implements Q', '', 'class Q { x = 1; }\n')],
    ['comments', cls('/* a */ implements /* b */ HasX /* c */')],
    ['an interface of its own name', cls('implements HasX', '', `${hasX}export interface P extends HasX {}\n`)],
    ['an abstract class', cls('implements HasX').replace('export', 'export abstract')],
  ])('is checked like one without: %s', async (_, source) => {
    expect((await check(source)).verified).toEqual(['P.get1']);
    expect((await check(source.replace('this.x) */', 'this.x + 1) */'))).messages).toContain('Postcondition failed');
  });

  test('of another file can be used by a method', async () => {
    const shape = "import type { HasX } from './has.js';\n";
    const others = { 'has.ts': `export ${hasX}`, 'p.ts': cls('implements HasX', '', shape) };
    const main = (post: string) =>
      `import { P } from './p.js';\nexport class C { n = 0;\n/** @ensures ${post} */\nread(p: P): number { return p.get1(); } }\n`;
    expect((await check(main('Object.is(result, p.x)'), others)).verified).toContain('C.read');
    expect((await check(main('result === 0'), others)).messages).toEqual(['Postcondition failed']);
  });

  test.each([
    ['is empty', '', true],
    ['extends an empty one', 'interface Mixin {}\nexport interface P extends Mixin {}\n', true],
    ['adds a field', 'export interface P { y: number }\n', false],
    ['gets a field', 'interface Mixin { y: number }\nexport interface P extends Mixin {}\n', false],
    ['repeats a field of the class', 'interface Mixin { x: number }\nexport interface P extends Mixin {}\n', true],
    [
      'adds an index signature',
      'interface Mixin { [key: symbol]: number }\nexport interface P extends Mixin {}\n',
      false,
    ],
    ['adds a call signature', 'export interface P { (): number }\n', false],
  ])('of another file can be used if an interface of its name %s', async (_, merged, used) => {
    const others = { 'p.ts': cls('', '', merged) };
    const main = `import { P } from './p.js';\nexport class C { n = 0;\n/** @ensures Object.is(result, p.x) */\nread(p: P): number { return p.get1(); } }\n`;
    const { verified } = await check(main, others);
    expect(verified.includes('C.read')).toBe(used);
  });

  test('has to keep its invariant', async () => {
    const source = (step: string) =>
      cls('implements HasX', `add(): void { this.x += ${step}; }`, `${hasX}/** @invariant this.x >= 0 */\n`);
    expect(await check(source('1'))).toEqual({ verified: ['P.add', 'P.constructor', 'P.get1'], messages: [] });
    expect((await check(source('-1'))).messages).toEqual(['Precondition failed calling P invariant at exit']);
  });

  test('is still an error if it does not fit the interface', async () => {
    const source = cls('implements HasX', '', 'interface HasX { x: number; z: number }\n');
    expect((await check(source)).messages).toEqual([
      expect.stringContaining("incorrectly implements interface 'HasX'"),
    ]);
    const hidden = await check(source.replace('export', '// @ts-expect-error\nexport'));
    expect(hidden.verified).toEqual([]);
  });

  test('is still unsupported if it extends a class too', async () => {
    const source = cls('extends Q implements HasX', '', `${hasX}class Q {}\n`).replace(
      'this.x = 0',
      'super(); this.x = 0',
    );
    expect((await check(source)).verified).toEqual([]);
  });
});

describe('an object that a method knows only by the interface', () => {
  test('can be the receiver', async () => {
    const source = (post: string) =>
      cls('implements HasX', `/** @ensures ${post} */\nset1(o: HasX): void { o.x = 3; }`);
    expect((await check(source('o.x === 3'))).verified).toContain('P.set1');
    expect((await check(source('Object.is(this.x, old(this.x))'))).messages).toEqual(['Postcondition failed']);
  });

  test('can be of a class with a getter', async () => {
    const read = '/** @ensures Object.is(result, o.x) */\nread(o: HasX): number { return o.x; }';
    const other = 'export class R implements HasX { get x(): number { return Math.random(); } }\n';
    expect((await check(cls('implements HasX', read))).verified).toEqual(['P.get1', 'P.read']);
    expect((await check(cls('implements HasX', read) + other)).verified).toEqual(['P.get1']);
  });

  test('has methods of any class, and a contract in the interface proves nothing', async () => {
    const before = 'interface Sized { /** @ensures result === 7 */ size(): number }\n';
    const call = (type: string, receiver: string) =>
      `size(): number { return 5; }\n/** @ensures result === 7 */\nuse(o: ${type}): number { return ${receiver}.size(); }`;
    const own = await check(cls('implements Sized', call('P', 'this'), before));
    expect(own.verified).toEqual(['P.get1']);
    expect(own.messages).toContain('Postcondition failed');
    const other = await check(cls('implements Sized', call('Sized', 'o'), before));
    expect(other.verified).toEqual(['P.get1']);
    expect(other.messages).toContain('Cannot resolve isolated method receiver type Sized');
  });
});
