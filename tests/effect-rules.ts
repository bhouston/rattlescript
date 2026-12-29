import { fits, holds, inputs } from './zod-rules.js';

// What each rule of an Effect schema says of a value that the schema gives. The tests prove these facts, and
// scripts/compare-effect.ts compares them with the published versions of Effect 3.
interface Rule {
  rule: string;
  type: string;
  fact: string;
  more: string;
}

const N = 'Schema.Number';
const T = 'Schema.String';
const number = (rules: string, fact: string, more: string): Rule => ({
  rule: `${N}.pipe(${rules.replace(/\b[a-z]\w*\(/gi, 'Schema.$&')})`,
  type: 'number',
  fact,
  more,
});
const string = (rules: string, fact: string, more: string): Rule => ({
  ...number(rules, fact, more),
  rule: `${T}.pipe(${rules.replace(/\b[a-z]\w*\(/gi, 'Schema.$&')})`,
  type: 'string',
});
const literal = (value: string, type: string, other: string): Rule => ({
  rule: `Schema.Literal(${value})`,
  type,
  fact: `$ === ${value}`,
  more: `$ === ${other}`,
});

// Each rule that gives a fact. `fact` is what the proof may use of a value `$`, and `more` is a little more, which a
// value that the library accepts breaks.
export const rules: Rule[] = [
  { rule: 'Schema.Int', type: 'number', fact: 'Number.isSafeInteger($)', more: '$ >= 0' },
  { rule: 'Schema.Positive', type: 'number', fact: '$ > 0', more: '$ >= 1' },
  { rule: N, type: 'number', fact: 'typeof $ === "number"', more: '!Number.isNaN($)' },
  number('nonNaN()', '!Number.isNaN($)', 'Number.isFinite($)'),
  number('finite()', 'Number.isFinite($)', '$ <= 1e308'),
  number('int()', 'Number.isSafeInteger($)', '$ >= 0'),
  number('greaterThan(2)', '$ > 2', '$ >= 3'),
  number('greaterThanOrEqualTo(-2.5)', '$ >= -2.5', '$ >= -2'),
  number('lessThan(2)', '$ < 2', '$ <= 1'),
  number('lessThanOrEqualTo(2)', '$ <= 2', '$ < 2'),
  number('between(-1, 2)', '$ >= -1 && $ <= 2', '$ > -1'),
  number('positive()', '$ > 0', '$ >= 1'),
  number('nonNegative()', '$ >= 0', '$ > 0'),
  number('negative()', '$ < 0', '$ <= -1'),
  number('nonPositive()', '$ <= 0', '$ < 0'),
  // Rules hold together, in any order.
  number('int(), between(1, 3)', 'Number.isInteger($) && $ >= 1 && $ <= 3', '$ <= 2'),
  number('greaterThan(1), greaterThanOrEqualTo(1)', '$ > 1', '$ >= 2'),
  number('greaterThanOrEqualTo(3), greaterThanOrEqualTo(1)', '$ >= 3', '$ > 3'),
  number('lessThanOrEqualTo(1), lessThanOrEqualTo(2), nonNaN()', '$ <= 1', '$ < 1'),
  number('nonNaN(), finite()', 'Number.isFinite($)', '$ <= 1e308'),
  {
    ...number('int()', '', ''),
    rule: `${N}.pipe(Schema.int()).pipe(Schema.positive())`,
    fact: '$ >= 1',
    more: '$ >= 2',
  },
  number('greaterThan(2, { title: "big", message: () => "too small" })', '$ > 2', '$ >= 3'),
  { ...number('', '$ > 2', '$ >= 3'), rule: `${N}.pipe(Schema.greaterThan(2)).annotations({ identifier: "Big" })` },
  string('minLength(2)', '$.length >= 2', '$.length >= 3'),
  string('maxLength(2)', '$.length <= 2', '$.length <= 1'),
  string('minLength(3), minLength(1)', '$.length >= 3', '$.length >= 4'),
  string('minLength(1), maxLength(3), maxLength(2)', '$.length >= 1 && $.length <= 2', '$.length === 2'),
  { rule: 'Schema.Boolean', type: 'boolean', fact: '$ === true || $ === false', more: '$ === true' },
  literal('"a"', 'string', '"b"'),
  literal('3', 'number', '6'),
  literal('-3n', 'bigint', '3n'),
  literal('true', 'boolean', 'false'),
];

