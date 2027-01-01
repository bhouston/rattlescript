import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';

const check = checker('private-fields-');
const source = `export class Clip {
  private count = 0
  private onDoneCallback?: (clip: Clip) => void

  onDone(callback?: (clip: Clip) => void): this {
    this.onDoneCallback = callback
    return this
  }

  /** @ensures Object.is(this.count, old(this.count)) */
  getCallback(): ((clip: Clip) => void) | undefined {
    return this.onDoneCallback
  }
}

export class Scene {
  private total = 0
  private onDoneCallback?: (scene: Scene) => void

  onDone(callback?: (scene: Scene) => void): this {
    this.onDoneCallback = callback
    return this
  }
}
`;
test('independent classes can use the same private callback name (#2959)', async () => {
  const result = await check(source, { contractsOnly: true }, 'ts');
  expect(result).toMatchObject({ verified: ['Clip.getCallback'], diagnostics: [] });
  const wrong = source.replace('return this.onDoneCallback', 'this.count = 1; return this.onDoneCallback');
  expect(await check(wrong, { contractsOnly: true }, 'ts')).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed', counterexample: expect.anything() }],
  });
});

test('a wider private field in another class cannot receive this store (#2959)', async () => {
  const lines = `export class Gap {
   private lines = 1;
   /** @ensures Object.is(this.lines, lines) */
   setLines(lines: number): void { this.lines = lines; }
 }
 export class Wheel {
   private lines: number | 'auto' = 'auto';
   setLines(lines: number | 'auto'): void { this.lines = lines; }
 }`;
  expect(await check(lines, { contractsOnly: true }, 'ts')).toMatchObject({
    verified: ['Gap.setLines'],
    diagnostics: [],
  });
  const broken = lines.replace(
    'private lines = 1;',
    "private lines = 1; reset(lines: number | 'auto') { this.lines = lines; }",
  );
  expect((await check(broken, { contractsOnly: true }, 'ts')).verified).toEqual([]);
});
