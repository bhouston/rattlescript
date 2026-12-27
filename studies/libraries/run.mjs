// Only run after reviewing the fixed, local samples. No package imports from the studied libraries.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '@rattlescript/core';

const curve = (mid) => [
  [[0], 0],
  [[0.5], mid],
  [[1], 1],
];
const sample = (expected) => [[[[3, -2]], expected]];
const cases = {
  linear: curve(0.5),
  quadIn: curve(0.25),
  quadOut: curve(0.75),
  quadInOut: curve(0.5),
  min: sample(-2),
  max: sample(3),
  sign: [
    [[-1], -1],
    [[0], 0],
    [[1], 1],
  ],
  sumSimple: sample(1),
  identity: [
    [[true], true],
    [[false], false],
  ],
  eq: [
    [[true, true], true],
    [[true, false], false],
    [[false, true], false],
    [[false, false], true],
  ],
  defaultTo: [[[NaN, 7], 7]],
  isNil: [
    [[null], true],
    [[undefined], true],
    [[false], false],
  ],
};
const edits = {
  linear: ['=> +t', '=> -t'],
  quadIn: ['t * t', 't'],
  quadOut: ['t * (2 - t)', 't * t'],
  sign: ['x < 0', 'x > 0'],
  identity: ['return value;', 'return !value;'],
  eq: ['value === other', 'value !== other'],
  defaultTo: ['? defaultValue : value', '? value : defaultValue'],
};

async function replay(name, source, witness) {
  // Restore access to declarations whose original default export was outside the excerpt.
  const code = source + '\nexport default ' + name + ';';
  const { default: fn } = await import('data:text/javascript,' + encodeURIComponent(code));
  if (witness) {
    // All mutants have Boolean or numeric inputs and scalar results.
    const read = (text) => (text === 'NaN' ? NaN : JSON.parse(text));
    const args = [...source.matchAll(/@param \{\w+\} (\w+)/g)].map(([, key]) => read(witness[key]));
    const row = cases[name].find(([inputs]) => inputs.every((x, i) => Object.is(x, args[i])));
    assert.ok(row, 'No independent expected result for ' + JSON.stringify(witness));
    const actual = fn(...args);
    assert.equal(actual, read(witness.$result));
    assert.notEqual(actual, row[1]);
  }
  return cases[name].filter(([args, expected]) => !Object.is(fn(...args), expected)).length;
}

async function check(file, name) {
  const { verified, diagnostics } = await verify([file], { numericMode: 'float64' });
  if (!diagnostics.length) {
    assert.deepEqual(verified, [name]);
    return { status: 'verified' };
  }
  const { message, counterexample } = diagnostics[0];
  if (counterexample) return { status: 'refuted', message, counterexample };
  if (message.includes('Inconclusive')) return { status: 'inconclusive', message };
  // Require manual review of unfamiliar failures, including missing files or syntax errors.
  assert.match(message, /unsupported|Expected a contract tag/i);
  return { status: 'unsupported', message };
}

const dir = mkdtempSync(join(tmpdir(), 'library-study-'));
try {
  const counts = { attempted: 0, verified: 0, missing: 0, unsupported: 0, inconclusive: 0, refuted: 0 };
  let annotations = 0;
  for (const name of Object.keys(cases)) {
    const source = readFileSync(new URL('./samples/' + name + '.js', import.meta.url), 'utf8');
    const file = join(dir, name + '.js');
    writeFileSync(file, source);
    const tags = source.match(/^ \* @/gm)?.length ?? 0;
    annotations += tags;
    const original = tags ? await check(file, name) : { status: 'missing' };
    if (tags) counts.attempted++;
    counts[original.status]++;
    const runtimeFailures = await replay(name, source);
    console.log(name, { tags, ...original, runtimeFailures });
    assert.equal(runtimeFailures, 0);
    if (!edits[name]) continue;
    const mutant = source.replace(...edits[name]);
    assert.notEqual(mutant, source);
    writeFileSync(file, mutant);
    const result = await check(file, name);
    assert.ok(result.counterexample);
    const failures = await replay(name, mutant, result.counterexample);
    console.log('  mutation', { ...result, runtimeFailures: failures });
    assert.equal(result.status, 'refuted');
    assert.equal(result.message, 'Postcondition failed');
    assert.ok(failures > 0);
  }
  console.log({ annotations, ...counts });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
