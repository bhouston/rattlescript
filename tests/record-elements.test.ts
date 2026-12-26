import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-record-elements-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(source: string, ext = 'ts') {
  const path = join(dir, `case${count++}.${ext}`);
  writeFileSync(path, source);
  return path;
}
const imports = `import { ensures, forall, invariant, requires, type int, type uint8 } from '@rattlescript/core';\n`;
const types = `type Item = { readonly id: int; readonly price: int };
type U = { readonly kind: 'a'; readonly n: uint8; readonly id: int } | { readonly kind: 'b'; readonly s: string; readonly id: int };
type V = { readonly kind: 'a'; readonly n: int; readonly id: int } | { readonly kind: 'b'; readonly s: string; readonly id: int };
function nOfA(a: { readonly kind: 'a'; readonly n: uint8 }): int { ensures((r: int) => r === a.n); return a.n; }
function sizeOf(us: readonly U[]): int { ensures((r: int) => r === us.length); return us.length; }
`;
const load = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));

/**
 * A function whose contract holds for all inputs, or one that `breaks` gives an input against: JavaScript for the list
 * of arguments. Two elements there can be one object.
 */
interface Case {
  name: string;
  params: string;
  result: string;
  requires?: string;
  ensures: string;
  body: string;
  breaks?: string;
}

/**
 * The cases named `right` verify. Each one named `wrong` fails with a counterexample, and its input meets the
 * precondition in Node and then breaks the postcondition there or throws.
 */
async function run(cases: Case[]) {
  const checked = cases.map(
    ({ name, params, result, requires, ensures, body }) =>
      `export function ${name}(${params}): ${result} { ${requires ? `requires(${requires}); ` : ''}ensures((r: ${result}) => ${ensures}); ${body.replaceAll('\n', ' ')} }`,
  );
  const report = await verify([save(imports + types + checked.join('\n'))]);
  // Each function is on a line of its own.
  const first = (imports + types).split('\n').length;
  const names = cases.map(({ name }) => name);
  expect(report.verified.filter((name) => names.includes(name))).toEqual(
    names.filter((name) => name.startsWith('right')),
  );
  const wrong = cases.filter(({ name }) => name.startsWith('wrong'));
  for (const { name } of wrong) {
    const found = report.diagnostics.find((d) => d.line === first + names.indexOf(name));
    expect(found, name).toHaveProperty('counterexample');
  }
  // The contract is ordinary code there: the clauses are functions beside the one that they describe.
  const stubs = `const requires = (..._: unknown[]) => {}, ensures = requires, invariant = requires;
const forall = (from: number, to: number, f: (i: number) => boolean) => { for (let i = from; i < to; i++) if (!f(i)) return false; return true; };
type int = number; type uint8 = number;\n`;
  const beside = wrong.map(
    ({ name, params, result, requires, ensures, breaks }) => `export const ${name}$args = (): unknown[] => ${breaks};
export function ${name}$pre(${params}): boolean { return ${requires ?? 'true'}; }
export function ${name}$post(r: ${result}, ${params}): boolean { return ${ensures}; }`,
  );
  const { outputText } = ts.transpileModule(stubs + types + checked.join('\n') + '\n' + beside.join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  });
  const module = await load(outputText);
  for (const { name } of wrong) {
    const args = module[name + '$args']();
    expect(module[name + '$pre'](...args), name + ' precondition').toBe(true);
    let holds: boolean;
    try {
      holds = module[name + '$post'](module[name](...args), ...args);
    } catch {
      holds = false;
    }
    expect(holds, name + ' postcondition').toBe(false);
  }
  return report;
}

const items = 'items: readonly Item[]';
const one = '{ id: 1, price: 2 }';
/** `[o, o]`: one object twice. */
const twice = `(() => { const o = ${one}; return [[o, o]]; })()`;
/** Two objects with equal fields. */
const twins = `[[${one}, ${one}]]`;

