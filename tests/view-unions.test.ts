import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  ['bytes: Uint8Array | null', 'null'],
  ['bytes?: Uint8Array', 'undefined'],
])('length when present: %s', async (param, nil) => {
  const property = `bytes !== ${nil} || result === 0`;
  await expectProofPair({
    source: `/** @ensures target: ${property} */
    export function subject(${param}): number {return bytes===${nil}?0:bytes.length;}`,
    property,
    replacement: `bytes !== ${nil} || result !== 0`,
    witness: {},
  });
});

test('different kinds of views share a length operation', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === samples.length */
  export function subject(samples:Uint8Array|Float32Array):number{return samples.length;}`,
    property: 'result === samples.length',
    replacement: 'result < 4294967296',
    witness: {},
  });
});

test('a typed array result can be null', async () => {
  await expectProofPair({
    source: `/** @ensures target: size !== 0 || result === null */
  export function subject(size:number):Uint8Array|null{
    if(!Number.isInteger(size)||size<=0||size>1000) return null;
    return new Uint8Array(size);
  }`,
    property: 'size !== 0 || result === null',
    replacement: 'size !== 0 || result !== null',
    witness: {},
  });
});
