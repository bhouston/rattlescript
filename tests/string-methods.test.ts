import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

// trim, toLowerCase, toUpperCase, replaceAll, split, padStart and padEnd.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-string-methods-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(body: string) {
  const file = join(dir, `input${++id}.ts`);
  writeFileSync(file, `import { type int } from '@verifyscript/core';\n${body}`);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map((d) => d.message), diagnostics };
}
const one = (body: string, ensures: string, requires = 'true') =>
  check(
    `/** @requires ${requires}\n * @ensures ${ensures} */\nexport function f(s: string, n: int): string { return ${body}; }`,
  );

test.each([
  ['s.trim()', 'result.length <= s.length && s.includes(result)'],
  ['s.trim()', "!result.startsWith(' ')"],
  ['s.trim()', "!result.endsWith('\\n')"],
  ['s.trim()', 'result === result.trim()'],
  ['s.trim()', "implies(s.includes('a'), result !== '')"],
  ['s.trim()', "implies(s === ' Ab ', result === 'Ab')"],
  ['s.trimStart()', 's.endsWith(result) && result === result.trimStart()'],
  ['s.trimEnd()', 's.startsWith(result) && result === result.trimEnd()'],
  ['s.toLowerCase()', "result === result.toLowerCase() && !result.includes('A')"],
  ['s.toUpperCase()', "(result === '') === (s === '') && !/[a-z]/.test(result)"],
  ['s.trim().toLowerCase()', 'result === result.trim()'],
  ['s.toLowerCase()', "implies(s === 'YES' || s === 'Yes', result === 'yes') && implies(s === 'no', result !== 'yes')"],
  ['s.toUpperCase()', 'implies(/^[ -~]*$/.test(s), result.length === s.length)'],
  ['s.toLowerCase()', 'implies(/^[A-Za-z]+$/.test(s), /^[a-z]+$/.test(result))'],
  ['s.toLowerCase()', "implies(s.includes('Admin') && /^[ -~]*$/.test(s), result.includes('admin'))"],
  ["s.replaceAll('_', '-')", "!result.includes('_') && result.length === s.length"],
  ["s.replaceAll('--', '-')", "result.length <= s.length && (s.includes('--') || result === s)"],
  ["s.split('?')[0]", "!result.includes('?') && s.startsWith(result) && (s.includes('?') || result === s)"],
  ["s.split('ab')[0].charAt(2)", 's.includes(result)'],
  ["s.padStart(2, '0')", 'result.length === Math.max(s.length, 2) && result.endsWith(s)'],
  ['s.padEnd(n)', 'result.length === Math.max(s.length, n) && result.startsWith(s)'],
  ["s.padStart(8, '0')", 'implies(/^[0-9]*$/.test(s), /^[0-9]*$/.test(result))'],
])('proves for every string: %s, %s', async (body, ensures) => {
  expect(await one(body, ensures)).toMatchObject({ verified: ['f'], messages: [] });
});

test('proves facts about results of the same call and about a later part', async () => {
  const report = await check(`
/** @ensures result === (s.trim() === '') */
export function blank(s: string): boolean { return s.trim().length === 0; }
/** @ensures implies(a === b, result) */
export function same(a: string, b: string): boolean { return a.toLowerCase() === b.toLowerCase(); }
/** @requires s.includes('=')
 * @ensures !result.includes('=') && s.includes(result) */
export function value(s: string): string { return s.split('=')[1]; }`);
  expect(report).toMatchObject({ verified: ['blank', 'same', 'value'], messages: [] });
});

// Each contract is wrong. Node runs the method on the counterexample to confirm it.
test.each([
  ['s.trim()', 'result === s'],
  ['s.trim()', 'result.length > 0 || s.length === 0'],
  ['s.trimStart()', "!result.endsWith(' ')"],
  ['s.trimEnd()', "s === '' || result !== ''"],
  ["s.replaceAll('--', '-')", "!result.includes('--')"],
  ["s.replaceAll('&', '&amp;')", 'result === s'],
  ["s.replaceAll('a', '')", 'result.length === s.length'],
  ["s.split(',')[0]", 'result === s'],
  ["s.split('ab')[0]", "result !== ''"],
  ["s.split('ab')[0].charAt(2)", 'result === s.charAt(2)'],
  ["s.padStart(3, '0')", 'result.length === 3'],
  ['s.padEnd(3)', 'result === s'],
  ["s.padEnd(3, 'x')", "result.endsWith('x')"],
])('rejects for %s: %s', async (body, wrong) => {
  const report = await one(body, wrong, 's.length <= 20');
  expect(report).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  const { s, $result: shown } = report.diagnostics[0]!.counterexample!;
  // oxlint-disable-next-line no-new-func
  const run = new Function('s', `const result = ${body}; return [result, ${wrong}];`);
  expect(run(JSON.parse(s!))).toEqual([JSON.parse(shown!), false]);
});

