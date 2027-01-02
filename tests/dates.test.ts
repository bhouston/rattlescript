import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, reviewContracts, verify, verifyWithTests } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-dates-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(files: Record<string, string>) {
  const folder = join(dir, String(count++));
  mkdirSync(folder);
  return Object.entries(files).map(([name, text]) => {
    writeFileSync(join(folder, name), text);
    return join(folder, name);
  });
}
async function check(text: string, name = 'a.ts', queryTimeoutMs?: number) {
  const { verified, diagnostics } = await verify(
    save({ [name]: text }),
    queryTimeoutMs === undefined ? {} : { queryTimeoutMs },
  );
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const helpers = `type DateArg<T extends Date> = T | number | string;
/** @requires !Number.isNaN(+d)
 * @ensures result === d.getTime() */
function valid(d: Date): number { return +d; }
/** @ensures d !== undefined || result === 0 */
function maybe(d?: Date): number { return d ? +d : 0; }
`;
const f = (params: string, body: string, ensures: string, result = 'number') =>
  `${helpers}/** @ensures ${ensures} */\nexport function f(${params}): ${result} { ${body} }`;
const quarter = 'return Math.trunc(d.getMonth() / 3) + 1;';
const before = 'return +new Date(d) < +new Date(e);';
const both = 'd: DateArg<Date> & {}, e: DateArg<Date> & {}';

// Each contract with a wrong one for the same code.
test('omitted duration fields leave a date unchanged', async () => {
  const source = `interface Duration {
  hours?: number;
  minutes?: number;
  seconds?: number;
}

/** @ensures implies(duration.hours === undefined && duration.minutes === undefined && duration.seconds === undefined, Number.isNaN(+date) || +result === +date) */
export function add(date: Date, duration: Duration): Date {
  const { hours = 0, minutes = 0, seconds = 0 } = duration;
  const minutesToAdd = minutes + hours * 60;
  const secondsToAdd = seconds + minutesToAdd * 60;
  return new Date(+date + secondsToAdd * 1000);
}
`;
  expect(await check(source)).toEqual({ verified: ['add'], messages: [] });
  const wrong = source.replace('+result === +date', '+result !== +date');
  const result = await verify(save({ 'offset.ts': wrong }));
  expect(result.diagnostics).toMatchObject([
    { message: 'Postcondition failed', line: 7, counterexample: { 'duration.seconds': 'undefined' } },
  ]);
});

test.each([
  ['d: Date', 'return +d;', 'Object.is(result, d.getTime())', 'result === d.getTime()'],
  ['d: Date', 'return d.valueOf();', 'Object.is(result, +d) && !Object.is(result, -0)', 'result >= 0'],
  [
    'd: Date',
    'return d.getTime();',
    'Number.isNaN(result) || Number.isInteger(result) && Math.abs(result) <= 8.64e15',
    'Number.isNaN(result) || Math.abs(result) < 8.64e15',
  ],
  ['d: Date, e: Date', 'return +d - +e;', 'd !== e || Number.isNaN(+d) || result === 0', 'd !== e || result === 0'],
  ['d: Date | null', 'return d === null ? 0 : +d;', 'd !== null || result === 0', 'd === null || result !== 0'],
  ['d: Date | null', 'return d ? +d : 1;', 'd !== null || result === 1', 'result !== 1'],
  ['d?: Date', 'const e = d; return e instanceof Date ? e.getTime() : 7;', '!!d || result === 7', 'result === 7'],
  [
    'd: Date | number',
    'return d instanceof Date ? d.getTime() : d;',
    "typeof d !== 'number' || Object.is(result, d)",
    "typeof d === 'number' || result > 0",
  ],
  [
    'd: Date | number | string',
    'return +d;',
    "(typeof d !== 'number' || Object.is(result, d)) && (!(d instanceof Date) || Object.is(result, d.getTime()))",
    "typeof d !== 'number' || result === d",
  ],
  ['d: Date', 'const e: Date | string = d; return +e;', 'Object.is(result, +d)', 'result !== +d'],
  ['d: unknown', 'return d instanceof Date ? +d : 0;', '!!d || result === 0', 'result === 0'],
  ['d: Date', 'return Number.isNaN(+d) ? 0 : valid(d);', 'Number.isNaN(+d) || result === +d', 'result === +d'],
  ['d: Date', 'return maybe(d) + maybe();', 'd !== undefined', 'result === 0'],
  // The getters have ranges, and are NaN for the same dates.
  ['d: Date', quarter, 'Number.isNaN(result) || 1 <= result && result <= 4', '1 <= result && result <= 4'],
  ['d: Date', quarter, 'Number.isNaN(result) || Number.isInteger(result)', 'Number.isNaN(result) || result < 4'],
  ['d: Date', 'return d.getUTCDay();', 'Number.isNaN(result) === Number.isNaN(+d)', 'result === result'],
  ['d: Date', 'return d.getMinutes();', 'Number.isNaN(+d) || result <= 59', 'Number.isNaN(+d) || result <= 58'],
  ['d: Date', 'return d.getDay() * -1;', 'Number.isNaN(result) || result <= 0', 'Number.isNaN(result) || result < 0'],
  ['d: Date', 'return d.getDay() * -1;', '!Object.is(result, 0)', '!Object.is(result, -0)'],
  [
    'd: Date',
    'return -d.getMonth();',
    'Number.isNaN(result) || (result >= -11 && !Object.is(result, 0))',
    'result > -11',
  ],
  // A division by the negated getter is calculated for each month, which spares the solver the rounding.
  [
    't: number, d: Date',
    'const m = d.getUTCMonth(); return m === 8 ? 2 / -m : 77.25;',
    'result === -0.25 || result === 77.25',
    'result === 0.25 || result === 77.25',
  ],
  ['', "return new Date('2024-02-29').getUTCDate();", 'result === 29', 'result === 28'],
  ['', "return new Date('2024-03-01').getUTCMonth();", 'result === 2', 'result === 1'],
  ['', 'return (new Date(-1)).getUTCFullYear();', 'result === 1969', 'result === 1970'],
  ['', 'return new Date(NaN).getUTCDate();', 'Number.isNaN(result)', 'result === 1'],
  ['d: Date', 'return new Date(d).getUTCDate();', '+d !== 0 || result === 1', '+d !== 0 || result === 2'],
  ['d: Date', 'return d.getUTCDate();', '+d !== 0 || result >= 1', '+d !== 0 || result === 1'],
  ['', 'return new Date(0).getDate();', 'result >= 1', 'result === 1'],
  // new Date(x) clips a number and copies a Date.
  ['', 'return +new Date(-1.9);', 'result === -1', 'result === -2'],
  ['', 'return +new Date(-0.5);', 'Object.is(result, 0)', 'Object.is(result, -0)'],
  ['', 'return +new Date(8.64e15);', 'result === 8.64e15', 'Number.isNaN(result)'],
  ['', 'return +new Date(8640000000000001);', 'Number.isNaN(result)', 'result === 8640000000000001'],
  [
    'x: number',
    'return +new Date(x);',
    'Number.isNaN(result) || Math.abs(result) <= Math.abs(x)',
    'Object.is(result, x)',
  ],
  ['d: Date', 'return new Date(new Date(d)).getTime();', 'Object.is(result, +d)', 'result === +d'],
  ['x: string', 'return +new Date(x);', 'Number.isNaN(result) || Number.isInteger(result)', 'Number.isNaN(result)'],
])('f(%s) { %s } ensures %s, not %s', async (params, body, good, bad) => {
  expect(await check(f(params, body, good))).toEqual({ verified: ['valid', 'maybe', 'f'], messages: [] });
  expect(await check(f(params, body, bad))).toEqual({
    verified: ['valid', 'maybe'],
    messages: ['Postcondition failed'],
  });
});

test.each([
  ['d: Date, e: Date', 'return d < e;', 'result === (d.getTime() < +e)', '!result'],
  ['d: Date, e: Date', 'return d >= e;', 'result === (+d >= +e)', 'd !== e || result'],
  ['d: Date, e: Date', 'return d === e;', '!result || Object.is(+d, +e)', '!Object.is(+d, +e) || result'],
  // The function of date-fns. Equal texts have equal times, but nothing relates two different ones.
  [both, before, 'd !== e || !result', 'd === e || result'],
  [both, before, 'd !== e || !result', 'd === e || !result'],
])('f(%s): boolean { %s } ensures %s, not %s', async (params, body, good, bad) => {
  expect((await check(f(params, body, good, 'boolean'))).messages).toEqual([]);
  // Finding two distinct DateArg values can exceed the default query timeout on CI.
  const timeout = params === both ? 60_000 : undefined;
  expect((await check(f(params, body, bad, 'boolean'), 'a.ts', timeout)).messages).toEqual(['Postcondition failed']);
});

test.each([
  ['1970-01-01', 0],
  ['1969-12-31T23:59:59.999Z', -1],
  ['2024-02-29T03:02:01.987Z', 1709175721987],
])('the canonical UTC input %s has the same time across parses', async (text, expected) => {
  const literal = JSON.stringify(text);
  const read = f('', 'return +new Date(' + literal + ');', 'result === ' + expected);
  expect((await check(read)).messages).toEqual([]);
  expect((await check(read.replace('result === ' + expected, 'result === ' + (expected + 1)))).messages).toEqual([
    'Postcondition failed',
  ]);
  const guard = f(both, before, 'implies(d === e && d === ' + literal + ', !result)', 'boolean');
  expect((await check(guard)).messages).toEqual([]);
});

test('equal date, numeric and canonical UTC inputs cannot be ordered strictly', async () => {
  const rule = "implies(d === e && (typeof d !== 'string' || d === '1970-01-01'), !result)";
  expect((await check(f(both, before, rule, 'boolean'))).messages).toEqual([]);
});

test.each(['1970-01-01T00:00:00', '2023-02-29', '01/02/2003'])(
  'the time of %s is stable, but unknown',
  async (text) => {
    const literal = JSON.stringify(text);
    const guard = f(both, before, 'implies(d === e && d === ' + literal + ', !result)', 'boolean');
    expect((await check(guard)).messages).toEqual([]);
    for (const claim of ['Number.isNaN(result)', '!Number.isNaN(result)', 'result === 0', 'result !== 0'])
      expect((await check(f('', `return +new Date(${literal});`, claim))).messages, claim).toEqual([
        'Postcondition failed',
      ]);
  },
);

const parse =
  '/** @ensures Object.is(result, +new Date(s)) */\nexport function parse(s: string): number { return +new Date(s); }\n';
const local = "+new Date('2024-07-01T00:00:00')";

test('a contract can say that equal dates, numbers and texts have no order', async () => {
  const issue = (ensures: string) => `/** @ensures ${ensures} */
export function isBefore(date: Date | number | string, other: Date | number | string): boolean {
  return +new Date(date) < +new Date(other);
}`;
  expect(await check(issue('implies(date === other, !result)'))).toEqual({ verified: ['isBefore'], messages: [] });
  expect((await check(issue('implies(date !== other, result)'))).messages).toEqual(['Postcondition failed']);
});

// Also across calls, and in a function that calculates with whole times.
test.each([
  ['s: string', 'return parse(s) - parse(s);', 'Number.isNaN(result) || result === 0'],
  ['s: string', 'const d = new Date(s); return d.getTime() - +new Date(s);', 'Number.isNaN(result) || result === 0'],
  ['s: string', 'return new Date(s).getHours() - new Date(s).getHours();', 'Number.isNaN(result) || result === 0'],
  ['s: string', 'const d = new Date(s); return d.getDate();', 'Object.is(result, new Date(s).getDate())'],
  ['x: number', 'return new Date(x).getTimezoneOffset();', 'Object.is(result, new Date(x).getTimezoneOffset())'],
])('one time zone holds for a whole run: f(%s) { %s } ensures %s', async (params, body, ensures) => {
  expect((await check(parse + f(params, body, ensures))).messages).toEqual([]);
});

test.each([
  ['s: string, t: string', 'return parse(s) - parse(t);', 'Number.isNaN(result) || result === 0'],
  ['s: string, t: string', 'return +new Date(s);', 's === t || !Object.is(result, +new Date(t))'],
  ['s: string, x: number', 'return parse(s);', 'result !== +new Date(x)'],
  // The offset is not zero, has no limit, and can change in the year. The numbers are the times in UTC and at +02:00.
  ['', `return ${local};`, 'Number.isNaN(result) || result === 1719792000000'],
  ['', `return ${local};`, 'Number.isNaN(result) || (1719000000000 < result && result < 1720000000000)'],
  ['', `return ${local.replace('07', '01')};`, `${local} !== 1719784800000 || result === 1704060000000`],
  ['x: number', 'return new Date(x).getTimezoneOffset();', 'Number.isNaN(result) || result === 0'],
  ['x: number', 'return new Date(x).getTimezoneOffset();', 'Number.isNaN(result) || result !== 60'],
  [
    'd: Date, e: Date',
    'return new Date(d).getTimezoneOffset() - new Date(e).getTimezoneOffset();',
    'Number.isNaN(result) || result === 0',
  ],
  ['d: Date', 'return new Date(d).getHours() - new Date(d).getUTCHours();', 'Number.isNaN(result) || result === 0'],
  // The Date of a parameter can be one of a subclass with a time zone of its own.
  ['d: Date', 'return d.getHours() - new Date(d).getHours();', 'Number.isNaN(result) || result === 0'],
  ['d: Date, e: Date', 'return d.getHours() - e.getHours();', '+d !== +e || Number.isNaN(result) || result === 0'],
])('nothing is known of the time zone: f(%s) { %s } does not ensure %s', async (params, body, ensures) => {
  expect((await check(parse + f(params, body, ensures))).messages).toEqual(['Postcondition failed']);
});

test('a new Date of a call can have a time zone of its own', async () => {
  const source = (date: string) => `/** @fresh */
export function now(x: number): Date { return new Date(x); }
/** @ensures Number.isNaN(result) || result === 0 */
export function g(x: number): number {
  const d = ${date}(x);
  d.setTime(0);
  return d.getHours() - new Date(0).getHours();
}`;
  expect((await check(source('new Date'))).messages).toEqual([]);
  expect((await check(source('now'))).messages).toEqual(['Postcondition failed']);
});

test('a fresh clock sample gives a valid year', async () => {
  await expectProofPair({
    source: `/** @ensures target: !Number.isNaN(result) */
export function subject(): number { const now = new Date(); return now.getFullYear(); }`,
    property: '!Number.isNaN(result)',
    replacement: 'Number.isNaN(result)',
    witness: {},
  });
  expect((await check(f('', 'return +new Date() === +new Date() ? 1 : 0;', 'result === 1'))).messages).toEqual([
    'Postcondition failed',
  ]);
  expect((await check(f('', 'return 1;', '+new Date() === 1'))).messages[0]).toContain('only in executable code');
});

test('the clock leaves room for local midnight', async () => {
  await expectProofPair({
    source: `/** @ensures target: !Number.isNaN(+result) */
export function subject(): Date {
  const today = new Date(Date.now());
  today.setHours(0, 0, 0, 0);
  return today;
}`,
    property: '!Number.isNaN(+result)',
    replacement: 'Number.isNaN(+result)',
    witness: {},
  });
});

test('a JS function returns the current date when the time is missing', async () => {
  const source = `/**
 * @param {number | undefined} time
 * @returns {Date}
 * @ensures implies(time === 0, result.getTime() === 0)
 */
export const parse = (time) => {
  if (time === undefined) return new Date();
  return new Date(time);
};`;
  expect(await check(source, 'a.js')).toEqual({ verified: ['parse'], messages: [] });
});

const only =
  'new Date(x) is supported only as the value of a const, as a result, or where its time value is used at once';
const change = 'is supported only for a Date that the function makes itself, as in const d = new Date(x)';
const use = 'The Date e that this function makes can be used only through its methods';
test.each([
  {
    name: 'sum',
    source: `/** @ensures target: implies(dates.length === 0, result === 0) */
export function sum(dates: Date[]): number {
  let total = 0;
  for (const date of dates) total += date.getTime();
  return total;
}`,
    property: 'implies(dates.length === 0, result === 0)',
    replacement: 'implies(dates.length === 0, result !== 0)',
  },
  {
    name: 'pair',
    source: `/** @ensures target: result.length === 2 */
export function pair(first: Date, second: Date): Date[] {
  return [first, second];
}`,
    property: 'result.length === 2',
    replacement: 'result.length === 1',
  },
  {
    name: 'isPositive',
    source: `interface Interval {
  start: Date;
  end: Date;
}

/** @ensures target: result === (interval.start.getTime() <= interval.end.getTime()) */
export function isPositive(interval: Interval): boolean {
  return interval.start.getTime() <= interval.end.getTime();
}`,
    property: 'result === (interval.start.getTime() <= interval.end.getTime())',
    replacement: 'result !== (interval.start.getTime() <= interval.end.getTime())',
  },
  {
    name: 'interval',
    source: `/** @ensures target: result.start === start && result.end === end */
export function interval(start: Date, end: Date): { start: Date; end: Date } {
  return { start, end };
}`,
    property: 'result.start === start && result.end === end',
    replacement: 'result.start === end',
  },
  {
    name: 'isPositive',
    source: `interface Interval {
  start: Date | number | string;
  end: Date | number | string;
}

/** @ensures target: implies(result, +new Date(interval.start) <= +new Date(interval.end)) */
export function isPositive(interval: Interval): boolean {
  return +new Date(interval.start) <= +new Date(interval.end);
}`,
    property: 'implies(result, +new Date(interval.start) <= +new Date(interval.end))',
    replacement: '!(implies(result, +new Date(interval.start) <= +new Date(interval.end)))',
  },
])('keep Date identity and time in collections: $source', async (pair) => {
  await expectProofPair({ ...pair, witness: {} });
});

test('a cast cannot supply Date identity to an array or field', async () => {
  for (const [result, body] of [
    ['Date[]', '[x as Date]'],
    ['{ start: Date }', '{ start: x as Date }'],
  ]) {
    const report = await check(f('x: unknown', 'return ' + body + ';', 'true', result));
    expect(report.verified).not.toContain('f');
    expect(report.messages.join()).toContain('Date');
  }
});

test.each([
  ['d?: Date', 'return +d!;', 'd can be null or undefined'],
  ['d: Date', 'return valid(d);', 'Precondition failed calling valid'],
  ['d: Date | null', 'return +(d as Date);', 'd can be something other than a Date'],
  ['d: unknown', 'return maybe(d as Date);', 'Precondition failed calling maybe'],
  ['x: unknown', 'return +new Date(x as number);', 'x can be something other than'],
  ['d: Date', 'd.setHours(0); return 1;', 'Date.setHours ' + change],
  ['d: Date', 'return d.setTime(0);', 'Date.setTime ' + change],
  ['d: Date', 'return d.toISOString().length;', 'Date.toISOString is supported only on a new Date'],
  ['d: Date', 'const t = `${d}`; return +d;', 'd can be an object, whose own code runs in this conversion'],
  // A Date that the function makes stays in the function.
  ['x: Date', 'let e = new Date(x); e = x; return +e;', use],
  ['x: number', 'const e: Date | null = new Date(x); return +e;', 'A local for new Date(x) must have the type Date'],
  ['x: number', 'const e = new Date(x); const g = e; g.setTime(0); return +e;', use],
  ['x: number', 'const e = new Date(x); const o = { e }; return +o.e;', use],
  ['x: number', 'const e = new Date(x); return [e].length;', use],
  ['x: number', 'const e = new Date(x); return e ? 1 : 0;', use],
  ['x: number', 'const e = new Date(x); e.setTime; return 1;', use],
  ['xs: readonly number[]', 'const e = new Date(0); return xs.map((x) => x + e.getTime()).length;', use],
  ['x: number', 'const e = new Date(x); return e.setHours(0);', 'Call Date.setHours only as a statement'],
  ['x: number', 'const e = new Date(x); e.setHours(0, 0, 0, 0, 0); return 1;', 'Expected 1-4 arguments'],
  ['x: number', 'const e = new Date(x); e.setHours(0, undefined); return 1;', 'undefined'],
  ['x: number', 'const e = new Date(x); e.setDate(...([1] as [number])); return 1;', 'Expected one argument'],
  ['x: number', 'return maybe(new Date(x));', only],
  ['x: [number, number]', 'return +new Date(...x);', 'new Date takes no arguments'],
  ['', "return Date.parse('2020');", 'Unsupported library method DateConstructor.parse'],
  ['x: string', 'return Date.parse(x);', 'Unsupported library method DateConstructor.parse'],
  ['d: Date = new Date(0)', 'return +d;', 'Parameter defaults must be closed constant expressions'],
  ['d: Date & { x: 1 }', 'return +d;', 'Expected bigint, number, boolean or string'],
])('refuses f(%s) { %s }', async (params, body, message) => {
  const { verified, messages } = await check(f(params, body, 'true'));
  expect(verified).not.toContain('f');
  expect(messages).toEqual([expect.stringContaining(message)]);
});

// Setters on a Date that the function makes. The good contract is exact, and the bad one is close to it.
const day = 86400000;
test.each([
  ['d.setUTCHours(0, 0, 0, 0);', 'getTime', `result <= +x && +x - result < ${day}`, `result < +x`],
  ['d.setUTCHours(0, 0, 0, 0);', 'getUTCHours', 'result === 0', 'result === 1'],
  ['d.setUTCHours(24);', 'getTime', `result > +x && result - +x <= ${day}`, `result - +x < ${day}`],
  ['d.setUTCMinutes(90.9);', 'getUTCMinutes', 'result === 30', 'result === 31'],
  ['d.setUTCSeconds(-1, 5);', 'getUTCSeconds', 'result === 59', 'result === 0'],
  ['d.setUTCMilliseconds(0);', 'getTime', '+x - result < 1000', '+x - result < 999'],
  ['d.setUTCDate(d.getUTCDate() + 1);', 'getTime', `result - +x === ${day}`, `result - +x === ${day - 1}`],
  ['d.setUTCDate(1); d.setUTCHours(0, 0, 0, 0);', 'getTime', `+x - result < ${31 * day}`, `+x - result < ${30 * day}`],
  // The last day of the month.
  ['d.setUTCMonth(d.getUTCMonth() + 1, 0);', 'getUTCDate', '28 <= result && result <= 31', '29 <= result'],
  ['d.setUTCMonth(12, 1);', 'getUTCMonth', 'result === 0', 'result === 11'],
  ['d.setUTCFullYear(2024, 1, 29); d.setUTCHours(0, 0, 0, 0);', 'getTime', 'result === 1709164800000', 'result === 0'],
  ['d.setTime(-1.9);', 'getTime', 'result === -1', 'result === -2'],
  ['d.setUTCDate(NaN);', 'getTime', 'false', 'result === 0'],
  ['if (d.getUTCDay() !== 0) d.setUTCHours(0);', 'getTime', `+x - result < ${day}`, 'result === +x'],
  // A local setter depends on the time zone. A change of its offset can skip a day, or repeat an hour.
  ['d.setHours(0, 0, 0, 0);', 'getTime', `Math.abs(result - +x) < ${4 * day}`, 'result <= +x'],
  ['d.setHours(0, 0, 0, 0);', 'getHours', '0 <= result && result <= 23', 'result === 0'],
  ['d.setDate(d.getDate() + 1);', 'getTime', `Math.abs(result - +x) < ${40 * day}`, `result - +x === ${day}`],
  ['d.setMilliseconds(0);', 'getUTCMilliseconds', 'result === 0', 'result === 1'],
])('%s then %s ensures %s, not %s', async (setters, read, good, bad) => {
  const body = `const d = new Date(x); ${setters} return d.${read}();`;
  const claim = (test: string) => f('x: Date', body, `Number.isNaN(result) || (${test})`);
  expect((await check(claim(good))).messages).toEqual([]);
  if (good !== 'false') expect((await check(claim(bad))).messages).toEqual(['Postcondition failed']);
});

test.each([
  ['d.setHours(0, 0, 0, 0);', 'Math.abs(+x) <= 8.6e15', '!Number.isNaN(result)', 'Number.isNaN(result)'],
  ['d.setUTCHours(0);', 'Number.isNaN(+x)', 'Number.isNaN(result)', '!Number.isNaN(result)'],
  // Only this setter gives a time to an invalid date.
  ['d.setUTCFullYear(1970);', 'Number.isNaN(+x)', 'result === 0', 'Number.isNaN(result)'],
  ['d.setUTCHours(24);', '+x === 8.64e15', 'Number.isNaN(result)', 'result === 8.64e15'],
])('%s where %s ensures %s, not %s', async (setters, requires, good, bad) => {
  const claim = (test: string) => `/** @requires ${requires}
 * @ensures ${test} */
export function f(x: Date): number { const d = new Date(x); ${setters} return d.getTime(); }`;
  // Reconstructing the epoch from an invalid date can take over ten seconds on CI.
  expect((await check(claim(good), 'a.ts', 60_000)).messages).toEqual([]);
  expect((await check(claim(bad))).messages).toEqual(['Postcondition failed']);
});

// The preconditions make the number a safe integer, which can still be -0.
const time = 'Number.isInteger(x) && Math.abs(x) <= 8640000000000000';
test.each([
  [time, 'd.setUTCHours(0, 0, 0, 0); return d.getTime();', 'result <= x', 'result < x'],
  [time, 'd.setUTCHours(0, 0, 0, 0); return d.getTime();', `x - result < ${day}`, `x - result < ${day - 1}`],
  [time, 'd.setUTCHours(0, 0, 0, 0); return d.getUTCHours();', 'result === 0', 'result === 1'],
  [time, 'const e = new Date(d); e.setUTCHours(3); return d.getTime();', 'result === x', 'Object.is(result, x)'],
  [time, 'return x - d.getTime();', 'Object.is(x, -0) || Object.is(result, 0)', 'Object.is(result, 0)'],
  ['Number.isInteger(x) && x >= -5 && 5 > x', 'return d.getTime();', 'result === x', 'result > -5'],
  ['Number.isSafeInteger(x)', 'return d.getTime();', 'Number.isNaN(result) || result === x', 'result === x'],
])('a number with %s in { %s } ensures %s, not %s', async (requires, body, good, bad) => {
  const claim = (test: string) => `/** @requires ${requires}
 * @ensures ${test} */
export function f(x: number): number { const d = new Date(x); ${body} }`;
  expect((await check(claim(good))).messages).toEqual([]);
  expect((await check(claim(bad))).messages).toEqual(['Postcondition failed']);
});

test.each([
  'Number.isInteger(x)',
  'Number.isInteger(x) && x <= 100',
  'Number.isInteger(x) && Math.abs(x) <= 1e20',
  'Math.abs(x) <= 8640000000000000',
  'Number.isInteger(x) || Math.abs(x) <= 8640000000000000',
])('a number with only %s can have another time', async (requires) => {
  const source = `/** @requires ${requires}
 * @ensures result === x */
export function f(x: number): number { const d = new Date(x); return d.getTime(); }`;
  expect((await check(source)).messages).toEqual(['Postcondition failed']);
});

test('a contract that is harder for an integer than for a binary64 value', async () => {
  const source = (bound: number) => `/** @requires ${time}
 * @ensures result <= ${bound} */
export function f(x: number): number { const d = new Date(x); return Math.sign(x); }`;
  expect((await check(source(1))).messages).toEqual([]);
  expect((await check(source(0))).messages).toEqual(['Postcondition failed']);
});

test('a loop invariant that is found only for the binary64 value', async () => {
  const source = `/** @requires ${time}
 * @ensures result */
export function f(x: number, ns: readonly number[]): boolean {
  const d = new Date(x);
  let same = true;
  for (let i = 0; i < ns.length; i++) if (-x !== 0 - x) same = false;
  return same;
}`;
  expect(await check(source)).toEqual({ verified: ['f'], messages: [] });
});

// A review does not look for loop invariants again, so it needs those that the proof found.
test('a review keeps what the proof found out about a loop', async () => {
  const source = `/** @requires Number.isSafeInteger(x)
 * @ensures result > 0 */
export function f(x: number): number {
  const d = new Date(0);
  d.setTime(5);
  let s = 0;
  for (let i = 0; i < 3; i++) s = s - 1;
  return x > 5 ? 1 : 2;
}`;
  const { review, diagnostics } = await reviewContracts(save({ 'a.ts': source }));
  expect(diagnostics).toEqual([]);
  expect(review.find(({ replacement }) => replacement === '1')).toMatchObject({ status: 'allowed' });
});

test('a setter in a loop, with integers', async () => {
  const source = (bound: string) => `/** @numeric int
 * @requires 0 <= +x && +x <= 10000000000000 && 0 <= n && n <= 1000
 * @ensures result === +x + n * ${bound} */
export function f(x: Date, n: number): number {
  const d = new Date(x);
  /** @invariant 0 <= i && i <= n && +d === +x + i * ${day} */
  for (let i = 0; i < n; i++) d.setUTCDate(d.getUTCDate() + 1);
  return d.getTime();
}`;
  expect((await check(source(String(day)))).messages).toEqual([]);
  expect((await check(source(String(day + 1)))).messages).toEqual(['Postcondition failed']);
});

test('no proof excludes what the host does in a time zone', async () => {
  const body = (hours: string) => `const d = new Date(x); d.${hours}; return d.getTime();`;
  const cases = [
    // Midnight is skipped, 23:00 is repeated, a whole day is skipped, and the clock moves by half an hour.
    ['America/Sao_Paulo', Date.UTC(2017, 9, 15, 14), 'setHours(0, 0, 0, 0)'],
    ['America/Sao_Paulo', Date.UTC(2017, 1, 19, 2, 30), 'setMinutes(0, 0, 0)'],
    ['Pacific/Apia', Date.UTC(2011, 11, 30, 9), 'setDate(30)'],
    ['Pacific/Apia', Date.UTC(2011, 11, 31, 5), 'setDate(30)'],
    ['Australia/Lord_Howe', Date.UTC(2017, 3, 1, 15, 10), 'setMinutes(45)'],
    ['Australia/Lord_Howe', Date.UTC(2017, 8, 30, 20), 'setHours(2, 15)'],
    ['UTC', Date.UTC(2017, 0, 1, 5), 'setFullYear(2016, 1, 30)'],
  ] as const;
  const results = cases.map(([TZ, time, call]) => {
    const script = `const x = ${time}; console.log((() => { ${body(call)} })())`;
    return Number(execFileSync(process.execPath, ['-e', script], { env: { TZ }, encoding: 'utf8' }));
  });
  // In Apia 30 December is 31 December, and in São Paulo the day starts at 01:00.
  expect(results[0]).toBe(Date.UTC(2017, 9, 15, 3));
  expect(results[2]).toBe(Date.UTC(2011, 11, 31, 9));
  const source = cases.map(([, time, call], i) => {
    return `/** @ensures +x !== ${time} || result !== ${results[i]} */
export function f${i}(x: Date): number { ${body(call)} }`;
  });
  const { verified, messages } = await check(source.join('\n'));
  expect(verified).toEqual([]);
  expect(messages).toEqual(cases.map(() => 'Postcondition failed'));
});

// The local time of the arguments is known, and the offset from UTC is at most 26 hours.
const zone = 26 * 3_600_000;
test.each([
  ['', '2020, 0', `Math.abs(result - ${Date.UTC(2020, 0)}) <= ${zone}`, `result === ${Date.UTC(2020, 0)}`],
  ['', '2020, 14, 0', `Math.abs(result - ${Date.UTC(2020, 14, 0)}) <= ${zone}`, `result > ${Date.UTC(2020, 14, 0)}`],
  [
    '',
    '2020, 1, 30, -1, 90, 61, 7',
    `Math.abs(result - ${Date.UTC(2020, 1, 30, -1, 90, 61, 7)}) <= ${zone}`,
    `result > ${Date.UTC(2020, 1, 30, -1, 90, 61, 7)}`,
  ],
  // A year from 0 to 99 is one of the 20th century, after the fraction is cut off.
  ['', '99.9, 0', `Math.abs(result - ${Date.UTC(1999, 0)}) <= ${zone}`, 'result < 0'],
  ['', '-0.5, 0', `Math.abs(result - ${Date.UTC(1900, 0)}) <= ${zone}`, 'result < -3e12'],
  ['', '100, 0', 'result < -5e13', 'result > -3e12'],
  ['', '-1, 0', 'result < -6e13', 'result > -3e12'],
  // The month can still move the year out of that range.
  ['', '99, 12', `Math.abs(result - ${Date.UTC(2000, 0)}) <= ${zone}`, `result < ${Date.UTC(1999, 11)}`],
  ['', '2020, NaN', 'Number.isNaN(result)', 'result === 0'],
  ['', '2020, 0, 1, Infinity', 'Number.isNaN(result)', 'result === 0'],
  ['', '275761, 0', 'Number.isNaN(result)', '!Number.isNaN(result)'],
])('f(%s) { return +new Date(%s); } ensures %s, not %s', async (params, args, good, bad) => {
  const claim = (test: string) => f(params, `return +new Date(${args});`, test);
  expect((await check(claim(good))).messages).toEqual([]);
  expect((await check(claim(bad))).messages).toEqual(['Postcondition failed']);
});

test('a date from any numbers is a whole time or NaN', async () => {
  const claim = (test: string) => f('y: number, m: number', 'return +new Date(y, m);', test);
  expect((await check(claim('Number.isNaN(result) || Number.isInteger(result)'))).messages).toEqual([]);
  // The solver does not find a counterexample for this one.
  expect((await check(claim('!Number.isNaN(result)'))).verified).not.toContain('f');
});

test('a date from its parts is valid in each time zone', async () => {
  const source = (year: string) => `/**
 * @param {int} year
 * @param {int} month
 * @returns {Date}
 * @requires ${year} && 1 <= month && month <= 12
 * @ensures !Number.isNaN(result.getTime())
 */
export function firstDay(year, month) {
  return new Date(year, month - 1, 1);
}`;
  const run = async (year: string, isolated: boolean) => {
    const { diagnostics } = await verify(save({ 'a.js': source(year) }), { isolated });
    return diagnostics.map((d) => d.message);
  };
  for (const isolated of [false, true]) {
    expect(await run('1980 <= year && year <= 2107', isolated)).toEqual([]);
    expect(await run('1980 <= year', isolated)).toEqual(['Postcondition failed']);
  }
});

test('no proof excludes what the host makes of the parts of a date', async () => {
  const cases = [
    // Midnight is skipped, 23:30 is repeated, a whole day is skipped, and old zones have an offset with seconds.
    ['America/Sao_Paulo', '2017, 9, 15'],
    ['America/Sao_Paulo', '2017, 1, 18, 23, 30'],
    ['Pacific/Apia', '2011, 11, 30, 12'],
    ['Europe/Amsterdam', '1, 0, 1'],
    ['Asia/Manila', '1800, 0, 1'],
    ['America/Juneau', '1800, 0, 1'],
    ['UTC', '0, 0, 1'],
    ['Asia/Kolkata', '2024, 1, 29.9, 5, 30'],
  ] as const;
  const results = cases.map(([TZ, args]) =>
    Number(
      execFileSync(process.execPath, ['-e', `console.log(+new Date(${args}))`], { env: { TZ }, encoding: 'utf8' }),
    ),
  );
  expect(results[0]).toBe(Date.UTC(2017, 9, 15, 3));
  expect(results[6]).toBe(Date.UTC(1900, 0));
  const source = cases.map(([, args], i) => {
    return `/** @ensures result !== ${results[i]} */
export function f${i}(): number { return +new Date(${args}); }`;
  });
  const { verified, messages } = await check(source.join('\n'));
  expect(verified).toEqual([]);
  expect(messages).toEqual(cases.map(() => 'Postcondition failed'));
});

test('a result can be a Date that the function gets', async () => {
  const time = `/** @ensures Object.is(result, +d) */
export function time(d: Date): number { return +f(d); }`;
  const same = (ensures: string) => f('d: Date', 'return d;', ensures, 'Date') + '\n' + time;
  expect((await check(same('result === d'))).messages).toEqual([]);
  expect((await check(same('true'))).messages).toEqual(['Postcondition failed']);
  const bound = `/** @ensures result === d || result === null && !d */
export function f<D extends Date>(d: D | null): D | null { return d; }
/** @ensures Object.is(result, +d) */
export function time<D extends Date>(d: D): number { const e = f(d); return e === null ? 0 : +e; }`;
  expect((await check(bound)).messages).toEqual([]);
  for (const [params, body, message] of [
    ['x: unknown', 'return x as Date;', 'Return type invariant failed: Date'],
    ['x: number', 'const e = new Date(x); return [e][0]!;', use],
  ])
    expect((await check(f(params!, body!, 'true', 'Date'))).messages).toEqual([expect.stringContaining(message!)]);
  const changed = f('d: Date', 'return d;', 'true', 'Date') + '\nexport function g(d: Date) { f(d).setTime(0); }';
  expect((await check(changed)).messages).toEqual([expect.stringContaining(change)]);
});

test('a type parameter for dates is a Date of which nothing more is known', async () => {
  const time = (bound: string, ensures: string) => `declare const key: unique symbol;
interface Made extends Date { readonly [key]: string }
interface Again extends Made {}
declare class Day extends Date { override getTime(): number }
interface Zoned extends Date { readonly zone: string }
/** @ensures ${ensures} */
export function f<D extends ${bound}>(d: (D & {}) | number): number { return typeof d === 'number' ? 1 : d.getTime(); }`;
  for (const bound of ['Date', 'Date | Made', 'Again']) {
    expect((await check(time(bound, "typeof d === 'number' || Object.is(result, +d)"))).messages).toEqual([]);
    expect((await check(time(bound, 'result === result'))).messages).toEqual(['Postcondition failed']);
  }
  for (const bound of ['Day', 'Date | Day', 'Zoned', 'Date | null', 'Date | string', 'object'])
    expect((await check(time(bound, 'true'))).verified).toEqual([]);
});

test('a type beside Date counts only if it adds nothing but symbols of the project', async () => {
  const keys = `export declare const k: 'getTime';
export type Mapped = Date & Record<'getTime', () => number>;
export interface Found extends Date {}
export interface Lost extends Date, Missing {}
import type { Clock, missing } from 'not-installed';
export interface Zoned extends Clock {}
export interface Deep extends Zoned {}
export interface Generic<T> extends Clock<T> {}
export interface Keyed extends Clock { readonly [own]: string }
export declare const own: unique symbol;
export interface Loop extends Other {}
interface Other extends Loop, Clock {}
export declare class Class extends Clock {}
export interface Hidden { [missing]: () => number }
export interface HiddenDate extends Date { [missing]: () => number }
export interface Empty {}
export interface DeepEmpty extends Empty {}
export interface Marked<T> extends DeepEmpty { readonly [own]: string }`;
  const time = (types: string) => `import type * as keys from './keys.js';
import type { Found, k, Lost, Mapped } from './keys.js';
declare const key: unique symbol;
declare enum E { time = 'getTime' }
class Day extends Date { static readonly time = 'getTime'; override getTime(): number { return 1; } }
interface Own { getTime: () => number }
${types}
/** @ensures Object.is(result, +d) */
export function g(d: A): number { return d.getTime(); }`;
  const proved = async (types: string) =>
    (await verify([save({ 'keys.d.ts': keys, 'a.ts': time(types) })[1]!])).verified;
  const own = '{ readonly [key]: string }';
  for (const types of [
    'type A = Date & {};',
    'type A = Found;',
    `type A = Date & ${own};`,
    'interface A extends Date {}',
    'interface B<T> extends Date {} type A = B<string>;',
    `interface B extends Date ${own} interface A extends B, Date {}`,
    `interface B ${own} interface A extends Date, B {}`,
    'type A = Date & keys.DeepEmpty;',
    'interface A extends Date, keys.Marked<string> {}',
  ])
    expect(await proved(types), types).toEqual(['g']);
  // The object can be a Day, whose time value is not what getTime gives.
  const parts = [
    'Own',
    'Day',
    "Record<'getTime', () => number>",
    'Record<string, any>',
    "Pick<Own, 'getTime'>",
    "Omit<Own, 'x'>",
    'Partial<Own>',
    'Readonly<Own>',
    'Required<Own>',
    "{ [P in 'getTime']: () => number }",
    "{ ['getTime']: () => number }",
    '{ [k]: () => number }',
    '{ [E.time]: () => number }',
    '{ [Day.time]: () => number }',
    '{ [Symbol.toPrimitive]: (hint: string) => any }',
    '{ [name: symbol]: any }',
    '{ [name: `get${string}`]: any }',
    '(() => void)',
    '(new () => object)',
  ];
  // TypeScript leaves out what a declaration file has by a name that it cannot find, and reports no error.
  const lost = ['Zoned', 'Deep', 'Generic<string>', 'Keyed', 'Loop', 'Class', 'Hidden'].map((name) => `keys.${name}`);
  lost.push('Partial<keys.Zoned>');
  for (const types of [
    ...parts.map((part) => `type A = Date & ${part};`),
    ...parts.slice(0, 9).map((part) => `interface A extends Date, ${part} {}`),
    ...parts.slice(10, -2).map((part) => `interface A extends Date ${part}`),
    'type A = Mapped;',
    'type A = Lost;',
    'type A = keys.HiddenDate;',
    ...lost.map((part) => `type A = Date & ${part};`),
    ...lost.map((part) => `interface A extends Date, ${part} {}`),
    'type B = Date & Own; interface A extends B {}',
    'type A = Date | (Date & Own);',
    "type C<T> = T extends string ? Date & Own : Date; type A = C<'x'>;",
    'interface A extends Day {}',
    'interface B extends Day {} interface A extends B, Date {}',
    'interface B<T> extends Date { getTime(): number } type A = B<string>;',
    'interface A extends Date {} interface A { getTime(): number }',
  ])
    expect(await proved(types), types).toEqual([]);
});

test('an interface with a field is an object, also if it extends Date', async () => {
  const field = (ensures: string) => `interface Zoned extends Date { readonly k: number }
/** @ensures ${ensures} */
export function f(d: Zoned): number { return d.k; }`;
  expect(await check(field('Object.is(result, d.k)'))).toEqual({ verified: ['f'], messages: [] });
  expect((await check(field('result === d.k'))).messages).toEqual(['Postcondition failed']);
});

test('a value that is not the same each time is not in a contract or a callback, but the time of a text is', async () => {
  const unrelated = /^Date.getMonth is supported only in executable code/;
  const bound = /^Date.getMonth is unsupported in a quantifier/;
  const every = (test: string) => f('xs: readonly string[], d: Date', 'return 1;', `xs.every((x) => ${test})`);
  expect((await check(f('d: Date', 'return 1;', 'd.getMonth() > 0'))).messages[0]).toMatch(unrelated);
  expect((await check(every('d.getMonth() > 0'))).messages[0]).toMatch(unrelated);
  expect((await check(every('new Date(+x).getMonth() > 0'))).messages[0]).toMatch(bound);
  expect((await check(every('+new Date(x) > 0'))).messages).toEqual(['Postcondition failed']);
  expect((await check(every('Object.is(+new Date(x), +new Date(x))'))).messages).toEqual([]);
  expect((await check(every('+new Date(d) > 0'))).messages).toEqual(['Postcondition failed']);
  const map = (type: string, ensures = 'true') =>
    f(`xs: readonly ${type}[]`, 'return xs.map((x) => +new Date(x));', ensures, 'readonly number[]');
  const first = (claim: string) => `xs.length < 2 || ${claim}`;
  expect((await check(map('string', first('Object.is(result[0], +new Date(xs[0]!))')))).messages).toEqual([]);
  expect((await check(map('string', first('Object.is(result[0], result[1])')))).messages).toEqual([
    'Postcondition failed',
  ]);
  expect((await check(map('number'))).messages).toEqual([]);
  const spec = (type: string) => `spec function start(x: ${type}): boolean { return +new Date(x) === 0; }`;
  expect((await check(spec('string'), 'a.vts')).messages).toEqual([]);
  expect((await check(spec('number'), 'a.vts')).messages).toEqual([]);
});

test('only the Date of the platform counts', async () => {
  const own = `class Date { getTime(): number { return 1; } }
export function f(d: Date): number { return d.getTime(); }
export {};`;
  expect((await check(own)).verified).toEqual([]);
  const derived = `class Day extends Date { getTime(): number { return 1; } }
export function f(d: Day): number { return d.getTime(); }
export function g(d: Day | number): number { return +new Date(d); }`;
  expect((await check(derived)).verified).toEqual([]);
  const local = `export function f(x: number): number { const Date = Number; return +new Date(x); }`;
  expect((await check(local)).verified).toEqual([]);
});

test.each([
  ['return +d;', 'x.other = () => 1;', undefined],
  ['const e = new Date(d); e.setHours(0); return 1;', 'x.setHours = () => 1;', 'setHours may be replaced'],
  ['return +d;', 'x.valueOf = () => 1;', 'valueOf of a Date may be replaced'],
  ['return +new Date();', 'x.valueOf = () => NaN;', 'valueOf of a Date may be replaced'],
  ['return new Date() < new Date() ? 1 : 0;', 'x.valueOf = () => NaN;', 'valueOf of a Date may be replaced'],
  ['return +d;', 'Date.prototype.valueOf = () => 1;', 'valueOf of a Date may be replaced'],
  ['return d.getTime();', 'x.getTime = () => 1;', 'getTime may be replaced'],
  ['return d.getMonth();', 'Date.prototype.getMonth = () => 77;', 'getMonth may be replaced'],
])('%s and code with %s', async (body, patch, message) => {
  const { verified, diagnostics } = await verify(
    save({
      'a.ts': `export function f(d: Date): number { ${body} }`,
      'b.ts': `import { f } from './a.js';\nexport const patch = (x: any) => { ${patch} };`,
    }),
  );
  expect(verified).toEqual(message ? [] : ['f']);
  expect(diagnostics.map((d) => d.message).join('\n')).toContain(message ?? '');
});

test('JSDoc types', async () => {
  const source = (value: number) => `/** @param {Date|number|string} d
 * @param {Date} [e]
 * @returns {number}
 * @ensures d !== 0 || !!e || result === ${value} */
export function f(d, e) { return e ? +e : +new Date(d); }`;
  expect(await check(source(0), 'a.js')).toEqual({ verified: ['f'], messages: [] });
  expect((await check(source(1), 'a.js')).messages).toEqual(['Postcondition failed']);
});

test('shows a Date in a counterexample', async () => {
  const [file] = save({ 'a.ts': f('d: Date', 'return +d;', 'result !== 5') });
  const { diagnostics } = await verify([file!]);
  expect(diagnostics[0]!.counterexample).toMatchObject({ d: 'new Date(5)' });
});

test('a generated test makes a Date from a number, but not from a model of a Date', async () => {
  const text = (type: string) => `/** @param {${type}} d
 * @returns {number}
 * @ensures result === +new Date(d) */
export function f(d) { return 1; }`;
  const run = async (type: string) => {
    const [file] = save({ 'a.js': text(type) });
    return verifyWithTests([file!], file + '.test.mjs');
  };
  expect((await run('number')).tests).toMatch(
    /assert\.ok\(\(+result === Date\.prototype\.getTime\.call\(new Date\(.+\)\)\)+;/,
  );
  expect((await run('Date')).generation.reasons.map(({ reason }) => reason)).toEqual(['unsupported-input']);
});

test('checked exports test each argument, and proofs agree with the host', async () => {
  const text = `type DateArg<T extends Date> = T | number | string;
/** @requires !Number.isNaN(+d) */
export function time(d: Date): number { return d.getTime(); }
/** @requires typeof d === 'string' || +new Date(d) >= 0 */
export function since(d: DateArg<Date>): number { return +new Date(d); }
export function maybe(d?: Date | null): number { return d ? d.getUTCMonth() : -1; }
export function times(ds: readonly Date[], p: { start: Date }): number {
  let n = +p.start;
  for (const d of ds) n += +d;
  return n;
}`;
  const { outputs, diagnostics } = await compile(save({ 'a.ts': text }), { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { time, since, maybe, times } = (await import(
    'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  )) as Record<string, (...args: unknown[]) => unknown>;
  expect(times!([new Date(2)], { start: new Date(3) })).toBe(5);
  expect(() => times!([2], { start: new Date(3) })).toThrow('precondition failed');
  expect(() => times!([new Date(2)], { start: 3 })).toThrow('precondition failed');
  class Day extends Date {}
  expect([time!(new Date(5)), time!(new Day(6)), since!(3.7), since!(new Date(4)), since!('1970')]).toEqual([
    5, 6, 3, 4, 0,
  ]);
  expect([maybe!(), maybe!(null), maybe!(new Date(0)), maybe!(new Date(NaN))]).toEqual([-1, -1, 0, NaN]);
  for (const x of [new Date(NaN), 5, '1970', null, undefined, {}, []])
    expect(() => time!(x)).toThrow('precondition failed');
  for (const x of [-1, NaN, new Date(-1), null, 1n, {}]) expect(() => since!(x)).toThrow('precondition failed');
  for (const x of [0, 'a', {}]) expect(() => maybe!(x)).toThrow('precondition failed');
});

test('new Date(x) gives what the host gives', async () => {
  const numbers = [
    0,
    -0,
    0.5,
    -0.5,
    1.9,
    -1.9,
    951782400000.7,
    2 ** 52 + 0.5,
    8.64e15,
    -8.64e15,
    8640000000000001,
    1e300,
  ];
  const values = [...numbers, NaN, Infinity, -Infinity, 5e-324];
  const show = (x: number) => (Object.is(x, -0) ? '-0' : String(x));
  const source = values.map(
    (x, i) => `/** @ensures Object.is(result, ${show(+new Date(x))}) */
export function f${i}(): number { return +new Date(${show(x)}); }`,
  );
  expect(await check(source.join('\n'))).toEqual({ verified: values.map((_, i) => 'f' + i), messages: [] });
});

test.each(['setTime', 'setUTCMilliseconds'])('explains a modeled throw at Date.%s', async (setter) => {
  const code = (post: string) => `/** @ensures ${post} */
export function f(b: boolean): number {
  const e = new Date(7);
  try {
    if (b) throw new Error('x');
    e.${setter}(8);
  } catch {}
  return e.getTime();
}`;
  const report = await verify(save({ 'date.ts': code('result === (b ? 7 : 8)') }));
  expect(report.diagnostics).toMatchObject([
    {
      message: 'Postcondition failed',
      abstract: true,
      counterexample: {
        b: 'false',
        $result: '7',
        $throw: `Date.${setter} at line 6 may throw if the stack is full. On this path the Date keeps its previous time`,
      },
    },
  ]);
  const early = await verify(save({ 'early.ts': code('!b || result === 8') }));
  expect(early.diagnostics[0]?.counterexample).not.toHaveProperty('$throw');
  expect(await check(code('result === 7 || result === 8'))).toEqual({ verified: ['f'], messages: [] });
});

test('passing a local date to a checked reader captures its time at the call', async () => {
  expect((await check(f('x: number', 'const e = new Date(x); return maybe(e);', 'true'))).verified).toContain('f');
  const code = (value: string) =>
    f('', 'const e = new Date(1); e.setTime(7); const t = valid(e); e.setTime(8); return t;', 'result === ' + value);
  expect((await check(code('7'))).messages).toEqual([]);
  expect((await check(code('8'))).messages).toEqual(['Postcondition failed']);
  expect((await check(f('', 'const e = new Date(NaN); return valid(e);', 'true'))).messages).toEqual([
    'Precondition failed calling valid',
  ]);
});

test('a call that can return the same Date is only a final handoff', async () => {
  const read = `/** @ensures result === d */
function read(d: Date): Date { return d; }
`;
  const code = (body: string, claim: string) =>
    read + f('', 'const e = new Date(3); e.setTime(5); ' + body, 'result.getTime() === ' + claim, 'Date');
  expect((await check(code('return read(e);', '5'))).messages).toEqual([]);
  expect((await check(code('return read(e);', '3'))).messages).toEqual(['Postcondition failed']);
  for (const body of ['const x=read(e); e.setTime(7); return x;', 'try { return read(e); } finally { e.setTime(7); }'])
    expect((await check(code(body, '5'))).verified).not.toContain('f');
});

test('a date setter can be interrupted before the update even with literal arguments', async () => {
  const code = (value: string) => `/** @ensures result === (b ? 7 : 8) */
export function f(d: Date, b: boolean): number {
  const e = new Date(d);
  try {
    e.setTime(7);
    if (b) throw new Error('x');
    e.setTime(${value});
  } catch {}
  return e.getTime();
}`;
  const report = await verify(save({ 'two.ts': code('8') }));
  expect(report.diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    abstract: true,
    counterexample: { $throw: expect.stringMatching(/^Date.setTime at line (5|7) may throw if the stack is full/) },
  });
  const argument = code('Math.abs(-8)').replace('    e.setTime(7);', '').replace('new Date(d)', 'new Date(7)');
  const other = await verify(save({ 'argument.ts': argument }));
  expect(other.diagnostics[0]?.counterexample?.$throw).toContain('while evaluating an argument');
});

test('a UTC module timestamp has the same value in a clause and in the body', async () => {
  const setup = "const minEpoch = Date.parse('0001-01-01T00:00:00.000Z');";
  expect(
    await check(`${setup}
/** @ensures !result || value >= minEpoch */
export function inside(value: number): boolean {
  return Number.isSafeInteger(value) && value >= minEpoch;
}`),
  ).toEqual({ verified: ['inside'], messages: [] });
  await expectProofPair({
    source: `${setup}
/** @ensures target: result === -62135596800000 */
export function subject(): number { return minEpoch; }`,
    property: 'result === -62135596800000',
    replacement: 'result === 0',
    witness: { $result: '-62135596800000' },
  });
});

test.each(['2000-01-01T00:00:00.000', '2020-02-31T00:00:00.000Z', 'unknown'])(
  'refuse noncanonical epoch %s',
  async (text) => {
    const result = await check(`const epoch = Date.parse('${text}');
/** @ensures result === 0 */
export function subject(): number { return epoch; }`);
    expect(result.messages.join(' ')).toContain('whose value is unknown');
  },
);

test('the ISO text of a valid Date is nonempty', async () => {
  await expectProofPair({
    source: `/** @requires Number.isInteger(time) && Math.abs(time) <= 8.64e15
 * @ensures target: result !== '' */
export function subject(time: number): string { return new Date(time).toISOString(); }`,
    property: "result !== ''",
    replacement: "result === ''",
    witness: {},
  });
  const local = `/** @ensures result !== '' */
export function text(): string {
  const date = new Date(8640000000000000);
  return date.toISOString();
}`;
  expect((await check(local)).verified).toEqual(['text']);
  expect((await check(local.replace('8640000000000000', '8640000000000001'))).messages).toEqual([
    'Date.toISOString requires a valid Date',
  ]);
});

test('a Date local can be reassigned to a new Date', async () => {
  await expectProofPair({
    source: `/** @ensures target: Number.isNaN(result) || result >= +date */
export function subject(date: Date, hours: number): number {
  let moved = new Date(date);
  if (hours > 0) moved = new Date(+moved + 1);
  return +moved;
}`,
    property: 'Number.isNaN(result) || result >= +date',
    replacement: 'Object.is(result, +date)',
    witness: {},
  });
});

test('replacing a Date clips shifted times at the upper limit', async () => {
  const body = 'let d = new Date(8640000000000000); d = new Date(+d + 1); return +d;';
  expect((await check(f('', body, 'Number.isNaN(result)'))).messages).toEqual([]);
  expect((await check(f('', body, 'result === 8640000000000000'))).messages).toEqual(['Postcondition failed']);
});

test('a cast cannot hide a bigint from unary plus on a Date union', async () => {
  const result = await check(`/** @requires typeof x === 'bigint'
 * @ensures true */
export function fromAny(x:any):number {return +(x as number|string|Date);}`);
  expect(result.verified).toEqual([]);
  expect(result.messages).toContain('Unary plus requires a Date, a number or a string here');
});
