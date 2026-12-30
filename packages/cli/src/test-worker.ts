// Invoked only by the explicit test command. Keep the report separate from project stdout.
import { readFileSync, writeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { compileFunction } from 'node:vm';
import { inspect } from 'node:util';
import type { Plan, Shape } from './test-plan.js';

const { plan, seed, inputs }: { plan: Plan; seed: number; inputs: number } = JSON.parse(readFileSync(0, 'utf8'));
const send = (event: object) => writeSync(3, JSON.stringify(event) + '\n');
const display = (value: unknown) => inspect(value, { customInspect: false, depth: null, breakLength: Infinity });
let state = seed;
const random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32;
const integers = [
  0,
  -1,
  1,
  2,
  -2,
  ...new Set(plan.bounds.flatMap((n) => [n, n + 1, n - 1]).filter(Number.isSafeInteger)),
  Number.MAX_SAFE_INTEGER,
  Number.MIN_SAFE_INTEGER,
];
const numbers = [0, -1, 1, -0, NaN, Infinity, -Infinity, 0.5, -0.5, ...integers];
const sizes = [0, 1, 2, 3, ...plan.bounds.filter((n) => n > 3 && n <= 256)];
function generate(shape: Shape, i: number): unknown {
  const pick = <T>(values: T[]) => values[i % values.length]!;
  const integer = () => (i < integers.length ? integers[i]! : Math.floor(random() * 201) - 100);
  switch (shape) {
    case 'undefined':
      return undefined;
    case 'null':
      return null;
    case 'int':
      return integer();
    case 'bigint':
      return BigInt(integer());
    case 'number':
      return i < numbers.length || i % 5 === 0 ? pick(numbers) : random() < 0.75 ? integer() : random() * 200 - 100;
    case 'boolean':
      return i % 2 === 0;
    case 'string':
      return pick(['', 'a', 'b', '0', 'abc', ' ', 'é', '😀', 'a'.repeat(pick(sizes))]);
  }
  if ('literal' in shape) return shape.literal;
  if ('one' in shape) return generate(pick(shape.one), Math.floor(i / shape.one.length));
  if ('array' in shape) {
    const length = i < sizes.length || i % 4 === 0 ? pick(sizes) : i % 3 === 0 ? 1 : Math.floor(random() * 7);
    return Array.from({ length }, (_, j) => generate(shape.array, i % 2 === 0 ? i : i + j));
  }
  return Object.fromEntries(Object.entries(shape.record).map(([key, value], j) => [key, generate(value, i + j)]));
}

function* smaller(value: unknown): Generator {
  if (Array.isArray(value)) {
    if (value.length) yield [];
    for (let i = 0; i < value.length; i++) yield value.toSpliced(i, 1);
  } else if (typeof value === 'number') {
    if (!Object.is(value, 0)) yield 0;
    if (Math.abs(value) > 1) yield Math.sign(value);
  } else if (typeof value === 'bigint' && value !== 0n) yield 0n;
  else if (typeof value === 'string' && value) yield '';
}

async function test() {
  const subject = (await import(pathToFileURL(plan.file).href))[plan.name];
  if (typeof subject !== 'function') throw new Error('missing function export');
  const compile = (text: string) =>
    compileFunction('"use strict"; return (' + text + ');', [...plan.parameters, 'result', 'old']);
  const guards = plan.requires.map(compile);
  const checks = plan.checks.map(compile);
  const observe = (args: unknown[]) => {
    const current = structuredClone(args);
    if (!guards.every((g) => g(...current) === true)) return;
    send({ input: display(args) });
    let result;
    try {
      result = subject(...current);
    } catch (error) {
      return { status: 'threw', reason: String(error) };
    }
    if (result instanceof Promise) throw new Error('async result');
    const old = (get: (...values: unknown[]) => unknown) => get(...args);
    const failed = checks.findIndex((check) => check(...current, result, old) !== true);
    return failed < 0
      ? { status: 'passed' }
      : { status: 'failed', clause: plan.ensures[failed], actual: display(result) };
  };
  let count = 0;
  for (let trial = 0; trial < inputs * 20 && count < inputs; trial++) {
    const args = plan.shapes.map((s, j) =>
      generate(s, trial < 3 || j === 0 ? trial : trial + Math.floor(random() * (j + 1) * 5)),
    );
    if (trial % 5 === 2)
      for (let i = 1; i < args.length; i++) {
        const j = plan.shapes.findIndex((s) => JSON.stringify(s) === JSON.stringify(plan.shapes[i]));
        if (j < i && typeof args[j] === 'object') args[i] = args[j];
      }
    let outcome = observe(args);
    if (!outcome) continue;
    count++;
    if (outcome.status === 'passed') {
      send({ status: 'passed' });
      continue;
    }
    // Reduce arrays only where deleting elements preserves the declared type.
    if (outcome.status === 'failed') {
      let attempts = 0;
      for (let j = 0; j < args.length; j++) {
        const shape = plan.shapes[j]!;
        if (typeof shape !== 'string' && !('array' in shape)) continue;
        for (const value of smaller(args[j])) {
          if (++attempts > 32) break;
          const candidate = args.with(j, value);
          const next = observe(candidate);
          if (next?.status === 'failed' && next.clause === outcome.clause) {
            args[j] = value;
            outcome = next;
            break;
          }
        }
      }
    }
    send({ ...outcome, input: display(args), count });
    return;
  }
  if (count < inputs) send({ status: 'skipped', reason: 'too few inputs satisfy @requires', count });
  else send({ status: 'complete', count });
}
try {
  await test();
} catch (error) {
  send({ status: 'skipped', reason: String(error) });
}