test('the examples of the issue verify, and wrong contracts for them break in Node', async () => {
  await run([
    {
      name: 'rightById',
      params: `${items}, id: int`,
      result: 'Item | undefined',
      ensures: 'r === undefined ? items.every((it) => it.id !== id) : r.id === id && items.includes(r)',
      body: 'return items.find((it) => it.id === id);',
    },
    {
      // The first match by index, so no earlier element matches.
      name: 'rightFirst',
      params: `${items}, id: int`,
      result: 'int',
      ensures: 'r === items.findIndex((it) => it.id === id)',
      body: 'const hit = items.find((it) => it.id === id); return hit === undefined ? -1 : items.indexOf(hit);',
    },
    {
      name: 'wrongById',
      params: `${items}, id: int`,
      result: 'Item | undefined',
      ensures: 'r !== undefined',
      body: 'return items.find((it) => it.id === id);',
      breaks: '[[], 1]',
    },
    {
      // Two objects match. The result is the first one, and only the same object is equal to it.
      name: 'wrongLast',
      params: `${items}, id: int`,
      result: 'Item | undefined',
      ensures: 'r === undefined || r === items[items.length - 1]',
      body: 'return items.find((it) => it.id === id);',
      breaks: `[${twins}[0], 1]`,
    },
    {
      name: 'rightCheap',
      params: items,
      result: 'readonly Item[]',
      ensures: 'r.every((it) => it.price < 10 && items.includes(it)) && r.length <= items.length',
      body: 'return items.filter((it) => it.price < 10);',
    },
    {
      name: 'wrongCheap',
      params: items,
      result: 'readonly Item[]',
      ensures: 'r.length === items.length',
      body: 'return items.filter((it) => it.price < 10);',
      breaks: '[[{ id: 1, price: 20 }]]',
    },
    {
      name: 'wrongCheapSome',
      params: items,
      result: 'readonly Item[]',
      ensures: 'r.length > 0',
      body: 'return items.filter((it) => it.price < 10);',
      breaks: '[[]]',
    },
    {
      name: 'rightSame',
      params: items,
      result: 'boolean',
      requires: 'items.length > 1',
      ensures: '!r || (items[0].id === items[1].id && items[0].price === items[1].price)',
      body: 'return items[0] === items[1];',
    },
    {
      name: 'rightSameTwice',
      params: items,
      result: 'boolean',
      requires: 'items.length > 1 && items[0] === items[1]',
      ensures: 'r',
      body: 'return items[1] === items[0];',
    },
    {
      // Equal fields do not make two objects the same one.
      name: 'wrongSameFields',
      params: items,
      result: 'boolean',
      requires: 'items.length > 1',
      ensures: 'r === (items[0].id === items[1].id && items[0].price === items[1].price)',
      body: 'return items[0] === items[1];',
      breaks: twins,
    },
    {
      // One object can be in an array twice.
      name: 'wrongNeverSame',
      params: items,
      result: 'boolean',
      requires: 'items.length > 1',
      ensures: '!r',
      body: 'return items[0] === items[1];',
      breaks: twice,
    },
  ]);
}, 120_000);

