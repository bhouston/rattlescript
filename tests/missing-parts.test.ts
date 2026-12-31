import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/index.js';

// `s.split(t)[k]` is undefined where s has fewer parts, and conversions to the type that a value has already.
const root = mkdtempSync(join(tmpdir(), 'verifyscript-parts-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
async function check(text: string, { extension = 'ts', ...options }: { extension?: string; isolated?: boolean } = {}) {
  const path = join(root, `m${++count}.${extension}`);
  writeFileSync(path, text);
  const report = await verify([path], options);
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
}

/** The parameters, result type, postcondition and body of a function. */
type Case = [params: string, result: string, ensures: string, body: string];
const print = ([params, result, ensures, body]: Case, k: number) =>
  `/** @ensures ${ensures} */\nexport function f${k}(${params}): ${result} { ${body} }\n`;

const yes: Case[] = [
  // The body of copySearchParams in PixiJS.
  [
    'targetUrl: string, sourceUrl: string',
    'string',
    "result.startsWith(targetUrl) && (sourceUrl.includes('?') || result === targetUrl)",
    "const searchParams = sourceUrl.split('?')[1]; if (searchParams) { targetUrl += `?${searchParams}`; } return targetUrl;",
  ],
  ['s: string', 'number', 'result >= 0', "const p = s.split('?')[1]; if (p === undefined) return 0; return p.length;"],
  [
    's: string',
    'string',
    "result === (s.split('?')[1] ?? '')",
    "const p = s.split('?')[1]; if (!p) return ''; return p;",
  ],
  ['s: string', 'string', "s.includes('?') || result === '-'", "return s.split('?')[1] ?? '-';"],
  ['s: string', 'string', "s.includes('?') || result === '-'", "return s.split('?')[1] || '-';"],
  ['s: string', 'string', "s.includes('?') || result === '-'", "const p = s.split('?')[1]; return p ? p : '-';"],
  ['s: string', 'string | undefined', "(result === undefined) === !s.includes('?')", "return s.split('?')[1];"],
  ['s: string', 'boolean', "result === s.includes('?')", "return s.split('?')[1] !== undefined;"],
  ['s: string', 'boolean', "result === s.includes('?')", "return (s.split('?')[1]) != null;"],
  ['s: string', 'boolean', "!result || s !== ''", "return s.split('?')[1] === s;"],
  [
    's: string, b: boolean',
    'boolean',
    "!result || s.includes('?')",
    "const p = s.split('?')[1]; if (b && p) return true; return false;",
  ],
  [
    's: string',
    'string',
    "s.includes(',') || result === ''",
    "let p = s.split(',')[1]; if (p === undefined) p = ''; return p;",
  ],
  ['s: string', 'string', "s.split(',')[2] !== undefined || result === s", "return s.split(',')[2] ?? s;"],
  ['s: string', 'number', 'result >= 0', "if (!s.includes('=')) return 0; const p = s.split('=')[1]; return p.length;"],
  ['s: string', 'number', 'result >= 0', "if (!s.includes('=')) return 0; return s.split('=')[1]!.length;"],
  ['s: string', 'string', "!result.includes('?')", "return s.split('?')[0];"],
  ['x: number', 'number', 'Object.is(result, x)', 'return Number(x);'],
  ['x: string', 'string', 'result === x', 'return String(x);'],
  ['x: boolean', 'boolean', 'result === x', 'return Boolean(x);'],
  ['x: bigint', 'bigint', 'result === x', 'return BigInt(x);'],
  ['x: string', 'boolean', "result === (x !== '')", 'return Boolean(x);'],
  ['x: number', 'boolean', 'result === !(x === 0 || Number.isNaN(x))', 'return Boolean(x);'],
  ['x: string | null', 'boolean', "result === (x !== null && x !== '')", 'return Boolean(x);'],
  ['x: unknown', 'boolean', "!result || x !== ''", 'return Boolean(x);'],
  ['x: unknown', 'boolean', '!result || x !== x', "return typeof x === 'number' && Number.isNaN(Number(x));"],
];

const missing = (part: string) => `${part} can be undefined`;
const no: [...Case, message: string][] = [
  ['s: string', 'number', 'true', "return s.split('?')[1].length;", missing("s.split('?')[1]")],
  ['s: string', 'number', 'true', "const p = s.split('?')[1]; return p.length;", missing("s.split('?')[1]")],
  ['s: string', 'string', 'true', "return s.split('?')[1];", missing("s.split('?')[1]")],
  ['s: string', 'string', 'true', "return 'x' + s.split('?')[1];", missing("s.split('?')[1]")],
  ['s: string', 'string', 'true', "return `${s.split('?')[1]}`;", missing("s.split('?')[1]")],
  ['s: string', 'string', 'true', "const p: string = s.split('?')[1]; return p ?? '';", missing("s.split('?')[1]")],
  ['s: string', 'string', 'true', "const p = s.split('?')[1]; if (p) return 'a'; return p.trim();", missing('p')],
  ['s: string', 'string', 'true', "const p = s.split('?')[1]; const n = p.length; return p ?? 'a' + n;", missing('p')],
  [
    's: string',
    'string',
    'true',
    "if (!s.includes('=')) return ''; return s.split('=')[2];",
    missing("s.split('=')[2]"),
  ],
  ['s: string', 'string', "result !== ''", "return s.split('?')[1] ?? 'x';", 'Postcondition failed'],
  ['s: string', 'boolean', 'result', "return s.split('?')[1] !== undefined;", 'Postcondition failed'],
  ['s: string', 'boolean', "result === s.includes('?')", "return !!s.split('?')[1];", 'Postcondition failed'],
  [
    's: string',
    'boolean',
    "result === s.includes(',')",
    "return s.split(',')[2] !== undefined;",
    'Postcondition failed',
  ],
  ['s: string', 'boolean', 'result', "return s.split('?')[1] === null;", 'Postcondition failed'],
  ['x: number', 'number', 'Object.is(result, x)', 'return Number(x) + 0;', 'Postcondition failed'],
  ['x: number', 'number', 'result === x', 'return Number(x);', 'Postcondition failed'],
  ['x: string', 'boolean', 'result', 'return Boolean(x);', 'Postcondition failed'],
  ['x: number', 'boolean', 'result === (x !== 0)', 'return Boolean(x);', 'Postcondition failed'],
  ['x: unknown', 'boolean', 'result', 'return Boolean(x);', 'Postcondition failed'],
  ['x: boolean', 'boolean', 'true', 'return Boolean();', 'Expected Boolean(x) with one argument'],
];

test('proves code that tests for a missing part, and conversions to the same type', async () => {
  const report = await check(yes.map(print).join(''));
  expect(report).toEqual({ verified: yes.map((_, k) => `f${k}`), messages: [] });
});

test('rejects wrong contracts and parts that can be missing', async () => {
  for (const [params, result, ensures, body, message] of no) {
    const report = await check(print([params, result, ensures, body], 0));
    expect(report.verified, body).toEqual([]);
    expect(report.messages.join('\n'), body).toContain(message);
  }
});

test('a class method checks that a part is present', async () => {
  const method = (body: string) => `export class C {
  /** @ensures result.length >= 0 */
  f(s: string): string { ${body} }
}`;
  expect(
    (await check(method("if (!s.includes('=')) return ''; const p = s.split('=')[1]; return p;"))).verified,
  ).toEqual(['C.f']);
  for (const body of ["const p = s.split('='); return p.length > 1 ? p[1] : '';", "return s === '' ? s : s.at(-1)!;"])
    expect((await check(method(body))).verified, body).toEqual(['C.f']);
  expect((await check(method('return s.at(-1)!;'))).messages).toEqual([missing('s.at(-1)')]);
  const tested = await check(method("const p = s.split('=')[1]; if (!p) return ''; return p;"));
  expect(tested).toEqual({ verified: ['C.f'], messages: [] });
  const report = await check(method("const p = s.split('=')[1]; return p;"));
  expect(report).toEqual({ verified: [], messages: [missing("s.split('=')[1]")] });
});

test('works on JavaScript with --isolated, with the built-in functions only', async () => {
  const code = (own: string) => `${own}
/** @param {string} s
 * @returns {string}
 * @ensures s.includes('?') || result === '' */
export function part(s) { const p = s.split('?')[1]; if (p) return p; return ''; }
/** @param {boolean} x
 * @returns {boolean}
 * @ensures result === x */
export function flag(x) { return Boolean(x); }
`;
  expect(await check(code(''), { extension: 'js', isolated: true })).toEqual({
    verified: ['part', 'flag'],
    messages: [],
  });
  for (const own of ['function Boolean() { return true; }', 'globalThis.Boolean = () => true;'])
    expect((await check(code(own), { extension: 'js', isolated: true })).verified, own).not.toContain('flag');
});

const SEPARATOR = `const SEP = ',';\n`;
const reads: Case[] = [
  ['s: string', 'number', "result >= 1 && (result === 1) === !s.includes(',')", "return s.split(',').length;"],
  ['s: string', 'number', 'result <= 5 || s.length >= 5', "return s.split(',').length;"],
  ['s: string', 'number', 'result === s.length', "return s.split('').length;"],
  [
    's: string',
    'string',
    "s.includes('=') || result === ''",
    "const p = s.split('='); return p.length > 1 ? p[1] : '';",
  ],
  [
    's: string',
    'string',
    "result === '' || s.includes('=')",
    "const p = s.split('='); if (p.length !== 2) return ''; return p[1];",
  ],
  [
    's: string',
    'string',
    "result === '' || s.includes('=')",
    "const p = s.split('='); const v = p[1]; if (v) return v; return '';",
  ],
  ['s: string', 'string', "!result.includes('/') && s.endsWith(result)", "return s.split('/').pop()!;"],
  [
    's: string',
    'string',
    "!result.includes('/') && s.endsWith(result)",
    "const p = s.split('/'); return p.at(-1) ?? '';",
  ],
  ['s: string', 'string', "result === s.slice(s.lastIndexOf('/') + 1)", "return s.split('/').pop() ?? '';"],
  ['s: string', 'string', "result === s.split('/')[0]", "return s.split('/').shift()!;"],
  // getUrlExtension in PixiJS.
  [
    'url: string',
    'string',
    "!result.includes('.') && !result.includes('#')",
    "return url.split('.').pop()!.split('?').shift()!.split('#').shift()!;",
  ],
  ['s: string', 'string', "result === s.split(',')[0]", 'return s.split(SEP)[0];'],
  ['s: string', 'string', "!result.includes(',')", "return s.replaceAll(SEP, ';');"],
  ['s: string', 'string', "!result.includes('gl_FragColor')", "return s.replaceAll('gl_FragColor', 'finalColor');"],
  ['s: string', 'number', 'result >= -1 && result <= s.length', "return s.lastIndexOf('/');"],
  ['s: string', 'number', "result >= s.indexOf('/')", "return s.lastIndexOf('/');"],
  ['s: string, t: string', 'number', 'result === -1 || s.includes(t)', 'return s.lastIndexOf(t);'],
  ['s: string', 'number', 'result === s.length', "return s.lastIndexOf('');"],
  ['s: string', 'string | undefined', "(result === undefined) === (s === '')", 'return s.at(-1);'],
  ['s: string', 'string', "result === (s === '' ? '' : s[s.length - 1])", "return s.at(-1) ?? '';"],
  ['s: string', 'string', 'result === s.charAt(3)', "const c = s.at(3); if (c === undefined) return ''; return c;"],
  ['s: string', 'string', 'result.length === 3 * s.length && result.endsWith(s)', 'return s.repeat(3);'],
  ['s: string', 'string', "result === ''", 'return s.repeat(0);'],
  [
    's: string',
    'string',
    "result.length === 2 * s.length && (s === '' || result.startsWith('ab'))",
    "return 'ab'.repeat(s.length);",
  ],
  ['s: string', 'string', "result === 'x'", "const p = s.split(','); p[0] = 'x'; return p[0];"],
  [
    's: string',
    'string',
    "result === 'x'",
    "if (s.length > 9) return 'x'; const p = s.split(','); p.push('x'); return p[p.length - 1];",
  ],
];
const refused: [...Case, message: string][] = [
  ['s: string', 'number', 'result <= 2', "return s.split(',').length;", 'Postcondition failed'],
  ['s: string', 'number', 'result >= 1', "return s.split('').length;", 'Postcondition failed'],
  ['s: string', 'string', "result === s.split('/')[0]", "return s.split('/').pop()!;", 'Postcondition failed'],
  ['s: string', 'string', "result !== ''", "return s.split('/').pop()!;", 'Postcondition failed'],
  ['s: string', 'string', 'true', "return s.split('').pop()!;", missing("s.split('').pop()")],
  ['s: string', 'string', 'true', "return s.split('')[0];", missing("s.split('')[0]")],
  ['s: string', 'string', 'true', "const p = s.split(','); return p[1];", missing('p[1]')],
  ['s: string', 'string', 'true', "const p = s.split(','); if (p.length < 2) return ''; return p[2];", missing('p[2]')],
  [
    's: string',
    'string',
    'true',
    "const p = s.split(','); s = ','; if (s.includes(',')) return p[1]; return '';",
    missing('p[1]'),
  ],
  ['s: string', 'string', "!result.includes('aa')", "return s.replaceAll('aa', 'ba');", 'Postcondition failed'],
  ['s: string', 'string', "!result.includes('ab')", "return s.replaceAll('ab', '');", 'Postcondition failed'],
  ['s: string', 'string', "!result.includes('aXb')", "return s.replaceAll('aXb', 'X');", 'Postcondition failed'],
  ['s: string', 'number', "result === s.indexOf('a')", "return s.lastIndexOf('a');", 'Postcondition failed'],
  ['s: string', 'number', 'result >= 0', "return s.lastIndexOf('a');", 'Postcondition failed'],
  [
    's: string, t: string',
    'number',
    'result >= 0 || t.length <= s.length',
    'return s.lastIndexOf(t);',
    'Postcondition failed',
  ],
  ['s: string', 'string | undefined', 'result !== undefined', 'return s.at(-1);', 'Postcondition failed'],
  ['s: string', 'string', 'true', 'return s.at(0)!;', missing('s.at(0)')],
  ['s: string, x: number', 'string', 'true', "return s.at(x) ?? '';", 'Conversion to int requires a safe integer'],
  ['s: string', 'string', "result !== ''", 'return s.repeat(2);', 'Postcondition failed'],
  [
    'b: boolean',
    'string',
    'true',
    "return 'ab'.repeat(b ? 3 : -1);",
    'repeat throws a RangeError for a negative count',
  ],
  ['x: number', 'string', 'true', "return 'ab'.repeat(x);", 'Conversion to int requires a safe integer'],
  [
    's: string',
    'string',
    'true',
    'return s.repeat(101);',
    'repeat needs a string literal to repeat, or a literal count of at most 100',
  ],
  ['s: string', 'string', 'true', "return s.split('aa').pop()!;", 'two of its matches could overlap'],
  ['s: string', 'string', 'true', "return s.split('aba').at(-1)!;", 'two of its matches could overlap'],
  [
    's: string',
    'string',
    'true',
    "const p = s.split(','); return p.pop()!;",
    'Only shift() can change the named array of a split',
  ],
  ['s: string', 'string', 'true', "return s.split(',').at(-2)!;", 'The index is a literal from 0 to 8, or -1'],
  ['s: string', 'string', 'true', "let p = s.split(','); p = s.split(':'); return p[0];", 'Array locals must be const'],
  ['s: string', 'string', 'result === s', "const p = s.split(','); p[0] = 'x'; return p[0];", 'Postcondition failed'],
  ['s: string', 'string', 'true', "const p = s.split(','); p[1] = 'x'; return p[0];", 'Array index out of bounds'],
  [
    's: string',
    'string',
    "result === 'x'",
    "if (s.length > 9) return 'x'; const p = s.split(','); p.push('x'); return p[0];",
    'Postcondition failed',
  ],
];

test('proves reads of the array of a split, lastIndexOf, at and repeat', async () => {
  const report = await check(SEPARATOR + reads.map(print).join(''));
  expect(report).toEqual({ verified: reads.map((_, k) => `f${k}`), messages: [] });
}, 120_000);

test('rejects wrong contracts on the array of a split, lastIndexOf, at and repeat', async () => {
  for (const [params, result, ensures, body, message] of refused) {
    const report = await check(print([params, result, ensures, body], 0));
    expect(report.verified, body).toEqual([]);
    expect(report.messages.join('\n'), body).toContain(message);
  }
}, 120_000);

test('rejects a file that replaces a method of strings', async () => {
  const code = (own: string) => `${own}
/** @param {string} s
 * @returns {number}
 * @ensures result >= 1 */
export function f(s) { return s.split(',').length; }
/** @param {string} s
 * @returns {string}
 * @ensures result === s + s */
export function g(s) { return s.repeat(2); }
`;
  expect((await check(code(''), { extension: 'js', isolated: true })).verified).toEqual(['f', 'g']);
  for (const name of ['split', 'repeat'])
    expect(
      (await check(code(`String.prototype.${name} = () => '';`), { extension: 'js', isolated: true })).verified,
      name,
    ).toEqual([]);
});

test('prints the last part of a split in a runtime check', async () => {
  const path = join(root, 'last.ts');
  writeFileSync(
    path,
    `/** @requires s.split('?').pop() !== '!'\n * @ensures result === s */\nexport function f(s: string): string { return s; }\n`,
  );
  const { outputs } = await compile([path], { checkedExports: true });
  expect(outputs[0]!.javascript).toContain('.pop()');
});

test('a runtime check of a precondition sees undefined for a missing part', async () => {
  const path = join(root, 'guarded.ts');
  writeFileSync(
    path,
    `/** @requires s.split('?')[1] !== undefined && s.split('?').length > 1 && s.at(-1) !== '#'
 * @ensures result.length < s.length */
export function part(s: string): string { return s.split('?')[1]; }\n`,
  );
  const { outputs, diagnostics } = await compile([path], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const code = outputs[0]!.javascript.replaceAll(/^import .*$/gm, '').replaceAll('export ', '');
  // oxlint-disable-next-line no-new-func
  const part = new Function(`${code}\nreturn part;`)() as (s: string) => string;
  expect(part('a?b?c')).toBe('b');
  for (const bad of ['ab', 'a?b#']) expect(() => part(bad), bad).toThrow();
});

// The solver must prove the value that Node.js gives and reject its negation.
test('agrees with Node.js on random inputs', async () => {
  let state = 616;
  const next = (n: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * n);
  };
  const numbers = [0, -0, NaN, 1, -1.5, Infinity, -Infinity, 9007199254740991];
  const show = (x: unknown) => (Object.is(x, -0) ? '-0' : typeof x === 'string' ? JSON.stringify(x) : String(x));
  const same = (type: string, name: string, value: unknown) =>
    type === 'number' ? `Object.is(${name}, ${show(value)})` : `${name} === ${show(value)}`;
  const lines: string[] = [];
  const right: string[] = [];
  const add = (type: string, input: unknown, result: string, body: string) => {
    const js = ts.transpile(`(x: ${type}) => { ${body} }`).replace(/^"use strict";\s*/, '');
    // oxlint-disable-next-line no-new-func
    const value = (new Function(`return ${js}`)() as (x: unknown) => unknown)(input);
    const claimed = same(result, 'r', value);
    const name = `f${lines.length}`;
    for (const [suffix, claim] of [
      ['right', claimed],
      ['wrong', `!(${claimed})`],
    ])
      lines.push(
        `export function ${name}${suffix}(x: ${type}): ${result} { requires(${same(type, 'x', input)}); ensures((r: ${result}) => ${claim}); ${body} }`,
      );
    right.push(`${name}right`);
  };
  for (let k = 0; k < 24; k++) {
    const input = Array.from({ length: next(7) }, () => ['a', '?', '?', 'b'][next(4)]).join('');
    const read = `x.split('${['?', '??', '?a'][next(3)]}')[${1 + next(3)}]`;
    const [result, body] = [
      ['string', `const p = ${read}; if (p) return p; return '-';`],
      ['number', `const p = ${read}; if (p === undefined) return -1; return p.length;`],
      ['string', `return ${read} ?? '-';`],
      ['string | undefined', `return ${read};`],
    ][k % 4]!;
    add('string', input, result!, body!);
  }
  const optional = 'string | undefined';
  for (let k = 0; k < 40; k++) {
    const input = Array.from({ length: next(6) }, () => ['a', 'b', '\ud83d', '\ude00'][next(k % 2 ? 2 : 4)]).join('');
    const separator = JSON.stringify(['a', 'ab', '', 'aa'][next(4)]);
    const at = next(13) - 6;
    const [result, body] = [
      ['number', `return x.split(${separator}).length;`],
      ['number', `const p = x.split(${separator}); return p.length;`],
      [optional, `return x.split(${separator === '"aa"' ? '"b"' : separator}).pop();`],
      [optional, `const p = x.split(${separator}); return p[${next(4)}];`],
      [optional, `return x.split(${separator}).shift();`],
      ['number', `return x.lastIndexOf(${separator});`],
      ['number', `return x.lastIndexOf(${separator}, ${at});`],
      [optional, `return x.at(${at});`],
      ['string', `return x.repeat(${next(4)});`],
      ['string', `return ${separator}.repeat(x.length);`],
    ][k % 10]!;
    add('string', input, result!, body!);
  }
  for (const x of numbers) {
    add('number', x, 'number', 'return Number(x);');
    add('number', x, 'boolean', 'return Boolean(x);');
  }
  const report = await check(`import { ensures, requires } from '@verifyscript/core';\n${lines.join('\n')}`);
  expect(report.verified).toEqual(right);
  // A wrong claim can also reach the limit of the solver.
  expect(report.messages.map((m) => m.replace(/^Inconclusive.*/, 'Postcondition failed'))).toEqual(
    right.map(() => 'Postcondition failed'),
  );
}, 300_000);
