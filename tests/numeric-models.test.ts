import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-models-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
function check(source: string, numericMode: 'mixed' | 'safe-integer' = 'mixed') {
  const file = join(directory, 'case' + ++id + '.ts');
  writeFileSync(file, source);
  return verify([file], { numericMode });
}

test('parity implies exact division in both arms', async () => {
  const result = await check(
    `/**
 * @requires u >= 0 && u <= 4294967295
 * @ensures result >= -2147483648 && result <= 2147483647
 */
export function unpack(u: number): number { return u % 2 === 0 ? u / 2 : -(u + 1) / 2; }`,
    'safe-integer',
  );
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toEqual(['unpack']);
});
test('or preserves a signed mask', async () => {
  const result = await check(
    `/**
 * @requires usage >= 0 && usage <= 2147483647
 * @ensures (result & usage) === usage
 */
export function canvasUsage(usage: number): number { return usage | 0x10 | 0x01; }`,
    'safe-integer',
  );
  expect(result.diagnostics).toEqual([]);
});
test('floating conversion under a branch guard', async () => {
  const result = await check(`/**
 * @requires Number.isFinite(meters)
 * @ensures units !== 'imperial' || result === meters / 0.3048
 */
export const lengthInUnits = (meters: number, units: 'metric' | 'imperial') =>
  units === 'imperial' ? meters / 0.3048 : meters;`);
  expect(result.diagnostics).toEqual([]);
});
test('duration formatting', { timeout: 120_000 }, async () => {
  const result = await check(`/**
 * @requires Number.isFinite(seconds) && seconds >= 0
 * @ensures result.length > 0
 */
export function formatDuration(seconds: number): string {
  if (seconds < 1) return \`\${Math.round(seconds * 1000)}ms\`;
  return \`\${seconds.toFixed(seconds < 10 ? 1 : 0)}s\`;
}`);
  expect(result.diagnostics).toEqual([]);
});

test('safe division checks divisibility for other constants, zero and negative dividends', async () => {
  const result = await check(
    `/**
 * @requires n % 3 === 0
 * @ensures result * 3 === n
 */
export function third(n: number): number { return n / 3; }
/** @ensures result === 0 */
export function zero(): number { return -0 / 3; }
export function inexact(): number { return -5 / 3; }`,
    'safe-integer',
  );
  expect(result.verified).toEqual(['third', 'zero']);
  expect(result.diagnostics.map((x) => x.message)).toEqual([
    'Unsupported division: the quotient may not be an integer',
  ]);
});