test('includes and indexOf look for an element by identity', async () => {
  const xs = 'xs: readonly Item[]';
  await run([
    {
      name: 'rightHas',
      params: xs,
      result: 'boolean',
      requires: 'xs.length > 0',
      ensures: 'r',
      body: 'return xs.includes(xs[0]);',
    },
    {
      // An index outside the array gives undefined, which no element is.
      name: 'rightHasAt',
      params: `${xs}, i: int`,
      result: 'boolean',
      ensures: 'r === (0 <= i && i < xs.length)',
      body: 'return xs.includes(xs[i]);',
    },
    {
      name: 'wrongHasAt',
      params: `${xs}, i: int`,
      result: 'boolean',
      ensures: 'r',
      body: 'return xs.includes(xs[i]);',
      breaks: '[[], 0]',
    },
    {
      name: 'wrongHasTwin',
      params: `${xs}, ys: readonly Item[]`,
      result: 'boolean',
      requires: 'xs.length === 1 && ys.length === 1 && xs[0].id === ys[0].id && xs[0].price === ys[0].price',
      ensures: 'r',
      body: 'return xs.includes(ys[0]);',
      breaks: `[[${one}], [${one}]]`,
    },
    {
      name: 'wrongHasOther',
      params: `${xs}, ys: readonly Item[]`,
      result: 'boolean',
      requires: 'xs.length === 1 && ys.length === 1',
      ensures: '!r',
      body: 'return xs.includes(ys[0]);',
      breaks: `(() => { const o = ${one}; return [[o], [o]]; })()`,
    },
    {
      // The first position of an object that is there twice.
      name: 'rightFirstOf',
      params: xs,
      result: 'int',
      requires: 'xs.length > 2 && xs[0] === xs[2]',
      ensures: 'r === 0',
      body: 'return xs.indexOf(xs[2]);',
    },
    {
      name: 'rightWhere',
      params: `${xs}, i: int`,
      result: 'int',
      ensures: 'r === -1 ? i < 0 || i >= xs.length : 0 <= r && r <= i && xs[r] === xs[i]',
      body: 'return xs.indexOf(xs[i]);',
    },
    {
      name: 'wrongWhere',
      params: xs,
      result: 'int',
      requires: 'xs.length > 1',
      ensures: 'r === 1',
      body: 'return xs.indexOf(xs[1]);',
      breaks: twice,
    },
    {
      name: 'rightFound',
      params: `${xs}, id: int`,
      result: 'int',
      ensures: 'r === xs.findIndex((x) => x.id === id)',
      body: 'return xs.indexOf(xs.find((x) => x.id === id)!);',
    },
    {
      name: 'rightKept',
      params: xs,
      result: 'boolean',
      ensures: 'r',
      body: 'const cheap = xs.filter((x) => x.price < 10); return cheap.length === 0 || (xs.includes(cheap[0]) && xs[xs.indexOf(cheap[0])].price < 10);',
    },
    {
      name: 'wrongKept',
      params: xs,
      result: 'boolean',
      ensures: 'r',
      body: 'const cheap = xs.filter((x) => x.price < 10); return cheap.length === 0 || xs.indexOf(cheap[0]) === 0;',
      breaks: '[[{ id: 1, price: 20 }, { id: 2, price: 5 }]]',
    },
  ]);
}, 120_000);

/** A search for the element with the lowest price, with the comparison that replaces the one so far. */
const loop = (replace: string) => `let best = xs[0];
for (let i = 1; i < xs.length; i++) {
  invariant(1 <= i && i <= xs.length);
  invariant(best !== undefined && xs.includes(best));
  invariant(forall(0, i, (k) => best.price <= xs[k].price));
  if (${replace}) best = xs[i];
}
return best;`;

