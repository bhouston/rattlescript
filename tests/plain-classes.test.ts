import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import {
  type ContractSummary,
  verify,
  verifyWithAssumptions,
  verifyWithEvidence,
  verifyWithTests,
} from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-classes-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(source: string, ext: 'js' | 'ts' = 'js') {
  const path = join(dir, `case${count++}.${ext}`);
  writeFileSync(path, source);
  return path;
}
const js = readFileSync('examples/classes/counter.js', 'utf8');
const typescript = readFileSync('examples/classes/counter.ts', 'utf8');
const overflow = '0 <= step && step <= this.limit - this.count';

test('class methods verify without --isolated in JavaScript and TypeScript', async () => {
  const report = await verify(['examples/classes/counter.js', 'examples/classes/counter.ts']);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual([
    'Counter.constructor (counter.js)',
    'Counter.constructor (counter.ts)',
    'Counter.copyFrom',
    'Counter.increment (counter.js)',
    'Counter.increment (counter.ts)',
    'Counter.incrementTwice',
  ]);
}, 60_000);

test.each([
  ['JavaScript', js, 'js', 15],
  ['TypeScript', typescript, 'ts', 13],
] as const)(
  '%s counter overflows without its precondition',
  async (_, source, ext, line) => {
    expect(source).toContain(overflow);
    const file = save(source.replace(overflow, '0 <= step').replace(/^\/\*\* @invariant.*\n/m, ''), ext);
    const report = await verify([file]);
    const failure = report.diagnostics.find((d) => d.message === 'Unsafe integer arithmetic');
    expect(failure).toMatchObject({ file, line });
    const model = failure!.counterexample!;
    expect(Number(model.step) + Number(model['this.count'])).toBeGreaterThan(Number.MAX_SAFE_INTEGER);
  },
  60_000,
);

const pair = (body: string) => `
export class Pair {
  /** @type {int} */
  a = 0;
  /** @type {int} */
  b = 0;
  /**
   * @param {Pair} other
   * @returns {Pair}
   * @ensures result === this
   * @ensures this.a === old(other.b) && this.b === old(other.a)
   */
  swapFrom(other) {
    ${body}
    return this;
  }
}
`;

test('aliasing between the receiver and a parameter is modeled', async () => {
  const wrong = await verify([save(pair('this.a = other.b;\n    this.b = other.a;'))]);
  expect(wrong.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { 'alias.this.other': 'true' } },
  ]);
  const right = await verify([save(pair('const a = other.a;\n    this.a = other.b;\n    this.b = a;'))]);
  expect(right).toEqual({ verified: ['Pair.swapFrom'], diagnostics: [] });
}, 60_000);

test('field initializers must establish the class invariant', async () => {
  const report = await verify([save(js.replace('count = 0;', 'count = -1;'))]);
  expect(report.diagnostics).toMatchObject([
    { message: 'Field initializers do not establish the class invariant', line: 1 },
  ]);
  const missing = await verify([save(js.replace('count = 0;', 'count;'))]);
  expect(missing.diagnostics.map((d) => d.message)).toContain(
    'Expected numeric field initializers that establish the class invariant',
  );
}, 60_000);

const floor = (body: string, parameters = '', heritage = '') => `class Base {
  /** @ensures result === 1 */
  one() {
    return 1;
  }
}
/** @invariant this.n >= 0 */
export class Floor${heritage} {
  /**
   * @param {number} v
   */
  constructor(${parameters}) {
    ${body}
  }
  /**
   * @returns {number}
   * @ensures result >= 0
   */
  get() {
    return this.n;
  }
}
`;
const declared = '/** @type {number} */\n    this.n = ';

test.each([
  ['a constant', declared + '0;', undefined],
  ['a value that it limits', declared + 'v > 0 ? v : 0;', undefined],
  ['a value that a later statement replaces', declared + '-1;\n    this.n = 1;', undefined],
  ['a constant that breaks it', declared + '-1;', 'The constructor of Floor does not establish the class invariant'],
  ['an unknown argument', declared + 'v;', 'The constructor of Floor does not establish the class invariant'],
])(
  'a constructor with %s is checked against the class invariant',
  async (_, body, message) => {
    const file = save(floor(body, 'v'));
    const summaries: ContractSummary[] = [];
    const report = await verify([file], { onSummary: (s) => summaries.push(s), requirePostconditions: true });
    expect(report.diagnostics).toMatchObject(message ? [{ file, message }] : []);
    expect(report.verified).toEqual(['Base.one', ...(message ? [] : ['Floor.constructor']), 'Floor.get']);
    if (!message) expect(summaries.find((s) => s.name === 'Floor.constructor')).toMatchObject({ postconditions: 1 });
    // The mode for existing instances relies on the invariant.
    expect((await verify([file], { isolated: true })).verified).toEqual(['Base.one', 'Floor.get']);
  },
  60_000,
);

