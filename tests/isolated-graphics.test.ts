import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verifyWithAssumptions, type Options } from '../packages/core/src/verify.js';
import { dom } from './platforms.js';

const dir = mkdtempSync(join(tmpdir(), 'isolated-gpu-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(source: string, options: Options = {}) {
  const path = join(dir, 'case' + ++id + '.js');
  writeFileSync(path, source);
  return verifyWithAssumptions([path], { isolated: true, numericMode: 'float64', ...options });
}

const draw = `export class State {
  constructor(){this.count=0}
  /** @param {WebGL2RenderingContext} gl
   * @param {float64} count
   * @ensures target: Object.is(this.count, count)
   */
  draw(gl,count) {
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.count=count;
  }
}`;
const remove = `export class Attributes {
  constructor(){this.count=0}
  /** @param {GPUBuffer} buffer
   * @ensures target: this.count === 1
   */
  remove(buffer) {
    buffer.destroy();
    this.count=1;
  }
}`;

test.each([
  [draw, 'State.draw', 'WebGL2RenderingContext.drawArrays', 'Object.is(this.count, count)'],
  [remove, 'Attributes.remove', 'GPUBuffer.destroy', 'this.count === 1'],
])('check %s and reject the opposite postcondition', async (source, name, call, property) => {
  const report = await check(source);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual([name]);
  const trusted = report.assumptions[0]!.trusted.map((t) => t.name);
  expect(trusted).toContain(call);
  if (source === draw) expect(trusted).toContain('WebGL2RenderingContext.TRIANGLES');
  const failed = await check(source.replace(property, `!(${property})`));
  expect(failed.diagnostics).toMatchObject([
    { clause: 'target', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});

test('the graphics preconditions remain obligations of the method', async () => {
  const failed = await check(draw.replace('0, 3', '0, -1'), { compilerOptions: dom });
  expect(failed.diagnostics[0]?.message).toContain('Precondition failed calling WebGL2RenderingContext.drawArrays');
});

test('an explicit ES library selection leaves the graphics pack out', async () => {
  const report = await check(remove, { compilerOptions: { lib: ['lib.es2022.d.ts'] } });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('Cannot resolve isolated method receiver type GPUBuffer');
});

test('an unapproved contract and an imported namesake cannot justify the call', async () => {
  expect((await check(remove, { approvedContracts: ['es'] })).verified).toEqual([]);
  expect((await check("import {GPUBuffer} from './other.js';\n" + remove)).verified).toEqual([]);
});
