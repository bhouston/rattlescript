import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, reviewContracts, verify, verifyWithTests } from '../packages/core/src/verify.js';

// JS strings are Z3 strings over the BMP alphabet: one SMT character per
// UTF-16 code unit. Every case below would pass if a semantic detail (code
// points vs code units, clamping, negative indices, empty needles) were wrong.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-strings-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(text: string, ext = 'ts') {
  const file = join(dir, 'input' + ++id + '.' + ext);
  writeFileSync(file, text);
  return file;
}
const prelude =
  "import { ensures, requires } from '@verifyscript/core';\nimport type { int } from '@verifyscript/core';\n";
type Mode = 'float64' | 'mixed';
async function check(body: string, numericMode?: Mode) {
  const report = await verify([fixture(prelude + body)], {
    numericMode: numericMode ?? 'safe-integer',
  });
  return {
    verified: report.verified,
    messages: report.diagnostics.map((d) => d.message),
    counterexamples: report.diagnostics.map((d) => d.counterexample),
  };
}
const js = (value: string) => JSON.stringify(value);

test('a slice after the last separator is a suffix within a small solver budget', async () => {
  const file = fixture(
    prelude +
      `export function f(s: string): string {
        ensures((r: string) => s.endsWith(r));
        const dot = s.lastIndexOf('.');
        return dot >= 0 ? s.slice(dot + 1) : s;
      }`,
  );
  const report = await verify([file], { numericMode: 'safe-integer', queryResourceLimit: 50_000 });
  expect(report).toMatchObject({ verified: ['f'], diagnostics: [] });
});

