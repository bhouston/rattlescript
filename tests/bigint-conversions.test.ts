import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithTests, type Options } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test.each(['mixed', 'safe-integer', 'float64'] as const)(
  'Number of a boolean returns 1 or positive zero in %s mode',
  async (numericMode) => {
    const property = numericMode === 'safe-integer' ? 'result === (on ? 1 : 0)' : 'Object.is(result, on ? 1 : 0)';
    await expectProofPair(
      {
        source: `/** @ensures target: ${property} */
export const subject = (on: boolean): number => Number(on);`,
        property,
        replacement: 'result === 1',
        witness: { on: 'false' },
      },
      (paths) => verify(paths, { numericMode }),
    );
  },
);

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-bigint-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function file(source: string, ext = 'js') {
  const path = join(dir, `bigint${++id}.${ext}`);
  writeFileSync(path, source);
  return path;
}
const check = (source: string, options: Options = {}, ext?: string) => verify([file(source, ext)], options);
/** A function of `x` that returns `body` under `clauses`. */
const fn = (name: string, type: string, clauses: string[], body: string) => `/**
 * @param {${type}} x
${clauses.map((clause) => ` * @${clause}\n`).join('')} */
export function ${name}(x) { ${body} }\n`;
const messages = async (type: string, clauses: string[], body: string, options?: Options) =>
  (await check(fn('f', type, clauses, body), options)).diagnostics.map((d) => d.message);

const unsafe = 'Number(x) of a bigint requires a safe integer';
const fraction = 'BigInt(x) throws a RangeError unless x is an integer';
const count = 'A bigint shift count or power of two exponent must be from 0n to 1024n';

let seed = 543;
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
}
// An integer token must be exact in binary64, so large values have an exponent.
const show = (x: number) =>
  Object.is(x, -0) ? '-0' : Number.isInteger(x) && !Number.isSafeInteger(x) ? x.toExponential() : String(x);

const bigints = [
  0n,
  -0n,
  ...[1n, 2n, 3n, 65535n, 65536n].flatMap((x) => [x, -x]),
  ...[53n, 64n, 1024n].flatMap((n) => [-1n, 0n, 1n].flatMap((d) => [2n ** n + d, -(2n ** n) + d])),
  ...Array.from(
    { length: 12 },
    () => BigInt(Math.trunc((random() - 0.5) * 2 ** 53)) * 3n ** BigInt(Math.floor(random() * 40)),
  ),
];
test('shifts match Node, and a neighbouring result fails', async () => {
  const right: string[] = [];
  const wrong: string[] = [];
  bigints.forEach((x, i) => {
    const all: [string, bigint][] = [0n, 1n, 2n, 16n, 53n, 64n, 1024n].flatMap((n) => [
      [`x << ${n}n`, x << n],
      [`x >> ${n}n`, x >> n],
    ]);
    const clauses = [`requires x === ${x}n`, 'ensures result'];
    right.push(fn('r' + i, 'bigint', clauses, `return ${all.map(([e, v]) => `(${e}) === ${v}n`).join(' && ')};`));
    const [e, v] = all[i % all.length]!;
    // The truncated quotient of a negative value, or else the next integer.
    const n = e.split(' ').at(-1)!;
    const truncated = x / 2n ** BigInt(n.slice(0, -1));
    const other = e.includes('>>') && truncated !== v ? truncated : v + 1n;
    wrong.push(fn('w' + i, 'bigint', clauses, `return (${e}) === ${other}n;`));
  });
  const report = await check(right.join(''));
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(bigints.length);
  expect((await check(wrong.join(''))).verified).toEqual([]);
}, 120_000);

const safe = (x: bigint) => Number.isSafeInteger(Number(x));
test('Number(x) matches Node for a safe integer and is rejected for every other', async () => {
  const source = bigints.map((x, i) =>
    fn(
      'n' + i,
      'bigint',
      [`requires x === ${x}n`, `ensures Object.is(result, ${show(Number(x))})`],
      'return Number(x);',
    ),
  );
  const { verified, diagnostics } = await check(source.join(''));
  expect(verified).toEqual(bigints.flatMap((x, i) => (safe(x) ? ['n' + i] : [])));
  expect(diagnostics.map((d) => d.message)).toEqual(expect.arrayContaining([unsafe]));
  const wrong = bigints
    .filter(safe)
    .map((x, i) =>
      fn(
        'w' + i,
        'bigint',
        [`requires x === ${x}n`, `ensures Object.is(result, ${x === 0n ? '-0' : Number(-x)})`],
        'return Number(x);',
      ),
    );
  expect((await check(wrong.join(''))).verified).toEqual([]);
}, 120_000);

