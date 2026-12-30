import type { Arith, Bool } from 'z3-solver';

// The arithmetic of time values as integers (ECMA-262 §21.4.1), where the solver can calculate with days and months.

/** Only valid canonical forms that ECMA-262 interprets in UTC. In
 * particular a date-time without an offset depends on the host zone. */
export function utcLiteral(text: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}\.\d{3}Z)?$/.test(text)) return;
  const iso = text.length === 10 ? text + 'T00:00:00.000Z' : text;
  const date = new Date(iso);
  if (Number.isFinite(+date) && date.toISOString() === iso) return +date;
}

/** The largest size of a time value. */
export const maxTime = 8.64e15;
export const inRange = (time: Arith) => time.ge(-maxTime).and(time.le(maxTime));
const msPerDay = 86_400_000;
const units = [3_600_000, 60_000, 1000, 1];

/** No time zone is further from UTC, as in the contract of getTimezoneOffset. */
export const maxOffset = 26 * 3_600_000;
/** Up to this size of an argument, the sums below are exact in binary64, and a host finds the year and the month. */
export const maxArgument = { year: 1e6, month: 1e6, other: 1e9 };

export const setters: { [name: string]: (keyof typeof maxArgument)[] } = {
  FullYear: ['year', 'month', 'other'],
  Month: ['month', 'other'],
  Date: ['other'],
  Hours: ['other', 'other', 'other', 'other'],
  Minutes: ['other', 'other', 'other'],
  Seconds: ['other', 'other'],
  Milliseconds: ['other'],
};
/** The arguments of `new Date(year, month, ...)`. */
export const parts: (keyof typeof maxArgument)[] = ['year', 'month', 'other', 'other', 'other', 'other', 'other'];
const clock = ['Hours', 'Minutes', 'Seconds', 'Milliseconds'];
/** The first and the last value of a getter, where the solver should calculate with each one. */
export const values: { [name: string]: [number, number] } = {
  Month: [0, 11],
  Date: [1, 31],
  Day: [0, 6],
  Hours: [0, 23],
};
/** The largest size of the value of any getter. */
export const maxField = 275_760;

export interface Civil {
  year: Arith;
  /** From 0 to 11 in the date of a time. For a setter, `month` and `date` can be out of range. */
  month: Arith;
  date: Arith;
}

const floor = (x: Arith, by: number) => x.div(by);
export const dayOf = (time: Arith) => floor(time, msPerDay);
const lengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** The number of the first day of a month from 0 to 11, and the length of the month. */
function days({ year, month }: Civil): { first: Arith; length: Arith } {
  const { ctx } = year;
  const leap = year
    .mod(4)
    .eq(0)
    .and(year.mod(100).neq(0).or(year.mod(400).eq(0)));
  const pick = (of: number[]) =>
    of
      .slice(0, -1)
      .reduceRight<Arith>((rest, x, i) => ctx.If(month.eq(i), ctx.Int.val(x), rest), ctx.Int.val(of.at(-1)!));
  const extra = (test: Bool) => ctx.If(leap.and(test), ctx.Int.val(1), ctx.Int.val(0));
  const start = year
    .sub(1970)
    .mul(365)
    .add(floor(year.sub(1969), 4))
    .sub(floor(year.sub(1901), 100))
    .add(floor(year.sub(1601), 400));
  const before = pick(lengths.map((_, i) => lengths.slice(0, i).reduce((a, b) => a + b, 0)));
  return { first: start.add(before).add(extra(month.gt(1))), length: pick(lengths).add(extra(month.eq(1))) };
}
const same = (a: Civil, b: Civil) => a.year.eq(b.year).and(a.month.eq(b.month)).and(a.date.eq(b.date));

/** Whether these are the year, the month and the day of the month of a day number. There is one such date. */
export function isCivil(day: Arith, date: Civil): Bool {
  const { first, length } = days(date);
  return day
    .eq(first.add(date.date).sub(1))
    .and(date.month.ge(0))
    .and(date.month.le(11))
    .and(date.date.ge(1))
    .and(date.date.le(length));
}

// The next two follow from `isCivil`, but the solver would have to calculate the year to find that.
/** One day has one date. */
export const sameDay = (day: Arith, date: Civil, otherDay: Arith, other: Civil) =>
  day.eq(otherDay).implies(same(date, other));
/** The date of a day that a setter makes from a month from 0 to 11, where it is in that month or its day is 0. */
export function madeFrom(date: Civil, from: Civil): Bool {
  const { ctx } = from.year;
  const january = from.month.eq(0);
  const before = {
    year: ctx.If(january, from.year.sub(1), from.year),
    month: ctx.If(january, ctx.Int.val(11), from.month.sub(1)),
    date: from.date,
  };
  const inMonth = from.date.ge(1).and(from.date.le(days(from).length));
  return inMonth
    .implies(same(date, from))
    .and(from.date.eq(0).implies(same(date, { ...before, date: days(before).length })));
}

/** The value of a getter for a time in UTC. */
export function field(name: string, time: Arith, civil: () => Civil): Arith | undefined {
  const at = clock.indexOf(name);
  if (at >= 0) return floor(at ? time.mod(units[at - 1]!) : time.mod(msPerDay), units[at]!);
  if (name === 'Day') return dayOf(time).add(4).mod(7);
  if (name === 'FullYear') return civil().year;
  if (name === 'Month') return civil().month;
  if (name === 'Date') return civil().date;
}

/** The time after a setter of the clock, before the test of the range. */
export function setClock(name: string, time: Arith, args: Arith[]): Arith | undefined {
  const at = clock.indexOf(name);
  if (at < 0) return;
  // The parts above the first argument stay, and those below the last.
  const start = time.sub(time.mod(at ? units[at - 1]! : msPerDay));
  const last = units[at + args.length - 1]!;
  const kept = last === 1 ? start : start.add(time.mod(last));
  return args.reduce((sum, x, i) => sum.add(x.mul(units[at + i]!)), kept);
}

/** The local time that `new Date(year, month, ...)` asks for. A year from 0 to 99 is one of the 20th century. */
export function timeOfParts([year, month, date, ...rest]: Arith[]): Arith {
  const { ctx } = year!;
  const from = {
    year: ctx.If(year!.ge(0).and(year!.le(99)), year!.add(1900), year!),
    month: ctx.Int.val(0),
    date: ctx.Int.val(1),
  };
  const { time } = setCalendar('FullYear', ctx.Int.val(0), [from.year, month!, date ?? from.date], from);
  return rest.length ? setClock('Hours', time, rest)! : time;
}

/** The date that another setter asks for, with a month from 0 to 11, and its time. */
export function setCalendar(name: string, time: Arith, args: Arith[], now: Civil): { from: Civil; time: Arith } {
  if (name === 'Date') {
    const date = args[0]!;
    return { from: { ...now, date }, time: time.add(date.sub(now.date).mul(msPerDay)) };
  }
  const [year, month = now.month, date = now.date] = name === 'Month' ? [now.year, ...args] : args;
  const from = { year: year!.add(floor(month, 12)), month: month.mod(12), date };
  return { from, time: days(from).first.add(date).sub(1).mul(msPerDay).add(time.mod(msPerDay)) };
}
