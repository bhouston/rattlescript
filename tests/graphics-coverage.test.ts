import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { dom } from './platforms.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-graphics-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(source: string) {
  const file = join(dir, 'graphics.rts');
  writeFileSync(file, source);
  return verify([file], { numericMode: 'mixed', compilerOptions: dom });
}

const packFiles = ['webgl', 'webgl-extensions', 'webgpu'].map((name) =>
  fileURLToPath(new URL(`../packages/core/contracts/dom/${name}.d.ts`, import.meta.url)),
);
const interfaces = new Map<string, ts.InterfaceDeclaration>();
for (const file of packFiles) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  for (const node of source.statements) if (ts.isInterfaceDeclaration(node)) interfaces.set(node.name.text, node);
}
/** Each method with its tags and signature. */
function methods(name: string): Map<string, string> {
  return new Map(
    interfaces
      .get(name)!
      .members.filter(ts.isMethodSignature)
      .map((m) => [m.name.getText(), m.getFullText()]),
  );
}

type Row = [accepted: string[], rejected: string[]];

/** One function per call, so each verdict stands alone. `$` is the receiver. */
async function checkCalls(receiver: string, rows: Record<string, Row>) {
  const expand = (method: string, args: string) =>
    `$.${method}(${args});`.replace(/\b([A-Z][A-Z0-9]*_?[A-Z0-9_x]*)\b(?!\.)/g, '$.$1').replaceAll('$', 'o');
  const good: string[] = [];
  const bad: string[] = [];
  let source = '';
  for (const [method, [accepted, rejected]] of Object.entries(rows)) {
    const add = (args: string, names: string[], prefix: string) => {
      names.push(prefix === 'ok' ? `ok${good.length}` : method);
      source += `function ${prefix}${names.length - 1}(o: ${receiver}): void { ${expand(method, args)} }\n`;
    };
    for (const args of accepted) add(args, good, 'ok');
    for (const args of rejected) add(args, bad, 'bad');
  }
  const report = await check(source);
  expect(report.verified).toEqual(good);
  expect(report.diagnostics.map((d) => d.message)).toEqual(
    bad.map((method) => `Precondition failed calling ${receiver}.${method}`),
  );
}

const cap: Row = [['BLEND', 'SAMPLE_COVERAGE'], ['TEXTURE_2D']];
const rect: Row = [['-5, -5, 0, 2147483647'], ['0, 0, 2147483648, 1', '0, 0, 1, -1', '-2147483649, 0, 1, 1']];
const face = 'FRONT_AND_BACK';