test('a constructor that may not set a field is reported, and no method can read the field', async () => {
  const file = save(floor('if (v > 0) {\n      ' + declared + '1;\n    }', 'v'));
  const unset = expect.stringContaining('n can be undefined in a new Floor');
  const report = await verify([file]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringMatching(/^Cannot check the constructor\. n can be undefined in a new Floor/),
    unset,
  ]);
  expect(report.verified).toEqual(['Base.one']);
  expect(await verify([file], { isolated: true })).toMatchObject({
    verified: ['Base.one'],
    diagnostics: [{ message: unset }],
  });
});

test('a constructor must keep the invariant of an argument', async () => {
  const code = floor(declared + 'other.n;', 'other').replace('{number} v', '{Floor} other');
  expect((await verify([save(code)])).verified).toContain('Floor.constructor');
  const report = await verify([save(code.replace('other.n;', '0;\n    other.n = -1;'))]);
  expect(report.diagnostics).toMatchObject([
    { line: 12, message: 'Precondition failed calling Floor invariant at exit' },
  ]);
}, 60_000);

test('the contract of a constructor is assumed in it and proved at each new', async () => {
  const code = (invariant: string, start: string, value = 'v') => `${invariant}
export class Limit {
  /**
   * @param {number} v
   * @requires v > 0
   * @ensures this.v === v
   */
  constructor(v) {
    /** @type {number} */
    this.v = ${value};
  }
  /**
   * @returns {Limit}
   * @ensures result.v === 5
   */
  fixed() {
    return new Limit(${start});
  }
}
`;
  for (const isolated of [false, true])
    for (const invariant of ['', '/** @invariant this.v > 0 */']) {
      const run = (start: string, value?: string) => verify([save(code(invariant, start, value))], { isolated });
      expect(await run('5')).toMatchObject({ verified: ['Limit.constructor', 'Limit.fixed'], diagnostics: [] });
      const called = await run('this.v - 9');
      expect(called.verified).toEqual(['Limit.constructor']);
      expect(called.diagnostics[0]).toMatchObject({
        line: 17,
        message: 'Precondition failed calling Limit.constructor',
      });
      const wrong = await run('5', 'v + 1');
      expect(wrong.verified).toEqual([]);
      expect(wrong.diagnostics[0]).toMatchObject({ message: 'Postcondition failed', line: 6 });
    }
}, 60_000);

const unchecked = 'Cannot check the constructor. ';
test('a constructor that cannot be checked is reported and the methods are still checked', async () => {
  const thrown = save(floor("if (v < 0) throw 'v';\n    " + declared + 'v;', 'v'));
  const report = await verify([thrown]);
  expect(report.diagnostics).toMatchObject([
    { file: thrown, line: 7, message: expect.stringContaining(unchecked + 'Throw a new standard error') },
  ]);
  expect(report.verified).toEqual(['Base.one', 'Floor.get']);
  const derived = await verify([save(floor('super();\n    ' + declared + '1;', 'v', ' extends Base'))]);
  expect(derived).toMatchObject({ verified: ['Base.one', 'Floor.constructor', 'Floor.get'], diagnostics: [] });
  const late = await verify([save(floor('const k = 1;\n    super();\n    ' + declared + 'k;', 'v', ' extends Base'))]);
  expect(late.diagnostics.map((d) => d.message)).toContain(
    unchecked + 'Expected super(...) as the first statement of the constructor of Floor',
  );
  // Nothing else in the file is checked.
  const alone = await verify([
    save(
      "/** @invariant this.n >= 0 */\nexport class Only {\n  constructor() {\n    this.n = Date.parse('');\n  }\n}\n",
    ),
  ]);
  expect(alone).toMatchObject({ verified: [], diagnostics: [{ message: expect.stringContaining(unchecked) }] });
}, 60_000);

test('calls between methods of one instance are expanded', async () => {
  const report = await verify([
    save(typescript.replace('result === old(this.count) + 2 * step', 'result === old(this.count) + step'), 'ts'),
  ]);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed', line: 20 }]);
}, 60_000);

