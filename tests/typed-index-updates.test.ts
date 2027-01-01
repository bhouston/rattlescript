import { afterAll, expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'vs-typed-index-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(body: string) {
  const path = join(dir, 'array' + ++id + '.ts');
  writeFileSync(path, body);
  return verify([path]);
}

const writer = `export class Writer {
  private bytes: Uint8Array = new Uint8Array(8);
  private position = 0;

  /**
   * @requires this.position === 0 && this.bytes.length === 8
   * @ensures next: this.position === 1
   */
  push(byte: number): void {
    this.bytes[this.position++] = byte;
  }
}`;
const reader = `export class Reader {
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  private readonly bytes: Uint8Array;
  private position = 0;

  /** @ensures range: result >= 0 && result <= 255 */
  read(): number {
    if (!(this.position < this.bytes.length)) return 0;
    const value = this.bytes[this.position++];
    return value ?? 0;
  }
}`;
const cursor = `/**
 * @requires Number.isInteger(cursor.value) && cursor.value >= 0 && cursor.value < bytes.length
 * @ensures range: result >= 0 && result <= 255
 */
export function next(bytes: Uint8Array, cursor: { value: number }): number {
  return bytes[cursor.value++]!;
}`;

test.each([
  ['Writer.push', writer, 'this.position === 1', 'this.position === 0', 'next', 7],
  ['Reader.read', reader, 'result >= 0 && result <= 255', 'result === -1', 'range', 9],
  ['next', cursor, 'result >= 0 && result <= 255', 'result === -1', 'range', 3],
] as const)('checks %s', async (name, source, property, replacement, clause, line) => {
  expect(await check(source)).toMatchObject({ verified: expect.arrayContaining([name]), diagnostics: [] });
  expect((await check(source.replace(property, replacement))).diagnostics).toMatchObject([
    { clause, line, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});

test('a write uses the old position', async () => {
  const fixed = writer
    .replace('this.position === 0', 'byte === 7 && this.position === 0')
    .replace('this.position === 1', 'this.bytes[0] === 7');
  expect(await check(fixed)).toMatchObject({ verified: expect.arrayContaining(['Writer.push']), diagnostics: [] });
  expect((await check(fixed.replace('this.bytes[0]', 'this.bytes[1]'))).diagnostics).toMatchObject([
    { clause: 'next', line: 7, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});

test('a fractional index still advances the field and falls back to zero', async () => {
  const fractional = reader.replace(
    '/** @ensures range: result >= 0 && result <= 255 */',
    '/** @requires this.position === 0.5 && this.bytes.length === 2\n * @ensures range: this.position === 1.5 && result === 0 */',
  );
  expect(await check(fractional)).toMatchObject({ verified: expect.arrayContaining(['Reader.read']), diagnostics: [] });
});

test('a test of a field does not establish that it is an integer', async () => {
  const unsafe = cursor.replace(
    'Number.isInteger(cursor.value)',
    '!Number.isInteger(cursor.value) && cursor.value === 0.5',
  );
  const { verified, diagnostics } = await check(unsafe);
  expect(verified).toEqual([]);
  expect(diagnostics[0]?.message).toMatch(/Conversion to int requires a safe integer/);
});

test('an index update in a short-circuited read stays unsupported', async () => {
  const report = await check(
    cursor.replace('return bytes', 'return bytes.length > 0 ? bytes').replace(']!;', ']! : 0;'),
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/in a statement of its own/);
});
