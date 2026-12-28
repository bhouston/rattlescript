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
  // Repeated and mixed rules, which all hold.
  { rule: 'z.number().min(3).min(1)', type: 'number', fact: '$ >= 3', more: '$ > 3' },
  { rule: 'z.number().min(1).min(3)', type: 'number', fact: '$ >= 3', more: '$ > 3' },
  { rule: 'z.number().max(1).max(2)', type: 'number', fact: '$ <= 1', more: '$ < 1' },
  { rule: 'z.number().gt(1).min(1)', type: 'number', fact: '$ > 1', more: '$ >= 2' },
  { rule: 'z.number().min(2).gt(1)', type: 'number', fact: '$ >= 2', more: '$ > 2' },
  { rule: 'z.number().lt(2).lte(2).negative()', type: 'number', fact: '$ < 0', more: '$ <= -1' },
  { rule: 'z.number().positive().nonnegative().min(-1)', type: 'number', fact: '$ > 0', more: '$ >= 1' },
  {
    rule: 'z.number().int().min(2).int().min(1).finite()',
    type: 'number',
    fact: 'Number.isInteger($) && $ >= 2',
    more: '$ >= 3',
  },
  {
    rule: 'z.number().safe().max(1e300).safe()',
    type: 'number',
    fact: '$ <= 9007199254740991',
    more: 'Number.isInteger($)',
  },
  { rule: 'z.bigint().min(3n).min(1n)', type: 'bigint', fact: '$ >= 3n', more: '$ > 3n' },
  { rule: 'z.bigint().max(1n).max(2n)', type: 'bigint', fact: '$ <= 1n', more: '$ < 1n' },
  { rule: 'z.bigint().gt(1n).min(1n)', type: 'bigint', fact: '$ > 1n', more: '$ > 2n' },
  {
    rule: 'z.bigint().positive().max(3n).nonnegative().lt(3n)',
    type: 'bigint',
    fact: '$ > 0n && $ < 3n',
    more: '$ > 1n',
  },
  { rule: 'z.string().min(3).min(1)', type: 'string', fact: '$.length >= 3', more: '$.length >= 4' },
  { rule: 'z.string().min(3).nonempty()', type: 'string', fact: '$.length >= 3', more: '$.length >= 4' },
  { rule: 'z.string().nonempty().min(2)', type: 'string', fact: '$.length >= 2', more: '$.length >= 3' },
  { rule: 'z.string().max(1).max(2)', type: 'string', fact: '$.length <= 2', more: '$.length <= 1', witness: '😀' },
  {
    rule: 'z.string().length(2).min(1)',
    type: 'string',
    fact: '$.length >= 2 && $.length <= 4',
    more: '$.length === 2',
    witness: '😀😀',
  },
  {
    rule: 'z.string().min(1).max(3).length(2)',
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
 * input of `inputs`. Without `more`, only an older version of Zod accepts an input.
 */
export const forms: { rule: string; type: string; fact: string; more?: string }[] = [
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
  // In Zod 3 a later rule for the length of an array can take the place of an earlier one.
  { rule: 'z.array(z.number()).min(3).nonempty()', type: 'number[]', fact: '$.length >= 1', more: '$.length >= 2' },
  { rule: 'z.array(z.number()).min(3).min(1)', type: 'number[]', fact: '$.length >= 1', more: '$.length >= 2' },
  { rule: 'z.array(z.number()).nonempty().min(2)', type: 'number[]', fact: '$.length >= 2', more: '$.length >= 3' },
  { rule: 'z.array(z.number()).nonempty().min(0)', type: 'number[]', fact: '$.length >= 0', more: '$.length >= 1' },
  { rule: 'z.array(z.number()).max(1).max(3)', type: 'number[]', fact: '$.length <= 3', more: '$.length <= 2' },
  { rule: 'z.array(z.number()).max(3).max(1)', type: 'number[]', fact: '$.length <= 1', more: '$.length <= 0' },
  {
    rule: 'z.array(z.number()).min(1).max(2)',
    type: 'number[]',
    fact: '$.length >= 1 && $.length <= 2',
    more: '$.length === 1',
  },
  {
    rule: 'z.array(z.number()).min(2).max(1).min(1).max(3)',
    type: 'number[]',
    fact: '$.length >= 1 && $.length <= 3',
    more: '$.length <= 2',
  },
  { rule: 'z.array(z.number()).length(2).length(3)', type: 'number[]', fact: '$.length === 3', more: '$.length === 2' },
  {
    rule: 'z.array(z.number()).length(2).min(1)',
    type: 'number[]',
    fact: '$.length >= 1 && $.length <= 2',
    more: '$.length === 1',
  },
  {
    rule: 'z.array(z.number()).length(2).nonempty()',
    type: 'number[]',
    fact: '$.length >= 1 && $.length <= 2',
    more: '$.length === 1',
  },
  {
    rule: 'z.array(z.number()).length(2).max(3)',
    type: 'number[]',
    fact: '$.length >= 2 && $.length <= 3',
    more: '$.length === 3',
  },
  { rule: 'z.array(z.number()).min(1).length(2)', type: 'number[]', fact: '$.length === 2', more: '$.length === 1' },
  { rule: 'z.array(z.number()).max(3).length(2)', type: 'number[]', fact: '$.length === 2', more: '$.length === 1' },
  { rule: 'z.array(z.number()).min(3).length(2)', type: 'number[]', fact: '$.length === 2' },
  { rule: 'z.array(z.number()).max(2).length(3)', type: 'number[]', fact: '$.length === 3' },
  { rule: 'z.array(z.number()).min(3).min(1 + 0)', type: 'number[]', fact: '$.length >= 0', more: '$.length >= 2' },
  { rule: 'z.array(z.number()).max(1).max(1 + 2)', type: 'number[]', fact: '$.length >= 0', more: '$.length <= 2' },
  {
    rule: 'z.array(z.number()).min(3).nonempty().default([])',
    type: 'number[]',
    fact: '$.length >= 0',
    more: '$.length >= 1',
  },
  {
    rule: 'z.array(z.number()).length(3).min(2).default([])',
    type: 'number[]',
    fact: '$.length === 0 || $.length >= 2 && $.length <= 3',
    more: '$.length >= 1',
  },
  {
    rule: 'z.array(z.object({ a: z.number().min(1) })).min(3).min(1)',
    type: '{ a: number }[]',
    fact: '$.length >= 1 && $.every((v) => v.a >= 1)',
    more: '$.length >= 2',
  },
  // Methods that repeat.
  {
    rule: 'z.number().min(1).optional().optional()',
    type: 'number | undefined',
    fact: '$ === undefined || $ >= 1',
    more: '$ !== undefined',
  },
  {
    rule: 'z.number().min(2).min(1).optional().nullable()',
    type: 'number | null | undefined',
    fact: '$ === null || $ === undefined || $ >= 2',
    more: '$ !== null',
  },
  {
    rule: 'z.number().min(1).or(z.boolean()).or(z.null())',
    type: 'number | boolean | null',
    fact: 'typeof $ !== "number" || $ >= 1',
    more: '$ !== null',
  },
  {
    rule: 'z.string().min(2).min(1).default("").default("a")',
    type: 'string',
    fact: '$ === "" || $ === "a" || $.length >= 2',
    more: '$ === "a" || $.length >= 3',
  },
  { rule: 'z.object({ a: z.number().min(1) })', type: '{ a: number }', fact: '$.a >= 1', more: '$.a >= 2' },
  {
    rule: 'z.object({ a: z.number().min(1) }).nullable()',
    type: '{ a: number } | null',
    fact: '$ === null || $.a >= 1',
    more: '$ === null || $.a >= 2',
  },
  {
    rule: 'z.object({ a: z.number().min(1) }).optional()',
    type: '{ a: number } | undefined',
    fact: '$ === undefined || $.a >= 1',
    more: '$ !== undefined',
  },
  {
    rule: 'z.object({ a: z.number().min(1) }).nullish()',
    type: '{ a: number } | null | undefined',
    fact: '$ == null || $.a >= 1',
    more: '$ !== null',
  },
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
  {
    rule: 'z.array(z.number().min(1)).min(1).optional()',
    type: 'number[] | undefined',
    fact: '$ === undefined || ($.length >= 1 && $.every((v) => v >= 1))',
    more: '$ !== undefined',
  },
  {
    rule: 'z.array(z.number().min(1)).nullable()',
    type: 'number[] | null',
    fact: '$ === null || $.every((v) => v >= 1)',
    more: '$ === null || $.length > 0',
  },
  {
    rule: 'z.array(z.object({ a: z.number().min(1) })).max(2).nullish()',
    type: '{ a: number }[] | null | undefined',
    fact: '$ === null || $ === undefined || ($.length <= 2 && $.every((v) => v.a >= 1))',
    more: '$ !== null',
  },
  {
    rule: 'z.array(z.string().min(2)).default([]).nullable()',
    type: 'string[] | null',
    fact: '$ === null || $.every((v) => v.length >= 2)',
    more: '$ !== null',
  },
  {
    rule: 'z.array(z.number().min(1)).nonempty().optional().nullable().readonly()',
    type: 'number[] | null | undefined',
    fact: '$ === null || $ === undefined || $.length >= 1',
    more: '$ === null || $ === undefined || $.length >= 2',
  },
  { rule: 'z.date()', type: 'Date', fact: '!Number.isNaN($.getTime())', more: '$.getTime() > 0' },
  {
    rule: 'z.date().min(new Date(0)).max(new Date(5))',
    type: 'Date',
    fact: '!Number.isNaN($.getTime())',
    more: '$.getTime() > 0',
  },
  {
    rule: 'z.date().nullable()',
    type: 'Date | null',
    fact: '$ === null || !Number.isNaN($.getTime())',
    more: '$ !== null',
  },
  {
    rule: 'z.date().optional()',
    type: 'Date | undefined',
    fact: '$ === undefined || !Number.isNaN($.getTime())',
    more: '$ !== undefined',
  },
  {
    rule: 'z.union([z.date(), z.number().min(1)])',
    type: 'Date | number',
    fact: 'typeof $ === "number" ? $ >= 1 : !Number.isNaN($.getTime())',
    more: 'typeof $ === "number"',
  },
  // A condition between the fields of an object.
  {
    rule: 'z.object({ a: z.number(), b: z.number() }).refine((o) => o.a <= o.b, { message: "order", path: ["b"] })',
    type: '{ a: number, b: number }',
    fact: '$.a <= $.b',
    more: '$.a < $.b',
  },
  {
    rule: 'z.object({ a: z.number(), b: z.number() }).refine(({ a, b }) => a <= b).refine((o) => o.a > 0)',
    type: '{ a: number, b: number }',
    fact: '$.a <= $.b && $.b > 0',
    more: '$.a < $.b',
  },
  {
    rule: 'z.object({ a: z.number(), b: z.number().optional() }).refine((o) => o.b === undefined || o.a <= o.b)',
    type: '{ a: number, b: number | undefined }',
    fact: '$.b === undefined || $.a <= $.b',
    more: '$.b !== undefined',
  },
  {
    rule: 'z.object({ a: z.number(), b: z.number() }).refine((o) => o.a <= o.b).optional()',
    type: '{ a: number, b: number } | undefined',
    fact: '$ === undefined || $.a <= $.b',
    more: '$ !== undefined',
  },
  {
    rule: 'z.array(z.object({ a: z.number(), b: z.number() }).refine((o) => o.a <= o.b))',
    type: '{ a: number, b: number }[]',
    fact: '$.every((v) => v.a <= v.b)',
    more: '$.every((v) => v.a < v.b)',
  },
  { rule: 'z.coerce.date()', type: 'Date', fact: '!Number.isNaN($.getTime())', more: '$.getTime() > 0' },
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

const dates = [new Date(0), new Date(5), new Date(NaN), Object.create(Date.prototype) as unknown];
const scalars = [...Object.values(samples).flat(), null, undefined, '12', '-1', [], {}, ...dates];
const few = [1, 2, -1, 0, NaN, 'a', 'ab', 'b', null, undefined];
const objects = [
  ...few.map((a) => ({ a, b: 1 })),
  { a: 1, b: 2 },
  { a: 2, b: 1 },
  { a: NaN, b: 1 },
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

/** Whether a value has the type, which is a union, an array or an object with the field `a`, and perhaps `b`, which can be null or undefined. */
export function fits(value: unknown, type: string): boolean {
  const [, whole, nil] = /^(.*[}\]]) \| (null|undefined|null \| undefined)$/.exec(type) ?? [];
  if (whole)
    return value === null || value === undefined ? nil!.split(' | ').includes(String(value)) : fits(value, whole);
  if (type.endsWith('[]')) {
    const element = type.slice(0, -2).replace(/^\((.*)\)$/, '$1');
    return Array.isArray(value) && Array.from(value as unknown[]).every((one) => fits(one, element));
  }
  if (type.startsWith('{')) {
    const given = value as { a?: unknown; b?: unknown };
    const [, a, b] = /^\{ a: (.*?)(?:, b: (.*))? \}$/.exec(type)!;
    if (typeof value !== 'object' || !value || !Object.keys(given).every((key) => key === 'a' || (b && key === 'b')))
      return false;
    return fits(given.a, a!) && (!b || fits(given.b, b));
  }
  const kind = value === null ? 'null' : value instanceof Date ? 'Date' : typeof value;
  return type.split(' | ').includes(kind);
}

export const holds = (claim: string, value: unknown) => new Function('$', `return ${claim}`)(value) as boolean;

/** The part of Zod that a comparison uses. */
export interface Library {
  object(fields: object): {
    safeParse(input: unknown): Parsed;
    safeParseAsync(input: unknown): Promise<Parsed>;
  };
}
interface Parsed {
  success: boolean;
  data?: unknown;
}

/** Add to each array of a value something that no schema here accepts. */
function spoil(value: unknown): void {
  if (typeof value !== 'object' || value === null) return;
  Object.values(value).forEach(spoil);
  if (Array.isArray(value) && !Object.isFrozen(value)) value.push(Symbol('spoiled'));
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
      // Code can change one result, which must not change the next.
      spoil(schema.safeParse(input).data);
      result = schema.safeParse(input);
    } catch {
      // Some conversions throw, as `BigInt('a')` does. The function that parses then gives no value.
      return [];
    }
    return result.success ? [(result.data as { x: unknown }).x] : [];
  });
}

