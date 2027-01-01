import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { dom } from './platforms.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-page-state-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Param = [type: string, name: string];
const context: Param = ['CanvasRenderingContext2D', 'context'];
const other: Param = ['CanvasRenderingContext2D', 'other'];
const element: Param = ['HTMLElement', 'element'];
const n: Param = ['number', 'n'];
const flag: Param = ['boolean', 'flag'];

/** A JavaScript function. The clauses are separated by semicolons. */
const js = (params: Param[], clauses: string, body: string, name = 'f', type = 'void') =>
  `/**
${params.map(([sort, key]) => ` * @param {${sort}} ${key}\n`).join('')} * @returns {${type}}
${clauses
  .split('; ')
  .map((clause) => ` * @${clause}\n`)
  .join('')} */
export function ${name}(${params.map(([, key]) => key).join(', ')}) { ${body} }
`;

let id = 0;
async function run(source: string, isolated = false, type = 'js') {
  const file = join(dir, `page${++id}.${type}`);
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file], { compilerOptions: dom, isolated });
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const failed = { verified: [], messages: ['Postcondition failed'] };

describe('a write to a field of an element', () => {
  test.each([
    ['the issue', [element], 'ensures true', 'element.hidden = true;', 'void'],
    ['text', [element], 'ensures true', "element.textContent = 'a'; element.innerHTML = '';", 'void'],
    ['a compound assignment', [element], 'ensures true', 'element.scrollTop += 5;', 'void'],
    [
      'a range after a write',
      [element],
      'ensures result >= 0',
      "element.id = 'a'; return element.childElementCount;",
      'number',
    ],
    ['a size', [['HTMLCanvasElement', 'canvas']], 'ensures true', 'canvas.width = 5;', 'void'],
    [
      'a field that does not change',
      [element],
      'requires element.clientWidth === 5; ensures element.clientWidth === 5',
      '',
      'void',
    ],
    [
      'a const that only names what is written',
      [context],
      'ensures true',
      'const canvas = context.canvas; canvas.width = 5; canvas.height = 6;',
      'void',
    ],
  ] as [string, Param[], string, string, string][])('proves %s', async (_, params, clauses, body, type) => {
    expect(await run(js(params, clauses, body, 'f', type))).toEqual({ verified: ['f'], messages: [] });
  });
  const same = 'const before = element.clientWidth; element.hidden = true; return before === element.clientWidth;';
  test.each([
    ['another field', [element], 'ensures result', same, 'boolean'],
    [
      'a field of another parameter, which can be the same element',
      [element, ['HTMLElement', 'b']],
      'ensures result',
      'const before = b.clientWidth; element.hidden = true; return before === b.clientWidth;',
      'boolean',
    ],
    ['the field itself', [['HTMLCanvasElement', 'canvas']], 'ensures canvas.width === 5', 'canvas.width = 5;', 'void'],
    [
      'a postcondition about the value at the call',
      [element],
      'requires element.clientWidth === 5; ensures element.clientWidth === 5',
      'element.hidden = true;',
      'void',
    ],
    [
      'the next pass of a loop',
      [element],
      'ensures result === 0',
      'let changed = 0; let last = element.clientWidth; for (let i = 0; i < 3; i++) { if (last !== element.clientWidth) changed = 1; element.hidden = i > 0; } return changed;',
      'number',
    ],
    [
      'a block that a throw leaves after the write',
      [element],
      'ensures result',
      'const before = element.clientWidth; try { element.hidden = true; console.log(1); return true; } catch { return before === element.clientWidth; }',
      'boolean',
    ],
  ] as [string, Param[], string, string, string][])(
    'knows nothing about %s',
    async (_, params, clauses, body, type) => {
      const { verified, messages } = await run(js(params, clauses, body, 'f', type));
      expect(verified).toEqual([]);
      expect(messages).toEqual([expect.stringMatching(/^Postcondition failed/)]);
    },
  );
  test('a child can be gone, and a const can name another one than its path', async () => {
    const guarded = (body: string) =>
      run(js([element], 'ensures true', `if (element.firstElementChild !== null) { ${body} }`));
    expect(await guarded("element.firstElementChild.id = 'a';")).toEqual({ verified: ['f'], messages: [] });
    expect(await guarded("element.innerHTML = ''; element.firstElementChild.id = 'a';")).toEqual({
      verified: [],
      messages: ['element.firstElementChild can be null'],
    });
    const { verified, messages } = await run(
      js(
        [context],
        'ensures result',
        'const canvas = context.canvas; canvas.width = 5; return canvas.height === context.canvas.height;',
        'f',
        'boolean',
      ),
    );
    expect(verified).toEqual([]);
    expect(messages).toEqual([
      'This function changes the page, and then context.canvas can be another object than canvas. Read the fields into constants before the change, or pass the object as a parameter',
    ]);
  });
});

