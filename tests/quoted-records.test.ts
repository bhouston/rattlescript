import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('quoted keys preserve the values of returned fields', async () => {
  await expectProofPair({
    source: `/** @ensures target: result.start === start && result.end === end */
export function subject(start: string, end: string): {start:string,end:string} {
  return { 'start': start, "end": end };
}`,
    property: 'result.start === start && result.end === end',
    replacement: 'result.start !== start',
    witness: { start: expect.any(String), end: expect.any(String) },
  });
});
test('a quoted header name identifies the same field in code and contracts', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === headers['accept-version'] */
export function subject(headers: { 'accept-version': string }): string { return headers['accept-version']; }`,
    property: "result === headers['accept-version']",
    replacement: "result !== headers['accept-version']",
    witness: { 'headers.accept-version': expect.any(String) },
  });
});