/** Rules inside an object or an array, which wait there. */
const waiting: typeof forms = [
  {
    rule: 'z.array(z.number().min(1).refine(async () => true)).max(1)',
    type: 'number[]',
    fact: '$.length <= 1 && $.every((v) => v >= 1)',
  },
  {
    rule: 'z.array(z.object({ a: z.number().min(1).refine(async () => true).default(0) })).min(1)',
    type: '{ a: number }[]',
    fact: '$.length >= 1 && $.every((v) => v.a === 0 || v.a >= 1)',
  },
  {
    rule: 'z.union([z.number().min(1).refine(async () => true), z.string().min(2)]).optional()',
    type: 'number | string | undefined',
    fact: '$ === undefined || (typeof $ === "number" ? $ >= 1 : $.length >= 2)',
  },
];

/** What other code can do with an input while a parse waits: remove or replace everything in it. */
const changes = ['nothing', 'remove', 'replace'] as const;
function change(value: unknown, how: (typeof changes)[number]): void {
  if (typeof value !== 'object' || value === null || how === 'nothing') return;
  Object.values(value).forEach((part) => change(part, how));
  const fields = value as { [key: string]: unknown };
  for (const key of Object.keys(value))
    if (how === 'remove') delete fields[key];
    else fields[key] = Symbol('changed');
  if (Array.isArray(value)) value.length = how === 'remove' ? 0 : value.length + 1;
}

