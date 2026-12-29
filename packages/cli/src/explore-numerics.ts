import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verify } from '@verifyscript/core';

import { canShrink, nextState, smallerMagnitude, validBudget, validSeed } from './verified-exploration.js';

export interface NumericProperty {
  name: string;
  // A scalar can parameterize a family of related inputs, e.g. opposite endpoints.
  accepts: (x: number) => boolean;
  holds: (x: number) => boolean;
  nonfinite?: boolean;
  symbolic?: { source: string; parameter: string };
}

export const literal = (x: number) => (Object.is(x, -0) ? '-0' : String(x));
async function witness({ source, parameter }: NonNullable<NumericProperty['symbolic']>) {
  const dir = mkdtempSync(join(tmpdir(), 'numeric-'));
  try {
    const file = join(dir, 'probe.js');
    writeFileSync(file, source);
    const { diagnostics, verified } = await verify([file], { isolated: true, numericMode: 'float64' });
    if (!diagnostics.length) return { status: verified.length ? 'proved' : 'unsupported' };
    const d = diagnostics[0];
    if (d.abstract) return { status: 'abstract' };
    const value = d.counterexample?.[parameter];
    if (value === undefined || (!Number.isFinite(Number(value)) && !['NaN', 'Infinity', '-Infinity'].includes(value)))
      return { status: 'unreplayable', reason: d.message };
    return { status: 'witness', value: Number(value) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function exploreNumerics(properties: NumericProperty[], seed: number, budget: number) {
  if (!validSeed(seed) || !validBudget(budget)) throw new Error('Expected uint32 seed and positive integer budget');
  if (new Set(properties.map((p) => p.name)).size !== properties.length) throw new Error('Duplicate property');
  let state = seed;
  function random() {
    state = nextState(state);
    return state / 2 ** 32;
  }
  const edges = [
    0,
    -0,
    Number.MIN_VALUE,
    2 ** -1022,
    1,
    Number.MAX_SAFE_INTEGER,
    2 ** 53,
    1e16,
    1e200,
    1e308,
    Number.MAX_VALUE,
  ];
  const results = [];
  for (const property of properties) {
    const symbolic = property.symbolic ? await witness(property.symbolic) : undefined;
    const allowed = (x: number) => (Number.isFinite(x) || property.nonfinite === true) && property.accepts(x);
    const fails = (x: number) => {
      const ok = property.holds(x);
      if (typeof ok !== 'boolean') throw new Error('Expected a synchronous boolean property');
      return !ok;
    };
    const values = edges.flatMap((x) => (x === 0 ? [x] : [x, -x]));
    if (property.nonfinite) values.push(NaN, Infinity, -Infinity);
    if (symbolic?.value !== undefined) values.unshift(symbolic.value);
    let skipped = 0,
      failures = 0,
      shrinkAttempts = 0;
    let first: number | undefined;
    const examples: string[] = [];
    for (let i = 0; i < budget; i++) {
      const x = values[i] ?? (random() * 2 - 1) * 2 ** (Math.floor(random() * 2098) - 1074);
      if (!allowed(x)) {
        skipped++;
        if (!i && symbolic?.status === 'witness') symbolic.status = 'unreplayable';
        continue;
      }
      const failed = fails(x);
      if (!i && symbolic?.status === 'witness') symbolic.status = failed ? 'replayed' : 'unreplayable';
      if (failed) {
        first ??= x;
        failures++;
        if (examples.length < 8) examples.push(literal(x));
      }
    }
    let minimized = first;
    if (minimized !== undefined && Number.isFinite(minimized)) {
      for (const candidate of [
        0,
        -0,
        1,
        -1,
        Number.MIN_VALUE,
        -Number.MIN_VALUE,
        ...edges.slice(3).flatMap((x) => [x, -x]),
      ]) {
        if (!smallerMagnitude(candidate, minimized) || !allowed(candidate)) continue;
        shrinkAttempts++;
        if (fails(candidate)) minimized = candidate;
      }
      for (let i = 0; i < 64 && canShrink(minimized); i++) {
        const half: number = minimized / 2;
        if (!allowed(half)) break;
        shrinkAttempts++;
        if (!fails(half)) break;
        minimized = half;
      }
    }
    results.push({
      name: property.name,
      symbolic: symbolic && { ...symbolic, value: symbolic.value === undefined ? undefined : literal(symbolic.value) },
      skipped,
      failures,
      examples,
      shrinkAttempts,
      minimized: minimized === undefined ? undefined : literal(minimized),
    });
  }
  return { mode: 'bounded runtime', seed, budgetPerProperty: budget, results };
}

export function numericTests(report: Awaited<ReturnType<typeof exploreNumerics>>, url: string) {
  const cases = report.results
    .filter((r) => r.minimized !== undefined)
    .map((r) => {
      const name = JSON.stringify(r.name);
      return `test(${name},()=>{const p=properties.find(p=>p.name===${name}); const x=${r.minimized}; assert.ok(p.accepts(x)); assert.equal(p.holds(x),true);});`;
    });
  if (cases.length)
    return [
      "import assert from 'node:assert/strict';",
      "import test from 'node:test';",
      'import {properties} from ' + JSON.stringify(url) + ';',
      ...cases,
      '',
    ].join('\n');
}