test.each([
  ['s.toLowerCase()', 'result.length === s.length'],
  ['s.toUpperCase()', 'result.length <= s.length'],
  ['s.toLowerCase()', "implies(result === 'k', s === 'k' || s === 'K')"],
  ['s.toLowerCase()', 'result === s'],
])('rejects for %s: %s, which some Unicode string breaks', async (body, wrong) => {
  const report = await one(body, wrong);
  expect(report).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  // The result in the model can differ from the Unicode tables.
  expect(report.diagnostics[0]!.abstract).toBe(true);
});

const split = 'The index is a literal from 0 to 8, or -1';
const separator = 'split needs a string literal or a regular expression as the separator, without a limit';
test.each([
  ['s.split(s)[0]', separator],
  ["s.split(',')[n]", split],
  ["s.split(',')[9]", split],
  ["s.split(',')[0.5]", split],
  ["s.split(',', 2)[0]", separator],
  ["s.split(',')", 'TS2322'],
  ['s.split(/,|;/)[0]', 'Unsupported regular expression /,|;/: alternatives'],
  ["s.split('')[0]", "s.split('')[0] can be undefined"],
  ["s.split(',')[1]", "s.split(',')[1] can be undefined"],
  ["s.padStart(3, 'ab')", 'String method padStart needs a string literal of one code unit to pad with'],
  ["s.padEnd(3, '')", 'String method padEnd needs a string literal of one code unit to pad with'],
  ["s.padEnd(3, '😀')", 'String method padEnd needs a string literal of one code unit to pad with'],
  ['s.padEnd(3, s)', 'String method padEnd needs a string literal of one code unit to pad with'],
  ['s.padEnd(0.5)', 'Conversion to int requires a safe integer'],
  ['s.toLocaleLowerCase()', 'String method toLocaleLowerCase is unsupported'],
  ['s.normalize()', 'String method normalize is unsupported'],
])('leaves %s unsupported', async (body, message) => {
  const report = await one(body, 'true');
  expect(report.verified).toEqual([]);
  expect(report.messages.join('\n')).toContain(message);
});

test('rejects methods that need assumptions in a callback', async () => {
  const report = await check(`
export function f(xs: readonly string[]): boolean { return xs.every((x) => x.trim() === x); }
/** @requires forall(0, 2, (i) => s.padEnd(i) === s) */
export function g(s: string): boolean { return true; }
/** @ensures implies(result && xs.length > 0, xs[0].split(',')[0] === xs[0]) */
export function h(xs: readonly string[]): boolean { return xs.every((x) => x.split(',')[0] === x.replaceAll(',', ',')); }`);
  expect(report.verified).toEqual(['h']);
  expect(report.messages).toEqual([
    'String method trim is unsupported in a quantifier or an array callback',
    'String method padEnd is unsupported in a quantifier or an array callback',
  ]);
});

test('guards a precondition with each method', async () => {
  const file = join(dir, 'guard.vts');
  writeFileSync(
    file,
    `export function key(s: string): string
  requires s.trim().toLowerCase() === s && s.split(',')[0] === s && s.replaceAll('a', 'b') === s && s.padEnd(2) === s;
  ensures result === s;
{ return s; }`,
  );
  const result = await compile([file], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { key } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(result.outputs[0].javascript)
  );
  expect(key('xyz')).toBe('xyz');
  for (const s of ['xy ', 'Xyz', 'x,y', 'abc', 'x']) expect(() => key(s), s).toThrow('precondition failed');
});

