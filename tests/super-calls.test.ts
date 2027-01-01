import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-super-calls-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
function check(files: Record<string, string>, isolated = true) {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  writeFileSync(join(folder, 'package.json'), '{"type":"module"}');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return verify([join(folder, Object.keys(files)[0]!)], { isolated, numericMode: 'float64' });
}

const base = `export class Base {
  constructor() { this.n = 0; }
  /** @returns {number} */
  kind() { return 1; }
  /** @returns {number} */
  ask() { return this.kind(); }
  /** @param {Base} source
   * @returns {Base} */
  copy(source) { this.n = source.n; return this; }
  /** @param {Base} other
   * @returns {number} */
  read(other) { return other.n; }
  /** @param {Base} other
   * @returns {number} */
  askOther(other) { return other.kind(); }
  get size() { return this.n; }
}
`;
const kind = (value: number) => `
  /** @returns {number} */
  kind() { return ${value}; }`;
type Claim = { ensures: string; body: string; params?: [name: string, type: string][] };
const method = ({ ensures, body, params = [] }: Claim, returns = 'number') => `
  /**${params.map(([name, type]) => `\n   * @param {${type}} ${name}`).join('')}
   * @returns {${returns}}
   * @ensures ${ensures} */
  m(${params.map(([name]) => name).join()}) { ${body} }`;
const derived = (members: string, name = 'Derived', parent = 'Base') => `
export class ${name} extends ${parent} {
  constructor() { super(); this.d = 0; }${members}
}
`;

describe('a call through super', () => {
  // The wrong claim is true if the call goes to the wrong method.
  test.each<{ name: string; members?: string; body: string; right: string; wrong: string; rest?: string }>([
    {
      name: 'runs the method of the base class',
      members: kind(2),
      body: 'return super.kind();',
      right: 'result === 1',
      wrong: 'result === 2',
    },
    {
      name: 'keeps the object, so that the base method calls the override',
      members: kind(2),
      body: 'return super.ask();',
      right: 'result === 2',
      wrong: 'result === 1',
    },
    {
      name: 'ignores the override of a derived class',
      body: 'return super.kind();',
      right: 'result === 1',
      wrong: 'result === 3',
      rest: derived(kind(3), 'Further', 'Derived'),
    },
  ])('$name', async ({ members = '', body, right, wrong, rest = '' }) => {
    const run = (ensures: string) => check({ 'a.js': base + derived(members + method({ ensures, body })) + rest });
    expect(await run(right)).toMatchObject({ verified: ['Derived.m'], diagnostics: [] });
    expect((await run(wrong)).verified).toEqual([]);
  });

  test('starts at the class with the call, not at the class of the object', async () => {
    const middle = derived(kind(2), 'Middle');
    const run = (value: number) =>
      check({
        'a.js':
          base +
          middle +
          derived(kind(3) + method({ ensures: `result === ${value}`, body: 'return super.kind();' }), 'Last', 'Middle'),
      });
    expect((await run(2)).verified).toEqual(['Last.m']);
    expect((await run(1)).verified).toEqual([]);
    expect((await run(3)).verified).toEqual([]);
  });

  test('changes the object as in copy, and the claim needs the call', async () => {
    const run = (call: string) =>
      check({
        'a.js':
          "import { Base } from './base.js';\n" +
          derived(
            method(
              {
                params: [['source', 'Derived']],
                ensures: 'result === this && Object.is(this.n, old(source.n)) && Object.is(this.d, old(source.d))',
                body: `${call} this.d = source.d; return this;`,
              },
              'Derived',
            ),
          ),
        'base.js': base,
      });
    expect(await run('super.copy(source);')).toMatchObject({ verified: ['Derived.m'], diagnostics: [] });
    expect((await run('')).verified).toEqual([]);
  });

  test('checks the precondition of the base method', async () => {
    const source = `export class Base {
  constructor() { this.n = 0; }
  /** @param {number} value
   * @requires value > 3
   * @returns {void} */
  set(value) { this.n = value; }
}
`;
    const run = (value: number) =>
      check({ 'a.js': source + derived(method({ ensures: 'true', body: `super.set(${value}); return 1;` })) });
    expect((await run(4)).verified).toContain('Derived.m');
    expect((await run(3)).diagnostics[0]?.message).toContain('Precondition failed');
  });

  test.each([
    ['a method that no base class has', 'return super.other();', 'Expected a unique instance method'],
    ['a missing getter', 'return super.other;', 'Reading super.other is unsupported. Move the code to a method'],
    ['a call of a getter', 'return super.size();', 'Expected a unique instance method'],
    ['a store', 'super.n = 3; return 1;', 'Assignment only supported'],
    ['a name in brackets', "return super['kind']();", 'Unsupported expression'],
  ])('rejects %s', async (_, body, message) => {
    const { verified, diagnostics } = await check({ 'a.js': base + derived(method({ ensures: 'true', body })) });
    expect(verified).toEqual([]);
    expect(diagnostics[0]?.message).toContain(message);
  });

  test('rejects a call in a getter that another method reads', async () => {
    const { verified, diagnostics } = await check({
      'a.js':
        base +
        derived(
          `\n  get twice() { return super.kind(); }` + method({ ensures: 'result === 1', body: 'return this.twice;' }),
        ),
    });
    expect(verified).toEqual([]);
    expect(diagnostics).not.toEqual([]);
  });

  test.each([
    ['a changed prototype', 'Base.prototype.kind = function () { return 9; };', 'may be replaced'],
    [
      'another base class at run time',
      'class Z { kind() { return 9; } }\nObject.setPrototypeOf(Derived.prototype, Z.prototype);',
      'may be replaced',
    ],
  ])('rejects %s', async (_, code, message) => {
    const claim = method({ ensures: 'result === 1', body: 'return super.kind();' });
    const { verified, diagnostics } = await check({ 'a.js': base + derived(claim) + code });
    expect(verified).toEqual([]);
    expect(diagnostics[0]?.message).toContain(message);
  });

  test.each([
    ['class Alone {', 'Expected a base class of Alone'],
    ['class Alone extends null {', 'Cannot resolve null'],
    ['class Alone extends mix(Base) {', 'Cannot resolve mix(Base)'],
  ])('needs a known base class: %s', async (head, message) => {
    const code = `const mix = (B) => class extends B { kind() { return 5; } };\nexport ${head}`;
    const claim = method({ ensures: 'result === 1', body: 'return super.kind();' });
    const { verified, diagnostics } = await check({ 'a.js': base + code + claim + '\n}\n' });
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message).join()).toContain(message);
  });

  test('is followed by a default check of another class', async () => {
    const lib =
      `export class Base {
  constructor() { this.n = 0; }${kind(1)}
}
` + derived('\n  /** @returns {number} */\n  first() { return super.kind(); }');
    const user = (value: number) => `import { Derived } from './lib.js';
export class User {${method({ params: [['d', 'Derived']], ensures: `result === ${value}`, body: 'return d.first();' })}
}
`;
    const run = (value: number, more = '') =>
      check(
        {
          'a.js': user(value) + "export { more } from './more.js';\n",
          'lib.js': lib,
          'more.js': more + '\nexport const more = 1;\n',
        },
        false,
      );
    // A sibling of the class with the call cannot change what the call runs.
    const sibling = "import { Base } from './lib.js';\n" + derived(kind(4), 'Sibling');
    expect((await run(1, sibling)).verified).toContain('User.m');
    expect((await run(4, sibling)).verified).not.toContain('User.m');
    const patch = "import { Base } from './lib.js';\nBase.prototype.kind = function () { return 9; };\n";
    expect((await run(1, patch)).verified).not.toContain('User.m');
  });
});

