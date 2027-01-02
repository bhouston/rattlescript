import { expect, test } from 'vitest';
import { checkFlags, sharedFlags } from '../packages/core/src/option-policy.js';
import { schema, sharedOptions } from '../packages/cli/src/config.js';

test('the configuration schema accepts every direct verification flag in its declared scope', () => {
  for (const key of [...sharedFlags, ...checkFlags]) {
    expect(Object.hasOwn(schema.shape, key), key).toBe(true);
    expect(sharedOptions.includes(key), key).toBe(sharedFlags.some((name) => name === key));
  }
});