const numbers = [
  ...[0, 1, 2 ** 53 - 1, 2 ** 53, 2 ** 53 + 2, 2 ** 64, 1e300, Number.MAX_VALUE].flatMap((x) => [x, -x]),
  NaN,
  Infinity,
  -Infinity,
  0.5,
  -0.5,
  1.5,
  5e-324,
  2 ** 52 - 0.5,
  ...Array.from({ length: 12 }, () => Math.trunc((random() - 0.5) * 2 ** (1 + Math.floor(random() * 200)))),
];
function convert(x: number) {
  try {
    return BigInt(x);
  } catch {
    return undefined;
  }
}
test.each(['mixed', 'float64'] as const)(
  'BigInt(x) matches Node in %s mode, and fails where Node throws',
  async (numericMode) => {
    const source = (off: bigint) =>
      numbers
        .map((x, i) =>
          fn(
            'b' + i,
            'number',
            [`requires Object.is(x, ${show(x)})`, `ensures result === ${(convert(x) ?? 0n) + off}n`],
            'return BigInt(x);',
          ),
        )
        .join('');
    const { verified, diagnostics } = await check(source(0n), { numericMode });
    expect(verified).toEqual(numbers.flatMap((x, i) => (convert(x) === undefined ? [] : ['b' + i])));
    expect(new Set(diagnostics.map((d) => d.message))).toEqual(new Set([fraction]));
    expect((await check(source(1n), { numericMode })).verified).toEqual([]);
  },
  120_000,
);

test.each<[string, string[], string, string[]]>([
  // Shifts round down, and division rounds toward zero.
  ['bigint', ['requires 0n <= x', 'ensures result === x / 65536n'], 'return x >> 16n;', []],
  ['bigint', ['ensures result === x / 65536n'], 'return x >> 16n;', ['Postcondition failed']],
  ['bigint', ['ensures result * 8n <= x && x < (result + 1n) * 8n'], 'return x >> 3n;', []],
  ['bigint', ['ensures result === x * 65536n'], 'return x << 16n;', []],
  ['bigint', ['ensures result === x'], 'let y = x; y <<= 16n; y >>= 16n; return y;', []],
  ['bigint', ['ensures result === x'], 'let y = x; y >>= 16n; y <<= 16n; return y;', ['Postcondition failed']],
  ['bigint', ['requires 0n <= x && x <= 10n', 'ensures 0 <= result && result <= 10'], 'return Number(x);', []],
  ['bigint', ['requires 0n <= x', 'ensures result >= 0'], 'return Number(x);', [unsafe]],
  ['bigint', ['requires x < 9n && x > -9n', 'ensures !Object.is(result, -0)'], 'return Number(-x * 0n);', []],
  ['int', ['requires x < 9', 'ensures Number(result) === x + 1'], 'return BigInt(x) + 1n;', []],
  ['int', ['ensures Object.is(Number(result), x)'], 'return BigInt(x);', ['Postcondition failed']],
  ['number', ['requires Number.isSafeInteger(x)', 'ensures result === x'], 'return Number(BigInt(x));', []],
  ['number', ['requires Number.isInteger(x) && x >= 0', 'ensures result >= 0n'], 'return BigInt(x);', []],
  ['number', ['ensures true'], 'return Number.isInteger(x) ? BigInt(x) : 0n;', []],
  ['number', ['requires BigInt(x) > 0n', 'ensures x > 0'], 'return x;', [fraction]],
  // A failing call is an error in a `try` too, and what the block did before a call can reach the `catch`.
  ['number', ['ensures true'], 'try { return BigInt(x); } catch { return 0n; }', [fraction]],
  [
    'int',
    ['ensures result === 1'],
    'let r = 0; try { const y = BigInt(x); r = 1; } catch { } return r;',
    ['Postcondition failed'],
  ],
  [
    'bigint',
    ['ensures result === 1n'],
    'let r = 0n; try { r = x << 9n; r = 1n; } catch { } return r;',
    ['Postcondition failed'],
  ],
])('%s with %j: %s', async (type, clauses, body, expected) => {
  expect(await messages(type, clauses, body)).toEqual(expected);
});