// The verifier assumes these for every string. Case changes one code point at a time, except for the final sigma.
test('the facts about a change of case hold for every code point', () => {
  const edges = (s: string) => [/^\s/.test(s), /\s$/.test(s), s === ''];
  const broken: string[] = [];
  const holds = (s: string) => {
    for (const [change, letters, lower] of [
      [(x: string) => x.toLowerCase(), /[A-Z]/, true],
      [(x: string) => x.toUpperCase(), /[a-z]/, false],
    ] as const) {
      const r = change(s);
      const ascii = Array.from(s).every((c) => c <= '\x7f');
      if (
        (lower && Array.from(r).every((c) => c <= '\x7f') && s.length < r.length) ||
        letters.test(r) ||
        change(r) !== r ||
        String(edges(r)) !== String(edges(s)) ||
        (ascii && (r.length !== s.length || Array.from(r).some((c) => c > '\x7f') || (!letters.test(s) && r !== s)))
      )
        broken.push(JSON.stringify(s));
    }
  };
  for (let c = 0; c <= 0x10ffff; c++) holds(String.fromCodePoint(c));
  for (const s of ['', 'ΑΣ', 'ΑΣ Σ', 'ΣΑ', 'Σ', 'aΣ.b', 'aΣ\u0301', 'Straße', 'İI', '\ud801x\udc00']) holds(s);
  expect(broken).toEqual([]);
});

// The solver must prove the value that Node gives, and must reject its negation, so that contradictory facts
// cannot pass. A cased string outside ASCII has no known value, but the real one must stay possible.
test('the model agrees with Node on random inputs', async () => {
  let state = 7;
  const next = (n: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * n);
  };
  const units = ['a', 'B', 'a', ',', ' ', '\t', '\u00a0', '\ufeff', '\u200b', '\u180e', '\u0085', '\ud83d', '\ude00'];
  const letters = ['a', 'B', 'z', 'Z', '@', '[', '`', '{', ' ', 'ß', 'İ', 'Σ', 'K'];
  const text = (from: string[], max: number) =>
    Array.from({ length: next(max + 1) }, () => from[next(from.length)]).join('');
  // The source is a UTF-8 file, so it has a lone surrogate only as an escape.
  const calls: [string, string[], number][] = [
    ['s.trim()', units, 8],
    ['s.trimStart()', units, 5],
    ['s.trimEnd()', units, 5],
    ['s.toLowerCase()', letters.slice(0, 9), 6],
    ['s.toUpperCase()', letters.slice(0, 9), 6],
    ['s.toLowerCase()', letters, 6],
    ['s.toUpperCase()', letters, 6],
    ["s.replaceAll('a', ',')", units, 5],
    ["s.replaceAll('aa', 'a')", ['a', 'b'], 5],
    ["s.replaceAll('ab', '')", ['a', 'b'], 5],
    ["s.replaceAll('\\ud83d', '-')", units, 5],
    ["s.split(',')[0]", units, 4],
    ["s.split('aa')[1]", ['a', 'b'], 5],
    ["s.split(',')[2]", [',', 'a'], 5],
    ['s.padStart(4)', units, 6],
    ["s.padEnd(3, '\\ud83d')", units, 5],
    ["s.padEnd(-1, 'x')", units, 5],
  ];
  const lines: string[] = [];
  const proved: string[] = [];
  for (const [call, from, count] of calls)
    for (let k = 0; k < count; k++) {
      const s = text(from, 5);
      // oxlint-disable-next-line no-new-func
      const value = new Function('s', `return ${call}`)(s) as string | undefined;
      const name = 'f' + lines.length;
      const add = (suffix: string, post: string) =>
        lines.push(
          `export function ${name}${suffix}(s: string): string { requires(s === ${JSON.stringify(s)}); ensures((r: string) => ${post}); return ${call}; }`,
        );
      if (value === undefined) {
        add('missing', 'true');
        continue;
      }
      add('wrong', `r !== ${JSON.stringify(value)}`);
      if (call.includes('Case') && Array.from(s).some((c) => c > '\x7f')) continue;
      add('right', `r === ${JSON.stringify(value)}`);
      proved.push(name + 'right');
    }
  const report = await check(`import { ensures, requires } from '@verifyscript/core';\n${lines.join('\n')}`);
  expect(report.verified).toEqual(proved);
  expect(new Set(report.messages.map((m) => m.replace(/^Inconclusive.*/, 'Postcondition failed')))).toEqual(
    new Set(['Postcondition failed', "s.split('aa')[1] can be undefined", "s.split(',')[2] can be undefined"]),
  );
}, 300_000);

const file = (body: string) => {
  const path = join(dir, `input${++id}.js`);
  writeFileSync(path, body);
  return path;
};

