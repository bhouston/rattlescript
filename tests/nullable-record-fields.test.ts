import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-members-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string, isolated: boolean, ext = 'js') {
  const path = join(dir, 'example' + id++ + '.' + ext);
  writeFileSync(path, text);
  return verify([path], { isolated, numericMode: 'float64' });
}

const example1723 = `export class Moment {
  /** @param {{year: number, month: number} | null} fields */
  constructor(fields) {
    /** @type {{year: number, month: number} | null} */
    this.fields = fields;
  }

  /**
   * @returns {number}
   * @ensures implies(this.fields === null, Number.isNaN(result))
   */
  year() {
    return this.fields !== null ? this.fields.year : NaN;
  }
}
`;
test.each([true, false])(
  'Methods: read a field that holds an object literal type or null (isolated %s)',
  async (isolated) => {
    const result = await check(example1723, isolated, 'js');
    expect(result.diagnostics).toEqual([]);
    expect(result.verified.length).toBeGreaterThan(0);
  },
);
const example1724 = `export class Amount {
  /** @param {{days: number | undefined}} values */
  constructor(values) {
    /** @type {{days: number | undefined}} */
    this.values = values;
  }

  /**
   * @returns {number}
   * @ensures !Number.isNaN(result)
   */
  days() {
    return this.values.days || 0;
  }
}
`;
test.each([true, false])(
  'Methods: read a field that can be undefined from an object in a field (isolated %s)',
  async (isolated) => {
    const result = await check(example1724, isolated, 'js');
    expect(result.diagnostics).toEqual([]);
    expect(result.verified.length).toBeGreaterThan(0);
  },
);
const example1725 = `class Reason {
  /** @param {string} text */
  constructor(text) {
    /** @type {string} */
    this.text = text;
  }
}

export class Result {
  /** @param {Reason | null} invalid */
  constructor(invalid) {
    /** @type {Reason | null} */
    this.invalid = invalid;
  }

  /**
   * @returns {string | null}
   * @ensures implies(this.invalid === null, result === null)
   */
  reason() {
    return this.invalid ? this.invalid.text : null;
  }
}
`;
test.each([true, false])(
  'Methods: read the text of an object or null in a field with a conditional (isolated %s)',
  async (isolated) => {
    const result = await check(example1725, isolated, 'js');
    expect(result.diagnostics).toEqual([]);
    expect(result.verified.length).toBeGreaterThan(0);
  },
);
test('dereferencing a nullable record without the guard can fail', async () => {
  const result = await check(
    example1723.replace('this.fields !== null ? this.fields.year : NaN', 'this.fields.year'),
    true,
  );
  expect(result.verified).toEqual([]);
  expect(result.diagnostics.length).toBeGreaterThan(0);
});
test('a missing number cannot rule out NaN with nullish coalescing', async () => {
  const result = await check(example1724.replace('|| 0', '?? 0'), true);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics.length).toBeGreaterThan(0);
});
test('the numeric fallback may be negative', async () => {
  const result = await check(example1724.replace('!Number.isNaN(result)', 'result >= 0'), true);
  expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
});
test('the non-null branch may return text', async () => {
  const result = await check(example1725.replace('this.invalid === null', 'this.invalid !== null'), true);
  expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
});
test('a field declared in a record may still be an accessor', async () => {
  const result = await check(example1724 + '\nclass Other {get days(){return 1;}}', true);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toContain('accessor');
});

test('a required object stored in an optional field is present (#2974)', async () => {
  const configure = (body: string) =>
    check(
      `type Config = { format: string };
 export class Surface {
   private config: Config | undefined;
   /** @ensures configured: this.config !== undefined */
   configure(config: Config): void { ${body} }
 }`,
      false,
      'ts',
    );
  expect(await configure('this.config = config;')).toMatchObject({ verified: ['Surface.configure'], diagnostics: [] });
  expect(await configure('this.config = config; this.config = undefined;')).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed', counterexample: expect.anything() }],
  });
});
