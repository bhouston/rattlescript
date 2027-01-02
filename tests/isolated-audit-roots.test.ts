import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

async function check(source: string, importer: string, together = false) {
  const directory = mkdtempSync(join(tmpdir(), 'verifyscript-isolated-audits-'));
  try {
    const a = join(directory, 'a.js');
    const b = join(directory, 'b.js');
    writeFileSync(a, source);
    writeFileSync(
      b,
      `${importer}
/** @ensures result === 1 */
export function one() { return 1; }
`,
    );
    return await verify(together ? [a, b] : [a], { isolated: true, otherFiles: together ? [] : [b] });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('a skipped subclass can supply an uninitialized value to a method inherited from a proof root', async () => {
  const source = `export class Root {
    constructor() { this.n = 0; }
    /** @returns {number}
     * @ensures typeof result === "number" */
    get() { return this.n; }
  }`;
  const importer = `import {Root} from './a.js';
export class Early extends Root {
  constructor() { super(); this.n = this.late; this.late = 1; }
}`;
  for (const together of [false, true]) {
    const bad = await check(source, importer, together);
    expect(bad.verified).not.toContain('Root.get');
    expect(bad.diagnostics).toContainEqual(
      expect.objectContaining({
        file: expect.stringMatching(/b\.js$/),
        line: 3,
        message: expect.stringContaining('is read before the constructor sets it'),
      }),
    );
  }
  const good = await check(
    source,
    importer.replace('this.n = this.late; this.late = 1;', 'this.late = 1; this.n = this.late;'),
  );
  expect(good.verified).toEqual(['Root.get']);
});

test('a skipped importer can supply an object literal instead of a class instance', async () => {
  const source = `export class B {
    /** @returns {number}
     * @ensures result === 1 */
    v(){return 1;}
  }
  export class Root {
    /** @param {B} b
     * @ensures result === 1 */
    f(b){return b.v();}
  }`;
  const importer = `import {Root, B} from './a.js';
export const x = new Root().f({v(){return -1}});`;
  for (const together of [false, true]) {
    const bad = await check(source, importer, together);
    expect(bad.verified).not.toContain('Root.f');
    expect(bad.diagnostics).toContainEqual(
      expect.objectContaining({
        file: expect.stringMatching(/b\.js$/),
        line: 2,
        message: expect.stringContaining('B is a class'),
      }),
    );
  }
  const good = await check(source, importer.replace('{v(){return -1}}', 'new B()'));
  expect(good.verified).toContain('Root.f');
  expect(good.verified).not.toContain('one');
});

test('a getter with the same name on an unrelated class in a skipped module is harmless', async () => {
  const source = `export class B {
    constructor(){ this.n = 1; }
  }
  export class Root {
    /** @param {B} b
     * @returns {number}
     * @ensures typeof result === "number" */
    f(b){ return b.n; }
  }`;
  const importer = `class Other { constructor(){ this.n = 1; } }
  /** @type {Other} */
  export const x = {get n(){ throw Error(); }};`;
  const good = await check(source, importer);
  expect(good.verified, JSON.stringify(good.diagnostics)).toEqual(['Root.f']);
  const bad = await check(
    source,
    importer.replace('class Other { constructor(){ this.n = 1; } }', "import {B as Other} from './a.js';"),
  );
  expect(bad.verified).not.toContain('Root.f');
  expect(bad.diagnostics.map((d) => d.message).join(' ')).toContain('B is a class');
});