test('a let holds an element, and an assignment gives it another one of the same array', async () => {
  const xs = 'xs: readonly Item[]';
  await run([
    {
      name: 'rightCheapest',
      params: xs,
      result: 'Item',
      requires: 'xs.length > 0',
      ensures: 'xs.every((x) => r.price <= x.price) && xs.includes(r)',
      body: loop('xs[i].price < best.price'),
    },
    {
      name: 'wrongCheapest',
      params: xs,
      result: 'Item',
      requires: 'xs.length > 0',
      ensures: 'xs.every((x) => r.price <= x.price)',
      body: loop('xs[i].price > best.price'),
      breaks: '[[{ id: 1, price: 1 }, { id: 2, price: 2 }]]',
    },
    {
      // The checker finds the invariant that the position stays inside the array.
      name: 'rightLowest',
      params: xs,
      result: 'int',
      requires: 'xs.length > 0',
      ensures: 'xs.some((x) => x.price === r)',
      body: 'let best = xs[0]; for (const x of xs) if (x.price < best.price) best = x; return best.price;',
    },
    {
      // A const keeps the object that the let had.
      name: 'rightSwap',
      params: xs,
      result: 'boolean',
      requires: 'xs.length > 1',
      ensures: 'r',
      body: 'let a = xs[0]; const b = a; a = xs[1]; return b === xs[0] && a === xs[1] && b.id === xs[0].id;',
    },
    {
      name: 'wrongSwap',
      params: xs,
      result: 'boolean',
      requires: 'xs.length > 1',
      ensures: 'r',
      body: 'let a = xs[0]; a = xs[1]; return a === xs[0];',
      breaks: `[[${one}, { id: 3, price: 4 }]]`,
    },
    {
      name: 'rightUnset',
      params: `${xs}, id: int`,
      result: 'int',
      ensures: 'r === -1 || r === id',
      body: 'let hit = xs.find((x) => x.id === id); if (xs.length > 3) hit = undefined; if (hit === undefined) return -1; return hit.id;',
    },
    {
      name: 'wrongUnset',
      params: `${xs}, id: int`,
      result: 'int',
      ensures: 'r === id',
      body: 'let hit = xs.find((x) => x.id === id); if (xs.length > 1) hit = undefined; return hit!.id;',
      breaks: `[${twins}[0], 1]`,
    },
    {
      // A callback has the object that the name has at the call.
      name: 'rightCaptured',
      params: xs,
      result: 'boolean',
      requires: 'xs.length > 1',
      ensures: 'r',
      body: 'let a = xs[0]; const was = xs.some((x) => x === a); a = xs[1]; return was && xs.indexOf(a) <= 1;',
    },
    {
      name: 'wrongCaptured',
      params: xs,
      result: 'boolean',
      requires: 'xs.length > 1',
      ensures: 'r',
      body: 'let a = xs[0]; const at = xs.indexOf(a); a = xs[1]; return at === 1;',
      breaks: `[[${one}, { id: 3, price: 4 }]]`,
    },
    {
      name: 'rightLast',
      params: xs,
      result: 'Item | undefined',
      ensures: 'xs.length === 0 ? r === undefined : r === xs[xs.length - 1]',
      body: 'let last = xs[0]; for (let i = 0; i < xs.length; i++) { invariant(0 <= i && i <= xs.length); invariant(i === 0 ? last === xs[0] : last === xs[i - 1]); last = xs[i]; } return last;',
    },
    {
      name: 'wrongLast',
      params: xs,
      result: 'Item | undefined',
      ensures: 'r === xs[0]',
      body: 'let last = xs[0]; for (let i = 0; i < xs.length; i++) { invariant(0 <= i && i <= xs.length); last = xs[i]; } return last;',
      breaks: `[[${one}, { id: 3, price: 4 }]]`,
    },
  ]);
}, 180_000);

const a = (n: number) => `{ kind: 'a', n: ${n}, id: 1 }`;