test('the sign bit and high bits still affect mask equality', async () => {
  const result = await check(
    `/**
 * @requires usage === 2147483648
 * @ensures (result & usage) === usage
 */
export function sign(usage: number): number { return usage | 1; }
/**
 * @requires usage === 4294967297
 * @ensures usage === (result >>> 0)
 */
export function high(usage: number): number { return usage | 1; }`,
    'safe-integer',
  );
  expect(result.verified).toEqual([]);
  expect(result.diagnostics.map((x) => x.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test('strict equality on the repeated quotient still rejects NaN', async () => {
  const result = await check(`/**
 * @requires Number.isNaN(x)
 * @ensures flag || result === x / 0.3048
 */
export function nan(x:number,flag:boolean) { return flag ? x : x / 0.3048; }`);
  expect(result.diagnostics.map((x) => x.message)).toEqual(['Postcondition failed']);
});

test('toFixed checks the truncated precision and leaves text unspecified', async () => {
  const result = await check(`/** @ensures result.length > 0 */
export function plain(x:number){return x.toFixed();}
/** @ensures result.length > 0 */
export function large(x:number){return x.toFixed(100.9);}
/** @ensures result.length > 0 */
export function small(x:number){return x.toFixed(-0.9);}
export function high(x:number){return x.toFixed(101);}
export function low(x:number){return x.toFixed(-1);}
/** @ensures result === "0" */
export function arbitrary(x:number){return x.toFixed(2);}`);
  expect(result.verified).toEqual(['plain', 'large', 'small']);
  expect(result.diagnostics.map((x) => x.message)).toEqual([
    'toFixed precision out of range',
    'toFixed precision out of range',
    'Postcondition failed',
  ]);
});

test('toFixed on known binary64 values matches Node at rounding boundaries', async () => {
  const values = [1.25, -1.25, 1.2499999999999998, 1.2500000000000002, -0, -0.01, 2.5, NaN, Infinity, -Infinity];
  const cases = values.flatMap((value, i) =>
    [0, 1].map((digits) => {
      const source = Object.is(value, -0) ? '-0' : String(value);
      return `/** @ensures result === "${value.toFixed(digits)}" */
export function fixed${i}_${digits}(): string { return (${source}).toFixed(${digits}); }`;
    }),
  );
  const report = await check(
    cases.join('\n') +
      `
/** @ensures result === '1.2' */
export function wrong(): string { return (1.25).toFixed(1); }
export function invalid(): string { return (1.25).toFixed(101); }`,
  );
  expect(report.verified).toHaveLength(cases.length);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'toFixed precision out of range']);
});

test('toFixed prints one character for a digit including negative zero', () =>
  expectProofPair({
    source: `/** @requires Number.isInteger(x) && x >= 0 && x <= 9
 * @ensures target: result.length === 1 */
export function subject(x: number): string { return x.toFixed(0); }`,
    property: 'result.length === 1',
    replacement: 'result.length > 1',
    witness: { x: expect.any(String) },
  }));

test('toFixed crosses the digit boundary at 9.5', () =>
  expectProofPair({
    source: `/** @requires x === 9.5
 * @ensures target: result.length === 2 */
export function subject(x: number): string { return x.toFixed(0); }`,
    property: 'result.length === 2',
    replacement: 'result.length === 1',
    witness: { x: '9.5', $result: '"10"' },
  }));

test('toFixed of an input that equals a constant has the last digit of Node', () =>
  expectProofPair({
    source: `/**
 * @requires x === 1.25
 * @ensures target: result === '1.3'
 */
export function subject(x: number): string { return x.toFixed(1); }`,
    property: "result === '1.3'",
    replacement: "result === '1.2'",
    witness: { x: '1.25', $result: '"1.3"' },
  }));

test('formats of inputs restricted to constants match Node at rounding boundaries', async () => {
  const values = [1.2499999999999998, 1.25, 1.2500000000000002, -1.25, 0, -0, 1e21, 5e-324];
  const calls = ['toFixed', 'toExponential', 'toPrecision'] as const;
  const text = (value: number) => (Object.is(value, -0) ? '-0' : String(value));
  const claims = values.flatMap((value, i) =>
    calls.map((call) => {
      const [low, high] = call === 'toPrecision' ? [1, 2] : [0, 1];
      return { value, name: `${call}${i}`, call, low, high, texts: [value[call](low), value[call](high)] };
    }),
  );
  const source = (wrong: boolean) =>
    claims
      .map(
        ({ value, name, call, low, high, texts: [first, second] }) => `/** @requires Object.is(x, ${text(value)})
 * @ensures result === (short ? '${first}' : '${second}${wrong ? '0' : ''}') */
export function ${name}(x: number, short: boolean): string { return x.${call}(short ? ${low} : ${high}); }`,
      )
      .join('\n');
  const right = await check(source(false));
  expect(right.diagnostics).toEqual([]);
  expect(right.verified).toEqual(claims.map(({ name }) => name));
  const wrong = await check(source(true));
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics.map((d) => [d.message, d.counterexample?.short])).toEqual(
    claims.map(() => ['Postcondition failed', 'false']),
  );
});

test('formats find constants in guards, choices, contracts and other inputs', async () => {
  const result = await check(`/** @ensures x !== 1.25 || result === '1.3' */
export function claim(x: number): string { return x.toFixed(1); }
/** @ensures result === '' || result === '1.3' */
export function early(x: number): string { if (x !== 1.25) return ''; return x.toFixed(1); }
/** @ensures result === (n === 1 ? '1.00' : n === 2 ? '2.00' : '') */
export function cases(n: number): string {
  switch (n) { case 1: return n.toFixed(2); case 2: return n.toFixed(2); default: return ''; }
}
/** @ensures result === (first ? '1.3' : 'NaN') */
export function arms(first: boolean): string { const x = first ? 1.25 : NaN; return x.toFixed(1); }
/** @requires x === y && y === 1.25 && (digits === 0 || digits === 1.9)
 * @ensures result === (digits === 0 ? '1' : '1.3') */
export function chain(x: number, y: number, digits: number): string { return x.toFixed(digits); }
/** @requires s.length === 3
 * @ensures result === '3.0' */
export function integer(s: string): string { return s.length.toFixed(1); }
/** @ensures result === x.toFixed(1) */
export function consistent(x: number): string { return x === 1.25 ? x.toFixed(1) : x.toFixed(1); }`);
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toEqual(['claim', 'early', 'cases', 'arms', 'chain', 'integer', 'consistent']);
});

test('a constant says nothing about a format of another value', async () => {
  const result = await check(`/** @ensures result === '1.3' */
export function free(x: number): string { return x.toFixed(1); }
/** @requires x !== 1.25
 * @ensures result === '1.3' */
export function excluded(x: number): string { return x.toFixed(1); }
/** @requires x === 1.25
 * @ensures result === '1.3' */
export function changed(x: number): string { const y = x + 1; return y.toFixed(1); }
/** @requires x === 1.25 && (digits === 0 || digits === 1)
 * @ensures result === '1.3' */
export function digits(x: number, digits: number): string { return x.toFixed(digits); }
/** @requires x === 1.25 */
export function range(x: number, wide: boolean): string { return x.toFixed(wide ? 101 : 1); }`);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics.map((d) => [d.line, d.message])).toEqual([
    [1, 'Postcondition failed'],
    [4, 'Postcondition failed'],
    [7, 'Postcondition failed'],
    [10, 'Postcondition failed'],
    [13, 'toFixed precision out of range'],
  ]);
  expect(result.diagnostics.at(-1)!.counterexample).toMatchObject({ x: '1.25', wide: 'true' });
});