const webgl: Record<string, Row> = {
  activeTexture: [
    ['TEXTURE0', 'TEXTURE0 + 31'],
    ['0', 'TEXTURE0 + 32'],
  ],
  blendColor: [['0.5, -1, 2, 1'], []],
  blendEquation: [['FUNC_REVERSE_SUBTRACT'], ['32775', 'ONE']],
  blendEquationSeparate: [['FUNC_ADD, FUNC_SUBTRACT'], ['ONE, FUNC_ADD', 'FUNC_ADD, ONE']],
  blendFunc: [
    ['SRC_ALPHA, ONE_MINUS_SRC_ALPHA', 'SRC_ALPHA_SATURATE, ONE', 'CONSTANT_COLOR, ONE_MINUS_CONSTANT_COLOR'],
    ['2, ONE', 'ONE, SRC_ALPHA_SATURATE', 'CONSTANT_COLOR, CONSTANT_ALPHA', 'ONE_MINUS_CONSTANT_ALPHA, CONSTANT_COLOR'],
  ],
  blendFuncSeparate: [
    ['CONSTANT_COLOR, ZERO, CONSTANT_ALPHA, ONE'],
    ['ONE, ONE, ONE, FUNC_ADD', 'CONSTANT_ALPHA, CONSTANT_COLOR, ONE, ONE', 'ONE, ONE, 777, ONE'],
  ],
  clearColor: [['0, 0.5, 1, 2'], []],
  clearDepth: [['0.5'], []],
  clearStencil: [['-1'], ['2147483648']],
  colorMask: [['true, false, true, false'], []],
  cullFace: [['BACK'], ['CW']],
  depthFunc: [
    ['NEVER', 'ALWAYS'],
    ['511', '520'],
  ],
  depthMask: [['false'], []],
  depthRange: [['0.25, 0.25'], ['1, 0', '0 / 0, 1']],
  disable: cap,
  enable: cap,
  isEnabled: cap,
  frontFace: [['CW'], ['FRONT']],
  hint: [['GENERATE_MIPMAP_HINT, NICEST'], ['35723, NICEST', 'GENERATE_MIPMAP_HINT, NONE']],
  lineWidth: [['0.5'], ['0', '-1', '0 / 0']],
  polygonOffset: [['-1.5, 4'], []],
  sampleCoverage: [['0.5, true'], []],
  scissor: rect,
  viewport: rect,
  stencilFunc: [['ALWAYS, -1, 4294967295'], ['0, 0, 0', 'LESS, 2147483648, 0', 'LESS, 0, -1']],
  stencilFuncSeparate: [[`${face}, LESS, 1, 255`], ['CW, LESS, 1, 255', 'BACK, 0, 1, 255']],
  stencilMask: [['4294967295'], ['-1', '4294967296']],
  stencilMaskSeparate: [['BACK, 255'], ['CCW, 255']],
  stencilOp: [
    ['KEEP, INCR_WRAP, INVERT', 'ZERO, REPLACE, DECR'],
    ['ONE, KEEP, KEEP', 'KEEP, KEEP, 7684'],
  ],
  stencilOpSeparate: [[`${face}, KEEP, KEEP, DECR_WRAP`], ['0, KEEP, KEEP, KEEP', 'BACK, KEEP, NONE + 1, KEEP']],
  pixelStorei: [
    ['UNPACK_ALIGNMENT, 8', 'UNPACK_FLIP_Y_WEBGL, 1', 'UNPACK_COLORSPACE_CONVERSION_WEBGL, NONE'],
    ['PACK_ALIGNMENT, 3', '3314, 0', 'UNPACK_COLORSPACE_CONVERSION_WEBGL, 1'],
  ],
  bufferData: [
    ['ARRAY_BUFFER, 0, STATIC_DRAW'],
    ['ARRAY_BUFFER, -1, STATIC_DRAW', '35345, 4, STATIC_DRAW', 'ARRAY_BUFFER, 4, 35045'],
  ],
  enableVertexAttribArray: [['0'], ['-1']],
  disableVertexAttribArray: [['0'], ['4294967296']],
  vertexAttrib1f: [['0, 1.5'], ['-1, 1.5']],
  vertexAttrib2f: [['0, 1.5, 2'], ['-1, 1.5, 2']],
  vertexAttrib3f: [['0, 1.5, 2, 3'], ['-1, 1.5, 2, 3']],
  vertexAttrib4f: [['0, 1.5, 2, 3, 4'], ['-1, 1.5, 2, 3, 4']],
  vertexAttribPointer: [
    ['0, 3, FLOAT, false, 252, 12', '1, 4, UNSIGNED_BYTE, true, 255, 7', '2, 2, SHORT, false, 6, 2'],
    [
      '0, 5, FLOAT, false, 0, 0',
      '0, 0, FLOAT, false, 0, 0',
      '0, 3, INT, false, 0, 0',
      '0, 3, FLOAT, false, 256, 0',
      '0, 3, FLOAT, false, 0, 2',
      '0, 3, FLOAT, false, 14, 0',
      '0, 2, SHORT, false, 0, 1',
      '0, 3, FLOAT, false, 0, -4',
    ],
  ],
  clear: [
    ['COLOR_BUFFER_BIT + STENCIL_BUFFER_BIT', '0'],
    ['1', 'COLOR_BUFFER_BIT + COLOR_BUFFER_BIT'],
  ],
  drawArrays: [['TRIANGLE_FAN, 0, 0'], ['7, 0, 3', 'POINTS, -1, 3', 'POINTS, 0, 2147483648']],
  drawElements: [
    ['TRIANGLES, 3, UNSIGNED_SHORT, 6', 'LINES, 2, UNSIGNED_BYTE, 5'],
    ['TRIANGLES, 3, UNSIGNED_SHORT, 5', 'TRIANGLES, 3, UNSIGNED_INT, 4', 'TRIANGLES, 3, SHORT, 0'],
  ],
  finish: [[''], []],
  flush: [[''], []],
  generateMipmap: [['TEXTURE_CUBE_MAP'], ['TEXTURE_CUBE_MAP_POSITIVE_X', '32879']],
  texParameteri: [
    ['TEXTURE_2D, TEXTURE_MIN_FILTER, LINEAR_MIPMAP_LINEAR', 'TEXTURE_2D, TEXTURE_WRAP_S, CLAMP_TO_EDGE'],
    [
      'TEXTURE_2D, TEXTURE_MAG_FILTER, LINEAR_MIPMAP_LINEAR',
      'TEXTURE_2D, TEXTURE_WRAP_T, LINEAR',
      'TEXTURE_CUBE_MAP_POSITIVE_X, TEXTURE_WRAP_T, REPEAT',
      'TEXTURE_2D, 32882, REPEAT',
    ],
  ],
  copyTexImage2D: [
    ['TEXTURE_2D, 0, RGB, -1, -1, 3, 5, 0', 'TEXTURE_CUBE_MAP_NEGATIVE_Z, 2, RGBA, 0, 0, 16, 16, 0'],
    [
      'TEXTURE_2D, 1, RGB, 0, 0, 3, 4, 0',
      'TEXTURE_CUBE_MAP_POSITIVE_X, 0, RGBA, 0, 0, 16, 8, 0',
      'TEXTURE_2D, 0, RGB, 0, 0, 4, 4, 1',
      'TEXTURE_2D, 0, RGBA4, 0, 0, 4, 4, 0',
      'TEXTURE_CUBE_MAP, 0, RGBA, 0, 0, 4, 4, 0',
    ],
  ],
  copyTexSubImage2D: [
    ['TEXTURE_2D, 1, 0, 3, -2, 0, 4, 4'],
    ['TEXTURE_2D, 1, -1, 3, 0, 0, 4, 4', 'TEXTURE_2D, -1, 0, 0, 0, 0, 4, 4', 'TEXTURE_2D, 0, 0, 0, 0, 0, -4, 4'],
  ],
  checkFramebufferStatus: [['FRAMEBUFFER'], ['RENDERBUFFER']],
  renderbufferStorage: [
    ['RENDERBUFFER, DEPTH_STENCIL, 0, 4'],
    ['RENDERBUFFER, RGBA, 4, 4', 'FRAMEBUFFER, RGBA4, 4, 4', 'RENDERBUFFER, RGBA4, 4, 2147483648'],
  ],
  getError: [[''], []],
  isContextLost: [[''], []],
};

