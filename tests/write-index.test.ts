import type { Fn } from '../packages/ir/src/ir.js';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { written as arrayTarget } from '../packages/core/src/array-reads.js';
import { changed, fieldChanges, placesOf } from '../packages/core/src/field-types.js';
import { writesOf } from '../packages/core/src/write-index.js';
import { namedWrites } from '../packages/core/src/module-writes.js';
import { written as objectTarget } from '../packages/core/src/object-writes.js';
import { strictStores } from '../packages/core/src/strict-stores.js';
import { changesArgument } from '../packages/core/src/local-functions.js';
import { changes } from '../packages/core/src/outside-stores.js';
import { writesOf as earlyWrites } from '../packages/core/src/early-reads.js';
import { assigned } from '../packages/core/src/untrusted.js';

// Every pass sees the same writer. Most of the helpers classify writes before a type-specific
// policy decides whether to refuse a proof. The strict and trusted checks make the decision here.
// A dash is a question with no applicable syntax, such as a direct access in Object.assign.
const direct = {
  binding: true,
  arrayTarget: true,
  object: true,
  module: true,
  typed: true,
  early: true,
  strict: true,
  change: true,
  outside: true,
  trusted: true,
};
const contents = {
  ...direct,
  binding: false,
  arrayTarget: false,
  object: false,
  module: false,
  typed: false,
  early: false,
};
const reflection = { ...direct, binding: '-', arrayTarget: '-', object: false, change: '-' };
const pattern = { ...direct, typed: false };
const cases = [
  // A numeric literal agrees with the field type, so strict mode can accept it.
  ['o.x = 1', 'assignment', { ...direct, strict: false }],
  ['o.x += 1', 'assignment', direct],
  // An update cannot state a field type. Neither can a pattern or loop target.
  ['o.x++', 'update', pattern],
  ['--o.x', 'update', pattern],
  ['[o.x] = xs', 'pattern', pattern],
  ['({k: o.x = 1} = obj)', 'pattern', pattern],
  ['[...o.x] = xs', 'pattern', pattern],
  // The object lowering helper asks only for assignments and updates.
  ['for (o.x of xs) {}', 'loop', { ...pattern, object: false }],
  ['for (o.x in obj) {}', 'loop', { ...pattern, object: false }],
  // A deletion removes the field but cannot put a new value or callback in it.
  ['delete o.x', 'delete', { ...pattern, object: false, binding: false, early: false }],
  // A change to the contents preserves the binding and property. Index assignment still has a left side.
  ['o.x[0] = 1', 'assignment', { ...contents, object: true }],
  ['o.x.push(1)', 'container', contents],
  ['o.x.splice(0, 1, 2)', 'container', contents],
  ['o.x.fill(1)', 'container', contents],
  ['o.x.unshift(...[1])', 'container', contents],
  ['Array.prototype.push.call(o.x, 1)', 'container', contents],
  ['Array.prototype.push.apply(o.x, [1])', 'container', contents],
  ['Reflect.apply(Array.prototype.push, o.x, [1])', 'container', contents],
  ['o.x.set(k, 1)', 'container', contents],
  ['o.x.add(1)', 'container', contents],
  // The operation supplies a property name without writing an access expression.
  ["Reflect.set(o, 'x', 1)", 'reflection', reflection],
  ["Object.defineProperty(o, 'x', {value:1})", 'reflection', reflection],
  ['Object.defineProperties(o, {x:{value:1}})', 'reflection', reflection],
  ['Object.assign(o,{x:1})', 'reflection', reflection],
  // For indirect reflection the field checks defer to their separate type-aware alias pass.
  ['Object.assign.call(null,o,{x:1})', 'reflection', { ...reflection, typed: false, outside: false, early: false }],
  [
    "Reflect.apply(Reflect.set,null,[o,'x',1])",
    'reflection',
    { ...reflection, typed: false, outside: false, early: false },
  ],
] as const;

test.each(cases)('write inventory and pass decisions for %s', (source, kind, expected) => {
  // A nested method named add can also be a user method. The trust check asks for the library owner.
  const collection =
    source === 'o.x.add(1)' ? '{ x: Set<number> }' : source === 'o.x.set(k, 1)' ? '{ x: Map<string, number> }' : 'any';
  const file = ts.createSourceFile(
    'write.ts',
    `function mutate(o: ${collection}) { ${source} }`,
    ts.ScriptTarget.ESNext,
    true,
  );
  const options: ts.CompilerOptions = { lib: collection === 'any' ? [] : ['lib.es2015.collection.d.ts'], types: [] };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (path, ...args) => (path === file.fileName ? file : read(path, ...args));
  const checker = ts.createProgram([file.fileName], options, host).getTypeChecker();
  const fn = file.statements[0]!;
  if (!ts.isFunctionDeclaration(fn)) throw new Error('Expected fixture function');
  const index = writesOf(file);
  expect(writesOf(file)).toBe(index);
  expect(index.list.map((write) => write.kind)).toEqual([kind]);
  let access: ts.Expression | undefined;
  let lowered = false;
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && node.getText() === 'o.x') access = node;
    if (objectTarget(node)) lowered = true;
    ts.forEachChild(node, visit);
  };
  visit(file);
  const stores = fieldChanges(file);
  expect(fieldChanges(file)).toBe(stores);
  const check = strictStores(() => [file]);
  expect({
    binding: access ? assigned(access) : '-',
    arrayTarget: access ? arrayTarget(access) : '-',
    object: lowered,
    module: namedWrites(file).properties.has('x'),
    typed: placesOf(file).has('x'),
    change: access ? changed(access) : '-',
    outside: stores.some((store) => changes(store, 'x', checker)),
    early: earlyWrites(file, checker).has('x'),
    strict: !!check({ heap: [{ name: 'x', sort: 'number' }] } as Fn),
    trusted: changesArgument(fn, checker),
  }).toEqual(expected);
});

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
