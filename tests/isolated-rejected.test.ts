import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';

// One rejected function or method does not stop the others of the file, but it stops whatever runs it.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-isolated-rejected-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(text: string, options: Options = { isolated: true }) {
  const file = join(dir, 'case' + ++id + '.js');
  writeFileSync(file, text);
  const { verified, diagnostics } = await verify([file], options);
  expect(diagnostics.every((d) => d.file === file)).toBe(true);
  return { verified, problems: diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`) };
}

// Each member takes three lines, and the first one starts on line 5.
const member = (code: string, clause = 'ensures result === 1') => `  /** @returns {number}
   * @${clause} */
  ${code}
`;
const cls = (...members: string[]) => `export class V {
  constructor() { /** @type {number} */ this.x = 0; }

${members.join('')}}
`;
const one = member('one() { return 1; }');
const bad = member("bad() { return [...'a'].length; }");
const calls = member('calls() { return this.bad(); }');
const chain = member('chain() { return this.calls(); }');

// Each function takes four lines.
const fn = (code: string, clause = 'ensures Object.is(result, x)') => `/** @param {number} x
 * @returns {number}
 * @${clause} */
export ${code}
`;
const same = fn('function same(x) { return x; }');

describe('a method that is left out', () => {
  test.each<Options>([{ isolated: true }, {}])('is reported, and the others are checked with %o', async (options) => {
    const source = cls(bad, one, member('wrong() { return 2; }'));
    expect(await check(source, options)).toEqual({
      verified: ['V.one'],
      problems: [
        '6:18 Give this array a name to read more of it, as in const kept = xs.filter(...)',
        '11:15 Postcondition failed',
      ],
    });
  });

  test('stops the methods that run it, also through another one and in any order', async () => {
    const callee = ' Unverified callee V.bad';
    expect(await check(cls(bad, calls, chain, one))).toEqual({
      verified: ['V.one'],
      problems: [
        '6:18 Give this array a name to read more of it, as in const kept = xs.filter(...)',
        '9:3' + callee,
        '12:3' + callee,
      ],
    });
    expect(await check(cls(chain, calls, bad, one))).toEqual({
      verified: ['V.one'],
      problems: [
        '6:3' + callee,
        '9:3' + callee,
        '12:18 Give this array a name to read more of it, as in const kept = xs.filter(...)',
      ],
    });
  });

  // The body alone could be run, so only the contract stops it.
  test.each([
    ['a clause that is unsupported', member('bad() { return 1; }', 'ensures result === this.one()')],
    ['a clause with a mistake', member('bad() { return 1; }', 'ensures result === 1 always')],
    ['a permission that is unsupported', member('bad() { return 1; }', 'ensures result === 1\n   * @reads x')],
  ])('stops its callers because of %s', async (_name, method) => {
    const { verified, problems } = await check(cls(method, calls, chain, one));
    expect(verified).toEqual(['V.one']);
    expect(problems).toHaveLength(3);
    expect(problems.filter((p) => p.endsWith(' Unverified callee V.bad'))).toHaveLength(2);
  });

  test('stops the methods that read a getter or create an object', async () => {
    const getter = member('get bad() { return this.x; }', 'ensures result === this.one()');
    const read = member('read() { return this.bad; }', 'ensures result === this.x || result !== result');
    expect((await check(cls(getter, read, member('two() { return this.read(); }'), one))).verified).toEqual(['V.one']);
    const { verified, problems } = await check(
      cls(member('make() { return new V().x; }', 'ensures result === 0'), one).replace(
        '  constructor',
        '  /** @requires this.one() === 1 */\n  constructor',
      ),
    );
    expect(verified).toEqual(['V.one']);
    expect(problems.join('\n')).toContain('Unverified callee V.constructor');
  });

  test('stops the methods that reach it through another file', async () => {
    writeFileSync(
      join(dir, 'other.js'),
      `import { V } from './case${id + 1}.js';
export class W {
  /** @param {V} v */
  run(v) { return v.bad(); }
}
`,
    );
    const through =
      '  /** @param {W} w\n   * @returns {number}\n   * @ensures result === 1 */\n  go(w) { return w.run(this); }\n';
    const { verified, problems } = await check(
      "import { W } from './other.js';\n" +
        cls(member('bad() { return 1; }', 'ensures result === this.one()'), through, one),
    );
    expect(verified).toEqual(['V.one']);
    expect(problems.join('\n')).toContain('Unverified callee V.bad');
  });

  test('is a function that a method calls', async () => {
    const helper = fn('function helper(x) { const \\u0061 = x; return a; }', 'requires true\n * @ensures result === x');
    const { verified, problems } = await check(
      helper + same + cls(member('uses() { return helper(1); }'), member('more() { return this.uses(); }'), one),
    );
    expect(verified).toEqual(['same', 'V.one']);
    expect(problems).toEqual([
      '5:1 A member name with $, a reserved name or an escape outside a string is unsupported in an isolated function',
      '15:3 A member name with $, a reserved name or an escape outside a string is unsupported in the function helper',
      '18:3 A member name with $, a reserved name or an escape outside a string is unsupported in the function helper',
    ]);
  });

  test('keeps the message of two methods that call each other', async () => {
    const { verified, problems } = await check(
      cls(member('a() { return this.b(); }'), member('b() { return this.a(); }'), one),
    );
    expect(verified).toEqual(['V.one']);
    expect(problems.every((p) => p.endsWith('Recursive method call'))).toBe(true);
  });

  test('is reported once if it has no contract', async () => {
    const plain = "  bad() {\n    return [...'a'].length;\n  }\n";
    const again = member('again() { return this.bad(); }');
    expect(await check(cls(plain, calls, again, one))).toEqual({
      verified: ['V.one'],
      problems: [
        '5:12 Give this array a name to read more of it, as in const kept = xs.filter(...)',
        '12:3 Unverified callee V.bad',
      ],
    });
  });

  test('stops the whole file with --fail-fast', async () => {
    expect((await check(cls(bad, one), { isolated: true, failFast: true })).verified).toEqual([]);
  });
});

describe('the code of a method that is left out still counts', () => {
  const changes = (code: string) => member(`bad() { ${code} return [...'a'].length; }`);
  test.each([
    ['replaces a method', 'V.prototype.one = () => 2;'],
    ['hides a method', 'this.one = () => 2;'],
    ['may replace any method', 'Object.assign(V.prototype, this.others);'],
  ])('if it %s', async (_name, code) => {
    const uses = member('uses() { return this.one(); }');
    const { verified, problems } = await check(cls(changes(code), one, uses));
    expect(verified).toEqual([]);
    expect(problems.join('\n')).toContain('V.one may be replaced');
  });

  test('if it stores another type in a field', async () => {
    const read = member('read() { return this.x; }', 'ensures result === this.x || result !== result');
    expect((await check(cls(read, one))).verified).toEqual(['V.read', 'V.one']);
    expect((await check(cls(changes("this.x = 'a';"), read, one))).verified).toEqual(['V.one']);
  });

  test.each([
    ['boolean', 'false', 'this.f = 1;'],
    ['boolean', 'false', "Object.assign(this, { f: 'a' });"],
    ['float64', '0', "const v = this; v.f = 'a';"],
    ['float64', '0', 'this.f = undefined;'],
    ['string', "''", 'this.f = 1;'],
  ])('if it stores another value in a field declared as %s, which starts as %s: %s', async (type, first, code) => {
    const source = (...members: string[]) =>
      cls(...members).replace('this.x = 0;', `this.x = 0;\n/** @type {${type}} */ this.f = ${first};`);
    const read = `/** @returns {${type}}\n * @ensures ${type === 'float64' ? 'Object.is(result, this.f)' : 'result === this.f'} */\nread() { return this.f; }\n`;
    expect((await check(source(read, one))).verified).toEqual(['V.read', 'V.one']);
    expect((await check(source(read, one, changes(code)))).verified).toEqual(['V.one']);
    // The same goes for a method without a contract.
    expect((await check(source(read, one, `plain() { ${code} }\n`))).verified).toEqual(['V.one']);
  });

  test.each(['Math.abs = () => 2;', 'Array.prototype.every = () => true;', "eval('');"])(
    'for the whole file if it has %s',
    async (code) => {
      expect((await check(cls(changes(code), one) + same)).verified).toEqual([]);
    },
  );

  test('if it writes a method that arrays have', async () => {
    const every = `/** @param {readonly number[]} xs
 * @returns {boolean}
 * @ensures result === xs.every((v) => v > 0) */
export function positive(xs) { return xs.every((v) => v > 0); }
`;
    expect((await check(cls(one) + every)).verified).toEqual(['V.one', 'positive']);
    const { verified, problems } = await check(cls(changes('this.y.every = () => 2;'), one) + every);
    expect(verified).toEqual(['V.one']);
    expect(problems.join('\n')).toContain('The method every may be replaced in this file');
  });

  test('if it breaks the class invariant, which is reported', async () => {
    const source = '/** @invariant this.x === 0 */\n' + cls(changes('this.x = 1;'), one, calls);
    const { verified, problems } = await check(source);
    expect(verified).toEqual(['V.one']);
    expect(problems).toHaveLength(2);
  });
});

describe('a function that is left out', () => {
  test.each([
    ['a type error', 'function bad(x) { return missing; }', "4:33 TS2304 Cannot find name 'missing'."],
    ['a call of a function without a contract', 'function bad(x) { return other(x); }', '4:33 other has no contract'],
    [
      'an unsupported statement',
      'function bad(x) { a: for (;;) { break a; } return x; }',
      '4:26 Labels are unsupported',
    ],
    [
      'a reserved name',
      'function bad(x) { const \\u0061 = x; return a; }',
      '4:1 A member name with $, a reserved name or an escape outside a string',
    ],
    [
      'a reserved name in an arrow function',
      'const bad = (x) => { const \\u0061 = x; return a; };',
      '4:1 A member name with $, a reserved name or an escape outside a string',
    ],
    ['a second value', 'function bad(x) { return x; }\nbad = null;', '4:1 bad is assigned or declared again'],
    ['JSX', 'function bad(x) { return <a />; }', '4:33 JSX is unsupported'],
  ])('is reported because of %s, and stops its callers only', async (_name, code, problem) => {
    const source =
      same +
      fn('function chain(x) { return calls(x); }') +
      fn('const calls = (x) => bad(x);') +
      fn('function local(x) { const bad = x; return bad; }') +
      cls(one) +
      fn(code) +
      'function other(x) { return x; }\n';
    const { verified, problems } = await check(source);
    expect(verified).toEqual(['same', 'local', 'V.one']);
    expect(problems).toHaveLength(3);
    expect(problems).toContain('8:35 Unverified callee calls');
    expect(problems).toContain('12:29 Unverified callee bad');
    const [place, ...text] = problem.split(' ');
    const [line, column] = place!.split(':').map(Number) as [number, number];
    expect(problems.join('\n')).toContain(`${line + 23}:${column} ${text.join(' ')}`);
  });

  test('lists each of its type errors once', async () => {
    const { verified, problems } = await check(fn('function bad(x) { return a + b; }') + same);
    expect(verified).toEqual(['same']);
    expect(problems).toEqual(["4:33 TS2304 Cannot find name 'a'.", "4:37 TS2304 Cannot find name 'b'."]);
  });

  test('stops the whole file if other functions can depend on the error', async () => {
    const typed = same.replace('{number} x', '{T} x').replace('Object.is(result, x)', 'true');
    // An unknown type has no errors where it is used.
    expect((await check('/** @typedef {Missing} T */\n' + typed + typed.replace('same', 'more'))).verified).toEqual([]);
    const table = `/** @type {number[]} */
const table = ['a', 2];
/** @returns {number}
 * @ensures result === 2 */
export function second() { return table[1]; }
`;
    expect((await check(table + same)).verified).toEqual([]);
  });

  test.each(['await x;', 'let a = 1; let a = 2;', 'let x = 2;', 'break;', 'yield 1;', 'super.a;', '1 = x;'])(
    'stops the whole file if the file cannot load: %s',
    async (code) => {
      expect((await check(same + fn(`function bad(x) { ${code} return x; }`))).verified).toEqual([]);
    },
  );

  test('does not give its name to a built-in function', async () => {
    const { verified } = await check(`/** @param {number} x
 * @returns {boolean}
 * @ensures result */
export function isNaN(x) { const a$ = x; return true; }
/** @param {number} x
 * @returns {boolean}
 * @ensures result === (x !== x) */
export function calls(x) { return isNaN(x); }
`);
    expect(verified).toEqual([]);
  });
});

test('a member that is left out stops the file if the class has an invariant about an array', async () => {
  const queue = (member: string) => `/** @invariant boundedSequence(this.items, this.capacity) */
export class Queue {
  /** @param {number} capacity
   * @requires validCapacity(capacity) */
  constructor(capacity) { this.items = []; this.capacity = capacity; }
  /** @returns {boolean}
   * @ensures result */
  fits() { return this.items.length <= this.capacity; }
  ${member}
}
`;
  expect((await check(queue(''))).verified).toEqual(['Queue.constructor', 'Queue.fits']);
  // `new Queue(2)` holds three items after `load()`.
  for (const member of ['load() { this.items = [1, 2, 3]; }', 'async load() { this.items = [1, 2, 3]; }']) {
    const { verified, problems } = await check(queue('/** @ensures true */\n' + member));
    expect(verified).toEqual([]);
    expect(problems).toHaveLength(1);
  }
});

describe('a $ or an escape', () => {
  const text = (body: string, ensures: string) => [
    `/** @param {string} s
 * @returns {string}
 * @ensures ${ensures} */
export function f(s) { ${body} }
`,
    `export class C {
  /** @param {string} s
   * @returns {string}
   * @ensures ${ensures} */
  f(s) { ${body} }
}
`,
  ];

  test.each([
    ["return s.replace(/\\/+$/, '');", 'result.length <= s.length', 'result === s'],
    ["return s + '$';", 'result === s + "$"', 'result === s'],
    ['return `$${s}`;', 'result === "$" + s', 'result === s'],
    ["return /^a$/.test(s) ? 'b' : s;", 'result === s || result === "b"', 'result === s'],
  ])('is accepted in a literal: %s', async (body, holds, wrong) => {
    for (const source of text(body, holds)) expect((await check(source)).verified).toHaveLength(1);
    for (const source of text(body, wrong)) expect((await check(source)).verified).toEqual([]);
  });

  test.each([
    'const s$ = s; let $t = s$; /* $5 */ $t = `${$t}`; return $t;',
    "const $s = s; { const $s = 'b'; if ($s.length > 1) return $s; } return $s;",
  ])('is accepted in the name of a local and in a comment: %s', async (body) => {
    for (const source of text(body, 'result === s')) expect((await check(source)).verified).toHaveLength(1);
    for (const source of text(body, 'result === "a"')) {
      const { verified, problems } = await check(source);
      expect(verified).toEqual([]);
      expect(problems.join('\n')).toContain('Postcondition failed');
    }
  });

  test('is accepted in a parameter, which is no path of a field', async () => {
    const source = (body: string) => `export class C {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
  /** @param {C} this$other
   * @param {number} $n
   * @writes this.x
   * @ensures Object.is(this.x, $n) */
  f(this$other, $n) { ${body} }
}`;
    expect((await check(source('this.x = $n;'))).verified).toEqual(['C.f']);
    expect((await check(source('$n = 1; this.x = $n;'))).problems.join('\n')).toContain('Postcondition failed');
    const { verified, problems } = await check(source('this$other.x = $n; this.x = $n;'));
    expect(verified).toEqual([]);
    expect(problems.join('\n')).toContain('Undeclared write of this$other.x');
  });

  test.each([
    'const \\u0061 = s; return a;',
    "return this['a$b'];",
    'return s.a$;',
    'const { a$ } = s; return a$;',
    'post$$assert(false); return s;',
    'C$constructor(); return s;',
  ])('is refused in a member name and in names of the projection: %s', async (body) => {
    for (const source of text(body, 'true')) {
      const { verified, problems } = await check(source);
      expect(verified).toEqual([]);
      expect(problems.join('\n')).toContain('A member name with $, a reserved name or an escape outside a string');
    }
  });
});

test('an isolated call to a function left out for lack of a contract points at the call', async () => {
  const source = `function twice(p) { return { x: p.x * 2 }; }
/** @param {{ readonly x: number }} p
 * @returns {{ x: number }}
 * @ensures p.x !== 0 || result.x === 0 */
export function moved(p) {
  const q = twice(p);
  return { x: q.x };
}
`;
  expect(await check(source + same)).toEqual({
    verified: ['same'],
    problems: ['6:13 twice has no contract. Add a contract to twice or check this file without --isolated'],
  });
});

test('a missing callee and a reference without a call keep their TypeScript diagnostics', async () => {
  const source = 'function twice(x) { return x * 2; }\n' + fn('function use(x) { return missing(twice); }');
  expect((await check(source)).problems).toEqual([
    "5:33 TS2304 Cannot find name 'missing'.",
    "5:41 TS2304 Cannot find name 'twice'.",
  ]);
});

const readOption = `/**
 * @param {{ exec: string }} options
 * @param {string} value
 * @returns {void}
 * @ensures options.exec === value
 */
export function readOption(options, value) {
  options.exec = value;
}`;
const milliseconds = String.raw`/**
 * @param {string} value
 * @returns {boolean}
 * @ensures implies(value === '', !result)
 */
export function isMilliseconds(value) {
  return value.match(/^\d+ms$/) !== null;
}`;

test('a declared text field named exec leaves regular expression matches intact', async () => {
  const source = readOption + '\n' + milliseconds;
  expect(await check(source)).toEqual({ verified: ['readOption', 'isMilliseconds'], problems: [] });
  const file = join(dir, 'wrong-exec.js');
  writeFileSync(file, source.replace('!result', 'result'));
  const wrong = await verify([file], { isolated: true });
  expect(wrong.diagnostics).toMatchObject([
    { line: 13, message: 'Postcondition failed', counterexample: { value: '""' } },
  ]);
});

test.each([
  'const p = RegExp.prototype; p.exec = () => null;',
  'readOption(RegExp.prototype, () => null);',
  'const alias = readOption; alias(/x/, () => null);',
  'const proto = Object.getPrototypeOf(/x/);',
  'readOption(Object.getPrototypeOf(/x/), () => null);',
  'function patch(options) { options.exec = () => null; }',
])('a second possible exec write still prevents a match proof with %s', async (extra) => {
  const result = await check([readOption, extra, milliseconds].join('\n'));
  expect(result.verified).not.toContain('isMilliseconds');
  expect(result.problems.join()).toMatch(/The method match may be replaced|This may replace RegExp/);
});

test.each([
  ['$y', 'year'],
  ['time', '$time'],
])('reads this.%s in %s', async (key, method) => {
  const text = `export class Day {
  /** @param {number} value */
  constructor(value) {
    /** @type {number} */
    this.${key} = value;
  }
  /** @returns {number}
   * @ensures Object.is(result, this.${key}) */
  ${method}() { return this.${key}; }
}`;
  for (const isolated of [false, true]) {
    expect(await check(text, { isolated })).toEqual({ verified: ['Day.' + method], problems: [] });
    const file = join(dir, 'case' + ++id + '.js');
    writeFileSync(file, text.replace('Object.is', '!Object.is'));
    const bad = await verify([file], { isolated });
    expect(bad.verified).toEqual([]);
    expect(bad.diagnostics[0]).toMatchObject({
      message: 'Postcondition failed',
      line: 8,
      column: 15,
      counterexample: expect.any(Object),
    });
  }
});