/** The same as {@link outputs} for `safeParseAsync` and a rule that waits. Other code changes the input meanwhile. */
export async function waitingOutputs(
  z: Library,
  rule: string,
  how: (typeof changes)[number] = 'nothing',
): Promise<unknown[] | undefined> {
  let schema: ReturnType<Library['object']>;
  try {
    schema = new Function('z', `return z.object({ x: ${rule}.refine(async () => { await null; return true; }) })`)(
      z,
    ) as typeof schema;
  } catch {
    return;
  }
  const found: unknown[] = [];
  for (const given of inputs) {
    const input = how === 'nothing' ? given : structuredClone(given);
    try {
      const parsed = schema.safeParseAsync(input);
      change(input, how);
      const result = await parsed;
      if (result.success) found.push((result.data as { x: unknown }).x);
    } catch {
      // As in `outputs`.
    }
  }
  return found;
}

const against = (values: unknown[], { rule, type, fact }: (typeof forms)[number], verb = 'gives') =>
  values
    .filter((value) => !fits(value, type) || !holds(fact, value))
    .map(
      (value) =>
        `${rule} ${verb} ${typeof value === 'bigint' ? `${value}n` : (JSON.stringify(value) ?? String(value))}`,
    );

/** What a version of Zod gives against the facts, or nothing. The checker refuses the rules in `refused`. */
export const differences = (z: Library, refused?: RegExp): string[] =>
  [...rules, ...forms].flatMap((one) => against((!refused?.test(one.rule) && outputs(z, one.rule)) || [], one));

/** The same for `safeParseAsync`. */
export async function waitingDifferences(z: Library, refused?: RegExp): Promise<string[]> {
  const found: string[] = [];
  for (const one of [...rules, ...forms, ...waiting])
    // The checker refuses a schema with a Date here. See `holdsDate` in zod-schemas.ts.
    for (const how of refused?.test(one.rule) || one.type.includes('Date') ? [] : changes)
      found.push(...against((await waitingOutputs(z, one.rule, how)) ?? [], one, 'gives after a wait'));
  return found;
}