const cap2: Row = [['RASTERIZER_DISCARD'], ['TEXTURE_2D']];
const pixels = 'RGBA, UNSIGNED_BYTE';
/** WebGL 2 methods that WebGL does not declare, or that take different arguments there. */
const webgl2: Record<string, Row> = {
  blendEquation: [['MAX'], ['32777']],
  blendEquationSeparate: [['MIN, FUNC_ADD'], ['MIN, ZERO']],
  blendFunc: [['ONE, SRC_ALPHA_SATURATE'], ['CONSTANT_ALPHA, CONSTANT_COLOR']],
  blendFuncSeparate: [['ONE, SRC_ALPHA_SATURATE, ONE, ZERO'], ['ONE, 777, ONE, ZERO']],
  disable: cap2,
  enable: cap2,
  isEnabled: cap2,
  hint: [['FRAGMENT_SHADER_DERIVATIVE_HINT, FASTEST'], ['FRAGMENT_SHADER_DERIVATIVE_HINT, ZERO']],
  pixelStorei: [
    ['UNPACK_ROW_LENGTH, 0', 'UNPACK_SKIP_IMAGES, 9'],
    ['PACK_SKIP_ROWS, -1', 'UNPACK_ALIGNMENT, 0'],
  ],
  bufferData: [['UNIFORM_BUFFER, 64, DYNAMIC_COPY'], ['TEXTURE_2D, 64, DYNAMIC_COPY']],
  copyBufferSubData: [
    ['COPY_READ_BUFFER, COPY_WRITE_BUFFER, 0, 0, 16', 'UNIFORM_BUFFER, UNIFORM_BUFFER, 0, 16, 16'],
    ['UNIFORM_BUFFER, UNIFORM_BUFFER, 0, 15, 16', 'COPY_READ_BUFFER, COPY_WRITE_BUFFER, 0, -1, 16'],
  ],
  vertexAttribPointer: [
    ['0, 4, INT_2_10_10_10_REV, true, 4, 0', '0, 3, HALF_FLOAT, false, 6, 2', '0, 1, UNSIGNED_INT, false, 0, 4'],
    ['0, 3, INT_2_10_10_10_REV, true, 4, 0', '0, 3, HALF_FLOAT, false, 6, 1', '0, 1, UNSIGNED_INT, false, 0, 2'],
  ],
  vertexAttribIPointer: [['0, 4, INT, 16, 0'], ['0, 4, FLOAT, 16, 0', '0, 4, INT, 14, 0', '0, 5, INT, 16, 0']],
  vertexAttribI4i: [['0, -1, 0, 1, 2147483647'], ['0, -1, 0, 1, 2147483648']],
  vertexAttribI4ui: [['0, 0, 0, 1, 4294967295'], ['0, -1, 0, 1, 1']],
  vertexAttribDivisor: [['3, 1'], ['3, -1']],
  clearBufferfi: [['DEPTH_STENCIL, 0, 1, 0'], ['DEPTH_STENCIL, 1, 1, 0', 'DEPTH_COMPONENT, 0, 1, 0']],
  drawElements: [['TRIANGLES, 3, UNSIGNED_INT, 8'], ['TRIANGLES, 3, UNSIGNED_INT, 6']],
  drawArraysInstanced: [['TRIANGLES, 0, 3, 0'], ['TRIANGLES, 0, 3, -1', 'TRIANGLES, 0, 3, 2147483648']],
  drawElementsInstanced: [
    ['TRIANGLES, 3, UNSIGNED_INT, 8, 2'],
    ['TRIANGLES, 3, UNSIGNED_INT, 6, 2', 'TRIANGLES, 3, UNSIGNED_INT, 8, 2147483648'],
  ],
  drawRangeElements: [['TRIANGLES, 2, 2, 3, UNSIGNED_BYTE, 1'], ['TRIANGLES, 3, 2, 3, UNSIGNED_BYTE, 1']],
  beginTransformFeedback: [['TRIANGLES'], ['TRIANGLE_STRIP']],
  endTransformFeedback: [[''], []],
  pauseTransformFeedback: [[''], []],
  resumeTransformFeedback: [[''], []],
  endQuery: [['ANY_SAMPLES_PASSED_CONSERVATIVE'], ['NONE']],
  generateMipmap: [['TEXTURE_2D_ARRAY'], ['TEXTURE_CUBE_MAP_NEGATIVE_X']],
  texParameteri: [
    ['TEXTURE_3D, TEXTURE_WRAP_R, REPEAT', 'TEXTURE_2D, TEXTURE_COMPARE_MODE, COMPARE_REF_TO_TEXTURE'],
    ['TEXTURE_2D, TEXTURE_BASE_LEVEL, -1', 'TEXTURE_2D, TEXTURE_COMPARE_FUNC, NONE'],
  ],
  texParameterf: [['TEXTURE_2D, TEXTURE_MAX_LOD, 2.5'], ['TEXTURE_2D, TEXTURE_WRAP_S, 2.5']],
  copyTexImage2D: [
    ['TEXTURE_2D, 1, RGBA8, 0, 0, 3, 5, 0'],
    ['TEXTURE_2D, 0, RGBA16F, 0, 0, 4, 4, 0', 'TEXTURE_CUBE_MAP_POSITIVE_X, 0, RGBA8, 0, 0, 4, 5, 0'],
  ],
  copyTexSubImage3D: [
    ['TEXTURE_2D_ARRAY, 0, 0, 0, 3, -1, 0, 4, 4'],
    ['TEXTURE_2D, 0, 0, 0, 3, 0, 0, 4, 4', 'TEXTURE_3D, 0, 0, 0, -1, 0, 0, 4, 4'],
  ],
  texStorage2D: [
    [
      'TEXTURE_2D, 9, RGBA8, 256, 1',
      'TEXTURE_2D, 1, DEPTH24_STENCIL8, 1, 1',
      'TEXTURE_CUBE_MAP, 1, SRGB8_ALPHA8, 4, 4',
    ],
    [
      'TEXTURE_2D, 10, RGBA8, 256, 256',
      'TEXTURE_2D, 9, RGBA8, 255, 255',
      'TEXTURE_2D, 0, RGBA8, 4, 4',
      'TEXTURE_2D, 1, RGBA, 4, 4',
      'TEXTURE_2D, 1, RGBA8, 0, 4',
      'TEXTURE_CUBE_MAP, 1, RGBA8, 4, 8',
    ],
  ],
  texStorage3D: [
    ['TEXTURE_3D, 6, R8, 1, 2, 32', 'TEXTURE_2D_ARRAY, 2, DEPTH_COMPONENT16, 2, 2, 32'],
    ['TEXTURE_2D_ARRAY, 3, R8, 2, 2, 32', 'TEXTURE_3D, 1, DEPTH_COMPONENT16, 2, 2, 2', 'TEXTURE_3D, 1, R8, 2, 2, 0'],
  ],
  texImage2D: [
    [`TEXTURE_2D, 0, SRGB8_ALPHA8, 4, 4, 0, ${pixels}, 0`, 'TEXTURE_2D, 0, R32F, 4, 4, 0, RED, FLOAT, 8'],
    [
      'TEXTURE_2D, 0, RGBA8, 4, 4, 0, RGBA, FLOAT, 0',
      `TEXTURE_2D, 0, RGB8, 4, 4, 0, ${pixels}, 0`,
      'TEXTURE_2D, 0, R32F, 4, 4, 0, RED, FLOAT, 6',
      `TEXTURE_2D, 0, RGBA8, 4, 4, 1, ${pixels}, 0`,
    ],
  ],
  texImage3D: [
    [`TEXTURE_3D, 0, RGBA8, 4, 4, 4, 0, ${pixels}, 1`],
    [`TEXTURE_2D, 0, RGBA8, 4, 4, 4, 0, ${pixels}, 0`, 'TEXTURE_3D, 0, R8UI, 4, 4, 4, 0, RED, UNSIGNED_BYTE, 0'],
  ],
  texSubImage2D: [
    [`TEXTURE_2D, 0, 1, 2, 4, 4, ${pixels}, 3`],
    ['TEXTURE_2D, 0, 1, 2, 4, 4, RGB, UNSIGNED_SHORT_4_4_4_4, 0', `TEXTURE_2D, 0, -1, 2, 4, 4, ${pixels}, 3`],
  ],
  texSubImage3D: [
    [`TEXTURE_2D_ARRAY, 0, 1, 2, 3, 4, 4, 1, ${pixels}, 3`],
    [`TEXTURE_2D_ARRAY, 0, 1, 2, -3, 4, 4, 1, ${pixels}, 3`, `TEXTURE_2D, 0, 1, 2, 3, 4, 4, 1, ${pixels}, 3`],
  ],
  checkFramebufferStatus: [['READ_FRAMEBUFFER'], ['BACK']],
  renderbufferStorage: [['RENDERBUFFER, RGBA32UI, 4, 4'], ['RENDERBUFFER, RGBA16F, 4, 4']],
  renderbufferStorageMultisample: [
    ['RENDERBUFFER, 4, RGBA8, 4, 4', 'RENDERBUFFER, 0, RGBA8UI, 4, 4'],
    ['RENDERBUFFER, 4, RGBA8UI, 4, 4', 'RENDERBUFFER, -1, RGBA8, 4, 4'],
  ],
  blitFramebuffer: [
    [
      '4, 4, 0, 0, 0, 0, 8, 8, COLOR_BUFFER_BIT, LINEAR',
      '0, 0, 4, 4, 0, 0, 4, 4, COLOR_BUFFER_BIT + DEPTH_BUFFER_BIT, NEAREST',
    ],
    [
      '0, 0, 4, 4, 0, 0, 8, 8, DEPTH_BUFFER_BIT, LINEAR',
      '-2, 0, 2147483647, 4, 0, 0, 8, 8, COLOR_BUFFER_BIT, NEAREST',
      '0, 0, 4, 4, 0, 0, 4, 4, COLOR_BUFFER_BIT, REPEAT',
    ],
  ],
  readBuffer: [
    ['BACK', 'NONE', 'COLOR_ATTACHMENT0 + 15'],
    ['FRONT', 'COLOR_ATTACHMENT0 + 16'],
  ],
  readPixels: [
    [`-1, 0, 4, 4, ${pixels}, 3`, '0, 0, 4, 4, RGBA, FLOAT, 4'],
    ['0, 0, 4, 4, RGBA, FLOAT, 2', '0, 0, 4, 4, RGBA, DEPTH_COMPONENT, 0', `0, 0, -4, 4, ${pixels}, 0`],
  ],
};

