import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { createVerificationSession, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-strict-stores-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function source(name: string, code: string) {
  const path = join(dir, name);
  writeFileSync(path, code);
  return path;
}
const counter = `
export class Counter {
  x: number = 0;
  /** @ensures result === true */
  ok(): boolean { return typeof this.x === 'number'; }
}
`;

test('scalar calls, literal stores and unrelated fields do not stop a field proof', async () => {
  const file = source(
    'simple.ts',
    counter +
      `
    function double(x: number) { return x * 2 }
    export function reset(c: Counter) {
      const temp = { y: 0 };
      temp.y = double(2);
      c.x = -1;
      return temp.y;
    }
  `,
  );
  const result = await verify([file], { strictStores: true, contractsOnly: true });
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toContain('Counter.ok');
});

test('a strict refusal stops callers and leaves unrelated proofs alone', async () => {
  const file = source(
    'calls.ts',
    `
    interface Point { x: number }
    export function set(point: Point, value: number) { point.x = value; }
    /** @ensures result === true */
    export function ok(point: Point): boolean { return typeof point.x === 'number'; }
    /** @ensures result === true */
    export function caller(point: Point): boolean { return ok(point); }
    /** @ensures result === x */
    export function id(x: boolean): boolean { return x; }
  `,
  );
  const result = await verify([file], { strictStores: true, contractsOnly: true });
  expect(result.verified).toEqual(['id']);
  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      message: expect.stringContaining('Strict stores: nonliteral store'),
      affected: [expect.objectContaining({ name: 'ok' })],
    }),
  );
});

test('session rechecks stores in skipped files even when the proof has not changed', async () => {
  const file = source('reader.ts', counter);
  const writer = source('writer.ts', 'export const v = 0;');
  const session = createVerificationSession();
  const check = (strictStores: boolean) => session.verify([file], { strictStores, otherFiles: [writer] });
  expect((await check(true)).verified).toEqual(['Counter.ok']);
  source('writer.ts', 'export function write(o: { x: number }, n: number) { o.x = n; }');
  expect((await check(true)).verified).toEqual([]);
  expect((await check(false)).verified).toEqual(['Counter.ok']);
});

test('an isolated projection keeps the stores in unannotated code', async () => {
  const file = source(
    'projection.js',
    `
    export class Counter {
      constructor() { this.x = 0; }
      /** @returns {boolean}
       * @ensures result === true */
      ok() { return typeof this.x === 'number'; }
    }
    export function update(o, key) { o[key] = 1; }
  `,
  );
  const result = await verify([file], { strictStores: true, isolated: true });
  expect(result.verified).toEqual([]);
  expect(result.diagnostics.map((d) => d.message).join('\n')).toContain('Strict stores: computed or indirect write');
});

test('store identity isolates only a fresh allocation and all of its immutable aliases', async () => {
  const reader = source('identity.ts', counter);
  const writer = (tail: string) =>
    source(
      'local.ts',
      `
    export function work(value: any) {
      const tmp = { x: value };
      const first = tmp, second = first;
      second.x = value;
      ${tail}
    }`,
    );
  const session = createVerificationSession();
  const check = async (strictStores = true) =>
    (await session.verify([reader], { strictStores, otherFiles: [join(dir, 'local.ts')] })).verified;
  writer('return tmp.x;');
  expect(await check()).toEqual(['Counter.ok']);
  writer('return first;');
  expect(await check()).toEqual([]);
  expect(await check(false)).toEqual(['Counter.ok']);
  writer('return tmp.x;');
  expect(await check(true)).toEqual(['Counter.ok']);
});

test('isolated JavaScript keeps unsafe parameter effects separate from confined stores', async () => {
  const session = createVerificationSession();
  const check = async (target: string) => {
    const file = source(
      'local.js',
      `
      export class Counter {
        constructor() { this.x = 0; }
        /** @returns {boolean}
         * @ensures result === true */
        ok() { return typeof this.x === 'number'; }
      }
      export function f(point, value) {
        const tmp = { x: 0 };
        tmp.x = value;
        tmp.x = (${target}.x = value);
      }
    `,
    );
    return (await session.verify([file], { isolated: true, strictStores: true })).verified;
  };
  expect(await check('tmp')).toContain('Counter.ok');
  expect(await check('point')).not.toContain('Counter.ok');
});