test.each([
  [
    'astral literals have two code units',
    `export function f(): number { ensures((r: number) => r === 2); return '😀'.length; }`,
  ],
  [
    'astral literals keep surrogate code units',
    `export function f(): boolean { ensures((r: boolean) => r); return '😀'.charCodeAt(0) === 0xd83d && '😀'.charCodeAt(1) === 0xde00 && '😀' === '\\ud83d\\ude00'; }`,
  ],
  [
    'uppercase sorts before lowercase',
    `export function f(): boolean { ensures((r: boolean) => !r); return 'a' < 'B'; }`,
  ],
  [
    'lone surrogates order by code unit, below U+FFFF and above ASCII',
    `export function f(): boolean { ensures((r: boolean) => r); return '\\ud800' < '\\uffff' && '\\ud800' > 'z' && '\\ud83d\\ude00' < '\\uffff' && '' < '\\u0000'; }`,
  ],
  [
    'an empty needle with a large start clamps to the length',
    `export function f(s: string): number { ensures((r: number) => r === s.length); return s.indexOf('', 9007199254740991); }`,
  ],
  [
    'a negative start for indexOf clamps to zero',
    `export function f(s: string): number { ensures((r: number) => r === 0); return s.indexOf('', -5); }`,
  ],
  [
    'charAt out of range is the empty string',
    `export function f(s: string, i: number): string { requires(i < 0 || i >= s.length); ensures((r: string) => r === ''); return s.charAt(i); }`,
  ],
  [
    'slice with negative arguments counts from the end',
    `export function f(s: string): string { requires(s.length >= 3); ensures((r: string) => r.length === 2 && r === s.substring(s.length - 2, s.length)); return s.slice(-2); }`,
  ],
  [
    'slice with start after end is empty',
    `export function f(s: string, a: number, b: number): string { requires(a >= b && b >= 0); ensures((r: string) => r === ''); return s.slice(a, b); }`,
  ],
  [
    'substring swaps reversed bounds',
    `export function f(s: string): string { requires(s.length >= 4); ensures((r: string) => r === s.slice(1, 3)); return s.substring(3, 1); }`,
  ],
  [
    'substring clamps negative bounds to zero',
    `export function f(s: string): string { ensures((r: string) => r === s.slice(0, 2)); return s.substring(-7, 2); }`,
  ],
  [
    'charCodeAt is a UTF-16 code unit',
    `export function f(s: string, i: number): number { requires(0 <= i && i < s.length); ensures((r: number) => 0 <= r && r <= 65535); return s.charCodeAt(i); }`,
  ],
  [
    'startsWith and endsWith with positions',
    `export function f(s: string): boolean { ensures((r: boolean) => r === (s.length >= 3 && s[1] === 'b' && s[2] === 'c')); return s.startsWith('bc', 1) && s.endsWith('', 99) && s.endsWith('bc', 3); }`,
  ],
  [
    'includes with a start position',
    `export function f(s: string, t: string, i: number): boolean { ensures((r: boolean) => r === (s.indexOf(t, i) >= 0)); return s.includes(t, i); }`,
  ],
  [
    'replace substitutes only the first occurrence, prepending for an empty pattern',
    `export function f(): boolean { ensures((r: boolean) => r); return 'aXa'.replace('a', 'b') === 'bXa' && 'ab'.replace('', 'x') === 'xab' && 'ab'.replace('z', 'q') === 'ab'; }`,
  ],
  [
    'concatenation and template literals with string parts',
    `export function f(a: string, b: string): string { ensures((r: string) => r.length === a.length + b.length + 1 && r.startsWith(a) && r.endsWith(b)); let s = a; s += \`-\${b}\`; return s; }`,
  ],
  [
    'quantified contracts over string indices',
    `import { forall } from '@verifyscript/core';
     export function f(s: string, t: string): string { ensures((r: string) => forall(0, s.length, (i: number) => r[i] === s[i])); return s + t; }`,
  ],
  [
    'quantified contracts over the later parts of a concatenation',
    `import { forall } from '@verifyscript/core';
     export function f(s: string, t: string): string { ensures((r: string) => forall(0, t.length, (i: number) => r[s.length + 1 + i] === t[i] && r.charAt(s.length) === '-')); return s + '-' + t; }`,
  ],
  [
    'quantified preconditions over string indices',
    `import { forall } from '@verifyscript/core';
     export function f(s: string): boolean { requires(forall(0, s.length, (i: number) => s[i] === 'a')); ensures((r: boolean) => r); return s.length === 0 || s[0] === 'a'; }`,
  ],
  [
    'index loops with inferred bounds',
    `export function f(s: string): boolean { let i = 0; while (i < s.length) { if (s[i] !== 'a') return false; i = i + 1; } return true; }`,
  ],
  [
    'concatenation inside quantifiers and reduce callbacks stays pure',
    `import { forall } from '@verifyscript/core';
     export function f(xs: readonly number[], s: string, t: string): string {
       requires(forall(0, s.length, (i: number) => (s + t)[i] === s[i]));
       return xs.reduce((a: string, x: number) => a + 'x', '');
     }`,
  ],
  [
    'counted for loops over string indices',
    `export function f(s: string): boolean { for (let i = 0; i < s.length; i++) { if (s[i] !== 'a') return false; } return true; }`,
  ],
  [
    'index loops with explicit invariants',
    `import { invariant, decreases } from '@verifyscript/core';
     export function f(s: string): number {
       ensures((r: number) => 0 <= r && r <= s.length);
       let n = 0;
       let i = 0;
       while (i < s.length) {
         invariant(0 <= n && n <= i && i <= s.length);
         decreases(s.length - i);
         if (s.charCodeAt(i) === 97) n += 1;
         i += 1;
       }
       return n;
     }`,
  ],
  [
    'strict comparisons are a strict total order',
    `export function f(a: string, b: string): boolean { ensures((r: boolean) => r); return (a < b) === !(a >= b) && (a > b) === (b < a) && (a <= b || b <= a); }`,
  ],
])('verifies: %s', async (_, body) => {
  expect(await check(body)).toMatchObject({ verified: ['f'], messages: [] });
});