const extensions: Record<string, Record<string, Row>> = {
  ANGLE_instanced_arrays: {
    drawArraysInstancedANGLE: [['4, 0, 3, 2'], ['7, 0, 3, 2', '4, 0, 3, 2147483648']],
    drawElementsInstancedANGLE: [['4, 3, 5123, 2, 2'], ['4, 3, 5123, 1, 2', '4, 3, 5125, 0, 2']],
    vertexAttribDivisorANGLE: [['0, 1'], ['0, -1']],
  },
  OES_draw_buffers_indexed: {
    enableiOES: [['3042, 1'], ['3024, 1']],
    disableiOES: [['3042, 0'], ['3042, -1']],
    blendEquationiOES: [['1, 32774'], ['1, 0']],
    blendEquationSeparateiOES: [['1, 32774, 32776'], ['1, 32774, 32777']],
    blendFunciOES: [['1, 770, 771'], ['1, 32769, 32771', '1, 777, 0']],
    blendFuncSeparateiOES: [['1, 770, 771, 1, 0'], ['1, 32769, 32771, 1, 0', '1, 1, 1, 1, 2']],
    colorMaskiOES: [['1, true, true, false, true'], ['-1, true, true, false, true']],
  },
};

const limit32 = '4294967295, 4294967295';
const draw: Row = [[`${limit32}, ${limit32}`], ['3, 1, -1, 0', '4294967296, 1, 0, 0']];
const drawIndexed: Row = [['3, 1, 0, -2147483648, 0'], ['3, 1, 0, -2147483649, 0', '3, 1, 0, 2147483648, 0']];
const plain: Row = [[''], []];
const webgpu: Record<string, Record<string, Row>> = {
  GPUBuffer: { unmap: plain, destroy: plain },
  GPUTexture: { destroy: plain },
  GPUQuerySet: { destroy: plain },
  GPUComputePassEncoder: {
    dispatchWorkgroups: [['0, 1, 65535'], ['65536, 1, 1', '1, -1, 1', '1, 1, 65536']],
    end: plain,
  },
  GPURenderPassEncoder: {
    setScissorRect: [['0, 0, 0, 4294967295'], ['-1, 0, 1, 1']],
    setStencilReference: [['4294967295'], ['-1']],
    setViewport: [
      ['-0.5, 0, 10.5, 0, 0, 1', '0, 0, 1, 1, 0.5, 0.5'],
      ['0, 0, -1, 1, 0, 1', '0, 0, 1, 1, 1, 0', '0, 0, 1, 1, 0, 1.5', '0 / 0, 0, 1, 1, 0, 1', '1e39, 0, 1, 1, 0, 1'],
    ],
    beginOcclusionQuery: [['0'], ['-1']],
    endOcclusionQuery: plain,
    end: plain,
    draw,
    drawIndexed,
  },
  GPURenderBundleEncoder: { draw, drawIndexed },
};

