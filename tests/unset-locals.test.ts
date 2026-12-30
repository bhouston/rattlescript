import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-unset-locals-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, isolated = false) {
  const path = join(dir, `case${++index}.js`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], { isolated });
  return { verified, messages: diagnostics.map((d) => d.message).join('\n') };
}
const f = (body: string, ensures: string) => `/** @param {number} n
 * @returns {number}
 * @requires n >= 0
 * @ensures ${ensures} */
export function f(n) {
  ${body}
}
`;

test.each([
  ['a chain', 'let y, w; y = w = 3; return y + w;', 'result === 6'],
  ['a chain that reads its target', 'let y, w, v; w = 2; y = (w = v = w + 1); return y + w + v;', 'result === 9'],
  ['a missing value', 'let y; y ??= 4; return y;', 'result === 4'],
  ['a falsy value', 'let y; if (n > 1) y = 0; y ||= 4; return y;', 'result === 4'],
  ['zero is present', 'let y; if (n > 1) y = 0; y ??= 4; return y;', 'result === (n > 1 ? 0 : 4)'],
  ['a truthy value', 'let y; y = n; y &&= 4; return y;', 'result === (n > 0 ? 4 : 0)'],
  ['a value from each branch', 'let y; if (n > 1) y = n; else y = 1; return y;', 'result >= 1'],
  ['a test for a value', 'let y; if (n > 1) y = n; return y === undefined ? 1 : y;', 'result >= 1'],
  ['the first value', 'let y; return y === undefined ? 1 : 2;', 'result === 1'],
  ['a declared type', '/** @type {number} */\n  let y;\n  y = n; return y;', 'Object.is(result, n)'],
  ['several in a var', 'var y, z = 1, w; y = 2; w = 3; return y + z + w;', 'result === 6'],
  ['a string', "let y; if (n > 1) y = 'ab'; else y = 'c'; return y.length;", 'result === (n > 1 ? 2 : 1)'],
  ['null', 'let y; if (n > 1) y = 5; else y = null; return y === null ? 1 : y;', 'result === (n > 1 ? 5 : 1)'],
  ['an inner local with the same name', 'let y; { let y; y = 5; } return y === undefined ? 1 : 2;', 'result === 1'],
  ['an exit without a value', "let y; if (n > 1) y = 2; else throw new Error('n'); return y;", 'result === 2'],
])('checks %s', async (_, body, ensures) => {
  const { f: run } = await import(`data:text/javascript,${encodeURIComponent(f(body, ensures))}`);
  expect(new Function('n', 'result', `return ${ensures}`)(4, run(4))).toBe(true);
  for (const isolated of [false, true]) {
    expect(await check(f(body, ensures), isolated)).toEqual({ verified: ['f'], messages: '' });
    expect((await check(f(body, `!(${ensures})`), isolated)).verified).toEqual([]);
  }
});

test.each([
  ['a missing value', 'let y; if (n > 1) y = n; return y;', "'undefined' is not assignable"],
  ['a wrong claim', 'let y; if (n > 1) y = 1; return y === undefined ? 0 : y;', 'Postcondition failed'],
  [
    'a value that only a loop gives',
    'let y; for (let i = 0; i < 3; i++) if (n === 0.5) y = 1; return y === undefined ? 0 : y;',
    'Postcondition failed',
  ],
  ['values of two types', "let y; if (n > 1) y = 1; else y = 'a'; return 1;", 'Declare the type of a local'],
  ['an array', 'let y; y = [1]; return 1;', 'found an array'],
])('rejects %s', async (_, body, message) => {
  const { verified, messages } = await check(f(body, 'result === 1'));
  expect(verified).toEqual([]);
  expect(messages).toContain(message);
});

test.each([
  [
    'keeps the value that a local has before a loop',
    'let y; y = 0; for (let i = 0; i < 3; i++) y = i; return y;',
    'true',
  ],
  [
    'starts without a value in each round',
    'for (let i = 0; i < 3; i++) { let y; if (y !== undefined) return -1; y = 1; } return 1;',
    'result === 1',
  ],
])('%s', async (_, body, ensures) => {
  expect(await check(f(body, ensures))).toEqual({ verified: ['f'], messages: '' });
});