// Assertions and loop invariants in comments, in a function and in a class method.
const loop = (head: string, invariant: string, assertion: string) => `
/** @param {string} s
 * @param {bigint} n
 * @returns {string}
 * @requires n >= 0n
 * @ensures !result.includes('_') */
${head} {
  let out = '';
  let i = 0n;
  /** @invariant 0n <= i && i <= n && ${invariant}
   * @decreases n - i */
  while (i < n) { out = s.trim().replaceAll('_', '-'); i += 1n; }
  /** @assert ${assertion} */
  return out;
}`;
test.each([
  ['a function', 'f', (body: string) => loop('export function f(s, n)', "!out.includes('_')", body)],
  [
    'a class method',
    'C.f',
    (body: string) => `export class C { constructor() { this.n = 0; } ${loop('f(s, n)', "!out.includes('_')", body)} }`,
  ],
])('checks comments in the body of %s', async (_, name, code) => {
  const run = (assertion: string) => verify([file(code(assertion))], { isolated: true });
  expect(await run("out.trim() === '' || out !== ''")).toMatchObject({ verified: [name], diagnostics: [] });
  expect(await run("s.toLowerCase() === s && out.padEnd(2) === ''")).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Assertion failed' }],
  });
});

test('uses a guard that throws, also in a caller', async () => {
  const report = await check(`
/** @ensures result !== '' && result === s.trim() */
export function required(s: string): string {
  const t = s.trim();
  if (t === '') throw new Error('empty: ' + s.toUpperCase());
  return t;
}
/** @ensures result.length >= 3 && s !== '' */
export function padded(s: string): string { return required(s).padEnd(3, '.'); }
/** @ensures !result.includes('=') */
export function value(s: string): string {
  if (!s.includes('=')) throw new Error(s.split(',')[0]);
  return s.split('=')[1];
}
/** @ensures result === s */
export function wrong(s: string): string { return required(s).replaceAll('a', 'b'); }
/** @ensures true */
export function unguarded(s: string): string {
  if (s.trim() === '') throw new Error('empty');
  return s.split('=')[1];
}`);
  expect(report).toMatchObject({
    verified: ['required', 'padded', 'value'],
    messages: ['Postcondition failed', "s.split('=')[1] can be undefined"],
  });
});

const calls = {
  trim: 's.trim()',
  trimStart: 's.trimStart()',
  trimEnd: 's.trimEnd()',
  toLowerCase: 's.toLowerCase()',
  toUpperCase: 's.toUpperCase()',
  replaceAll: "s.replaceAll('a', 'b')",
  split: "s.split(',')[0]",
  padStart: 's.padStart(2)',
  padEnd: 's.padEnd(2)',
};
test.each(Object.entries(calls))('rejects %s in a file that may replace it', async (method, call) => {
  const doc = '/** @param {string} s\n * @returns {string}\n * @ensures result === result */\n';
  const forms = [
    `${doc}export function f(s) { return ${call}; }`,
    `export class C { constructor() { this.n = 0; }\n${doc}f(s) { return ${call}; } }`,
  ];
  for (const form of forms) {
    expect((await verify([file(form)], { isolated: true })).verified).toHaveLength(1);
    const patch = `''.__proto__.${method} = () => 'x';\n`;
    const { verified, diagnostics } = await verify([file(patch + form)], { isolated: true });
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message).join('\n')).toContain('may be replaced');
  }
});

