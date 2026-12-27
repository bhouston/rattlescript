// What each rule of a Zod schema says of a value that the schema gives. The tests prove these facts, and
// scripts/compare-zod.ts compares them with the published versions of Zod.
export type Value = number | bigint | string | boolean;
interface Rule {
  rule: string;
  type: string;
  fact: string;
  more: string;
  witness?: Value;
}

export const samples: { [type: string]: Value[] } = {
  number: [
    NaN,
    0,
    -0,
    1,
    -1,
    0.5,
    -0.5,
    2,
    3,
    -2,
    2.5,
    -2.5,
    1.5,
    5e-324,
    -5e-324,
    1e300,
    -1e300,
    1.5e308,
    2 ** 53,
    -(2 ** 53),
    2 ** 53 - 1,
    1 - 2 ** 53,
    2 ** 53 + 2,
    Infinity,
    -Infinity,
  ],
  bigint: [0n, 1n, -1n, 2n, 3n, -2n, -3n, 2n ** 64n, -(2n ** 64n)],
  string: ['', 'a', 'ab', 'abc', 'abcd', 'abcde', '😀', '😀😀', '😀😀😀', 'a😀', 'e\u0301', '\ud83d', '  ab  '],
  boolean: [true, false],
};

// Each rule that gives a fact. `fact` is what the proof may use of a value `$`, and `more` is a little more, which a
// value that a library accepts breaks. `witness` is such a value, where the solver need not find one that Zod accepts.
export const rules: Rule[] = [
  { rule: 'z.number()', type: 'number', fact: '!Number.isNaN($)', more: 'Number.isFinite($)' },
  { rule: 'z.number().int()', type: 'number', fact: 'Number.isInteger($)', more: 'Number.isSafeInteger($)' },
  { rule: 'z.number().positive()', type: 'number', fact: '$ > 0', more: '$ >= 1' },
  { rule: 'z.number().nonnegative()', type: 'number', fact: '$ >= 0', more: '$ > 0' },
  { rule: 'z.number().negative()', type: 'number', fact: '$ < 0', more: '$ <= -1' },
  { rule: 'z.number().nonpositive()', type: 'number', fact: '$ <= 0', more: '$ < 0' },
  { rule: 'z.number().min(2)', type: 'number', fact: '$ >= 2', more: '$ > 2' },
  { rule: 'z.number().gte(-2.5)', type: 'number', fact: '$ >= -2.5', more: '$ >= -2' },
  { rule: 'z.number().max(2)', type: 'number', fact: '$ <= 2', more: '$ < 2' },
  { rule: 'z.number().lte(2, "small")', type: 'number', fact: '$ <= 2', more: '$ <= 1' },
  { rule: 'z.number().gt(2)', type: 'number', fact: '$ > 2', more: '$ >= 3' },
  { rule: 'z.number().lt(2, { message: "small" })', type: 'number', fact: '$ < 2', more: '$ <= 1' },
  { rule: 'z.number().finite()', type: 'number', fact: 'Number.isFinite($)', more: '$ <= 1e308' },
  {
    rule: 'z.number().safe()',
    type: 'number',
    fact: '$ >= -9007199254740991 && $ <= 9007199254740991',
    more: 'Number.isInteger($)',
  },
  {
    rule: 'z.number().int().min(1).max(3)',
    type: 'number',
    fact: 'Number.isInteger($) && $ >= 1 && $ <= 3',
    more: '$ <= 2',
  },
  { rule: 'z.bigint().min(2n)', type: 'bigint', fact: '$ >= 2n', more: '$ > 2n' },
  { rule: 'z.bigint().max(2n)', type: 'bigint', fact: '$ <= 2n', more: '$ < 2n' },
  { rule: 'z.bigint().gt(-2n)', type: 'bigint', fact: '$ > -2n', more: '$ > -1n' },
  { rule: 'z.bigint().lt(2n)', type: 'bigint', fact: '$ < 2n', more: '$ < 1n' },
  { rule: 'z.bigint().positive()', type: 'bigint', fact: '$ > 0n', more: '$ > 1n' },
  { rule: 'z.bigint().nonnegative()', type: 'bigint', fact: '$ >= 0n', more: '$ > 0n' },
  { rule: 'z.bigint().negative()', type: 'bigint', fact: '$ < 0n', more: '$ < -1n' },
  { rule: 'z.bigint().nonpositive()', type: 'bigint', fact: '$ <= 0n', more: '$ < 0n' },
  { rule: 'z.string().min(2)', type: 'string', fact: '$.length >= 2', more: '$.length >= 3' },
  { rule: 'z.string().nonempty()', type: 'string', fact: '$.length >= 1', more: '$.length >= 2' },
  // Zod 4 counts code points, so two emoji pass `.max(2)` with a length of 4.
  { rule: 'z.string().max(2)', type: 'string', fact: '$.length <= 4', more: '$.length <= 3', witness: '😀😀' },
  {
    rule: 'z.string().length(2)',
    type: 'string',
    fact: '$.length >= 2 && $.length <= 4',
    more: '$.length === 2',
    witness: '😀😀',
  },
  { rule: 'z.boolean()', type: 'boolean', fact: '$ === true || $ === false', more: '$ === true' },
  { rule: 'z.literal("a")', type: 'string', fact: '$ === "a"', more: '$ === "b"' },
  { rule: 'z.literal(5)', type: 'number', fact: '$ === 5', more: '$ === 6' },
  { rule: 'z.literal(-7n)', type: 'bigint', fact: '$ === -7n', more: '$ === 7n' },
  { rule: 'z.literal(true)', type: 'boolean', fact: '$ === true', more: '$ === false' },
];