test('does not trust a definite assignment', async () => {
  const path = join(dir, 'definite.ts');
  const code = (first: string) => `/** @ensures result === 1 */
export function f(n: number): number { let y!: number; ${first} return y; }`;
  writeFileSync(path, code('if (n > 0) y = 1;'));
  const { verified, diagnostics } = await verify([path]);
  expect(verified).toEqual([]);
  expect(diagnostics[0]!.message).toContain('y can be undefined');
  writeFileSync(path, code('y = 1;'));
  expect(await verify([path])).toMatchObject({ verified: ['f'], diagnostics: [] });
});

test.each(['let y: bigint;', 'let y: bigint | undefined = undefined;'])(
  'increments and decrements after %s',
  async (start) => {
    const path = join(dir, `case${++index}.ts`);
    for (const [op, answer] of [
      ['y++', 2],
      ['++y', 2],
      ['--y', 0],
      ['y--', 0],
    ] as const) {
      for (const n of [answer, 1]) {
        writeFileSync(
          path,
          `/** @ensures result === ${n}n */
export function step(): bigint { ${start} y = 1n; ${op}; return y; }`,
        );
        const report = await verify([path]);
        expect(report.verified).toEqual(n === answer ? ['step'] : []);
        expect(report.diagnostics.map((d) => d.message)).toEqual(n === answer ? [] : ['Postcondition failed']);
      }
    }
  },
);

test('a chain evaluates its right operand once', async () => {
  const path = join(dir, 'chain.ts');
  writeFileSync(
    path,
    `/** @trusted
 * @ensures true */
function draw(): number { return Math.random(); }
/** @ensures result */
export function same(): boolean {
  let y: number, w: number;
  y = w = draw();
  return Object.is(y, w);
}`,
  );
  expect(await verify([path])).toMatchObject({ verified: ['same'], diagnostics: [] });
});

test.each(['y: uint8, w: number', 'y: number, w: uint8'])('a chain respects each type in %s', async (declarations) => {
  const path = join(dir, `case${++index}.ts`);
  const source = (n: number) => `import type { uint8 } from '@verifyscript/core';
/** @ensures result === ${n} */
export function assign(): number {
  let ${declarations};
  y = w = ${n};
  return y;
}`;
  writeFileSync(path, source(3));
  expect(await verify([path])).toMatchObject({ verified: ['assign'], diagnostics: [] });
  writeFileSync(path, source(256));
  const report = await verify([path]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('uint8');
});

test.each([
  ['two unset arms', 'if(n>1){var y; y=2;return y;}else{var y; y=1;return y;}', 'result === (n>1?2:1)'],
  ['array swap', 'let y,w; y=1; w=3; [y,w]=[w,y]; return y-w;', 'result === 2'],
  ['object swap', 'let y,w; y=1; w=3; ({y,x:w}={y:w,x:y}); return y-w;', 'result === 2'],
  ['fresh pattern', 'let y,w; [y,w]=[2,3]; return y+w;', 'result === 5'],
  ['number switch', 'let y; switch(n){case 1:y=3;break;} return y??-1;', 'result === (n===1?3:-1)'],
])('unset pattern %s', async (_, body, claim) => {
  expect(await check(f(body, claim))).toEqual({ verified: ['f'], messages: '' });
  expect((await check(f(body, '!(' + claim + ')'))).verified).toEqual([]);
});

test('pattern stores check each numeric refinement', async () => {
  const path = join(dir, 'pair.ts');
  writeFileSync(
    path,
    `import type { uint8 } from '@verifyscript/core';
/** @ensures result === 1 */
export function f():number { let y: number, w:uint8; [y,w]=[1,300]; return y; }`,
  );
  const report = await verify([path]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('uint8');
});
