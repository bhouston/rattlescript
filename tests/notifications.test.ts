import ts from 'typescript';
import { notification, isNotification } from '../packages/core/src/notifications.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-notification-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
const effect = '@requires preservesState( this.notify )';
let index = 0;
async function check(methods: string, callback = 'notify() {}') {
  const path = join(dir, 'vector' + ++index + '.js');
  writeFileSync(
    path,
    `class Vector {
    x = 0;
    ${callback}
    ${methods}
  }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

const update = `
  /** @param {number} n
   * ${effect}
   * @ensures result === this
   * @ensures Object.is(this.x,n)
   */
  set(n) { this.x = n; this.notify(); return this; }
`;
const reset = `
  /** ${effect}
   * @ensures Object.is(this.x,0)
   */
  reset() { return this.set(0); }
`;

test.each(['void', 'Vector'])(
  'a call of an empty method needs the requirement in a method that returns %s',
  async (type) => {
    const methods = update.replace(effect, `@returns {${type}}`);
    const body =
      type === 'void' ? methods.replace('return this;', '').replace('@ensures result === this', '') : methods;
    expect((await check(body)).verified).toEqual([]);
    expect((await check(body.replace('this.notify();', ''))).verified).toEqual(['Vector.set']);
  },
);

test('the caller explicitly assumes the same notification preserves state', async () => {
  const report = await check(update + reset);
  expect(report).toEqual({ verified: ['Vector.set', 'Vector.reset'], diagnostics: [] });
  const wrong = await check(update + reset.replace('set(0)', 'set(1)'));
  expect(wrong.diagnostics[0]).toMatchObject({ message: 'Postcondition failed' });
});

test.each([
  update.replace(effect, ''),
  update + reset.replace(effect, ''),
  update.replace('this.notify();', 'this.notify(1);'),
  update.replace('this.notify();', 'this.notify(); this.x = n;'),
  update.replace('this.notify();', 'this.notify = n; this.notify();'),
  update.replace('this.notify();', 'this.notify?.();'),
  update.replace('this.notify();', 'this.other();'),
  update.replace('this.notify )', 'unknown.notify )'),
  update +
    reset.replace('reset()', 'reset(v)').replace('this.set(0)', 'v.set(0)').replace('/**', '/** @param {Vector} v\n *'),
])('rejects undeclared, unsupported or unpropagated notifications: %s', async (methods) => {
  expect((await check(methods)).diagnostics.length).toBeGreaterThan(0);
});

test.each(['notify(){ this.x = 9; }', 'notify(x){}', 'async notify(){}', 'static notify(){}', ''])(
  'requires an empty synchronous placeholder: %s',
  async (callback) => {
    expect((await check(update, callback)).diagnostics[0].message).toMatch(/placeholder/);
  },
);

test.each(['*notify(){}', 'notify(){} notify(){}', 'notify = () => {};', '/** @requires true */\n notify(){}'])(
  'rejects an ambiguous or contracted placeholder: %s',
  async (callback) => {
    const report = await check(update, callback);
    expect(report.verified).not.toContain('Vector.set');
    expect(report.diagnostics.some((d) => d.message.includes('placeholder'))).toBe(true);
  },
);

test('requires a matching field grant when forwarding a notification', async () => {
  const grant = '@requires writesOnly(this.notify, this.version)';
  const source = update.replace(effect, grant) + reset.replace(effect, grant);
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace('this.version', 'this.other'))).diagnostics[0]?.message).toContain(
    'same notification permissions',
  );
});

test('rejects duplicate and multiline notification permissions', async () => {
  expect((await check(update.replace(effect, effect + '\n * ' + effect))).diagnostics[0]?.message).toContain(
    'just one notification contract',
  );
  expect(
    (await check(update.replace('@requires preserves', '@requires\n * preserves'))).diagnostics[0]?.message,
  ).toContain('single-line notification');
});

test.each([
  ['get version(){return 0;} notify(){}', 'ordinary numeric'],
  ['notify(){const receiver=other; receiver.version=2;}', 'captured receiver'],
])('rejects a write grant used through a getter or foreign receiver %s', async (callback, reason) => {
  const source = update.replace(effect, '@requires writesOnly(this.notify, this.version)');
  expect((await check(source, callback)).diagnostics[0]?.message).toContain(reason);
});

test('object literal methods cannot assume a notification contract', () => {
  const file = ts.createSourceFile('callback.js', `const obj={\n${update}\n};`, ts.ScriptTarget.Latest, true);
  const decl = file.statements.filter(ts.isVariableStatement)[0].declarationList.declarations[0].initializer!;
  if (!ts.isObjectLiteralExpression(decl)) throw Error('Expected an object fixture');
  const method = decl.properties.filter(ts.isMethodDeclaration)[0];
  expect(() => notification(method, new Set(), 'this')).toThrow(/class notification/);
  const assignment = method.body!.statements[0];
  if (!ts.isExpressionStatement(assignment)) throw Error('Expected an assignment');
  expect(isNotification(method.body!.statements, assignment, 'notify')).toBe(false);
});
