import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-methods-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
const options = { isolated: true, numericMode: 'float64' } as const;
function fixture(name: string, text: string) {
  const path = join(directory, name + '.js');
  writeFileSync(path, text);
  return path;
}

const vector = `
throw new Error('source must not execute');
export class Vector {
  x = 0;
  /** @param {Vector} other */
  copy(other) { this.x = other.x; return this; }
  /** @param {number} x */
  set(x) { this.x = x; return this; }
  /** @param {Vector} other */
  add(other) { this.x += other.x; return this; }
  /** @param {number} factor */
  scale(factor) { this.x *= factor; return this; }
  /** @requires this.x >= 0 */
  root() { return Math.sqrt(this.x); }
}`;

test('follows imported chains and detects an overwritten argument without assuming disjointness', async () => {
  fixture('vector', vector);
  const run = (body: string) =>
    verify(
      [
        fixture(
          'segment',
          `
    import { Vector as Point } from './vector.js';
    class Segment {
      constructor(a,b) {
        /** @type {Point} */
        this.a = a;
        /** @type {Point} */
        this.b = b;
      }
      /** @param {Point} out */
      first(out) { return out.copy(this.a); }
      /** @param {Point} target
       * @requires this.a.x === 2 && this.b.x === 3
       * @ensures result === target
       * @ensures target.x === 7
       */
      combine(target) { ${body} }
    }`,
        ),
      ],
      options,
    );
  const broken = await run('return this.first(target).scale(2).add(this.b);');
  expect(broken.diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { 'alias.target.this.b': 'true' },
  });
  expect(await run('const b = this.b.x; return this.first(target).scale(2).set(target.x + b);')).toEqual({
    verified: ['Segment.combine'],
    diagnostics: [],
  });
});

test('checks preconditions at the point of call using the latest field value', async () => {
  fixture('vector', vector);
  const run = (x: number) =>
    verify(
      [
        fixture(
          'use',
          `
    import {Vector} from './vector.js';
    class Use {
      /** @param {Vector} v
       * @requires v.x === 1
       * @ensures result === v
       * @ensures v.x === 2
       */
      go(v) { v.set(${x}); return v.set(v.root()); }
    }`,
        ),
      ],
      options,
    );
  expect((await run(-1)).diagnostics[0]).toMatchObject({ message: 'Precondition failed calling Vector.root', line: 9 });
  expect((await run(4)).diagnostics).toEqual([]);
});

test('preserves evaluated arguments and the most recent write through any alias', async () => {
  const path = fixture(
    'ordered',
    `
    class Pair {
      x = 0;
      y = 0;
      /** @param {number} x
       * @param {number} y
       */
      set(x,y){this.x = x; this.y = y; return this;}
      /** @param {Pair} a
       * @param {Pair} b
       * @ensures Object.is(this.y, old(this.x))
       * @ensures a === this || a.x === (a === b ? 2 : 1)
       * @ensures b === this || b.x === 2
       */
      reorder(a,b) {
        const x = this.x;
        a.set(1,0);
        b.set(2,0);
        this.set(x,0);
        return this.set(this.y,this.x);
      }
    }`,
  );
  expect(await verify([path], options)).toEqual({ verified: ['Pair.reorder'], diagnostics: [] });
});

test('a changed helper body invalidates a caller even with an unchanged contract', async () => {
  const path = fixture(
    'caller',
    `
    import { Calc } from './calc.js';
    class Use {
      /** @param {Calc} c
       * @ensures Object.is(result, 2)
       */
      run(c) { return c.value(); }
    }`,
  );
  for (const n of [2, 3]) {
    fixture(
      'calc',
      `class Calc {
      /** @ensures result === 2 */
      value(){return ${n};}
    }
    export {Calc};`,
    );
    const report = await verify([path], options);
    if (n === 2) expect(report.verified).toEqual(['Use.run']);
    else expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
  }
});

test.each([
  'return this.go();',
  'return this.missing();',
  'return this.helper(1);',
  'return this?.helper();',
  'return true ? this.missing() : 0;',
  'return this.helper.call(this);',
])('rejects unsupported method dispatch %s', async (body) => {
  const file = fixture(
    'bad',
    `class Example {
    helper(){return 1;}
    /** @ensures true */
    go(){ ${body} }
  }`,
  );
  const report = await verify([file], options);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('checks imported scalar helpers under short-circuit guards without executing modules', async () => {
  fixture(
    'bounds',
    `
    throw new Error('never execute');
    /** @param {number} x
     * @requires x >= 0
     */
    function positive(x) { return x > 0; }
    export {positive};
  `,
  );
  const run = (condition: string) =>
    verify(
      [
        fixture(
          'guarded',
          `
    import {positive as pos} from './bounds.js';
    class Value {
      /** @ensures result === (this.x > 0) */
      check(){return ${condition} && pos(this.x);}
    }`,
        ),
      ],
      options,
    );
  expect((await run('this.x>=0')).verified).toEqual(['Value.check']);
  expect((await run('true')).diagnostics[0]?.message).toBe('Precondition failed calling pos');
});

test('parameter assignment preserves the input used in float64 postconditions', async () => {
  const path = fixture(
    'assign',
    `
    /** @param {number} x
     * @ensures Object.is(result, x + 1)
     */
    function step(x){x=x+1;return x;}
  `,
  );
  expect((await verify([path], options)).verified).toEqual(['step']);
});

test('distinct receiver guards apply an update exactly once to shared objects', async () => {
  const className = 'Value';
  const run = (guard: string) =>
    verify(
      [
        fixture(
          'distinct',
          `
    class ${className} {
      double() { this.x += this.x; return this; }
      /** @param {${className}} other
       * @requires this.x === 2 && other.x === 2
       * @ensures this.x === 4 && other.x === 4
       */
      both(other) {
        this.double();
        ${guard} other.double();
        return this;
      }
    }`,
        ),
      ],
      options,
    );
  expect((await run('if (other !== this)')).verified).toEqual(['Value.both']);
  expect((await run('')).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { 'alias.this.other': 'true' },
  });
});

test('reports a void call returned as a value while inferring the caller result', async () => {
  const file = fixture(
    'void-result',
    `export class Textures {
    count = 0;
    /** @ensures this.count === 1 */
    create() { this.count = 1; }
  }
  export class Backend {
    constructor() {
      /** @type {Textures} */
      this.textures = new Textures();
    }
    /** @ensures this.textures.count === 1 */
    create() { return this.textures.create(); }
  }`,
  );
  const { verified, diagnostics } = await verify([file], options);
  expect(verified).toEqual(['Textures.create']);
  expect(diagnostics.map((d) => d.message)).toEqual(['Void functions cannot be used as values']);
});