const one = `${N}.pipe(Schema.greaterThanOrEqualTo(1))`;
const form = (rule: string, type: string, fact: string, more: string) => ({ rule, type, fact, more });
const array = (rule: string, fact: string, more: string) => form(rule, 'number[]', fact, more);
/** Fields of other kinds. `fact` and `more` are conditions on the value `$`, and some value breaks `more`. */
export const forms = [
  form('Schema.NullOr(Schema.Positive)', 'number | null', '$ === null || $ > 0', '$ !== null'),
  array(
    'Schema.NonEmptyArray(Schema.Int)',
    '$.length >= 1 && $.every((x) => Number.isSafeInteger(x))',
    '$.length >= 2',
  ),
  form(`Schema.optional(${one})`, 'number | undefined', '$ === undefined || $ >= 1', '$ !== undefined'),
  form(`Schema.optional(${T})`, 'string | undefined', '$ === undefined || $.length >= 0', '$ !== undefined'),
  form('Schema.Literal("a", "ab")', 'string', '$ === "a" || $ === "ab"', '$ === "a"'),
  form('Schema.Literal(null)', 'null', '$ === null', '$ !== null'),
  form('Schema.Literal("a", 5, null)', 'string | number | null', '$ === null || $ === "a" || $ === 5', '$ !== null'),
  form(`Schema.Union(${one}, Schema.Literal(null))`, 'number | null', '$ === null || $ >= 1', '$ !== null'),
  form(
    `Schema.optional(Schema.Union(${one}, Schema.Literal(null)))`,
    'number | null | undefined',
    '$ === null || $ === undefined || $ >= 1',
    '$ !== null',
  ),
  // Members of one kind with other rules. A value has those of one member.
  form(
    `Schema.Union(${N}.pipe(Schema.greaterThan(2)), ${N}.pipe(Schema.lessThan(0)))`,
    'number',
    '$ > 2 || $ < 0',
    '$ > 2',
  ),
  form(`Schema.Union(${one}, ${N}.pipe(Schema.lessThan(2)))`, 'number', '!Number.isNaN($)', '$ >= 1'),
  form(`Schema.Union(${one}, ${N})`, 'number', 'typeof $ === "number"', '$ >= 1'),
  form(`Schema.Union(${one}, Schema.Literal(-2))`, 'number', '$ === -2 || $ >= 1', '$ >= 1'),
  form(
    `Schema.Union(${one}, ${T}.pipe(Schema.minLength(2)))`,
    'number | string',
    'typeof $ === "number" ? $ >= 1 : $.length >= 2',
    'typeof $ === "number"',
  ),
  array(`Schema.Array(${one})`, '$.every((v) => v >= 1)', '$.length > 0'),
  array(`Schema.Array(${N})`, '$.length >= 0', '$.every((v) => !Number.isNaN(v))'),
  array(`Schema.Array(${N}).pipe(Schema.minItems(1))`, '$.length >= 1', '$.length >= 2'),
  array(`Schema.Array(${N}).pipe(Schema.maxItems(2))`, '$.length <= 2', '$.length <= 1'),
  // Unlike in Zod 3, a later rule does not take the place of an earlier one.
  array(`Schema.Array(${N}).pipe(Schema.minItems(2), Schema.minItems(1))`, '$.length >= 2', '$.length >= 3'),
  array(`Schema.Array(${N}).pipe(Schema.maxItems(1), Schema.maxItems(3))`, '$.length <= 1', '$.length <= 0'),
  array(
    `Schema.Array(${one}).pipe(Schema.minItems(1), Schema.maxItems(2))`,
    '$.length >= 1 && $.length <= 2 && $.every((v) => v >= 1)',
    '$.length === 1',
  ),
  form(
    `Schema.Array(Schema.Union(${one}, Schema.Literal(null)))`,
    '(number | null)[]',
    '$.every((v) => v === null || v >= 1)',
    '$.every((v) => v !== null)',
  ),
  form(`Schema.Array(${T}.pipe(Schema.minLength(2)))`, 'string[]', '$.every((v) => v.length >= 2)', '$.length === 0'),
  form(
    `Schema.optional(Schema.Array(${one}).pipe(Schema.minItems(1)))`,
    'number[] | undefined',
    '$ === undefined || $.length >= 1',
    '$ !== undefined',
  ),
  form(`Schema.Struct({ a: ${one} })`, '{ a: number }', '$.a >= 1', '$.a >= 2'),
  form(
    `Schema.optional(Schema.Struct({ a: ${one} }))`,
    '{ a: number } | undefined',
    '$ === undefined || $.a >= 1',
    '$ !== undefined',
  ),
  form(
    `Schema.Struct({ a: Schema.optional(${one}) })`,
    '{ a: number | undefined }',
    '$.a === undefined || $.a >= 1',
    '$.a !== undefined',
  ),
  form(
    `Schema.Array(Schema.Struct({ a: ${one} })).pipe(Schema.minItems(1))`,
    '{ a: number }[]',
    '$.length >= 1 && $.every((v) => v.a >= 1)',
    '$.length >= 2',
  ),
  // A condition between the fields of an object.
  {
    rule: 'Schema.Struct({ a: Schema.Number, b: Schema.Number }).pipe(Schema.filter((o) => o.a <= o.b, { message: () => "order" }))',
    type: '{ a: number, b: number }',
    fact: '$.a <= $.b',
    more: '$.a < $.b',
  },
  {
    rule: 'Schema.Struct({ a: Schema.Number, b: Schema.Number }).pipe(Schema.filter(({ a, b }) => a <= b)).pipe(Schema.filter((o) => o.a > 0))',
    type: '{ a: number, b: number }',
    fact: '$.a <= $.b && $.b > 0',
    more: '$.a < $.b',
  },
  {
    rule: 'Schema.Struct({ a: Schema.Number, b: Schema.optional(Schema.Number) }).pipe(Schema.filter((o) => o.b === undefined || o.a <= o.b))',
    type: '{ a: number, b: number | undefined }',
    fact: '$.b === undefined || $.a <= $.b',
    more: '$.b !== undefined',
  },
  {
    rule: 'Schema.optional(Schema.Struct({ a: Schema.Number, b: Schema.Number }).pipe(Schema.filter((o) => o.a <= o.b)))',
    type: '{ a: number, b: number } | undefined',
    fact: '$ === undefined || $.a <= $.b',
    more: '$ !== undefined',
  },
  {
    rule: 'Schema.Array(Schema.Struct({ a: Schema.Number, b: Schema.Number }).pipe(Schema.filter((o) => o.a <= o.b)))',
    type: '{ a: number, b: number }[]',
    fact: '$.every((v) => v.a <= v.b)',
    more: '$.every((v) => v.a < v.b)',
  },
  // The function of a filter gets a scalar itself, so it only accepts or rejects it.
  form(`${N}.pipe(Schema.filter((v) => v !== 2), Schema.greaterThan(1))`, 'number', '$ > 1', '$ > 2'),
];

