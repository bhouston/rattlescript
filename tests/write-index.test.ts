import type { Fn } from '../packages/ir/src/ir.js';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { written as arrayTarget } from '../packages/core/src/array-reads.js';
import { changed, fieldChanges, placesOf } from '../packages/core/src/field-types.js';
import { writesOf } from '../packages/core/src/write-index.js';
import { namedWrites } from '../packages/core/src/module-writes.js';
import { written as objectTarget } from '../packages/core/src/object-writes.js';
import { strictStores } from '../packages/core/src/strict-stores.js';
import { assigned } from '../packages/core/src/untrusted.js';

// Each row changes o.x or its contents. A true cell means the pass treats the operation as a
// write (for strict stores, refuses a proof about a number). A dash means the operation lacks
// the syntax the pass asks about. The rows separate changes to a binding, a field and its contents.
const cases = [
  // source, kind, binding, array target, object lowering, module property, typed place, strict
  ['o.x = 1', 'assignment', true, true, true, true, true, false],
  ['o.x += 1', 'assignment', true, true, true, true, true, true],
  ['o.x++', 'update', true, true, true, true, false, true],
  ['delete o.x', 'delete', false, true, false, true, false, true],
  ['[o.x] = xs', 'pattern', true, true, true, true, false, true],
  ['({k: o.x = 1} = obj)', 'pattern', true, true, true, true, false, true],
  ['for (o.x of xs) {}', 'loop', true, true, false, true, false, true],
  ['for (o.x in obj) {}', 'loop', true, true, false, true, false, true],
  ['o.x[0] = 1', 'assignment', false, false, true, false, false, true],
  ['o.x.push(1)', 'container', false, false, false, false, false, true],
  ['Array.prototype.push.call(o.x, 1)', 'container', false, false, false, false, false, true],
  ['Reflect.apply(Array.prototype.push, o.x, [1])', 'container', false, false, false, false, false, true],
  ['o.x.set(k, 1)', 'container', false, false, false, false, false, true],
  ['o.x.add(1)', 'container', false, false, false, false, false, true],
  ["Reflect.set(o, 'x', 1)", 'reflection', '-', '-', false, true, true, true],
  ["Object.defineProperty(o, 'x', {value:1})", 'reflection', '-', '-', false, true, true, true],
  ['Object.defineProperties(o, {x:{value:1}})', 'reflection', '-', '-', false, true, true, true],
  ['Object.assign(o,{x:1})', 'reflection', '-', '-', false, true, true, true],
] as const;

test.each(cases)(
  'write inventory and pass decisions for %s',
  (source, kind, binding, array, object, module, typed, strict) => {
    const file = ts.createSourceFile('test.ts', source, ts.ScriptTarget.ESNext, true);
    const index = writesOf(file);
    expect(writesOf(file)).toBe(index);
    expect(index.list.some((w) => w.kind === kind)).toBe(true);
    let access: ts.Expression | undefined;
    let lowered = false;
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAccessExpression(node) && node.getText() === 'o.x') access = node;
      if (objectTarget(node)) lowered = true;
      ts.forEachChild(node, visit);
    };
    visit(file);
    expect(access ? assigned(access) : '-').toBe(binding);
    expect(access ? arrayTarget(access) : '-').toBe(array);
    expect(lowered).toBe(object);
    expect(namedWrites(file).properties.has('x')).toBe(module);
    expect(placesOf(file).has('x')).toBe(typed);
    if (access) expect(changed(access)).toBe(true);
    expect(fieldChanges(file)).toBe(fieldChanges(file));
    expect(fieldChanges(file).some((w) => w.key === 'x')).toBe(true);
    const check = strictStores(() => [file]);
    expect(!!check({ heap: [{ name: 'x', sort: 'number' }] } as Fn)).toBe(strict);
  },
);

test('the inventory keeps computed keys, aliases, argument adapters and values separate', () => {
  const file = ts.createSourceFile(
    'test.ts',
    `
    class Box { x = 1; }
    const def = Object.defineProperty;
    def(o, 'x', {value: 2});
    Reflect.set.call(null, a, k, 3, b);
    Object.assign.apply(null, [o, {x:4}]);
    Reflect.apply(Array.prototype.splice, xs, [0, 1, ...[5]]);
    o[k] = 6;
    ({ [o.key]: o.value = o.fallback } = src);
    o.comment;
  `,
    ts.ScriptTarget.ESNext,
    true,
  );
  const writes = writesOf(file).list.map((w) => [
    w.kind,
    w.object?.getText(),
    w.key ?? w.keyExpression?.getText(),
    w.value?.getText(),
    w.via,
  ]);
  expect(writes).toEqual([
    ['definition', 'class Box { x = 1; }', 'x', '1', undefined],
    ['reflection', 'o', 'x', '2', 'alias'],
    ['reflection', 'b', 'k', '3', 'call'],
    ['reflection', 'o', 'x', '4', 'apply'],
    ['container', 'xs', undefined, '5', 'Reflect.apply'],
    ['assignment', 'o', 'k', '6', undefined],
    ['pattern', 'o', 'value', undefined, undefined],
  ]);
  expect(placesOf(file).has('comment')).toBe(true);
  expect(fieldChanges(file).some((change) => change.key === 'comment')).toBe(false);
});
