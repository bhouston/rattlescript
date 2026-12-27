import { dom } from './platforms.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-dom-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(source: string) {
  const file = join(dir, 'dom.rts');
  writeFileSync(file, source);
  return verify([file], { numericMode: 'safe-integer', compilerOptions: dom });
}

test('DOM offsets and lengths use their Web IDL bounds, including signed layout positions', async () => {
  const report = await check(`
    function layout(el: HTMLElement, win: Window, screen: Screen): boolean
      ensures result;
    {
      return el.offsetLeft >= -2147483648 && el.clientWidth <= 2147483647 &&
        win.innerWidth >= -2147483648 && screen.colorDepth <= 4294967295;
    }
    function positions(r: Range, text: Text, tokens: DOMTokenList, params: URLSearchParams): boolean
      ensures result;
    {
      return r.startOffset >= 0 && r.endOffset <= 4294967295 &&
        text.length <= 4294967295 && tokens.length >= 0 && params.size >= 0;
    }
    function negativePosition(el: HTMLElement): number
      ensures result >= 0;
    { return el.offsetLeft; }
  `);
  expect(report.verified).toEqual(['layout', 'positions']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test('file sizes, WebSocket queues and offscreen canvas dimensions can exceed 32 bits', async () => {
  const report = await check(`
    function large(file: File, socket: WebSocket, canvas: OffscreenCanvas): boolean
      requires file.size > 4294967295 && socket.bufferedAmount > 4294967295 && canvas.width > 4294967295;
      ensures result;
    {
      return file.size <= 9007199254740991 && socket.readyState <= 3 &&
        socket.bufferedAmount <= 9007199254740991 && canvas.width <= 9007199254740991;
    }
  `);
  expect(report).toEqual({ verified: ['large'], diagnostics: [] });
});

test('checks path radii on each canvas receiver and accepts zero at the boundary', async () => {
  const report = await check(`
    function curves(ctx: CanvasRenderingContext2D, off: OffscreenCanvasRenderingContext2D, path: Path2D, radius: number): number {
      if (radius < 0) return 0;
      ctx.arc(0, 0, radius, 0, 1, false);
      off.arcTo(1, 2, 3, 4, 0);
      path.ellipse(0, 0, 2, radius, 0, 0, 1, true);
      return radius;
    }
    function negative(path: Path2D): number {
      path.ellipse(0, 0, 1, -1, 0, 0, 1, false);
      return 0;
    }
  `);
  expect(report.verified).toEqual(['curves']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Precondition failed calling Path2D.ellipse']);
});

test('checks WebGL enums, clear bits and signed instancing counts', async () => {
  const report = await check(`
    function setup(gl: WebGLRenderingContext, gl2: WebGL2RenderingContext): number {
      gl.frontFace(gl.CCW);
      gl.cullFace(gl.BACK);
      gl.depthFunc(gl.LEQUAL);
      gl.clear(gl.COLOR_BUFFER_BIT + gl.DEPTH_BUFFER_BIT);
      gl2.drawArraysInstanced(gl2.TRIANGLES, 0, 3, 2);
      return 0;
    }
    function badFace(gl: WebGLRenderingContext): number { gl.frontFace(gl.FRONT); return 0; }
    function badMask(gl: WebGL2RenderingContext): number { gl.clear(1); return 0; }
    function overflow(gl: WebGL2RenderingContext): number {
      gl.drawArraysInstanced(gl.POINTS, 0, 1, 2147483648);
      return 0;
    }
  `);
  expect(report.verified).toEqual(['setup']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling WebGLRenderingContext.frontFace',
    'Precondition failed calling WebGL2RenderingContext.clear',
    'Precondition failed calling WebGL2RenderingContext.drawArraysInstanced',
  ]);
});

test('WebGPU accepts signed base vertices but rejects negative first indices and oversized coordinates', async () => {
  const report = await check(`
    function render(pass: GPURenderPassEncoder, bundle: GPURenderBundleEncoder): number {
      pass.setScissorRect(0, 0, 16, 16);
      pass.setStencilReference(4294967295);
      pass.draw(3, 1, 0, 0);
      bundle.drawIndexed(3, 1, 2, -1, 0);
      return 0;
    }
    function negative(pass: GPURenderPassEncoder): number { pass.drawIndexed(3, 1, -1, 0, 0); return 0; }
    function huge(pass: GPURenderPassEncoder): number { pass.setScissorRect(0, 0, 4294967296, 0); return 0; }
  `);
  expect(report.verified).toEqual(['render']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling GPURenderPassEncoder.drawIndexed',
    'Precondition failed calling GPURenderPassEncoder.setScissorRect',
  ]);
});
