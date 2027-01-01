---
title: Patterns that do not verify
sidebar_label: Patterns that do not verify
description: Code patterns that stop a proof, and how to write the same thing so that it verifies.
---

# Patterns that do not verify

VerifyScript refuses a proof if other code may break it. Some common patterns hide from the check what they store, even if they work in your program. This page shows how to write them so that the check can follow.

A proof about a field needs every store to that field to fit its type. So the error often appears in a function that is correct, and its message names the line of the store. **Change the code at the line that the message names.** One store can stop many functions.

The results below are those of `vsc check` in a project. It proves the functions with a contract and looks for stores in all the others. If you name a file, as in `vsc check size.ts`, it also tries to prove the functions without a contract.

## A generic copy with a changed key

`copy as T` says that the object still has the type `T`, although any key may have a new value.

```ts title="Does not verify"
export interface Size {
  width: number;
}
export function withValue<T extends object>(source: T, key: string, value: unknown): T {
  const copy: Record<string, unknown> = { ...source };
  copy[key] = value;
  return copy as T;
}
/** @ensures typeof result === 'number' */
export function widthOf(size: Size): number {
  return size.width;
}
```

Name the field that changes:

```ts title="Verifies"
export interface Size {
  width: number;
}
export function withWidth(source: Size, width: number): Size {
  return { ...source, width };
}
/** @ensures typeof result === 'number' */
export function widthOf(size: Size): number {
  return size.width;
}
```

## A helper that merges values of type `any`

The helper can store any value under any key of the object that it gets. `Object.assign(options, patch)` with a `patch` of type `Record<string, unknown>` has the same problem.

```ts title="Does not verify"
export interface Options {
  limit: number;
}
export function merge(target: any, patch: any): void {
  for (const key in patch) target[key] = patch[key];
}
export function change(options: Options): void {
  merge(options, { limit: 'none' });
}
/** @ensures typeof result === 'number' */
export function limitOf(options: Options): number {
  return options.limit;
}
```

Build the object from its fields, with a default for each one:

```ts title="Verifies"
export interface Options {
  limit: number;
}
export function complete(given: { limit?: number }): Options {
  return { limit: given.limit ?? 10 };
}
/** @ensures typeof result === 'number' */
export function limitOf(options: Options): number {
  return options.limit;
}
```

If the keys are not known in advance, keep the values in a `Map`.

## A spread that can replace a default with `undefined`

For `{ x: undefined }`, the spread replaces the `0`. TypeScript allows that value for `x?: number` unless you set `exactOptionalPropertyTypes`.

```ts title="Does not verify"
export interface Point {
  x: number;
}
export function place(given: { x?: number }): Point {
  return { x: 0, ...given };
}
/** @ensures typeof result === 'number' */
export function left(point: Point): number {
  return point.x;
}
```

Write the default after the spread:

```ts title="Verifies"
export interface Point {
  x: number;
}
export function place(given: { x?: number }): Point {
  return { ...given, x: given.x ?? 0 };
}
/** @ensures typeof result === 'number' */
export function left(point: Point): number {
  return point.x;
}
```

## A check that a later call can undo

TypeScript still takes `meter.last` for a number after the call of `reset`.

```ts title="Does not verify"
export interface Meter {
  last: number | null;
}
export interface Shown {
  value: number;
}
function reset(meter: Meter): void {
  meter.last = null;
}
export function show(meter: Meter, shown: Shown): void {
  if (meter.last === null) return;
  reset(meter);
  shown.value = meter.last;
}
/** @ensures typeof result === 'number' */
export function valueOf(shown: Shown): number {
  return shown.value;
}
```

Read the field once into a constant. Check and store the constant:

```ts title="Verifies"
export interface Meter {
  last: number | null;
}
export interface Shown {
  value: number;
}
function reset(meter: Meter): void {
  meter.last = null;
}
export function show(meter: Meter, shown: Shown): void {
  const last = meter.last;
  if (last === null) return;
  reset(meter);
  shown.value = last;
}
/** @ensures typeof result === 'number' */
export function valueOf(shown: Shown): number {
  return shown.value;
}
```

## An assertion that hides a missing value

`pop` returns `undefined` for an empty array, and `!` only hides that from TypeScript.

```ts title="Does not verify"
export class Queue {
  private items: number[] = [];
  private last: number = 0;
  put(item: number): void {
    this.items.push(item);
  }
  take(): void {
    this.last = this.items.pop()!;
  }
  /** @ensures typeof result === 'number' */
  latest(): number {
    return this.last;
  }
}
```

Give a default:

```ts title="Verifies"
export class Queue {
  private items: number[] = [];
  private last: number = 0;
  put(item: number): void {
    this.items.push(item);
  }
  take(): void {
    this.last = this.items.pop() ?? 0;
  }
  /** @ensures typeof result === 'number' */
  latest(): number {
    return this.last;
  }
}
```

## A cast of data from outside

A cast does not test the value, so parsed data can hold anything.

```ts title="Does not verify"
export interface Item {
  count: number;
}
export function parse(text: string): Item {
  const data: unknown = JSON.parse(text);
  return { count: (data as { count: unknown }).count as number };
}
/** @ensures typeof result === 'number' */
export function countOf(item: Item): number {
  return item.count;
}
```