test('toExponential and toPrecision check the digits in the order of JavaScript', async () => {
  const result = await check(`/** @ensures result.length > 0 */
export function plain(x:number){return x.toExponential() + x.toPrecision();}
/** @ensures result.length > 0 */
export function widest(x:number){return x.toExponential(100.9) + x.toPrecision(100.9);}
/** @ensures result.length > 0 */
export function narrowest(x:number){return x.toExponential(-0.9) + x.toPrecision(1);}
/** @ensures result.length > 0 */
export function noDigits(x:number){return x.toExponential(NaN);}
/** @ensures Number.isFinite(x) || result === (x > 0 ? 'Infinity' : x < 0 ? '-Infinity' : 'NaN') */
export function notFinite(x:number, digits:number){return Number.isFinite(x) ? '' : x.toExponential(digits);}
/** @ensures Number.isFinite(x) || result === (x > 0 ? 'Infinity' : x < 0 ? '-Infinity' : 'NaN') */
export function notFinitePrecision(x:number, digits:number){return Number.isFinite(x) ? '' : x.toPrecision(digits);}
export function exponentialHigh(x:number){return x.toExponential(101);}
export function exponentialLow(x:number){return x.toExponential(-1);}
export function precisionHigh(x:number){return x.toPrecision(101);}
export function precisionLow(x:number){return x.toPrecision(0.9);}
export function precisionNaN(x:number){return x.toPrecision(NaN);}
export function constant(){return (1).toPrecision(0);}
export function fixed(digits:number){return NaN.toFixed(digits);}
/** @ensures result === '0' */
export function arbitrary(x:number){return x.toPrecision(2);}
/** @ensures result === '0e+0' */
export function arbitraryExponent(x:number){return x.toExponential(0);}`);
  expect(result.verified).toEqual(['plain', 'widest', 'narrowest', 'noDigits', 'notFinite', 'notFinitePrecision']);
  expect(result.diagnostics.map((x) => x.message)).toEqual([
    'toExponential precision out of range',
    'toExponential precision out of range',
    'toPrecision precision out of range',
    'toPrecision precision out of range',
    'toPrecision precision out of range',
    'toPrecision precision out of range',
    'toFixed precision out of range',
    'Postcondition failed',
    'Postcondition failed',
  ]);
  const optional = await check(`export function f(x?: number){return x?.toPrecision(2);}
export function g(x: number){return x.toExponential(1, 2);}
export function h(x: number, digits: string){return x.toPrecision(digits as never);}`);
  expect(optional.verified).toEqual([]);
});

