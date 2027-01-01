import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-rest-parameters-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string) {
  const path = join(dir, `case${++index}.ts`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path]);
  return { verified, messages: diagnostics.map((d) => d.message).join('\n') };
}

/** What `probe()` returns in Node. */
function run(code: string): unknown {
  const { outputText } = ts.transpileModule(code.replace(/^import .*$/gm, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  });
  return new Function(outputText.replace(/^export /gm, '') + '\nreturn probe();')();
}
const holds = (ensures: string, result: unknown) => new Function('result', `return ${ensures};`)(result) as boolean;

const int = "import type { int } from '@verifyscript/core';\n";
const count = '/** @ensures result === xs.length */\nfunction count(...xs: int[]): int { return xs.length; }\n';
const at = `/**
 * @requires 0 <= i && i < xs.length
 * @ensures Object.is(result, xs[i])
 */
function at(i: int, ...xs: number[]): number { return xs[i]!; }
`;

// Each row: the helpers, the body of `probe`, its result type, a true guarantee and a false one.
const calls: [string, string, string, string, string, string][] = [
  ['a spread of a literal', count, 'return count(...[4, 5, 6]);', 'int', 'result === 3', 'result === 2'],
  [
    'several spreads',
    at,
    'const xs:number[]=[1,2]; const ys:number[]=[3]; return at(3,0,...xs,...ys,4);',
    'number',
    'result === 3',
    'result === 2',
  ],
  [
    'a spread of a local array after a push',
    at,
    'const xs:number[]=[1]; xs.push(-0); return at(1,...xs);',
    'number',
    'Object.is(result,-0)',
    'Object.is(result,0)',
  ],
  ['the number of arguments', count, 'return count(4, 5, 6);', 'int', 'result === 3', 'result === 2'],
  ['no argument', count, 'return count();', 'int', 'result === 0', 'result === 1'],
  ['the order of the arguments', at, 'return at(1, 10, 20, 30);', 'number', 'result === 20', 'result === 10'],
  ['the sign of zero', at, 'return at(0, -0);', 'number', 'Object.is(result, -0)', 'Object.is(result, 0)'],
  [
    'strings',
    '/** @requires xs.length > 0\n * @ensures result === xs[0] */\nfunction lead(...xs: string[]): string { return xs[0]!; }\n',
    "return lead('a', 'b');",
    'string',
    "result === 'a'",
    "result === 'b'",
  ],
  [
    'a default before it',
    '/** @requires xs.length < 9 && 0 <= a && a < 9\n * @ensures result === a + xs.length */\nfunction more(a: int = 1, ...xs: int[]): int { return a + xs.length; }\n',
    'return more(undefined, 5, 6);',
    'int',
    'result === 3',
    'result === 2',
  ],
  [
    'an object before it',
    '/** @requires xs.length < 9 && 0 < p.x && p.x < 9\n * @ensures result === p.x + xs.length */\nfunction add(p: { x: int }, ...xs: int[]): int { return p.x + xs.length; }\n',
    'return add({ x: 1 }, 7, 8);',
    'int',
    'result === 3',
    'result === 4',
  ],
  ['a call as an argument', count + at, 'return at(count(7, 8), 1, 2, 3);', 'number', 'result === 3', 'result === 2'],
];

test.each(calls)('a call with a rest parameter gives %s', async (_, helpers, body, type, right, wrong) => {
  const code = (ensures: string) =>
    `${int}${helpers}/** @ensures ${ensures} */\nexport function probe(): ${type} { ${body} }\n`;
  const result = run(code(right));
  expect(holds(right, result)).toBe(true);
  expect(holds(wrong, result)).toBe(false);
  const good = await check(code(right));
  expect(good.verified, good.messages).toContain('probe');
  const refused = await check(code(wrong));
  expect(refused.verified).not.toContain('probe');
  expect(refused.messages).toContain('Postcondition failed');
});

