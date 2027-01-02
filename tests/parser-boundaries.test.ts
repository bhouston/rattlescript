import ts from 'typescript';
import { expect, test, vi } from 'vitest';
import { assert, decreases, ensures, invariant, requires } from '../packages/core/src/annotations.js';
import { contractEdits } from '../packages/core/src/contract-expression.js';
import { annotate } from '../packages/core/src/jsdoc.js';
import { checkNumericBindings, withNumericTypes } from '../packages/core/src/jsdoc-numeric.js';
import { parse } from '../packages/core/src/syntax.js';

test('static guarantees and termination measures have no runtime effects', () => {
  const predicate = vi.fn(() => false);
  expect(ensures(predicate)).toBeUndefined();
  expect(predicate).not.toHaveBeenCalled();
  expect(decreases(-1n)).toBeUndefined();
});

test.each([
  ['__verifyscript_assert(true);', 'Reserved or escaped identifier'],
  [String.raw`const \u0061 = 1;`, 'Reserved or escaped identifier'],
  ['type Age = object where valid;', 'Expected type Name = scalar where predicate;'],
  ['type Age = number where valid; type Age = number where older;', 'Expected type Name = scalar where predicate;'],
  ['function f() ensures true; {}', 'Expected a function contract after an explicit return type'],
  ['function f(): [int, int] ensures true; {}', 'Expected a function contract after an explicit return type'],
  ['function f(): void requires true; assert true; {}', 'Misplaced contract clause'],
  ['function f(): void requires true;', 'Expected a block following the contract'],
])('rejects invalid native syntax %s', (text, message) => {
  expect(parse('f.vts', text)).toMatchObject({ file: 'f.vts', line: 1, message });
});

test('does not rewrite a partial implication during parser recovery', () => {
  expect(contractEdits('implies(x,')).toEqual([]);
});

test('distinguishes detached markers from text in comments and strings', () => {
  expect(annotate('f.js', '// See @requires\nconst s = "// @requires true";')).toBeUndefined();
  expect(annotate('f.js', '/* @ensures false */ function f() {}')).toMatchObject({
    message: expect.stringContaining('ignored in an ordinary comment'),
  });
  expect(annotate('f.js', '/** @requires true */')).toMatchObject({
    message: expect.stringContaining('top-level function'),
  });
  expect(annotate('f.js', '/** @requires true */ function f(__verifyscript_js_arg) {}')).toMatchObject({
    message: 'Reserved JSDoc helper identifier',
  });
  expect(annotate('f.js', 'function f( {', { project: true })).toMatchObject({
    line: 1,
    message: expect.stringContaining('expected'),
  });
});

test('generated wrapper diagnostics map to the named tag, body diagnostics stay outside the clause', () => {
  const input = '/** @ensures ok: result > 0 */ function f(){return 1;}';
  const parsed = annotate('f.js', input);
  if (!parsed || 'message' in parsed) throw new Error('Expected a JSDoc projection');
  const original = (token: string) => {
    expect(parsed.text).toContain(token);
    return parsed.original({ file: 'f.js', line: 1, column: parsed.text.indexOf(token) + 1, message: 'invalid' });
  };
  for (const token of ['__verifyscript_js_ensures', ');']) {
    expect(original(token)).toMatchObject({ column: input.indexOf('@ensures') + 1, clause: 'ok' });
  }
  expect(original('return 1')).toEqual({
    file: 'f.js',
    line: 1,
    column: input.indexOf('return 1') + 1,
    message: 'invalid',
  });
});

test.each([
  'import * as uint8 from "./other.js";',
  'import { other as uint8 } from "./other.js";',
  'import uint8 from "./other.js";',
  '/** @import { uint8 } from "./other.js" */',
  '/** @callback uint8 */',
  'class uint8 {}',
])('never replaces numeric names bound by %s', (input) => {
  const source = ts.createSourceFile('f.js', input, ts.ScriptTarget.ES2022, true);
  expect(withNumericTypes(source)).toBe(source);
  expect(() => checkNumericBindings('f.js', '/** @type {uint8} */ let x;', [source])).toThrow(
    'Shadowed numeric type uint8',
  );
  expect(() => checkNumericBindings('f.js', '/** @type {int} */ let x;', [source])).not.toThrow();
});

test('runtime guards allow satisfied checks and flag broken invariants', () => {
  expect(() => {
    requires(true);
    assert(true);
    invariant(true);
  }).not.toThrow();
  expect(() => invariant(false)).toThrow('Loop invariant failed');
});