describe('the drawing state of a canvas', () => {
  test.each([
    ['the issue', 'ensures context.lineWidth === 1', 'context.lineWidth = 1;'],
    ['a fraction that every browser keeps', 'ensures context.lineWidth === 1.5', 'context.lineWidth = 1.5;'],
    ['a flag', 'ensures context.imageSmoothingEnabled === false', 'context.imageSmoothingEnabled = false;'],
    ['a keyword', "ensures context.lineCap === 'round'", "context.lineCap = 'round';"],
    [
      'another field of the same or another context',
      'ensures context.lineWidth === 1',
      'context.lineWidth = 1; other.miterLimit = 2;',
    ],
    ['the type after any write', 'ensures context.globalAlpha <= 1', 'context.globalAlpha *= 0.5;'],
    [
      'each return',
      'ensures context.lineWidth === (flag ? 1 : 2)',
      'if (flag) { context.lineWidth = 1; return; } context.lineWidth = 2;',
    ],
  ])('proves %s', async (_, clauses, body) => {
    expect(await run(js([context, other, n, flag], clauses, body))).toEqual({ verified: ['f'], messages: [] });
  });
  test.each([
    ['zero, which the context ignores', 'ensures context.lineWidth === 0', 'context.lineWidth = 0;'],
    ['a negative width', 'ensures context.lineWidth === -1', 'context.lineWidth = -1;'],
    ['a fraction that some browsers round', 'ensures context.lineWidth === 0.1', 'context.lineWidth = 0.1;'],
    ['an unknown number', 'ensures context.lineWidth === n', 'context.lineWidth = n;'],
    ['an alpha above 1', 'ensures context.globalAlpha === 2', 'context.globalAlpha = 2;'],
    ['another keyword', "ensures context.lineCap === 'round'", "context.lineCap = 'butt';"],
    ['a color', "ensures context.shadowColor === 'red'", "context.shadowColor = 'red'; if (n > 1) return;"],
    ['a state that nothing set', 'ensures context.lineWidth === 1', ''],
    ['a second name', 'ensures context.lineWidth === 1', 'context.lineWidth = 1; other.lineWidth = 2;'],
    ['a call of a method', 'ensures context.lineWidth === 1', 'context.lineWidth = 1; other.restore();'],
    ['a canvas with a new size', 'ensures context.lineWidth === 1', 'context.lineWidth = 1; context.canvas.width = 3;'],
    [
      'a loop that sets it',
      'ensures context.lineWidth === 1',
      'context.lineWidth = 1; for (let i = 0; i < 2; i++) context.lineWidth = 2;',
    ],
    ['anything false', 'ensures false', 'context.lineWidth = 1; context.lineWidth = 2; context.globalAlpha = 7;'],
  ])('does not prove %s', async (what, clauses, body) => {
    const { verified, messages } = await run(js([context, other, n, flag], clauses, body));
    expect(verified).toEqual([]);
    expect(messages).toEqual([
      what === 'a color'
        ? 'The value of context.shadowColor is unknown in a contract, because the object can ignore or change what code writes'
        : 'Postcondition failed',
    ]);
  });
  test('isolated mode knows the same', async () => {
    const source = js([context], 'ensures context.lineWidth === 1', 'context.lineWidth = 1;');
    expect(await run(source, true)).toEqual({ verified: ['f'], messages: [] });
    expect(await run(source.replace('= 1;', '= 0;'), true)).toEqual(failed);
  });
});

describe('a call that passes a library object', () => {
  const thin = js([context], 'ensures context.lineWidth === 1', 'context.lineWidth = 1;', 'thin');
  const width = js(
    [element],
    'ensures result === element.clientWidth',
    'return element.clientWidth;',
    'width',
    'number',
  );
  test.each([
    [
      'the issue',
      js([context], 'ensures true', 'thin(context);', 'draw') + thin.replace('context.lineWidth === 1', 'true'),
    ],
    ['a guarantee about the state', thin + js([context], 'ensures context.lineWidth === 1', 'thin(context);', 'draw')],
    [
      'a guarantee about an argument',
      js([context, n], 'requires n === 2; ensures context.lineWidth === n', 'context.lineWidth = 2;', 'thin') +
        js([context], 'ensures context.lineWidth === 2', 'thin(context, 2);', 'draw'),
    ],
    [
      'a requirement about the state',
      js([context], 'requires context.lineWidth === 2; ensures true', '', 'thin') +
        js([context], 'ensures true', 'context.lineWidth = 2; thin(context);', 'draw'),
    ],
    [
      'a computed argument',
      js([context, n], 'requires n === 2; ensures context.lineWidth === n', 'context.lineWidth = 2;', 'thin') +
        js([context, n], 'requires n === 1; ensures context.lineWidth === n + 1', 'thin(context, n + 1);', 'draw'),
    ],
    [
      'a result',
      width + js([element], 'ensures result === element.clientWidth', 'return width(element);', 'draw', 'number'),
    ],
    [
      'an object in a field',
      js(
        [['HTMLCanvasElement', 'canvas']],
        'ensures result === canvas.width',
        'return canvas.width;',
        'width',
        'number',
      ) + js([context], 'ensures result === context.canvas.width', 'return width(context.canvas);', 'draw', 'number'),
    ],
    [
      'a result and a change',
      js(
        [context],
        'ensures result === 1 && context.lineWidth === 1',
        'context.lineWidth = 1; return 1;',
        'one',
        'number',
      ) +
        js(
          [context],
          'ensures result === 1 && context.lineWidth === 1',
          'context.lineWidth = 3; return one(context);',
          'draw',
          'number',
        ),
    ],
  ])('proves %s', async (_, source) => {
    const { verified, messages } = await run(source);
    expect(messages).toEqual([]);
    expect(verified).toHaveLength(2);
  });
  test.each([
    ['another width', 'ensures context.lineWidth === 2', 'thin(context);', 'void'],
    [
      'a state that the called function does not mention',
      'requires context.miterLimit === 3; ensures context.miterLimit === 3',
      'context.miterLimit = 3; thin(context); other.restore();',
      'void',
    ],
    ['a second name', 'ensures other.lineWidth === 2', 'other.lineWidth = 2; thin(context);', 'void'],
    [
      'a value from before the call',
      'ensures result === context.lineWidth',
      'const old = context.lineWidth; thin(context); return old;',
      'number',
    ],
    [
      'the start of a loop',
      'ensures result === 0',
      'let r = 0; for (let i = 0; i < 2; i++) { if (context.lineWidth !== 1) r = 1; thin(context); } return r;',
      'number',
    ],
  ])('does not prove %s', async (_, clauses, body, type) => {
    const { verified, messages } = await run(thin + js([context, other], clauses, body, 'draw', type));
    expect(verified).toEqual(['thin']);
    expect(messages).toEqual([expect.stringMatching(/^Postcondition failed/)]);
  });
  test('a clause about a variable that also gets the result is not contradictory', async () => {
    const next = js(
      [context, n],
      'requires 0 <= n && n < 9; ensures result === n + 1 && context.lineWidth === 1',
      'context.lineWidth = 1; return n + 1;',
      'next',
      'number',
    );
    const body = 'let r = 5; r = next(context, r); return r;';
    expect(await run(next + js([context], 'ensures result === 0', body, 'draw', 'number'))).toEqual({
      verified: ['next'],
      messages: ['Postcondition failed'],
    });
  });
  test('a call can hide an element', async () => {
    const hide = js([element], 'ensures true', 'element.hidden = true;', 'hide');
    const keeps = 'requires element.clientWidth === 7; ensures element.clientWidth === 7';
    expect(await run(hide + js([element], keeps, 'hide(element);', 'draw'))).toEqual({
      verified: ['hide'],
      messages: ['Postcondition failed'],
    });
  });
  test.each([
    [
      'a requirement that does not hold',
      js([context], 'requires context.lineWidth === 2; ensures true', '', 'thin') +
        js([context], 'ensures true', 'thin(context);', 'draw'),
      'Precondition failed calling thin',
    ],
    [
      'a read in the same expression',
      js([context], 'ensures result === 1', 'context.lineWidth = 1; return 1;', 'one', 'number') +
        js([context], 'ensures true', 'return one(context) + context.lineWidth;', 'draw', 'number'),
      'one can change the page. Store its result in a const before the statement that uses it',
    ],
    [
      'recursion',
      js([context, n], 'ensures true', 'if (n > 0) draw(context, n - 1);', 'draw'),
      'Recursive call to draw requires decreases',
    ],
  ])('rejects %s', async (_, source, message) => {
    const { verified, messages } = await run(source);
    expect(verified).not.toContain('draw');
    expect(messages).toEqual([message]);
  });
});

