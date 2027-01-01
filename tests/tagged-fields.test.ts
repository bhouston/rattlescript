import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a tagged union field in Reader.end', async () => {
  await expectProofPair({
    name: 'Reader.end',
    property: 'implies(this.current === null, result === 0)',
    replacement: 'implies(this.current === null, result === 1)',
    witness: {},
    source: `type Entry = { readonly kind: 'text'; end: number } | { readonly kind: 'value'; invalid: boolean };

export class Reader {
  current: Entry | null = null;

  /** @ensures target: implies(this.current === null, result === 0) */
  end(): number {
    const entry = this.current;
    return entry !== null && entry.kind === 'text' ? entry.end : 0;
  }
}
`,
  });
});
test('a tagged union field in Index.open', async () => {
  await expectProofPair({
    name: 'Index.open',
    property: 'this.#order.length >= old(this.#order.length)',
    replacement: 'this.#order.length === old(this.#order.length)',
    witness: {},
    source: `type Entry = { readonly kind: 'text'; end: number } | { readonly kind: 'value'; invalid: boolean };

export class Index {
  readonly #entries = new Map<string, Entry>();
  #order: string[] = [];

  /** @requires this.#order.length < 4294967295
   * @ensures target: this.#order.length >= old(this.#order.length) */
  open(key: string): void {
    if (!this.#entries.has(key)) this.#order.push(key);
  }
}
`,
  });
});