describe('an object of a derived class where its base class is declared', () => {
  const other: [string, string][] = [['other', 'Derived']];
  test('is accepted as an argument and keeps its identity', async () => {
    const run = (ensures: string) =>
      check({ 'a.js': base + derived(method({ params: other, ensures, body: 'return this.read(other);' })) });
    expect((await run('Object.is(result, other.n)')).verified).toEqual(['Derived.m']);
    expect((await run('Object.is(result, this.n)')).verified).toEqual([]);
  });

  test('may be the same object as one of the base class', async () => {
    const claim = { params: [['b', 'Base'], ...other] as [string, string][], body: 'b.n = 9; return 1;' };
    const run = (requires: string) =>
      check({
        'a.js':
          base +
          derived(
            method({ ...claim, ensures: 'Object.is(other.n, old(other.n))' }).replace(
              '* @ensures',
              `* @requires ${requires}\n   * @ensures`,
            ),
          ),
      });
    expect((await run('b !== other')).verified).toEqual(['Derived.m']);
    expect((await run('true')).verified).toEqual([]);
  });

  test('is rejected if it overrides a member that the callee uses', async () => {
    const run = (members: string, body: string) =>
      check({ 'a.js': base + derived(members + method({ params: other, ensures: 'result === 1', body })) });
    expect((await run(kind(2), 'return this.askOther(other);')).diagnostics[0]?.message).toContain(
      'Base.kind is overridden in Derived',
    );
    expect((await run("\n  get n() { return 'a'; }", 'return this.read(other);')).verified).toEqual([]);
  });

  // `use` would verify without knowing that the field can hold a Derived.
  test.each([
    ['Derived', '', '/** @invariant this.n <= this.d */', 'this.child.n = 100; return 1;', 'this.child.n === 100'],
    ['Base', '/** @invariant this.n >= 0 */\n', '', 'return this.child.n;', 'result >= 0'],
  ])('is rejected if %s has an invariant', async (_, onBase, onDerived, body, ensures) => {
    const plain = 'export class Base {\n  constructor() { this.n = 0; }\n}\n';
    const run = (above: string, below: string) =>
      check({
        'a.js': `${above}${plain}${below}${derived('')}
export class User {
  constructor() {
    /** @type {Base} */
    this.child = new Base();
  }
  /** @param {Derived} other
   * @returns {number}
   * @ensures this.child === other */
  keep(other) { this.child = other; return 1; }${method({ ensures, body })}
}
`,
      });
    const { verified, diagnostics } = await run(onBase, onDerived);
    expect(verified).not.toContain('User.keep');
    expect(diagnostics[0]?.message).toContain('Expected the declared class');
    expect((await run('', '')).verified).toContain('User.keep');
  });

  test('is rejected if its class is in a file that is not searched for overrides', async () => {
    const pass = method({ params: other, ensures: 'result === 1', body: 'return this.pass(other);' });
    const user = `export class User {
  constructor() { this.n = 0; }
  /** @param {Base} other
   * @returns {number} */
  pass(other) { return other.kind(); }${pass}
}
`;
    const imports = "import { Base } from './base.js';\n";
    const run = async (files: Record<string, string>) => {
      const { verified, diagnostics } = await check(files);
      return verified.includes('User.m') ? 'verified' : diagnostics[0]?.message;
    };
    const both = "import { Base, Derived } from './base.js';\n" + user;
    expect(await run({ 'a.js': both, 'base.js': base + derived('') })).toBe('verified');
    expect(await run({ 'a.js': both, 'base.js': base + derived(kind(2)) })).toContain('overridden in Derived');
    expect(
      await run({
        'a.js': imports + "import { Derived } from './derived.js';\n" + user,
        'base.js': base,
        'derived.js': imports + derived(kind(2)),
      }),
    ).toBe('Expected the declared class');
    // The search also looks in the file of Base if another file declares kind.
    const apart = (members: string) => ({
      'a.js': both,
      'base.js': "import { Top } from './top.js';\nexport class Base extends Top {}\n" + derived(members),
      'top.js': base.replace('class Base', 'class Top'),
    });
    expect(await run(apart(''))).toBe('verified');
    expect(await run(apart(kind(2)))).toBe('Top.kind is overridden in Derived');
  });

  test('does not work the other way round', async () => {
    const { verified, diagnostics } = await check({
      'a.js':
        base +
        derived(
          `
  /** @param {Derived} other
   * @returns {number} */
  own(other) { return other.d; }` + method({ params: [['b', 'Base']], ensures: 'true', body: 'return this.own(b);' }),
        ),
    });
    expect(verified).toEqual([]);
    expect(diagnostics[0]?.message).toContain('Expected the declared class');
  });
});

