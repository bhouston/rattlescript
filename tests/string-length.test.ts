import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { createVerificationSession, verify } from '../packages/core/src/index.js';

// A string has fewer than 2^32 characters. A longer one throws, so code after it does not run, but a contract, a lemma
// or a ghost can name one.
const root = mkdtempSync(join(tmpdir(), 'verifyscript-string-length-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;
async function check(code: string, ext = 'ts', options = {}) {
  const path = join(root, `s${id++}.${ext}`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], options);
  return { verified, diagnostics, messages: diagnostics.map((d) => d.message) };
}
const max = 2 ** 32 - 1;
/** The largest length of `s` for which `s.repeat(100)` is not too long, and so a false claim about every `s`. */
const short = Math.floor(max / 100);
/** For a false claim whose counterexample is a string that Z3 does not find. */
const quick = { queryResourceLimit: 200_000 };
const never = 'Every permitted input throws, so the postconditions say nothing';

/** A postcondition that holds, one that does not, and arguments for which Node.js agrees. */
const twins: { of: string; type: string; body: string; right: string; wrong: string; args: Record<string, unknown> }[] =
  [
    {
      of: 'a parameter',
      type: 's: string',
      body: 's.length + 10',
      right: 'result === s.length + 10',
      wrong: 'result > 10',
      args: { s: '' },
    },
    {
      of: 'an optional field',
      type: 'b: { readonly s?: string }',
      body: "(b.s ?? '').length + 10",
      right: 'result >= 10',
      wrong: 'result > 10',
      args: { b: {} },
    },
    {
      of: 'an element',
      type: 'xs: readonly string[]',
      body: 'xs.length > 0 ? xs[0].length + 10 : 10',
      right: 'result >= 10',
      wrong: 'result > 10',
      args: { xs: [''] },
    },
    {
      of: 'an element in a callback',
      type: 'xs: readonly string[]',
      body: 'xs.every((x) => x.length + 10 > 10) ? 1 : 0',
      right: "result === 0 || !xs.includes('')",
      wrong: 'result === 1',
      args: { xs: [''] },
    },
    {
      of: 'a value of a Map',
      type: 'm: ReadonlyMap<string, string>',
      body: "(m.get('a') ?? '').length + 10",
      right: 'result >= 10',
      wrong: 'result > 10',
      args: { m: new Map([['a', '']]) },
    },
    {
      of: 'a concatenation',
      type: 's: string, t: string',
      body: "('<' + s + t + '>').length + 10",
      right: 'result === s.length + t.length + 12',
      wrong: 'result > s.length + t.length + 12',
      args: { s: '', t: '' },
    },
    {
      of: 'repeat',
      type: 'b: boolean',
      body: "'ab'.repeat(b ? 200 : 101).length + 10",
      right: 'result === (b ? 410 : 212)',
      wrong: 'result > 212',
      args: { b: false },
    },
    {
      of: 'padEnd',
      type: 's: string',
      body: "s.padEnd(20, '-').length + 10",
      right: 'result >= 30 && result >= s.length + 10',
      wrong: 'result > 30',
      args: { s: '' },
    },
    {
      of: 'replaceAll',
      type: 's: string, t: string',
      body: "s.replaceAll('a', t).length + 10",
      right: 'result >= 10',
      wrong: 'result > 10',
      args: { s: 'a', t: '' },
    },
    {
      of: 'upper case',
      type: 's: string',
      body: 's.toUpperCase().length + 10',
      right: 'result >= 10',
      wrong: 'result > 10',
      args: { s: '' },
    },
  ];
test.each(twins)('a length plus 10 is a safe integer for $of', async ({ type, body, right, wrong, args }) => {
  const claim = (ensures: string) =>
    check(`/** @ensures ${ensures} */\nexport function f(${type}): number { return ${body}; }`);
  expect(await claim(right)).toMatchObject({ verified: ['f'], messages: [] });
  expect(await claim(wrong)).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  const node = (ensures: string) =>
    new Function(...Object.keys(args), `const result = ${body}; return ${ensures};`)(...Object.values(args));
  expect([node(right), node(wrong)]).toEqual([true, false]);
});

test('a local that starts with a length stays an integer', async () => {
  const code = (claim: string) => `/** @ensures ${claim} */
    export function f(s: string): number { let n = s.length; n += 10; return n; }`;
  expect((await check(code('result === s.length + 10 && result < 2 ** 32 + 10'))).verified).toEqual(['f']);
  expect((await check(code('result === s.length + 9'))).verified).toEqual([]);
});

test('wraps a text in color codes, as es-toolkit does', async () => {
  const code = (n: number) => `
    function wrapAnsi(open: string, close: string, text: string): string {
      if (text.includes(close)) text = text.replaceAll(close, close + open);
      return open + text + close;
    }
    function wrapAnsiBg(open: string, close: string, text: string): string {
      if (text.includes(close)) text = text.replaceAll(close, close + open);
      if (text.includes('\\n')) text = text.replaceAll(/\\r?\\n/g, (match) => close + match + open);
      return open + text + close;
    }
    /** @ensures result.length >= text.length + ${n} */
    export function yellow(text: string): string { return wrapAnsi('\\x1b[33m', '\\x1b[39m', text); }
    /** @ensures result.length >= text.length + ${n + 1} */
    export function bgYellowBright(text: string): string { return wrapAnsiBg('\\x1b[103m', '\\x1b[49m', text); }`;
  const good = await check(code(10));
  expect(good.messages).toEqual([]);
  expect(good.verified).toEqual(expect.arrayContaining(['yellow', 'bgYellowBright']));
  const bad = await check(code(11));
  expect(bad.messages).toEqual(['Postcondition failed', 'Postcondition failed']);
  expect(bad.diagnostics[0]!.counterexample!.text).toMatch(/^"/);
});

test('a replacement makes a text shorter if it can be shorter than the match', async () => {
  const claim = (pattern: string, value: string) =>
    `/** @ensures result.length >= s.length */\nexport function f(s: string, t: string): string { return s.replaceAll(${pattern}, ${value}); }`;
  expect((await check(claim('t', "t + '-'"))).verified).toEqual([]);
  expect((await check(claim('t', 't'))).verified).toEqual([]);
  expect((await check(claim("'ab'", 't'))).verified).toEqual([]);
  // `$` can be in `t`, and `$$` gives one character.
  expect('ab'.replaceAll('ab', '$$').length).toBe(1);
  expect((await check(claim("'ab'", '(m) => t + m'))).verified).toEqual(['f']);
  for (const drops of ["(m) => ''", '(m) => t', '() => t', '(m) => m.slice(1)', '(m) => m.slice(1) + t'])
    expect((await check(claim("'ab'", drops))).messages).toEqual([
      expect.stringMatching(/^A function as the replacement/),
    ]);
});

test('the limit is the one of arrays, and no smaller', async () => {
  const claim = (ensures: string, value = '1') =>
    check(`/** @ensures ${ensures} */\nexport function f(s: string): number { return ${value}; }`);
  expect((await claim(`s.length <= ${max}`)).verified).toEqual(['f']);
  expect((await claim(`s.length < ${max}`)).verified).toEqual([]);
  expect((await claim('result === s.length', "s.split('').length")).verified).toEqual(['f']);
  expect((await claim('result === s.length', 's.length >>> 0')).verified).toEqual(['f']);
  expect((await claim('s.toUpperCase().length + (s + s).length + s.slice(1).length >= 0')).verified).toEqual(['f']);
  expect((await claim('result >= 0', 's.length | 0')).diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { s: expect.stringMatching(/^<string of length \d{10}>$/) } },
  ]);
});

