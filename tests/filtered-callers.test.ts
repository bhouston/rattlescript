import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a caller can combine a count contract with the complementary filter', async () => {
  await expectProofPair({
    source: `import type { int } from '@verifyscript/core';
/** @ensures result === xs.filter(x => x).length */
function enabled(xs: readonly boolean[]): int {
  return xs.filter(flag => flag).length;
}
/** @ensures target: result === xs.length */
export function subject(xs: readonly boolean[]): int {
  return enabled(xs) + xs.filter(flag => !flag).length;
}`,
    property: 'result === xs.length',
    replacement: 'result < xs.length',
    witness: {},
  });
});

test('projection preserves both sides of a filter partition in either order', async () => {
  await expectProofPair({
    source: `import type { int } from '@verifyscript/core';
interface Row { readonly enabled: boolean; readonly name: string }
/** @ensures target: result === rows.length */
export function subject(rows: readonly Row[]): int {
  const hidden = rows.filter(row => !row.enabled).map(row => row.name);
  const shown = rows.filter(entry => entry.enabled).map(entry => entry.name);
  return hidden.length + shown.length;
}`,
    property: 'result === rows.length',
    replacement: 'result > rows.length',
    witness: {},
  });
});

test('a predicate with a changed capture need not select the other elements', async () => {
  await expectProofPair({
    source: `import type { int } from '@verifyscript/core';
/** @ensures target: result <= 2 * xs.length */
export function subject(xs: readonly boolean[]): int {
  let enabled = true;
  const first = xs.filter(x => x === enabled).length;
  enabled = false;
  return first + xs.filter(x => !(x === enabled)).length;
}`,
    property: 'result <= 2 * xs.length',
    replacement: 'result === xs.length',
    witness: {},
  });
});

test('the same callback over different equal-length inputs does not partition either one', async () => {
  await expectProofPair({
    source: `import type { int } from '@verifyscript/core';
/**
 * @requires xs.length === ys.length
 * @ensures target: result <= 2 * xs.length
 */
export function subject(xs: readonly boolean[], ys: readonly boolean[]): int {
  return xs.filter(x => x).length + ys.filter(x => !x).length;
}`,
    property: 'result <= 2 * xs.length',
    replacement: 'result === xs.length',
    witness: {},
  });
});

test('a tour keeps every code node id and counts the concepts separately', async () => {
  await expectProofPair({
    source: `import type { int } from '@verifyscript/core';
interface Node { readonly type: string; readonly id: string }
/** @ensures result.length === nodes.filter(n => n.type !== "concept").length */
function codeIds(nodes: readonly Node[]): string[] {
  return nodes.filter(n => n.type !== "concept").map(n => n.id);
}
/** @ensures target: result === nodes.length */
export function subject(nodes: readonly Node[]): int {
  const concepts = nodes.filter(n => n.type === "concept");
  return concepts.length + codeIds(nodes).length;
}`,
    property: 'result === nodes.length',
    replacement: 'result < nodes.length',
    witness: {},
  });
});

test('overwriting a cell between filters changes the predicate on indices', async () => {
  await expectProofPair({
    source: `import type { int } from '@verifyscript/core';
/** @ensures target: result === 2 */
export function subject(): int {
  const flags = [true];
  const first = flags.filter(flag => flag).length;
  flags[0] = false;
  return first + flags.filter(flag => !flag).length;
}`,
    property: 'result === 2',
    replacement: 'result === 1',
    witness: {},
  });
});

test('complementary tests of the index need the same range', async () => {
  await expectProofPair({
    source: `import type { int } from '@verifyscript/core';
/** @ensures target: result <= xs.length + ys.length */
export function subject(xs: readonly string[], ys: readonly string[]): int {
  return xs.filter((x, i) => i === 0).length + ys.filter((y, i) => i !== 0).length;
}`,
    property: 'result <= xs.length + ys.length',
    replacement: 'result === xs.length',
    witness: {},
  });
});