describe('a method that writes to a browser object', () => {
  const stale =
    'A browser object can ignore or change what code writes to it, so the value of its fields after a write is unknown here. Read the field into a const before the write';
  const pen = async (claim: string, body: string, type = 'void', more = '') => {
    const file = join(dir, `pen${++id}.ts`);
    writeFileSync(
      file,
      `export class Pen {
  width = 1;
  canvas: HTMLCanvasElement;
  constructor(canvas: HTMLCanvasElement) { this.canvas = canvas; }
  /** @ensures ${claim} */
  ${type.startsWith('Promise') ? 'async ' : ''}draw(${type.startsWith('Promise') ? '' : 'context: CanvasRenderingContext2D, other: CanvasRenderingContext2D'}): ${type} { ${body} }
  ${more}
}
`,
    );
    const { verified, diagnostics } = await verify([file], { compilerOptions: dom });
    return { verified, messages: diagnostics.map((d) => d.message) };
  };
  const help = (body: string, clause = '', type = 'void') =>
    `${clause && `/** ${clause} */`} help(context: CanvasRenderingContext2D): ${type} { ${body} }`;
  test.each([
    ['writes', 'true', 'context.lineWidth = 0; context.lineWidth = 2; this.canvas.width = 5;', 'void', ''],
    ['its own field', 'this.width === 3', 'this.width = 3; this.canvas.width = 3;', 'void', ''],
    [
      'a value from before the write',
      'Object.is(result, old(context.lineWidth))',
      'const w = context.lineWidth; context.lineWidth = 2; return w;',
      'number',
      '',
    ],
    ['a read without a write', 'Object.is(result, context.lineWidth)', 'return context.lineWidth;', 'number', ''],
    ['two calls that write', 'true', 'this.help(context); this.help(other);', 'void', help('context.lineWidth = 0;')],
  ])('proves %s', async (_, claim, body, type, more) => {
    expect(await pen(claim, body, type, more)).toEqual({ verified: ['Pen.draw'], messages: [] });
  });
  test.each([
    ['the issue', 'context.lineWidth === 0', 'context.lineWidth = 0;', 'void', ''],
    ['an object in a field', 'this.canvas.width === 1.5', 'this.canvas.width = 1.5;', 'void', ''],
    [
      'another name',
      'result === 1',
      'other.lineWidth = 1; context.lineWidth = 2; return other.lineWidth;',
      'number',
      '',
    ],
    ['a compound assignment', 'true', 'context.lineWidth = 2; context.lineWidth *= 2;', 'void', ''],
    [
      'the next pass of a loop',
      'true',
      'let r = 0; for (let i = 0; i < 2; i++) { r = context.lineWidth; context.lineWidth = 2; } return r;',
      'number',
      '',
    ],
    [
      'a write in a called method',
      'result === 0',
      'this.help(context); return context.lineWidth;',
      'number',
      help('context.lineWidth = 0;'),
    ],
    [
      'a read in a called method',
      'result === 0',
      'context.lineWidth = 0; return this.help(context);',
      'number',
      help('return context.lineWidth;', '', 'number'),
    ],
    [
      'a requirement of a called method',
      'true',
      'context.lineWidth = 0; this.help(context);',
      'void',
      help('this.width = 1;', '@requires context.lineWidth === 0'),
    ],
    [
      'a getter',
      'true',
      'this.canvas.width = 2; return this.size;',
      'number',
      'get size(): number { return this.canvas.width; }',
    ],
    [
      'a caught error',
      'result === 5',
      "try { context.lineWidth = 5; throw new Error('a'); } catch { return context.lineWidth; }",
      'number',
      '',
    ],
    [
      'an await between them',
      'true',
      'this.canvas.width = 5; await null; return this.canvas.width;',
      'Promise<number>',
      '',
    ],
  ])('rejects a read after a write: %s', async (_, claim, body, type, more) => {
    const { verified, messages } = await pen(claim, body, type, more);
    expect(verified).not.toContain('Pen.draw');
    expect(messages).toContain(stale);
  });
  // [the class with $ for the claim, a true claim, a claim about the value after the write]
  test.each([
    [
      'a pattern',
      `ctx: CanvasRenderingContext2D;
      constructor(ctx: CanvasRenderingContext2D) { this.ctx = ctx; }
      /** @ensures $ */
      f(): number { const { lineWidth } = this.ctx; this.ctx.lineWidth = 0; return lineWidth; }`,
      'Object.is(result, old(this.ctx.lineWidth))',
      `ctx: CanvasRenderingContext2D;
      constructor(ctx: CanvasRenderingContext2D) { this.ctx = ctx; }
      /** @ensures result === 0 */
      f(): number { this.ctx.lineWidth = 0; const { lineWidth } = this.ctx; return lineWidth; }`,
    ],
    [
      'an assignment of one value to two fields',
      `/** @ensures $ */
      f(a: CanvasRenderingContext2D, b: CanvasRenderingContext2D): void { a.lineWidth = b.lineWidth = this.n = 2; }`,
      'this.n === 2',
      `/** @ensures result === 2 */
      f(a: CanvasRenderingContext2D, b: CanvasRenderingContext2D): number {
        a.lineWidth = b.lineWidth = 2; return a.lineWidth; }`,
    ],
    [
      'a list that a const names',
      `/** @requires s.selectedOptions.length === 1
       * @ensures $ */
      f(s: HTMLSelectElement): number {
        const o = s.selectedOptions; const size = o.length; s.selectedIndex = -1; return size; }`,
      'result === 1',
      `/** @requires s.selectedOptions.length === 1
       * @ensures result === 1 */
      f(s: HTMLSelectElement): number { const o = s.selectedOptions; s.selectedIndex = -1; return o.length; }`,
    ],
    [
      'an element that the browser converts',
      `/** @requires d.data.length === 4
       * @ensures $ */
      f(d: ImageData): void { d.data[0] = 300; this.n = 2; }`,
      'this.n === 2',
      `/** @requires d.data.length === 4
       * @ensures d.data[0] === 300 */
      f(d: ImageData): void { d.data[0] = 300; }`,
    ],
    [
      'a field whose type hides the browser object',
      `line: { lineWidth: number };
      constructor(line: { lineWidth: number }) { this.line = line; }
      /** @ensures $ */
      f(): void { this.line.lineWidth = -1; }`,
      'this.line.lineWidth === -1',
      `line: { lineWidth: number };
      constructor(context: CanvasRenderingContext2D) { this.line = context; }
      /** @ensures this.line.lineWidth === -1 */
      f(): void { this.line.lineWidth = -1; }`,
    ],
  ])('a method cannot rely on what it wrote to a browser object: %s', async (_, right, claim, wrong) => {
    const check = async (members: string) => {
      const file = join(dir, `c${++id}.ts`);
      writeFileSync(file, `export class C { n: number = 1;\n${members}\n}`);
      const { verified, diagnostics } = await verify([file], { compilerOptions: dom });
      return { verified, messages: diagnostics.map((d) => d.message) };
    };
    expect(await check(right.replace('$', claim))).toEqual({ verified: ['C.f'], messages: [] });
    expect(await check(wrong)).toEqual({ verified: [], messages: [stale] });
  });
  const drawing = "document.createElement('canvas').getContext('2d') ?? { lineWidth: 0 }";
  /** A class with a field of the type `Line`, whose method claims what it wrote. */
  const lines = async (members: string, claim = 'this.line.lineWidth === -1', rest = '') => {
    const file = join(dir, `line${++id}.ts`);
    writeFileSync(
      file,
      `interface Line { lineWidth: number }
export class Pen {
  ${members}
  /** @ensures ${claim} */
  draw(): void { this.line.lineWidth = -1; }
}
${rest}
`,
    );
    const { verified, diagnostics } = await verify([file], { compilerOptions: dom });
    return { verified, messages: diagnostics.map((d) => d.message) };
  };
  test('a canvas without a drawing context can leave the field null', async () => {
    const { verified, messages } = await lines(
      "line: Line = document.createElement('canvas').getContext('2d')!;",
      'true',
    );
    expect(verified).not.toContain('Pen.draw');
    expect(messages.join()).toContain('hides a possible null');
  });
  test('an unchecked any can replace the entire browser object', async () => {
    const members = 'line: Line; constructor(c: any) { this.line = c; }';
    const { verified, messages } = await lines(members, undefined, '');
    expect(verified).not.toContain('Pen.draw');
    expect(messages.join(' ')).toContain('c has type any');
  });
  test.each([
    ['a type that only TypeScript infers', `line: Line; constructor() { this.line = ${drawing}; }`, ''],
    ['the value of a declaration', `line: Line = ${drawing};`, ''],
    ['a cast', 'line: Line; constructor(c: Line) { this.line = c as CanvasRenderingContext2D; }', ''],
    ['a cast of any', 'line: Line; constructor(c: string) { this.line = JSON.parse(c) as Line; }', ''],
    ['a constant with a type', `line: Line; constructor() { const l: Line = ${drawing}; this.line = l; }`, ''],
    ['one of two values', `line: Line; constructor(c: Line, own: boolean) { this.line = own ? c : ${drawing}; }`, ''],
    [
      'Object.assign',
      `line: Line; constructor(c: Line) { this.line = c; Object.assign(this, { line: ${drawing} }); }`,
      '',
    ],
    [
      'an argument of a caller',
      'line: Line; constructor(c: Line) { this.line = c; }',
      `export const make = () => new Pen(${drawing});`,
    ],
  ])('finds a browser object in a field with another type: %s', async (_, members, rest) => {
    const { verified, messages } = await lines(members, undefined, rest);
    expect(verified).not.toContain('Pen.draw');
    expect(messages).toContain(stale);
    expect((await lines(members, 'true', rest)).verified).toContain('Pen.draw');
  });
  // Each program holds for an object of the type `Line`, and not for a canvas context.
  test.each([
    [
      'a method that writes to its parameter',
      'constructor(c: Given) { this.line = c; }',
      'this.set(this.line);',
      'set(l: Line): void { l.lineWidth = -1; }',
    ],
    ['a field of a parameter', 'constructor(o: { c: Given }) { this.line = o.c; }', undefined, ''],
    ['a parameter with a pattern', 'constructor({ c }: { c: Given }) { this.line = c; }', undefined, ''],
    [
      'an argument of the type any',
      'constructor(l: Line) { this.line = l; }',
      undefined,
      'static make(c: Any): Pen { return new Pen(c); }',
    ],
    ['a constant with the type', 'constructor(c: Given) { const k: Line = c; this.line = k; }', undefined, ''],
    [
      'an argument of new',
      'constructor(l: Line) { this.line = l; }',
      undefined,
      '} export const make = (c: Given): Pen => new Pen(c); class Other {',
    ],
    [
      'a function with a type parameter',
      'constructor(c: Given) { this.line = Pen.id(c); }',
      undefined,
      'static id<T extends Line>(x: T): Line { return x; }',
    ],
    [
      'a spread argument of new',
      'constructor(l: Line) { this.line = l; }',
      undefined,
      'static of(...c: [Given]): Pen { return new Pen(...c); }',
    ],
    [
      'a for...of that stores',
      'constructor(l: Line) { this.line = l; }',
      undefined,
      'static of(p: Pen, all: Given[]): void { for (p.line of all) p.draw(); }',
    ],
    [
      'Object.assign',
      'constructor(l: Line) { this.line = l; }',
      undefined,
      'static of(p: Pen, o: { line: Given }): void { Object.assign(p, o); }',
    ],
    [
      'a constructor in a variable',
      'constructor(l: Line) { this.line = l; }',
      undefined,
      'static of(c: Given): Pen { const K: new (c: Given) => Pen = Pen; return new K(c); }',
    ],
    [
      'Reflect.construct',
      'constructor(l: Line) { this.line = l; }',
      undefined,
      'static of(c: Given): Pen { return Reflect.construct(Pen, [c]); }',
    ],
  ])('follows a browser object through %s', async (_, made, body = 'this.line.lineWidth = -1;', more) => {
    const check = (given: string) =>
      run(
        `interface Line { lineWidth: number }
export class Pen {
  line: Line;
  ${made.replaceAll('Given', given)}
  /** @ensures this.line.lineWidth === -1 */
  draw(): void { ${body} }
  ${more.replaceAll('Given', given).replaceAll('Any', given === 'Line' ? given : 'any')}
}
`,
        false,
        'ts',
      );
    expect((await check('Line')).verified).toContain('Pen.draw');
    const { verified, messages } = await check('CanvasRenderingContext2D');
    expect(verified).not.toContain('Pen.draw');
    expect(messages).toContain(stale);
  });
  // A pattern that stores in a field is refused for each type, so there is no program that verifies.
  test('follows a browser object through a pattern that stores in a field', async () => {
    const { verified, messages } = await run(
      `interface Line { lineWidth: number }
export class Pen {
  line: Line;
  constructor(l: Line) { this.line = l; }
  /** @ensures this.line.lineWidth === -1 */
  draw(): void { this.line.lineWidth = -1; }
  static of(p: Pen, o: { all: { c: CanvasRenderingContext2D }[] }): void { ({ all: [{ c: p.line }] } = o); }
}
`,
      false,
      'ts',
    );
    expect(verified).toEqual([]);
    expect(messages).toContain(stale);
  });
  test.each([
    ['a callback', 'cs.forEach(p.bad);'],
    ['call', 'p.bad.call(p, cs[0]!);'],
    ['a variable', 'const f: (c: Given) => void = p.bad; f(cs[0]!);'],
  ])('follows an argument of a method through %s', async (_, body) => {
    const check = (given: string) =>
      run(
        `interface Line { lineWidth: number }
export class Pen {
  n: number = 1;
  /** @ensures l.lineWidth === -1 */
  bad(l: Line): void { l.lineWidth = -1; }
  static of(p: Pen, cs: ${given}[]): void { ${body.replaceAll('Given', given)} }
}
`,
        false,
        'ts',
      );
    expect(await check('Line')).toEqual({ verified: ['Pen.bad'], messages: [] });
    expect(await check('CanvasRenderingContext2D')).toEqual({ verified: [], messages: [stale] });
  });
  test('follows a field of a browser object', async () => {
    const check = (given: string) =>
      run(
        `interface Size { width: number }
interface Has { canvas: Size }
export class Pen {
  has: Has;
  constructor(c: ${given}) { this.has = c; }
  /** @ensures this.has.canvas.width === 1.5 */
  draw(): void { this.has.canvas.width = 1.5; }
}
`,
        false,
        'ts',
      );
    expect(await check('Has')).toEqual({ verified: ['Pen.draw'], messages: [] });
    expect(await check('CanvasRenderingContext2D')).toEqual({ verified: [], messages: [stale] });
  });
  test('an object of the project keeps what a method writes', async () => {
    const own = 'line: Line; constructor(c: Line) { this.line = c; }';
    const wide = 'export const width = (c: { width: number }): number => c.width;';
    const other = `${wide} export const wide = (c: HTMLCanvasElement): number => width(c);`;
    expect((await lines(own)).messages).toEqual([]);
    expect((await lines(own, undefined, other)).verified).toContain('Pen.draw');
    expect((await lines('line: Line = { lineWidth: 1 };')).messages).toEqual([]);
    // An array is no list of the browser, although both have a length.
    const list = `export class List {
  items: number[] = [];
  /** @ensures this.items.length === 0 */
  clear(): void { this.items.length = 0; }
}
export const size = (list: { length: number }): number => list.length;
export const options = (select: HTMLSelectElement): number => size(select);
`;
    expect((await run(list, false, 'ts')).verified).toContain('List.clear');
  });
  test('a JavaScript class that keeps a browser object in a field without a type', async () => {
    const pens = (claim: string) =>
      run(`export class Pen {
  /** @param {CanvasRenderingContext2D} context */
  constructor(context) { this.context = context; }
  /** @ensures ${claim} */
  f() { this.context.lineWidth = -1; }
}
`);
    expect(await pens('true')).toEqual({ verified: ['Pen.f'], messages: [] });
    expect(await pens('this.context.lineWidth === -1')).toEqual({ verified: [], messages: [stale] });
  });
  test('an invariant cannot rely on the value that a method writes', async () => {
    const file = join(dir, 'invariant.ts');
    writeFileSync(
      file,
      `/** @invariant this.canvas.width === 5 */
export class Box {
  canvas: HTMLCanvasElement;
  /** @requires canvas.width === 5 */
  constructor(canvas: HTMLCanvasElement) { this.canvas = canvas; }
  /** @ensures true */
  reset(): void { this.canvas.width = 5; }
}
`,
    );
    const { verified, diagnostics } = await verify([file], { compilerOptions: dom });
    expect(verified).not.toContain('Box.reset');
    expect(diagnostics.map((d) => d.message)).toContain(stale);
  });
  test('a function that calls an imported one, in isolated mode', async () => {
    writeFileSync(join(dir, 'one.js'), js([n], 'ensures true', 'return n;', 'one', 'number'));
    const drawn = (width: number) =>
      run(
        "import { one } from './one.js';\n" +
          js([context], `ensures context.lineWidth === ${width}`, `one(1); context.lineWidth = ${width};`),
        true,
      );
    expect((await drawn(1)).messages).toEqual([]);
    const size =
      "import { one } from './one.js';\n" +
      js([context], 'ensures context.canvas.width === 1.5', 'one(1); context.canvas.width = 1.5;');
    expect((await run(size, true)).verified).not.toContain('f');
    const { verified, messages } = await drawn(0);
    expect(verified).not.toContain('f');
    expect(messages).toEqual(['Postcondition failed']);
    const taken = (body: string) =>
      run(
        "import { one } from './one.js';\n" +
          js(
            [context],
            'ensures result === 0 || result !== 0',
            `const k = one(2); ${body} return lineWidth;`,
            'f',
            'number',
          ),
        true,
      );
    expect((await taken('const { lineWidth } = context; context.lineWidth = 0;')).messages).toEqual([]);
    expect((await taken('context.lineWidth = 0; const { lineWidth } = context;')).verified).not.toContain('f');
  });
});

