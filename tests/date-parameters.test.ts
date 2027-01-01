import { test, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

async function run(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'vs-dp-'));
  try {
    const file = join(dir, 'input.ts');
    writeFileSync(file, code);
    return await verify([file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const setter = `/** @ensures target: result === date */
export function setHour(date: Date, value: number): Date {
  date.setHours(value, 0, 0, 0);
  return date;
}`;

test('a Date setter keeps the parameter identity', async () => {
  await expectProofPair({
    source: setter,
    name: 'setHour',
    property: 'result === date',
    replacement: 'result !== date',
    witness: {},
  });
});

test.each(['date', 'result'])('a setter cannot leave a stale time on %s', async (name) => {
  const code = setter
    .replace('result === date', `+${name} === 1`)
    .replace('/** @ensures', '/** @requires +date === 1\n * @ensures');
  expect((await run(code)).diagnostics[0]?.message).toContain('without reading its time');
});

test('a caller must not rely on a stale Date', async () => {
  const report = await run(
    setter +
      `
/** @ensures result */
export function caller(d:Date):boolean {
  const before = +d;
  const after = setHour(d, 1);
  return Object.is(before,+after);
}`,
  );
  expect(report.verified).not.toContain('caller');
  expect(report.diagnostics[0]?.message).toContain('changes a Date parameter');
});

test.each(['', '<DateType extends Date>'])('a class method reads the month %s', async (generic) => {
  const source = `export class DateParser {
  /** @ensures target: implies(value < 1, !result) */
  validate${generic}(date: ${generic ? 'DateType' : 'Date'}, value: number): boolean {
    const month = date.getMonth();
    return value >= 1 && value <= (month === 1 ? 29 : 31);
  }
}`;
  await expectProofPair({
    source,
    name: 'DateParser.validate',
    property: 'implies(value < 1, !result)',
    replacement: 'implies(value < 1, result)',
    witness: {},
  });
});

test('a class setter returns the same date', async () => {
  const source = `export class HourParser {
  /** @ensures target: result === date */
  set(date: Date, value: number): Date {
    date.setHours(value, 0, 0, 0);
    return date;
  }
}`;
  await expectProofPair({
    source,
    name: 'HourParser.set',
    property: 'result === date',
    replacement: 'result !== date',
    witness: {},
  });
});

test('a class method rebinds its Date parameter to a fresh result', async () => {
  const source = `/**
 * @fresh
 * @ensures Object.is(+result, +date)
 */
function copy(date: Date): Date {
  return new Date(date);
}

export class DayParser {
  /** @ensures target: result !== null */
  set(date: Date): Date {
    date = copy(date);
    return date;
  }
}`;
  await expectProofPair({
    source,
    name: 'DayParser.set',
    property: 'result !== null',
    replacement: 'result === null',
    witness: {},
  });
});

test('a setter must return its parameter before any time read', async () => {
  const read = setter.replace('return date;', 'const time = +date; return date;');
  expect((await run(read)).diagnostics[0]?.message).toContain('only for a Date that the function makes itself');
});

test('a method cannot expand a setter that changes its Date argument', async () => {
  const source = `export class Parser {
    /** @ensures result === date */
    set(date: Date): Date { date.setTime(1); return date; }

    /** @ensures result */
    compare(date: Date): boolean {
      const before = +date;
      const after = this.set(date);
      return Object.is(before, +after);
    }
  }`;
  const report = await run(source);
  expect(report.verified).not.toContain('Parser.compare');
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