test('the elements can have a union of object types with a tag', async () => {
  const us = 'us: readonly U[]';
  const vs = 'vs: readonly V[]';
  const report = await run([
    {
      // The range of uint8 holds for the elements that have the field.
      name: 'rightFirstN',
      params: us,
      result: 'int',
      requires: 'us.length > 0',
      ensures: '0 <= r && r <= 255 && (us[0].kind !== "a" || r === us[0].n)',
      body: 'const u = us[0]; if (u.kind === "a") return u.n; return 0;',
    },
    {
      name: 'wrongFirstN',
      params: us,
      result: 'int',
      requires: 'us.length > 0',
      ensures: 'r === 0',
      body: 'const u = us[0]; if (u.kind === "a") return u.n; return 0;',
      breaks: `[[${a(5)}]]`,
    },
    {
      name: 'rightShared',
      params: us,
      result: 'int',
      requires: 'us.length > 0',
      ensures: 'r === us[0].id',
      body: 'return us[0].id;',
    },
    {
      name: 'rightFind',
      params: us,
      result: 'U | undefined',
      ensures: 'r === undefined ? us.every((u) => u.kind !== "a") : r.kind === "a" && r.n <= 255',
      body: 'return us.find((u) => u.kind === "a");',
    },
    {
      name: 'wrongFind',
      params: us,
      result: 'U | undefined',
      ensures: 'r === undefined || r.kind === "b"',
      body: 'return us.find((u) => u.kind === "a");',
      breaks: `[[${a(1)}]]`,
    },
    {
      name: 'rightFilter',
      params: us,
      result: 'readonly U[]',
      ensures: 'r.every((u) => u.kind === "a" && u.n > 3 && us.includes(u))',
      body: 'return us.filter((u) => u.kind === "a" && u.n > 3);',
    },
    {
      name: 'wrongFilter',
      params: us,
      result: 'readonly U[]',
      ensures: 'r.every((u) => u.kind === "b")',
      body: 'return us.filter((u) => u.kind === "a" && u.n > 3);',
      breaks: `[[${a(4)}]]`,
    },
    {
      name: 'rightSum',
      params: us,
      result: 'int',
      requires: 'us.length < 1000',
      ensures: '0 <= r && r <= 255 * us.length',
      body: 'return us.reduce((s, u, i) => { invariant(0 <= s && s <= 255 * i); return u.kind === "a" ? s + u.n : s; }, 0);',
    },
    {
      name: 'wrongSum',
      params: us,
      result: 'int',
      requires: 'us.length < 1000',
      ensures: '0 <= r && r <= 254 * us.length',
      body: 'return us.reduce((s, u, i) => { invariant(0 <= s && s <= 255 * i); return u.kind === "a" ? s + u.n : s; }, 0);',
      breaks: `[[${a(255)}]]`,
    },
    {
      // A switch on the tag reads the fields of each member.
      name: 'rightSwitch',
      params: `${us}, i: int`,
      result: 'int',
      requires: '0 <= i && i < us.length',
      ensures: 'r >= 0',
      body: 'const u = us[i]; switch (u.kind) { case "a": return u.n; case "b": return u.s.length; }',
    },
    {
      // The same object has the same tag.
      name: 'rightSameTag',
      params: us,
      result: 'boolean',
      requires: 'us.length > 1 && us[0] === us[1]',
      ensures: 'r',
      body: 'return us[0].kind === us[1].kind;',
    },
    {
      name: 'wrongSameTag',
      params: us,
      result: 'boolean',
      requires: 'us.length > 1 && us[0].kind === us[1].kind && us[0].id === us[1].id',
      ensures: 'r',
      body: 'return us[0] === us[1];',
      breaks: `[[{ kind: 'b', s: '', id: 1 }, { kind: 'b', s: '', id: 1 }]]`,
    },
    {
      // An element with the tag is an argument for a parameter of that member, and the array for one of the union.
      name: 'rightPassed',
      params: us,
      result: 'int',
      requires: 'us.length > 0',
      ensures: 'r <= 255 + us.length',
      body: 'const u = us[0]; return (u.kind === "a" ? nOfA(u) : 0) + sizeOf(us);',
    },
    {
      // The elements of the result have the range that its type gives them.
      name: 'rightNarrowed',
      params: vs,
      result: 'readonly U[]',
      requires: 'vs.every((v) => v.kind !== "a" || (0 <= v.n && v.n <= 255))',
      ensures: 'r.every((u) => u.kind !== "a" || u.n <= 255)',
      body: 'return vs;',
    },
    {
      name: 'wrongWide',
      params: vs,
      result: 'readonly V[]',
      ensures: 'r.every((u) => u.kind !== "a" || u.n <= 255)',
      body: 'return vs;',
      breaks: `[[${a(300)}]]`,
    },
    {
      name: 'wrongStale',
      params: `${us}, id: int`,
      result: 'int',
      ensures: 'r <= 255',
      body: 'const hit = us.find((u) => u.id === id); if (hit === undefined) return 0; return hit.kind === "a" ? hit.n : 300;',
      breaks: `[[{ kind: 'b', s: '', id: 3 }], 3]`,
    },
  ]);
  // A counterexample shows only the fields that the tag gives an element.
  const shown = report.diagnostics.at(-1)?.counterexample?.us;
  expect(shown).toMatch(/\{ kind: "b", id: [^,]+, s: [^,]+ \}/);
}, 240_000);

