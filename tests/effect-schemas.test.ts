import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Either, Schema } from 'effect';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithAssumptions, type Options } from '../packages/core/src/verify.js';
import { differences, forms, outputs, rules, type Library } from './effect-rules.js';
import { holds, type Value } from './zod-rules.js';

// Effect schemas as contracts (#910). The fixtures stand in the repository, where `effect` resolves to Effect 3.
const dir = resolve(mkdtempSync('effect-schemas-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function fixture(text: string, name = `case${count++}.ts`) {
  const file = join(dir, name);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
  return file;
}
async function check(text: string, options: Options = {}, name?: string) {
  const { verified, diagnostics } = await verify([fixture(text, name)], options);
  return { verified: verified.toSorted(), diagnostics, messages: diagnostics.map((d) => d.message) };
}
const library = Schema as unknown as Library;
const start = `import { Schema } from 'effect';\n`;

test('every value that Effect gives has the facts of its rule', () => {
  expect(differences(library)).toEqual([]);
  for (const { rule } of [...rules, ...forms]) expect(outputs(library, rule), rule).toBeDefined();
}, 60_000);

test('each rule gives its fact and no more', async () => {
  const text = rules
    .map(
      ({ rule, type, fact, more }, i) => `
const S${i} = Schema.Struct({ x: ${rule} });
/** @ensures ${fact.replaceAll('$', 'result')} */
export function fact${i}(o: typeof S${i}.Type): ${type} { return o.x; }
/** @ensures ${more.replaceAll('$', 'result')} */
export function more${i}(o: Schema.Schema.Type<typeof S${i}>): ${type} { return o.x; }`,
    )
    .join('\n');
  const { verified, diagnostics } = await check(start + text);
  expect(verified).toEqual(rules.map((_, i) => `fact${i}`).toSorted());
  expect(diagnostics).toHaveLength(rules.length);
  const lines = text.split('\n');
  for (const [i, { rule, type, fact, more }] of rules.entries()) {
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
    // The model allows the value, it breaks the larger claim, and Effect accepts it too.
    expect([holds(fact, value), holds(more, value)], `${rule} with ${shown}`).toEqual([true, false]);
    expect(outputs(library, rule, [{ x: value }]), `${rule} accepts ${shown}`).toContainEqual(value);
  }
}, 240_000);

test('each other form gives its fact and no more', async () => {
  const text = forms
    .map(
      ({ rule, fact, more }, i) => `
const S${i} = Schema.Struct({ x: ${rule} });
/** @ensures result === true */
export function fact${i}(o: typeof S${i}.Type): boolean { return ${fact.replaceAll('$', 'o.x')}; }
/** @ensures result === true */
export function given${i}(input: unknown): boolean { const o = Schema.decodeUnknownSync(S${i})(input); return ${fact.replaceAll('$', 'o.x')}; }
/** @ensures result === true */
export function more${i}(o: typeof S${i}.Type): boolean { return ${more.replaceAll('$', 'o.x')}; }`,
    )
    .join('\n');
  const { verified, diagnostics } = await check(start + text);
  const lines = text.split('\n');
  const messages = diagnostics.map(
    (d) =>
      `${lines
        .slice(d.line - 2)
        .find((line) => line.startsWith('export'))
        ?.replace(/\(.*/, '')}: ${d.message}`,
  );
  expect(messages.toSorted()).toEqual(forms.map((_, i) => `export function more${i}: Postcondition failed`).toSorted());
  expect(verified).toEqual(forms.flatMap((_, i) => [`fact${i}`, `given${i}`]).toSorted());
  // Effect gives a value that breaks the larger claim, so that claim would be wrong.
  for (const { rule, more } of forms)
    expect(
      outputs(library, rule)!.some((x) => !holds(more, x)),
      `${rule} without ${more}`,
    ).toBe(true);
}, 240_000);

const order = `${start}const Order = Schema.Struct({
  total: Schema.Number.pipe(Schema.positive()),
  quantity: Schema.Number.pipe(Schema.int(), Schema.greaterThanOrEqualTo(1)),
});
type Order = typeof Order.Type;
`;

test('a caller and a result have to prove the rules of a schema', async () => {
  const { verified, messages } = await check(`${order}
/** @ensures result >= 1 */
export function quantity(order: Order): number { return order.quantity; }
/** @ensures result >= 1 */
export function passes(): number { return quantity({ total: 0.5, quantity: 2 }); }
/** @ensures result >= 1 */
export function decoded(input: unknown): number { return quantity(Schema.decodeUnknownSync(Order)(input)); }
export function made(): Order { return { total: 1, quantity: 1 }; }
export function zero(): number { return quantity({ total: 0.5, quantity: 0 }); }
export function half(): number { return quantity({ total: 0.5, quantity: 1.5 }); }
export function unproved(order: { total: number; quantity: number }): number { return quantity(order); }
export function wrong(): Order { return { total: 0, quantity: 1 }; }`);
  expect(verified).toEqual(['decoded', 'made', 'passes', 'quantity']);
  expect(messages.toSorted()).toEqual([
    ...Array(3).fill('Precondition failed calling quantity'),
    'The result does not meet a rule of its schema',
  ]);
});

test('a decoder can throw, and each call gives values of its own', async () => {
  const { verified, messages } = await check(`${order}
/** @ensures result === 1 || result === 2 */
export function caught(input: unknown): number {
  let step = 0;
  try { step = 1; const order = Schema.decodeUnknownSync(Order)(input); step = 2; } catch { return step; }
  return step;
}
/** @ensures result === 2 */
export function never(input: unknown): number {
  let step = 0;
  try { step = 1; const order = Schema.decodeUnknownSync(Order)(input); step = 2; } catch { return step; }
  return step;
}
/** @ensures result === 0 */
export function twice(input: unknown): number {
  return Schema.decodeUnknownSync(Order)(input).total > Schema.decodeUnknownSync(Order)(input).total ? 1 : 0;
}
/** @ensures result >= 1 */
export async function later(input: unknown): Promise<number> {
  const order = Schema.decodeUnknownSync(Order)(input);
  await null;
  return order.quantity;
}`);
  expect(verified).toEqual(['caught', 'later']);
  expect(messages).toHaveLength(2);
  for (const message of messages) expect(message).toMatch(/Postcondition failed$/);
});

test('each way to import the module reads the schema', async () => {
  const text = (imports: string, name: (own: string) => string, type: string) => `${imports}
const S = ${name('Struct')}({ n: ${name('Number')}.pipe(${name('greaterThan')}(1)) });
/** @ensures result > 1 */
export function f(x: unknown): number { return ${name('decodeUnknownSync')}(S)(x).n; }
/** @ensures result > 1 */
export function g(x: ${type}<typeof S>): number { return x.n; }`;
  for (const one of [
    text(`import * as Q from 'effect/Schema';`, (own) => `Q.${own}`, 'Q.Schema.Type'),
    text(`import { Schema as Q } from 'effect';`, (own) => `Q.${own}`, 'Q.Schema.Type'),
    text(
      `import { Struct, Number, greaterThan, decodeUnknownSync, type Schema } from 'effect/Schema';`,
      (own) => own,
      'Schema.Type',
    ),
  ])
    expect(await check(one), one).toMatchObject({ verified: ['f', 'g'], messages: [] });
  // An object of the project with the same names is no schema.
  const own =
    await check(`const Schema = { decodeUnknownSync: (s: object) => (x: unknown): { n: number } => ({ n: 0 }) };
const S = {};
/** @ensures result >= 1 */
export function f(x: unknown): number { return Schema.decodeUnknownSync(S)(x).n; }`);
  expect(own.verified).toEqual([]);
});

test('a field that can be missing says the same with and without exactOptionalPropertyTypes', async () => {
  for (const exactOptionalPropertyTypes of [true, false]) {
    const folder = `exact${exactOptionalPropertyTypes}`;
    fixture(
      JSON.stringify({ compilerOptions: { strict: true, exactOptionalPropertyTypes } }),
      `${folder}/tsconfig.json`,
    );
    const text = `${start}const S = Schema.Struct({
  n: Schema.optional(Schema.Number.pipe(Schema.greaterThan(1))),
  o: Schema.optional(Schema.Struct({ l: Schema.optional(Schema.Array(Schema.Number.pipe(Schema.int()))) })),
});
/** @ensures result > 1 */
export function n(x: unknown): number { return Schema.decodeUnknownSync(S)(x).n ?? 2; }
/** @ensures result > 1 */
export function given(s: typeof S.Type): number { return s.n === undefined ? 2 : s.n; }
export function calls(): number { return given({}) + given({ n: undefined }) + given({ n: 2 }); }
/** @ensures result === 1 */
export function wrong(s: typeof S.Type): number { return s.n === undefined ? 0 : 1; }`;
    const { verified, messages } = await check(text, {}, `${folder}/use.ts`);
    expect(messages, folder).toEqual(['Postcondition failed']);
    expect(verified, folder).toEqual(['calls', 'given', 'n']);
  }
  const S = Schema.Struct({ n: Schema.optional(Schema.Number) });
  expect(Schema.decodeUnknownSync(S)({})).toEqual({});
  expect(Schema.decodeUnknownSync(S)({ n: undefined })).toStrictEqual({ n: undefined });
});

const annotation = 'An annotation of a schema is read only as an object with title, description, identifier or message';
const written = 'A rule in .pipe is read only where it is written there';
const above = 'Schema.Number.pipe(Schema.greaterThan(1))';

test.each([
  [`${above}.annotations({ decodingFallback: () => Either.right(-5) })`, annotation],
  ['Schema.Number.pipe(Schema.greaterThan(1, { decodingFallback: () => Either.right(-5) }))', annotation],
  ['Schema.Number.pipe(Schema.greaterThan(1, notes))', annotation],
  ["Schema.Number.pipe(Schema.greaterThan(1, { title: 'a', ...notes }))", annotation],
  ['Schema.Number.pipe((own) => own.pipe(Schema.greaterThan(1)))', written],
  ["Schema.Number.pipe(Schema.brand('B'))", 'Schema.brand is unsupported in a schema'],
  ['Schema.Number.pipe(Schema.clamp(2, 3))', 'Schema.clamp is unsupported in a schema'],
  ['Schema.Number.pipe(Schema.filter((n) => n > 1, notes))', annotation],
  [`${above}.pipe(Schema.optional)`, written],
  [
    `Schema.transform(Schema.Number, ${above}, { strict: true, decode: (n) => n, encode: (n) => n })`,
    'Schema.transform is unsupported in a schema',
  ],
  ['Schema.NumberFromString', 'Schema.NumberFromString is unsupported in a schema'],
  [`Schema.optionalWith(${above}, { default: () => 0 })`, 'Schema.optionalWith is unsupported in a schema'],
  ['Schema.Literal(0)', 'Schema.Literal of 0 also accepts -0'],
  [`Schema.Union(${above}, Schema.Struct({ a: Schema.Number }))`, 'union'],
  [`Schema.suspend(() => ${above})`, 'Schema.suspend is unsupported in a schema'],
])('%s has a message and gives no fact', async (rule, message) => {
  const { verified, messages } = await check(`import { Either, Schema } from 'effect';
const notes = { decodingFallback: () => Either.right(-5) };
const S = Schema.Struct({ x: ${rule}, y: ${above} });
/** @ensures result > 1 */
export function wrong(s: typeof S.Type): number { return s.x as number; }
/** @ensures result > 1 */
export function parsed(input: unknown): number { return Schema.decodeUnknownSync(S)(input).x as number; }
/** @ensures result > 1 */
export function other(s: typeof S.Type): number { return s.y; }`);
  expect(verified).toEqual(['other']);
  expect(messages.join('\n')).toContain(message);
});

test('a mutation in an array filter has a message and gives no fact', async () => {
  const { verified, messages } = await check(`${start}
const S = Schema.Struct({
  x: Schema.Array(${above}).pipe(Schema.filter((l) => (l as number[]).push(0) > 0)),
  y: ${above},
});
/** @ensures result > 1 */
export function wrong(s: typeof S.Type): number { return s.x.length > 0 ? s.x[0]! : 2; }
/** @ensures result > 1 */
export function parsed(input: unknown): number {
  const { x } = Schema.decodeUnknownSync(S)(input);
  return x.length > 0 ? x[0]! : 2;
}
/** @ensures result > 1 */
export function other(s: typeof S.Type): number { return s.y; }`);
  expect(verified).toEqual(['other']);
  expect(messages.join('\n')).toContain('Schema.filter after a Struct is read only');
});

// A filter accepts true and undefined, and rejects each text. It gets the object itself.
test.each([
  '(o) => (o.a > 1 ? undefined : false)',
  "(o) => (o.a > 1 ? 'not this' : true)",
  '(o) => { (o as { a: number }).a = 0; return true; }',
  '(o) => o.a > 1, notes',
])('a filter %s has a message and gives no fact', async (test) => {
  const { verified, messages } = await check(`import { Either, Schema } from 'effect';
const notes = { decodingFallback: () => Either.right({ a: -5 }) };
const T = Schema.Struct({ a: Schema.Number }).pipe(Schema.filter(${test}));
/** @ensures result > 1 */
export function f(o: typeof T.Type): number { return o.a; }`);
  expect(verified).toEqual([]);
  expect(messages.join()).toMatch(/Schema\.filter after a Struct is read only|An annotation of a schema is read only/);
});

test('Node shows why these parts would give false facts', () => {
  const Least = Schema.Number.pipe(Schema.greaterThan(1, { decodingFallback: () => Either.right(-5) }));
  expect(Schema.decodeUnknownSync(Least)(0)).toBe(-5);
  expect(Schema.decodeUnknownSync(Schema.Literal(0))(-0)).toBe(-0);
  expect(Schema.decodeUnknownSync(Schema.Number)(NaN)).toBeNaN();
  const texts = Schema.Struct({ a: Schema.Number }).pipe(Schema.filter((o) => (o.a > 1 ? 'not this' : undefined)));
  expect(Schema.decodeUnknownSync(texts)({ a: 0 })).toEqual({ a: 0 });
});

test.each([
  ['Schema.decodeUnknownEither(Order)(input)', 'Schema.decodeUnknownEither is unsupported'],
  ['Schema.decodeUnknownOption(Order)(input)', 'Schema.decodeUnknownOption is unsupported'],
  ['Schema.decodeUnknown(Order)(input)', 'Schema.decodeUnknown is unsupported'],
  ['Schema.is(Order)(input)', 'Schema.is is unsupported'],
  ['Schema.decodeUnknownSync(Order)', 'Call the decoder where it is made'],
  ['Schema.decodeUnknownSync(Order, { exact: false })(input)', 'without options'],
  ["Schema.decodeUnknownSync(Order)(input, { errors: 'all' })", ''],
  ['Schema.decodeUnknownSync(Schema.Struct({ quantity: Schema.Number }))(input)', 'that a top-level const names'],
])('%s has a message', async (use, message) => {
  const { verified, messages } = await check(`${order}
/** @ensures result === 1 */
export function f(input: unknown): number { const own = ${use}; return 1; }`);
  expect(verified).toEqual([]);
  expect(messages.join('\n')).toContain(message);
  expect(messages).not.toEqual([]);
});

test('another type of the package has a message', async () => {
  const { verified, messages } = await check(`${order}
/** @ensures result >= 1 */
export function a(order: typeof Order.Encoded): number { return order.quantity; }
/** @ensures result >= 1 */
export function b(order: Schema.Schema.Encoded<typeof Order>): number { return order.quantity; }`);
  expect(verified).toEqual([]);
  const rest = 'of the package effect is unsupported as a type. Use typeof S.Type or Schema.Schema.Type<typeof S>';
  expect(messages).toEqual([
    expect.stringContaining(`typeof Order.Encoded ${rest}`),
    expect.stringContaining(`Schema.Schema.Encoded<typeof Order> ${rest}`),
  ]);
});

test('a decoder needs the approval of effect, and the assumptions name it', async () => {
  const text = `${order}
/** @ensures result >= 1 */
export function parsed(input: unknown): number { return Schema.decodeUnknownSync(Order)(input).quantity; }
/** @ensures result >= 1 */
export function taken(order: Order): number { return order.quantity; }`;
  const without = await check(text, { approvedContracts: ['es', 'zod'] });
  expect(without.verified).toEqual(['taken']);
  expect(without.messages).toEqual([
    expect.stringMatching(/decodeUnknownSync: the contracts of effect are not approved$/),
  ]);
  expect((await check(text, { approvedContracts: ['es', 'effect'] })).messages).toEqual([]);
  const { assumptions } = await verifyWithAssumptions([fixture(text)]);
  const trusted = (name: string) => assumptions.find((a) => a.name === name)!.trusted.filter((one) => one.package);
  expect(trusted('parsed')).toMatchObject([
    {
      name: expect.stringMatching(/^Schema\.decodeUnknownSync\(Order\) \(case\d+\.ts\)$/),
      package: expect.stringMatching(/^effect@3\.\d+\.\d+$/),
      declaration: expect.stringContaining('Schema.greaterThanOrEqualTo(1)'),
    },
  ]);
  expect(trusted('taken')).toEqual([]);
});

test('only a compared version of the package effect is read', async () => {
  const declarations = `export interface Schema<A> { readonly Type: A; pipe(rule: Rule): Schema<A> }
export interface Rule { rule: true }
export declare namespace Schema { type Type<S extends { Type: any }> = S['Type'] }
declare const Number$: Schema<number>;
export { Number$ as Number };
export declare function greaterThan(n: number): Rule;
export declare function Struct<F extends Record<string, Schema<any>>>(f: F): Schema<{ readonly [K in keyof F]: F[K]['Type'] }>;
export declare function decodeUnknownSync<A>(s: Schema<A>): (u: unknown) => A;`;
  const installed = async (own: string, name: string, version: string) => {
    const folder = `${own.replace('/', '-')}-${name.replace('/', '-')}-${version}`;
    fixture(JSON.stringify({ name, version, types: 'Schema.d.ts' }), `${folder}/node_modules/${own}/package.json`);
    fixture(declarations, `${folder}/node_modules/${own}/Schema.d.ts`);
    const text = `import * as Schema from '${own}';
const S = Schema.Struct({ n: Schema.Number.pipe(Schema.greaterThan(1)) });
/** @ensures result > 1 */
export function parsed(input: unknown): number { return Schema.decodeUnknownSync(S)(input).n; }
/** @ensures result > 1 */
export function taken(v: typeof S.Type): number { return v.n; }`;
    const { verified, messages } = await check(text, {}, `${folder}/use.ts`);
    return { verified, message: messages[0] };
  };
  const rejected = (message: string) => ({ verified: [], message });
  for (const version of ['3.9.2', '3.23.0', '4.0.0', '4.2.2', '3.22.6-canary.1'])
    expect(await installed('effect', 'effect', version), version).toEqual(
      rejected(`The rules of effect@${version} are untested. Only schemas of Effect 3.10 to 3.22 are read`),
    );
  expect(await installed('effect', 'other', '3.22.6')).toEqual(
    rejected('Expected the package effect. The installed package is other@3.22.6'),
  );
  for (const version of ['3.10.0', '3.22.6', '3.22.99'])
    expect(await installed('effect', 'effect', version), version).toEqual({ verified: ['parsed', 'taken'] });
  const old = await installed('@effect/schema', '@effect/schema', '0.75.5');
  expect(old.verified).toEqual([]);
});

test('a top-level decoder constant keeps the schema and the possibility of throwing', async () => {
  const source = `${order}
const decode = Schema.decodeUnknownSync(Order);
 /** @ensures result >= 1 */
 export function quantity(x: unknown): number { return decode(x).quantity; }
 /** @ensures result > 1 */
 export function wrong(x: unknown): number { const o = decode(x); return o.quantity; }`;
  const result = await check(source);
  expect(result.messages).toEqual(['Postcondition failed']);
  expect(result.verified).toEqual(['quantity']);
  const denied = await check(source, { approvedContracts: ['es'] });
  expect(denied.messages.join(' ')).toContain('contracts of effect are not approved');
  const report = await verify([fixture(source)]);
  expect(report.mayThrow).toContain('quantity');
  expect((await check(source.replace('const decode', 'let decode'))).verified).toEqual([]);
  expect((await check(source.replace('Sync(Order)', 'Sync(Order, { exact: false })'))).verified).toEqual([]);
});

test('decode a nonempty array of nullable structs', async () => {
  const rule =
    'Schema.Array(Schema.NullOr(Schema.Struct({ id: Schema.String.pipe(Schema.minLength(2)) }))).pipe(Schema.minItems(1))';
  const inputs = [[null], [{ id: 'ok' }], [{ id: 'x' }], [{}], []];
  expect(
    outputs(
      library,
      rule,
      inputs.map((x) => ({ x })),
    ),
  ).toEqual([[null], [{ id: 'ok' }]]);
  const { verified, messages } = await check(
    start +
      `
const Records = ${rule};
/** @ensures result */
export function guarded(x: unknown): boolean {
  const xs = Schema.decodeUnknownSync(Records)(x);
  return xs[0] === null || xs[0].id.length >= 2;
}
/** @ensures result */
export function wrong(x: unknown): boolean {
  const xs = Schema.decodeUnknownSync(Records)(x);
  return xs[0] !== null;
}`,
  );
  expect(verified).toEqual(['guarded']);
  expect(messages).toEqual(['Postcondition failed']);
});

test('a closed Effect 4 parameter uses its TypeScript fields but no decoder or filter facts', async () => {
  const folder = 'effect-input';
  fixture(
    JSON.stringify({ name: 'effect', version: '4.2.2', types: 'Schema.d.ts' }),
    folder + '/node_modules/effect/package.json',
  );
  fixture(
    `export interface Schema<A> { readonly Type: A }
export declare const Int: Schema<number>, Text: Schema<string>, Flag: Schema<boolean>, Mystery: Schema<any>;
export declare function Struct<F extends Record<string, Schema<any>>>(f: F): Schema<{ readonly [K in keyof F]: F[K]['Type'] }>;
export declare function decodeUnknownSync<A>(s: Schema<A>): (u: unknown) => A;`,
    folder + '/node_modules/effect/Schema.d.ts',
  );
  const definition = `import * as Schema from 'effect';
const Job = Schema.Struct({ id: Schema.Text, attempts: Schema.Int, ready: Schema.Flag });
export type Job = typeof Job.Type;`;
  fixture(definition, folder + '/job.ts');
  const fn = `/** @ensures result === (job.attempts > 0) */
export function started(job: Job): boolean { return job.attempts > 0; }
`;
  const source = definition + '\n' + fn;
  const imported = `import type {Job} from './job.js';\n` + fn;
  expect((await check(imported, {}, folder + '/imported.ts')).verified).toEqual(['started']);
  const run = (name: string, extra: string, options: Options = {}) =>
    check(source + extra, options, folder + '/' + name + '.ts');
  const report = await run(
    'positive',
    `
/** @ensures result === job.ready */
export function ready(job: typeof Job.Type): boolean {return job.ready;}
/** @ensures result === job.id */
export function id(job: Job): string {return job.id;}
/** @ensures result !== (job.attempts > 0) */
export function wrong(job: Job): boolean {return job.attempts > 0;}
/** @ensures Number.isInteger(result) */
export function integer(job: Job): number {return job.attempts;}
/** @ensures Number.isInteger(result) */
export function parsed(x: unknown): number {return Schema.decodeUnknownSync(Job)(x).attempts;}`,
  );
  expect(report.verified, JSON.stringify(report.messages)).toEqual(['id', 'ready', 'started']);
  expect(report.messages.filter((m) => m === 'Postcondition failed')).toHaveLength(2);
  expect(report.messages).toContainEqual(expect.stringContaining('rules of effect@4.2.2 are untested'));
  const getter = await check(
    imported +
      `let i=-1;
const x: Job = {id:'', ready:true, get attempts(){ return ++i; }};
started(x);`,
    {},
    folder + '/getter.ts',
  );
  expect(getter.verified).toEqual([]);
  expect(getter.messages.join()).toContain('getter or a setter');
  const early = await check(
    imported +
      `/** @ensures typeof result === 'number' */
  export function read(job: Job): number { return job.attempts; }
  export class Early {
    id=''; ready=true; attempts: number;
    constructor(){ read(this); this.attempts=1; }
  }`,
    {},
    folder + '/early.ts',
  );
  expect(early.verified).toEqual([]);
  expect(early.messages.join()).toContain('expose attempts before initialization');
  const alias = await run(
    'alias',
    `function change(x: Job) { const wider: {attempts: number|string}=x; wider.attempts='bad'; }`,
  );
  expect(alias.verified).toEqual([]);
  expect(alias.messages.join()).toContain('given a value of another type');
  const bad = await run(
    'any',
    `const Unclear = Schema.Struct({ n: Schema.Mystery });
/** @ensures result > 1 */
export function unchecked(input: typeof Unclear.Type): number {return input.n;}`,
  );
  expect(bad.verified).toEqual(['started']);
  expect(bad.messages.join()).toContain('rules of effect@4.2.2 are untested');
  const method = await run(
    'method',
    `export class Queue {
    /** @ensures Number.isInteger(result) */
    count(job: Job): number { return job.attempts; }
  }`,
  );
  expect(method.verified.some((name) => name.includes('count'))).toBe(false);
  expect(method.messages.length).toBeGreaterThan(0);
  const disabled = await run('disabled', '', { schemaPlugins: [] });
  expect(disabled.verified).toEqual([]);
  expect(disabled.messages.join()).toContain('plugin is disabled');
});

// These fixtures model the TypeScript output of Struct only. No Effect 4 decoder is trusted.
function structuralFixture(optional = false) {
  const folder = optional ? 'effect-optional' : 'effect-structural';
  fixture(
    JSON.stringify({ name: 'effect', version: '4.2.2', types: 'Schema.d.ts' }),
    folder + '/node_modules/effect/package.json',
  );
  fixture(
    `export interface Schema<A> { readonly Type: A }
export declare const Int: Schema<number>, Text: Schema<string>, Flag: Schema<boolean>, Choice: Schema<'a'|'b'>, Words: Schema<readonly string[]>;
export declare function Struct<F extends Record<string, Schema<any>>>(f: F): Schema<{ readonly [K in keyof F]${optional ? '?' : ''}: F[K]['Type'] }>;`,
    folder + '/node_modules/effect/Schema.d.ts',
  );
  return (text: string, options: Options = {}) =>
    check(`import * as Schema from 'effect';\n` + text, options, folder + '/test' + count++ + '.ts');
}

test('Effect 4 checks Pick, a disjoint readonly extension and nested fields without filter facts', async () => {
  const run = structuralFixture();
  const source = `
const Job = Schema.Struct({ id: Schema.Text, attempts: Schema.Int, kind: Schema.Choice, words: Schema.Words });
type Job = typeof Job.Type;
const Group = Schema.Struct({ job: Job });
type Info = Pick<Job, 'id'> & { readonly name?: string | null | undefined };
/** @ensures result === group.job.id */
export function nested(group: typeof Group.Type): string { return group.job.id; }
/** @ensures result === job.id */
export function projected(job: Pick<Job, 'id'>): string { return job.id; }
/** @ensures info.name !== undefined || result === info.id */
export function label(info: Info): string { return info.name ?? info.id; }
/** @ensures info.name !== undefined || result !== info.id */
export function wrong(info: Info): string { return info.name ?? info.id; }
/** @ensures Number.isInteger(result) */
export function integer(job: Pick<Job, 'attempts'>): number { return job.attempts; }
/** @ensures result >= 0 */
export function unsupported(job: Job): number { return job.words.length; }`;
  const report = await run(source);
  expect(report.verified, JSON.stringify(report.messages)).toEqual(['label', 'nested', 'projected']);
  expect(report.messages.filter((m) => m === 'Postcondition failed')).toHaveLength(2);
  expect(report.messages.join()).toContain('cannot read its array fields');
  expect((await run(source, { schemaPlugins: [] })).verified).toEqual([]);
});

test('Effect 4 audits the original projected and nested fields before accepting a proof', async () => {
  const run = structuralFixture();
  const source = `
const Job = Schema.Struct({ count: Schema.Int });
type Job = typeof Job.Type;
const Group = Schema.Struct({ job: Job });
/** @ensures typeof result === 'number' */
export function read(j: Pick<Job, 'count'>): number { return j.count; }
/** @ensures typeof result === 'number' */
export function nested(g: typeof Group.Type): number {return g.job.count;}
`;
  for (const [extra, reason] of [
    ['let i=0;const bad: Job={get count(){return ++i}};read(bad);nested({job:bad});', 'getter or a setter'],
    ['function unsafe(x:Job){const other:{count:number|string}=x;other.count="bad";}', 'given a value of another type'],
    [
      'export class Empty { count:number;constructor(){read(this);this.count=1;}}',
      'expose count before initialization',
    ],
  ] as const) {
    const report = await run(source + extra);
    expect(report.verified, JSON.stringify(report.messages)).toEqual([]);
    expect(report.messages.join()).toContain(reason);
  }
});

test.each([true, false])(
  'Effect 4 reads a missing field as undefined with exactOptionalPropertyTypes=%s',
  async (exactOptionalPropertyTypes) => {
    const run = structuralFixture();
    const report = await run(
      `
const Job = Schema.Struct({ id: Schema.Text });
type Job = typeof Job.Type;
/** @ensures job.title !== undefined || result === job.id */
export function display(job: Pick<Job, 'id'> & { readonly title?: string }): string {
  return job.title ?? job.id;
}
/** @ensures result */
export function wrong(job: Pick<Job, 'id'> & { readonly title?: string }): boolean {
  return job.title !== undefined;
}`,
      { compilerOptions: { strict: true, exactOptionalPropertyTypes } },
    );
    expect(report.verified, JSON.stringify(report.messages)).toEqual(['display']);
    expect(report.messages).toEqual(['Postcondition failed']);
    expect(report.diagnostics[0]?.counterexample?.['job.title']).toBe('undefined');
  },
);

test.each([true, false])(
  'Effect 4 optional fields cannot mask inherited members with exactOptionalPropertyTypes=%s',
  async (exactOptionalPropertyTypes) => {
    const run = structuralFixture(true);
    const report = await run(
      `
const Job = Schema.Struct({ name: Schema.Text });
const Bad = Schema.Struct({ toString: Schema.Text });
type Extra = Pick<typeof Job.Type, 'name'> & { readonly valueOf?: string };
/** @ensures result === (job.name !== undefined) */
export function normal(job: typeof Job.Type):boolean { return job.name !== undefined; }
/** @ensures result */
export function direct(j: typeof Bad.Type):boolean { return j.toString === undefined || typeof j.toString === "string"; }
/** @ensures result */
export function extension(j: Extra):boolean { return j.valueOf === undefined || typeof j.valueOf === "string"; }`,
      { compilerOptions: { strict: true, exactOptionalPropertyTypes } },
    );
    expect(report.verified, JSON.stringify(report.messages)).toEqual(['normal']);
    expect(report.messages.join()).toContain('member toString');
    expect(report.messages.join()).toContain('member valueOf');
  },
);

test('Effect 4 extensions must be disjoint readonly scalar fields', async () => {
  const run = structuralFixture();
  const report = await run(`
const Job = Schema.Struct({ name: Schema.Text });
type Job = typeof Job.Type;
/** @ensures result === job.name */
export function overlap(job: Job & { readonly name: string }): string {return job.name;}
/** @ensures result === job.name */
export function writable(job: Job & { label: string }): string {return job.name;}
/** @ensures result === job.name */
export function accessor(job: Job & { get label(): string }): string {return job.name;}
/** @ensures result === job.name */
export function indexed(job: Job & { readonly [key:string]:string }): string {return job.name;}`);
  expect(report.verified, JSON.stringify(report.messages)).toEqual([]);
});
