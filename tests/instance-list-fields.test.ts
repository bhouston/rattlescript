import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-instance-lists-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
let id = 0;
async function check(source: string, js = false) {
  const file = join(directory, 'case' + ++id + (js ? '.js' : '.ts'));
  writeFileSync(file, source);
  return verify([file], js ? { isolated: true, numericMode: 'float64' } : {});
}

const track = `
export class Clip {
  private playing = false;
  private duration = 0;
  /** @ensures this.playing === false */
  stop(): void { this.playing = false; }
  /** @ensures Object.is(result, this.duration) */
  getDuration(): number { return this.duration; }
}
export class Track {
  private active = false;
  private total = 0;
  private clips: Array<Clip> = [];
`;

test.each([
  [
    'stop(): void { for (const clip of this.clips) clip.stop(); this.active = false; }',
    'this.active === false',
    'this.active === true',
  ],
  [
    'measure(): void { let max = 0; for (const clip of this.clips) max = Math.max(max,clip.getDuration()); this.total = max; this.active = false; }',
    'this.active === false',
    'this.active === true',
  ],
  [
    'durations(): readonly number[] { return this.clips.map(clip => clip.getDuration()); }',
    'result.length === this.clips.length',
    'result.length !== this.clips.length',
  ],
  [
    'has(clip: Clip): boolean { return this.clips.some(other => other === clip); }',
    'implies(this.clips.length === 0, !result)',
    'implies(this.clips.length === 0, result)',
  ],
])('verify a scan of class instances: %s', async (method, property, replacement) => {
  await expectProofPair({
    source: `${track}
  /** @ensures target: ${property} */
  ${method}
}`,
    name: 'Track.' + method.split('(')[0],
    property,
    replacement,
    witness: {},
  });
});

test('rejects changes to the length in a loop', async () => {
  const result = await check(`${track}
  /** @ensures true */
  stop(): void { for (const clip of this.clips) { clip.stop(); this.clips.pop(); } }
}`);
  expect(result.diagnostics[0]?.message).toContain('Changing array lengths');
});

test.each([
  [
    `export class Uniform { constructor() { this.size = 0; } }
 export class Group {
   constructor() {
     /** @type {Array<Uniform>} */
     this.uniforms = [];
   }
   /** @param {Uniform} uniform
    * @return {boolean}
    * @ensures implies(this.uniforms.length === 0, result === false) */
   has(uniform) { const i = this.uniforms.indexOf(uniform); return i !== -1; }
 }`,
    'Group.has',
    'result === false',
    'result === true',
  ],
  [
    `export class Item { constructor() { this.size = 0; } }
 export class Lod {
   constructor() {
     /** @type {Array<{object: Item, distance: float64}>} */
     this.levels = [];
   }
   /** @ensures implies(this.levels.length === 0, result === 0) */
   count() { const levels = this.levels; let far = 0;
     for (let i = 0; i < levels.length; i++) if (levels[i].distance > 9) far = 1;
     return far;
   }
 }`,
    'Lod.count',
    'result === 0',
    'result !== 0',
  ],
])('isolated arrays of instances: %s', async (source, name, property, replacement) => {
  expect((await check(source, true)).verified).toContain(name);
  expect((await check(source.replace(property, replacement), true)).diagnostics).toMatchObject([
    { message: expect.stringMatching(/^Postcondition failed/), counterexample: {} },
  ]);
});

test.each(['for (const clip of this.clips) clip.stop();', 'return this.clips.map(clip => clip.getDuration());'])(
  'checks each callee precondition in %s',
  async (body) => {
    const source = track.replaceAll('/** @ensures', '/** @requires this.duration > 0\n   * @ensures');
    const result = await check(`${source}
    /** @ensures true */
    scan(): ${body.startsWith('return') ? 'readonly number[]' : 'void'} { ${body} }
  }`);
    expect(result.diagnostics[0]?.message).toContain('Precondition failed');
  },
);