test('the body of a function reads its rest parameter as an array of any length', async () => {
  const sum = (ensures: string) => `${int}/**
 * @requires xs.length <= 8
 * @ensures ${ensures}
 */
export function total(...xs: int[]): int {
  let n: int = 0;
  /** @invariant 0 <= i && i <= xs.length && n === i */
  for (let i: int = 0; i < xs.length; i++) n += 1;
  return n;
}
export function probe(): int { return total(1, 2); }
`;
  expect(run(sum('true'))).toBe(2);
  expect((await check(sum('result === xs.length'))).verified).toEqual(['total', 'probe']);
  expect((await check(sum('result === 1'))).verified).toEqual([]);
});

test('a call proves the requirements of a rest parameter', async () => {
  // In Node, `at(0)` returns undefined, which is no number.
  expect(run(`${at}function probe() { return at(0); }`)).toBe(undefined);
  const { verified, messages } = await check(`${int}${at}export function probe(): number { return at(0); }\n`);
  expect(verified).toEqual(['at']);
  expect(messages).toContain('Precondition failed calling at');
  const typed = await check(`${int}${count}export function probe(x: number): int { return count(1, x); }\n`);
  expect(typed.verified).toEqual(['count']);
  expect(typed.messages).toContain('Conversion to int requires a safe integer');
});

const method = (call: string, result: string) => `${int}export class C {
  n: int = 0;
  /** @ensures result === xs.length */
  count(...xs: int[]): int { return xs.length; }
  /** @requires 0 <= i && i < xs.length
   * @ensures result === xs[i] */
  at(i:int, ...xs: int[]): int { return xs[i]!; }
  /** @ensures ${result} */
  probe():int { return this.${call}; }
}`;
test.each([
  ['count()', 'result === 0'],
  ['count(1,2)', 'result === 2'],
  ['at(1,2,3)', 'result === 3'],
  ['at(1,...[2,3])', 'result === 3'],
])('a method packs the rest array for %s', async (call, result) => {
  const report = await check(method(call, result));
  expect(report.messages).toEqual('');
  expect(report.verified).toContain('C.probe');
});
test.each([
  ['count(1,2)', 'result === 1'],
  ['at(1,...[2,3])', 'result === 2'],
])('a method refutes the wrong result of %s', async (call, result) => {
  const report = await check(method(call, result));
  expect(report.messages).toContain('Postcondition failed');
  expect(report.verified).not.toContain('C.probe');
});
test('a method cannot read an absent rest element', async () => {
  const report = await check(method('at(0)', 'true'));
  expect(report.messages).toContain('Precondition failed');
  expect(report.verified).not.toContain('C.probe');
});
test('a method cannot mutate its rest array', async () => {
  const report = await check(method('count()', 'true').replace('return xs.length;', 'xs.push(2); return xs.length;'));
  expect(report.verified).not.toContain('C.count');
});

test('a method preserves floating-point rest arguments', async () => {
  const report = await check(`export class C {
  n = 0;
  /** @requires xs.length > 0
   * @ensures Object.is(result, xs[0]) */
  first(...xs: number[]):number { return xs[0]!; }
  /** @ensures Object.is(result, -0) */
  probe():number { return this.first(-0); }
}`);
  expect(report.messages).toBe('');
  expect(report.verified).toContain('C.probe');
});
test.each([
  [
    'a spread argument before the rest parameter',
    `${at}export function probe(): number { return at(...[0, 1] as const); }`,
    'A spread cannot supply a fixed parameter',
  ],
  [
    'a method spread at a fixed parameter',
    'export class C {\n  n: int = 0;\n  /** @ensures result === xs.length */\n  count(i: int, ...xs: int[]): int { return xs.length; }\n  /** @ensures true */\n  m():int { return this.count(...[1, 2] as const); }\n}',
    'Pass each fixed argument before a method rest parameter separately',
  ],
  [
    'a rest parameter of arrays',
    'export function probe(...xs: int[][]): int { return xs.length; }',
    'Expected bigint, number, boolean or string, found an array',
  ],
  [
    'a rest parameter that is changed',
    'export function probe(...xs: int[]): int { xs.push(1); return xs.length; }',
    'Array parameter xs is changed here',
  ],
  [
    'a function with a rest parameter that is passed on',
    `${count}/** @pure g */\nfunction apply(g: (x: int) => int): int { return g(1); }\nexport function probe(): int { return apply(count); }`,
    'needs simple required parameters, and xs is optional, a rest parameter',
  ],
])('refuses %s', async (_, code, message) => {
  const { verified, messages } = await check(int + code + '\n');
  expect(verified).not.toContain('probe');
  expect(verified).not.toContain('C.m');
  expect(messages).toContain(message);
});

