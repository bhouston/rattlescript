import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('a fresh record replaces only the indexed element', async () => {
  await expectProofPair({
    source: `export interface Entry {size:number}
 /** @requires entries.length > 0
 * @ensures target: entries.length === old(entries.length) && entries[0].size === 0 */
 export function subject(entries:Entry[]):void {entries[0]={size:0};}`,
    property: 'entries.length === old(entries.length) && entries[0].size === 0',
    replacement: 'entries[0].size === 1',
    witness: {},
  });
});
test.each([
  [
    'words.push({start})',
    'words.length < 4294967295',
    'words.length === old(words.length) + 1 && Object.is(words[words.length-1].start,start)',
  ],
  [
    'words.splice(0,1,{start})',
    'words.length > 0',
    'words.length === old(words.length) && Object.is(words[0].start,start)',
  ],
])('record literal in %s', async (statement, requires, property) => {
  await expectProofPair({
    source: `type Word = {start:number}
 /** @requires ${requires}
 * @ensures target: ${property} */
 export function subject(words:Word[], start:number):void {${statement};}`,
    property,
    replacement: 'words.length === 0',
    witness: {},
  });
});