/**
 * Fields of other kinds. `fact` and `more` are conditions on the value `$`. Zod gives a value that breaks `more` for some
 * input of `inputs`.
 */
export const forms: { rule: string; type: string; fact: string; more: string }[] = [
  {
    rule: 'z.number().min(1).optional()',
    type: 'number | undefined',
    fact: '$ === undefined || $ >= 1',
    more: '$ !== undefined',
  },
  {
    rule: 'z.string().optional()',
    type: 'string | undefined',
    fact: '$ === undefined || $.length >= 0',
    more: '$ !== undefined',
  },
  {
    rule: 'z.number().min(1).nullable()',
    type: 'number | null',
    fact: '$ === null || $ >= 1',
    more: '$ !== null',
  },
  {
    rule: 'z.number().min(1).nullish()',
    type: 'number | null | undefined',
    fact: '$ === null || $ === undefined || $ >= 1',
    more: '$ !== null',
  },
  { rule: 'z.number().min(1).default(2)', type: 'number', fact: '$ >= 1', more: '$ >= 2' },
  { rule: 'z.number().min(1).default(0)', type: 'number', fact: '$ === 0 || $ >= 1', more: '$ >= 1' },
  { rule: 'z.number().min(1).default(-0)', type: 'number', fact: '$ === 0 || $ >= 1', more: '$ >= 1' },
  {
    rule: 'z.number().min(1).default(0).default(-5)',
    type: 'number',
    fact: '$ === 0 || $ === -5 || $ >= 1',
    more: '$ >= 0',
  },
  {
    rule: 'z.number().min(1).optional().default(0)',
    type: 'number',
    fact: '$ === 0 || $ >= 1',
    more: '$ >= 1',
  },
  {
    rule: 'z.number().min(1).default(0).optional()',
    type: 'number | undefined',
    fact: '$ === undefined || $ === 0 || $ >= 1',
    more: '$ === undefined || $ >= 1',
  },
  {
    rule: 'z.number().min(1).nullable().default(null)',
    type: 'number | null',
    fact: '$ === null || $ >= 1',
    more: '$ !== null',
  },
  {
    rule: 'z.number().min(1).default(0).nullable()',
    type: 'number | null',
    fact: '$ === null || $ === 0 || $ >= 1',
    more: '$ === null || $ >= 1',
  },
  { rule: 'z.string().min(2).default("")', type: 'string', fact: '$ === "" || $.length >= 2', more: '$.length >= 2' },
  { rule: 'z.boolean().default(true)', type: 'boolean', fact: '$ === true || $ === false', more: '$ === true' },
  { rule: 'z.bigint().min(1n).default(0n)', type: 'bigint', fact: '$ === 0n || $ >= 1n', more: '$ >= 1n' },
  { rule: 'z.enum(["a", "ab"])', type: 'string', fact: '$ === "a" || $ === "ab"', more: '$ === "a"' },
  { rule: 'z.enum(["a", "ab"]).default("ab")', type: 'string', fact: '$ === "a" || $ === "ab"', more: '$ === "ab"' },
  {
    rule: 'z.enum(["a", "ab"]).nullable()',
    type: 'string | null',
    fact: '$ === null || $ === "a" || $ === "ab"',
    more: '$ !== null',
  },
  { rule: 'z.literal(null)', type: 'null', fact: '$ === null', more: '$ !== null' },
  {
    rule: 'z.literal("a").optional()',
    type: 'string | undefined',
    fact: '$ === undefined || $ === "a"',
    more: '$ === "a"',
  },
  // Members that overlap, and a member that has every value of another.
  {
    rule: 'z.union([z.number().min(2), z.number().max(-1)])',
    type: 'number',
    fact: '$ >= 2 || $ <= -1',
    more: '$ >= 2',
  },
  { rule: 'z.union([z.number().min(1), z.number().max(2)])', type: 'number', fact: '!Number.isNaN($)', more: '$ >= 1' },
  { rule: 'z.union([z.number().min(1), z.literal(-2)])', type: 'number', fact: '$ === -2 || $ >= 1', more: '$ >= 1' },
  {
    rule: 'z.union([z.literal("a"), z.literal("ab")])',
    type: 'string',
    fact: '$ === "a" || $ === "ab"',
    more: '$ === "a"',
  },
  {
    rule: 'z.union([z.number().min(1), z.string().min(2)])',
    type: 'number | string',
    fact: 'typeof $ === "number" ? $ >= 1 : $.length >= 2',
    more: 'typeof $ === "number"',
  },
  {
    rule: 'z.union([z.number().min(1), z.string().min(2), z.null()]).optional()',
    type: 'number | string | null | undefined',
    fact: 'typeof $ === "number" ? $ >= 1 : typeof $ === "string" ? $.length >= 2 : true',
    more: '$ !== null',
  },
  {
    rule: 'z.number().min(1).or(z.boolean())',
    type: 'number | boolean',
    fact: 'typeof $ !== "number" || $ >= 1',
    more: 'typeof $ === "number"',
  },
  {
    rule: 'z.union([z.number().min(1), z.number().optional()])',
    type: 'number | undefined',
    fact: '$ === undefined || !Number.isNaN($)',
    more: '$ === undefined || $ >= 1',
  },
  {
    rule: 'z.union([z.number().min(1).default(0), z.string().min(2)])',
    type: 'number | string',
    fact: 'typeof $ === "number" ? $ === 0 || $ >= 1 : $.length >= 2',
    more: 'typeof $ === "number" ? $ >= 1 : $.length >= 2',
  },
  { rule: 'z.array(z.number().min(1))', type: 'number[]', fact: '$.every((v) => v >= 1)', more: '$.length > 0' },
  { rule: 'z.array(z.number()).min(1)', type: 'number[]', fact: '$.length >= 1', more: '$.every((v) => v >= 1)' },
  { rule: 'z.array(z.number()).max(2)', type: 'number[]', fact: '$.length <= 2', more: '$.length <= 1' },
  { rule: 'z.number().array().length(2)', type: 'number[]', fact: '$.length === 2', more: '$.length === 1' },
  {
    rule: 'z.array(z.number().int().min(1)).nonempty()',
    type: 'number[]',
    fact: '$.length >= 1 && $.every((v) => Number.isInteger(v))',
    more: '$.length >= 2',
  },
  {
    rule: 'z.array(z.number().min(1)).min(2).default([])',
    type: 'number[]',
    fact: '$.length === 0 || $.length >= 2',
    more: '$.length >= 1',
  },
  {
    rule: 'z.array(z.number().min(1).optional())',
    type: '(number | undefined)[]',
    fact: '$.every((v) => v === undefined || v >= 1)',
    more: '$.every((v) => v !== undefined)',
  },
  {
    rule: 'z.array(z.number().min(1).default(0))',
    type: 'number[]',
    fact: '$.every((v) => v === 0 || v >= 1)',
    more: '$.every((v) => v >= 1)',
  },
  {
    rule: 'z.array(z.string().min(2))',
    type: 'string[]',
    fact: '$.every((v) => v.length >= 2)',
    more: '$.length === 0',
  },
  {
    rule: 'z.array(z.enum(["a", "ab"]))',
    type: 'string[]',
    fact: '$.every((v) => v === "a" || v === "ab")',
    more: '$.every((v) => v === "a")',
  },
  { rule: 'z.object({ a: z.number().min(1) })', type: '{ a: number }', fact: '$.a >= 1', more: '$.a >= 2' },
  {
    rule: 'z.object({ a: z.number().min(1).optional() })',
    type: '{ a: number | undefined }',
    fact: '$.a === undefined || $.a >= 1',
    more: '$.a !== undefined',
  },
  {
    rule: 'z.object({ a: z.array(z.number().min(1)) })',
    type: '{ a: number[] }',
    fact: '$.a.every((v) => v >= 1)',
    more: '$.a.length > 0',
  },
  {
    rule: 'z.array(z.object({ a: z.number().min(1) })).max(2)',
    type: '{ a: number }[]',
    fact: '$.length <= 2 && $.every((v) => v.a >= 1)',
    more: '$.every((v) => v.a >= 2)',
  },
  { rule: 'z.number().min(1).refine((v) => v !== 2)', type: 'number', fact: '$ >= 1', more: '$ >= 2' },
  {
    rule: 'z.number().optional().refine(() => true).describe("d")',
    type: 'number | undefined',
    fact: '$ === undefined || !Number.isNaN($)',
    more: '$ !== undefined',
  },
  {
    rule: 'z.number().min(1).optional().readonly()',
    type: 'number | undefined',
    fact: '$ === undefined || $ >= 1',
    more: '$ !== undefined',
  },
  {
    rule: 'z.array(z.number().min(1)).readonly()',
    type: 'number[]',
    fact: '$.every((v) => v >= 1)',
    more: '$.length > 0',
  },
  { rule: 'z.coerce.number().min(1)', type: 'number', fact: '$ >= 1', more: '$ >= 2' },
  { rule: 'z.coerce.number()', type: 'number', fact: '!Number.isNaN($)', more: '$ >= 1' },
  { rule: 'z.coerce.string().min(2)', type: 'string', fact: '$.length >= 2', more: '$.length >= 3' },
  { rule: 'z.coerce.boolean()', type: 'boolean', fact: '$ === true || $ === false', more: '$ === true' },
  { rule: 'z.coerce.bigint().min(1n)', type: 'bigint', fact: '$ >= 1n', more: '$ >= 2n' },
  {
    rule: 'z.coerce.number().min(1).optional()',
    type: 'number | undefined',
    fact: '$ === undefined || $ >= 1',
    more: '$ !== undefined',
  },
];