describe('a string that is too long', () => {
  test('cannot make a false contract hold', async () => {
    const { verified, messages } = await check(`import type { int } from '@verifyscript/core';
      /** @ensures false */
      export function constant(): string { return 'ab'.repeat(${2 ** 40}); }
      /** @requires s.length >= ${2 ** 31}\n * @ensures false */
      export function sum(s: string): string { return s + s; }
      /** @requires n >= 0\n * @ensures result.length === n */
      export function dashes(n: int): string { return '-'.repeat(n); }
      /** @ensures false */
      export function caller(): number { dashes(${2 ** 40}); return 4; }`);
    expect(verified).toEqual(['dashes']);
    expect(messages).toEqual(Array.from({ length: 3 }, () => 'Postcondition failed'));
  });
  test('is an error where the length is read and every input makes one', async () => {
    const { verified, messages } = await check(`import type { int } from '@verifyscript/core';
      /** @ensures false */
      export function constant(): number { return 'ab'.repeat(${2 ** 40}).length; }
      /** @requires n >= ${2 ** 31}\n * @ensures false */
      export function count(n: int): number { return 'ab'.repeat(n).length; }
      /** @requires n >= ${2 ** 32}\n * @ensures false */
      export function padded(s: string, n: int): number { return s.padEnd(n).length; }
      /** @requires s.length >= ${2 ** 31}\n * @ensures false */
      export function sum(s: string): number { return (s + s).length; }
      /** @requires n >= 0\n * @ensures result.length === n */
      export function dashes(n: int): string { return '-'.repeat(n); }
      /** @ensures false */
      export function caller(): number { return dashes(${2 ** 40}).length; }
      /** @requires s.length > ${max}\n * @ensures false */
      export function input(s: string): number { return 1; }`);
    expect(verified).toEqual(['dashes']);
    expect(messages.toSorted()).toEqual([...Array.from({ length: 5 }, () => never), 'Unsatisfiable preconditions']);
  });
  test('says something about the code after it, and nothing about another path', async () => {
    const code = `/** @ensures s.length < ${2 ** 31} */
      export function after(s: string): number { return (s + s).length; }
      /** @ensures s.length < ${2 ** 31} */
      export function branch(s: string, b: boolean): number { return b ? (s + s).length : 0; }
      /** @ensures (s + s).length >= 0 && s.length < ${2 ** 31} */
      export function returned(s: string, b: boolean): string { if (b) return s + s; return ''; }`;
    expect((await check(code, 'ts', quick)).verified).toEqual(['after']);
  });
  test('says nothing where an assertion calls a function', async () => {
    const code = `function id(s: string): string ensures result === s; { return s; }
      function same(s: string): string { return s; }
      export function known(s: string): int { assert id(s) === s; return 1; }
      export function summary(s: string): int ensures s.length <= ${short}; { assert id(s.repeat(100)).length >= 0; return 1; }
      export function inlined(s: string): int ensures s.length <= ${short}; { assert same(s.repeat(100)).length >= 0; return 1; }`;
    const { verified, messages } = await check(code, 'vts');
    expect(verified).toEqual(['id', 'same', 'known']);
    expect(messages).toEqual(['Postcondition failed', 'Postcondition failed']);
    const made = `function dup(s: string): string ensures result === s.repeat(100); { return s.repeat(100); }
      export function result(s: string): int ensures s.length <= ${short}; { assert dup(s).length >= 0; return 1; }
      export function equal(s: string): int ensures s.length <= ${short}; { const n = s.length; assert dup(s).length === 100 * n; return 1; }
      export function runs(s: string): int ensures s.length <= ${short}; { const t = dup(s); return t.length >= 0 ? 1 : 0; }`;
    expect((await check(made, 'vts')).verified).toEqual(['dup', 'runs']);
    // `size` holds only because it throws for a longer text.
    const limited = `function dup(s: string): string ensures result === s.repeat(100); { return s.repeat(100); }
      function size(s: string): int ensures s.length <= ${short}; { return s.repeat(100).length; }
      function calls(s: string): int { return size(s); }
      export function a(s: string): int { assert dup(s).length >= 0; return 1; }
      export function b(s: string): int { assert size(s) >= 0; return 1; }
      export function c(s: string): int { assert calls(s) >= 0; return 1; }
      export function e(s: string): int { const n = size(s); assert n === n; return 1; }`;
    const report = await check(limited, 'vts');
    expect(report.verified).toEqual(['dup', 'size', 'calls', 'a', 'e']);
    const refused = (name: string) =>
      `Only code that runs can call ${name}, which throws if a string or an array gets too long. An assertion can use a const with the result`;
    expect(report.messages).toEqual(['size', 'calls'].map(refused));
  });
  test('says nothing where a build erases what makes it', async () => {
    // Each claim would hold for every `n` if JavaScript threw there for more than 2^53 - 1 characters.
    const lemmas = `lemma function short(n: int): void
        requires n >= 0;
        ensures 'ab'.repeat(n).length <= 9007199254740991;
      {}
      lemma function known(s: string): void ensures s.length <= 9007199254740991; {}
      lemma function twice(s: string): void ensures s.length <= 4503599627370495; { known(s + s); }`;
    expect(await check(lemmas, 'vts', quick)).toMatchObject({
      verified: ['known'],
      messages: ['Postcondition failed', 'Postcondition failed'],
    });
    const functions = `function dup(s: string): string ensures result === s + s; { return s + s; }
      function size(s: string): int ensures result === s.length; { return s.length; }`;
    for (const body of [
      "assert 'ab'.repeat(n).length >= 0;",
      "ghost const s = 'ab'.repeat(n); assert s.length >= 0;",
      "assert dup('a'.repeat(n)).length >= 0;",
      "assert size('ab'.repeat(n)) === 2 * n;",
    ]) {
      const claim = (ensures: string) => `${functions}
        export function f(n: int): int requires n >= 0; ensures ${ensures}; { ${body} return 1; }`;
      expect((await check(claim('n <= 4503599627370495'), 'vts', quick)).verified).toEqual(['dup', 'size']);
    }
    const right = `${functions}
      export function f(s: string): int { assert dup(s).length === 2 * size(s); return 1; }`;
    expect((await check(right, 'vts')).verified).toEqual(['dup', 'size', 'f']);
  });
  test('says nothing where an assertion calls a function that throws for it', async () => {
    // Each function is right, because it does not return for larger arguments.
    const loop = `function f(n: int): int requires n >= 0; ensures n < 4294967296; ensures result >= 0;
      { let s = ''; let i = 0;
        while (i < n) invariant 0 <= i && i <= n; invariant s.length === i; decreases n - i; { s = s + 'a'; i = i + 1; }
        return s.length; }`;
    const split = `function f(s: string): int ensures s.length <= 4294967295; ensures result === s.length;
      { return s.split('').length; }`;
    const spread = `function f(a: readonly int[], b: readonly int[]): int
      ensures result === a.length + b.length; ensures result <= 4294967295;
      { const c = [...a, ...b]; return c.length; }`;
    for (const [code, params, args, requires] of [
      [loop, 'n: int', 'n', 'requires n >= 0;'],
      [split, 's: string', 's', ''],
      [spread, 'a: readonly int[], b: readonly int[]', 'a, b', ''],
    ]) {
      const { verified, messages } = await check(
        `${code}
        export function erased(${params}): int ${requires} { assert f(${args}) >= 0; return 1; }
        export function runs(${params}): int ${requires} { const m = f(${args}); assert m >= 0; return 1; }`,
        'vts',
      );
      expect(verified).toEqual(['f', 'runs']);
      expect(messages).toEqual([expect.stringMatching(/^Only code that runs can call f, which throws/)]);
    }
  });
  test('says nothing where an assertion calls a closure that makes it', async () => {
    const { verified, messages, diagnostics } = await check(
      `import type { int } from '@verifyscript/core';
      /** @pure g
       * @ensures result === g(s).length */
      export function size(g: (s: string) => string, s: string): int { return g(s).length; }
      /** @requires n >= 0
       * @ensures n <= 4503599627370495 */
      export function called(n: int): int {
        const make = (k: int): string => 'ab'.repeat(k);
        /** @assert make(n).length >= 0 */
        return 1;
      }
      /** @requires n >= 0
       * @ensures n <= 4503599627370495 */
      export function runs(n: int): int {
        const make = (k: int): string => 'ab'.repeat(k);
        return make(n).length >= 0 ? 1 : 0;
      }
      /** @ensures s.length <= 4503599627370495 */
      export function passed(s: string): int {
        /** @assert size((t) => t + s, s) >= 0 */
        return 1;
      }
      /** @ensures s.length <= 4503599627370495 */
      export function kept(s: string): int {
        const twice = (t: string): string => t + s;
        const n = size(twice, s);
        return n >= 0 ? 1 : 0;
      }`,
      'ts',
      quick,
    );
    expect(verified).toEqual(['size', 'runs', 'kept']);
    expect(messages).toEqual([
      'Postcondition failed',
      expect.stringMatching(/^Only code that runs can call size, which throws/),
    ]);
    // The assertion does not leave out an n for which the text is too long.
    expect(Number(diagnostics[0]!.counterexample!.n)).toBeGreaterThan(4503599627370495);
  });
  test.each([
    ['unknown', "typeof value === 'number'", 'return key;'],
    ['string | null', 'value === null', 'return null;'],
  ])('is not possible in a value of type %s that is no string', async (type, claim, body) => {
    const { verified, messages } = await check(`
      /** @ensures ${claim.replace('value', 'result')} */
      export function read(key: number): ${type} { ${body} }
      /** @ensures implies(${claim}, result === 1) */
      export function kind(value: ${type}): number { return ${claim} ? 1 : 0; }
      /** @ensures result === 1 */
      export function one(key: number): number { return kind(read(key)); }
      /** @ensures result === 2 */
      export function use(key: number): number {
        /** @assert one(key) === 1 */
        return 2;
      }`);
    expect(messages).toEqual([]);
    expect(verified).toEqual(['read', 'kind', 'one', 'use']);
  });
  test('takes few steps where the proof needs the limit', async () => {
    let steps = 0;
    const { verified } = await check(
      `import type { int } from '@verifyscript/core';
      /** @requires n >= 0
       * @ensures result.length === 2 * n */
      export function f(n: int): string { return 'ab'.repeat(n); }`,
      'ts',
      { onQuery: ({ resources }: { resources: number }) => (steps += resources) },
    );
    expect(verified).toEqual(['f']);
    expect(steps).toBeLessThan(500_000);
  });
  test('is known for the text of a number', async () => {
    const asked: string[] = [];
    const { verified } = await check(
      `import type { int } from '@verifyscript/core';
      /** @requires Number.isSafeInteger(n) && n >= 10
       * @ensures result >= 0 */
      export function plain(n: number): number { const k = n + ''; return k.length; }
      /** @ensures result >= 3 && result <= 35 */
      export function two(a: int, b: int): int { const k = \`\${a}-\${b}\`; return k.length; }
      /** @requires typeof x === 'number' && Number.isSafeInteger(x) && x >= 10
       * @ensures result >= 0 */
      export function mixed(x: string | number): number { const k = x + ''; return k.length; }
      /** @ensures result === 1 */
      export function use(a: int, b: int): int {
        /** @assert two(a, b) >= 3 */
        return 1;
      }`,
      'ts',
      { onQuery: ({ message }: { message: string }) => asked.push(message) },
    );
    expect(verified).toEqual(['plain', 'two', 'mixed', 'use']);
    expect(asked).not.toContain(never);
  });
  test('is not known for the text of a bigint, also where a number has the same value', async () => {
    const { verified } = await check(`import type { int } from '@verifyscript/core';
      /** @requires n > 0n
       * @ensures \`\${n * n}\`.length <= 9007199254740989 */
      export function f(n: bigint): int {
        /** @assert (n * n < 10n ? \`\${Number(n * n)}\`.length : 0) >= 0 && \`\${n * n}-\`.length >= 0 */
        return 1;
      }
      /** @requires n >= 0
       * @ensures result >= 0 */
      export function digits(n: int): int { let s = ''; for (let i = 0; i < n; i++) s += i; return s.length; }
      /** @requires n >= 0
       * @ensures n <= 9007199254740990 */
      export function g(n: int): int {
        /** @assert digits(n) >= 0 */
        return 1;
      }`);
    expect(verified).toEqual(['digits']);
  });
  test('is not needed for what holds without the limit', async () => {
    const { verified, messages } = await check(`import type { int } from '@verifyscript/core';
      /** @requires n >= 0\n * @ensures result.length === n */
      export function dashes(n: int): string { return '-'.repeat(n); }
      /** @requires n >= 0\n * @ensures result.length === n && n < 2 ** 32 */
      export function limited(n: int): string { const s = '-'.repeat(n); return s.length >= 0 ? s : ''; }
      /** @requires x >= 1 && x <= 2 && y >= 1 && y <= 2\n * @ensures result === 5 */
      export function free(x: number, y: number): number { return dashes(x + y < 2 ? 2 ** 40 : 5).length; }
      /** @requires x >= 1 && x <= 2 && y >= 1 && y <= 2\n * @ensures result === 5 */
      export function needs(x: number, y: number): number { return limited(x + y < 2 ? 2 ** 40 : 5).length; }
      /** @ensures false */
      export function wrong(): number { return limited(2 ** 40).length; }
      /** @ensures result === -1 */
      function ignores(): number { limited(2 ** 40); return 1; }`);
    expect(verified).toEqual(['dashes', 'limited', 'free', 'needs']);
    expect(messages).toEqual([never, never]);
    // A number that leaves the integers does not need it either.
    const float = (claim: string, requires = '') => `function size(s: string): int { return s.length; }
export function f(s: string): number
  ${requires}
  ensures result === 9007199254740992${claim};
{ let n = 9007199254740991; n += 1; n += 1; return size(s) >= 0 && s.length >= 0 ? n : 0; }
export function asserts(s: string): number
  ${requires}
{ const m = 1; assert f(s) >= 0; return m; }`;
    const run = async (code: string) => (await check(code, 'vts')).verified;
    expect(await run(float(''))).toEqual(['size', 'f', 'asserts']);
    expect(await run(float('', 'requires s.length < 10;'))).toEqual(['size', 'f', 'asserts']);
    expect(await run(float(' && s.length < 4294967296'))).toEqual(['size', 'f']);
  });
  test('is found again in a session', async () => {
    const path = join(root, 'session.ts');
    const code = (ensures: string) => `import type { int } from '@verifyscript/core';
      /** @requires n >= 0\n * @ensures result === n && n < 2 ** 32 */
      function limited(n: int): int { return '-'.repeat(n).length; }
      /** @ensures ${ensures} */
      export function caller(): number { return limited(2 ** 40); }`;
    const session = createVerificationSession();
    for (const [ensures, message] of [
      ['result === 1', never],
      ['false', never],
    ]) {
      writeFileSync(path, code(ensures!));
      const { verified, diagnostics } = await session.verify([path]);
      expect([verified, diagnostics.map((d) => d.message)]).toEqual([['limited'], [message]]);
    }
  });
  test('is found again in a session together with a number that leaves the integers', async () => {
    const path = join(root, 'both.vts');
    const code = (claim: string, body: string) => `function both(s: string): number
  ensures s.length < 4294967296;
  ensures result === 9007199254740992;
{ let n = 9007199254740991; n += 1; n += 1; return s.length + 10 > 5 ? n : 0; }
export function caller(s: string): number
  ensures ${claim};
{ ${body} }`;
    const session = createVerificationSession();
    const run = async (claim: string, body: string) => {
      writeFileSync(path, code(claim, body));
      const { verified, diagnostics, reused } = await session.verify([path]);
      const fresh = await verify([path]);
      expect({ verified, diagnostics }).toEqual({ verified: fresh.verified, diagnostics: fresh.diagnostics });
      return [verified, reused, diagnostics.map((d) => d.message)];
    };
    expect(await run('s.length < 4294967296', 'return both(s);')).toEqual([['both', 'caller'], 0, []]);
    expect(await run('result === 9007199254740992', 'return both(s);')).toEqual([['both', 'caller'], 1, []]);
    expect(await run('true', 'const n = 1; assert both(s) >= 0; return n;')).toEqual([
      ['both'],
      1,
      [expect.stringContaining('Only code that runs can call both')],
    ]);
  });
  test('leaves no input if it is made of a number', async () => {
    const { verified, messages } = await check(`import type { int } from '@verifyscript/core';
      /** @ensures false */
      export function convert(n: int): number { return String(n).padEnd(2 ** 32).length; }
      /** @ensures false */
      export function template(n: int): number { return \`\${n}\${n}\`.padEnd(2 ** 32).length; }`);
    expect(verified).toEqual([]);
    expect(messages).toEqual([never, never]);
  });
  test('leaves no input, which is reported also where it takes more steps to see', async () => {
    const code = (bad: string | number, good: string | number) => `import type { int } from '@verifyscript/core';
      /** @requires x >= 1 && x <= 2 && y >= 1 && y <= 2\n * @ensures ${bad === good ? 'result === 6' : 'false'} */
      export function sum(x: number, y: number): number { return '.'.repeat(x + y >= 2 ? ${bad} : 5).length; }
      /** @requires scale >= 1 && scale <= 4\n * @ensures result.length === ${bad === good ? 6 : 3} */
      export function gap(scale: number): string {
        const size = scale * 0.5 >= 0.5 ? ${bad} : 2;
        const pad = ' '.repeat(size);
        return pad.length > 0 ? pad : '   ';
      }
      /** @ensures ${bad === good ? 'result === 6' : 'false'} */
      export function caller(): number { return sum(1, 1); }
      /** @requires n >= 0\n * @ensures result === n && result < 2 ** 32 */
      export function dashes(n: int): int { return '-'.repeat(n).length; }
      /** @ensures ${bad === good ? 'result === 6' : 'false'} */
      export function summary(): number { return dashes(${bad}); }
      /** @requires x >= 1 && x <= 2 && y >= 1 && y <= 2\n * @ensures ${bad === good ? 'result === 6' : 'false'} */
      export function throwing(x: number, y: number): number {
        if (x > 5) throw new Error('no');
        return '.'.repeat(x + y >= 2 ? ${bad} : 5).length;
      }`;
    const wrong = await check(code('2 ** 32', 6), 'ts');
    expect(wrong.verified).toEqual(['dashes']);
    expect(wrong.messages).toHaveLength(5);
    for (const message of wrong.messages)
      expect(message).toMatch(/Every permitted input throws|^Unverified callee sum$/);
    expect(await check(code(6, 6), 'ts')).toMatchObject({
      verified: ['sum', 'gap', 'caller', 'dashes', 'summary', 'throwing'],
      messages: [],
    });
  });
  test('leaves no input for calls of functions that make it from short strings', async () => {
    const { verified, messages } = await check(`import type { int } from '@verifyscript/core';
      /** @requires n >= 0\n * @ensures result.length === n\n * @decreases n */
      export function pad(n: int): string { return n <= 0 ? '' : pad(n - 1) + 'x'; }
      /** @ensures false */
      export function deep(): number { return pad(2 ** 40).length; }
      /** @ensures result.length === s.length * 16 */
      function some(s: string): string { const a = s + s; const b = a + a; const c = b + b; return c + c; }
      /** @ensures result.length === s.length * 65536 */
      function many(s: string): string { return some(some(some(some(s)))); }
      /** @ensures false */
      export function nested(): number { return many(many('ab')).length; }
      /** @trusted\n * @requires n >= 0\n * @ensures result.length === n */
      function dashes(n: int): string { return Array(n + 1).join('-'); }
      /** @requires x >= 1 && x <= 2 && y >= 1 && y <= 2\n * @ensures false */
      export function trusted(x: number, y: number): number { return dashes(x + y >= 2 ? 2 ** 40 : 5).length; }
      /** @ensures result.length === 32 */
      export function right(): string { return some('ab'); }`);
    expect(verified).toEqual(['pad', 'some', 'many', 'right']);
    expect(messages).toEqual([never, never, never]);
  });
  test('leaves no input if all others throw', async () => {
    const code = (least: number) => `
      /** @ensures result.length === 5 */
      export function direct(s: string): string { if (s.length < ${least}) throw new Error('short'); return s + 'ab'; }
      function atLeast(s: string): void { if (s.length < ${least}) throw new Error('short'); }
      /** @ensures result.length === 5 */
      export function called(s: string): string { atLeast(s); return s + 'ab'; }`;
    expect(await check(code(max))).toMatchObject({ verified: ['atLeast'], messages: [never, never] });
    const right = code(3).replaceAll('result.length === 5', 'result.length >= 5');
    expect(await check(right)).toMatchObject({ verified: ['direct', 'atLeast', 'called'], messages: [] });
  });
  test('leaves no input for a library object that is as long', async () => {
    const file = join(root, 'text.js');
    const code = (name: string, ensures: string, value: string) =>
      `/**\n * @param {Text} t\n * @returns {number}\n * @requires t.length === ${max}\n * @ensures ${ensures}\n */
      export function ${name}(t) { return ${value}; }\n`;
    const part = `t.substringData(0, ${max})`;
    writeFileSync(
      file,
      code('right', `result === ${max}`, `${part}.length`) + code('wrong', 'false', `(${part} + 'ab').length`),
    );
    const options = {
      isolated: true,
      numericMode: 'mixed' as const,
      compilerOptions: { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] },
    };
    const { verified, diagnostics } = await verify([file], options);
    expect([verified, diagnostics.map((d) => d.message)]).toEqual([['right'], [never]]);
  });
  test('says nothing about a string of which a contract makes one', async () => {
    const { verified, messages } = await check(
      `spec function long(s: string): boolean { return s.repeat(100).length >= 0; }
      type Text = string where long;
      lemma function fits(s: string): void ensures s.length <= 9007199254740991; { }
      export function post(s: string): int ensures s.repeat(100).length >= 0; ensures s.length <= ${short}; { return 1; }
      export function pre(s: string): int requires s.repeat(100).length >= 0; ensures s.length <= ${short}; { return 1; }
      export function refined(s: Text): int ensures s.length <= ${short}; { return 1; }
      export function asserted(s: string): int ensures s.length <= ${short}; { assert s.repeat(100).length >= 0; return 1; }
      export function ghosts(s: string): int ensures s.length <= ${short}; { ghost const t = s.repeat(100); assert t.length >= 0; return 1; }
      export function parts(s: string): int ensures s.length <= ${short}; { assert s.repeat(100).split('').length >= 0; return 1; }
      lemma function body(s: string): void ensures s.length <= ${short}; { ghost const t = s.repeat(100); assert t.length >= 0; }
      export function loop(s: string, n: int): int requires n >= 0; ensures s.length <= ${short};
      {
        let i: int = 0;
        while (i < n)
          invariant 0 <= i && i <= n && s.repeat(100).length >= 0;
          decreases n - i;
        { i = i + 1; }
        return i;
      }`,
      'vts',
    );
    expect(verified).toEqual(['long', 'fits']);
    expect(messages).toEqual(Array.from({ length: 8 }, () => 'Postcondition failed'));
    const more = `lemma function limit(s: string): void ensures s.length <= ${max}; { }
      export function cased(s: string): int ensures s.length <= ${short}; { assert s.repeat(100).toUpperCase().length >= 0; return 1; }`;
    expect((await check(more, 'vts', quick)).verified).toEqual([]);
  }, 120_000);
});
