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
  expect((await check(code(right))).verified).toContain('probe');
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

test.each([
  [
    'a spread argument',
    `${count}export function probe(ys: readonly int[]): int { return count(...ys); }`,
    'A spread argument is unsupported in a call of a function with a rest parameter. Pass each value',
  ],
  [
    'a rest parameter of a method',
    'export class C {\n  n: int = 0;\n  /** @ensures result === xs.length */\n  m(...xs: int[]): int { return xs.length; }\n}',
    'Rest parameters are unsupported in a method',
  ],
  [
    'a rest parameter of a type parameter',
    'export function probe<T>(...xs: T[]): int { return xs.length; }',
    'A rest parameter must be an array of scalars, as in ...xs: number[]',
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
  [
    'a rest parameter in the type of a function parameter',
    '/** @pure g */\nexport function probe(g: (...xs: int[]) => int): int { return g(1); }',
    'Only simple required parameters are supported',
  ],
])('refuses %s', async (_, code, message) => {
  const { verified, messages } = await check(int + code + '\n');
  expect(verified).not.toContain('probe');
  expect(verified).not.toContain('C.m');
  expect(messages).toContain(message);
});