const scalars = [...Object.values(samples).flat(), null, undefined, '12', '-1', [], {}];
const few = [1, 2, -1, 0, NaN, 'a', 'ab', 'b', null, undefined];
const objects = [
  ...few.map((a) => ({ a, b: 1 })),
  { b: 1 },
  { a: [] },
  { a: [1, 2] },
  { a: [0] },
  Object.create({ a: 1 }),
];
const items = [...few, { a: 1, b: 1 }, { a: 0 }, {}];
/** Values of a field that a schema may accept, and `{}` for a field that is missing. */
export const inputs: object[] = [
  {},
  ...[
    ...scalars,
    ...objects,
    ...items.map((one) => [one]),
    ...items.flatMap((one) => items.map((other) => [one, other])),
    [1, 2, 3],
    // An array with a hole.
    Object.assign([1], { length: 2 }),
    Object.assign([1], { extra: 1 }),
    { length: 1, 0: 1 },
  ].map((x) => ({ x, unknown: 1 })),
];

/** Whether a value has the type, which is a union, an array or an object with the field `a` alone. */
export function fits(value: unknown, type: string): boolean {
  if (type.endsWith('[]')) {
    const element = type.slice(0, -2).replace(/^\((.*)\)$/, '$1');
    return Array.isArray(value) && Array.from(value as unknown[]).every((one) => fits(one, element));
  }
  if (type.startsWith('{')) {
    const given = value as { a?: unknown };
    return Object.keys(given).every((key) => key === 'a') && fits(given.a, type.slice('{ a: '.length, -' }'.length));
  }
  return type.split(' | ').includes(value === null ? 'null' : typeof value);
}