test('isolated helper effects depend on the complete set of callers and the helper body', async () => {
  const session = createVerificationSession();
  const check = async (extra: string, body = 'p.x = n;') => {
    const file = source(
      'helper.js',
      `
      export class Counter {
        x = 0;
        /** @ensures result === true */
        ok() { return typeof this.x === 'number'; }
      }
      export function work(point) {
        const tmp = { x: 0 }, alias = tmp;
        const init = (p, n) => { ${body} };
        init(alias, 1);
        ${extra}
      }
    `,
    );
    const result = await session.verify([file], { isolated: true, strictStores: true });
    return result.verified;
  };
  expect(await check('')).toContain('Counter.ok');
  expect(await check("init(point, 'wrong');")).not.toContain('Counter.ok');
  expect(await check("point.x = 'wrong';")).not.toContain('Counter.ok');
  expect(await check('return tmp;')).not.toContain('Counter.ok');
  expect(await check('return () => alias;')).not.toContain('Counter.ok');
  expect(await check('', 'p.x = n; return p;')).not.toContain('Counter.ok');
  expect(await check('')).toContain('Counter.ok');
});

test('study metrics report independent blockers without changing the first refusal', async () => {
  const file = source(
    'blockers.ts',
    counter +
      `
    export function write(c: Counter, value: number, use: (c: Counter) => void) {
      c.x = value;
      use(c);
    }
  `,
  );
  const options = { strictStores: true, contractsOnly: true };
  const events: unknown[] = [];
  const report = await verify([file], { ...options, onStudy: (event) => events.push(event) });
  expect(report).toEqual(await verify([file], options));
  expect(events).toContainEqual({
    kind: 'stores',
    file,
    name: 'Counter.ok',
    reasons: ['nonliteral store', 'call with an untracked receiver or argument'],
  });
  expect(events).toContainEqual(expect.objectContaining({ kind: 'group', elapsedMs: expect.any(Number) }));
});

test('strict checks recompute local effects after edits to a transitive callee or its callers', async () => {
  const session = createVerificationSession();
  const check = async (value: string, extra = '') => {
    const file = source(
      'forward.js',
      `
      export class Counter {
        x = 0;
        /** @ensures result === true */
        ok() { return typeof this.x === 'number'; }
      }
      export function work(external) {
        const read = p => ${value};
        const assign = (p, n) => { p.x = n; };
        const copy = p => { const alias = p; assign(alias, read(p)); };
        const fresh = { src: 'text', x: 0 };
        copy(fresh);
        ${extra}
      }
    `,
    );
    return session.verify([file], { isolated: true, strictStores: true });
  };
  expect((await check('p.src')).verified).toContain('Counter.ok');
  for (const result of [
    await check('external.src'),
    await check('p.src', 'assign(external, "text");'),
    await check('p.src', 'return fresh;'),
    await check('p.src', 'external.x = "text";'),
  ]) {
    expect(result.verified).not.toContain('Counter.ok');
    expect(result.diagnostics.some((d) => d.message.includes('Strict stores'))).toBe(true);
  }
  expect((await check('p.src')).verified).toContain('Counter.ok');
});

test('external alias premise is conditional and cannot mask a local store', async () => {
  const file = source('reader-alias.ts', counter);
  const writer = source('other-alias.ts', "export function patch(c: {x:number|string}) { c.x='oops'; }");
  const config = { otherFiles: [writer], contractsOnly: true };
  const session = createVerificationSession();
  expect((await session.verify([file], config)).verified).not.toContain('Counter.ok');
  const relaxed = await session.verify([file], { ...config, assumeNoExternalAliasing: true });
  expect(relaxed.verified, JSON.stringify(relaxed.diagnostics)).toContain('Counter.ok');
  expect(relaxed.proofLevels?.[0]?.reasons).toContainEqual(expect.stringContaining('external aliases'));
  expect((await session.verify([file], config)).verified).not.toContain('Counter.ok');
  const local = source('local-alias.ts', counter + "export function patch(c: Counter) { (c as any).x='oops'; }");
  expect((await verify([local], { assumeNoExternalAliasing: true })).verified).not.toContain('Counter.ok');
});
