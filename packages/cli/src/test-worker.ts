// Invoked only by the explicit test command. Keep the report separate from project stdout.
import { readFileSync, writeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { compileFunction } from 'node:vm';
import { inspect } from 'node:util';
import { numbersWithin } from '@verifyscript/core/generated-inputs';
import type { Plan, Shape } from './test-plan.js';

const { plan, seed, inputs }: { plan: Plan; seed: number; inputs: number } = JSON.parse(readFileSync(0, 'utf8'));
const send = (event: object) => writeSync(3, JSON.stringify(event) + '\n');
const display = (value: unknown) =>
  inspect(value, {
    customInspect: false,
    depth: null,
    breakLength: Infinity,
    maxArrayLength: null,
    maxStringLength: null,
  });
// Two independently generated records can have the same display. Preserve shared references in witnesses.
function input(args: unknown[]) {
  const shared = args.flatMap((value, i) => {
    const j = args.indexOf(value);
    return value !== null && typeof value === 'object' && j < i
      ? [`${plan.parameters[i]} === ${plan.parameters[j]}`]
      : [];
  });
  return display(args) + (shared.length ? ' (' + shared.join(', ') + ')' : '');
}
let state = seed;
const random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32;
const integer = () => Math.floor(random() * 201) - 100;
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
const numbers = [0, -1, 1, -0, NaN, Infinity, -Infinity, 0.5, -0.5, ...plan.bounds, ...integers];
const bigints = [
  ...new Set([
    ...integers.map(BigInt),
    ...plan.bigints.flatMap((text) => {
      const n = BigInt(text);
      return [n, n - 1n, n + 1n];
    }),
  ]),
];
const sizes = [...new Set([0, 1, 2, 3, ...integers.filter((n) => n > 3 && n <= 256)])];
const strings = [
  ...new Set(['', 'a', 'b', '0', 'abc', ' ', 'é', '😀', ...plan.strings, ...sizes.map((n) => 'a'.repeat(n))]),
];
function generate(shape: Shape, i: number): unknown {
  const pick = <T>(values: T[]) => values[i % values.length]!;
  // Revisit the boundary values even after the initial sweep. A narrow precondition
  // may rule out the entire random range and still admit some of these values.
  const boundary = <T>(values: T[]) =>
    i < values.length ? values[i] : random() < 0.5 ? values[Math.floor(random() * values.length)] : undefined;
  switch (shape) {
    case 'undefined':
      return undefined;
    case 'null':
      return null;
    case 'int':
      return boundary(integers) ?? integer();
    case 'bigint':
      return boundary(bigints) ?? BigInt(integer());
    case 'number':
      return boundary(numbers) ?? (random() < 0.75 ? integer() : random() * 200 - 100);
    case 'boolean':
      return i % 2 === 0;
    case 'string':
      return pick(strings);
  }
  if ('literal' in shape) return shape.literal;
  if ('bigint' in shape) return BigInt(shape.bigint);
  if ('one' in shape) return generate(pick(shape.one), Math.floor(i / shape.one.length));
  if ('array' in shape) {
    const length = boundary(sizes) ?? (i % 3 === 0 ? 1 : Math.floor(random() * 7));
    return Array.from({ length }, (_, j) => generate(shape.array, i % 2 === 0 ? i : i + j));
  }
  return Object.fromEntries(Object.entries(shape.record).map(([key, value], j) => [key, generate(value, i + j)]));
}

function* smaller(value: unknown, shape: Shape): Generator {
  if (typeof shape === 'object') {
    if ('array' in shape && Array.isArray(value)) {
      if (value.length) yield [];
      for (let i = 0; i < value.length; i++) yield value.toSpliced(i, 1);
      for (let i = 0; i < value.length; i++)
        for (const item of smaller(value[i], shape.array)) yield value.with(i, item);
    } else if ('record' in shape && value && typeof value === 'object') {
      for (const [key, type] of Object.entries(shape.record))
        for (const item of smaller((value as Record<string, unknown>)[key], type)) yield { ...value, [key]: item };
    }
    // A literal union or an optional type need not admit the smaller value.
    return;
  }
  if (typeof value === 'number') {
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
    send({ input: input(args) });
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
  const numeric: string[] = [];
  const whole = new Set<string>();
  const setters: ((args: unknown[], value: number) => void)[] = [];
  function collect(shape: Shape, name: string, j: number, path: string[]) {
    if (typeof shape === 'object' && 'record' in shape) {
      for (const [key, field] of Object.entries(shape.record))
        if (!key.includes('.')) collect(field, name + '.' + key, j, [...path, key]);
    } else if (shape === 'number' || shape === 'int') {
      numeric.push(name);
      if (shape === 'int' || plan.integers.includes(name)) whole.add(name);
      setters.push((args, value) => {
        if (!path.length) args[j] = value;
        else {
          let record = args[j] as Record<string, unknown>;
          for (const key of path.slice(0, -1)) record = record[key] as Record<string, unknown>;
          record[path.at(-1)!] = value;
        }
      });
    }
  }
  plan.shapes.forEach((shape, j) => collect(shape, plan.parameters[j]!, j, []));
  const within = plan.limits.length && numeric.length ? numbersWithin(numeric, plan.limits, whole, seed) : null;
  for (let trial = 0; trial < inputs * 20 && count < inputs; trial++) {
    const args = plan.shapes.map((s, j) =>
      generate(s, trial < 3 || j === 0 ? trial : trial + Math.floor(random() * (j + 1) * 5)),
    );
    if (trial % 5 === 2)
      for (let i = 1; i < args.length; i++) {
        const j = plan.shapes.findIndex((s) => JSON.stringify(s) === JSON.stringify(plan.shapes[i]));
        if (j < i && typeof args[j] === 'object') args[i] = args[j];
      }
    // The other trials keep values such as NaN and those of the literals.
    if (within && trial % 4) for (const [k, value] of within().entries()) setters[k]!(args, value);
    let outcome = observe(args);
    if (!outcome) continue;
    count++;
    if (outcome.status === 'passed') {
      send({ status: 'passed' });
      continue;
    }
    // Retry a reduction from the new witness until no candidate preserves the same failure.
    if (outcome.status === 'failed') {
      let attempts = 0;
      for (let j = 0; j < args.length; j++) {
        const shape = plan.shapes[j]!;
        retry: while (attempts < 32) {
          for (const value of smaller(args[j], shape)) {
            if (++attempts > 32) break;
            const candidate = args.with(j, value);
            const next = observe(candidate);
            if (next?.status === 'failed' && next.clause === outcome.clause) {
              args[j] = value;
              outcome = next;
              continue retry;
            }
          }
          break;
        }
      }
    }
    send({ ...outcome, input: input(args), count });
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
