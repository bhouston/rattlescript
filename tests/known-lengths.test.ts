import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { contexts } from '../packages/ir/src/engine.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-known-lengths-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));

/** An eighth of the usual limit. */
const queryResourceLimit = 1_000_000;

const sum = (factors: number[], array = 'd') => factors.map((k, i) => `${k} * ${array}[${i}]`).join(' + ');
const [first, second] = [
  [3, 7, 6, 1, 8, 9, 4, 5, 2],
  [5, 4, 3, 2, 7, 6, 5, 4, 3],
];
/** What the loop has added after i digits from the end: each second one twice, less 9 from 10 on. */
const luhn = (i: string) =>
  Array.from({ length: 14 }, (_, k) => {
    const value = k % 2 ? `2 * d[${k}] - (d[${k}] > 4 ? 9 : 0)` : `d[${k}]`;
    return `(${i} > ${13 - k} ? ${value} : 0)`;
  }).join(' + ');

// These are the checksums of an identity card, a phone and a tax number. A change of the names in a query decided
// whether their proofs ended within 8 million steps.
const cases: [name: string, source: string, wrong: [from: string, to: string]][] = [
  [
    'two remainders where the second uses the first',
    `/** @requires d.length === 11 && d.every((x) => 0 <= x && x <= 9)
 * @ensures implies(result, (${sum(first)} + d[9]) % 11 === 0)
 * @ensures implies(result, (${sum(second)} + 2 * d[9] + d[10]) % 11 === 0) */
export function check(d: readonly int[]): boolean {
  const k1 = (11 - ((${sum(first)}) % 11)) % 11;
  const k2 = (11 - ((${sum(second)} + 2 * k1) % 11)) % 11;
  return k1 === d[9] && k2 === d[10];
}`,
    ['2 * d[9] + d[10]) % 11 === 0', '3 * d[9] + d[10]) % 11 === 0'],
  ],
  [
    'a sum in a loop from the last digit',
    `/** @requires d.length === 15 && d.every((x) => 0 <= x && x <= 9)
 * @ensures result === (d[14] === (10 - ((${luhn('14')}) % 10)) % 10) */
export function check(d: readonly int[]): boolean {
  let sum = 0;
  let mul = 2;
  /** @invariant 0 <= i && i <= 14
   * @invariant mul === (i % 2 === 0 ? 2 : 1)
   * @invariant sum === ${luhn('i')} */
  for (let i = 0; i < 14; i++) {
    const product = d[14 - i - 1] * mul;
    if (product >= 10) sum += (product % 10) + 1;
    else sum += product;
    if (mul === 1) mul += 1;
    else mul -= 1;
  }
  return (10 - (sum % 10)) % 10 === d[14];
}`,
    ['sum += (product % 10) + 1', 'sum += (product % 10) + 2'],
  ],
];

test.each(cases)(
  'the digits of an array of a known length: %s',
  async (_, source, [from, to]) => {
    expect(source).toContain(from);
    const file = join(directory, 'check.ts');
    const run = async (text: string) => {
      writeFileSync(file, `import type { int } from '@verifyscript/core';\n${text}`);
      return verify([file], { queryResourceLimit });
    };
    const right = await run(source);
    expect(right.diagnostics).toEqual([]);
    expect(right.verified).toEqual(['check']);
    const wrong = await run(source.replace(from, to));
    expect(wrong.verified).toEqual([]);
    expect(wrong.diagnostics[0]?.message).toMatch(/Postcondition failed|Loop invariant not preserved/);
  },
  120_000,
);

// A tax number. The proof that the length of the note is a safe integer takes long strings out, so an input that returns
// has to be found.
test('an input with digits that pass each step of a checksum is found in few steps', async () => {
  const chain = Array.from({ length: 10 }).reduce<string>((value, _, i) => `step(${value}, d[${i}])`, '10');
  const source = `import type { int } from '@verifyscript/core';
/** @spec */
export function step(value: int, digit: int): int {
  return 0 <= value && value <= 10 && 0 <= digit && digit <= 9
    ? ((value + digit) % 10 === 0 ? 10 : (value + digit) % 10) * 2 % 11 : 0;
}
/** @trusted
 * @requires text.length <= 20
 * @ensures result.length === text.length && result.every((x) => 0 <= x && x <= 9)
 * @ensures forall(0, result.length, (i) => result[i] === text.charCodeAt(i) - 48) */
export function digitsOf(text: string): readonly int[] {
  return [...text].map(Number);
}
/** @trusted
 * @requires d.length === 11
 * @ensures result === ((d[10] + ${chain}) % 10 === 1) */
export function passes(d: readonly int[]): boolean {
  return d.length > 0;
}
/** @requires text.length === 11
 * @ensures implies(result, 48 <= text.charCodeAt(10) && text.charCodeAt(10) <= 57) */
export function check(text: string, note: string): boolean {
  const digits = digitsOf(text);
  return note.length + 10 > 10 && passes(digits);
}`;
  const file = join(directory, 'tax.ts');
  writeFileSync(file, source);
  const right = await verify([file], { queryResourceLimit });
  expect(right.diagnostics).toEqual([]);
  expect(right.verified).toContain('check');
  writeFileSync(file, source.replace('<= 57)', '<= 56)'));
  const wrong = await verify([file], { queryResourceLimit });
  expect(wrong.verified).not.toContain('check');
  expect(wrong.diagnostics).toHaveLength(1);
}, 120_000);

