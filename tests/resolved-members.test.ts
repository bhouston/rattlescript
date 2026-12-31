import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  [
    `interface Props { readonly bounds?: { readonly width: number; readonly height: number } }
  /** @ensures target: implies(bounds === undefined, result === 1) */
  export function subject(bounds: Props['bounds'], size: number): number {
    return bounds === undefined || bounds.width !== size ? 1 : 2;
  }`,
    'implies(bounds === undefined, result === 1)',
  ],
  [
    `type Result<T> = { value: T; rest: string } | null;
  /** @ensures target: (result === null) === (text === '') */
  export function subject(text: string): Result<number> {
    if (text === '') return null;
    return { value: 1, rest: text.slice(1) };
  }`,
    "(result === null) === (text === '')",
  ],
  [
    `type Shape = { readonly kind: 'dot'; readonly x: number } | { readonly kind: 'text'; readonly text: string }
  /** @ensures target: result === node.text.length */
  export function subject(node: Extract<Shape, {kind:'text'}>): number { return node.text.length }`,
    'result === node.text.length',
  ],
  [
    `type Rule = { hour: number }
  /** @ensures result === null || result.hour === hour */
  export function parse(hour: number): Rule | null { return hour >= 0 ? { hour } : null }
  /** @ensures target: Object.is(result, rule.hour) */
  export function subject(rule: NonNullable<ReturnType<typeof parse>>): number { return rule.hour }`,
    'Object.is(result, rule.hour)',
  ],
  [
    `type Shape = readonly { readonly name: string; readonly size: number }[]
  /** @ensures target: Object.is(result, size) */
  export function subject({ size }: Shape[number]): number { return size; }`,
    'Object.is(result, size)',
  ],
])('recover a record for %s', async (source, property) => {
  await expectProofPair({ source, property, replacement: `!(${property})`, witness: {} });
});
