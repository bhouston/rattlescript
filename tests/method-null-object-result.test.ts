import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { verify } from '../packages/core/src/verify.js';

test.each(['Config', 'GPUCanvasConfiguration'])('a method replaces an absent %s with null', async (name) => {
  await expectProofPair(
    {
      source: `type Config = { format: string; usage?: number };
    export class Surface {
      private config: ${name} | undefined;
      /** @ensures target: (this.config === undefined) === (result === null) */
      getConfiguration(): ${name} | null {
        return this.config ?? null;
      }
    }`,
      property: '(this.config === undefined) === (result === null)',
      replacement: 'result !== null',
      name: 'Surface.getConfiguration',
      witness: {},
    },
    (files) => verify(files, { compilerOptions: { lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'] } }),
  );
});
