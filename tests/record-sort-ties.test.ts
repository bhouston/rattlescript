import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('sorting filtered records by numeric and locale keys preserves the count', async () => {
  await expectProofPair({
    source: `/// <reference lib="es2023" />
interface Item { readonly name: string; readonly size: number }
 /** @ensures target: result.length <= items.length */
 export const subject = (items:readonly Item[]):Item[]=>items.filter(item=>item.name!=="").toSorted((a,b)=>b.size-a.size||a.name.localeCompare(b.name));`,
    property: 'result.length <= items.length',
    replacement: 'result.length > items.length',
    witness: {},
  });
});