test('a result type or an argument cannot give a field of a union a narrower range', async () => {
  const report = await verify([
    save(`${imports}${types}
function takes(us: readonly U[]): int { ensures((r: int) => r === us.length); return us.length; }
export function narrows(vs: readonly V[]): readonly U[] { return vs; }
export function passes(vs: readonly V[]): int { return takes(vs); }
export function proved(vs: readonly V[]): int {
  requires(vs.every((v) => v.kind !== 'a' || (0 <= v.n && v.n <= 255)));
  return takes(vs);
}`),
  ]);
  expect(report.verified).toEqual(expect.arrayContaining(['takes', 'proved']));
  expect(report.verified).not.toContain('narrows');
  expect(report.verified).not.toContain('passes');
  expect(report.diagnostics.map((d) => d.message)).toEqual(
    expect.arrayContaining(['Return type invariant failed: uint8', 'Precondition failed calling takes']),
  );
}, 60_000);

test('JavaScript with JSDoc types has the same forms', async () => {
  const report = await verify([
    save(
      `/** @import { int, uint8 } from '@rattlescript/core' */
/** @typedef {{ readonly kind: 'a', readonly n: uint8 } | { readonly kind: 'b', readonly s: string }} U */
/** @typedef {{ readonly id: int, readonly price: int }} Item */

/**
 * @param {readonly U[]} us
 * @returns {int}
 * @ensures 0 <= result && result <= 255
 */
export function rightFirstN(us) {
  for (const u of us) if (u.kind === 'a') return u.n;
  return 0;
}
/**
 * @param {readonly U[]} us
 * @returns {int}
 * @ensures result === 0
 */
export function wrongFirstN(us) {
  for (const u of us) if (u.kind === 'a') return u.n;
  return 0;
}
/**
 * @param {readonly Item[]} items
 * @param {int} i
 * @returns {int}
 * @ensures result === -1 || items[result] === items[i]
 */
export function rightWhere(items, i) {
  return items.indexOf(items[i]);
}
/**
 * @param {readonly Item[]} items
 * @returns {int}
 * @requires items.length > 0
 * @ensures items.some((it) => it.price === result)
 */
export function rightLowest(items) {
  let best = items[0];
  for (const it of items) if (it.price < best.price) best = it;
  return best.price;
}
/**
 * @param {readonly Item[]} items
 * @returns {boolean}
 * @requires items.length > 1
 * @ensures result
 */
export function wrongTwins(items) {
  let a = items[0];
  a = items[1];
  return a !== items[0];
}`,
      'js',
    ),
  ]);
  expect(report.verified).toEqual(['rightFirstN', 'rightWhere', 'rightLowest']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringMatching(/^Postcondition failed/),
    'Postcondition failed',
  ]);
  for (const d of report.diagnostics) expect(d).toHaveProperty('counterexample');
}, 60_000);