// The fields of a library object are inputs of their own, in any place between the others.
describe('the arguments of a call that passes a library object', () => {
  const [ctx, rect] = ['c: CanvasRenderingContext2D', 'r: DOMRectReadOnly'];
  const one = `/** @ensures c.lineWidth === 1 && result === 1 */
    function one(${ctx}): number { c.lineWidth = 1; return 1; }\n`;
  const left = (body: string) => `/** @requires r.x > 0
    * @ensures result === r.x */
    function left(${rect}, unused: (() => void) | number): number ${body}\n`;
  const both = `function both(k: number, ${rect}, { a }: { a: number }, s: DOMRectReadOnly, text: string,
    xs: readonly number[], ...ys: number[]): number { return k * r.x + a - s.y + xs.length + ys.length; }\n`;
  test.each([
    [
      'an arrow function that writes',
      `${one}const via = (${ctx}): number => one(c);\n`,
      `/** @requires c.lineWidth === 5\n * @ensures CLAIM */ export function f(${ctx}): number { const r = via(c); return r; }`,
      ['result === 1', 'c.lineWidth === 5'],
    ],
    [
      'a function inside one that writes',
      one,
      `/** @requires c.lineWidth === 5\n * @ensures CLAIM */
      export function f(${ctx}): number { const width = () => c.lineWidth; const r = one(c); return width(); }`,
      ['result === 1', 'result === 5'],
    ],
    [
      'an arrow function with another input',
      `const via = (${rect}, n: number): number => r.x + n;\n`,
      `/** @requires r.x === 5\n * @ensures CLAIM */ export function f(${rect}): number { return via(r, 7); }`,
      ['result === 12', 'result === 14'],
    ],
    [
      'an argument that nothing reads',
      left('{ return r.x; }'),
      `/** @requires r.x === 5 && n === 7\n * @ensures CLAIM */
      export function f(${rect}, n: number): number { return left(r, n + 0); }`,
      ['result === 5', 'result === 7'],
    ],
    [
      'inputs of every form',
      both,
      `/** @requires r.x === 5 && s.y === 2 && xs.length === 1\n * @ensures CLAIM */
      export function f(${rect}, s: DOMRectReadOnly, xs: readonly number[]): number {
        return both(3, r, { a: 4 }, s, 'b', xs, 8, 9); }`,
      ['result === 20', 'result === 8'],
    ],
  ])('%s', async (_, called, caller, [right, wrong]) => {
    const check = (claim: string) => run(called + caller.replace('CLAIM', claim), false, 'ts');
    expect(await check(right!)).toMatchObject({ messages: [] });
    const { verified, messages } = await check(wrong!);
    expect(verified).not.toContain('f');
    expect(messages).toEqual(['Postcondition failed']);
  });
  test.each([
    ['a checked function', left('{ return r.x; }')],
    ['a function with @trusted', left('{ return r.x; }').replace('/**', '/** @trusted\n *')],
  ])('an argument that nothing reads hides no requirement of %s', async (_, called) => {
    const caller = (x: number) => `/** @requires r.x === ${x} && n === 7 */
      export function f(${rect}, n: number): number { const width = left(r, n + 0); return width; }`;
    expect(await run(called + caller(5), false, 'ts')).toMatchObject({ messages: [] });
    expect(await run(called + caller(-5), false, 'ts')).toMatchObject({
      messages: ['Precondition failed calling left'],
    });
  });
});

