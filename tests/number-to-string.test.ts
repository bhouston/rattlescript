import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithTests } from '../packages/core/src/verify.js';

// String(n), template literals and string + number for safe integers and
// bigints. Each case would pass if a detail of ToString were wrong: the sign
// of negatives, -0, the absence of a bigint suffix, or the safe-integer limit.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-int-string-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(text: string, ext = 'ts') {
  const file = join(dir, 'input' + ++id + '.' + ext);
  writeFileSync(file, text);
  return file;
}
const prelude =
  "import { ensures, requires } from '@verifyscript/core';\nimport type { int } from '@verifyscript/core';\n";
async function check(body: string, numericMode?: 'safe-integer' | 'float64' | 'mixed') {
  const report = await verify([fixture(prelude + body)], { ...(numericMode && { numericMode }) });
  return {
    verified: report.verified,
    messages: report.diagnostics.map((d) => d.message),
    counterexamples: report.diagnostics.map((d) => d.counterexample),
  };
}

// Small deterministic generator of integers across magnitudes.
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    const digits = 1 + (state % 16);
    const magnitude = Math.floor((state / 2147483648) * 10 ** digits);
    return (state & 1 ? -1 : 1) * Math.min(magnitude, Number.MAX_SAFE_INTEGER);
  };
}

