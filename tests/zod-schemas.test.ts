import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { z as zod4 } from 'zod';
import { z as zod3 } from 'zod/v3';
import { compile, verify, verifyWithAssumptions, type Options } from '../packages/core/src/verify.js';
import {
  differences,
  forms,
  holds,
  outputs,
  rules,
  waitingDifferences,
  waitingOutputs,
  type Library,
  type Value,
} from './zod-rules.js';

// Zod schemas as contracts (#501). The fixtures stand in the repository, where `zod` resolves to Zod 4. `zod3` is
// the Zod 3 compatibility API, which only Node runs here.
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
const libraries = { 'Zod 4': zod4, 'Zod 3': zod3 } as unknown as { [name: string]: Library };

test('every value that Zod 3 or Zod 4 gives has the facts of its rule', () => {
  for (const [name, z] of Object.entries(libraries)) {
    expect(differences(z), name).toEqual([]);
    for (const { rule } of [...rules, ...forms]) expect(outputs(z, rule), `${name} ${rule}`).toBeDefined();
  }
});

test('the same holds for parseAsync, also if other code changes the input while it waits', async () => {
  for (const [name, z] of Object.entries(libraries)) {
    expect(await waitingDifferences(z), name).toEqual([]);
    expect(await waitingOutputs(z, 'z.object({ a: z.number().min(1) })', 'replace'), name).toContainEqual({ a: 1 });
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
    const given = Object.values(libraries).flatMap((z) => outputs(z, rule, [{ x: real }])!);
    expect(given, `${rule} accepts ${String(real)}`).toContain(real);
  }
}, 240_000);

