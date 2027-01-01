import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-matrix-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let index = 0;
function check(body: string, contract: string) {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(
    path,
    `class Pair {
    /** @param {Pair} m
     * @param {number} i
     * @return {Pair}
     * ${contract}
     */
    change(m, i) { ${body} return this; }
  }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

const widths = `@requires this.elements.length === 2
     * @requires m.elements.length === 2`;

test('captures swap temporaries and entry snapshots through local references', async () => {
  const report = await check(
    'let t; const a = this.elements; t = a[1]; a[1] = a[0]; a[0] = t;',
    `${widths}
     * @ensures Object.is(this.elements[1], old(this.elements[0]))
     * @ensures Object.is(this.elements[0], old(this.elements[1]))
     * @ensures this.elements.length === 2`,
  );
  expect(report).toEqual({ verified: ['Pair.change'], diagnostics: [] });
});

test('distinguishes owner and storage aliases for a destructive copy', async () => {
  const report = await check(
    'const a = this.elements, b = m.elements; a[0] = 3; a[1] = b[0];',
    `${widths}
     * @requires this !== m
     * @requires m.elements[0] === 1
     * @ensures this.elements[1] === 1`,
  );
  expect(report.diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { 'alias.this.elements.m.elements': 'true' },
  });
});

test('a write through a local reaches the array of another matrix', async () => {
  const body = 'const b = m.elements; b[0] = 7;';
  expect((await check(body, widths + '\n     * @ensures m.elements[0] === 7')).verified).toEqual(['Pair.change']);
  // The two matrices can share an array.
  const report = await check(body, widths + '\n     * @ensures Object.is(this.elements[0], old(this.elements[0]))');
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
});

// Each feature must work in a method that also uses matrix storage.
test.each([
  [
    'a loop that calls a helper',
    'for (let i = 0; i < 2; i++) { this.put(i, 5); } return this;',
    'this.elements[1] === 5',
  ],
  [
    'an array passed on by a call',
    'const a = this.elements; this.put(0, a[1]); return this;',
    'Object.is(this.elements[0], old(this.elements[1]))',
  ],
  ['a null field', 'this.put(1, 1); this.owner = null; return this;', 'this.owner === null'],
  ['an implication', 'return this.put(1, 1);', 'implies(this.x > 0, this.elements[1] === 1)'],
  ['infinity', 'return this.put(1, 1);', 'this.elements[1] < Infinity'],
  [
    'a local that changes',
    'let t = 1; if (this.x > 0) { t = 2; } return this.put(1, t);',
    'this.elements[1] === (this.x > 0 ? 2 : 1)',
  ],
])('combines matrix storage with %s', async (_, body, claim) => {
  const program = (ensures: string) => {
    const path = join(directory, `combined${++index}.js`);
    writeFileSync(
      path,
      `class Pair {
        constructor() {
          this.elements = [0, 0];
          this.x = 0;
          /** @type {number|null} */
          this.owner = null;
        }
        /** @param {number} i
         * @param {number} v */
        put(i, v) { this.elements[i] = v; return this; }
        /** @requires this.elements.length === 2
         * @ensures ${ensures} */
        run() { ${body} }
      }`,
    );
    return verify([path], { isolated: true, numericMode: 'float64' });
  };
  expect(await program(claim)).toEqual({ verified: ['Pair.run'], diagnostics: [] });
  expect((await program(`!(${claim})`)).diagnostics[0]?.message).toBe('Postcondition failed');
});

test('identical owners imply identical storage and writes are visible to aliases', async () => {
  const report = await check(
    'this.elements[0] = 3; this.elements[1] = m.elements[0];',
    `${widths}
     * @requires m === this
     * @ensures m.elements[1] === 3`,
  );
  expect(report).toEqual({ verified: ['Pair.change'], diagnostics: [] });
});

test('different lengths exclude shared storage', async () => {
  const report = await check(
    'this.elements[0] = 3;',
    `@requires this.elements.length === 2
     * @requires m.elements.length === 4
     * @ensures Object.is(m.elements[0], old(m.elements[0]))`,
  );
  expect(report).toEqual({ verified: ['Pair.change'], diagnostics: [] });
});

test.each([
  'this.elements[2] = 0;',
  'this.elements[0] = m.elements[2];',
  'this.elements[i] = 0;',
  'this.elements[0.5] = 0;',
  'this.elements = m.elements;',
  'this.elements.length = 1;',
  'let t; this.elements[1] = t;',
  'this.elements.push(2);',
  'this.elements[0] = m.elements?.[0];',
])('rejects unsupported storage operations: %s', async (body) => {
  const report = await check(body, widths + '\n     * @ensures result === this');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('rejects a missing width instead of assuming a cell exists', async () => {
  const report = await check('this.elements[0] = 1;', '@ensures result === this');
  expect(report.diagnostics[0]?.message).toContain(
    'Expected a constant index below a length that a precondition states',
  );
});

function search(body: string, bound = 'i < 2', increment = 'i++') {
  const path = join(directory, `search${++index}.js`);
  writeFileSync(
    path,
    `class Pair {
      /** @param {Pair} m
       * ${widths}
       * @ensures result === (this.elements[0] === m.elements[0] && this.elements[1] === m.elements[1])
       */
      equals(m) {
        const a = this.elements, b = m.elements;
        for (let i = 0; ${bound}; ${increment}) {
          ${body}
        }
        return true;
      }
    }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

const compare = 'const current = a[i]; if (current !== b[i]) return false;';
test('unrolls a read-only bounded search with a fresh constant in each iteration', async () => {
  expect(await search(compare)).toEqual({ verified: ['Pair.equals'], diagnostics: [] });
});

test('finds a counterexample if the last cell is skipped', async () => {
  const report = await search(compare, 'i < 1');
  expect(report.diagnostics[0]).toMatchObject({ message: 'Postcondition failed' });
});

test.each([
  [compare, 'i < 3', 'i++'],
  [compare, 'i <= 1', 'i++'],
  [compare, 'i < 2', 'i--'],
  [compare, 'i < 2', 'i += 2'],
  ['if (a[i] !== b[i]) { return false; } else return true;', 'i < 2', 'i++'],
  ['if (a[i] !== b[i]) return true;', 'i < 2', 'i++'],
])('rejects unsupported or out-of-bounds loops %s %s %s', async (body, bound, increment) => {
  const report = await search(body, bound, increment);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

function transpose(contract: string) {
  const path = join(directory, `out${++index}.js`);
  writeFileSync(
    path,
    `class Matrix {
    /** @param {Array<number>} r
     * @requires this.elements.length === 4
     * ${contract}
     * @ensures Object.is(r[2], old(this.elements[1]))
     * @ensures Object.is(this.elements[1], old(this.elements[1]))
     */
    transposeIntoArray(r) {
      const m = this.elements;
      r[1] = m[2];
      r[2] = m[1];
      return this;
    }
  }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

test('finds an aliased output that overwrites an input before its last read', async () => {
  const report = await transpose(`@requires r.length === 4
     * @requires this.elements[1] === 1 && this.elements[2] === 2`);
  expect(report.diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { 'alias.r.this.elements': 'true', 'this.elements.1': '1', 'this.elements.2': '2' },
  });
});

test('separate output storage preserves the input and yields the original cell', async () => {
  const report = await transpose(`@requires r.length === 4
     * @requires r !== this.elements`);
  expect(report).toEqual({ verified: ['Matrix.transposeIntoArray'], diagnostics: [] });
});

test.each(['@requires true', '@requires r.length === 2'])(
  'rejects missing or insufficient output array lengths: %s',
  async (contract) => {
    const report = await transpose(contract);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.length).toBeGreaterThan(0);
  },
);

function transfer(statement: string, offset: string, initializer = '[]') {
  const path = join(directory, `transfer${++index}.js`);
  writeFileSync(
    path,
    `class Matrix {
    /** @param {Array<number>} [a=[]]
     * @param {number} [offset=0]
     * @requires this.elements.length === 2
     * @requires a.length === 3
     * ${offset}
     * @ensures result === a
     * @ensures Object.is(a[0], old(a[0]))
     * @ensures Object.is(a[1], old(this.elements[0]))
     * @ensures Object.is(a[2], old(this.elements[1]))
     */
    exportValues(a = ${initializer}, offset = 0) {
      ${statement}
      return a;
    }
  }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

const copyLoop = 'for (let i = 0; i < 2; i++) { a[i + offset] = this.elements[i]; }';
test('unrolls a bounded cell copy, checking every write and preserving untouched cells', async () => {
  expect(await transfer(copyLoop, '@requires offset === 1')).toEqual({
    verified: ['Matrix.exportValues'],
    diagnostics: [],
  });
});

test('checks indexing relative to a fixed offset outside a loop', async () => {
  const body = 'a[offset] = this.elements[0]; a[offset + 1] = this.elements[1];';
  expect(await transfer(body, '@requires offset === 1')).toEqual({
    verified: ['Matrix.exportValues'],
    diagnostics: [],
  });
});

test.each([
  ['@requires true', '[]'],
  ['@requires offset === 2', '[]'],
  ['@requires offset === 1', 'allocate()'],
])('does not assume a default offset or evaluate arbitrary defaults: %s %s', async (condition, init) => {
  const report = await transfer(copyLoop, condition, init);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test.each([
  ['length === 0', 'Expected a constant index below a length that a precondition states'],
  ['length === 4294967296', 'Unsatisfiable preconditions'],
  ['length === 2\n * @requires this.elements.length === 3', 'Unsatisfiable preconditions'],
])('rejects impossible matrix widths: %s', async (condition, reason) => {
  const report = await check(
    'this.elements[0]=1;',
    '@requires this.elements.' + condition + '\n * @ensures result === this',
  );
  expect(report.diagnostics[0]?.message).toContain(reason);
});

test.each([
  ['let i = 0', 'let i = 1', 'Postcondition failed'],
  ['i < 2', 'i < 65', 'Expected a constant index below a length that a precondition states'],
])('rejects invalid loop headers %s -> %s', async (before, after, reason) => {
  const report = await transfer(copyLoop.replace(before, after), '@requires offset === 1');
  expect(report.diagnostics[0]?.message).toContain(reason);
});

test('accepts a braced Boolean exit and rejects an arbitrary return expression', async () => {
  const body = compare.replace('return false;', '{ return false; }');
  expect((await search(body)).verified).toEqual(['Pair.equals']);
  expect((await search(body.replace('false', 'current'))).diagnostics[0]?.message).toContain(
    'Expected float64, got boolean',
  );
});

test('rejects an indexed write through a scalar receiver', async () => {
  const report = await check('i[0]=1;', widths + '\n * @ensures result === this');
  expect(report.diagnostics[0]?.message).toContain('Index assignment is supported only on a local array');
});

test('a constructor installs a fresh array of numeric literals', async () => {
  const create = (claim: string) => {
    const path = join(directory, `case${++index}.js`);
    writeFileSync(
      path,
      `export class Matrix {
      constructor() {
        /** @type {Array<float64>} */
        this.elements = [1, 0, 0, 1];
      }
      /** @return {Matrix} @ensures ${claim} */
      clone() { return new Matrix(); }
    }`,
    );
    return verify([path], { isolated: true, numericMode: 'float64' });
  };
  const result = await create('result !== this && result.elements.length === 4');
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toContain('Matrix.clone');
  expect((await create('result.elements.length === 0')).diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});
