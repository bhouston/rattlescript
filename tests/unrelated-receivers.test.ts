import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'vs-receivers-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ticker = `export class Ticker {
  count: number = 0;
  /** @ensures this.count === 1 */
  start(): void { this.count = 1; }
  /** @ensures this.count === 0 */
  destroy(): void { this.count = 0; }
  /** @ensures this.count === 1 */
  restart(): void { this.destroy(); this.start(); }
}
`;
// Its methods and fields fit those of Ticker, so TypeScript accepts one for the other.
const job = `export class Job {
  count: number = 0;
  start(): void {}
  destroy(): void {}
  restart(): void {}
}
`;
// A contract in the file with the writes puts it among those that are checked. Without one it only runs with them.
const contract = `/** @ensures result === x */
export function same(x: bigint): bigint { return x; }
`;

let runs = 0;
async function check(writes: string, more: Record<string, string> = {}) {
  const dir = mkdtempSync(join(root, `${runs++}-`));
  const imports = "import { Ticker } from './ticker.js';\nimport { Job } from './job.js';\nexport { Ticker, Job };\n";
  const files = { 'ticker.ts': ticker, 'job.ts': job, 'writes.ts': imports + contract + writes, ...more };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const paths = Object.keys(files).map((name) => join(dir, name));
  const { verified, diagnostics } = await verify(paths, { contractsOnly: true });
  return { verified: verified.filter((name) => name !== 'same'), messages: diagnostics.map(({ message }) => message) };
}
const all = ['Ticker.destroy', 'Ticker.restart', 'Ticker.start'];

describe('a write to a method name of a class in another file', () => {
  test.each([
    [
      'a static field with an instance of another class',
      'export class Texture { static EMPTY: Texture; destroy(): void {} }\nTexture.EMPTY = new Texture();\nTexture.EMPTY.destroy = () => {};',
    ],
    [
      'this in the constructor of another class',
      'interface Paint { color?: string }\nexport class Fill implements Paint { start: number; constructor(options: { start: number }) { this.start = options.start; } }',
    ],
    [
      'this in a method of another class',
      'interface Paint { color?: string }\nexport class Fill implements Paint { start = 0; set(n: number): void { this.start = n; } }',
    ],
    ['a parameter of another class', 'export const stop = (job: Job | null) => { if (job) job.start = () => {}; };'],
    [
      'a type parameter with another class',
      'export const stop = <T extends Job>(job: T) => { job.start = () => {}; };',
    ],
    [
      'a cast from an unrelated shape',
      'export const stop = (o: { size: number }) => { const job = o as unknown as Job; job.start = () => {}; };',
    ],
    ['Object.assign on another class', 'export const stop = (job: Job) => Object.assign(job, { start: () => {} });'],
  ])('through %s changes no proof', async (_, writes) => {
    expect(await check(writes)).toEqual({ verified: expect.arrayContaining(all), messages: [] });
  });

  test.each([
    ['an instance', 'export const stop = (t: Ticker) => { t.start = () => {}; };'],
    ['the prototype', 'Ticker.prototype.start = () => {};'],
    ['a value of type any', 'export const stop = (t: any) => { t.start = () => {}; };'],
    ['a cast of an unknown value', 'export const stop = (t: unknown) => { (t as Job).start = () => {}; };'],
    ['an interface', 'export const stop = (t: { start(): void }) => { t.start = () => {}; };'],
    ['a type parameter', 'export const stop = <T extends { start(): void }>(t: T) => { t.start = () => {}; };'],
    ['a union with the class', 'export const stop = (t: Job | Ticker) => { t.start = () => {}; };'],
    ['a dictionary', 'export const stop = (t: Record<string, () => void>) => { t.start = () => {}; };'],
    ['an alias that a cast makes', 'const job = new Ticker() as unknown as Job;\njob.start = () => {};'],
    ['an alias that fits by its shape', 'const job: Job = new Ticker();\njob.start = () => {};'],
    [
      'an argument that fits by its shape',
      'const stop = (job: Job) => { job.start = () => {}; };\nstop(new Ticker());',
    ],
    ['an element that fits by its shape', 'const jobs: Job[] = [new Ticker()];\njobs[0]!.start = () => {};'],
    [
      'a list that fits by its shape',
      'const list = [new Ticker()];\nconst jobs: Job[] = list;\njobs[0]!.start = () => {};',
    ],
    [
      'a callback that fits by its shape',
      'const run = (f: (t: Ticker) => void) => f(new Ticker());\nrun((job: Job) => { job.start = () => {}; });',
    ],
    ['the result of a function', 'const make = (): Job => new Ticker();\nmake().start = () => {};'],
    [
      'the receiver of a call',
      'interface Run { run(): void }\nexport class Stop implements Run { start = (): void => {}; run(): void { this.start = () => {}; } }\nStop.prototype.run.call(new Ticker() as unknown as Stop);',
    ],
    [
      'this in a static method',
      'export class Plugin { static init(): void { (this as any as Job).start = () => {}; } }',
    ],
    [
      'this in a static method without a cast',
      'export class Plugin { static start: () => void; static init(): void { this.start = () => {}; } }',
    ],
    [
      'an alias that an interface leads to',
      'const stop = (t: { start(): void }) => { const job = t as Job; job.start = () => {}; };\nstop(new Ticker());',
    ],
    [
      'an alias that the type object leads to',
      'const t: object = new Ticker();\nconst job = t as Job;\njob.start = () => {};',
    ],
    ['this in a subclass', 'export class Fast extends Ticker { stop(): void { this.start = () => {}; } }'],
    [
      'this in a mixin',
      'type Base = new (...args: any[]) => { start(): void };\nexport const mix = <B extends Base>(base: B) => class extends base { stop(): void { this.start = () => {}; } };\nexport class Mixed extends mix(Ticker) {}',
    ],
    ['this in an object literal', 'export const mixin = { start() {}, stop() { this.start = () => {}; } };'],
    [
      'an object that a constructor returns',
      'export class Own { start = (): void => {}; constructor(t: Ticker) { return t as unknown as Own; } }\nnew Own(new Ticker()).start = () => {};',
    ],
    [
      'an object that the constructor of a base class returns',
      'class Own { constructor(t: Ticker) { return t; } }\nexport class Sub extends Own { start: () => void; constructor(t: Ticker) { super(t); this.start = () => {}; } }',
    ],
  ])('through %s stops the proofs', async (_, writes) => {
    const { verified, messages } = await check(writes);
    expect(verified).not.toContain('Ticker.start');
    expect(verified).not.toContain('Ticker.restart');
    expect(messages.join('\n')).toMatch(/start may be replaced/);
  });

  test('counts an alias that a third file makes', async () => {
    const writes = 'export const stop = (job: Job) => { job.start = () => {}; };';
    const alias = "import { stop, Ticker } from './writes.js';\nstop(new Ticker());\n";
    expect((await check(writes, { 'main.ts': alias.replaceAll('Ticker', 'Job') })).messages).toEqual([]);
    const { verified, messages } = await check(writes, { 'main.ts': alias });
    expect(verified).not.toContain('Ticker.start');
    expect(messages.join('\n')).toMatch(/start may be replaced/);
  });

  test('keeps the false claims of the class out', async () => {
    const writes =
      'interface Paint { color?: string }\nexport class Fill implements Paint { start: number; constructor(n: number) { this.start = n; } }';
    const wrong = ticker.replace('@ensures this.count === 1', '@ensures this.count === 2');
    const { verified, messages } = await check(writes, { 'ticker.ts': wrong });
    expect(verified).not.toContain('Ticker.start');
    expect(messages).toEqual(['Postcondition failed']);
  });
});