test('a pure callback can take an integer rest argument', async () => {
  const code = `${int}/** @pure g
 * @ensures result === g(1) */
export function probe(g: (...xs: int[]) => int): int { return g(1); }`;
  expect(await check(code)).toEqual({ verified: ['probe'], messages: '' });
  expect((await check(code.replace('return g(1)', 'return g()'))).messages).toContain('Postcondition failed');
});

test('a rest spread copies an arbitrary number of arguments and checks the precondition', async () => {
  const code =
    int +
    count +
    at +
    `
/** @ensures result === xs.length */
export function size(xs: readonly int[]): int { return count(...xs); }
/** @requires xs.length > 0
 * @ensures Object.is(result,xs[0]) */
export function first(xs: readonly number[]): number { return at(0, ...xs); }
export function bad(xs: readonly number[]): number { return at(0, ...xs); }`;
  const report = await check(code);
  expect(report.verified).toEqual(['count', 'at', 'size', 'first']);
  expect(report.messages).toContain('Precondition failed calling at');
});

test('an argument spread can throw even if the callee always returns', async () => {
  const code =
    int +
    count +
    `
/** @ensures result === xs.length */
export function size(xs: readonly int[]): int { return count(...xs); }
/** @ensures result === xs.length */
export function caught(xs: readonly int[]): int {
  try { return count(...xs); } catch { return -1; }
}`;
  const path = join(dir, `case${++index}.ts`);
  writeFileSync(path, code);
  const report = await verify([path]);
  expect(report.mayThrow).toContain('size');
  expect(report.verified).not.toContain('caught');
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test('the range of every spread element matters', async () => {
  const report = await check(
    int +
      `
import type { uint8 } from '@verifyscript/core';
/** @ensures result === xs.length */
function bytes(...xs: uint8[]): int { return xs.length; }
export function bad(xs: readonly int[]): int { return bytes(...xs); }
export function good(xs: readonly uint8[]): int { return bytes(...xs); }`,
  );
  expect(report.verified, report.messages).toEqual(['bytes', 'good']);
  expect(report.messages).toContain('Precondition failed calling bytes');
});

test('a generic rest parameter is an array of its type parameter', async () => {
  expect(await check(int + 'export function probe<T>(...xs: T[]): int { return xs.length; }')).toEqual({
    verified: ['probe'],
    messages: '',
  });
});

test.each(['first(3n,4n)', 'first(...a,4n)', 'first(3n,...a)'])('a generic rest call %s', async (call) => {
  const code = (answer: number) => `/** @requires xs.length > 0
 * @ensures Object.is(result,xs[0]) */
function first<T>(...xs:T[]):T { return xs[0]!; }
/** @ensures result === ${answer}n */
export function probe():bigint { const a=[3n]; return ${call}; }`;
  expect(await check(code(3))).toEqual({ verified: ['first', 'probe'], messages: '' });
  expect((await check(code(4))).messages).toContain('Postcondition failed');
});

test('record rest parameters keep the fields and length of fresh objects and one named spread', async () => {
  const code = `interface Row { readonly id: bigint; readonly label: string }
  /** @requires xs.length > 0
   * @ensures result === xs[0].id */
  function first(...xs: Row[]): bigint { return xs[0]!.id; }
  /** @ensures result === 3n */
  export function literal(): bigint { return first({id:3n,label:'a'}, {id:4n,label:'b'}); }
  /** @requires rows.length > 0
   * @ensures result === rows[0].id */
  export function spread(rows:readonly Row[]): bigint { return first(...rows); }`;
  expect(await check(code)).toEqual({ verified: ['first', 'literal', 'spread'], messages: '' });
  const caught = code.replace('return first(...rows);', 'try { return first(...rows); } catch { return 0n; }');
  expect((await check(caught)).verified).not.toContain('spread');
  expect((await check(code.replace('result === 3n', 'result === 4n'))).verified).not.toContain('literal');
  expect((await check(code.replace('id:3n', 'get id(){return 3n;}'))).verified).not.toContain('literal');
});