describe('a function that changes an object of a type of the project', () => {
  const thin = `interface Line { lineWidth: number }
    /** @ensures l.lineWidth === -1 */
    export function thin(l: Line): void { l.lineWidth = -1; }
    /** @ensures l.lineWidth === -1 */
    export function via(l: Line): void { thin(l); }
    /** @ensures Object.is(result, l.lineWidth) */
    export function width(l: Line): number { return l.lineWidth; }
    export function same(l: Line): number { return width(l); }\n`;
  const proven = ['thin', 'via', 'width', 'same'];
  const message = (value: string) =>
    `thin changes lineWidth of its parameter, and ${value} is an object of the browser, which can ignore or change the value. Set lineWidth of the browser object here`;
  test('keeps what it writes to a plain object', async () => {
    const plain = '/** @ensures l.lineWidth === -1 */ export function start(l: Line): void { via(l); }';
    expect(await run(thin + plain, false, 'ts')).toEqual({ verified: [...proven, 'start'], messages: [] });
  });
  test.each([
    ['a call', 'thin(c);', 'c'],
    ['a call of a function that passes the object on', 'via(c);', 'c'],
    ['a constant with the type', 'const l: Line = c; thin(l);', 'c'],
    ['a cast', 'thin(c as unknown as Line);', 'c as unknown as Line'],
  ])('refuses a browser object: %s', async (_, body, value) => {
    const start = `export function start(c: CanvasRenderingContext2D): void { ${body} }`;
    const { verified, messages } = await run(thin + start, false, 'ts');
    expect(verified).toEqual(proven);
    expect(messages).toContain(message(value));
  });
  test('refuses a browser object in a method without a contract', async () => {
    const pen = `export class Pen {
      n: number = 1;
      c: CanvasRenderingContext2D;
      constructor(c: CanvasRenderingContext2D) { this.c = c; }
      /** @ensures this.n === 2 */
      set(): void { this.n = 2; }
      start(): void { via(this.c); }
    }`;
    expect((await run(thin + pen, false, 'ts')).messages).toEqual([message('this.c')]);
    expect((await run(thin + pen.replace('via(', 'same('), false, 'ts')).messages).toEqual([]);
  });
  // A method without a contract is not checked, so the only message is the one about the object.
  const started = (given: string, body: string, more = '') =>
    run(
      `${thin}
      /** @ensures o.canvas.width === 1.5 */
      export function widen(o: { canvas: { width: number } }): void { o.canvas.width = 1.5; }
      export class Pen {
        n: number = 1;
        /** @ensures this.n === 2 */
        set(): void { this.n = 2; }
        ${more}
        start(c: ${given}): void { ${body} }
      }`,
      false,
      'ts',
    );
  test.each([
    ['a field of the object', '{ canvas: { width: number } }', 'widen(c);', '', 'widen changes canvas.width of'],
    [
      'the default value of a parameter',
      'Line',
      'function read(l: Line, k: Line = l): number { thin(k); return 1; } read(c);',
      '',
      'thin changes lineWidth of',
    ],
    [
      'a method with a type parameter',
      'Line',
      'Pen.pass(c);',
      'static pass<T extends Line>(l: T): void { thin(l); }',
      'thin changes lineWidth of',
    ],
  ])('refuses a browser object that it changes through %s', async (_, given, body, more, message) => {
    expect((await started(given, body, more)).messages).toEqual([]);
    const { messages } = await started('CanvasRenderingContext2D', body, more);
    expect(messages).toEqual([expect.stringContaining(message)]);
  });
  test.each([
    ['a spread argument', 'thin(...[c]);'],
    ['a callback', '[c].forEach(thin);'],
    ['a variable that holds the function', 'const f: (c: Given) => void = thin; f(c);'],
    ['call', 'thin.call(null, c);'],
    ['bind', 'thin.bind(null, c)();'],
    ['an array', 'const f = (ls: Line[]) => ls.forEach((l) => thin(l)); const cs = [c]; f(cs);'],
    ['another collection', 'const f = (ls: Iterable<Line>) => { for (const l of ls) thin(l); }; f(new Set([c]));'],
    ['a field of an object', 'const f = (o: { l: Line }) => thin(o.l); const o = { l: c }; f(o);'],
    ['a record', 'const o = { a: c }; const all: Record<string, Line> = o; thin(all.a!);'],
    ['a pattern', 'const o = { c }; const { c: l }: { c: Line } = o; thin(l);'],
    ['the result of a function', 'const g = () => c; const f: () => Line = g; thin(f());'],
    ['a promise', 'void Promise.resolve(c).then(thin);'],
  ])('refuses a browser object inside another value: %s', async (_, body) => {
    expect((await started('Line', body.replaceAll('Given', 'Line'))).messages).toEqual([]);
    const type = 'CanvasRenderingContext2D';
    const { verified, messages } = await started(type, body.replaceAll('Given', type));
    expect(verified).toContain('thin');
    expect(messages).toContainEqual(
      expect.stringMatching(/^thin changes lineWidth .* an object of the browser, which can/),
    );
  });
  test('refuses a value of an unknown type that can be a browser object', async () => {
    const unknown = (value: string) =>
      `thin changes lineWidth of its parameter, and ${value} can be an object of the browser, because TypeScript does not know its type. Store it in a const with a type first`;
    expect((await started('unknown', 'thin(c as Line);')).messages).toEqual([unknown('c')]);
    const size = '{ canvas: { width: number } }';
    expect((await started('unknown', `widen(c as ${size});`)).messages).toEqual([
      expect.stringMatching(/^widen changes canvas.width .* c can be an object of the browser/),
    ]);
    expect((await started('any', 'thin(c);')).messages).toEqual([unknown('c')]);
    // Nothing changes the value here.
    expect(
      (await started('unknown', 'Pen.of(c);', 'static of(c: unknown): Line { return c as Line; }')).messages,
    ).toEqual([]);
    expect((await started('string', 'const l: Line = JSON.parse(c); thin(l);')).messages).toEqual([]);
  });
  test('accepts a browser object that a function only reads', async () => {
    for (const body of [
      'function read(l: Line, k: number = l.lineWidth): number { return k; } read(c);',
      'function read(o: { canvas: { width: number } }): number { return o.canvas.width; } read(c);',
      'function read<T extends Line>(l: T): number { return l.lineWidth; } read(c);',
      '[c].forEach(width);',
      '[c].map((one) => one.lineWidth);',
      'const l: Line = { lineWidth: c.lineWidth }; thin(l);',
    ])
      expect((await started('CanvasRenderingContext2D', body)).messages).toEqual([]);
  });
});