test('each other form gives its fact and no more', async () => {
  const text = forms
    .map(
      ({ rule, fact, more }, i) => `
const S${i} = z.object({ x: ${rule} });
/** @ensures result === true */
export function fact${i}(o: z.infer<typeof S${i}>): boolean { return ${fact.replaceAll('$', 'o.x')}; }
/** @ensures result === true */
export function given${i}(input: unknown): boolean { const o = S${i}.parse(input); return ${fact.replaceAll('$', 'o.x')}; }
${more ? `/** @ensures result === true */\nexport function more${i}(o: z.infer<typeof S${i}>): boolean { return ${more.replaceAll('$', 'o.x')}; }` : ''}`,
    )
    .join('\n');
  const { verified, diagnostics } = await check(`import { z } from 'zod';\n${text}`);
  const lines = text.split('\n');
  // The function of each message, whose place is the function or the comment before it.
  const messages = diagnostics.map(
    (d) => `${lines.slice(d.line - 2).find((line) => line.startsWith('export'))}: ${d.message}`,
  );
  expect(messages.filter((one) => !one.startsWith('export function more'))).toEqual([]);
  expect(verified.toSorted()).toEqual(forms.flatMap((_, i) => [`fact${i}`, `given${i}`]).toSorted());
  expect(messages.filter((one) => !one.endsWith(': Postcondition failed'))).toEqual([]);
  const larger = forms.flatMap(({ rule, more }) => (more ? [{ rule, more }] : []));
  expect(messages).toHaveLength(larger.length);
  // A library gives a value that breaks the larger claim, so that claim would be wrong.
  for (const { rule, more } of larger)
    expect(
      Object.values(libraries).some((z) => outputs(z, rule)!.some((x) => !holds(more, x))),
      `${rule} without ${more}`,
    ).toBe(true);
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
    expect.stringMatching(/^(?:Postcondition failed|Inconclusive solver result for unproved postcondition)$/),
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
  ['z.object({ x: z.file() })', 'z.file is unsupported in a schema'],
  [
    'z.object({ x: z.array(z.date()) })',
    'A Date in an array, or in an object that a function returns, is unsupported in a schema',
  ],
  ['z.object({ x: z.date().refine((d) => d.setTime(NaN)) })', 'Its function gets the Date and can change it'],
  ['z.object({ x: z.date().default(new Date(0)) })', '.default is read only with one string'],
  ['z.object({ x: z.literal(0) })', 'z.literal of 0 also accepts -0'],
  ['z.object({ x: z.number() }).passthrough()', 'The schema method .passthrough() is unsupported'],
  ['z.object({ x: z.number() }).partial()', 'The schema method .partial() is unsupported'],
  ['z.object({ x: z.number() }).strict()', 'The schema method .strict() is unsupported'],
  ['z.object({ x: z.number().min(1) }).refine((o) => { o.x = 0; return true; })', '.refine on an object is read only'],
  ['z.object({ x: z.number().min(1) }).refine((o) => (o.x = 0) < 1)', 'Unsupported binary operator ='],
  ['z.object({ x: z.array(z.number()) }).refine((o) => o.x.push(0) > 0)', 'push is supported only on a local array'],
  ['z.object({ x: z.string() }).refine((o) => o.x)', '.refine on an object is read only'],
  ['z.object({ x: z.number() }).refine((o) => o.x > 2, { when: () => false })', '.refine on an object is read only'],
  ['z.object({ ["x"]: z.number() })', 'Write each field of the schema as name: schema, with a plain name'],
  ['z.object({ ...{ x: z.number() } })', 'Write each field of the schema as name: schema, with a plain name'],
  ['z.object({})', 'Expected a schema with at least one field'],
  ['z.strictObject({ x: z.number() })', 'z.strictObject is unsupported in a schema'],
  ['make()', 'Expected a schema made of z.object'],
  // The fact of a default is its value, so it has to be known.
  ['z.object({ x: z.number().min(1).default(limit) })', '.default is read only with one string'],
  ['z.object({ x: z.number().min(1).default(() => 0) })', '.default is read only with one string'],
  ['z.object({ x: z.array(z.number().min(1)).default([0]) })', '.default is read only with one string'],
  ['z.object({ x: z.number().min(1).prefault(1) })', 'The schema method .prefault() is unsupported'],
  ['z.object({ x: z.enum(names) })', 'z.enum is read only with a list of string literals'],
  ['z.object({ x: z.enum({ a: "a" }) })', 'z.enum is read only with a list of string literals'],
  ['z.object({ x: z.enum(["a", "b"]).exclude(["a"]) })', 'The schema method .exclude() is unsupported'],
  ['z.object({ x: z.union([z.object({ a: z.number() }), z.number()]) })', 'only if each member is a scalar'],
  ['z.object({ x: z.union([z.number().transform((n) => -n), z.string()]) })', '.transform() is unsupported'],
  ['z.object({ x: z.array(z.number().transform((n) => -n)) })', '.transform() is unsupported'],
  ['z.object({ x: z.array(z.number().min(1)).refine((v) => v.push(0)) })', 'and can change the elements'],
  ['z.object({ x: z.array(z.array(z.number())) })', 'An array in the elements of another array, or in an object'],
  ['z.object({ x: z.array(z.object({ a: z.number() }).optional()) })', 'supported in a schema only as a field'],
  [
    'z.object({ x: z.object({ a: z.number().min(1) }).nullable().refine((o) => !!o) })',
    'Its function gets the object and can change the fields',
  ],
  ['z.object({ x: z.optional(z.number()) })', 'z.optional is unsupported in a schema'],
  ['z.object({ x: z.preprocess((v) => v, z.number()) })', 'z.preprocess is unsupported in a schema'],
  ['z.object({ x: z.tuple([z.number()]) })', 'z.tuple is unsupported in a schema'],
  ['z.object({ x: z.record(z.string(), z.number()) })', 'z.record is unsupported in a schema'],
  ['z.object({ x: z.lazy(() => z.number()) })', 'z.lazy is unsupported in a schema'],
  // A schema that a call makes from another.
  ['z.object({ y: z.number() }).extend({ x: z.number() })', 'The schema method .extend() is unsupported'],
  ['z.object({ x: z.number(), y: z.number() }).pick({ x: true })', 'The schema method .pick() is unsupported'],
  ['z.object({ x: z.number() }).and(z.object({ y: z.number() }))', 'The schema method .and() is unsupported'],
  ['z.object({ x: make().shape.x })', 'Expected a schema made of z.object'],
];

test('other parts of a schema are named and give no proof', async () => {
  const text = unsupported
    .map(
      ([schema], i) => `
const S${i} = ${schema};
/** @ensures result === 1 */
export function taken${i}(o: z.infer<typeof S${i}>): number { const type = typeof o.x; return 1; }
const P${i} = ${schema};
/** @ensures result === 1 */
export function parsed${i}(input: unknown): number { const o = P${i}.parse(input); const type = typeof o.x; return 1; }`,
    )
    .join('\n');
  const { verified, diagnostics } = await check(
    `import { z } from 'zod';\nconst limit = 0;\nconst names: ["a", "b"] = ["a", "b"];\nfunction make() { return z.object({ x: z.number() }); }\n${text}`,
  );
  expect(verified).toEqual([]);
  const lines = text.split('\n');
  const places = unsupported.map(([schema], i) => {
    // Both functions get the message, at the place in its schema or at the use of it.
    const from = lines.indexOf(`const S${i} = ${schema};`) + 5;
    return diagnostics.filter((d) => from <= d.line && d.line <= from + 5).map((d) => d.message);
  });
  expect(places).toEqual(
    unsupported.map(([, message]) => [expect.stringContaining(message), expect.stringContaining(message)]),
  );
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
  const skipped = zod4.object({ x: zod4.number() }).refine((o) => o.x > 2, { when: () => false });
  expect(skipped.parse({ x: 1 }).x).toBe(1);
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

const shop = `import { z } from 'zod';
const Item = z.object({ price: z.number().min(0), quantity: z.number().int().min(1) });
const Order = z.object({ total: z.number().min(0), kind: z.string() });
const Cart = z.object({ items: z.array(Item).min(1) });
const Exam = z.object({ scores: z.array(z.number().min(0)) });
const Point = z.object({ x: z.number().min(0), y: z.number().max(10) });
const Age = z.number().min(0);
const Scores = z.array(z.number().min(1)).nonempty();
type Order = z.infer<typeof Order>;
type Point = z.infer<typeof Point>;
type Age = z.infer<typeof Age>;
`;

test('each way to use the result of a parse gives the facts', async () => {
  // The claim of each function, a claim that is too large, and the body.
  const uses: [claim: string, wrong: string, body: string][] = [
    ['result >= 0', 'result > 0', 'return Order.parse(input).total;'],
    ['result >= 0', 'result > 0', 'const { total } = Order.parse(input); return total;'],
    ['result >= 0', 'result > 0', 'const { scores: s } = Exam.parse(input); return s.length > 0 ? s[0]! : 0;'],
    ['result >= 0', 'result > 0', 'const cart = Cart.parse(input); return cart.items[0]!.price;'],
    ['result >= 0', 'result > 0', 'const r = Order.safeParse(input); return r.success ? r.data.total : 1;'],
    ['result >= 0', 'result > 0', 'const r = Order.safeParse(input); if (!r.success) return 1; return r.data.total;'],
    [
      'result >= 0',
      'result > 0',
      'const r = Cart.safeParse(input); if (r.success) { const cart = r.data; return cart.items[0]!.price; } return 1;',
    ],
    ['result >= 0', 'result > 0', 'const { success, data } = Order.safeParse(input); return success ? data.total : 1;'],
    ['result >= 1', 'result > 1', 'const s = Scores.parse(input); return s[0]!;'],
    [
      'result >= 1',
      'result > 1',
      'const r = Scores.safeParse(input); if (!r.success) return 2; const s = r.data; return s[0]!;',
    ],
    ['result >= 0', 'result > 0', 'return Age.parse(input);'],
    ['result === 0 || result === 1', 'result === 1', 'const r = Order.safeParse(input); return r.success ? 1 : 0;'],
    ['result === 1', 'result === 0', 'Order.parse(input); return 1;'],
    ['result', '!result', 'const cart = Cart.parse(input); return cart.items.every((i) => i.quantity >= 1);'],
  ];
  const { verified, messages } = await check(
    shop +
      uses
        .map(
          ([claim, wrong, body], i) => `
/** @ensures ${claim} */
export function right${i}(input: unknown): ${claim === 'result' ? 'boolean' : 'number'} { ${body} }
/** @ensures ${wrong} */
export function wrong${i}(input: unknown): ${claim === 'result' ? 'boolean' : 'number'} { ${body} }`,
        )
        .join(''),
  );
  expect(verified.toSorted()).toEqual(uses.map((_, i) => `right${i}`).toSorted());
  expect(messages).toEqual(uses.map(() => 'Postcondition failed'));
}, 240_000);

test('a function that parses may throw, also with safeParse', async () => {
  const { verified, mayThrow, messages } = await check(`import { z } from 'zod';
const S = z.object({ a: z.number().refine((v) => { if (v === 2) throw new Error('no'); return true; }) });
export function safe(input: unknown): boolean { const r = S.safeParse(input); return r.success; }
export function caller(input: unknown): boolean { return safe(input); }
export function guarded(input: unknown): boolean { try { return safe(input); } catch { return false; } }
export function taken(o: z.infer<typeof S>): number { return o.a; }
/** @ensures result === 1 */
export function caught(input: unknown): number { try { const r = S.safeParse(input); return 1; } catch { return 2; } }`);
  expect(messages).toEqual(['Postcondition failed']);
  expect(verified.toSorted()).toEqual(['caller', 'guarded', 'safe', 'taken']);
  expect(mayThrow?.toSorted()).toEqual(['caller', 'safe']);
  // Node: the function of the schema throws through safeParse, and so does an accessor of the input.
  const S = zod4.object({
    a: zod4.number().refine((v) => {
      if (v === 2) throw new Error('no');
      return true;
    }),
  });
  expect(() => S.safeParse({ a: 2 })).toThrow('no');
  const input = Object.defineProperty({}, 'a', {
    get: () => {
      throw new Error('read');
    },
  });
  for (const z of [zod4, zod3 as unknown as typeof zod4])
    expect(() => z.object({ a: z.number() }).safeParse(input)).toThrow('read');
});

test('an array that a parse made keeps its facts over an await, and so does a parsed object', async () => {
  const { verified, messages } = await check(`import { z } from 'zod';
const S = z.object({ n: z.number().min(1), tags: z.array(z.number().min(1)).min(1), kind: z.enum(['a', 'b']), at: z.object({ m: z.number().min(1) }).nullable() });
const Tags = z.array(z.number().min(1)).min(1);
type S = z.infer<typeof S>;
async function pause(): Promise<void> {}
/** @ensures Object.is(result, n) */
async function load(n: number): Promise<number> { return n; }
/** @ensures result >= 1 */
export async function together(x: string): Promise<number> { const [n] = await Promise.all([load(S.parse(x).n), pause()]); return n; }
/** @ensures result >= 2 */
export async function wrongTogether(x: string): Promise<number> { const [n] = await Promise.all([load(S.parse(x).n), pause()]); return n; }
/** @ensures result >= 1 */
export async function picked(x: string): Promise<number> { const { tags } = S.parse(x); await pause(); return tags[0]!; }
/** @ensures result >= 1 */
export async function whole(x: string): Promise<number> { const tags = Tags.parse(x); await pause(); return tags.length; }
/** @ensures result >= 1 */
export async function last(x: string): Promise<number> { await pause(); const s = S.parse(x); return s.n; }
/** @ensures result >= 1 */
export async function first(s: S): Promise<number> { const n = s.n; await pause(); return n; }
/** @ensures result >= 1 */
export async function wrongObject(s: S): Promise<number> { await pause(); return s.at ? s.at.m : 1; }
/** @ensures result >= 1 */
export async function wrongField(s: S): Promise<number> { await pause(); return s.n; }
/** @ensures result >= 1 */
export async function wrongLength(s: S): Promise<number> { await pause(); return s.tags.length; }
/** @ensures result >= 1 */
export async function wrongArray(tags: z.infer<typeof Tags>): Promise<number> { await pause(); return tags.length; }
/** @ensures result >= 1 */
export async function object(x: string): Promise<number> { const s = S.parse(x); await pause(); return s.n; }
/** @ensures result >= 1 */
export async function safe(x: string): Promise<number> { const r = S.safeParse(x); await pause(); return r.success ? r.data.n : 1; }
/** @ensures result >= 1 */
export async function scalar(x: string): Promise<number> { const { n } = S.parse(x); await pause(); return n; }`);
  expect(verified.toSorted()).toEqual(
    ['first', 'last', 'load', 'pause', 'picked', 'together', 'whole', 'object', 'safe', 'scalar'].toSorted(),
  );
  expect(messages).toEqual(Array(5).fill('Postcondition failed'));
  // Node: no other value has the array or an object in the result, not even another result of the same input.
  for (const z of [zod4, zod3 as unknown as typeof zod4]) {
    const Tags = z.object({ tags: z.array(z.number()) });
    const input = { tags: [1] };
    const one = Tags.parse(input).tags;
    expect(new Set([input.tags, one, Tags.parse(input).tags, Tags.safeParse(input).data!.tags]).size).toBe(4);
    const Nested = z.object({ at: z.object({ m: z.number() }) });
    const nested = { at: { m: 1 } };
    expect(new Set([nested.at, Nested.parse(nested).at, Nested.parse(nested).at]).size).toBe(3);
  }
});

test('a string that can be missing keeps its limit, and the rest of the object needs few steps', async () => {
  const text = `import { z } from 'zod';
const Order = z.object({
  id: z.string().max(3).optional(),
  n: z.number().min(1),
  at: z.object({ zip: z.string().max(3).nullable() }),
});
type Order = z.infer<typeof Order>;
/** @ensures result >= 1 */
export function count(x: unknown): number { return Order.parse(x).n; }
/** @ensures result <= 6 */
export function id(x: unknown): number { const o = Order.parse(x); return o.id === undefined ? 0 : o.id.length; }
/** @ensures result <= 6 */
export function zip(x: unknown): number { const { at } = Order.parse(x); return at.zip === null ? 0 : at.zip.length; }
/** @ensures result <= 6 */
export function given(o: Order): number { return o.id === undefined ? 0 : o.id.length; }`;
  let steps = 0;
  const { verified, messages } = await check(text, { onQuery: ({ resources }) => (steps += resources) });
  expect(messages).toEqual([]);
  expect(verified).toEqual(['count', 'id', 'zip', 'given']);
  expect(steps).toBeLessThan(1_000_000);
  const wrong = await check(
    `${text.replace('>= 1', '>= 2').replaceAll('<= 6', '<= 5')}
const Never = z.object({ s: z.string().min(9).max(3), n: z.number() });
/** @ensures result === 7 */
export function never(x: unknown): number { return Never.parse(x).n; }
/** @requires o.id !== undefined && o.id.length > 6
 * @ensures result === 7 */
export function refused(o: Order): number { return o.n; }`,
    { queryResourceLimit: 300_000 },
  );
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages).toEqual([
    ...Array(4).fill('Postcondition failed'),
    expect.stringContaining('Every permitted input throws, so the postconditions say nothing'),
    'Unsatisfiable preconditions',
  ]);
}, 120_000);

test('an object in a field can be null or undefined, and its rules hold if it is there', async () => {
  const { verified, messages } = await check(`import { z } from 'zod';
const S = z.object({
  a: z.object({ n: z.number().min(1), in: z.object({ k: z.number().min(5) }).nullish() }).nullable(),
  b: z.object({ m: z.number().max(3) }).optional(),
});
type S = z.infer<typeof S>;
/** @ensures result >= 5 */
export function deep(x: unknown): number { const s = S.parse(x); return s.a?.in?.k ?? 5; }
/** @ensures result <= 3 */
export function given(s: S): number { return s.b ? s.b.m : 0; }
/** @ensures result <= 3 */
export function safe(x: unknown): number { const r = S.safeParse(x); return r.success && r.data.b ? r.data.b.m : 0; }
/** @ensures result <= 3 */
export function named(x: unknown): number { const { b } = S.parse(x); return b === undefined ? 0 : b.m; }
/** @ensures result <= 3 */
export function maybe(s: S | null): number { return s?.b?.m ?? 0; }
export function calls(x: unknown): number { return given(S.parse(x)) + given({ a: null }) + given({ a: { n: 1 }, b: { m: 3 } }); }
/** @ensures result >= 6 */
export function wrongDeep(s: S): number { return s.a?.in?.k ?? 6; }
/** @ensures result === 1 */
export function wrongNull(x: unknown): number { const s = S.parse(x); return s.a === null ? 2 : 1; }
/** @ensures result === 1 */
export function wrongObject(x: unknown): number { const s = S.parse(x); return s.a === null ? 1 : 2; }
export function wrongRead(s: S): number { return s.a!.n; }
export function wrongCall(): number { return given({ a: null, b: { m: 4 } }); }
export function wrongDeepCall(): number { return given({ a: { n: 1, in: { k: 4 } } }); }`);
  expect(verified.toSorted()).toEqual(['calls', 'deep', 'given', 'maybe', 'named', 'safe']);
  expect(messages.toSorted()).toEqual([
    ...Array(3).fill('Postcondition failed'),
    ...Array(2).fill('Precondition failed calling given'),
    's.a can be null',
  ]);
  const others = await check(`import { z } from 'zod';
const Whole = z.object({ a: z.number() }).nullable();
const Holder = z.object({ a: z.object({ t: z.array(z.number()) }).optional() });
/** @ensures result === 1 */
export function whole(s: z.infer<typeof Whole>): number { return 1; }
/** @ensures result >= 0 */
export function holder(s: z.infer<typeof Holder>): number { return s.a ? s.a.t.length : 0; }
export function result(): z.infer<typeof Holder> { return {}; }`);
  expect(others.verified).toEqual([]);
  expect(others.messages.toSorted()).toEqual([
    expect.stringMatching(/^A result needs a schema whose fields can all be read/),
    'An array in an object that can be null or undefined is unsupported in a schema',
    expect.stringMatching(/^An object that can be null or undefined is supported in a schema only as a field/),
  ]);
});

const lists = `import { z } from 'zod';
const List = z.object({
  k: z.number().min(1),
  tags: z.array(z.number().min(1)).min(1).optional(),
  items: z.array(z.object({ q: z.number().min(1) })).nonempty().nullish(),
  names: z.array(z.string()).nullable(),
  in: z.object({ t: z.array(z.number().min(2)).min(1).optional() }),
});
type List = z.infer<typeof List>;
const Tags = z.array(z.number().min(1)).min(1).optional();
type Tags = z.infer<typeof Tags>;
const Items = z.array(z.object({ q: z.number().min(1) })).min(1);
type Items = z.infer<typeof Items>;
`;

test('an array of a schema that can be null or undefined has its rules where it is there', async () => {
  const uses: [name: string, code: string, claim: string, larger: string][] = [
    ['plain', '(o: List): number { if (o.tags) return o.tags[0]!; return 1; }', '>= 1', '>= 2'],
    ['chain', '(o: List): number { return o.tags?.length ?? 1; }', '>= 1', '>= 2'],
    ['objects', '(o: List): number { if (o.items == null) return 1; return o.items[0]!.q; }', '>= 1', '>= 2'],
    ['nested', '(o: List): number { return o.in.t?.[0] ?? 2; }', '>= 2', '>= 3'],
    ['local', '(o: List): number { const t = o.tags; return t ? t[0]! : 1; }', '>= 1', '>= 2'],
    ['objectsLocal', '(o: List): number { const { items } = o; return items ? items[0]!.q : 1; }', '>= 1', '>= 2'],
    [
      'loop',
      '(o: List): number { let m = 1; for (const t of o.tags ?? []) m = Math.max(m, t); return m; }',
      '>= 1',
      '>= 2',
    ],
    ['whole', '(t: Tags): number { return t ? t[0]! : 1; }', '>= 1', '>= 2'],
    ['orNull', '(t: Items | null): number { return t ? t[0]!.q : 1; }', '>= 1', '>= 2'],
    ['omitted', '(t?: Items): number { return t ? t[0]!.q : 1; }', '>= 1', '>= 2'],
    ['parse', '(x: unknown): number { const o = List.parse(x); return o.tags ? o.tags[0]! : 1; }', '>= 1', '>= 2'],
    ['parseWhole', '(x: unknown): number { const t = Tags.parse(x); return t ? t[0]! : 1; }', '>= 1', '>= 2'],
    [
      'safe',
      '(x: unknown): number { const r = Tags.safeParse(x); if (!r.success) return 1; const t = r.data; return t ? t[0]! : 1; }',
      '>= 1',
      '>= 2',
    ],
    [
      'returned',
      '(o: List): readonly number[] | null { return o.tags ?? null; }',
      '=== null || result.length >= 1',
      '!== null',
    ],
  ];
  const { verified, messages } = await check(
    lists +
      uses
        .flatMap(([name, code, claim, larger]) => [
          `/** @ensures result ${claim} */\nexport function ${name}${code}`,
          `/** @ensures result ${larger} */\nexport function ${name}Larger${code}`,
        ])
        .join('\n'),
  );
  expect(verified.toSorted()).toEqual(uses.map(([name]) => name).toSorted());
  expect(messages).toEqual(uses.map(() => expect.stringContaining('Postcondition failed') as string));
});

test('a read of an array of a schema that can be null or undefined needs a proof that it is there', async () => {
  const { verified, messages } = await check(`${lists}
const Whole = z.object({ tags: z.array(z.number()) });
export function tags(o: List): number { return o.tags!.length; }
export function items(o: List): number { const { items } = o; return items!.length; }
export function other(o: List): number { return o.tags ? o.names!.length : 0; }
export function whole(x: unknown): number { const t = Tags.parse(x); return t!.length; }
export function block(x: unknown, c: boolean): number { if (c) { const o = Whole.parse(x); return o.tags.length; } const o = List.parse(x); return o.tags!.length; }
export function failed(x: unknown): number { const r = Tags.safeParse(x); const t = r.data; return t ? 1 : 0; }`);
  expect(verified).toEqual([]);
  expect(messages.toSorted()).toEqual([
    'o.items can be null or undefined',
    'o.names can be null',
    'o.tags can be undefined',
    'o.tags can be undefined',
    'r.data can be read only if r.success is true',
    't can be undefined',
  ]);
});

test('a name for an array in the result of a parse can be compared with null', async () => {
  const given = 'const r = S.safeParse(x); if (!r.success) return -3;';
  const forms: [name: string, code: string, right: string, wrong: string][] = [
    ['equal', `${given} const t = r.data; if (t === null) return -1; return 1;`, '>= -3', '!== -1'],
    ['unequal', `${given} const t = r.data; if (t !== null) return 1; return -1;`, '>= -3', '!== -1'],
    ['loose', `${given} const t = r.data; if (t == null) return -1; return t[0]!;`, '!== 0', '!== 1'],
    ['nullFirst', `${given} const t = r.data; return null === t ? -1 : 1;`, '>= -3', '!== -1'],
    ['pattern', `${given} const { data } = r; if (data === null) return -1; return 1;`, '>= -3', '!== -1'],
    [
      'field',
      'const r = O.safeParse(x); if (!r.success) return -3; const t = r.data.t; if (t === null) return -1; return t[0]!.q;',
      '!== 0',
      '!== 1',
    ],
  ];
  const { verified, messages } = await check(`import { z } from 'zod';
const S = z.array(z.number().min(1)).min(1).nullish();
const O = z.object({ t: z.array(z.object({ q: z.number().min(1) })).min(1).nullable() });
${forms
  .flatMap(([name, code, right, wrong]) => [
    `/** @ensures result ${right} */\nexport function ${name}(x: unknown): number { ${code} }`,
    `/** @ensures result ${wrong} */\nexport function ${name}Wrong(x: unknown): number { ${code} }`,
  ])
  .join('\n')}`);
  expect(verified.toSorted()).toEqual(forms.map(([name]) => name).toSorted());
  expect(messages).toEqual(forms.map(() => 'Postcondition failed'));
});

test('a shorthand field takes an array of a schema that can be null or undefined', async () => {
  const { verified, messages } = await check(`import { z } from 'zod';
const A = z.array(z.number().min(5)).nullable();
const B = z.array(z.number().min(2)).optional();
interface Both { readonly a: readonly number[] | null; readonly b?: readonly number[] }
/** @ensures result.a === null || result.a.every((q) => q >= 5) */
export function both(x: unknown, y: unknown): Both { const a = A.parse(x); const b = B.parse(y); return { a, b }; }
/** @ensures result.b === undefined || result.b.every((q) => q >= 5) */
export function mixed(x: unknown, y: unknown): Both { const a = A.parse(x); const b = B.parse(y); return { a, b }; }
/** @ensures result.a !== null || result.b === undefined */
export function there(x: unknown, y: unknown): Both { const a = A.parse(x); const b = B.parse(y); return { a, b }; }`);
  expect(verified).toEqual(['both']);
  expect(messages).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test('a call passes an array of a schema that can be null or undefined', async () => {
  const { verified, diagnostics } = await check(`${lists}
const Small = z.object({ t: z.array(z.number().min(1)).min(1).nullish(), i: Items.optional() });
type Small = z.infer<typeof Small>;
/** @ensures result >= 1 */
export function first(s: Small): number { return s.t?.[0] ?? 1; }
/** @ensures result >= 1 */
export function firstItem(i?: Items): number { return i ? i[0]!.q : 1; }
/** @ensures result >= 1 */
export function one(t: readonly number[] | null | undefined): number { return t ? t.length + 1 : 1; }
export function same(s: Small): number { return first(s) + firstItem(s.i) + one(s.t); }
export function made(s: Small): number { return first({ t: s.t, i: s.i }); }
export function none(): number { return first({}) + first({ t: null }) + first({ t: undefined }) + firstItem(); }
/** @requires xs.length > 0 && xs.every((x) => x >= 1) */
export function given(xs: number[]): number { return first({ t: xs }); }
export function wrongElement(q: number): number { const i = [{ q }]; return first({ i }); }
/** @requires xs.length > 0 */
export function wrongScalar(xs: number[]): number { return first({ t: xs }); }
export function empty(xs: number[]): number { return first({ t: xs }); }`);
  expect(diagnostics.map((d) => d.message)).toEqual(Array(3).fill('Precondition failed calling first'));
  expect(verified.toSorted()).toEqual(['first', 'firstItem', 'given', 'made', 'none', 'one', 'same']);
});

test('other code can remove an array of a schema while an async function waits', async () => {
  const { verified, messages } = await check(`${lists}
export async function wait(): Promise<number> { return 1; }
export async function again(o: List): Promise<number> { if (!o.tags) return 1; const a = o.tags.length; await wait(); return o.tags ? o.tags.length : a; }
export async function parsed(x: unknown): Promise<number> { const o = await List.parseAsync(x); if (!o.tags) return 1; const a = o.tags.length; await wait(); return o.tags[0]! + a; }
export async function after(o: List): Promise<number> { if (!o.tags) return 1; const a = o.tags.length; await wait(); return o.tags.length + a; }
export async function inside(o: List): Promise<number> { if (!o.items) return 1; const a = o.items.length; if (a > 2) { await wait(); return o.items.length; } return a; }
export async function loop(o: List): Promise<number> { if (!o.items) return 1; let a = o.items.length; for (let i = 0; i < 3; i++) { a = o.items.length; await wait(); } return a; }`);
  expect(verified.toSorted()).toEqual(['again', 'parsed', 'wait']);
  expect(messages.toSorted()).toEqual([
    'o.items can be null or undefined',
    expect.stringMatching(/^o\.items can be null or undefined\. No inferred invariant proves it/),
    'o.tags can be undefined',
  ]);
  // Node: TypeScript keeps what it knows of the field, and the array is gone.
  const o: { tags?: number[] } = { tags: [1] };
  const after = async () => {
    if (!o.tags) return 1;
    await Promise.resolve();
    return o.tags.length;
  };
  const running = after();
  delete o.tags;
  await expect(running).rejects.toThrow(TypeError);
});

test('an array of a schema that can be null or undefined has a message where it is unsupported', async () => {
  const { verified, messages } = await check(`${lists}
const Deep = z.object({ a: z.object({ t: z.array(z.number()).optional() }).nullable(), xs: z.array(z.object({ t: z.array(z.number()).nullable() })) });
type Deep = z.infer<typeof Deep>;
export function deep(o: Deep): number { return o.a?.t ? 1 : 0; }
export function element(o: Deep): number { return o.xs.length; }
export function result(o: List): List { return o; }
export function resultWhole(t: Tags): Tags { return t; }`);
  expect(verified).toEqual([]);
  expect(messages.toSorted()).toEqual([
    expect.stringMatching(/^A result cannot have the type of a schema for an array that can be null or undefined/),
    expect.stringMatching(/^A result needs a schema whose fields can all be read. The field tags of this one cannot/),
    'An array in an object that can be null or undefined is unsupported in a schema',
    'No field of the objects in this array can be read',
  ]);
});

test('a checked export tests the arrays in the fields of a schema', async () => {
  const file = fixture(`import { z } from 'zod';
const S = z.object({
  t: z.array(z.number().min(1)),
  n: z.object({ u: z.array(z.string().min(1)).max(2) }),
  items: z.array(z.object({ q: z.number().min(1) })).nonempty(),
  more: z.array(z.number().min(1)).min(1).optional(),
  none: z.array(z.string()).nullable(),
});
/** @ensures result === o.t.length + o.items.length */
export function f(o: z.infer<typeof S>): number { return o.t.length + o.items.length; }`);
  const { diagnostics, outputs } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const output = outputs!.find((one) => one.javascript)!;
  expect(output.arrayScans).toEqual(['f.o.t', 'f.o.n.u', 'f.o.items', 'f.o.more', 'f.o.none']);
  const name = join(dir, 'checked.mjs');
  writeFileSync(name, output.javascript);
  const { f } = (await import(name)) as { f: (o: unknown) => number };
  const good = { t: [1, 2], n: { u: ['a'] }, items: [{ q: 1 }], none: null };
  for (const more of [{}, { more: undefined }, { more: [1] }, { none: ['a'] }]) expect(f({ ...good, ...more })).toBe(3);
  for (const [bad, message] of [
    [{ t: 5 }, 'invalid argument o.t'],
    [{ t: ['a'] }, 'invalid argument o.t'],
    [{ t: Object.assign([1], { length: 2 }) }, 'invalid argument o.t'],
    [{ t: [0] }, 'precondition failed'],
    [{ n: { u: 'a' } }, 'invalid argument o.n.u'],
    [{ n: { u: ['a', 'b', 'c'] } }, 'precondition failed'],
    [{ items: [null] }, 'invalid argument o.items[i]'],
    [{ items: [{ q: 0 }] }, 'precondition failed'],
    [{ items: [] }, 'precondition failed'],
    [{ more: null }, 'invalid argument o.more'],
    [{ more: [] }, 'precondition failed'],
    [{ more: [0] }, 'precondition failed'],
    [{ none: undefined }, 'invalid argument o.none'],
    [{ none: [1] }, 'invalid argument o.none[i]'],
  ] as const)
    expect(() => f({ ...good, ...bad }), JSON.stringify(bad)).toThrow(message);
});

test('the data of safeParse needs a check of success', async () => {
  const { verified, messages } = await check(`${shop}
export function unchecked(input: unknown): number { const r = Order.safeParse(input); return r.data!.total; }
export function named(input: unknown): number { const r = Cart.safeParse(input); const cart = r.data!; return cart.items.length; }
export function pattern(input: unknown): number { const { data } = Order.safeParse(input); return data!.total; }`);
  expect(verified).toEqual([]);
  expect(messages).toEqual([
    'r.data.total can be read only if r.success is true',
    'r.data can be read only if r.success is true',
    'data.total can be read only if success is true',
  ]);
  // Node: the data of a failed parse is undefined.
  expect(zod4.object({ total: zod4.number() }).safeParse({}).data).toBeUndefined();
});

test('a function proves the rules of a schema for its result, and a caller has them', async () => {
  const { verified, diagnostics } = await check(`${shop}
export function make(x: number): Point { return { x: x >= 0 ? x : 0, y: 1 }; }
export function same(p: Point): Point { return p; }
export function load(input: unknown): Point { return Point.parse(input); }
export function loaded(input: unknown): Point | undefined { const r = Point.safeParse(input); return r.success ? r.data : undefined; }
/** @ensures result.y === 1 */
export function made(x: number): Point { return { x: x >= 0 ? x : 0, y: 1 }; }
/** @ensures result >= 0 */
export function uses(x: number): number { const p = made(x); return p.x; }
export function age(x: number): Age { return x > 0 ? x : 0; }
export function kept(points: readonly Point[]): readonly Point[] { return points.filter((p) => p.x > 1); }
/** @requires points.length > 0 */
export function first(points: readonly Point[]): Point { return points[0]!; }
/** @ensures result >= 0 */
export function sum(points: readonly Point[]): number { let t = 0; for (const p of points) t += p.x; return t; }
/** @ensures result >= 0 */
export function missing(p?: Point): number { return p === undefined ? 0 : p.x; }
export function makeWrong(x: number): Point { return { x, y: 1 }; }
export function ageWrong(x: number): Age { return x; }
export function keptWrong(points: readonly { x: number; y: number }[]): readonly Point[] { return points.filter((p) => p.x > 1); }
/** @ensures result > 0 */
export function sumWrong(points: readonly Point[]): number { let t = 0; for (const p of points) t += p.x; return t; }
export function call(x: number): number { return missing({ x, y: 1 }); }`);
  expect(verified.toSorted()).toEqual(
    ['make', 'same', 'load', 'loaded', 'made', 'uses', 'age', 'kept', 'first', 'sum', 'missing'].toSorted(),
  );
  const rule = 'The result does not meet a rule of its schema';
  expect(diagnostics.map((d) => d.message)).toEqual([
    rule,
    rule,
    rule,
    expect.stringMatching(/^Postcondition failed/),
    'Precondition failed calling missing',
  ]);
  // Zod rejects the counterexamples to the rules.
  const Point = zod4.object({ x: zod4.number().min(0), y: zod4.number().max(10) });
  expect(Point.safeParse({ x: Number(diagnostics[0]!.counterexample!['x']), y: 1 }).success).toBe(false);
  expect(zod4.number().min(0).safeParse(Number(diagnostics[1]!.counterexample!['x'])).success).toBe(false);
});

test('coerce can come from an import of its own or from z', async () => {
  const { verified, messages } = await check(`import { z, coerce } from 'zod';
import * as zod from 'zod';
const One = z.object({ x: coerce.number().min(1) });
const Two = z.object({ x: z.coerce.number().min(1) });
const Three = zod.object({ x: zod.coerce.number().min(1) });
/** @ensures result >= 1 */
export function one(input: unknown): number { return One.parse(input).x; }
/** @ensures result >= 1 */
export function two(input: unknown): number { return Two.parse(input).x; }
/** @ensures result >= 1 */
export function three(input: unknown): number { return Three.parse(input).x; }
/** @ensures result >= 2 */
export function wrong(input: unknown): number { return One.parse(input).x; }`);
  expect(verified.toSorted()).toEqual(['one', 'three', 'two']);
  expect(messages).toEqual(['Postcondition failed']);
});

test('a schema with a list of the names of a constant is read', async () => {
  const { verified, messages } = await check(`import { z } from 'zod';
const names = ['on', 'off'] as const;
const Mode = z.object({ mode: z.enum(names) });
/** @ensures result === 'on' || result === 'off' */
export function mode(input: unknown): string { return Mode.parse(input).mode; }
/** @ensures result === 'on' */
export function wrong(input: unknown): string { return Mode.parse(input).mode; }`);
  expect(verified).toEqual(['mode']);
  expect(messages).toEqual(['Postcondition failed']);
});

test('one field that cannot be read leaves the others', async () => {
  const { verified, messages } = await check(`import { z } from 'zod';
const Event = z.object({ size: z.number().min(1), at: z.date().catch(new Date(0)) });
/** @ensures result >= 1 */
export function size(input: unknown): number { return Event.parse(input).size; }
/** @ensures result >= 1 */
export function sizeOf(event: z.infer<typeof Event>): number { return event.size; }
export function at(event: z.infer<typeof Event>): number { return event.at.getTime(); }
export function whole(input: unknown): z.infer<typeof Event> { return Event.parse(input); }`);
  expect(verified.toSorted()).toEqual(['size', 'sizeOf']);
  expect(messages).toEqual([
    expect.stringContaining('A result needs a schema whose fields can all be read. The field at of this one cannot'),
    expect.stringContaining('The schema method .catch() is unsupported'),
  ]);
});

test('forms beside the supported ones have a message', async () => {
  const { verified, diagnostics } = await check(`${shop}
export function variable(input: unknown): number { let order = Order.parse(input); return order.total; }
export function later(input: unknown): number { const p = Order.parseAsync(input); return 1; }
export function short(input: unknown, b: boolean): number { return b && Age.parse(input) > 0 ? 1 : 0; }
export function pattern({ x }: Point): number { return x; }
export function input(order: z.input<typeof Order>): number { return order.total; }
export function options(input: unknown): number { return Age.parse(input, {}); }
export function pushed(exam: z.infer<typeof Exam>): number { exam.scores.push(-1); return 1; }
export function stored(exam: z.infer<typeof Exam>): number { exam.scores[0] = -1; return 1; }
export function sorted(exam: z.infer<typeof Exam>): number { exam.scores.sort(); return 1; }
export function replaced(exam: z.infer<typeof Exam>): number { exam.scores = []; return 1; }`);
  expect(verified).toEqual([]);
  expect(diagnostics.toSorted((a, b) => a.line - b.line).map((d) => d.message)).toEqual([
    'Store the result of a parse in a const',
    'Order.parseAsync gives a promise. Read its value with await Order.parseAsync(input)',
    expect.stringContaining('Store the result of a parse in a const before this expression'),
    expect.stringContaining('A parameter with the type of a schema cannot be a pattern'),
    'z.input is the type of a value before the parse, so no rule holds. Use z.infer',
    'Expected Schema.parse(value) with one argument',
    expect.stringContaining('A parameter with the type of a schema has rules that a write could break'),
    expect.stringContaining('A parameter with the type of a schema has rules that a write could break'),
    expect.stringContaining('Unsupported array method sort'),
    expect.stringContaining('A parameter with the type of a schema has rules that a write could break'),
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
  expect(messages).toEqual(
    Array.from({ length: 2 }, () => expect.stringContaining('A schema and its type are unsupported in a class')),
  );
});

test('a member with a schema leaves the other members of a class', async () => {
  const { verified, messages } = await check(`${order}
const limit = 2;
const runtime = Date.now();
export class Cart {
  count = 1;
  /** @ensures result === 1 */
  one(): number { return 1; }
  read(input: unknown): number { return Order.parse(input).quantity; }
  /** @ensures result === 2 */
  two(): number { return 1; }
  /** @ensures result === 2 */
  other(): number { return limit; }
  /** @ensures result === 2 */
  dynamic(): number { return runtime; }
}`);
  expect(verified).toEqual(['Cart.one', 'Cart.other']);
  // Only a member that names a schema gets the message about schemas.
  expect(messages.toSorted()).toEqual(['Postcondition failed', "Unknown or unsupported variable 'runtime'"]);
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
  expect(messages).toEqual(
    Array.from({ length: 2 }, () => expect.stringContaining('The schema method .superRefine() is unsupported')),
  );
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

test('only a package that is named zod, in a compared version, is read', async () => {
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
  const rejected = (message: string) => ({ verified: [], messages: [message] });
  const wrong = (found: string) => rejected(`Expected the package zod. The installed package is ${found}`);
  const untested = (version: string) =>
    rejected(`The rules of zod@${version} are untested. Only schemas of Zod 3.11 to 3.25 and 4.0 to 4.6 are read`);
  // Another package under the name zod, as with "zod": "npm:other@3.0.0", does not have the rules of Zod.
  expect(await installed('other', { name: 'other', version: '3.22.0' })).toEqual(wrong('other@3.22.0'));
  expect(await installed('two', { name: 'zod', version: '2.0.0' })).toEqual(untested('2.0.0'));
  expect(await installed('thirty', { name: 'zod', version: '30.0.0' })).toEqual(untested('30.0.0'));
  expect(await installed('unversioned', { name: 'zod' })).toEqual(wrong('zod@undefined'));
  expect(await installed('bare', undefined)).toEqual(wrong('undefined@undefined'));
  for (const version of ['3.10.3', '3.26.0', '4.7.0', '5.0.0', '4.0.0-beta.1', '3.25.76-canary.1'])
    expect(await installed(version, { name: 'zod', version }), version).toEqual(untested(version));
  for (const version of ['3.11.0', '3.25.76', '4.0.0', '4.6.7', '4.6.99'])
    expect(await installed(version, { name: 'zod', version }), version).toEqual({
      verified: ['parsed', 'taken'],
      messages: [],
    });
  // Zod 4 before 4.1.7 gives one array for all uses of a default. In Zod 3.25 it is the entry zod/v4.
  const list = `export declare namespace z {
  interface Num { min(n: number): Num; }
  interface List { default(value: number[]): List; }
  interface Obj<T> { parse(x: unknown): T }
  function number(): Num;
  function array(of: Num): List;
  function object<T extends Record<string, List>>(s: T): Obj<{ [K in keyof T]: number[] }>;
}`;
  const defaults = async (version: string, file: string) => {
    const root = join(dir, 'defaults' + version + file.slice(0, 2), 'node_modules', 'zod');
    mkdirSync(join(root, file.slice(0, 2)), { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'zod', version, types: file }));
    writeFileSync(join(root, file), list);
    const text = `import { z } from 'zod';
const S = z.object({ t: z.array(z.number().min(1)).default([]) });
export function f(input: unknown): number { const v = S.parse(input); return v.t.length; }`;
    const { verified, diagnostics } = await verify([
      fixture(text, join('defaults' + version + file.slice(0, 2), 'use.ts')),
    ]);
    return verified.length ? 'read' : diagnostics[0]!.message.replace(/, so.*/, '');
  };
  const one = 'This version of Zod gives the same array for .default([]) at each parse';
  expect(await defaults('4.0.0', 'v4/index.d.ts')).toBe(one);
  expect(await defaults('4.1.6', 'v4/index.d.ts')).toBe(one);
  expect(await defaults('3.25.76', 'v4/index.d.ts')).toBe(one);
  expect(await defaults('4.1.7', 'v4/index.d.ts')).toBe('read');
  expect(await defaults('4.1.6', 'v3/index.d.ts')).toBe('read');
  expect(await defaults('3.25.76', 'v3/index.d.ts')).toBe('read');
  // Zod 4 before 4.0.6 reads the input of `parseAsync` again after the wait.
  const waiting = async (version: string, file: string) => {
    const folder = 'waits' + version + file.slice(0, 2);
    const root = join(dir, folder, 'node_modules', 'zod');
    mkdirSync(join(root, file.slice(0, 2)), { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'zod', version, types: file }));
    writeFileSync(
      join(root, file),
      declarations.replace('parse(x: unknown): T', '$&; parseAsync(x: unknown): Promise<T>'),
    );
    const text = `import { z } from 'zod';
const S = z.object({ n: z.number().min(1) });
/** @ensures result >= 1 */
export async function f(input: unknown): Promise<number> { const v = await S.parseAsync(input); return v.n; }`;
    const { verified, diagnostics } = await verify([fixture(text, join(folder, 'use.ts'))]);
    return verified.length ? 'read' : diagnostics[0]!.message.replace(/, which.*/, '');
  };
  const early = 'parseAsync is unsupported for Zod 4 before 4.0.6';
  expect(await waiting('4.0.5', 'v4/index.d.ts')).toBe(early);
  expect(await waiting('3.25.76', 'v4/index.d.ts')).toBe(early);
  expect(await waiting('4.0.6', 'v4/index.d.ts')).toBe('read');
  expect(await waiting('3.25.76', 'v3/index.d.ts')).toBe('read');
  // Without the generated parser, a getter can delete its own key during a synchronous parse.
  const optional = async (version: string, entry: string, method: string) => {
    const folder = 'optional' + version + entry + method;
    const root = join(dir, folder, 'node_modules', 'zod');
    mkdirSync(join(root, entry), { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'zod', version, types: entry + '/index.d.ts' }));
    writeFileSync(
      join(root, entry, 'index.d.ts'),
      declarations
        .replace('min(n: number): Num;', '$& optional(): Num;')
        .replace('parse(x: unknown): T', '$&; safeParse(x: unknown): { success: true; data: T } | { success: false }')
        .replace('[K in keyof T]: number', '[K in keyof T]?: number'),
    );
    const text = `import { z } from 'zod';
const S = z.object({ n: z.number().min(1).optional() });
/** @ensures result >= 1 */
export function f(input: unknown): number {
  const v = S.${method}(input);
  ${method === 'safeParse' ? 'if (!v.success) return 1; const n = v.data.n;' : 'const n = v.n;'}
  return n === undefined ? 1 : n;
}`;
    const { verified, diagnostics } = await verify([fixture(text, join(folder, 'use.ts'))]);
    return verified.length ? 'read' : diagnostics[0]!.message;
  };
  for (const method of ['parse', 'safeParse']) {
    expect(await optional('4.0.5', 'v4', method)).toContain('Zod 4 before 4.0.6');
    expect(await optional('3.25.76', 'v4', method)).toContain('Zod 4 before 4.0.6');
    expect(await optional('4.0.6', 'v4', method)).toBe('read');
    expect(await optional('3.25.76', 'v3', method)).toBe('read');
  }
  // A patch that is newer than the comparison is read, and the assumptions say so.
  const { assumptions } = await verifyWithAssumptions([join(dir, '4.6.99', 'use.ts')]);
  expect(assumptions.find((a) => a.name === 'parsed')!.trusted.map((one) => one.package)).toEqual([
    'zod@4.6.99 (untested, newer than 4.6.7)',
  ]);
});

test('the result of a parse is a new object, which stays as it is after an await', async () => {
  const text = (body: string) => `import { z } from 'zod';
const S = z.object({ q: z.number().min(0), i: z.object({ v: z.number().min(1) }), a: z.array(z.number()) });
/** @ensures result */
export async function f(x: unknown, o: { q: number }): Promise<boolean> { ${body} }`;
  for (const body of [
    'return S.parse(x).q >= 0;',
    'const p = S.parse(x); const n = p.a.length; await null; return p.q >= 0 && p.i.v >= 1 && p.a.length === n;',
    'const p = S.safeParse(x); if (!p.success) return true; const d = p.data; await null; return d.q >= 0;',
    'const p = S.parse(x); const c = p.i; await null; return c.v >= 1;',
  ])
    expect(await check(text(body)), body).toMatchObject({ verified: ['f'], messages: [] });
  for (const [body, message] of [
    ['const p = S.parse(x); await null; return p.i.v > 1;', 'Postcondition failed'],
    // The caller can change x between the two.
    ['const q = S.parse(x).q; await null; const r = S.parse(x).q; return q === r;', 'Postcondition failed'],
    ['const p = S.parse(x); { const p = o; await null; return p.q >= 0; }', 'so p is unsupported here'],
  ] as const) {
    const { verified, messages } = await check(text(body));
    expect(verified, body).toEqual([]);
    expect(messages, body).toContainEqual(expect.stringContaining(message));
  }
});

test('an async arrow function can parse what it gets', async () => {
  const text = (least: number) => `import { z } from 'zod';
const S = z.object({ q: z.number().min(1) });
/** @ensures result >= ${least} */
export const f = async (x: unknown): Promise<number> => S.parse(x).q;`;
  expect(await check(text(1))).toMatchObject({ verified: ['f'], messages: [] });
  expect(await check(text(2))).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
});

const waits = (body: string, params = 'x: unknown') => `import { z } from 'zod';
const S = z.object({ q: z.number().min(0), a: z.array(z.number().min(1)) });
const N = z.number().min(1).refine(async (n) => { await null; return n !== 2; });
const T = z.object({ q: z.number().min(0), then: z.any() });
/** @ensures result */
export async function f(${params}): Promise<boolean> { ${body} }`;

test('parseAsync gives the facts after its await, and its rejection is a throw', async () => {
  for (const [wrong, right] of [
    ['const p = await S.parseAsync(x); return p.q > 0;', 'const p = await S.parseAsync(x); return p.q >= 0;'],
    ['const { q } = await S.parseAsync(x); return q > 0;', 'const { q } = await S.parseAsync(x); return q >= 0;'],
    ['const n = await N.parseAsync(x); return n > 1;', 'const n = await N.parseAsync(x); return n >= 1;'],
    [
      'const p = await S.parseAsync(x); await null; return p.q > 0;',
      'const p = await S.parseAsync(x); await null; return p.q >= 0 && p.a.every((v) => v >= 1);',
    ],
    [
      'const p = await S.safeParseAsync(x); return p.success;',
      'const p = await S.safeParseAsync(x); return !p.success || p.data.q >= 0;',
    ],
    [
      'try { await S.parseAsync(x); } catch { return false; } return true;',
      'try { await S.parseAsync(x); } catch { return true; } return true;',
    ],
    // The caller can change x between the two.
    [
      'const p = await S.parseAsync(x); const r = await S.parseAsync(x); return p.q === r.q;',
      'const p = await S.parseAsync(x); const r = await S.parseAsync(x); return p.q + r.q >= 0;',
    ],
  ] as const) {
    expect(await check(waits(wrong)), wrong).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
    expect(await check(waits(right)), right).toMatchObject({ verified: ['f'], messages: [] });
  }
  expect((await check(waits('await S.parseAsync(x); return true;'))).mayThrow).toHaveLength(1);
  // Node: 0 is accepted, which breaks `q > 0`, and a bad input is rejected.
  for (const z of [zod4, zod3 as unknown as typeof zod4]) {
    const S = z.object({ q: z.number().min(0) });
    expect(await S.parseAsync({ q: 0 })).toEqual({ q: 0 });
    await expect(S.parseAsync({ q: -1 })).rejects.toThrow();
  }
});

test('other code can change the objects of the caller while parseAsync waits', async () => {
  const params = 'x: unknown, o: { n: number }';
  const text = (last: string) => waits(`const n = o.n; const p = await S.parseAsync(x); ${last}`, params);
  expect(await check(text('return o.n === n;'))).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  expect(await check(text('return p.q >= 0 || o.n === n;'))).toMatchObject({ verified: ['f'], messages: [] });
  for (const z of [zod4, zod3 as unknown as typeof zod4]) {
    const o = { n: 1 };
    const wrong = async () => {
      const { n } = o;
      await z.number().parseAsync(1);
      return o.n === n;
    };
    const result = wrong();
    o.n = 2;
    expect(await result).toBe(false);
  }
});

test('an await of a parse can stand in an expression that no other code affects', async () => {
  for (const [body, verified] of [
    ['return (await S.parseAsync(k)).q >= 0;', true],
    ['return (await S.parseAsync(k)).q > 0;', false],
    ['return (await N.parseAsync(k)) >= 1;', true],
    ['return (await N.parseAsync(k)) > 1;', false],
    ['let n = 1; n = await N.parseAsync(k); return n >= 1;', true],
  ] as const)
    expect((await check(waits(body, 'k: number'))).verified, body).toEqual(verified ? ['f'] : []);
});

test('other uses of parseAsync have a message', async () => {
  for (const [body, message] of [
    ['S.parseAsync(x); return true;', 'S.parseAsync gives a promise. Read its value with await S.parseAsync(x)'],
    [
      'const p = S.parseAsync(x); return true;',
      'A local promise needs a direct async call in a const and one await in the same block',
    ],
    ['const [p] = await Promise.all([S.parseAsync(x)]); return true;', 'S.parseAsync gives a promise'],
    ['return (await S.parseAsync(x)).q >= 0;', 'Give the value a name first'],
    ['const p = await T.parseAsync(x); return p.q >= 0;', 'T has a field then, which a promise calls'],
    ['const p = await S.spa(x); return true;', 'Only parse, safeParse, parseAsync and safeParseAsync of a schema'],
  ] as const) {
    const { verified, messages } = await check(waits(body));
    expect(verified, body).toEqual([]);
    expect(messages, body).toContainEqual(expect.stringContaining(message));
  }
  const safe = 'const p = await T.safeParseAsync(x); return !p.success || p.data.q >= 0;';
  expect((await check(waits(safe))).verified).toEqual(['f']);
  // Node: the promise calls `then`, so the value has none of the rules.
  /* oxlint-disable unicorn/no-thenable -- this is what the test is about */
  const input = { q: 1, then: (give: (value: unknown) => void) => give({ q: -5 }) };
  for (const z of [zod4, zod3 as unknown as typeof zod4]) {
    const T = z.object({ q: z.number().min(0), then: z.any() });
    expect(await T.parseAsync(input)).toEqual({ q: -5 });
    expect((await T.safeParseAsync(input)).data!.q).toBe(1);
  }
  /* oxlint-enable unicorn/no-thenable */
});

test('a Date of a schema is valid, and a caller has to prove it', async () => {
  const text = `import { z } from 'zod';
const S = z.object({ at: z.date(), end: z.date().optional(), n: z.number().min(0) });
const D = z.date();
type Event = z.infer<typeof S>;
/** @ensures !Number.isNaN(result) */
export function parsed(x: unknown): number { const { at } = S.parse(x); return at.getTime(); }
/** @ensures result >= 0 */
export function early(x: unknown): number { const { at } = S.parse(x); return at.getTime(); }
/** @ensures !Number.isNaN(result) */
export function alone(x: unknown): number { const d = D.parse(x); return +d; }
/** @ensures result === undefined || !Number.isNaN(+result) */
export function end(event: Event): Date | undefined { return event.end; }
/** @ensures result !== undefined */
export function always(event: Event): Date | undefined { return event.end; }
/** @requires !Number.isNaN(+at)
 * @ensures result === undefined */
export function valid(at: Date): Date | undefined { return end({ at, n: 1 }) && undefined; }
/** @ensures result === 1 */
export function any(at: Date): number { end({ at, n: 1 }); return 1; }
/** @ensures result === true */
export function same(x: unknown): boolean { const p = S.parse(x); const q = S.parse(x); return +p.at === +q.at; }`;
  const { verified, messages } = await check(text);
  expect(verified.toSorted()).toEqual(['alone', 'end', 'parsed', 'valid']);
  expect(messages.toSorted()).toEqual([
    'Postcondition failed',
    'Postcondition failed',
    'Postcondition failed',
    'Precondition failed calling end',
  ]);
  for (const z of [zod4, zod3 as unknown as typeof zod4]) {
    const S = z.object({ at: z.date(), end: z.date().optional(), n: z.number().min(0) });
    expect(S.safeParse({ at: new Date(NaN), n: 0 }).success).toBe(false);
    expect(S.parse({ at: new Date(-1), n: 0 }).at.getTime()).toBe(-1);
    // Both parses read a getter of the input, which can give another Date each time.
    let time = 0;
    const input = {
      get at() {
        return new Date(time++);
      },
      n: 0,
    };
    expect(+S.parse(input).at).not.toBe(+S.parse(input).at);
  }
});

test('an async function does not rely on a Date of a schema after an await', async () => {
  const text = (body: string, param = 'x: unknown') => `import { z } from 'zod';
const S = z.object({ at: z.date(), n: z.number().min(0) });
/** @ensures result */
export async function f(${param}): Promise<boolean> { ${body} }`;
  for (const [body, message, param] of [
    ['const p = S.parse(x); await null; return !Number.isNaN(+p.at);', 'so p is unsupported here'],
    ['const p = S.safeParse(x); await null; return !p.success || +p.data.at < 1;', 'so p is unsupported here'],
    ['const p = await S.parseAsync(x); return p.n >= 0;', 'parseAsync of a schema with z.date is unsupported'],
    ['await null; return !Number.isNaN(+x.at);', 'x.at can be something other than a Date', 'x: z.infer<typeof S>'],
  ] as const) {
    const { verified, messages } = await check(text(body, param));
    expect(verified, body).toEqual([]);
    expect(messages, body).toContainEqual(expect.stringContaining(message));
  }
  const right = 'const n = S.parse(x).n; const t = +S.parse(x).at; await null; return n >= 0 && !Number.isNaN(t);';
  expect(await check(text(right))).toMatchObject({ verified: ['f'], messages: [] });
  // Node: Zod 4 gives the Date of the input, which other code changes during the wait. Zod 3 gives a copy.
  const S = zod4.object({ at: zod4.date() });
  const at = new Date(0);
  const parsing = S.parseAsync({ at });
  at.setTime(NaN);
  expect(+(await parsing).at).toBeNaN();
  expect(zod3.date().parse(at.setTime(0) === 0 && at)).not.toBe(at);
});

// Such a parse gives the Date itself, which other code can change during the wait.
test.each([
  ['z.date()', 'const d = S.parse(x);', '!Number.isNaN(+d)'],
  ['z.date()', 'const d: Date = S.parse(x);', '!Number.isNaN(+d)'],
  ['z.union([z.date(), z.number().min(1)])', 'const d = S.parse(x);', "typeof d === 'number' || !Number.isNaN(+d)"],
  ['z.date().nullable()', 'const d = S.parse(x);', 'd === null || !Number.isNaN(+d)'],
])('an async function reads a Date from %s only before an await', async (schema, read, holds) => {
  const text = (body: string) => `import { z } from 'zod';
export const S = ${schema};
/** @ensures result */
export async function f(x: unknown): Promise<boolean> { ${body} }`;
  const cases = [
    [`${read} await null; return ${holds};`, `await null; ${read} return ${holds};`],
    [
      `${read} for (let i = 0; i < 2; i++) { if (!(${holds})) return false; await null; } return true;`,
      `for (let i = 0; i < 2; i++) { await null; ${read} if (!(${holds})) return false; } return true;`,
    ],
  ];
  for (const [wrong, right] of cases) {
    const { verified, messages } = await check(text(wrong!));
    expect(verified, wrong).toEqual([]);
    expect(messages.join('\n'), wrong).toContain('so d is unsupported here');
    expect(await check(text(right!)), right).toMatchObject({ verified: ['f'], messages: [] });
  }
  // Node, with Zod 4: the wrong function gives false.
  const S = new Function('z', `return ${schema}`)(zod4) as { parse: (x: unknown) => Date };
  const f = async (x: unknown) => {
    const d = S.parse(x);
    await Promise.resolve();
    return !Number.isNaN(+d);
  };
  const at = new Date(5);
  const result = f(at);
  at.setTime(NaN);
  expect(await result).toBe(false);
});

test('a checked export tests a Date in the type of a schema', async () => {
  const file = fixture(`import { z } from 'zod';
const S = z.object({ at: z.date(), end: z.date().nullable() });
/** @ensures !Number.isNaN(result) */
export function f(o: z.infer<typeof S>): number { return o.at.getTime(); }`);
  const { diagnostics, outputs } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const name = join(dir, 'dates.mjs');
  writeFileSync(name, outputs!.find((one) => one.javascript)!.javascript!);
  const { f } = (await import(name)) as { f: (o: unknown) => number };
  expect(f({ at: new Date(5), end: null })).toBe(5);
  for (const at of [new Date(NaN), 5, '2020-01-01', null, undefined, {}]) expect(() => f({ at, end: null })).toThrow();
  expect(() => f({ at: new Date(5), end: new Date(NaN) })).toThrow();
});

test('an array of scalars from a parse can be one of two values', async () => {
  const text = (value: string, least: number, result = 'l.length < 1 || l[0]! >= ' + least) => `import { z } from 'zod';
const L = z.array(z.number().min(1));
const M = z.array(z.number().min(2));
const N = z.array(z.number().min(1)).nullable();
/** @ensures result */
export function f(c: boolean, x: unknown, y: unknown): boolean { const l = ${value}; return ${result}; }`;
  for (const [value, least] of [
    ['c ? L.parse(x) : L.parse(y)', 1],
    ['c ? M.parse(x) : L.parse(y)', 1],
    ['c ? L.parse(x) : [1]', 1],
    ['L.parse(x).slice(1)', 1],
    ['L.parse(x).filter((v) => v >= 3)', 3],
  ] as const) {
    expect(await check(text(value, least)), value).toMatchObject({ verified: ['f'], messages: [] });
    const wrong = await check(text(value, least + 1));
    expect(wrong.verified, value).toEqual([]);
    expect(wrong.messages, value).toContainEqual(expect.stringContaining('Postcondition failed'));
  }
  // An array that can be null needs a name first.
  for (const value of ['N.parse(x) ?? [1]', 'N.parse(x)!.slice(1)']) {
    const { verified, messages } = await check(text(value, 1));
    expect(verified, value).toEqual([]);
    expect(messages, value).toContainEqual(expect.stringContaining('Store the result of a parse in a const'));
  }
  const { verified, messages } = await check(text('1', 1, 'N.parse(x)!.length >= 0'));
  expect(verified).toEqual([]);
  expect(messages).toContainEqual(expect.stringContaining('Store the result of a parse in a const'));
});

test('a condition between fields holds after a parse, and a caller and a result have to prove it', async () => {
  fixture(
    `import { z } from 'zod';
const MOST = 9;
export const Range = z.object({ min: z.number(), max: z.number() }).refine((o) => o.min <= o.max && o.max <= MOST);`,
    'range.ts',
  );
  const { verified, messages } = await check(`import { z } from 'zod';
import { Range } from './range.js';
type R = z.infer<typeof Range>;
/** @ensures result === true */
export function parsed(input: unknown): boolean { const o = Range.parse(input); return o.min <= o.max; }
/** @ensures result === true */
export function safe(input: unknown): boolean { const o = Range.safeParse(input); return !o.success || o.data.min <= 9; }
/** @ensures result === true */
export function taken(o: R, one: R | null): boolean { return o.min <= o.max && (!one || one.max <= 9); }
/** @ensures result === true */
export function each(all: readonly R[]): boolean { return all.every(({ min, max }) => min <= max); }
/** @ensures result === true */
export async function later(input: unknown): Promise<boolean> { const o = await Range.parseAsync(input); return o.min <= o.max; }
export function made(): R { return { min: 1, max: 2 }; }
export function calls(): boolean { return taken({ min: 1, max: 1 }, null); }
export function wrongMade(): R { return { min: 3, max: 2 }; }
export function wrongCall(): boolean { return taken({ min: 2, max: 1 }, null); }
/** A name in the function is not the one in the schema.
 * @ensures result === true */
export function hidden(o: R, MOST: number): boolean { return o.max <= MOST; }`);
  expect(verified.toSorted()).toEqual(['calls', 'each', 'later', 'made', 'parsed', 'safe', 'taken']);
  expect(messages.toSorted()).toEqual([
    'Postcondition failed',
    'Precondition failed calling taken',
    'The result does not meet a rule of its schema',
  ]);
});

test('a checked export tests a condition of a schema in another file', async () => {
  fixture(
    `import { z } from 'zod';
const MOST = 9;
export const Few = z.object({ min: z.number(), max: z.number() }).refine((o) => o.min <= o.max && o.max <= MOST);`,
    'few.ts',
  );
  const file = fixture(`import { z } from 'zod';
import { Few } from './few.js';
/** @ensures result <= 9 */
export function f(o: z.infer<typeof Few>, MOST: number): number { return MOST > 0 ? o.min : o.max; }`);
  const { diagnostics, outputs } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const code = outputs!.find((one) => one.source === file)!.javascript!;
  const name = join(dir, 'few-user.mjs');
  writeFileSync(name, code.replace(/^import .*few.*$/m, ''));
  const { f } = (await import(name)) as { f: (o: unknown, most: number) => number };
  expect(f({ min: 1, max: 9 }, 0)).toBe(9);
  expect(() => f({ min: 2, max: 1 }, 0)).toThrow('precondition failed');
  expect(() => f({ min: 1, max: 10 }, 99)).toThrow('precondition failed');
});

test('return a parsed object with an array that can be null', async () => {
  const { verified, messages } = await check(`import { z } from 'zod';
const S = z.object({ items: z.array(z.number().min(1)).nullable() });
interface Box { readonly items: readonly number[] | null }
/** @ensures result.items === null || result.items.every(x => x >= 1) */
export function good(x: unknown): Box { const o = S.parse(x); return o; }
/** @ensures result.items !== null */
export function bad(x: unknown): Box { const o = S.parse(x); return o; }
/** @ensures result.items === null || result.items.every(x => x > 1) */
export function tooLarge(x: unknown): Box { const o = S.parse(x); return o; }`);
  expect(messages).toEqual(['Postcondition failed', 'Postcondition failed']);
  expect(verified).toEqual(['good']);
});

test('transparent wrappers around a parse preserve only the schema facts', async () => {
  const expressions = [
    '(Order.parse(input))',
    'Order.parse(input)!',
    'Order.parse(input) as Order',
    'Order.parse(input) satisfies Order',
  ];
  const result = await check(
    order +
      expressions
        .map(
          (e, i) => `
 /** @ensures result >= 1 */
 export function good${i}(input: unknown): number { const o = ${e}; return o.quantity; }
 /** @ensures result >= 2 */
 export function bad${i}(input: unknown): number { const o = ${e}; return o.quantity; }`,
        )
        .join('\n'),
  );
  expect(result.messages).toEqual(expressions.map(() => 'Postcondition failed'));
  expect(result.verified.toSorted()).toEqual(expressions.map((_, i) => 'good' + i));
  const narrow = await check(
    order +
      `
 export function f(input: unknown): number { const o = Order.parse(input) as Order & { quantity: 42 }; return o.quantity; }`,
  );
  expect(narrow.messages.join(' ')).toContain('cannot narrow a parse result');
});

test('a conditional parse of nullable arrays needs a separate name in each branch', async () => {
  const source = (body: string) => `import { z } from 'zod';
const S = z.object({ x: z.number() });
const A = z.array(S).nullable();
const B = z.array(S).nullable();
/** @ensures true */
export function f(c: boolean, x: unknown): boolean { ${body} }`;
  const { messages } = await check(source('const l = c ? (A.parse(x)) : B.parse(x); return l !== null;'));
  expect(messages).toEqual([
    'Store each parse result in a const inside its own branch before using the nullable array',
  ]);
  const good = await check(
    source('if (c) { const a = A.parse(x); return a !== null; } const b = B.parse(x); return b !== null;'),
  );
  expect(good.verified).toEqual(['f']);
});

test('a nonempty array of nullable records keeps field rules on present elements', async () => {
  const rule = 'z.array(z.object({ id: z.string().min(2) }).nullable()).min(1)';
  for (const z of Object.values(libraries)) {
    const inputs = [[null], [{ id: 'ok' }], [{ id: 'x' }], [{}], []];
    expect(
      outputs(
        z,
        rule,
        inputs.map((x) => ({ x })),
      ),
    ).toEqual([[null], [{ id: 'ok' }]]);
  }
  const { verified, messages } = await check(`import { z } from 'zod';
const Records = ${rule};
const Holder = z.object({ items: Records });
/** @ensures result */
export function guarded(x: unknown): boolean {
  const xs = Records.parse(x);
  return xs[0] === null || xs[0].id.length >= 2;
}
/** @ensures result */
export function field(x: unknown): boolean {
  const r = Holder.safeParse(x);
  if (!r.success) return true;
  return r.data.items[0] === null || r.data.items[0].id.length >= 2;
}
/** @ensures result */
export function wrong(x: unknown): boolean {
  const xs = Records.parse(x);
  return xs[0] !== null;
}`);
  expect(verified.toSorted(), messages.join('\n')).toEqual(['field', 'guarded']);
  expect(messages).toEqual(['Postcondition failed']);
});

const holder = `import { z } from 'zod';
const Holder = z.object({
  items: z.array(z.object({ id: z.string().min(2) }).nullable()).min(1),
  ns: z.array(z.number().min(1)).min(1),
  maybe: z.array(z.number().min(1)).nullable(),
});
const List = z.array(z.number().min(1)).min(1);`;

test('an array in the data of safeParse is read directly where success is proved', async () => {
  const forms = {
    early: 'if (!r.success) return true; return r.data.items[0] === null || r.data.items[0].id.length >= 2;',
    local:
      'if (!r.success) return true; const data = r.data; return data.items[0] === null || data.items[0].id.length >= 2;',
    short: 'return !r.success || r.data.items[0] === null || r.data.items[0].id.length >= 2;',
    chosen: 'return r.success ? r.data.items.length >= 1 : true;',
    both: 'if (!r.success) return true; const { items } = r.data; return items.length === r.data.items.length;',
    every: 'return !r.success || r.data.items.every((i) => i === null || i.id.length >= 2);',
    nullable: 'return !r.success || r.data.maybe === null || r.data.maybe.every((n) => n >= 1);',
  };
  const wrong = {
    notNull: 'return !r.success || r.data.items[0] !== null;',
    notNullEarly: 'if (!r.success) return true; return r.data.items[0] !== null;',
    longer: 'return !r.success || r.data.items.length >= 2;',
    longerId: 'return !r.success || r.data.items[0] === null || r.data.items[0].id.length >= 3;',
    larger: 'return !r.success || r.data.ns.every((n) => n > 1);',
  };
  const { verified, diagnostics } = await check(
    [
      holder,
      ...Object.entries({ ...forms, ...wrong }).map(
        ([name, body]) => `/** @ensures result */
export function ${name}(x: unknown): boolean { const r = Holder.safeParse(x); ${body} }`,
      ),
    ].join('\n'),
  );
  expect(verified.toSorted(), JSON.stringify(diagnostics)).toEqual(Object.keys(forms).toSorted());
  expect(diagnostics.map((d) => d.message)).toEqual(Object.keys(wrong).map(() => 'Postcondition failed'));

  const loops = await check(`${holder}
/** @ensures result >= 1 */
export function index(x: unknown): number { const r = Holder.safeParse(x); if (!r.success) return 1; let n = 1; for (let i = 0; i < r.data.ns.length; i++) { n = r.data.ns[i]!; } return n; }
/** @ensures result >= 1 */
export function inside(x: unknown): number { const r = Holder.safeParse(x); let n = 1; for (let i = 0; i < 3; i++) { if (r.success) n = r.data.ns[0]!; } return n; }
/** @ensures result >= 2 */
export function wrongIndex(x: unknown): number { const r = Holder.safeParse(x); if (!r.success) return 2; let n = 2; for (let i = 0; i < r.data.ns.length; i++) { n = r.data.ns[i]!; } return n; }`);
  expect(loops.verified, loops.messages.join('\n')).toEqual(['index', 'inside']);
  expect(loops.messages).toEqual([expect.stringMatching(/^Postcondition failed/)]);

  const Holder = zod4.object({ items: zod4.array(zod4.object({ id: zod4.string().min(2) }).nullable()).min(1) });
  const field = (x: unknown, last: (first: { id: string } | null) => boolean) => {
    const r = Holder.safeParse(x);
    return !r.success || last(r.data.items[0]!);
  };
  for (const items of [[], [null], [{ id: 'ok' }], [{ id: 'x' }]])
    expect(field({ items }, (first) => first === null || first.id.length >= 2)).toBe(true);
  // The claims that must fail, for an input that the schema accepts.
  expect(field({ items: [null] }, (first) => first !== null)).toBe(false);
  expect(field({ items: [{ id: 'ok' }] }, (first) => first!.id.length >= 3)).toBe(false);
});

test('an array in the data of safeParse needs a check of success of the same result', async () => {
  const cases: [body: string, field: string, tag?: string][] = [
    ['return r.data!.ns.length;', 'r.data.ns'],
    ['return r.data!.items[0] === null ? 1 : 0;', 'r.data.items'],
    ['return r.data!.maybe === null ? 1 : 0;', 'r.data.maybe'],
    ['return r.data!.maybe ? 1 : 0;', 'r.data.maybe'],
    ['let t = 0; for (const n of r.data!.ns) { t = n; } return t;', 'r.data.ns'],
    ['let t = 0; for (let i = 0; i < r.data!.ns.length; i++) { t = i; } return t;', 'r.data.ns'],
    ['const c = r.data!.ns.slice(1); return c.length;', 'r.data.ns'],
    ['return r.data!.ns.length > 0 && r.success ? 1 : 0;', 'r.data.ns'],
    ['const g = (): number => r.data!.ns.length; return r.success ? 1 : g();', 'r.data.ns'],
    ['const s = Holder.safeParse(1); return r.success ? s.data!.ns.length : 0;', 's.data.ns', 's.success'],
    ['const { data } = Holder.safeParse(x); return data!.ns.length;', 'data.ns', 'success'],
    ['const { data } = List.safeParse(x); return data!.length;', 'data', 'success'],
  ];
  const { verified, diagnostics } = await check(
    [
      holder,
      ...cases.map(
        ([body], i) => `export function f${i}(x: unknown): number { const r = Holder.safeParse(x); ${body} }`,
      ),
    ].join('\n'),
  );
  expect(verified).toEqual([]);
  expect(diagnostics.toSorted((a, b) => a.line - b.line).map((d) => d.message)).toEqual(
    cases.map(([, field, tag = 'r.success']) => `${field} can be read only if ${tag} is true`),
  );
});

test.each([
  'export type Model = { name: string };',
  "import { z } from 'zod'; export const Schema = z.object({ name: z.string() }); export type Model = z.infer<typeof Schema>;",
])('a class method returns a fresh object with the imported shape %s', async (model) => {
  fixture(model, 'schema-model.ts');
  const source = `import type { Model } from './schema-model.js';
    export class Factory {
      /** @ensures result.name === name */
      make(name: string): Model { return { name }; }
    }`;
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace('===', '!=='))).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
});