describe('every graphics call has a caller that verifies and callers that do not', () => {
  const all: [string, Record<string, Row>][] = [
    ['WebGLRenderingContext', webgl],
    ['WebGL2RenderingContext', webgl2],
    ...Object.entries(extensions),
    ...Object.entries(webgpu),
  ];
  test.each(all)('%s', async (receiver, rows) => checkCalls(receiver, rows), 120_000);

  test('the tables name every method', () => {
    const tables = new Map(all);
    const one = methods('WebGLRenderingContext');
    for (const name of interfaces.keys()) {
      const rows = tables.get(name) ?? {};
      const missing = [...methods(name)]
        // WebGL covers a WebGL 2 method with the same declaration.
        .filter(
          ([method, text]) => !(method in rows) && !(name === 'WebGL2RenderingContext' && one.get(method) === text),
        )
        .map(([method]) => method);
      expect(missing, name).toEqual([]);
    }
  });
});

test('WebGL constants and signatures agree with lib.dom.d.ts', () => {
  const file = join(dir, 'lib.ts');
  const names = [...interfaces.keys()].filter((name) => !name.startsWith('GPU'));
  writeFileSync(file, names.map((name) => `declare const ${name}_: ${name};`).join('\n'));
  const program = ts.createProgram([file], { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], types: [], strict: true });
  expect(program.getSemanticDiagnostics(program.getSourceFile(file))).toEqual([]);
  const checker = program.getTypeChecker();
  let constants = 0;
  program.getSourceFile(file)!.forEachChild((node) => {
    if (!ts.isVariableStatement(node)) return;
    const declaration = node.declarationList.declarations[0]!;
    const type = checker.getTypeAtLocation(declaration);
    const name = checker.typeToString(type);
    for (const member of interfaces.get(name)!.members) {
      const key = member.name!.getText();
      // In the WebGL IDL, but not in the lib.dom.d.ts of this TypeScript version.
      if (key === 'drawingBufferFormat') continue;
      const symbol = type.getProperty(key);
      expect(symbol, `${name}.${key}`).toBeDefined();
      const memberType = checker.getTypeOfSymbol(symbol!);
      if (ts.isMethodSignature(member)) {
        const kind = (text: string) => (text === 'boolean' || text === 'void' ? text : 'number');
        const wanted = [...member.parameters.map((p) => p.type!), member.type!].map((t) => kind(t.getText())).join();
        const actual = memberType
          .getCallSignatures()
          .map((s) =>
            [...s.parameters.map((p) => checker.getTypeOfSymbol(p)), s.getReturnType()]
              .map((t) => checker.typeToString(t))
              .join(),
          )
          .map((text) => text.replaceAll('number | boolean', 'number'));
        expect(
          actual.some((text) => text === wanted),
          `${name}.${key}: ${wanted} in ${actual.join(' | ')}`,
        ).toBe(true);
      } else if (memberType.isNumberLiteral()) {
        constants++;
        const range = `@range ${memberType.value} ${memberType.value} `;
        expect(
          member.getFullText().replace(/\s+/g, ' ').replaceAll('Uint32.MAX_VALUE', '4294967295'),
          `${name}.${key}`,
        ).toContain(range);
      } else expect(key, `${name}.${key} is a constant without a literal type`).toMatch(/^[a-z]/);
    }
  });
  expect(constants).toBeGreaterThan(400);
});