export const holds = (claim: string, value: unknown) => new Function('$', `return ${claim}`)(value) as boolean;

/** The part of Zod that a comparison uses. */
export interface Library {
  object(fields: object): { safeParse(input: unknown): { success: boolean; data?: unknown } };
}

/** The values that a version of Zod gives for a field with a rule. Undefined if it has no such method. */
export function outputs(z: Library, rule: string, given: readonly unknown[] = inputs): unknown[] | undefined {
  let schema: ReturnType<Library['object']>;
  try {
    schema = new Function('z', `return z.object({ x: ${rule} })`)(z) as typeof schema;
  } catch {
    return;
  }
  return given.flatMap((input) => {
    let result: ReturnType<typeof schema.safeParse>;
    try {
      result = schema.safeParse(input);
    } catch {
      // Some conversions throw, as `BigInt('a')` does. The function that parses then gives no value.
      return [];
    }
    return result.success ? [(result.data as { x: unknown }).x] : [];
  });
}

/** What a version of Zod gives against the facts, or nothing. */
export function differences(z: Library): string[] {
  return [...rules, ...forms].flatMap(({ rule, type, fact }) =>
    (outputs(z, rule) ?? [])
      .filter((value) => !fits(value, type) || !holds(fact, value))
      .map(
        (value) =>
          `${rule} gives ${typeof value === 'bigint' ? `${value}n` : (JSON.stringify(value) ?? String(value))}`,
      ),
  );
}