describe('a DOM object that can be null', () => {
  const kids = `/** @ensures result >= 0 */
    export function kids(e: HTMLElement): number { return e.childElementCount; }\n`;
  const there = `/** @ensures result === (e !== null) */
    export function there(e: HTMLElement | null): boolean { return !!e; }\n`;
  const f = (claim: string, body: string, type = 'number') =>
    `/** @ensures ${claim} */\nexport function f(e: HTMLElement | null): ${type} { ${body} }`;
  test.each([
    ['the issue', f('e !== null || !result', "return e !== null && e.hasAttribute('label');", 'boolean')],
    ['a test without a comparison', f('result >= 0', 'if (!e) return 0; return e.childElementCount;')],
    ['a call after a test', kids + f('e !== null || result === 0', 'return e ? kids(e) : 0;')],
    ['a call with null', there + f('result === (e !== null)', 'return there(e);', 'boolean')],
    ['a write', f('e !== null || !result', 'if (e === null) return false; e.hidden = true; return !!e;', 'boolean')],
  ])('proves %s', async (_, source) => {
    const { verified, messages } = await run(source, false, 'ts');
    expect(messages).toEqual([]);
    expect(verified).toContain('f');
  });
  test.each([
    ['a read without a test', f('true', 'return e!.childElementCount;')],
    ['a call without a test', kids + f('true', 'return kids(e!);')],
    ['that it is there', f('e !== null', 'return 0;')],
    ['that a called function gets an object', there + f('result', 'return there(e);', 'boolean')],
    [
      'that a field is there',
      `${there.replace('HTMLElement', 'Element')}/** @ensures result */
      export function f(e: HTMLElement): boolean { return there(e.firstElementChild); }`,
    ],
  ])('does not prove %s', async (_, source) => {
    const { verified, messages } = await run(source, false, 'ts');
    expect(verified).not.toContain('f');
    expect(messages).toHaveLength(1);
  });
});