test('ordinary functions and classes in one module are checked by their own rules', async () => {
  const report = await verify([
    save(
      js +
        `
/**
 * @param {int} n
 * @returns {int}
 * @ensures result > n
 */
export function next(n) {
  return n + 1;
}
`,
    ),
  ]);
  expect(report.verified).toContain('Counter.increment');
  expect(report.diagnostics).toMatchObject([{ message: 'Unsafe integer arithmetic' }]);
}, 60_000);

test.each([
  ['a cast', 'return this.count;', 'return this.count as int;'],
  ['an optional field', 'count: int = 0;', 'count?: int = 0;'],
  ['an optional parameter', 'increment(step: int)', 'increment(step?: int)'],
  ['a parameter property', 'count: int = 0;', 'count: int = 0;\n  constructor(private seed: int) {}'],
  ['a static block', 'count: int = 0;', 'count: int = 0;\n  static {}'],
  ['an untyped parameter', 'increment(step: int)', 'increment(step)'],
  ['a contract on a field', 'count: int = 0;', '/** @requires true */\n  count: int = 0;'],
])(
  'TypeScript classes with %s are rejected',
  async (_, before, after) => {
    const report = await verify([save(typescript.replace(before, after), 'ts')]);
    expect(report.verified).not.toContain('Counter.increment');
    expect(report.diagnostics.length).toBeGreaterThan(0);
  },
  60_000,
);

const bag = `import type { int } from '@verifyscript/core';
/** @invariant 0 <= this.n */
export class Bag {
  /** Number of items. */
  public n: int = 0;
  label!: string;
  spare = 0;
  /** @ensures result === this.n */
  size(): int {
    return this.n;
  }
  /**
   * @requires this.n < 1000
   * @ensures this.n === old(this.n) + 1
   */
  bump(): int {
    this.n += 1;
    return this.n;
  }
}
/** @invariant 0 <= this.v && this.v <= 10 */
export class Cell {
  v: int = 0;
  /**
   * @requires 0 <= k && k <= 10 - this.v
   * @ensures this.v === old(this.v) + k
   */
  add(k: int): int {
    this.v += k;
    return this.v;
  }
}
`;

test('TypeScript rewriting keeps JSDoc, drops TypeScript-only syntax and reports through every API', async () => {
  const file = save(bag, 'ts');
  const names = ['Bag.bump', 'Bag.constructor', 'Bag.size', 'Cell.add', 'Cell.constructor'];
  const summaries: ContractSummary[] = [];
  const report = await verify([file], { numericMode: 'safe-integer', onSummary: (s) => summaries.push(s) });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(names);
  expect(summaries.find((s) => s.name === 'Cell.constructor')).toMatchObject({ postconditions: 1 });
  const { assumptions } = await verifyWithAssumptions([file]);
  expect(assumptions.length).toBeGreaterThan(0);
  expect(assumptions.every((a) => a.file === file)).toBe(true);
  const { evidence } = await verifyWithEvidence([file]);
  expect(evidence.map((e) => e.name).toSorted()).toEqual(names);
  expect(evidence.every((e) => e.file === file && e.goals.every((g) => g.file === file))).toBe(true);
  const broken = save(bag.replace('k <= 10 - this.v', 'k <= 10'), 'ts');
  const generated = await verifyWithTests([broken], join(dir, 'bag.test.js'));
  expect(generated.diagnostics).toMatchObject([{ file: broken, line: 26 }]);
  expect(generated.generation.reasons.map((r) => r.diagnostic)).toEqual(generated.generation.reasons.length ? [0] : []);
}, 120_000);

const scores = (contract: string, body: string) => `export class Scores {
  scores = new Map<string, number>();
  names: Set<string> = new Set</* > */ string>();
  list = Array.of<number>;
  count = 0;
  /** @ensures ${contract} */
  size(): number {
    return ${body};
  }
}
`;

test.each([
  ['Object.is(result, this.count)', 'this.count', []],
  ['Object.is(result, this.count)', 'this.count + 1', ['Postcondition failed']],
  ['Object.is(result, this.scores.size)', 'this.scores.size', []],
  ['Object.is(result, this.scores.size)', 'this.names.size', ['Postcondition failed']],
])(
  'fields with type arguments: %s for %s',
  async (contract, body, messages) => {
    const file = save(scores(contract, body), 'ts');
    const report = await verify([file]);
    expect(report.verified).toEqual(messages.length ? [] : ['Scores.size']);
    expect(report.diagnostics).toMatchObject(messages.map((message) => ({ file, line: 6, message })));
  },
  60_000,
);

