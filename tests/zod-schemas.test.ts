import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { z as zod4 } from 'zod';
import { z as zod3 } from 'zod3';
import { verify, verifyWithAssumptions, type Options } from '../packages/core/src/verify.js';

// Zod schemas as contracts (#501). The fixtures stand in the repository, where `zod` resolves to Zod 4. `zod3` is
// Zod 3 under another name, which only Node runs here.
const dir = resolve(mkdtempSync('zod-schemas-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function fixture(text: string, name = `case${count++}.ts`) {
  const file = join(dir, name);
  writeFileSync(file, text);
  return file;
}
async function check(text: string, options: Options = {}) {
  const { verified, diagnostics, mayThrow } = await verify([fixture(text)], options);
  return { verified, diagnostics, mayThrow, messages: diagnostics.map((d) => d.message) };
}
const libraries = { 'Zod 4': zod4, 'Zod 3': zod3 } as unknown as { [name: string]: typeof zod4 };
type Value = number | bigint | string | boolean;
/** The schema that Node makes of the text of a rule, in each version that has its methods. */
function schemas(rule: string) {
  return Object.entries(libraries).flatMap(([name, z]) => {
    try {
      return [{ name, schema: new Function('z', `return z.object({ x: ${rule} })`)(z) as ReturnType<typeof z.object> }];
    } catch {
      return [];
    }
  });
}
/** The value that a library gives for an input, if it accepts the input. */
function parsed(schema: ReturnType<typeof zod4.object>, x: unknown): { x: Value } | undefined {
  const result = schema.safeParse({ x });
  return result.success ? (result.data as { x: Value }) : undefined;
}
const holds = (claim: string, x: Value) => new Function('$', `return ${claim}`)(x) as boolean;

const samples: { [type: string]: Value[] } = {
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
const rules: { rule: string; type: string; fact: string; more: string; witness?: Value }[] = [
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

test('every value that Zod 3 or Zod 4 accepts has the fact of its rule', () => {
  for (const { rule, type, fact } of rules) {
    const made = schemas(rule);
    expect(
      made.map((one) => one.name),
      rule,
    ).toEqual(['Zod 4', 'Zod 3']);
    for (const { name, schema } of made)
      for (const sample of samples[type]!) {
        const output = parsed(schema, sample);
        if (output) expect(holds(fact, output.x), `${name} ${rule} gives ${String(output.x)}`).toBe(true);
      }
  }
});

test('each rule gives its fact and no more', async () => {
  const text = rules
    .map(
      ({ rule, type, fact, more }, i) => `
const S${i} = z.object({ x: ${rule} });
/** @ensures ${fact.replaceAll('$', 'result')} */
export function fact${i}(o: z.infer<typeof S${i}>): ${type} { return o.x; }
/** @ensures ${more.replaceAll('$', 'result')} */
export function more${i}(o: z.infer<typeof S${i}>): ${type} { return o.x; }`,
    )
    .join('\n');
  const { verified, diagnostics } = await check(`import { z } from 'zod';\n${text}`);
  expect(verified.toSorted()).toEqual(rules.map((_, i) => `fact${i}`).toSorted());
  expect(diagnostics).toHaveLength(rules.length);
  const lines = text.split('\n');
  for (const [i, { rule, type, fact, more, witness }] of rules.entries()) {
    // The line of the postcondition of `more`, after the import.
    const line = lines.findIndex((one) => one.includes(`function more${i}(`)) + 1;
    const failure = diagnostics.find((d) => d.line === line);
    expect(failure?.message, rule).toBe('Postcondition failed');
    const shown = failure!.counterexample!['o.x']!;
    const value: Value =
      type === 'number'
        ? Number(shown)
        : type === 'bigint'
          ? BigInt(shown.replace(/n$/, ''))
          : (JSON.parse(shown) as string | boolean);
    // The model allows the value, and it breaks the larger claim.
    expect([holds(fact, value), holds(more, value)], `${rule} with ${shown}`).toEqual([true, false]);
    const real = witness ?? value;
    expect([holds(fact, real), holds(more, real)], rule).toEqual([true, false]);
    // A library accepts it too, so the larger claim would be wrong.
    const accepted = schemas(rule).filter(({ schema }) => Object.is(parsed(schema, real)?.x, real));
    expect(accepted.length, `${rule} accepts ${String(real)}`).toBeGreaterThan(0);
  }
}, 240_000);

const order = `import { z } from 'zod';
const Order = z.object({ total: z.number().positive(), quantity: z.number().int().min(1) });
const Loose = z.object({ total: z.number().positive(), quantity: z.number().int() });
type Order = z.infer<typeof Order>;
`;

test('the unit price of a parsed order is never negative, because the quantity is at least 1', async () => {
  const { verified, mayThrow, messages } = await check(`${order}
/** @ensures !(result < 0) */
export function unitPrice(input: unknown): number {
  const order = Order.parse(input);
  return order.total / order.quantity;
}
/** @ensures !(result < 0) */
export function unitPriceOf(order: Order): number {
  return order.total / order.quantity;
}
/** @ensures Number.isInteger(result) && result >= 1 */
export function quantity(input: unknown): number {
  const order: Order = Order.parse(input);
  return order.quantity;
}
/** @ensures !(result < 0) */
export function throughCall(input: unknown): number {
  const order = Order.parse(input);
  return unitPriceOf(order);
}`);
  expect(messages).toEqual([]);
  expect(verified.toSorted()).toEqual(['quantity', 'throughCall', 'unitPrice', 'unitPriceOf']);
  // The call of parse throws for the inputs that the schema rejects.
  expect(mayThrow?.toSorted()).toEqual(['quantity', 'throughCall', 'unitPrice']);
});

test('without the rule on the quantity, the unit price can be NaN, as Node confirms', async () => {
  const { verified, diagnostics } = await check(`import { z } from 'zod';
const Order = z.object({ total: z.number().nonnegative(), quantity: z.number().int().min(1) });
const Loose = z.object({ total: z.number().nonnegative(), quantity: z.number().int() });
/** @ensures !Number.isNaN(result) */
export function unitPriceOf(order: z.infer<typeof Order>): number { return order.total / order.quantity; }
/** @ensures !Number.isNaN(result) */
export function unitPrice(input: unknown): number { const order = Order.parse(input); return order.total / order.quantity; }
/** @ensures !Number.isNaN(result) */
export function looseOf(order: z.infer<typeof Loose>): number { return order.total / order.quantity; }
/** @ensures !Number.isNaN(result) */
export function loose(input: unknown): number { const order = Loose.parse(input); return order.total / order.quantity; }`);
  expect(verified.toSorted()).toEqual(['unitPrice', 'unitPriceOf']);
  expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
  const { counterexample } = diagnostics.find((d) => d.counterexample?.['order.total'])!;
  const input = { total: Number(counterexample!['order.total']), quantity: Number(counterexample!['order.quantity']) };
  const Loose = zod4.object({ total: zod4.number().nonnegative(), quantity: zod4.number().int() });
  const Order = zod4.object({ total: zod4.number().nonnegative(), quantity: zod4.number().int().min(1) });
  // The schema without the rule accepts the counterexample, and the function then returns NaN.
  const accepted = Loose.parse(input);
  expect(accepted.total / accepted.quantity).toBeNaN();
  expect(Order.safeParse(input).success).toBe(false);
});

test('a caller has to prove the rules of a schema, like a written precondition', async () => {
  const { verified, messages } = await check(`${order}
/** @ensures result >= 1 */
export function quantity(order: Order): number { return order.quantity; }
/** @ensures result >= 1 */
export function passes(): number { return quantity({ total: 0.5, quantity: 2 }); }
/** @ensures result >= 1 */
export function zero(): number { return quantity({ total: 0.5, quantity: 0 }); }
/** @ensures result >= 1 */
export function half(): number { return quantity({ total: 0.5, quantity: 1.5 }); }
/** @ensures result >= 1 */
export function free(): number { return quantity({ total: -1, quantity: 1 }); }
/** @ensures result >= 1 */
export function unproved(order: { total: number; quantity: number }): number { return quantity(order); }
/**
 * @requires order.total > 0 && Number.isInteger(order.quantity) && order.quantity >= 1
 * @ensures result >= 1
 */
export function proved(order: { total: number; quantity: number }): number { return quantity(order); }
/** @ensures result >= 1 */
export function same(order: Order): number { return quantity(order); }
/** @ensures result >= 1 */
export function weaker(order: z.infer<typeof Loose>): number { return quantity(order); }`);
  expect(verified.toSorted()).toEqual(['passes', 'proved', 'quantity', 'same']);
  expect(messages).toEqual(Array.from({ length: 5 }, () => 'Precondition failed calling quantity'));
  // TypeScript accepts each of these calls, and the schema rejects the arguments.
  const Order = zod4.object({ total: zod4.number().positive(), quantity: zod4.number().int().min(1) });
  for (const argument of [
    { total: 0.5, quantity: 0 },
    { total: 0.5, quantity: 1.5 },
    { total: -1, quantity: 1 },
  ])
    expect(Order.safeParse(argument).success).toBe(false);
});

test('a parse can throw, and each call gives values of its own', async () => {
  const { verified, messages } = await check(`${order}
/** @ensures result === 1 || result === 2 */
export function caught(input: unknown): number {
  let step = 0;
  try { step = 1; const order = Order.parse(input); step = 2; } catch { return step; }
  return step;
}
/** @ensures result === 2 */
export function alwaysParses(input: unknown): number {
  let step = 0;
  try { step = 1; const order = Order.parse(input); step = 2; } catch { return step; }
  return step;
}
/** @ensures result === 0 */
export function sameTwice(input: unknown): number {
  const first = Order.parse(input);
  const second = Order.parse(input);
  return first.quantity - second.quantity;
}
/** @ensures result >= 1 */
export function shadowed(input: unknown, order: number): number {
  if (order > 0) { const order = Order.parse(input); return order.quantity; }
  return 1;
}`);
  expect(verified.toSorted()).toEqual(['caught', 'shadowed']);
  expect(messages.map((message) => message.split('.')[0])).toEqual([
    'Postcondition failed',
    expect.stringMatching(/^(?:Postcondition failed|Inconclusive solver result for Postcondition failed)$/),
  ]);
  // Zod throws for an input that breaks a rule.
  const Order = zod4.object({ total: zod4.number().positive(), quantity: zod4.number().int().min(1) });
  expect(() => Order.parse({ total: 1, quantity: 0 })).toThrow();
});

test('a schema that nothing meets is reported, not used', async () => {
  const { verified, messages } = await check(`import { z } from 'zod';
const Never = z.object({ x: z.number().min(5).max(1) });
/** @ensures result === 0 */
export function taken(o: z.infer<typeof Never>): number { return 1; }
/** @ensures result === 0 */
export function parsed(input: unknown): number { const o = Never.parse(input); return 1; }`);
  expect(verified).toEqual([]);
  expect(messages).toEqual([
    'Unsatisfiable preconditions',
    expect.stringContaining('Every permitted input throws, so the postconditions say nothing'),
  ]);
  expect(zod4.object({ x: zod4.number().min(5).max(1) }).safeParse({ x: 3 }).success).toBe(false);
});

test('nested and imported schemas, aliases and z.output give the same facts', async () => {
  fixture(
    `import * as z from 'zod';
export const Size = z.object({ width: z.number().int().positive(), label: z.string().min(1) });
export const Box = z.object({ size: Size.describe('outer'), depth: (z.number().gte(0)), kind: z.literal('box') });
export type Box = z.infer<typeof Box>;
`,
    'shapes.ts',
  );
  const { verified, messages } = await check(`import { Box } from './shapes.js';
import type { z } from 'zod';
type Named = Box;
/** @ensures Number.isInteger(result) && result > 0 */
export function measure(box: Named): number { return box.depth >= 0 && box.size.label.length >= 1 ? box.size.width : 0; }
/** @ensures result === 3 */
export function kind(box: z.output<typeof Box>): number { return box.kind.length; }
/** @ensures result >= 1 */
export function width(input: unknown): number { const box = Box.parse(input); return box.size.width; }
/** @ensures result >= 2 */
export function tooWide(box: Box): number { return box.size.width; }`);
  expect(verified.toSorted()).toEqual(['kind', 'measure', 'width']);
  expect(messages).toEqual(['Postcondition failed']);
});

test('rules that are not read give no fact, and the type stays', async () => {
  const { verified, messages } = await check(`import { z } from 'zod';
const limit = 1;
const Soft = z.object({
  even: z.number().multipleOf(2),
  odd: z.number().refine((n) => n % 2 === 1).describe('odd'),
  named: z.number().min(limit),
  later: z.number().min(1, { abort: true }),
  code: z.string().regex(/^a+$/).startsWith('a').endsWith('a').includes('a'),
  big: z.bigint().multipleOf(2n),
});
/** @ensures !Number.isNaN(result) */
export function numbers(o: z.infer<typeof Soft>): number { return o.even > o.odd ? o.named : o.later; }
/** @ensures result >= 0 */
export function text(o: z.infer<typeof Soft>): number { return o.code.length; }
/** @ensures Number.isInteger(result) */
export function even(o: z.infer<typeof Soft>): number { return o.even; }
/** @ensures result >= 1 */
export function named(o: z.infer<typeof Soft>): number { return o.named; }
/** @ensures result >= 1 */
export function later(o: z.infer<typeof Soft>): number { return o.later; }
/** @ensures result >= 1 */
export function code(o: z.infer<typeof Soft>): number { return o.code.length; }
/** @ensures result !== 1n */
export function big(o: z.infer<typeof Soft>): bigint { return o.big; }`);
  expect(verified.toSorted()).toEqual(['numbers', 'text']);
  expect(messages).toEqual(Array.from({ length: 5 }, () => 'Postcondition failed'));
});

const unsupported: [schema: string, message: string][] = [
  ['z.object({ x: z.number().optional() })', 'The schema method .optional() is unsupported'],
  ['z.object({ x: z.number().nullable() })', 'The schema method .nullable() is unsupported'],
  ['z.object({ x: z.number().min(1).default(0) })', 'The schema method .default() is unsupported'],
  ['z.object({ x: z.number().min(1).catch(0) })', 'The schema method .catch() is unsupported'],
  ['z.object({ x: z.number().min(1).transform((n) => n - 5) })', 'The schema method .transform() is unsupported'],
  ['z.object({ x: z.number().min(1).pipe(z.number()) })', 'The schema method .pipe() is unsupported'],
  ['z.object({ x: z.string().min(3).trim() })', 'The schema method .trim() is unsupported'],
  ['z.object({ x: z.string().min(3).toLowerCase() })', 'The schema method .toLowerCase() is unsupported'],
  ['z.object({ x: z.string().min(12).url() })', 'The schema method .url() is unsupported'],
  ['z.object({ x: z.string().email() })', 'The schema method .email() is unsupported'],
  [
    'z.object({ x: z.number().min(1).superRefine((n, ctx) => { ctx.value = -5; }) })',
    'The schema method .superRefine() is unsupported',
  ],
  ['z.object({ x: z.number().brand<"Id">() })', 'Expected a schema made of z.object'],
  ['z.object({ x: z.coerce.number() })', 'z.coerce is unsupported'],
  ['z.object({ x: z.array(z.number()) })', 'z.array is unsupported in a schema'],
  ['z.object({ x: z.union([z.number(), z.string()]) })', 'z.union is unsupported in a schema'],
  ['z.object({ x: z.enum(["a", "b"]) })', 'z.enum is unsupported in a schema'],
  ['z.object({ x: z.date() })', 'z.date is unsupported in a schema'],
  ['z.object({ x: z.number().int().or(z.string()) })', 'The schema method .or() is unsupported'],
  ['z.object({ x: z.literal(0) })', 'z.literal of 0 also accepts -0'],
  ['z.object({ x: z.literal(null) })', 'z.literal is read only with one string, number, bigint or boolean literal'],
  ['z.object({ x: z.number() }).passthrough()', 'The schema method .passthrough() is unsupported'],
  ['z.object({ x: z.number() }).partial()', 'The schema method .partial() is unsupported'],
  ['z.object({ x: z.number() }).strict()', 'The schema method .strict() is unsupported'],
  [
    'z.object({ x: z.number().min(1) }).refine((o) => o.x > 2)',
    'Its function gets the object and can change the fields',
  ],
  ['z.object({ ["x"]: z.number() })', 'Write each field of the schema as name: schema, with a plain name'],
  ['z.object({ ...{ x: z.number() } })', 'Write each field of the schema as name: schema, with a plain name'],
  ['z.object({})', 'Expected a schema with at least one field'],
  ['z.strictObject({ x: z.number() })', 'z.strictObject is unsupported in a schema'],
  ['z.number().min(1)', 'Expected a schema made with z.object'],
  ['make()', 'Expected a schema made of z.object'],
];

test('other parts of a schema are named and give no proof', async () => {
  const text = unsupported
    .map(
      ([schema], i) => `
const S${i} = ${schema};
/** @ensures result === 1 */
export function taken${i}(o: z.infer<typeof S${i}>): number { return 1; }
const P${i} = ${schema};
/** @ensures result === 1 */
export function parsed${i}(input: unknown): number { const o = P${i}.parse(input); return 1; }`,
    )
    .join('\n');
  const { verified, diagnostics } = await check(
    `import { z } from 'zod';\nfunction make() { return z.object({ x: z.number() }); }\n${text}`,
  );
  expect(verified).toEqual([]);
  const lines = text.split('\n');
  for (const [i, [schema, message]] of unsupported.entries()) {
    // Both functions get the message, at the place in its schema or at the use of it.
    const from = lines.indexOf(`const S${i} = ${schema};`) + 3;
    const found = diagnostics.filter((d) => from <= d.line && d.line <= from + 5).map((d) => d.message);
    expect(found, schema).toEqual([expect.stringContaining(message), expect.stringContaining(message)]);
  }
}, 240_000);

test('Node shows why these parts would give false facts', () => {
  // Zod 4 trims a URL after `.min` has measured it.
  // oxlint-disable-next-line typescript/no-deprecated -- the method that a schema of a project can still use
  expect(zod4.object({ x: zod4.string().min(12).url() }).parse({ x: ' http://a.b ' }).x).toHaveLength(10);
  // A default and a caught error are not checked by the rules before them in Zod 4.
  expect(zod4.object({ x: zod4.number().min(1).default(0) }).parse({}).x).toBe(0);
  expect(zod4.object({ x: zod4.number().min(1).catch(0) }).parse({ x: 'a' }).x).toBe(0);
  expect(zod4.object({ x: zod4.string().min(3).trim() }).parse({ x: ' a ' }).x).toBe('a');
  // The function of a refinement gets the object itself.
  const changed = zod4.object({ x: zod4.number().min(1) }).refine((o) => {
    o.x = 0;
    return true;
  });
  expect(changed.parse({ x: 5 }).x).toBe(0);
  // The literal 0 has the type 0 and also accepts -0.
  expect(Object.is(zod4.object({ x: zod4.literal(0) }).parse({ x: -0 }).x, -0)).toBe(true);
  // The versions differ on infinities, large integers and the length of a string.
  expect(zod3.number().safeParse(Infinity).success).toBe(true);
  expect(zod4.number().safeParse(Infinity).success).toBe(false);
  expect(
    zod3
      .number()
      .int()
      .safeParse(2 ** 53).success,
  ).toBe(true);
  expect(
    zod4
      .number()
      .int()
      .safeParse(2 ** 53).success,
  ).toBe(false);
  expect(zod3.string().max(2).safeParse('😀😀').success).toBe(false);
  expect(zod4.string().max(2).safeParse('😀😀').success).toBe(true);
  expect(zod3.number().safe().safeParse(0.5).success).toBe(true);
});

test('forms beside the supported ones are rejected', async () => {
  const { verified, messages } = await check(`${order}
/** @ensures result >= 1 */
export function variable(input: unknown): number { let order = Order.parse(input); return order.quantity; }
/** @ensures result >= 1 */
export function inline(input: unknown): number { return Order.parse(input).quantity; }
/** @ensures result >= 1 */
export function safely(input: unknown): number { const r = Order.safeParse(input); return r.success ? r.data.quantity : 1; }
/** @ensures result >= 1 */
export function pattern(input: unknown): number { const { quantity } = Order.parse(input); return quantity; }
/** @ensures result >= 1 */
export function optional(order?: Order): number { return 1; }
/** @ensures result >= 1 */
export function list(orders: Order[]): number { return 1; }
/** @ensures result >= 1 */
export function input(order: z.input<typeof Order>): number { return order.quantity; }
/** @ensures result >= 1 */
export function written(order: Order): number { const copy: Order = { total: 1, quantity: 1 }; return copy.quantity; }`);
  expect(verified).toEqual([]);
  expect(messages.toSorted()).toEqual([
    'Expected bigint, number, boolean or string',
    expect.stringContaining('Expected bigint, number, boolean or string, found an array'),
    'Only a bigint, number, boolean, string, array, Map, Set or plain object parameter can be optional',
    expect.stringContaining('Order is a module constant whose value is unknown here'),
    'Store the result of Schema.parse in a const with one name',
    'Store the result of Schema.parse in a const with one name',
    'Unsupported expression: ObjectLiteralExpression',
    'Unsupported expression: PropertyAccessExpression',
  ]);
});

test('JavaScript with JSDoc types reads a schema, and a class method does not', async () => {
  const script = fixture(
    `import { z } from 'zod';
const Order = z.object({ total: z.number().positive(), quantity: z.number().int().min(1) });
/**
 * @param {z.infer<typeof Order>} order
 * @returns {number}
 * @ensures result >= 1
 */
export function quantity(order) { return order.quantity; }
/**
 * @param {unknown} input
 * @returns {number}
 * @ensures result >= 2
 */
export function parsed(input) { const order = Order.parse(input); return order.quantity; }`,
    'script.js',
  );
  const report = await verify([script]);
  expect(report.verified).toEqual(['quantity']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  const { verified, messages } = await check(`${order}
export class Cart {
  count = 0;
  /** @ensures this.count >= 1 */
  add(order: Order): void { this.count = order.quantity; }
  /** @ensures this.count >= 1 */
  read(input: unknown): void { const order = Order.parse(input); this.count = order.quantity; }
}`);
  expect(verified).toEqual([]);
  expect(messages).toHaveLength(2);
});

test('a schema needs float64 numbers', async () => {
  const text = `${order}
const Other = z.object({ quantity: z.number().int().min(1) });
/** @ensures result >= 1 */
export function quantity(order: Order): number { return order.quantity; }
/** @ensures result >= 1 */
export function parsed(input: unknown): number { const order = Other.parse(input); return order.quantity; }`;
  const { verified, messages } = await check(text, { numericMode: 'safe-integer' });
  expect(verified).toEqual([]);
  expect(messages).toEqual(
    Array.from({ length: 2 }, () => expect.stringContaining('A number of a schema is a float64')),
  );
});

test('the assumptions name the schema and the library that a parse trusts', async () => {
  const file = fixture(`${order}
/** @ensures result >= 1 */
export function parsed(input: unknown): number { const order = Order.parse(input); return order.quantity; }
/** @ensures result >= 1 */
export function taken(order: Order): number { return order.quantity; }`);
  const report = await verifyWithAssumptions([file]);
  expect(report.diagnostics).toEqual([]);
  const [parse, taken] = ['parsed', 'taken'].map((name) => report.assumptions.find((a) => a.name === name)!);
  expect(parse!.trusted.filter((one) => one.package)).toEqual([
    {
      name: expect.stringMatching(/^Order\.parse \(case\d+\.ts\)$/),
      package: expect.stringMatching(/^zod@4\./),
      file,
      line: 2,
      column: 7,
      declaration: expect.stringContaining('quantity: z.number().int().min(1)'),
    },
  ]);
  // A caller proves the rules of a parameter, so nothing about the library is assumed there.
  expect(taken!.trusted.filter((one) => one.package)).toEqual([]);
  expect(taken!.parameters).toEqual([
    { name: 'order.total', sort: 'float64' },
    { name: 'order.quantity', sort: 'float64' },
  ]);
});

test('a superRefine that replaces the value in Zod 4 gives no proof, and a refine keeps the rule', async () => {
  const { verified, messages } = await check(`import { z } from 'zod';
const Wrong = z.object({ n: z.number().min(1).superRefine((n, ctx) => { ctx.value = -5; }) });
const Right = z.object({ n: z.number().min(1).refine((n) => n !== 2) });
/** @ensures result >= 1 */
export function wrong(input: unknown): number { const v = Wrong.parse(input); return v.n; }
/** @ensures result >= 1 */
export function wrongOf(v: z.infer<typeof Wrong>): number { return v.n; }
/** @ensures result >= 1 */
export function right(input: unknown): number { const v = Right.parse(input); return v.n; }`);
  expect(verified).toEqual(['right']);
  // One message stands for both uses of the schema.
  expect(messages).toEqual([expect.stringContaining('The schema method .superRefine() is unsupported')]);
  // Node: Zod 4 accepts 3 and returns -5, which is not at least 1. Zod 3 has no ctx.value and returns 3.
  const made = (z: typeof zod4) =>
    z.object({
      n: z
        .number()
        .min(1)
        .superRefine((_, ctx) => {
          (ctx as { value?: number }).value = -5;
        }),
    });
  expect(made(zod4).parse({ n: 3 }).n).toBe(-5);
  expect(made(zod3 as unknown as typeof zod4).parse({ n: 3 }).n).toBe(3);
  for (const z of [zod4, zod3 as unknown as typeof zod4]) {
    const Right = z.object({
      n: z
        .number()
        .min(1)
        .refine((n) => n !== 2),
    });
    for (const n of [-5, 0, 0.5, 1, 2, 3, NaN]) {
      const result = Right.safeParse({ n });
      if (result.success) expect(result.data.n).toBeGreaterThanOrEqual(1);
    }
  }
});

test('the assumptions show each schema that the schema of a parse names', async () => {
  const file = fixture(`import { z } from 'zod';
const Size = z.number().int().min(1);
const Inner = z.object({ zip: z.string().min(5) });
const Box = z.object({ size: Size, inner: Inner });
/** @ensures result >= 1 */
export function size(input: unknown): number { const box = Box.parse(input); return box.size; }`);
  const report = await verifyWithAssumptions([file]);
  expect(report.diagnostics).toEqual([]);
  const [parse] = report.assumptions.find((a) => a.name === 'size')!.trusted.filter((one) => one.package);
  expect(parse!.declaration).toBe(`const Box = z.object({ size: Size, inner: Inner });
const Size = z.number().int().min(1);
const Inner = z.object({ zip: z.string().min(5) });`);
});

test('a parse needs the approval of zod, and a parameter does not', async () => {
  const text = `${order}
/** @ensures result >= 1 */
export function parsed(input: unknown): number { const order = Order.parse(input); return order.quantity; }
/** @ensures result >= 1 */
export function taken(order: Order): number { return order.quantity; }`;
  const without = await check(text, { approvedContracts: ['es'] });
  expect(without.verified).toEqual(['taken']);
  expect(without.messages).toEqual(['Cannot use Order.parse: the contracts of zod are not approved']);
  const approved = await check(text, { approvedContracts: ['es', 'zod'] });
  expect(approved.messages).toEqual([]);
  expect(approved.verified.toSorted()).toEqual(['parsed', 'taken']);
});

test('only a package that is named zod, in version 3 or 4, is read', async () => {
  const declarations = `export declare namespace z {
  interface Num { min(n: number): Num; }
  interface Obj<T> { parse(x: unknown): T }
  function number(): Num;
  function object<T extends Record<string, Num>>(s: T): Obj<{ [K in keyof T]: number }>;
  type infer<S> = S extends Obj<infer T> ? T : never;
}`;
  const use = `import { z } from 'zod';
const S = z.object({ n: z.number().min(1) });
/** @ensures result >= 1 */
export function parsed(input: unknown): number { const v = S.parse(input); return v.n; }
/** @ensures result >= 1 */
export function taken(v: z.infer<typeof S>): number { return v.n; }`;
  const installed = async (folder: string, manifest: object | undefined) => {
    const root = join(dir, folder, 'node_modules', 'zod');
    mkdirSync(root, { recursive: true });
    if (manifest) writeFileSync(join(root, 'package.json'), JSON.stringify({ types: 'index.d.ts', ...manifest }));
    writeFileSync(join(root, 'index.d.ts'), declarations);
    const { verified, diagnostics } = await verify([fixture(use, join(folder, 'use.ts'))]);
    return { verified: verified.toSorted(), messages: diagnostics.map((d) => d.message) };
  };
  const rejected = (found: string) => ({
    verified: [],
    messages: [`Only schemas of Zod 3 and Zod 4 are read. The installed package is ${found}`],
  });
  // Another package under the name zod, as with "zod": "npm:other@3.0.0", does not have the rules of Zod.
  expect(await installed('other', { name: 'other', version: '3.0.0' })).toEqual(rejected('other@3.0.0'));
  expect(await installed('two', { name: 'zod', version: '2.0.0' })).toEqual(rejected('zod@2.0.0'));
  expect(await installed('thirty', { name: 'zod', version: '30.0.0' })).toEqual(rejected('zod@30.0.0'));
  expect(await installed('unversioned', { name: 'zod' })).toEqual(rejected('zod@undefined'));
  expect(await installed('bare', undefined)).toEqual(rejected('undefined@undefined'));
  expect(await installed('three', { name: 'zod', version: '3.0.0' })).toEqual({
    verified: ['parsed', 'taken'],
    messages: [],
  });
});
