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

const texture = 'export class Texture { static EMPTY: Texture; destroy(): void {} }\n';
const empty = texture + 'Texture.EMPTY = new Texture();\nTexture.EMPTY.destroy = () => {};\n';

// The constructor of a package can return the object that it gets.
const keep = 'export declare class Keep { constructor(o?: object) }\n';

let runs = 0;
async function check(writes: string, more: Record<string, string> = {}, checkedFrames?: boolean) {
  const dir = mkdtempSync(join(root, `${runs++}-`));
  const imports = "import { Ticker } from './ticker.js';\nimport { Job } from './job.js';\nexport { Ticker, Job };\n";
  const files = { 'ticker.ts': ticker, 'job.ts': job, 'writes.ts': imports + contract + writes, ...more };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const paths = Object.keys(files).map((name) => join(dir, name));
  const { verified, diagnostics } = await verify(paths, { contractsOnly: true, checkedFrames });
  return { verified: verified.filter((name) => name !== 'same'), messages: diagnostics.map(({ message }) => message) };
}
const all = ['Ticker.destroy', 'Ticker.restart', 'Ticker.start'];

describe('a write to a method name of a class in another file', () => {
  test.each([
    ['a static field', texture + 'Texture.EMPTY = new Texture();\nTexture.EMPTY.destroy = () => {};'],
    [
      'a static field of a class with a known base class',
      `class Base {}\n${texture.replace('Texture {', 'Texture extends Base {')}Texture.EMPTY = new Texture();\nTexture.EMPTY.destroy = () => {};`,
    ],
    [
      'a static field with the name of an accessor of another class',
      `${empty}export class Shape { static get EMPTY(): Shape { return new Shape(); } }`,
    ],
    [
      'this in the constructor of a class with a base class of a package',
      `${keep}export class Fill extends Keep { start: () => void; constructor() { super(); this.start = () => {}; } }`,
    ],
    [
      'a static field with an initializer',
      'class Pool { static readonly first = new Job(); }\nPool.first.start = () => {};\nPool.first.destroy = () => {};',
    ],
    ['a constant', 'export const job = new Job();\njob.start = () => {};'],
    [
      'this in a constructor',
      'interface Paint { color?: string }\nexport class Fill implements Paint { start: number; constructor(options: { start: number }) { this.start = options.start; } }',
    ],
    [
      'this in an arrow function in a constructor',
      'export class Slow extends Job { constructor() { super(); [1].forEach(() => { this.start = () => {}; }); } }',
    ],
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
    ['a parameter', 'export const stop = (job: Job | null) => { if (job) job.start = () => {}; };'],
    ['a type parameter', 'export const stop = <T extends Job>(job: T) => { job.start = () => {}; };'],
    [
      'a cast from an unrelated shape',
      'export const stop = (o: { size: number }) => { const job = o as unknown as Job; job.start = () => {}; };',
    ],
    ['Object.assign', 'export const stop = (job: Job) => Object.assign(job, { start: () => {} });'],
    [
      'this in a method',
      'interface Paint { color?: string }\nexport class Fill implements Paint { start = 0; set(n: number): void { this.start = n; } }',
    ],
    [
      'this in a function in a constructor',
      'export class Slow extends Job { constructor(t: Ticker) { super(); (function (this: any) { this.start = () => {}; }).call(t); } }',
    ],
    [
      'this in the constructor of a class with an unknown base class',
      'export const mix = (Base: new () => Job) => class extends Base { constructor() { super(); this.start = () => {}; } };\nmix(Ticker);',
    ],
    [
      'this after a package gets the object',
      `${keep}export class Fill extends Keep { start: () => void; constructor(t: Ticker) { super(t); this.start = () => {}; } }`,
    ],
    [
      'a constant that a package makes',
      `declare class Own { constructor(o: object); start: () => void }\nconst own = new Own(new Ticker());\nown.start = () => {};`,
    ],
    ['a variable', 'let job = new Job();\njob = new Ticker();\njob.start = () => {};'],
    ['a constant that a proxy gives', 'const job = new Proxy<Job>(new Ticker(), {});\njob.start = () => {};'],
    ['a local value of type any', 'const t = new Ticker();\nconst a: any = t;\nconst j: Job = a;\nj.start = () => {};'],
    ['a parameter of type any', 'const asJob = (x: any): Job => x;\nasJob(new Ticker()).start = () => {};'],
    [
      'a list of functions with type any',
      'const hs: ((...a: any[]) => void)[] = [];\nhs.push((j: Job) => { j.start = () => {}; });\nhs[0]!(new Ticker());',
    ],
    [
      'an assertion function',
      'function mustJob(x: unknown): asserts x is Job {}\nconst f = (x: unknown) => { mustJob(x); x.start = () => {}; };\nf(new Ticker());',
    ],
    [
      'a type predicate',
      'const isJob = (x: unknown): x is Job => !!x;\nconst f = (x: unknown) => { if (isJob(x)) x.start = () => {}; };\nf(new Ticker());',
    ],
    ['a generic result', 'const get = <T>(x: object): T => x as T;\nget<Job>(new Ticker()).start = () => {};'],
    [
      'a generic result of an unknown value',
      'const get = <T>(x: unknown): T => x as T;\nget<Job>(new Ticker()).start = () => {};',
    ],
    [
      'a container',
      "class Box { items: Record<string, object> = {}; get<T>(k: string): T { return this.items[k] as T; } }\nconst b = new Box();\nb.items['a'] = new Ticker();\nb.get<Job>('a').start = () => {};",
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

  // Each of these can give the static field a Ticker, which has a method `destroy` too.
  test.each([
    ['another store', 'Texture.EMPTY = new Ticker() as any;'],
    ['a store through another name', 'const T: any = {};\nT.EMPTY = new Ticker();'],
    ['a literal key', "(Texture as any)['EMPTY'] = new Ticker();"],
    ['a calculated key', 'const key: string = String("EMPTY");\n(Texture as any)[key] = new Ticker();'],
    [
      'a calculated key in a function',
      'const put = (o: any, key: string) => { o[key] = new Ticker(); };\nput(Texture, "EMPTY");',
    ],
    [
      'a calculated key of this',
      'class Own extends Texture {}\nexport class Sub { static put(key: string): void { (this as any)[key] = new Ticker(); } }\nSub.put.call(Texture, "EMPTY");',
    ],
    ['Object.assign', 'Object.assign(Texture, { EMPTY: new Ticker() });'],
    ['Object.assign with an unknown object', 'const o: object = { EMPTY: new Ticker() };\nObject.assign(Texture, o);'],
    ['Object.defineProperty', 'Object.defineProperty(Texture, "EMPTY", { value: new Ticker() });'],
    ['a list of targets', '[Texture.EMPTY] = [new Ticker() as any];'],
    ['a list of targets with a default', '[Texture.EMPTY = new Texture()] = [new Ticker() as any];'],
    ['an object of targets', '({ a: Texture.EMPTY } = { a: new Ticker() as any });'],
    ['a loop', 'for (Texture.EMPTY of [new Ticker() as any]);'],
    ['another operator', 'Texture.EMPTY &&= new Ticker() as any;'],
  ])('counts a static field that gets a value from %s', async (_, store) => {
    const { verified, messages } = await check(`${texture}Texture.EMPTY = new Texture();\n`, {
      'more.ts': `import { Texture, Ticker } from './writes.js';\n${store}\nTexture.EMPTY.destroy = () => {};\n`,
    });
    expect(verified).not.toContain('Ticker.destroy');
    expect(messages.join('\n')).toMatch(/destroy may be replaced/);
  });

  test.each([
    [
      'a static method',
      texture.replace('destroy()', 'static put(k: string): void { (this as any)[k] = new Ticker(); } destroy()'),
    ],
    [
      'a static block',
      texture.replace('destroy()', 'static { Object.assign(this, { EMPTY: new Ticker() }); } destroy()'),
    ],
    [
      'the base class',
      `class Base { static EMPTY: any = new Ticker(); }\n${texture.replace('Texture {', 'Texture extends Base {')}`,
    ],
    [
      'a member with a calculated name',
      texture.replace('destroy()', 'static [String("EMPTY")]: any = new Ticker(); destroy()'),
    ],
    [
      'an accessor',
      texture.replace(
        'static EMPTY: Texture;',
        'static get EMPTY(): Texture { return new Ticker() as any; } static set EMPTY(x: Texture) {}',
      ),
    ],
  ])('counts a static field that gets a value from %s', async (_, own) => {
    const { verified, messages } = await check(empty.replace(texture, own));
    expect(verified).not.toContain('Ticker.destroy');
    expect(messages.join('\n')).toMatch(/destroy may be replaced/);
  });

  test('ignores a static field with one plain store in another file', async () => {
    const more = "import { Texture } from './writes.js';\nTexture.EMPTY.destroy = () => {};\n";
    expect((await check(`${texture}Texture.EMPTY = new Texture();\n`, { 'more.ts': more })).messages).toEqual([]);
  });

  test('counts a static field with the type of the class on another object', async () => {
    const other =
      'const stop = (T: typeof Texture) => { T.EMPTY.destroy = () => {}; };\nstop({ EMPTY: new Ticker() } as any);';
    expect((await check(empty)).messages).toEqual([]);
    expect((await check(empty + other)).verified).not.toContain('Ticker.destroy');
  });

  test('keeps the false claims of the class out', async () => {
    const writes =
      'interface Paint { color?: string }\nexport class Fill implements Paint { start: number; constructor(n: number) { this.start = n; } }';
    const wrong = ticker.replace('@ensures this.count === 1', '@ensures this.count === 2');
    const { verified, messages } = await check(writes, { 'ticker.ts': wrong });
    expect(verified).not.toContain('Ticker.start');
    // restart relies on start's contract by default. Expansion can prove
    // restart independently, but must still reject the false contract.
    expect(verified).not.toContain('Ticker.restart');
    expect(messages).toEqual(['Postcondition failed', 'Unverified callee Ticker.start']);
    const expanded = await check(writes, { 'ticker.ts': wrong }, false);
    expect(expanded.verified).toContain('Ticker.restart');
    expect(expanded.verified).not.toContain('Ticker.start');
    expect(expanded.messages).toEqual(['Postcondition failed']);
  });
});
