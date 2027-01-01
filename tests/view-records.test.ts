import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  [
    'length',
    'bits: Uint8Array; limit:number',
    'boolean',
    'return table.limit<=table.bits.length;',
    'table.limit !== 0 || result',
    'table.limit !== 0 || !result',
  ],
  ['index', 'bits: Uint8Array', 'number', 'return table.bits[index]??0;', 'result >= 0 && result <= 255', 'result > 0'],
  [
    'optional field',
    'bits?: Uint8Array',
    'number',
    'return table.bits === undefined ? 0 : table.bits.length;',
    'table.bits !== undefined || result === 0',
    'table.bits !== undefined || result !== 0',
  ],
  [
    'pattern',
    'bits: Float32Array; width:number',
    'number',
    'const {width,bits}=table; return bits.length>=0?width:width;',
    'Object.is(result, table.width)',
    '!Object.is(result, table.width)',
  ],
])('read a typed array field: %s', async (_, fields, sort, body, property, replacement) => {
  await expectProofPair({
    source: `interface Table { ${fields} }
    /** @ensures target: ${property} */
    export function subject(table:Table,index:number):${sort}{${body}}`,
    property,
    replacement,
    witness: {},
  });
});

test('a typed array reached by two paths can share its storage', async () => {
  await expectProofPair({
    source: `interface Image { data: Uint8Array }
    /** @requires image.data.length > 0 && bytes.length > 0
     * @ensures target: image.data[0] === 1 */
    export function subject(image:Image,bytes:Uint8Array):void{
      bytes[0]=2;
      image.data[0]=1;
    }`,
    property: 'image.data[0] === 1',
    replacement: 'bytes[0] === 2',
    witness: {},
  });
});

test('a new record contains a fresh view', async () => {
  await expectProofPair({
    source: `interface Table { readonly bits:Uint8Array; readonly limit:number }
   /** @ensures target: result.limit === 8 && result.bits.length === 8 && result.bits[0] === 0 */
   export function subject():Table {return {bits:new Uint8Array(8),limit:8};}`,
    property: 'result.limit === 8 && result.bits.length === 8 && result.bits[0] === 0',
    replacement: 'result.bits[0] === 1',
    witness: {},
  });
});

test('a new record retains a local view after a loop', async () => {
  await expectProofPair({
    source: `interface Image { readonly width:number; readonly data:Float32Array }
   /** @requires Number.isInteger(width) && width >= 0 && width <= 1000
    * @ensures target: result.width === width && result.data.length === width */
   export function subject(width:number):Image {
     const data=new Float32Array(width);
     for(let i=0;i<width;i++) data[i]=1;
     return {width,data};
   }`,
    property: 'result.width === width && result.data.length === width',
    replacement: 'result.width !== width',
    witness: {},
  });
});

test('a view write can precede a fresh scalar record result', async () => {
  await expectProofPair({
    source: `interface Size { width:number; height:number }
   /** @ensures target: result.width === result.height */
   export function subject(bytes:Uint8Array):Size {
     if(bytes.length>0) bytes[0]=0;
     return {width:bytes.length,height:bytes.length};
   }`,
    property: 'result.width === result.height',
    replacement: 'result.width !== result.height',
    witness: {},
  });
});

test('a fractional index in a view field uses the fallback', async () => {
  await expectProofPair({
    source: `interface Table { bits:Uint8Array }
   /** @ensures target: result === 7 */
   export function subject(table:Table):number {
     return table.bits[0.5] ?? 7;
   }`,
    property: 'result === 7',
    replacement: 'result !== 7',
    witness: {},
  });
});