Test the value, and use the one that you tested:

```ts title="Verifies"
export interface Item {
  count: number;
}
export function parse(count: unknown): Item {
  if (typeof count !== 'number') throw new Error('count is not a number');
  return { count };
}
/** @ensures typeof result === 'number' */
export function countOf(item: Item): number {
  return item.count;
}
```

## An element of an `any[]`

TypeScript lets an element of the type `any` go into every field.

```ts title="Does not verify"
export interface Point {
  x: number;
}
export function setLast(data: any[], out: Point): void {
  out.x = data[data.length - 1];
}
/** @ensures typeof result === 'number' */
export function left(point: Point): number {
  return point.x;
}
```

Read the element once into a constant and test that. `Number(data[0])` works too:

```ts title="Verifies"
export interface Point {
  x: number;
}
export function setLast(data: any[], out: Point): void {
  const last = data[data.length - 1];
  if (typeof last === 'number') out.x = last;
}
/** @ensures typeof result === 'number' */
export function left(point: Point): number {
  return point.x;
}
```

## A setter for every key

A caller can use the union `'width' | 'name'` for `K`. Then TypeScript accepts a name as the `value` for `width`.

```ts title="Does not verify"
export interface Size {
  width: number;
  name: string;
}
export function put<K extends keyof Size>(size: Size, key: K, value: Size[K]): void {
  size[key] = value;
}
/** @ensures typeof result === 'number' */
export function widthOf(size: Size): number {
  return size.width;
}
```

Write a function for each field. A setter for every key verifies if all the fields have the same type:

```ts title="Verifies"
export interface Size {
  width: number;
  name: string;
}
export function setWidth(size: Size, width: number): void {
  size.width = width;
}
/** @ensures typeof result === 'number' */
export function widthOf(size: Size): number {
  return size.width;
}
```

## A dictionary as options

TypeScript accepts a `Record<string, unknown>` for a type with only optional members, and does not compare their types.

```ts title="Does not verify"
export interface Options {
  limit?: number;
}
/** @ensures typeof result === 'number' */
export function limitOf(options: Options): number {
  return options.limit ?? 10;
}
export function start(config: Record<string, unknown>): number {
  return limitOf(config);
}
```

Test the members that you need and put them in a new object:

```ts title="Verifies"
export interface Options {
  limit?: number;
}
/** @ensures typeof result === 'number' */
export function limitOf(options: Options): number {
  return options.limit ?? 10;
}
export function start(config: Record<string, unknown>): number {
  const limit = config.limit;
  return limitOf(typeof limit === 'number' ? { limit } : {});
}
```

## A field shared by metadata and options

Even without a call in this file, a caller can pass `image().metadata` to `limitOf`. All the options are optional, so TypeScript accepts the dictionary. The result is the string `"none"`.

```ts title="Does not verify"
export interface Options {
  limit?: number;
}
/** @ensures typeof result === 'number' */
export function limitOf(options: Options): number {
  return options.limit ?? 10;
}
export function image(): { metadata: Record<string, unknown> } {
  return { metadata: { limit: 'none' } };
}
```

Declare the type of the shared field. TypeScript can now see that the metadata is incompatible with the options and rejects the call.

```ts title="Verifies"
export interface Options {
  limit?: number;
}
/** @ensures typeof result === 'number' */
export function limitOf(options: Options): number {
  return options.limit ?? 10;
}
export function image(): { metadata: { limit: string } } {
  return { metadata: { limit: 'none' } };
}
```

## A type guard that refuses values of its type

`value is number` also says that the value is **not** a number if the guard returns `false`. That is wrong for `-1`, `0.5` and `NaN` here.

```ts title="Does not verify"
export function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}
/** @ensures result >= 0 */
export function countOf(value: unknown): number {
  return isCount(value) ? value : 0;
}
```

Return a `boolean`, and say in the contract what it means:

```ts title="Verifies"
/** @ensures result === (Number.isInteger(value) && value >= 0) */
export function isCount(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}
/** @ensures result >= 0 */
export function countOf(value: unknown): number {
  return typeof value === 'number' && isCount(value) ? value : 0;
}
```

## A constructor that shares `this` too early

`register` can read `width` before the constructor sets it.

```ts title="Does not verify"
export class Panel {
  width: number;
  constructor(register: (panel: Panel) => void) {
    register(this);
    this.width = 100;
  }
  /** @ensures typeof result === 'number' */
  size(): number {
    return this.width;
  }
}
```

Set every field first:

```ts title="Verifies"
export class Panel {
  width: number;
  constructor(register: (panel: Panel) => void) {
    this.width = 100;
    register(this);
  }
  /** @ensures typeof result === 'number' */
  size(): number {
    return this.width;
  }
}
```

## More

- [Common rejections](supported/rejections.md) lists other messages and what to write.
- [Rejected methods and trusted fields](classes/rejected.md) has the exact rules for stores, and their limits.
- [What you still have to trust](verification.md#what-you-still-have-to-trust) lists what the check does not cover.