// Each implementation below violates its contract. Run the real function in
// Node on the solver's counterexample to confirm the model matches JavaScript.
const wrong: [string, string[], string, string, string][] = [
  // [name, params, return type, body expression, postcondition over r]
  ['a bounded slice can end before the suffix', ['s'], 'string', 's.slice(0, 1)', 's.endsWith(r)'],
  ['negative slice', ['s'], 'string', 's.slice(-2)', 'r.length === 2'],
  [
    'clamped slice',
    ['s', 'a:number', 'b:number'],
    'string',
    's.slice(a, b)',
    'a < -9 || b > 9 || a > b || r.length === b - a',
  ],
  ['empty needle', ['s', 'i:number'], 'number', "s.indexOf('', i)", 'r === i'],
  ['reversed substring', ['s', 'a:number', 'b:number'], 'string', 's.substring(a, b)', 'a <= b || r === ""'],
  ['charAt', ['s', 'i:number'], 'string', 's.charAt(i)', 'r.length === 1'],
  ['order is not by length', ['a', 'b'], 'boolean', 'a < b', 'r === a.length < b.length'],
  ['case order', ['a', 'b'], 'boolean', 'a < b', '!(a.length === 1 && b.length === 1 && a === "a") || r'],
  ['lone surrogate', ['s'], 'number', 's.length === 1 ? s.charCodeAt(0) : 0', 'r < 0xd800 || r > 0xdfff'],
  [
    'endsWith position',
    ['s', 't', 'e:number'],
    'boolean',
    's.endsWith(t, e)',
    'e < -9 || e > 9 || !r || s.endsWith(t)',
  ],
  ['includes position', ['s', 't', 'i:number'], 'boolean', 's.includes(t, i)', 'r === s.includes(t)'],
  ['first occurrence', ['s'], 'string', "s.replace('a', 'b')", '!r.includes("a")'],
  ['template', ['s'], 'string', '`<${s}>`', 'r.length === 3'],
  [
    'startsWith position',
    ['s', 't', 'i:number'],
    'boolean',
    's.startsWith(t, i)',
    'i <= 0 || i > 9 || !r || i + t.length <= s.length - 1',
  ],
];

test.each(wrong)('counterexample replays in Node: %s', async (_, params, sort, body, post) => {
  const typed = params.map((p) => (p.includes(':') ? p : p + ':string'));
  const names = params.map((p) => p.split(':')[0]!);
  // Short strings keep the model printable; the solver may otherwise pick one past the 4096-unit display limit.
  const short = names.filter((_, i) => typed[i]!.endsWith(':string')).map((n) => `${n}.length <= 64`);
  const source = `export function f(${typed.join(', ')}): ${sort} { requires(${short.join(' && ')}); ensures((r: ${sort}) => ${post}); return ${body}; }`;
  const result = await check(source);
  expect(result.verified).toEqual([]);
  expect(result.messages).toEqual(['Postcondition failed']);
  const model = result.counterexamples[0]!;
  const args = names.map((name, i) =>
    typed[i]!.endsWith(':string') ? (JSON.parse(model[name]!) as string) : Number(model[name]),
  );
  // oxlint-disable-next-line no-new-func
  const run = new Function(...names, `const r = ${body}; return [r, ${post}];`) as (...a: unknown[]) => unknown[];
  const [actual, holds] = run(...args);
  expect(holds).toBe(false);
  const shown = model.$result!;
  expect(sort === 'string' ? JSON.parse(shown) : shown).toEqual(sort === 'string' ? actual : String(actual));
});

// Small deterministic generator, including surrogates, NUL, U+FFFF and non-ASCII.
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  const units = ['a', 'b', 'A', '\ud83d', '\ude00', '\u0000', '\uffff', 'é', '\ud800', ' '];
  return {
    string: (max = 4) =>
      Array.from({ length: Math.floor(next() * (max + 1)) }, () => units[Math.floor(next() * units.length)]).join(''),
    int: () => Math.floor(next() * 13) - 6,
  };
}