describe('Element.matches', () => {
  const f = (claim: string, body: string) =>
    `/** @ensures ${claim} */\nexport function f(e: HTMLElement, s: string): boolean { ${body} }`;
  const same = (change: string) =>
    f('result', `const old = e.matches('.x'); ${change} return old === e.matches('.x');`);
  const hide = `/** @ensures true */\nexport function hide(e: HTMLElement): void { e.className = 'x'; }\n`;
  test.each([
    ['the issue', f("result === e.matches('button')", "return e.matches('button');")],
    ['two calls', same('')],
    [
      'a call of another function',
      `${f(`result === e.matches('#a.b, [c="1.5"]')`, `return e.matches('#a.b, [c="1.5"]');`)}
      /** @ensures result === e.matches('#a.b, [c="1.5"]') */
      export function g(e: HTMLElement): boolean { return f(e, ''); }`,
    ],
    ['a selector that can be invalid', f('true', 'try { return e.matches(s); } catch { return false; }')],
  ])('proves %s', async (_, source) => {
    const { verified, messages } = await run(source, false, 'ts');
    expect(messages).toEqual([]);
    expect(verified).toContain('f');
  });
  test.each([
    ['two calls with a write between them', same("e.className = 'x';")],
    ['two calls with a call that writes between them', hide + same('hide(e);')],
    ['two calls with a variable', f('result', 'return e.matches(s) === e.matches(s);')],
    ['two calls with a state', f('result', "return e.matches(':hover') === e.matches(':hover');")],
    [
      'that an invalid selector does not throw',
      f('result', "try { e.matches('['); return true; } catch { return false; }"),
    ],
    ['that two selectors agree', f('result', "return e.matches('a') === e.matches('b');")],
    [
      'the answer from before a write',
      f("result === e.matches('.x')", "const old = e.matches('.x'); e.id = s; return old;"),
    ],
  ])('does not prove %s', async (_, source) => {
    const { verified, messages } = await run(source, false, 'ts');
    expect(verified).not.toContain('f');
    expect(messages).toEqual([expect.stringMatching(/^Postcondition failed/)]);
  });
  test('a contract cannot ask about a state', async () => {
    const source = f("result === e.matches(':hover')", "return e.matches(':hover');");
    expect(await run(source, false, 'ts')).toEqual({
      verified: [],
      messages: [expect.stringContaining('A contract can call matches only with')],
    });
  });
});

