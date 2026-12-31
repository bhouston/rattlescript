import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import ts from 'typescript';
import { stringFields } from '../packages/core/src/string-tokens.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-strings-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let index = 0;
async function check(source: string) {
  const file = join(dir, 'tokens' + ++index + '.js');
  writeFileSync(file, source);
  return verify([file], { isolated: true, numericMode: 'float64' });
}
const declaration = `class Angle {
  constructor(order) {
    /** @type {string} */
    this.order = order;
  }
`;

test('compares opaque strings and reports an order mismatch even with equal angles', async () => {
  const report = await check(
    declaration +
      `
    /** @param {Angle} other
     * @requires this.x === other.x
     * @ensures result === (this.order === other.order)
     */
    bad(other) { return this.x === other.x; }
  }`,
  );
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
  const inputs = report.diagnostics[0]!.counterexample!;
  expect(inputs['this.order']).toMatch(/^".*"$/);
  expect(inputs['this.order']).not.toEqual(inputs['other.order']);
});

test('preserves the initial token and alias identity through a defaulted setter', async () => {
  const report = await check(
    declaration +
      `
    /** @param {string} [order]
     * @ensures this.order === order
     */
    set(order = this.order) { this.order = order; return this; }
    /** @param {Angle} other
     * @snapshot initial = this.order
     * @ensures this.order === old(other.order)
     * @ensures this !== other || initial === other.order
     */
    copy(other) { return this.set(other.order); }
  }`,
  );
  expect(report).toEqual({ verified: ['Angle.set', 'Angle.copy'], diagnostics: [] });
});