test('the model agrees with Node on boundary and random integers and bigints', async () => {
  const next = random(11);
  const ints = [
    0,
    -0,
    1,
    -1,
    9,
    10,
    -10,
    99,
    100,
    2 ** 31,
    -(2 ** 31),
    Number.MAX_SAFE_INTEGER,
    -Number.MAX_SAFE_INTEGER,
  ];
  for (let i = 0; i < 20; i++) ints.push(next());
  const bigints = [0n, -1n, 10n, 2n ** 53n, -(2n ** 70n), 12345678901234567890123n];
  const lines: string[] = [];
  const names: string[] = [];
  const add = (param: string, value: string, shown: string) => {
    const name = 'c' + names.length;
    names.push(name);
    // Bind the input through a precondition so the solver must evaluate it.
    lines.push(`export function ${name}(n: ${param}, s: string): boolean {
      requires(n === ${value} && s === 'x');
      ensures((r: boolean) => r);
      return String(n) === ${JSON.stringify(shown)} && \`<\${n}>\` === ${JSON.stringify(`<${shown}>`)} &&
        s + n === ${JSON.stringify('x' + shown)} && n + s === ${JSON.stringify(shown + 'x')};
    }`);
  };
  for (const n of ints) add('int', Object.is(n, -0) ? '-0' : String(n), String(n));
  for (const n of bigints) add('bigint', `${n}n`, String(n));
  const report = await verify([fixture(prelude + lines.join('\n'))]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(names.toSorted());
}, 120_000);

test('negative and zero integers print as in JavaScript', async () => {
  const proved = await check(`
    export function sign(n: int): string {
      requires(n < 0);
      ensures((r: string) => r.startsWith('-') && r.length >= 2 && r[1] !== '0');
      return String(n);
    }
    export function zero(n: int): string {
      requires(n === 0);
      ensures((r: string) => r === '0');
      return \`\${n}\`;
    }
    export function digit(n: int): string {
      requires(0 <= n && n <= 9);
      ensures((r: string) => r.length === 1);
      return '' + n;
    }
    export function noSuffix(b: bigint): string {
      requires(b > 9007199254740991n);
      ensures((r: string) => r.length >= 16);
      ensures((r: string) => !r.endsWith('n'));
      return String(b);
    }
    export function negativeZero(): string {
      ensures((r: string) => r === '0');
      return String(-0);
    }`);
  expect(proved.messages).toEqual([]);
  expect(proved.verified.toSorted()).toEqual(['digit', 'negativeZero', 'noSuffix', 'sign', 'zero']);
}, 120_000);

test('counterexamples replay in Node', async () => {
  // This holds only if the sign is dropped, so the counterexample has two digits.
  const result = await check(`export function f(n: int): string {
    requires(-100 < n && n < 0);
    ensures((r: string) => r.length <= 3);
    return 'n' + n;
  }`);
  expect(result.messages).toEqual(['Postcondition failed']);
  const n = Number(result.counterexamples[0]!.n);
  expect(n).toBeLessThanOrEqual(-10);
  expect(('n' + n).length).toBeGreaterThan(3);
  expect(JSON.parse(result.counterexamples[0]!.$result!)).toBe('n' + n);
});

test('binary64 numbers must be proved safe integers', async () => {
  const unproved = await check(`export function f(x: number): string { return String(x); }`);
  expect(unproved.messages).toEqual(['Number to string conversion requires a safe integer']);
  const x = Number(unproved.counterexamples[0]!.x);
  expect(Number.isSafeInteger(x)).toBe(false);
  for (const body of ['`${x}`', "'a' + x", "x + 'a'"])
    expect((await check(`export function f(x: number): string { return ${body}; }`)).messages).toEqual([
      'Number to string conversion requires a safe integer',
    ]);
  expect((await check(`export function f(): string { return String(0.5); }`)).messages).toEqual([
    'Number to string conversion requires a safe integer',
  ]);
  const guarded = await check(`export function f(x: number): string {
    requires(Number.isSafeInteger(x) && x >= 0 && x < 10);
    ensures((r: string) => r.length === 1);
    return String(x);
  }`);
  expect(guarded.verified).toEqual(['f']);
  const float64 = await check(
    `export function f(x: number): string { requires(Number.isSafeInteger(x)); return \`\${x}\`; }
     export function g(x: number): string { return \`\${x}\`; }`,
    'float64',
  );
  expect(float64.verified).toEqual(['f']);
  expect(float64.messages).toEqual(['Number to string conversion requires a safe integer']);
});

const optional = 'Optional chaining on toString() is unsupported. Compare the value with null or undefined first';
test.each([
  ['String()', 'Expected String(x) with the global String and one argument'],
  ['s.length.toString(10)', 'Only toString() of a number, bigint, boolean or string is supported, without a radix'],
  ['s.length?.toString()', optional],
  ['s?.length.toString()', optional],
])('rejects %s', async (expr, message) => {
  const result = await check(`export function f(s: string): string { return ${expr}; }`);
  expect(result.verified).toEqual([]);
  expect(result.messages).toEqual([message]);
});

test('toString() and booleans print as in Node, and any other text fails', async () => {
  const values = ['0', '-0', '7', '-12', '9007199254740991', '30n', '-30n', '0n', 'true', 'false', "''", "'a\\u2028'"];
  // oxlint-disable-next-line no-eval -- the values are the literals above
  const inputs = values.map((text) => ({ text, value: (0, eval)(text) as number | bigint | boolean | string }));
  const forms = ['x.toString()', "'' + x"];
  const source = (wrong: string) =>
    inputs
      .flatMap(({ text, value }, i) =>
        forms.map(
          (form, j) => `export function f${i}_${j}(): string {
  ensures((r: string) => r === ${JSON.stringify(String(value) + wrong)});
  const x: ${typeof value} = ${text};
  return ${form};
}`,
        ),
      )
      .join('\n');
  const right = await check(source(''));
  expect(right.messages).toEqual([]);
  expect(right.verified).toHaveLength(inputs.length * forms.length);
  expect((await check(source(' '))).verified).toEqual([]);
}, 120_000);

test.each([
  ['a record with its own', 'x: { a: number; toString(): string }', 'x.toString()', 'Only toString() of'],
  ['a record without one', 'x: { a: number }', 'x.toString()', 'Pass a record directly'],
  ['an array', 'x: readonly number[]', 'x.toString()', 'Arrays support only'],
  ['a nullable value', 'x: int | null', 'x!.toString()', 'x can be null'],
  ['an optional call', 'x: number | undefined', "x?.toString() ?? ''", 'Optional chaining on toString()'],
  ['a type parameter', 'x: T', 'x.toString()', 'Conversion to string is unsupported'],
  ['a fraction', 'x: number', 'x.toString()', 'requires a safe integer'],
])('rejects toString() of %s', async (_, param, body, message) => {
  const generic = param === 'x: T' ? '<T extends {}>' : '';
  const result = await check(`export function f${generic}(${param}): string { return ${body}; }`);
  expect(result.verified).toEqual([]);
  expect(result.messages.join()).toContain(message);
});

test('a declared or replaced toString is not the built-in one', async () => {
  const f = `export function f(x: boolean): string { ensures((r: string) => r === String(x)); return x.toString(); }`;
  expect((await check(f)).verified).toEqual(['f']);
  const declared = await check(`declare global { interface Boolean { toString(): string } }\n${f}`);
  expect(declared.verified).toEqual([]);
  const replaced = await check(`Boolean.prototype.toString = () => 'x';\n${f}`);
  expect(replaced.verified).toEqual([]);
});

test('checked exports convert integers at runtime', async () => {
  const file = fixture(
    `export function label(n: int): string
  requires n >= 0 && String(n) !== "13";
  ensures result === "#" + n;
{
  return \`#\${n}\`;
}
`,
    'rts',
  );
  const { diagnostics, outputs } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const module = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  expect(module.label(42)).toBe('#42');
  expect(() => module.label(-1)).toThrow('precondition failed');
  expect(() => module.label(13)).toThrow('precondition failed');
});

test('generated regression tests print String(n)', async () => {
  const file = fixture(
    prelude + `export function f(n: int): string { ensures((r: string) => r === String(n)); return '0'; }`,
  );
  const { tests, diagnostics } = await verifyWithTests([file], join(dir, 'regression.test.mjs'));
  expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  expect(tests).toContain('(result === String(');
});