test('model agrees with Node on random inputs, including surrogates', async () => {
  const gen = random(42);
  type Op = { call: string; run: (s: string, t: string, i: number, j: number) => unknown };
  const ops: Op[] = [
    { call: 's.length', run: (s) => s.length },
    { call: 's.charAt(i)', run: (s, _, i) => s.charAt(i) },
    { call: 's.indexOf(t)', run: (s, t) => s.indexOf(t) },
    { call: 's.indexOf(t, i)', run: (s, t, i) => s.indexOf(t, i) },
    { call: 's.includes(t)', run: (s, t) => s.includes(t) },
    { call: 's.includes(t, i)', run: (s, t, i) => s.includes(t, i) },
    { call: 's.startsWith(t)', run: (s, t) => s.startsWith(t) },
    { call: 's.startsWith(t, i)', run: (s, t, i) => s.startsWith(t, i) },
    { call: 's.endsWith(t)', run: (s, t) => s.endsWith(t) },
    { call: 's.endsWith(t, i)', run: (s, t, i) => s.endsWith(t, i) },
    { call: 's.slice(i)', run: (s, _, i) => s.slice(i) },
    { call: 's.slice(i, j)', run: (s, _, i, j) => s.slice(i, j) },
    // oxlint-disable-next-line typescript/no-deprecated -- compare the legacy operation with the JavaScript runtime
    { call: 's.substr(i)', run: (s, _, i) => s.substr(i) },
    // oxlint-disable-next-line typescript/no-deprecated -- compare the legacy operation with the JavaScript runtime
    { call: 's.substr(i, j)', run: (s, _, i, j) => s.substr(i, j) },
    { call: 's.substring(i)', run: (s, _, i) => s.substring(i) },
    { call: 's.substring(i, j)', run: (s, _, i, j) => s.substring(i, j) },
    { call: "s.replace(t, 'x')", run: (s, t) => s.replace(t, 'x') },
    { call: 's + t', run: (s, t) => s + t },
    { call: 's < t', run: (s, t) => s < t },
    { call: 's <= t', run: (s, t) => s <= t },
    { call: 's > t', run: (s, t) => s > t },
  ];
  const lines: string[] = [];
  const expected: string[] = [];
  ops.forEach((op, k) => {
    for (let n = 0; n < 6; n++) {
      const [s, t, i, j] = [gen.string(), gen.string(2), gen.int(), gen.int()];
      const value = op.run(s, t, i, j);
      const name = `c${k}_${n}`;
      expected.push(name);
      // Bind the inputs through a precondition so the solver, not only the
      // simplifier, must evaluate the operation.
      lines.push(
        `export function ${name}(s: string, t: string, i: int, j: int): boolean {
           requires(s === ${js(s)} && t === ${js(t)} && i === ${i} && j === ${j});
           ensures((r: boolean) => r);
           return (${op.call}) === ${typeof value === 'string' ? js(value) : String(value)};
         }`,
      );
    }
  });
  const report = await verify([fixture(prelude + lines.join('\n'))]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(expected.toSorted());
}, 60_000);

test('reads that JS would answer with undefined or NaN must be proved in range', async () => {
  for (const [call, message] of [
    ['s[i]', 'String index out of bounds'],
    ['s.charCodeAt(i)', 'String index out of bounds in charCodeAt (the result would be NaN)'],
  ]) {
    const sort = call.startsWith('s.charCodeAt') ? 'number' : 'string';
    const result = await check(`export function f(s: string, i: number): ${sort} { return ${call}; }`);
    expect(result.messages).toEqual([message]);
    const s = JSON.parse(result.counterexamples[0]!.s!) as string;
    const i = Number(result.counterexamples[0]!.i);
    // oxlint-disable-next-line no-new-func
    const actual = new Function('s', 'i', `return ${call};`)(s, i);
    expect(actual === undefined || Number.isNaN(actual)).toBe(true);
  }
  expect(
    (await check(`export function f(s: string, i: number): string { requires(0 <= i && i < s.length); return s[i]; }`))
      .verified,
  ).toEqual(['f']);
});

test('no string has a code unit above U+FFFF', async () => {
  const result = await check(
    `export function f(s: string): number { requires(s.length > 0); ensures((r: number) => r < 65535); return s.charCodeAt(0); }`,
  );
  expect(result.messages).toEqual(['Postcondition failed']);
  expect(result.counterexamples[0]).toMatchObject({ s: expect.stringMatching(/^"\\uffff/), $result: '65535' });
});

test('counterexamples print escaped JS string literals', async () => {
  const result = await check(
    `export function f(s: string): boolean { ensures((r: boolean) => !r); return s === '"\\\\\\n\\ud800é'; }`,
  );
  const shown = result.counterexamples[0]!.s!;
  expect(shown).toBe(String.raw`"\"\\\u000a\ud800\u00e9"`);
  expect(JSON.parse(shown)).toBe('"\\\n\ud800é');
});

test.each([
  ['s.codePointAt(0) === 0 ? s : s', 'String method codePointAt is unsupported'],
  ["s.localeCompare('a') === 0 ? s : s", 'String method localeCompare is unsupported'],
  [
    's.split(/(ab|c)/)[0]!',
    'Unsupported regular expression /(ab|c)/: a capturing group in split, which adds its text to the parts. Use (?:...)',
  ],
  ['s.length.toString(1)', 'Expected a number and a literal radix from 2 to 36 for toString'],
  ['s.slice()', 'Invalid argument count for String method slice'],
  ['s.trim?.()', 'Optional chaining on a method is unsupported'],
  ['s.at === s.charAt ? s : s', 'String property at is unsupported'],
  ['s.slice(1.5)', 'Only safe integer literals are supported. Try --float64'],
])('rejects %s', async (expr, message) => {
  const result = await check(`export function f(s: string): string { return ${expr}; }`);
  expect(result.verified).toEqual([]);
  expect(result.messages).toEqual([message]);
});

test('rejects for...of over a string', async () => {
  const result = await check(
    `export function f(s: string): number { let n = 0; for (const c of s) { n += 1; } return n; }`,
  );
  expect(result.messages).toEqual([
    'for...of is only supported over a readonly array parameter, a Map or Set that is a local or a parameter of a function, or a const array local. Strings, other Maps and Sets and other iterables are unsupported',
  ]);
});

test('strings work in float64 and mixed modes; inconclusive answers never verify', async () => {
  const pure = `export function f(s: string): boolean { requires(s.length > 0); ensures((r: boolean) => r === (s[0] === 'a')); return s.startsWith('a'); }`;
  for (const mode of ['float64', 'mixed'] as const) expect((await check(pure, mode)).verified).toEqual(['f']);
  const indexed = `export function f(s: string, i: int): number { requires(0 <= i && i < s.length); ensures((r: number) => r <= 65535); return s.charCodeAt(i); }`;
  expect((await check(indexed, 'mixed')).verified).toEqual(['f']);
  // A quantified string query that Z3 cannot settle within the limit is reported, not verified.
  const report = await verify(
    [
      fixture(
        prelude +
          `import { forall } from '@verifyscript/core';
           export function f(s: string): boolean { requires(forall(0, s.length, (i: number) => s[i] === 'a')); ensures((r: boolean) => r); return !s.includes('b'); }`,
      ),
    ],
    { queryResourceLimit: 100_000 },
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([expect.stringMatching(/^Inconclusive solver result for /)]);
}, 30_000);

test('JSDoc contracts accept string literals but not tag markers inside them', async () => {
  const ok = fixture(
    `/**
 * @param {string} s
 * @returns {string}
 * @ensures result === "<" + s + ">" && result[0] === '<'
 * @ensures result !== "a\\"); x("
 */
export function wrap(s) {
  return '<' + s + '>';
}
`,
    'js',
  );
  expect(await verify([ok])).toEqual({ verified: ['wrap'], diagnostics: [] });
  const tag = fixture(
    `/**
 * @param {string} s
 * @returns {string}
 * @ensures result !== "a @b"
 */
export function wrap(s) {
  return s;
}
`,
    'js',
  );
  expect((await verify([tag])).diagnostics.map((d) => d.message)).toEqual([
    'Expected one expression on one line after @ensures. Put notes above the tags, and split a long condition into several @ensures tags. In a string, write an at sign after a space or in {@link as \\x40',
  ]);
});

describe.each([false, true])('an at sign in a string of a contract, isolated: %s', (isolated) => {
  const check = async (post: string, body: string, method = false) => {
    const doc = `/**\n * @param {string} name\n * @returns {string}\n * @ensures ${post}\n */\n`;
    const fn = `tag(name) { ${body} }`;
    const code = method ? `export class A {\n${doc}${fn}\n}` : `${doc}export function ${fn}`;
    const { verified, diagnostics } = await verify([fixture(code, 'js')], { isolated });
    return { verified, problems: diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`) };
  };

  test.each([
    ["result.includes('@')", "return name + '@';"],
    ["result === '@user' + name", "return '@user' + name;"],
    ["result === '@' + name + ' @ '", "return '@' + name + ' @ ';"],
    ['result === `@${name}@b`', "return '@' + name + '@b';"],
    ['/^@[a-z]@$/.test(result)', "return '@a@';"],
    ["result === ' \\x40b'", "return ' @b';"],
    ["at: result === '@b: c'", "return '@b: c';"],
  ])('proves %s and rejects another result', async (post, body) => {
    expect(await check(post, body)).toEqual({ verified: ['tag'], problems: [] });
    const { verified, problems } = await check(post, "return name + '#';");
    expect(verified).toEqual([]);
    expect(problems).toEqual([expect.stringMatching(/^4:\d+ Postcondition failed/)]);
  });

  test('checks a method', async () => {
    expect((await check("result.includes('@')", "return name + '@';", true)).verified).toEqual(['A.tag']);
    expect((await check("result.includes('@')", 'return name;', true)).problems).toEqual([
      expect.stringContaining('Postcondition failed'),
    ]);
  });

  test('still reads a second tag on the line', async () => {
    // The precondition that the tag states makes the postcondition true.
    const post = "result === '@' @requires name === '@'";
    expect(await check(post, 'return name;')).toEqual({ verified: ['tag'], problems: [] });
    const { verified, problems } = await check("result === '@' @ensures result === 'b'", "return '@';");
    expect(verified).toEqual([]);
    expect(problems).toEqual([expect.stringContaining('Postcondition failed')]);
  });

  test.each(["result !== 'a @b'", "result !== 'a @ensures true'", "result !== '{@link b}'", '!/ @b/.test(result)'])(
    'rejects %s, which TypeScript splits',
    async (post) => {
      const { verified, problems } = await check(post, 'return name;');
      expect(verified).toEqual([]);
      expect(problems.join()).toMatch(/^4:4 Expected one expression on one line after @ensures.* as \\x40/);
    },
  );
});

test('native modules emit string code unchanged and guard exported string arguments', async () => {
  const file = fixture(
    `export function greet(name: string): string
  requires name.length > 0 && name[0] !== " " && !name.includes("\\\\");
  ensures result.startsWith("Hi, ") && result.length === name.length + 4;
  ensures result === \`Hi, \${name}\` && \`\${name}\${result}\`.length === 2 * name.length + 4;
{
  const greeting = \`Hi, \${name}\`;
  return greeting;
}
`,
    'vts',
  );
  const { diagnostics, outputs } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { javascript } = outputs[0]!;
  expect(javascript).toContain('const greeting = `Hi, ${name}`;');
  expect(javascript).toContain('typeof name === "string"');
  const module = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript));
  expect(module.greet('Ada')).toBe('Hi, Ada');
  expect(() => module.greet(1)).toThrow('invalid argument name');
  expect(() => module.greet('a\\b')).toThrow('precondition failed');
  expect(() => module.greet('')).toThrow('precondition failed');
  expect(() => module.greet(' x')).toThrow('precondition failed');
});

test('string refinements in native modules', async () => {
  const file = fixture(
    `type Name = string where nonEmpty;
spec function nonEmpty(s: string): boolean {
  return s.length > 0;
}

export function initial(name: Name): string
  ensures result.length === 1;
{
  return name[0];
}
`,
    'vts',
  );
  expect(await verify([file])).toEqual({ verified: ['nonEmpty', 'initial'], diagnostics: [] });
});

test('generated regression tests pass string counterexamples as literals', async () => {
  const file = fixture(
    prelude + `export function f(s: string): string { ensures((r: string) => r.length === 2); return s.slice(-2); }`,
  );
  const { tests } = await verifyWithTests([file], join(dir, 'regression.test.mjs'));
  expect(tests).toMatch(/subject0\("[^"]*"\)/);
  expect(tests).toContain('(result.length === 2)');
});

test('generated tests render string operations and skip unprintable witnesses', async () => {
  const file = fixture(
    prelude +
      `export function f(s: string): string { requires(s.length > 0); ensures((r: string) => r.length < s.length && r[0] === s.slice(0, 1)); return s; }
       export function g(s: string): boolean { requires(s.length > 5000); ensures((r: boolean) => r); return s.length < 5000; }`,
  );
  const { tests, diagnostics, generation } = await verifyWithTests([file], join(dir, 'regression2.test.mjs'));
  expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
  expect(diagnostics[1]!.counterexample!.s).toBe('<string of length 5001>');
  expect(tests).toContain('((result.length < "');
  expect(tests).toContain('result[0] === "');
  expect(tests).toContain('.slice(0, 1)');
  expect(generation.reasons.map((r) => r.reason)).toEqual(['unsupported-input']);
});

test('contract review proposes string replacements', async () => {
  const file = fixture(
    prelude +
      `export function f(s: string): string { ensures((r: string) => r.length <= s.length); return s.slice(1); }`,
  );
  const report = await reviewContracts([file]);
  expect(report.review.map((c) => [c.replacement, c.status])).toEqual([
    ['""', 'allowed'],
    ['"a"', 'rejected'],
    ['s', 'allowed'],
  ]);
});

test('reports a counterexample whose string the model leaves symbolic', async () => {
  const file = fixture(`/**
 * @requires xs.length === 2 && xs[0] === 2 && xs[1] === 4
 * @ensures result !== "-vip"
 */
export function tail(xs: readonly int[]): string {
  return (xs.every((x) => x < x) ? "ab" : "a-vip").slice(1);
}`);
  writeFileSync(file, "import type { int } from '@verifyscript/core';\n" + readFileSync(file, 'utf8'));
  const report = await verify([file], { numericMode: 'float64' });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { $result: expect.stringMatching(/^(<string.*>|"-vip")$/) } },
  ]);
});

test('a character of a concatenation is not taken from the wrong part', async () => {
  const body = (claim: string) =>
    `export function f(s: string, t: string, i: number): string { requires(Number.isSafeInteger(i)); ensures((r: string) => r === ${claim}); return (s + t).charAt(i); }`;
  expect((await check(body('s.charAt(i)'))).verified).toEqual([]);
  expect((await check(body('t.charAt(i - s.length)'))).verified).toEqual([]);
  expect((await check(body('(i < s.length ? s.charAt(i) : t.charAt(i - s.length))'))).verified).toEqual(['f']);
});

// A sum of lengths stays far below 2^53, so it is exact.
test.each([
  ['true', "('#' + a).length === a.length + 1", true],
  ['true', "('(' + a + ', ' + b + ')').length === a.length + b.length + 4", true],
  ['true', '(a + b).length === a.length + b.length + 1', false],
  ['a.length + 1 === b.length', 'b.length - 1 === a.length', true],
  ['a.length + 2 > b.length', 'a.length + 1 >= b.length', true],
  ['a.length + 2 > b.length', 'a.length >= b.length', false],
  ['a.length === 4294967295', 'a.length + 1 > a.length', true],
  ['a.length === 4294967295', 'a.length + 2 !== a.length + 1', true],
  ['a.length === 4294967295 && b.length === 4294967293', 'a.length + 2 - b.length !== 3', true],
  ['a.length === 4294967295 && b.length === 4294967293', 'a.length + 2 - b.length !== 4', false],
])('compares sums of lengths in float64 mode: %s, %s', async (requires, ensures, holds) => {
  const { verified, messages } = await check(
    `export function f(a: string, b: string): void { requires(${requires}); ensures(() => ${ensures}); }`,
    'float64',
  );
  expect({ verified, messages }).toEqual(
    holds ? { verified: ['f'], messages: [] } : { verified: [], messages: ['Postcondition failed'] },
  );
});

test('a formatted flag still contains its name when a helper wraps the whole token', async () => {
  // clidoc's renderFlagUsage can pass a concatenation through a helper with
  // only a containment guarantee. The result need not equal the token.
  const file = fixture(`type FlagItemObject = {
  name: string;
  type: 'string'|'boolean'|'integer'|'number';
  variadic?: boolean;
  minItems?: number;
  required?: boolean;
  hint?: string;
}
/**
 * @ensures result.startsWith('<') && result.endsWith('>')
 * @ensures hint !== undefined || result === '<' + name + '>'
 */
function placeholder(name: string, hint?: string): string {
  const value = hint?.trim();
  if (value?.startsWith('<') && value.endsWith('>')) return value;
  return \`<\${value || name}>\`;
}
/**
 * @ensures result.endsWith(']...') && result.includes(token)
 * @ensures !required || result.startsWith(token + ' ')
 * @ensures required || result.startsWith('[')
 */
function repeatable(token: string, required: boolean): string {
  return required ? \`\${token} [\${token}]...\` : \`[\${token}]...\`;
}
/**
 * @ensures result.includes('--' + flag.name)
 * @ensures !flag.required || result.startsWith('--')
 * @ensures !flag.variadic || result.endsWith(']...')
 * @ensures flag.type !== 'boolean' || flag.variadic || !flag.required || result === '--' + flag.name
 */
function renderFlagUsage(
  flag: Pick<FlagItemObject, 'name' | 'type' | 'hint' | 'required' | 'minItems' | 'variadic'>,
): string {
  const token = \`--\${flag.name}\${flag.type === 'boolean' ? '' : \` \${placeholder(flag.name, flag.hint)}\`}\`;
  const required = Boolean(flag.required) || (flag.minItems ?? 0) > 0;
  if (flag.variadic) return repeatable(token, required);
  return required ? token : \`[\${token}]\`;
}
`);
  const report = await verify([file], { contractsOnly: true, queryResourceLimit: 250_000 });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('renderFlagUsage');
}, 120_000);

test('containing both parts does not imply containing their concatenation', async () => {
  const file = fixture(`/**
   * @requires s.includes(a) && s.includes(b)
   * @ensures result.includes(a+b)
   */
  export function join(s:string,a:string,b:string):string {return s;}`);
  expect((await verify([file])).diagnostics[0]?.message).toBe('Postcondition failed');
});

test('constructor.name of a primitive value is the name of its built-in constructor', async () => {
  const report = await check(`
/** @ensures result === 'String' */
export function text(x: string): string { return x.constructor.name; }
/** @ensures result === 'BigInt' */
export function big(x: bigint): string { return x.constructor.name; }
/** @ensures result === 'Boolean' */
export function flag(x: boolean): string { return x.constructor.name; }
/** @ensures result === 'got Number' */
export function number(x: number): string { return \`got \${x.constructor.name}\`; }
/** @ensures result === 'String' */
export function guarded(x: string | null): string { return x === null ? 'String' : x.constructor.name; }
/** @ensures result === 'Number' */
export function wrong(x: string): string { return x.constructor.name; }
/** @ensures result === 'String' */
export function either(x: string | number): string { return x.constructor.name; }
/** @ensures result === 'String' */
export function absent(x: string | undefined): string | undefined { return x?.constructor.name; }
/** @ensures result === 'Date' */
export function date(x: Date): string { return x.constructor.name; }
`);
  expect(report.verified).toEqual(['text', 'big', 'flag', 'number', 'guarded']);
  expect(report.messages).toHaveLength(4);
  expect(report.messages).toContain('Postcondition failed');
});

test.each(["Object.defineProperty(String, 'name', { value: 'x' });", 'String.prototype.constructor = Map;'])(
  'a changed constructor has no known name: %s',
  async (change) => {
    const code =
      "/** @ensures result === 'String' */\nexport function f(x: string): string { return x.constructor.name; }\n";
    const report = await check(code + change);
    expect(report.verified).toEqual([]);
    expect(report.messages.join()).toContain('constructor may be replaced');
  },
);

test('a backwards scan leaves no newline in the suffix', async () => {
  const scan = (newline: number) =>
    check(`
    /** @ensures 0 <= result && result <= s.length
     * @ensures !s.slice(result).includes("\\n") */
    export function start(s: string): number {
      /** @invariant -1 <= i && i < s.length
       * @invariant !s.slice(i + 1).includes("\\n")
       * @decreases i + 1 */
      for (let i = s.length - 1; i >= 0; i--) {
        const unit = s.charCodeAt(i);
        if (unit === ${newline} || unit === 13 || unit === 8232 || unit === 8233) return i + 1;
      }
      return 0;
    }`);
  const good = await scan(10);
  expect(good.verified, JSON.stringify(good.messages)).toEqual(['start']);
  const bad = await scan(11);
  expect(bad.messages.join()).toMatch(/Loop invariant not preserved/);
  expect(bad.counterexamples.some(Boolean)).toBe(true);
});
