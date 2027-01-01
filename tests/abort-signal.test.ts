import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { checker } from './adversarial-helpers.js';
import { dom } from './platforms.js';
import { expectProofPair } from './proof-pair.js';

const check: typeof verify = (files) => verify(files, { compilerOptions: dom });

test('a signal may already have been aborted', async () => {
  await expectProofPair(
    {
      source: `/** @ensures target: implies(!signal.aborted, result === text) */
      export function subject(text: string, signal: AbortSignal): string {
        return signal.aborted ? 'stopped' : text;
      }`,
      property: 'implies(!signal.aborted, result === text)',
      replacement: 'result === text',
      witness: { 'signal.aborted': 'true' },
    },
    check,
  );
});

test('a fresh controller starts with a live signal', async () => {
  await expectProofPair(
    {
      source: `/** @ensures target: !result */
      export function subject(): boolean {
        const controller = new AbortController();
        return controller.signal.aborted;
      }`,
      property: '!result',
      replacement: 'result',
      witness: {},
    },
    check,
  );
});

const fixture = checker('abort-');

test('mutating a controller loses the initial guarantee', async () => {
  const report = await fixture(
    `/**
    * @returns {boolean}
    * @ensures !result
    */
    export function subject() {
      const controller = new AbortController();
      controller.abort();
      return controller.signal.aborted;
    }`,
    { compilerOptions: dom },
  );
  expect(report.diagnostics.map((d) => d.message)).toContain(
    'A new AbortController supports only direct reads of its signal.aborted',
  );
});