test.each([
  ['an untyped field', 'n = 0;', []],
  ['a reserved $ in the invariant', 'n = 0;', ['Reserved $ or escape in class invariant']],
])(
  'JavaScript class with %s',
  async (name, field, messages) => {
    const invariant = name.includes('$') ? "0 <= this.n && '$' === '$'" : '0 <= this.n';
    const report = await verify([
      save(`/** @invariant ${invariant} */
export class Tally {
  ${field}
  /**
   * @requires 0 <= this.n && this.n < 100
   * @ensures this.n === old(this.n) + 1
   * @returns {number}
   */
  add() {
    this.n += 1;
    return this.n;
  }
}
`),
    ]);
    expect(report.diagnostics.map((d) => d.message)).toEqual(messages);
  },
  60_000,
);

const method = (body: string, before = '') => `${before}export class A {\n  n = 1;\n  ${body}\n}\n`;
test.each([
  [
    'a comment in an inline object type',
    'Object.is(result, o.scale)',
    'result === o.scale + 1',
    '(o: Options): number { return o.scale; }',
    'interface Options { size?: { /** In pixels. */ width?: number }; scale: number }\n',
  ],
  [
    'a comment that would add a type',
    'Object.is(result, o.k)',
    'result <= 255',
    '(o: O): number { return o.k; }',
    'interface O {\n  k: number // */ /** @type {uint8} @x\n    | 0;\n}\n',
  ],
  ['a comment in a result type', 'result === 1', 'result === 2', '(): /* px */ number { return 1; }'],
  ['the end of a comment', 'result.length === 2', 'result.length === 3', "(k: '*/'): string { return k; }"],
  ['a tag', 'result.length === 8', 'result.length === 3', "(k: '@trusted'): string { return k; }"],
  ['two spaces', "result === 'a  b'", "result === 'a b'", "(k: 'a  b'): string { return k; }"],
  ['a tab', "result === '\\t'", "result === ' '", "(k: '\t'): string { return k; }"],
])('the type of a class member can hold %s', async (_, right, wrong, code, before = '') => {
  const good = await verify([save(method(`/** @ensures ${right} */\n  m${code}`, before), 'ts')]);
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toContain('A.m');
  const bad = await verify([save(method(`/** @ensures ${wrong} */\n  m${code}`, before), 'ts')]);
  expect(bad.verified).not.toContain('A.m');
  expect(bad.diagnostics.map(({ message }) => message)).toEqual([expect.stringContaining('Postcondition failed')]);
});

test('the type of a class field can hold a comment and the end of a comment', async () => {
  const source = method(
    "size: { /** px */ w: number } = { w: 1 };\n  kind: '*/' = '*/';\n  /** @ensures result === 2 */\n  m(): number { return 2; }\n  /** @ensures result === 3 */\n  bad(): number { return 2; }",
  );
  const { verified, diagnostics } = await verify([save(source, 'ts')]);
  expect(verified).toContain('A.m');
  expect(verified).not.toContain('A.bad');
  expect(diagnostics.map(({ message }) => message)).toEqual([expect.stringContaining('Postcondition failed')]);
});

test.each([
  ['@param {uint8} k', 'k'],
  ['@arg {uint8} k', 'k'],
  ['@argument {uint8} k', 'k'],
  ['@param k {uint8} the level', 'k'],
  ['', '/** @type {uint8} */ k'],
])('TypeScript parameter types take precedence over %s on %s', async (tag, param) => {
  const run = (claim: string) =>
    verify([
      save(
        method(`/** ${tag}
   * @ensures ${claim} */
  m(${param}: number): number { return k; }`),
        'ts',
      ),
    ]);
  expect((await run('Object.is(result, k)')).verified).toContain('A.m');
  expect((await run('result <= 255')).diagnostics.map((d) => d.message)).toEqual([
    expect.stringContaining('Postcondition failed'),
  ]);
});

test('a JSDoc array type cannot remove null from a TypeScript method parameter', async () => {
  const run = async (tag: string) => {
    const report = await verify([
      save(
        method(`/** ${tag}
   * @ensures result === false */
  m(names: string[] | null): boolean { return names === null; }`),
        'ts',
      ),
    ]);
    expect(report.verified).not.toContain('A.m');
    return report.diagnostics.map((d) => d.message);
  };
  expect(await run('@param {string[]} names - The names')).toEqual(await run(''));
});