test.each([
  'this.order * 2',
  's === 0n',
  's === this.x',
  'this.order === 1',
  'Math.abs(s)',
  "'x' === 1",
  "this.x === 'x'",
])('rejects unsupported string expression %s', async (expression) => {
  const report = await check(
    declaration +
      `
    /** @param {string} s
     * @ensures true
     */
    bad(s) { return ${expression}; }
  }`,
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(1);
});

test.each([
  ['return this.order + s', 'result === this.order + s', 'result === s + this.order'],
  ['return s < this.order', 'result === (s < this.order)', 'result === (s <= this.order)'],
  ["return s + 'x'", "result === s + 'x'", "result === 'x' + s"],
  ["return s === 'x' + 'y'", "result === (s === 'xy')", 'result === false'],
  ["return s < 'x'", "result === (s < 'x')", 'result === true'],
  ["return s.startsWith('x')", "result === s.startsWith('x')", "result === (s === 'x')"],
  ['this.order += s', 'this.order === old(this.order) + s', 'this.order === s'],
])('computes with strings: %s', async (body, right, wrong) => {
  const method = (claim: string) =>
    check(`${declaration}
    /** @param {string} s
     * @ensures ${claim}
     */
    good(s) { ${body}; }
  }`);
  expect(await method(right)).toEqual({ verified: ['Angle.good'], diagnostics: [] });
  expect((await method(wrong)).diagnostics[0]?.message).toBe('Postcondition failed');
});

test.each(['this.order = 0n', 'this.order *= s', 'this.x = s', 'this.order = other.order'])(
  'rejects incompatible assignments %s',
  async (assignment) => {
    const report = await check(
      declaration +
        `
    /** @param {string} s
     * @param {Numeric} other
     * @ensures true
     */
    bad(s,other) { ${assignment}; return this; }
  }
  class Numeric { /** @type {number} */ order; }`,
    );
    expect(report.verified).toEqual([]);
    expect(report.diagnostics).toHaveLength(1);
  },
);

test('a foreign class must respect explicitly declared string fields in read-only methods', async () => {
  const report = await check(
    declaration +
      `}
  class Other {
    /** @param {Angle} e
     * @ensures true
     */
    bad(e) { return e.order * 2; }
  }`,
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(1);
});

test.each(['string | number', "'xyz' | number", "('xyz' | null)", "'xyz' | string"])(
  'disallows narrowed or mixed string declarations %s',
  async (type) => {
    const report = await check(`class Helper {
      /** @type {${type}} */
      color = 'xyz';
      /** @type {boolean} */
      visible = true;
      /** @ensures this.visible === false */
      hide() { this.visible = false; }
      /** @ensures result */
      read() { return this.color === 'xyz'; }
    }`);
    expect(report.verified).toEqual(['Helper.hide']);
    expect(report.diagnostics.map((d) => d.message)).toEqual([
      expect.stringMatching(type.includes('null') ? /Postcondition failed/ : /Only plain string.*color/),
    ]);
  },
);

function declaredFields(members: string) {
  const file = ts.createSourceFile('vector.js', 'class Vector {\n' + members + '\n}', ts.ScriptTarget.Latest, true);
  const cls = file.statements[0];
  if (!ts.isClassDeclaration(cls)) throw new Error('Expected a class');
  return stringFields(cls);
}

test('only receiver writes participate in string field consistency checks', () => {
  const field = '/** @type {string} */\n order;\n';
  const assignment = 'constructor(other){\n/** @type {number} */\nother.order = 0;\n}';
  expect(declaredFields(field + assignment)).toEqual(new Set(['order']));
  expect(() => declaredFields(field + assignment.replace('other.order', 'this.order'))).toThrow(
    'Conflicting field types for order',
  );
});

test('declares literal unions as string fields and rejects conflicting unions', () => {
  expect(declaredFields("/** @type {'xyz'} */\n a;\n/** @type {('xyz' | 'zyx')} */\n b;")).toEqual(new Set(['a', 'b']));
  const again = "constructor(){\n/** @type {('zyx'|'xyz')} */\nthis.b = 'xyz';\n}";
  expect(declaredFields("/** @type {('xyz' | 'zyx')} */\n b;\n" + again)).toEqual(new Set(['b']));
  expect(() => declaredFields('/** @type {string} */\n b;\n' + again)).toThrow('Conflicting field types for b');
});

const node = `class Node {
  constructor(order) {
    /** @type {string} */
    this.order = order;
    /** @type {string} */
    this.name = order;
    /** @type {('low'|'medium'|'high')} */
    this.precision = 'low';
  }
`;
async function method(source: string) {
  const report = await check(node + source + '\n}');
  return report.diagnostics.length ? report.diagnostics[0]! : report.verified;
}

test('returns a constant string and rejects a different literal', async () => {
  const body = "getInputType() { return 'buffer'; }";
  expect(await method("/** @returns {string}\n * @ensures result === 'buffer' */\n" + body)).toEqual([
    'Node.getInputType',
  ]);
  expect(await method("/** @returns {string}\n * @ensures result !== 'float' */\n" + body)).toEqual([
    'Node.getInputType',
  ]);
  expect(await method("/** @returns {string}\n * @ensures result === 'float' */\n" + body)).toMatchObject({
    message: 'Postcondition failed',
  });
  // Without a string field or a declared result the ordinary string model applies.
  const report = await check("class Plain {\n/** @ensures result === 'float' */\n" + body + '\n}');
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('returns a declared string field and rejects another field', async () => {
  const body = 'getOrder() { return this.order; }';
  expect(await method('/** @returns {string}\n * @ensures result === this.order */\n' + body)).toEqual([
    'Node.getOrder',
  ]);
  const wrong = await method('/** @returns {string}\n * @ensures result === this.name */\n' + body);
  expect(wrong).toMatchObject({ message: 'Postcondition failed' });
  const inputs = (wrong as { counterexample: Record<string, string> }).counterexample;
  expect(inputs['this.order']).not.toEqual(inputs['this.name']);
  // An opaque field is not known to hold any particular literal.
  const literal = await method("/** @returns {string}\n * @ensures result === 'XYZ' */\n" + body);
  expect(literal).toMatchObject({ message: 'Postcondition failed' });
  expect((literal as { counterexample: Record<string, string> }).counterexample['this.order']).not.toBe('"XYZ"');
});

const clause = (param: string, type: string, ensures: string) =>
  '/** @param {' + param + '\n * @returns {' + type + '}\n * @ensures ' + ensures + ' */\n';
const branching = (ensures: string) => clause('number} x', 'string', ensures);
const predicate = (ensures: string) => clause('string} type', 'boolean', ensures);

test('returns a string on every branch', async () => {
  const body = "pick(x) { if (x > 0) { return this.order; } return 'none'; }";
  expect(await method(branching("result === (x > 0 ? this.order : 'none')") + body)).toEqual(['Node.pick']);
  expect(await method(branching("x > 0 || result === 'none'") + body)).toEqual(['Node.pick']);
  expect(await method(branching("result === 'none'") + body)).toMatchObject({ message: 'Postcondition failed' });
  expect(await method(branching('true') + 'mixed(x) { if (x > 0) { return this.order; } return 1; }')).toMatchObject({
    message: 'Expected string, got float64',
  });
});

test.each([
  ['@returns {number}', 'return this.order;', 'Expected float64, got string'],
  ['@returns {boolean}', "return 'buffer';", 'Expected boolean, got string'],
  ['@returns {string}', 'return 1;', 'Expected string, got float64'],
  ['@returns {string}', 'return this.x;', 'Expected string, got float64'],
  ["@returns {('a'|'b')}", 'return this.x;', 'Expected string, got float64'],
])('rejects a result of another sort: %s %s', async (type, body, message) => {
  const result = await method('/** ' + type + '\n * @ensures true */\nbad() { ' + body + ' }');
  expect(result).toMatchObject({ message });
});

test('an undeclared field is a number, never a string', async () => {
  expect(
    await method('/** @returns {string}\n * @ensures result === this.label */\ngetLabel() { return this.label; }'),
  ).toMatchObject({ message: 'Expected string, got float64' });
  expect(
    await method("/** @ensures this.label === 'a' */\nsetLabel() { this.label = 'a'; return this; }"),
  ).toMatchObject({ message: "Field label holds 'a', which is not a number. Declare its type" });
});

test('compares a string with literals and rejects a predicate over other literals', async () => {
  const body = "isScalar(type) { return type === 'float' || type === 'bool' || type === 'int'; }";
  expect(await method(predicate("result === (type === 'float' || type === 'bool' || type === 'int')") + body)).toEqual([
    'Node.isScalar',
  ]);
  expect(await method(predicate("type !== 'float' || result") + body)).toEqual(['Node.isScalar']);
  const wrong = await method(predicate("result === (type === 'float' || type === 'bool' || type === 'uint')") + body);
  expect(wrong).toMatchObject({ message: 'Postcondition failed' });
  expect(['"int"', '"uint"']).toContain((wrong as { counterexample: Record<string, string> }).counterexample.type);
  // Distinct literals are distinct strings, and equal literals are equal.
  expect(await method("/** @ensures result === false */\nsame() { return 'a' === 'b'; }")).toEqual(['Node.same']);
  expect(await method("/** @ensures result === true */\nsame() { return 'a' === 'b'; }")).toMatchObject({
    message: 'Postcondition failed',
  });
  expect(await method('/** @ensures result === true */\nsame() { return \'a\' === "a"; }')).toEqual(['Node.same']);
});

test('compares a declared string field with a literal', async () => {
  const body = "isXYZ() { return this.order === 'XYZ'; }";
  expect(await method("/** @ensures result === (this.order === 'XYZ') */\n" + body)).toEqual(['Node.isXYZ']);
  expect(await method("/** @ensures result === (this.order !== 'ZYX') */\n" + body)).toMatchObject({
    message: 'Postcondition failed',
  });
  expect(await method("/** @requires this.order === 'XYZ'\n * @ensures result */\n" + body)).toEqual(['Node.isXYZ']);
});

const union = "/** @param {('low'|'medium'|'high')} value\n";
test('a literal union parameter is one of its literals', async () => {
  const body = 'setPrecision(value) { this.precision = value; return this; }';
  expect(
    await method(
      union + ' * @returns {Node}\n * @ensures result === this\n * @ensures this.precision === value */\n' + body,
    ),
  ).toEqual(['Node.setPrecision']);
  expect(
    await method(
      union +
        " * @ensures this.precision === 'low' || this.precision === 'medium' || this.precision === 'high' */\n" +
        body,
    ),
  ).toEqual(['Node.setPrecision']);
  const outside = await method(
    union + " * @ensures this.precision === 'low' || this.precision === 'medium' */\n" + body,
  );
  expect(outside).toMatchObject({ message: 'Postcondition failed', counterexample: { value: '"high"' } });
  expect(await method(union + " * @ensures value === 'ultra' */\n" + body)).toMatchObject({
    message: 'Postcondition failed',
  });
});

test('a write must keep a field inside its declared union', async () => {
  const stored = (value: string, type = "('low'|'medium'|'high'|'ultra')") =>
    method(
      '/** @param {' +
        type +
        '} value\n * @ensures true */\nset(value) { this.precision = ' +
        value +
        '; return this; }',
    );
  expect(await stored("'medium'")).toEqual(['Node.set']);
  expect(await stored("'ultra'")).toMatchObject({
    message: 'Type invariant failed: "high"|"low"|"medium"',
  });
  expect(await stored('value')).toMatchObject({
    message: 'Type invariant failed: "high"|"low"|"medium"',
    counterexample: { value: '"ultra"' },
  });
  expect(await stored('value', 'string')).toMatchObject({
    message: 'Type invariant failed: "high"|"low"|"medium"',
  });
  expect(await stored('this.order')).toMatchObject({
    message: 'Type invariant failed: "high"|"low"|"medium"',
  });
  // An unreachable store needs no proof, and the entry value is in the union.
  expect(
    await method(
      "/** @ensures this.precision !== 'ultra' */\nkeep() { if (this.precision === 'ultra') { this.precision = 'ultra'; } return this; }",
    ),
  ).toEqual(['Node.keep']);
  expect(await stored('1')).toMatchObject({
    message:
      "Field precision is declared as ('low'|'medium'|'high') but holds 1, which has another type. Declare one type",
  });
});

test('a declared union result must hold', async () => {
  const contract = "/** @returns {('low'|'medium'|'high')}\n * @ensures true */\n";
  expect(await method(contract + 'get() { return this.precision; }')).toEqual(['Node.get']);
  expect(await method(contract + "get() { return 'low'; }")).toEqual(['Node.get']);
  expect(await method(contract + "get() { return 'ultra'; }")).toMatchObject({
    message: 'Return type invariant failed: "high"|"low"|"medium"',
  });
  expect(await method(contract + 'get() { return this.order; }')).toMatchObject({
    message: 'Return type invariant failed: "high"|"low"|"medium"',
  });
});

test.each(["('low'|null)", "?('low'|'high')"])(
  'a nullable string literal union parameter %s admits null',
  async (type) => {
    const checkUnion = (claim: string) =>
      method('/** @param {' + type + '} value\n * @ensures ' + claim + ' */\nbad(value) { return value === null; }');
    expect(await checkUnion('result === (value === null)')).toEqual(['Node.bad']);
    expect(await checkUnion('!result')).toMatchObject({ message: 'Postcondition failed' });
  },
);

test.each(["('low'|number)", "('low'|string)"])('rejects a mixed union parameter %s', async (type) => {
  const result = await method('/** @param {' + type + '} value\n * @ensures true */\nbad(value) { return this; }');
  expect(result).toHaveProperty('message');
});

test('a call must pass one of the literals of the parameter', async () => {
  const call = (value: string) =>
    method(
      union +
        ' * @ensures this.precision === value */\nsetPrecision(value) { this.precision = value; return this; }\n' +
        "/** @ensures this.precision === 'low' */\nreset() { return this.setPrecision(" +
        value +
        '); }',
    );
  expect(await call("'low'")).toEqual(['Node.setPrecision', 'Node.reset']);
  expect(await call("'high'")).toMatchObject({ message: 'Postcondition failed' });
  for (const value of ["'ultra'", 'this.order'])
    expect(await call(value)).toMatchObject({ message: 'Precondition failed calling Node.setPrecision' });
});

test('a string getter returns its declared field, and the empty string is a literal', async () => {
  expect(await method('/** @ensures result === this.order */\nget first() { return this.order; }')).toEqual([
    'Node.get.first',
  ]);
  expect(await method('/** @ensures result === this.name */\nget first() { return this.order; }')).toMatchObject({
    message: 'Postcondition failed',
  });
  const contract =
    "/** @param {('json'|'')} value\n * @returns {boolean}\n * @ensures result === (value !== 'json') */\n";
  expect(await method(contract + "isDefault(value) { return value === ''; }")).toEqual(['Node.isDefault']);
  expect(await method(contract + "isDefault(value) { return value !== ''; }")).toMatchObject({
    message: 'Postcondition failed',
  });
});

test('a literal union field leaves the methods that never name it on the ordinary path', async () => {
  const audio = (member: string) =>
    check(`class Audio {
  constructor() {
    /** @type {('empty'|'buffer')} */
    this.sourceType = 'empty';
  }
  ${member}
}`);
  // A nested numeric path is outside the token model, as it was before unions were string fields.
  const volume = await audio(
    '/** @return {float64}\n * @ensures Object.is(result, this.gain.gain.value) */\ngetVolume() { return this.gain.gain.value; }',
  );
  expect(volume).toEqual({ verified: ['Audio.getVolume'], diagnostics: [] });
  const named = await audio('/** @ensures true */\nlabel() { return this.sourceType + 1; }');
  expect(named.diagnostics).toEqual([]);
  const other = await check(`class Audio {
  /** @type {('empty'|'buffer')} */
  sourceType = 'empty';
}
class Mixer {
  /** @param {Audio} audio
   * @ensures true */
  bad(audio) { return audio.sourceType * 2; }
}`);
  expect(other.verified).toEqual([]);
  expect(other.diagnostics).toHaveLength(1);
});

test('read-only scalar fields of unrelated classes can have the same name', async () => {
  const source = `export class Curve {
    constructor() {
      /** @type {number} */
      this.points = 1;
    }
  }
  export class Path {
    constructor() {
      /** @type {boolean} */
      this.points = false;
      /** @type {Curve} */
      this.curve = new Curve();
    }
    /** @ensures Object.is(result, this.points ? 0 : this.curve.points)
     * @returns {number} */
    count() { return this.points ? 0 : this.curve.points; }
  }`;
  const good = await check(source);
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toEqual(['Path.count']);
  const wrong = await check(source.replace('return this.points ? 0', 'return this.points ? 1'));
  expect(wrong.diagnostics[0]?.message).toBe('Postcondition failed');
  const write = await check(source.replace('return this.points', 'this.points = true; return this.points'));
  expect(write.diagnostics[0]?.message).toContain('Conflicting declared types');
});

test('getters return update tokens and a nullable build stage', async () => {
  const source = `const Update = { NONE: 'none' };
class Node {
  constructor() {
    /** @type {string} */
    this.updateType = Update.NONE;
    /** @type {string} */
    this.updateBeforeType = Update.NONE;
  }
  /** @param {NodeFrame} [frame]
   * @return {string}
   * @ensures result === this.updateType */
  getUpdateType(/* frame */) { return this.updateType; }
  /** @return {string}
   * @ensures result === this.updateBeforeType */
  getUpdateBeforeType() { return this.updateBeforeType; }
}
class NodeBuilder {
  constructor() {
    /** @type {?('setup'|'analyze'|'generate')} */
    this.buildStage = null;
  }
  /** @return {?('setup'|'analyze'|'generate')}
   * @ensures result === this.buildStage */
  getBuildStage() { return this.buildStage; }
}`;
  expect(await check(source)).toEqual({
    verified: ['Node.getUpdateType', 'Node.getUpdateBeforeType', 'NodeBuilder.getBuildStage'],
    diagnostics: [],
  });
  const wrong = await check(source.replaceAll('result === this.', 'result !== this.'));
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics.map((d) => d.message)).toEqual(Array(3).fill('Postcondition failed'));
});

test('retains a string union alias on public and private TypeScript fields', async () => {
  const file = join(dir, 'parser.ts');
  const source = `type Mode = 'start' | 'done';
    export class Parser {
      mode: Mode = 'start';
      #state: Mode = 'start';
      /** @ensures this.mode === 'done' */
      finish(): void { this.mode = 'done'; this.#state = 'done'; }
      /** @ensures implies(limit < 0, !result) */
      isDone(limit: number): boolean { return limit >= 0 && this.#state === 'done'; }
    }`;
  writeFileSync(file, source);
  expect(await verify([file])).toEqual({ verified: ['Parser.finish', 'Parser.isDone'], diagnostics: [] });
  writeFileSync(file, source.replace("=== 'done'", "=== 'start'"));
  expect((await verify([file])).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
});
