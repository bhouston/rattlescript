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

// A positive write classification refuses the assumption that the location is untouched.
// Later type and alias checks may still justify a proof. Strict stores and changesArgument
// give actual policy decisions. A missing expression cannot be queried by a target predicate.
const refuse = (reason: string) => ({ expected: true, reason });
const accept = (reason: string) => ({ expected: false, reason });
const irrelevant = { expected: '-', reason: 'no field access expression to inspect' };
const direct = {
  binding: refuse('assignment to an access'),
  arrayTarget: refuse('the access is a write target'),
  object: refuse('the operation updates an object'),
  module: refuse('a write names x'),
  typed: refuse('the field can carry a type annotation'),
  early: refuse('a named property can receive a value'),
  strict: refuse('an indirect write, computed result or call needs checking'),
  change: refuse('the field can change'),
  outside: refuse('the write reaches the named field'),
  trusted: refuse('an argument can change'),
};
const contents = {
  ...direct,
  binding: accept('the binding is unchanged'),
  arrayTarget: accept('the access supplies a receiver'),
  object: accept('no assignment or update expression'),
  module: accept('the named property itself is unchanged'),
  typed: accept('no type declaration on a content write'),
  early: accept('the named property gets no new value'),
};
const reflection = {
  ...direct,
  binding: irrelevant,
  arrayTarget: irrelevant,
  change: irrelevant,
  object: accept('reflection uses a call'),
};
const pattern = { ...direct, typed: accept('only a simple assignment declares a type') };
const indirect = {
  ...reflection,
  typed: accept('no declared type on the adapter'),
  outside: accept('handled separately by the indirect store check'),
  early: accept('the call has no direct x definition'),
};
const definition = {
  ...reflection,
  object: accept('a definition is not an assignment'),
  module: accept('a new class declares its own field'),
  early: accept('the initializer is a literal, not a callback'),
  strict: accept('a numeric literal matches the declared field sort'),
  trusted: accept('a new class does not write its enclosing argument'),
};
const noInsertion = {
  ...contents,
  change: accept('no new element supplied'),
  outside: accept('no inserted value to check for a narrower type'),
};
const cases = [
  ['class Box { x=1 }', 'definition', definition],
  [
    'class Box { constructor(public x:number){} }',
    'definition',
    {
      ...definition,
      typed: accept('a parameter property uses the parameter declaration'),
      strict: refuse('the parameter has no literal initializer'),
      early: accept('a parameter property has no named initializer'),
    },
  ],
  ["o['x'] = 1", 'assignment', direct],
  [
    'o[k] = 1',
    'assignment',
    {
      ...direct,
      module: accept('an unknown key is recorded separately'),
      typed: accept('a type declaration needs a known key'),
      outside: accept('checked separately as a computed store'),
      early: accept('an unknown key cannot identify a named initializer'),
    },
  ],
  ...['??=', '||=', '&&=', '*='].map((op) => [`o.x ${op} 1`, 'assignment', direct] as const),
  ['const assign=Object.assign; assign(o,{x:1})', 'reflection', reflection],
  [
    "Reflect.deleteProperty(o,'x')",
    'reflection',
    { ...indirect, outside: accept('a delete stores no new value'), typed: accept('a delete cannot declare a type') },
  ],
  ["Object.defineProperty.apply(null,[o,'x',{value:1}])", 'reflection', indirect],
  ...['pop()', 'shift()', 'sort()', 'reverse()', 'copyWithin(0,1)', 'delete(k)', 'clear()'].map(
    (method) => [`o.x.${method}`, 'container', noInsertion] as const,
  ),
  ['o.x.getOrInsert(k, 1)', 'container', contents],
  ['o.x.getOrInsertComputed(k, () => 1)', 'container', contents],
  ['const push = Array.prototype.push; push.call(o.x,1)', 'container', contents],
  ['o.x.push(...[1])', 'container', contents],
  ["o.x['push'](1)", 'container', contents],
  // A numeric literal agrees with the field type, so strict mode can accept it.
  ['o.x = 1', 'assignment', { ...direct, strict: accept('the literal matches the numeric sort') }],
  ['o.x += 1', 'assignment', direct],
  // An update cannot state a field type. Neither can a pattern or loop target.
  ['o.x++', 'update', pattern],
  ['--o.x', 'update', pattern],
  ['[o.x] = xs', 'pattern', pattern],
  ['({k: o.x = 1} = obj)', 'pattern', pattern],
  ['[...o.x] = xs', 'pattern', pattern],
  // The object lowering helper asks only for assignments and updates.
  ['for (o.x of xs) {}', 'loop', { ...pattern, object: accept('a loop target is not an assignment expression') }],
  ['for (o.x in obj) {}', 'loop', { ...pattern, object: accept('a loop target is not an assignment expression') }],
  // A deletion removes the field but cannot put a new value or callback in it.
  [
    'delete o.x',
    'delete',
    {
      ...pattern,
      object: accept('a delete is neither an update nor an assignment'),
      binding: accept('deleting a property assigns no value'),
      early: accept('a delete cannot store a callback'),
    },
  ],
  // A change to the contents preserves the binding and property. Index assignment still has a left side.
  ['o.x[0] = 1', 'assignment', { ...contents, object: refuse('the element assignment updates the object') }],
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
  ['Object.assign.call(null,o,{x:1})', 'reflection', indirect],
  ["Reflect.apply(Reflect.set,null,[o,'x',1])", 'reflection', indirect],
] as const;

test.each(cases)('write inventory and pass decisions for %s', (source, kind, expected) => {
  // A nested method named add can also be a user method. The trust check asks for the library owner.
  const collection =
    source === 'o.x.add(1)'
      ? '{ x: Set<number> }'
      : /^o\.x\.(set|clear|delete|getOrInsert|getOrInsertComputed)\(/.test(source)
        ? '{ x: Map<string, number> }'
        : 'any';
  const file = ts.createSourceFile(
    'write.ts',
    `function mutate(o: ${collection}) { ${source} }`,
    ts.ScriptTarget.ESNext,
    true,
  );
  const options: ts.CompilerOptions = {
    lib: collection === 'any' ? [] : ['lib.es2015.collection.d.ts', 'lib.esnext.collection.d.ts'],
    types: [],
  };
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
    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      ['o.x', "o['x']", 'o[k]'].includes(node.getText())
    )
      access = node;
    if (objectTarget(node)) lowered = true;
    ts.forEachChild(node, visit);
  };
  visit(file);
  const stores = fieldChanges(file);
  expect(fieldChanges(file)).toBe(stores);
  const check = strictStores(() => [file]);
  const actual = {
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
  };
  for (const key of Object.keys(actual) as (keyof typeof actual)[]) {
    const decision = expected[key];
    expect(actual[key], `${key}: ${decision.reason}`).toBe(decision.expected);
  }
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