// The solver decides the precondition at each call, and the guard runs it. They must agree.
test.each(['ts', 'js'])('the guard of a .%s file means what was proved', async (ext) => {
  const inputs = [
    ['s.trim()', '\u00a0 a b\ufeff\n', '\u200b '],
    ['s.trimStart()', '\u2003a ', ' \ud83d'],
    ['s.trimEnd()', ' a\u2029', '\ude00\t'],
    ["(s.toLowerCase() === 'a-z' ? 'yes' : 'no')", 'A-z', 'Ab'],
    ["(s.toUpperCase().endsWith('Z') ? 'yes' : 'no')", 'a-z', 'zB'],
    ["s.replaceAll('aa', 'a')", 'aaaa', 'aba'],
    ["s.replaceAll('\\u2028', '')", 'a\u2028', '\u2028\u2028'],
    ["s.split('||')[0]", 'a||b', '|||'],
    ['s.padStart(3)', 'a', '\ud83d\ude00'],
    ["s.padEnd(4, '\\ud83d')", 'abc', ''],
  ] as const;
  const type = (name: string, ts: string) => (ext === 'ts' ? `${name}: ${ts}` : name);
  const docs = '/** @param {string | null} s\n * @param {string} t\n * @returns {boolean}\n';
  const lines = inputs.map(
    ([call], i) => `${ext === 'ts' ? '/**' : docs} * @requires s === null || ${call} === t */
export function f${i}(${type('s', 'string | null')}, ${type('t', 'string')}) { return true; }`,
  );
  const calls = inputs.flatMap(([call, ...strings], i) =>
    strings.flatMap((s, k) => {
      // oxlint-disable-next-line no-new-func
      const value = new Function('s', `return ${call}`)(s) as string;
      return [value, value + ' '].map((t, wrong) => ({ name: `c${i}_${k}_${wrong}`, i, s, t, wrong }));
    }),
  );
  const callers = calls.map(
    ({ name, i, s, t }) =>
      `/** @returns {boolean}\n * @ensures result */\nexport function ${name}() { return f${i}(${JSON.stringify(s)}, ${JSON.stringify(t)}); }`,
  );
  const path = join(dir, `guards.${ext}`);
  writeFileSync(
    path,
    [...lines, ...callers].join('\n').replace(/\) \{ return/g, ext === 'ts' ? '): boolean { return' : '$&'),
  );
  const right = calls.filter((c) => !c.wrong).map((c) => c.name);
  const report = await verify([path]);
  expect(report.verified.filter((name) => name.startsWith('c'))).toEqual(right);
  // An inconclusive answer would not show that the model and the guard agree.
  const problems = report.diagnostics.map((d) => d.message);
  expect(problems).toHaveLength(right.length);
  for (const problem of problems) expect(problem).toMatch(/^(?!Inconclusive).*precondition/i);

  writeFileSync(path, lines.join('\n').replace(/\) \{ return/g, ext === 'ts' ? '): boolean { return' : '$&'));
  const { outputs, diagnostics } = await compile([path], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const module = (await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  )) as Record<string, (s: string | null, t: string) => boolean>;
  for (const { name, i, s, t, wrong } of calls) {
    const run = () => module['f' + i]!(s, t);
    if (wrong) expect(run, name).toThrow('precondition failed');
    else expect(run(), name).toBe(true);
    expect(module['f' + i]!(null, t)).toBe(true);
  }
});

test('a string that can be null needs a check first', async () => {
  const report = await check(`
/** @ensures result === null || result === result.trim() */
export function narrowed(s: string | null): string | null { return s === null ? null : s.trim(); }
/** @ensures result === (n !== null && s.toLowerCase() === n) */
export function same(s: string, n: string | null): boolean { return s.toLowerCase() === n; }
/** @ensures result === s */
export function wrong(s: string | null): string | null { return s === null ? null : s.trim(); }
export function asserted(s: string | null): string { return s!.split(',')[0]; }`);
  expect(report).toMatchObject({
    verified: ['narrowed', 'same'],
    messages: ['Postcondition failed', 's can be null'],
  });
  for (const body of ['s.trim()', "s.split(',')[0]", 's.toLowerCase()'])
    expect((await check(`export function f(s: string | null): string { return ${body}; }`)).messages).toEqual([
      "TS18047 's' is possibly 'null'.",
    ]);
});

test('compares a changed case with a long literal', async () => {
  const text = 'ab'.repeat(2500);
  const report = await check(`
/** @ensures !result || s !== '' */
export function equal(s: string): boolean { return s.toLowerCase() === '${text}'; }
/** @ensures !result || s !== '' */
export function part(s: string): boolean { return s.toUpperCase().includes('${text.toUpperCase()}'); }
/** @ensures !result */
export function wrong(s: string): boolean { return s.toLowerCase() === '${text}'; }`);
  expect(report.verified).toEqual(expect.arrayContaining(['equal', 'part']));
  expect(report.verified).not.toContain('wrong');
});

test('an exact ASCII lowercase match bounds the untrimmed input', async () => {
  expect(
    await check(`
/** @ensures !result || ct.length >= 'text/event-stream'.length */
export function mime(ct: string): boolean {
  const base = ct.split(';')[0]?.trim().toLowerCase() ?? '';
  return base === 'text/event-stream';
}`),
  ).toMatchObject({ verified: ['mime'], messages: [] });
});