describe('getBoundingClientRect', () => {
  const f = (claim: string, body: string, type = 'boolean') =>
    `/** @ensures ${claim} */\nexport function f(e: HTMLElement): ${type} { ${body} }`;
  const rect = 'const r = e.getBoundingClientRect();';
  test.each([
    ['the issue', f('result === 0 || result !== 0', 'return e.getBoundingClientRect().left;', 'number')],
    ['a const after a write', f('result', `${rect} e.hidden = true; return Object.is(r.left, r.left);`)],
  ])('proves %s', async (_, source) => {
    expect(await run(source, false, 'ts')).toEqual({ verified: ['f'], messages: [] });
  });
  const again = 'Object.is(e.getBoundingClientRect().left, ';
  test.each([
    ['two calls', f('result', `return ${again}e.getBoundingClientRect().left);`), 'Postcondition failed'],
    ['a const and a call', f('result', `${rect} return ${again}r.left);`), 'Postcondition failed'],
    ['a width', f('result >= 0', 'return e.getBoundingClientRect().width;', 'number'), 'Postcondition failed'],
    ['a value after a write', f('result', `${rect} const x = r.x; r.x = 5; return r.x === x;`), 'is read-only here'],
    [
      'a value after a call that writes',
      `/** @ensures true */\nexport function set(r: DOMRect): void { r.x = 5; }
      ${f('result', `${rect} const x = r.x; set(r); return r.x === x;`)}`,
      'which the contract of r does not have',
    ],
  ])('does not prove %s', async (_, source, message) => {
    const { verified, messages } = await run(source, false, 'ts');
    expect(verified).not.toContain('f');
    expect(messages.join()).toContain(message);
  });
});

describe('an array of elements in a field', () => {
  const f = (claim: string, body: string, type = 'boolean') =>
    `/** @ensures ${claim} */
    export function f(l: { items: Array<HTMLElement | null> }, n: number): ${type} { ${body} }`;
  test('has a length', async () => {
    expect(await run(f('result === (n >= l.items.length)', 'return n >= l.items.length;'), false, 'ts')).toEqual({
      verified: ['f'],
      messages: [],
    });
  });
  test.each([
    ['a length that is not zero', f('result', 'return l.items.length > 0;')],
    ['an element', f('result', 'return l.items[0] === null;')],
    [
      'the length after a push',
      f('result === old(l.items.length)', 'l.items.push(null); return l.items.length;', 'number'),
    ],
    [
      'the length after a store',
      f('result', 'const old = l.items.length; l.items[old] = null; return l.items.length === old;'),
    ],
  ])('does not prove %s', async (_, source) => {
    expect((await run(source, false, 'ts')).verified).toEqual([]);
  });
});

describe('a timer', () => {
  test.each([false, true])('stops without a change of the program (isolated: %s)', async (isolated) => {
    const f = (claim: string) =>
      js([n], `ensures ${claim}`, 'clearTimeout(n); clearInterval(n); return n;', 'f', 'number');
    expect(await run(f('Object.is(result, n)'), isolated)).toEqual({ verified: ['f'], messages: [] });
    expect((await run(f('result === 0'), isolated)).verified).toEqual([]);
  });
  test('can be missing', async () => {
    const source = `/** @ensures true */\nexport function f(id: number | undefined): void { clearTimeout(id); }`;
    expect(await run(source, false, 'ts')).toEqual({ verified: ['f'], messages: [] });
  });
  test('stops before a write to its owner', async () => {
    const stop = (value: number) => `/** @ensures timer.id === ${value} */
      export function stop(timer: { id: number }): void { clearTimeout(timer.id); timer.id = -1; }`;
    expect(await run(stop(-1), false, 'ts')).toEqual({ verified: ['stop'], messages: [] });
    expect((await run(stop(0), false, 'ts')).verified).toEqual([]);
  });
  test.each([
    ['an object', 'clearTimeout(timer as unknown as number);', ''],
    ['a function of the file', 'clearTimeout(timer);', 'function clearTimeout(t: { id: number }): void { t.id = 7; }'],
  ])('does not take %s', async (_, body, own) => {
    const source = `${own}\n/** @ensures timer.id === old(timer.id) */
      export function f(timer: { id: number }): void { ${body} }`;
    expect((await run(source, false, 'ts')).verified).not.toContain('f');
  });
  test.each(["import { clearTimeout } from './timers.js';", 'const clearTimeout = make();'])(
    'is not another function with its name in isolated mode: %s',
    async (own) => {
      const source = `${own}\n${js([n], 'ensures true', 'clearTimeout(n);')}`;
      expect((await run(source, true)).verified).toEqual([]);
    },
  );
});