test('enum results are limited to the values that the specification lists', async () => {
  const report = await check(`
    function error(gl: WebGLRenderingContext): int ensures result === gl.NO_ERROR || result >= gl.INVALID_ENUM; {
      return gl.getError();
    }
    function status(gl: WebGL2RenderingContext): int
      ensures result === 0 || (result >= gl.FRAMEBUFFER_COMPLETE && result <= 38451);
    { return gl.checkFramebufferStatus(gl.FRAMEBUFFER); }
    function noError(gl: WebGLRenderingContext): int ensures result === gl.NO_ERROR; { return gl.getError(); }
    function sameError(gl: WebGL2RenderingContext): boolean ensures result; { return gl.getError() === gl.getError(); }
    function complete(gl: WebGLRenderingContext): int ensures result !== 0; {
      return gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    }
  `);
  expect(report.verified).toEqual(['error', 'status']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(Array(3).fill('Postcondition failed'));
});

test('WebGPU flags are distinct bits with the values in the specification', async () => {
  // https://gpuweb.github.io/gpuweb/#namespacedef-gpubufferusage and the namespaces beside it.
  const flags = {
    GPUBufferUsage: 'MAP_READ MAP_WRITE COPY_SRC COPY_DST INDEX VERTEX UNIFORM STORAGE INDIRECT QUERY_RESOLVE',
    GPUMapMode: 'READ WRITE',
    GPUTextureUsage: 'COPY_SRC COPY_DST TEXTURE_BINDING STORAGE_BINDING RENDER_ATTACHMENT TRANSIENT_ATTACHMENT',
    GPUShaderStage: 'VERTEX FRAGMENT COMPUTE',
    GPUColorWrite: 'RED GREEN BLUE ALPHA',
  };
  let source =
    'function all(o: GPUColorWrite): int ensures result === o.RED + o.GREEN + o.BLUE + o.ALPHA; { return o.ALL; }\n';
  for (const [name, list] of Object.entries(flags)) {
    const keys = list.split(' ');
    expect(
      interfaces
        .get(name)!
        .members.map((m) => m.name!.getText())
        .filter((k) => k !== 'ALL'),
    ).toEqual(keys);
    source += `function ${name}Values(o: ${name}): boolean ensures result; {
      return ${keys.map((key, i) => `o.${key} === ${2 ** i}`).join(' && ')}; }\n`;
  }
  source += 'function wrong(o: GPUBufferUsage): boolean ensures result; { return o.VERTEX === o.INDEX; }';
  const report = await check(source);
  expect(report.verified).toEqual(['all', ...Object.keys(flags).map((name) => `${name}Values`)]);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test('WebGPU limits are at least their defaults and leave the actual limit open', async () => {
  const report = await check(`
    function floors(l: GPUSupportedLimits): boolean ensures result; {
      return l.maxTextureDimension2D >= 4096 && l.maxTextureDimension3D >= 2048 && l.maxBindGroups >= 4 &&
        l.maxUniformBufferBindingSize >= 16384 && l.maxStorageBufferBindingSize >= 134217728 &&
        l.maxBufferSize >= 268435456 && l.maxComputeWorkgroupSizeZ >= 64 && l.maxColorAttachments >= 4 &&
        l.maxComputeWorkgroupsPerDimension >= 65535 && l.minUniformBufferOffsetAlignment >= 32 &&
        l.minStorageBufferOffsetAlignment <= 256;
    }
    function subgroups(info: GPUAdapterInfo): boolean ensures result; {
      return info.subgroupMinSize >= 4 && info.subgroupMaxSize <= 128;
    }
    function core(l: GPUSupportedLimits): boolean ensures result; { return l.maxTextureDimension2D >= 8192; }
    function vertexStorage(l: GPUSupportedLimits): boolean ensures result; {
      return l.maxStorageBuffersInVertexStage >= 1;
    }
    function alignment(l: GPUSupportedLimits): boolean ensures result; {
      return l.minUniformBufferOffsetAlignment === 256;
    }
    function ordered(info: GPUAdapterInfo): boolean ensures result; {
      return info.subgroupMinSize <= info.subgroupMaxSize;
    }
  `);
  expect(report.verified).toEqual(['floors', 'subgroups']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(Array(4).fill('Postcondition failed'));
});
