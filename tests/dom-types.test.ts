import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { checkerOptions } from '../packages/core/src/project.js';
import { verify } from '../packages/core/src/verify.js';
import { platforms } from './platforms.js';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rattlescript-dom-types-')));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;

/** The errors of `tsc --strict`, and those of a check with the same options. */
async function compare(code: string, platform: keyof typeof platforms = 'dom') {
  const file = join(dir, `t${count++}.ts`);
  writeFileSync(file, code);
  const compilerOptions = platforms[platform];
  const program = ts.createProgram([file], checkerOptions(compilerOptions));
  const plain = ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.file?.fileName === file)
    .map((d) => `${d.file!.getLineAndCharacterOfPosition(d.start!).line + 1} TS${d.code}`);
  const report = await verify([file], { compilerOptions });
  const errors = report.diagnostics.flatMap((d) => {
    const code = /^TS\d+/.exec(d.message)?.[0];
    return code ? [`${d.line} ${code}`] : [];
  });
  return { plain, errors, report };
}

const positive = '/** @ensures result >= 0 */\nexport function positive(x: number): number { return x > 0 ? x : 0; }\n';

test('valid DOM code has no TypeScript errors', async () => {
  const { plain, errors, report } = await compare(`${positive}
export const asNode = (element: HTMLElement): Node => element;
export function clear(element: HTMLElement): void {
  element.textContent = '';
}`);
  expect({ plain, errors }).toEqual({ plain: [], errors: [] });
  expect(report.verified).toEqual(['positive']);
  // The assignment is not modeled, so it is never verified.
  expect(report.diagnostics.map((d) => d.line)).toContain(6);
});

test('the types of DOM code are the types of tsc', async () => {
  const code = `
export const nodes = (e: HTMLElement, d: Document, f: DocumentFragment, s: ShadowRoot, t: Text): Node[] => [e, d, f, s, t];
export const element = (c: HTMLCanvasElement, i: HTMLInputElement, v: HTMLVideoElement): HTMLElement[] => [c, i, v];
export const child = (e: Element): ChildNode | null => e.firstChild;
export const parent = (e: Element): ParentNode | null => e.parentNode;
export const html = (e: Element): HTMLElement | null => e.parentElement;
export const list = (e: HTMLElement): NodeListOf<ChildNode> => e.childNodes;
export const body = (): HTMLElement => document.body;
export const root = (e: Node): Element => e.ownerDocument!.documentElement;
export const target = (e: MouseEvent): Event => e;
export const input = (e: InputEvent): UIEvent => e;
export const media = (v: HTMLVideoElement): HTMLMediaElement => v;
export const query = document.querySelector('canvas')!;
export const context: CanvasRenderingContext2D = query.getContext('2d')!;
export const gl: WebGL2RenderingContext | null = query.getContext('webgl2');
export const base = (g: WebGL2RenderingContext): WebGLRenderingContext => g as unknown as WebGLRenderingContext;
export const active = (d: DocumentOrShadowRoot) => d.activeElement;
export const range = (r: Range): AbstractRange => r;
export function writes(e: HTMLElement, i: HTMLInputElement, c: HTMLCanvasElement, t: Text, d: Document, x: CanvasRenderingContext2D) {
  e.textContent = null; e.className = 'a'; e.id = 'b'; e.nodeValue = null; e.scrollTop = 1.5; e.slot = 's';
  e.innerText = ''; e.hidden = true; e.title = ''; e.dir = 'ltr'; e.style.width = '1px'; e.draggable = false;
  i.value = 'v'; i.checked = true; i.selectionStart = null; i.disabled = true; i.type = 'text'; i.valueAsNumber = 1;
  c.width = 1; c.height = 2; t.data = 'x'; t.textContent = 'y'; d.title = 't'; d.body = c; x.lineWidth = 2;
  window.name = 'n'; location.hash = '#a'; history.scrollRestoration = 'auto';
  for (const n of e.childNodes) n.remove();
  for (const option of document.createElement('select').options) option.selected = true;
  window.addEventListener('resize', () => { c.width = window.innerWidth; });
  return requestAnimationFrame(() => clearTimeout(undefined));
}
export class View extends HTMLElement { connectedCallback(): void { this.textContent = this.getAttribute('label'); } }
export function wrong(e: HTMLElement, n: Node, c: HTMLCanvasElement): void {
  e.childNodes = null;
  const x: HTMLElement = n;
  c.width = 'wide';
  n.parentElement.id = 'a';
  e.offsetWidth = 3;
  e.nothing;
  document.querySelector('p').remove();
}
`;
  const { plain, errors } = await compare(code);
  expect(errors).toEqual(plain);
  // The function `wrong` starts on line 31.
  expect([...new Set(plain.map((e) => Number(e.split(' ')[0])))]).toEqual([32, 33, 34, 35, 36, 37, 38]);
});

test('the ES contracts do not change the types of tsc', async () => {
  const { plain, errors } = await compare(`${positive}
export const clamp = (xs: number[]): number => Math.max(0, ...xs, Math.min(...xs));
export const parts: Parameters<typeof Math.min> = [1, 2, 3];
export const check: (value: unknown) => boolean = Number.isInteger;
export const buffer = (a: Uint8Array<SharedArrayBuffer>): SharedArrayBuffer => a.buffer;
export const view = (a: Float32Array): ArrayBufferView => a;
export function set(a: Uint8Array): void { a[0] = 1; }
export const bad: string = Math.max(1, 2);
`);
  expect(errors).toEqual(plain);
  expect(plain).toHaveLength(1);
});

test('the Node contracts do not change the types of tsc', async () => {
  const { plain, errors } = await compare(
    `${positive}
import { statSync, type Stats } from 'node:fs';
export const bytes = (b: Buffer): Uint8Array => b;
export const slice = (b: Buffer): Buffer => b.subarray(1);
export const stats = (path: string): Stats => statSync(path);
export const stream = (s: NodeJS.WriteStream): NodeJS.WritableStream => s;
export function write(b: Buffer): void { b[0] = 1; process.exitCode = 2; process.title = 'x'; }
export const bad: string = Buffer.alloc(1);
`,
    'node',
  );
  expect(errors).toEqual(plain);
  expect(plain).toHaveLength(1);
});
