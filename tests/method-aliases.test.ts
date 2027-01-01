import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each(['Size', 'int'])('a method uses the numeric alias %s without assuming a refinement', async (alias) => {
  await expectProofPair({
    source: `type ${alias} = number;
export class Pixels {
  /** @requires size > 0
   * @ensures target: result > 0 */
  check(size: ${alias}): ${alias} { return size; }
}`,
    name: 'Pixels.check',
    property: 'result > 0',
    replacement: 'result < 0',
    witness: {},
  });
});

test('a method uses the original symbol for an imported text alias', async () => {
  await expectProofPair({
    files: { 'text.ts': 'export type Text = string;' },
    source: `import type { Text as Name } from './text.js';
export class Label {
  /** @ensures target: result === name */
  read(name: Name): Name { return name; }
}`,
    name: 'Label.read',
    property: 'result === name',
    replacement: 'result !== name',
    witness: {},
  });
});

test('an alias named int can still carry NaN', async () => {
  await expectProofPair({
    source: `type int = number;
export class Pixels {
  /** @ensures target: Object.is(result, value) */
  read(value: int): int { return value; }
}`,
    name: 'Pixels.read',
    property: 'Object.is(result, value)',
    replacement: 'result === value',
    witness: { value: 'NaN' },
  });
});