const sameArray = 'a can only get another object of the array that its first one is from';
test.each([
  ['return xs.includes({ id: 1, price: 2 }) ? 1 : 2;', 'Expected an object of an array here'],
  ['return xs.includes(p) ? 1 : 2;', 'Expected an object of an array here'],
  ['return xs.includes(xs[0], 1) ? 1 : 2;', 'A start position is unsupported'],
  ['return xs.indexOf(xs[0], 1);', 'A start position is unsupported'],
  ['return xs.lastIndexOf(xs[0]);', 'Array method lastIndexOf is unsupported on an array of objects'],
  ['let a = xs[0]; a = ys[0]; return a.id;', sameArray],
  ['let a = xs[0]; const zs = xs.filter((x) => x.price < 3); a = zs[0]; return a.id;', sameArray],
  ['let a = xs[0]; a = { id: 1, price: 2 }; return a.id;', sameArray],
  ['let a = xs[0]; a = p; return a.id;', sameArray],
  ['let a = xs[0]; a ??= xs[1]; return a.id;', 'Unsupported statement'],
  ['let zs = xs.slice(1); return zs.length;', 'Array locals must be const'],
  ['let { id } = xs[0]; return id;', 'Names for the fields of an object must be const'],
  ['const u = us[0]; return (u as { readonly kind: "a"; readonly n: uint8 }).n;', 'Unsupported expression'],
  ['const u = us[0]; return "n" in u ? u.n : 0;', 'The operator in is supported only for a lookup table'],
  ['return ms[0].kind === "a" ? ms[0].v : 0;', 'In a union, give this field the same scalar type in each member'],
  ['return ts[0].tags.length;', 'An array in a field is unsupported. Give the function the array as a parameter'],
  ['return ts[0].tags[0].length;', 'An array in a field is unsupported. Give the function the array as a parameter'],
])('%s is rejected', async (body, message) => {
  const report = await verify([
    save(`${imports}${types}
type M = { readonly kind: 'a'; readonly v: int } | { readonly kind: 'b'; readonly v: string };
type T = { readonly id: int; readonly tags: readonly string[] };
export function f(xs: readonly Item[], ys: readonly Item[], us: readonly U[], ms: readonly M[], ts: readonly T[], p: Item): int {
  requires(xs.length > 1 && ys.length > 0 && us.length > 0 && ms.length > 0 && ts.length > 0);
  ${body}
}`),
  ]);
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test.each([
  ['xs: readonly ({ readonly a: int } | { readonly b: int })[]', 'A union of object types needs a tag'],
  ['xs: readonly (U | null)[]', 'Elements that are objects cannot be null or undefined'],
])('the elements %s are rejected', async (params, message) => {
  const report = await verify([save(`${imports}${types}export function f(${params}): int { return xs.length; }`)]);
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test('a field with an array does not stop a function that reads other fields', async () => {
  const report = await verify([
    save(`${imports}type T = { readonly id: int; readonly tags: readonly string[] };
export function ids(ts: readonly T[]): readonly int[] {
  ensures((r: readonly int[]) => r.length === ts.length && r.every((id, i) => id === ts[i].id));
  return ts.map((t) => t.id);
}`),
  ]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['ids']);
});

/** An element can be the same object as a parameter that a function writes to, so the two do not go together. */
test('a function that changes an object, or calls one that does, takes no array of objects', async () => {
  const report = await verify([
    save(`${imports}type Box = { id: int; price: int };
/** @ensures box.id === 3 */
export function mark(box: Box): void { box.id = 3; }
export function own(xs: readonly Box[], box: Box): int {
  requires(xs.length > 0 && xs[0].id === 1);
  ensures((r: int) => r === 1);
  box.id = 3;
  return xs[0].id;
}
export function called(xs: readonly Box[], box: Box): int {
  requires(xs.length > 0 && xs[0].id === 1);
  ensures((r: int) => r === 1);
  mark(box);
  return xs[0].id;
}
export function element(xs: readonly Box[]): int {
  requires(xs.length > 0 && xs[0].id === 1);
  ensures((r: int) => r === 1);
  let first = xs[0];
  mark(first);
  first = xs[0];
  return first.id;
}
export function written(xs: readonly Box[]): int {
  requires(xs.length > 0);
  let first = xs[0];
  first.id = 3;
  return first.id;
}`),
  ]);
  expect(report.verified).toEqual(['mark']);
  const messages = report.diagnostics.map((d) => d.message);
  expect(messages.filter((m) => m.startsWith('In a function that takes an object which can change'))).toHaveLength(3);
  expect(messages.join('\n')).toContain('is changed here, but a checked function can only read it');
}, 60_000);

/** An implementation of the function that the package below declares. */
function sum(xs: readonly { v: bigint }[]) {
  if (!xs.every((x) => x.v >= 0n)) throw new RangeError('precondition');
  return xs.reduce((s, x) => s + x.v, 0n);
}

function project(declarations: string, main: string) {
  const root = join(dir, `project${count++}`);
  mkdirSync(join(root, 'node_modules/acme'), { recursive: true });
  writeFileSync(join(root, 'node_modules/acme/package.json'), '{ "name": "acme", "types": "index.d.ts" }');
  writeFileSync(join(root, 'node_modules/acme/index.d.ts'), declarations);
  const file = join(root, 'main.ts');
  writeFileSync(file, main);
  return file;
}

test('a function of a package takes an array of objects that it cannot change', async () => {
  const declarations = `export interface Line { readonly v: bigint; readonly q: number }
/**
 * @requires xs.every((x) => x.v >= 0n)
 * @ensures result >= 0n
 * @ensures xs.length > 0 || result === 0n
 */
export declare function sum(xs: readonly Line[]): bigint;
`;
  const report = await verify([
    project(
      declarations,
      `import { sum, type Line } from 'acme';
/** @requires xs.every((x) => x.v >= 0n)
 *  @ensures result >= 0n */
export function right(xs: readonly Line[]): bigint { return sum(xs); }
/** @ensures result === 0n */
export function rightNone(xs: readonly Line[]): bigint { const none = xs.filter((x) => false); return sum(none); }
/** @ensures result >= 0n */
export function wrongNoProof(xs: readonly Line[]): bigint { return sum(xs); }
/** @requires xs.every((x) => x.v >= 0n)
 *  @ensures result > 0n */
export function wrongTooMuch(xs: readonly Line[]): bigint { return sum(xs); }`,
    ),
  ]);
  expect(report.verified).toEqual(['right', 'rightNone']);
  expect(report.diagnostics).toMatchObject([
    { line: 8, message: 'Precondition failed calling acme.sum' },
    { line: 10, message: 'Postcondition failed' },
  ]);
  for (const d of report.diagnostics) expect(d).toHaveProperty('counterexample');
  // A sum that meets the contract of the package breaks both in Node.
  expect(() => sum([{ v: -1n }])).toThrow('precondition');
  expect(sum([]) > 0n).toBe(false);
}, 60_000);

test.each([
  ['xs: readonly { v: bigint }[]', 'it can change the field v of an object in xs. Only readonly fields are supported'],
  [
    'xs: readonly { readonly p: { x: bigint } }[]',
    'it can change the field p.x of an object in xs. Only readonly fields are supported',
  ],
  ['xs: { readonly v: bigint }[]', 'it can change the array xs. Only readonly array parameters are supported'],
  ['xs: readonly { readonly v: bigint; readonly w: string | number }[]', 'A field with different scalar types'],
  ['xs: readonly { readonly v: bigint; readonly tags: readonly string[] }[]', 'An array in a field is unsupported'],
  [
    "xs: readonly ({ readonly kind: 'a'; readonly v: bigint } | { readonly kind: 'b' })[]",
    'A union of object types is supported only as the whole type',
  ],
])('a function of a package cannot take %s', async (params, message) => {
  const report = await verify([
    project(
      `/** @ensures result >= 0n */\nexport declare function sum(${params}): bigint;\n`,
      `import { sum } from 'acme';\nexport function f(x: bigint): bigint { sum(x as never); return x; }`,
    ),
  ]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test('a method of a class takes no array of objects', async () => {
  const report = await verify([
    save(
      `/** @typedef {{ readonly id: number, readonly price: number }} Item */
export class Cart {
  /**
   * @param {readonly Item[]} items
   * @returns {number}
   * @requires items.length > 0
   * @ensures result === items[0].id
   */
  first(items) {
    return items[0].id;
  }
}`,
      'js',
    ),
  ]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain('Arrays of Item are unsupported here');
});