/** The part of Effect that a comparison uses. */
export interface Library {
  Struct(fields: object): object;
  decodeUnknownSync(schema: object): (input: unknown) => unknown;
}

/** All objects in a value. */
const objectsIn = (value: unknown): object[] =>
  typeof value === 'object' && value !== null ? [value, ...Object.values(value).flatMap(objectsIn)] : [];

/** An input whose parts are the given ones for some reads, and then others that no rule accepts. */
function shifting(value: unknown, reads: number, other: unknown): unknown {
  if (typeof value !== 'object' || value === null || value instanceof Date) return value;
  const seen = new Map<PropertyKey, number>();
  return new Proxy(value, {
    get(target, key) {
      const before = seen.get(key) ?? 0;
      seen.set(key, before + 1);
      const own = Reflect.get(target, key) as unknown;
      if (typeof key === 'symbol') return own;
      if (before < reads) return shifting(own, reads, other);
      return key === 'length' ? (own as number) + 1 : other;
    },
  });
}

/** The values that a version of Effect gives for a field with a rule. Undefined if it has no such function. */
export function outputs(Schema: Library, rule: string, given: readonly unknown[] = inputs): unknown[] | undefined {
  let decode: (input: unknown) => unknown;
  try {
    decode = Schema.decodeUnknownSync(new Function('Schema', `return Schema.Struct({ x: ${rule} })`)(Schema) as object);
  } catch {
    return;
  }
  return given.flatMap((input) => {
    try {
      // Code can change one result, which must not change the next.
      for (const made of objectsIn(decode(input))) if (Array.isArray(made)) made.push(Symbol('spoiled'));
      return [(decode(input) as { x: unknown }).x];
    } catch {
      return [];
    }
  });
}

/** What a version of Effect gives against the facts, or nothing. */
export function differences(Schema: Library): string[] {
  const found: string[] = [];
  const shiftingInputs = [0, 1, 2, 3].flatMap((reads) =>
    [-5, undefined, Symbol('other')].flatMap((other) => inputs.map((one) => shifting(one, reads, other))),
  );
  for (const { rule, type, fact } of [...rules, ...forms]) {
    const wrong = (value: unknown) => !fits(value, type) || !holds(fact, value);
    const text = (value: unknown) =>
      typeof value === 'bigint' ? `${value}n` : (JSON.stringify(value) ?? String(value));
    for (const value of outputs(Schema, rule) ?? []) if (wrong(value)) found.push(`${rule} gives ${text(value)}`);
    for (const value of outputs(Schema, rule, shiftingInputs) ?? [])
      if (wrong(value)) found.push(`${rule} gives ${text(value)} for an input that changes while it is read`);
    // Other code can change the input later, so no part of it may be in the result.
    for (const input of inputs) {
      const parts = new Set(objectsIn(input));
      const results = outputs(Schema, rule, [input]) ?? [];
      if (results.flatMap(objectsIn).some((part) => parts.has(part))) found.push(`${rule} gives a part of its input`);
    }
  }
  return [...new Set(found)];
}