test.each([
  ['bigint', 'x << x', count],
  ['bigint', 'x >> -1n', count],
  ['bigint', 'x << 1025n', count],
  ['bigint', 'x >>> 1n', 'TS2365'],
  ['bigint', 'x >> 1', 'TS2365'],
  ['number', 'x >> 1n', 'TS2365'],
  ['bigint', 'x & 5n', 'A bigint supports & with a low-bit mask, and << and >> with a count from 0n to 1024n'],
  ['string | null', 'Number(x)', 'Number(string|null) is unsupported. Compare the value with null or undefined first'],
  ['string | null', 'BigInt(x)', 'TS2345'],
  ['boolean | null', 'Number(x)', 'Compare the value with null or undefined first'],
  ['boolean', 'BigInt(x)', 'BigInt(boolean) is unsupported. Write x ? 1n : 0n'],
  ['bigint | null', 'Number(x)', 'Number(bigint|null) is unsupported. Compare the value with null or undefined first'],
  ['number', 'Number()', 'Expected Number(x) with one argument'],
])('rejects %s: %s', async (type, body, expected) => {
  expect((await messages(type, ['ensures true'], `return ${body};`))[0]).toContain(expected);
});

test.each([
  ['BigInt', 'number', 'bigint', 'result === 3n'],
  ['Number', 'bigint', 'number', 'result === 3'],
])('takes only the built-in %s for the conversion', async (name, type, result, claim) => {
  const code = `/** @ensures ${claim}\n * @requires x === 3${type === 'bigint' ? 'n' : ''} */
export function f(x: ${type}): ${result} { return ${name}(x); }\n`;
  expect((await check(code, {}, 'ts')).verified).toEqual(['f']);
  for (const own of [
    `function ${name}(y: any): any { return 7; }\n`,
    `const ${name}: any = (y: any) => 7;\n`,
    `${name} = ((y: any) => 7) as any;\n`,
  ])
    expect((await check(own + code, {}, 'ts')).verified, own).not.toContain('f');
  // In isolated mode the rest of the module is unchecked, so a write of the global counts as well.
  const plain = fn(
    'f',
    type,
    [`requires x === 3${type === 'bigint' ? 'n' : ''}`, `ensures ${claim}`],
    `return ${name}(x);`,
  );
  expect((await check(plain, { isolated: true })).verified).toEqual(['f']);
  for (const own of [`globalThis.${name} = () => 7;\n`, `function ${name}() { return 7; }\n`])
    await expect(
      check(own + plain, { isolated: true }).then(({ verified }) => verified),
      own,
    ).resolves.toEqual([]);
});

test('works in loops, callbacks and arrows', async () => {
  const source = `/** @ensures result === (ip >= 0xffff00000000n && ip <= 0xffffffffffffn) */
export const isIPv4MappedIPv6 = (ip: bigint): boolean => ip >> 32n === 0xffffn;
const bits = 4n;
/** @ensures result === x * 16n */
export function named(x: bigint): bigint { return x << bits; }
/** @requires n >= 0 && n < 100
 * @ensures result === BigInt(n) * 2n */
export function twice(n: number): bigint {
  let s = 0n;
  /** @invariant 0 <= i && i <= n && s === BigInt(i) << 1n
   * @decreases n - i */
  for (let i = 0; i < n; i++) s += 2n;
  return s;
}
/** @requires forall(0, xs.length, (i) => xs[i] >= 0n && xs[i] < 100n)
 * @ensures !result || forall(0, xs.length, (i) => Number(xs[i]) < 50) */
export function small(xs: readonly bigint[]): boolean { return xs.every((x) => Number(x) < 50); }
`;
  const report = await check(source, { numericMode: 'safe-integer' }, 'ts');
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['isIPv4MappedIPv6', 'named', 'twice', 'small']);
}, 60_000);