test('toExponential and toPrecision on constants match Node', async () => {
  let state = 7;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const values = [
    0,
    -0,
    0.001,
    0.01,
    -0.0099995,
    1.25,
    -1.25,
    2.5,
    0.5,
    99999,
    100000,
    123456,
    1e21,
    1e-7,
    5e-324,
    Number.MAX_VALUE,
    NaN,
    Infinity,
    -Infinity,
    ...Array.from({ length: 12 }, () => (random() - 0.5) * 10 ** Math.floor(random() * 40 - 20)),
  ];
  const calls = [
    'toExponential()',
    'toExponential(1)',
    'toExponential(20)',
    'toPrecision()',
    'toPrecision(1)',
    'toPrecision(4)',
  ];
  const source = (value: number) => (Object.is(value, -0) ? '-0' : value.toExponential());
  const text = (value: number, call: string) => {
    const [, method, digits] = /(\w+)\((\d*)\)/.exec(call)!;
    return value[method as 'toPrecision'](digits ? Number(digits) : undefined);
  };
  const cases = values.flatMap((value, i) =>
    calls.map(
      (call, j) => `/** @ensures result === "${text(value, call)}" */
export function exact${i}_${j}(): string { return (${source(value)}).${call}; }`,
    ),
  );
  const report = await check(`${cases.join('\n')}
/** @ensures result === '1.0e+4' */
export function wrong(): string { return (100000).toExponential(1); }
/** @ensures result === '1.3' */
export function wrongTie(): string { return (1.45).toPrecision(2); }`);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
  expect(report.verified).toHaveLength(cases.length);
});

test('the text of a parsed number is known for constants and never empty', async () => {
  const format = (value: number) =>
    value !== 0 && (Math.abs(value) < 0.01 || Math.abs(value) >= 100000)
      ? value.toExponential(1)
      : Number(value.toPrecision(4)).toString();
  const values = [0, -0, 0.001, 0.01, 0.012345, 1.5, -42.4242, 99999, 100000, -1e21, NaN, Infinity, -Infinity];
  const cases = values.map(
    (value, i) => `/** @ensures result === "${format(value)}" */
export function graph${i}(): string {
  const value: number = ${Object.is(value, -0) ? '-0' : value};
  if (value !== 0 && (Math.abs(value) < 0.01 || Math.abs(value) >= 100000)) return value.toExponential(1);
  return Number(value.toPrecision(4)).toString();
}`,
  );
  const result = await check(`/** @ensures result.length > 0 */
export function formatGraphValue(value: number): string {
  if (value !== 0 && (Math.abs(value) < 0.01 || Math.abs(value) >= 100000)) return value.toExponential(1);
  return Number(value.toPrecision(4)).toString();
}
/** @ensures result.length > 0 */
export function any(s: string): string { return String(Number(s)); }
/** @ensures result.length > 1 */
export function named(s: string): string { const n = Number(s); return 'n' + n; }
${cases.join('\n')}
/** @ensures result === '0.0123' */
export function wrong(): string { return Number((0.012345).toPrecision(4)).toString(); }
/** @ensures result !== '-0' && result !== '1e21' */
export function unknownText(s: string): string { return Number(s).toString(); }
/** @ensures result === '${Number('0.1234567890123456789012')}' */
export function manyDigits(): string { return Number('0.1234567890123456789012').toString(); }
export function plain(x: number): string { return x.toString(); }
export function fraction(): string { return String(0.5); }`);
  expect(result.verified).toEqual([
    'formatGraphValue',
    'any',
    'named',
    ...cases.map((_, i) => `graph${i}`),
    'plain',
    'fraction',
  ]);
  expect(result.diagnostics.map((d) => d.message)).toEqual([
    'Postcondition failed',
    // JavaScript gives neither text, but the solver does not find that out.
    expect.stringMatching(/^Inconclusive/),
    'Postcondition failed',
  ]);
});

test('node-prewarm selects the seconds format before the rounded minute boundary', { timeout: 120_000 }, async () => {
  const source = `/**
 * @requires Number.isFinite(seconds) && seconds >= 0 && seconds <= 2147483.647
 * @ensures seconds >= 1 || result.endsWith('ms')
 * @ensures seconds < 1 || Math.round(seconds) >= 60 || result === seconds.toFixed(seconds < 10 ? 1 : 0) + 's'
 * @ensures result.endsWith('s') || result.endsWith('m')
 */
export function formatDuration(seconds: number): string {
  if (seconds < 1) {
    return \`\${Math.round(seconds * 1000)}ms\`;
  }
  const rounded = Math.round(seconds);
  if (rounded < 60) {
    return \`\${seconds.toFixed(seconds < 10 ? 1 : 0)}s\`;
  }

  const minutes = Math.floor(rounded / 60).toFixed(0);
  const remainingSeconds = Math.round(seconds) % 60;
  return remainingSeconds > 0 ? \`\${minutes}m \${remainingSeconds.toFixed(0)}s\` : \`\${minutes}m\`;
}`;
  expect(await check(source)).toMatchObject({ verified: ['formatDuration'], diagnostics: [] });
});
