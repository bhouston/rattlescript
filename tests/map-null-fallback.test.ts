import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([' = new Map<string, string>()', ': Map<string, string> = new Map()'])(
  'the null fallback for a field declared with %s',
  async (field) => {
    const property = '(result === null) === !this.attributes.has(name)';
    await expectProofPair({
      name: 'Canvas.getAttribute',
      source: `export class Canvas {
        private readonly attributes${field};
        /**
         * @ensures result === null || typeof result === 'string'
         * @ensures target: ${property}
         */
        getAttribute(name: string): string | null {
          return this.attributes.get(name) ?? null;
        }
      }`,
      property,
      replacement: 'result !== null',
      witness: {},
    });
  },
);