test('a checked export repeats the conversions of its contract', async () => {
  const path = file(
    `export function f(x: number): bigint
  requires Number.isSafeInteger(x) && Number(BigInt(x) >> 1n) === -1;
  ensures result === BigInt(x) << 2n;
{ return BigInt(x) << 2n; }
`,
    'vts',
  );
  const { diagnostics, outputs } = await compile([path], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const code = outputs[0]!.javascript;
  expect(code).toContain('globalThis.Number((globalThis.BigInt(x) >> 1n))');
  const { f } = (await import('data:text/javascript,' + encodeURIComponent(code))) as { f: (x: number) => bigint };
  expect([f(-1), f(-2)]).toEqual([-4n, -8n]);
  for (const x of [-0, 1, -3, -1.5, NaN]) expect(() => f(x), String(x)).toThrow('precondition failed');
});

test('a generated test repeats the conversions of a failed postcondition', async () => {
  const path = file(fn('f', 'int', ['requires x === 3', 'ensures Number(result >> 1n) === x'], 'return BigInt(x);'));
  const { tests } = await verifyWithTests([path], join(dir, 'generated.test.mjs'));
  expect(tests).toContain('assert.ok((Number((result >> 1n)) === 3));');
});

test('low bigint masks give a Euclidean residue', async () => {
  expect(await messages('bigint', ['ensures result >= 0n && result <= 255n'], 'return x & 0xffn;')).toEqual([]);
  expect(await messages('bigint', ['requires x === -2n', 'ensures result === 254n'], 'return x & 0xffn;')).toEqual([]);
  expect(await messages('bigint', ['ensures result === 0n'], 'return x & 0n;')).toEqual([]);
  expect(await messages('bigint', ['ensures result < 255n'], 'return x & 0xffn;')).toEqual(['Postcondition failed']);
});

const notInteger = 'BigInt(x) throws a SyntaxError unless the text x is an integer';
test.each([
  [["requires x === '12'", 'ensures result === 12n'], []],
  [["requires x === '12'", 'ensures result === 13n'], ['Postcondition failed']],
  [
    [
      "requires x === ' 0x1F ' || x === '' || x === '-7'",
      "ensures result === (x === '' ? 0n : x === '-7' ? -7n : 31n)",
    ],
    [],
  ],
  [['requires /^[0-9]+$/.test(x)', 'ensures result >= 0n'], []],
  [['requires /^-[0-9]{1,3}$/.test(x)', 'ensures -999n <= result && result <= 0n'], []],
  [['requires /^-[0-9]{1,3}$/.test(x)', 'ensures result < 0n'], ['Postcondition failed']],
  [['ensures true'], [notInteger]],
  [["requires x === '1.0' || x === '+0x1' || x === '-0b1'", 'ensures true'], [notInteger]],
  [["requires x === '12n'", 'ensures true'], [notInteger]],
  [["requires x === '1_0'", 'ensures true'], [notInteger]],
])('BigInt of a string with %j: %j', async (clauses, expected) => {
  for (const isolated of [false, true])
    expect(await messages('string', clauses, 'return BigInt(x);', { isolated })).toEqual(expected);
});

test('BigInt accepts the same texts as Node', async () => {
  const texts = [
    '0',
    '-0',
    '+5',
    ' 7\n',
    '\u00a0',
    '',
    '0X1f',
    '0b101',
    '0O17',
    '-0x1',
    '0x',
    '1e3',
    '--1',
    '1 2',
    '०',
  ];
  const valueOf = (text: string) => {
    try {
      return BigInt(text);
    } catch {
      return undefined;
    }
  };
  const source = texts.map((text, i) => {
    const value = valueOf(text) ?? 0n;
    return `/** @ensures result === ${value}n */
export function right${i}(): bigint { return BigInt(${JSON.stringify(text)}); }
/** @requires x === ${JSON.stringify(text)}
 * @ensures result === ${value + 1n}n */
export function wrong${i}(x: string): bigint { return BigInt(x); }`;
  });
  const { verified } = await check(source.join('\n'), {}, 'ts');
  expect(verified).toEqual(texts.flatMap((text, i) => (valueOf(text) === undefined ? [] : [`right${i}`])));
});

test('a value beyond the safe integers keeps its digits', async () => {
  const digits = '123456789012345678901234567890';
  const claim = (value: string) =>
    messages('string', [`requires x === '${digits}'`, `ensures result === ${value}n`], 'return BigInt(x);');
  expect(await claim(digits)).toEqual([]);
  expect(await claim(digits.replace(/0$/, '1'))).toEqual(['Postcondition failed']);
});

test('variable shifts use all the bits of a bounded count', async () => {
  await expectProofPair({
    source: `/** @requires value >= 0n && value <= 255n && Number.isInteger(count) && count >= 0 && count <= 63
 * @ensures target: result >= 0n */
export function subject(value: bigint, count: number): bigint { return value << BigInt(count); }`,
    property: 'result >= 0n',
    replacement: 'value !== 1n || count !== 63 || result < 9223372036854775808n',
    witness: { value: '1', count: '63' },
  });
  await expectProofPair({
    source: `/** @requires n >= 0n && n <= 64n
 * @ensures target: result >= 1n */
export const subject = (n: bigint): bigint => 2n ** n;`,
    property: 'result >= 1n',
    replacement: 'result > 1n',
    witness: { n: '0' },
  });
  expect(
    await messages('bigint', ['requires x === 1024n', 'ensures result === -2n'], 'return -((1n << 1024n) + 1n) >> x;'),
  ).toEqual([]);
  expect(await messages('bigint', ['ensures true'], 'return 2n ** x;')).toEqual([count]);
});