const checksum = (requires = '/^[0-9]{4}$/.test(str)', weight = '4 - i') => `/**
 * @requires ${requires}
 * @ensures result === (4 * (str.charCodeAt(0) - 48) + 3 * (str.charCodeAt(1) - 48) + 2 * (str.charCodeAt(2) - 48) + (str.charCodeAt(3) - 48)) % 11
 */
export function checksum(str: string): number {
  let sum = 0;
  /**
   * @invariant 0 <= i && i <= 4 && 0 <= sum && sum <= 36 * i
   * @invariant sum === (i > 0 ? 4 * (str.charCodeAt(0) - 48) : 0) + (i > 1 ? 3 * (str.charCodeAt(1) - 48) : 0) + (i > 2 ? 2 * (str.charCodeAt(2) - 48) : 0) + (i > 3 ? str.charCodeAt(3) - 48 : 0)
   */
  for (let i = 0; i < 4; i++) sum += (${weight}) * (str.charCodeAt(i) - 48);
  return sum % 11;
}`;
const scaled = (requires: string, most: number) => `/** @numeric int
 * @requires ${requires} && 0 <= i && i < str.length && i <= 9
 * @ensures result <= ${most} * i */
export function scaled(str: string, other: string, i: number): number { return i * str.charCodeAt(i); }`;

test('a weighted sum of the digits of a text', async () => {
  const file = join(directory, 'checksum.ts');
  const run = async (source: string) => {
    writeFileSync(file, source);
    return (await verify([file])).verified;
  };
  expect(await run(checksum())).toEqual(['checksum']);
  // Another weight, and a text with other characters than digits.
  expect(await run(checksum(undefined, '3 - i'))).toEqual([]);
  expect(await run(checksum('/^[0-9A-F]{4}$/.test(str)'))).toEqual([]);
});

// The largest code unit holds only for a text that passes a test of all of it.
test.each([
  ['/^[0-9A-F]+$/.test(str)', 70, 69],
  ['/^[a-f]+$/i.test(str)', 102, 101],
  ['/^[0-9]+$/.test(str)', 57, 56],
  ['!/^[0-9]+$/.test(str)', 65535, 57],
  ['/[0-9]$/.test(str)', 65535, 57],
  ['/^[0-9]+$/.test(other)', 65535, 57],
])('the code units of a text with %s', async (requires, most, fewer) => {
  const file = join(directory, 'units.ts');
  writeFileSync(file, scaled(requires, most));
  expect((await verify([file])).verified).toEqual(['scaled']);
  writeFileSync(file, scaled(requires, fewer));
  expect((await verify([file])).verified).toEqual([]);
});

// A term that no formula uses changes the order in which Z3 searches, and can lose another proof.
test('a free code unit is made only for a function that multiplies two unknown values', async () => {
  const file = join(directory, 'unit-terms.ts');
  const names: unknown[] = [];
  const create = contexts.create.bind(contexts);
  using _create = vi.spyOn(contexts, 'create').mockImplementation(async () => {
    const ctx = await create();
    const declare = ctx.Function.declare.bind(ctx.Function);
    vi.spyOn(ctx.Function, 'declare').mockImplementation((name, ...sorts) => {
      names.push(name);
      return declare(name, ...sorts);
    });
    return ctx;
  });
  const units = async (source: string) => {
    names.length = 0;
    writeFileSync(file, source);
    const { verified } = await verify([file]);
    return [verified, names.includes('#unit')];
  };
  const digits = '/^[0-9]+$/.test(str)';
  expect(await units(scaled(digits, 57))).toEqual([['scaled'], true]);
  expect(await units(scaled(digits, 57).replace('return i *', 'return 1 *').replace('57 * i', '57'))).toEqual([
    ['scaled'],
    false,
  ]);
});