test.each([
  ['s.toLowerCase()', "result !== 'i\u0307' || s.length >= 2"],
  ['s.toUpperCase()', "result !== 'SS' || s.length >= 2"],
  ['s.toLowerCase()', "result !== 'abc' || s.length > 3"],
])('keeps possible shorter inputs to %s', async (body, ensures) => {
  expect((await one(body, ensures)).messages[0]).toContain('Postcondition failed');
});

test('an encoded query value cannot add a parameter or fragment', async () => {
  const source = `
/** @param {string} id
 * @returns {string}
 * @ensures result.startsWith("https://example.org/?id=") && !result.includes('&') && !result.includes('#') */
export function url(id) {
  return "https://example.org/?id=" + encodeURIComponent(id);
}`;
  expect(await verify([file(source)])).toMatchObject({ verified: ['url'], diagnostics: [], mayThrow: ['url'] });
  expect(await one('encodeURIComponent(s)', 'result === s', "s === 'G-123'")).toMatchObject({
    verified: ['f'],
    messages: [],
  });
  expect((await one('encodeURIComponent(s)', 'result === s', "s === '&'")).messages[0]).toContain(
    'Postcondition failed',
  );
});

test('an encoded space is %20, which a replacement can turn into a plus sign', async () => {
  const source = (body: string, ensures: string) =>
    file(`
/** @param {string} val
 * @returns {string}
 * @ensures ${ensures} */
export function encode(val) { return encodeURIComponent(val)${body}; }`);
  const plus = ".replace(/%20/g, '+')";
  // buildURL of Axios replaces other escapes first, which are not in the escape of a space.
  for (const body of [plus, `.replace(/%3A/gi, ':').replace(/%24/g, '$')${plus}`]) {
    const right = await verify([source(body, 'implies(val === " ", result === "+")')]);
    expect(right).toMatchObject({ verified: ['encode'], diagnostics: [], mayThrow: ['encode'] });
    const wrong = await verify([source(body, 'implies(val === " ", result === "++")')]);
    expect(wrong.verified).toEqual([]);
    expect(wrong.diagnostics).toMatchObject([
      { message: 'Postcondition failed', line: 4, counterexample: { val: '" "', $result: '"+"' } },
    ]);
  }
  // The escapes of longer texts are not known.
  const other = await verify([source(plus, 'val === " " || result !== "+"')]);
  expect(other).toMatchObject({ verified: [], diagnostics: [{ message: 'Postcondition failed' }] });
}, 300_000);

// As for the methods above: the value from Node is proved if the model fixes it, and its negation never is.
test('the model of encodeURIComponent agrees with Node', async () => {
  const inputs = [
    '',
    ' ',
    '   ',
    'a b  c',
    " -_.!~*'()",
    '%20',
    ' %20',
    '+',
    ' + ',
    '%',
    '"',
    '\0',
    '\x7f',
    '\x80',
    'é',
    '\ud83d\ude00 ',
  ];
  const thrown = ['\ud83d', ' \ude00', '\ude00\ud83d '];
  const lines: string[] = [];
  const proved: string[] = [];
  const body = "encodeURIComponent(s).replace(/%20/g, '+')";
  for (const [k, s] of [...inputs, ...thrown].entries()) {
    const add = (name: string, post: string) =>
      lines.push(`/** @requires s === ${JSON.stringify(s)}\n * @ensures ${post} */
export function ${name}${k}(s: string): string { try { return ${body}; } catch { return 'thrown'; } }`);
    if (thrown.includes(s)) {
      expect(() => encodeURIComponent(s)).toThrow(URIError);
      add('wrong', "result !== 'thrown'");
      continue;
    }
    const value = JSON.stringify(encodeURIComponent(s).replaceAll('%20', '+'));
    add('wrong', `result !== ${value}`);
    if (!/^([\w.!~*'()-]*|[\0-\x7f])$/.test(s)) continue;
    add('right', `result === ${value} || result === 'thrown'`);
    proved.push('right' + k);
  }
  const report = await check(lines.join('\n'));
  expect(report.verified).toEqual(proved);
  expect(new Set(report.messages)).toEqual(new Set(['Postcondition failed']));
}, 300_000);

test('an encoder can throw and a catch path needs to meet the postcondition too', async () => {
  const report = await check(`
/** @ensures !result.includes('#') */
export function component(id: string): string {
  try { return encodeURIComponent(id); } catch { return '#'; }
}`);
  expect(report.messages[0]).toContain('Postcondition failed');
  expect((await one('s', 'encodeURIComponent(s) === result')).messages[0]).toContain('can throw');
});