test('super reads the base getter with the current receiver', async () => {
  const source = `export class Clock {
  constructor() {
    /** @type {number} */
    this._speed = 1;
  }

  /**
   * @return {number}
   * @ensures Object.is(result, this._speed)
   */
  get speed() {
    return this._speed;
  }
}

export class Timer extends Clock {
  /**
   * @return {number}
   * @ensures Object.is(result, this._speed)
   */
  get speed() {
    return super.speed;
  }
}`;
  const run = (body: string) => check({ 'timer.js': body });
  const right = await run(source);
  expect(right.diagnostics).toEqual([]);
  expect(right.verified).toContain('Timer.get.speed');
  const wrong = await run(source.replace('return super.speed;', 'return super.speed + 1;'));
  expect(wrong.diagnostics[0]?.message).toMatch(/Postcondition failed/);
  expect(wrong.verified).not.toContain('Timer.get.speed');
});

test('super expands the field read but keeps preconditions and replacement checks', async () => {
  const use = derived(method({ ensures: 'Object.is(result, this.n)', body: 'return super.size;' }));
  const run = (text: string) => check({ 'a.js': text + use });
  expect((await run(base)).verified).toContain('Derived.m');
  const guarded = await run(base.replace('get size()', '/** @requires this.n > 0 */\n  get size()'));
  expect(guarded.verified).not.toContain('Derived.m');
  expect(guarded.diagnostics[0]?.message).toMatch(/cannot be expanded/);
  const patched = await run(base + 'Object.defineProperty(Base.prototype, "size", {value: -1});\n');
  expect(patched.verified).not.toContain('Derived.m');
});
