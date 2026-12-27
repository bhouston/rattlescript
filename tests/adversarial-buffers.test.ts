import { node } from './platforms.js';
/* oxlint-disable unicorn/consistent-function-scoping -- replay helpers stay next to their fixtures */
// Mutation suite for isolated typed-buffer projections and DataView reads (#174).
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { checker, evaluate, num } from './adversarial-helpers.js';

const check = checker('rattlescript-adversarial-buffers-');
type Cex = Record<string, string> | undefined;

async function rejected(
  source: string,
  method: string,
  options?: Parameters<typeof check>[1],
  ext?: string,
  shapeOnly = false,
) {
  const report = await check(source, options, ext);
  expect(report.verified).not.toContain(method);
  expect(report.diagnostics.length).toBeGreaterThan(0);
  // Abstract models need not be realizable, so replay falls back to the
  // suite's default witness for them unless only the shape is used.
  const [first] = report.diagnostics;
  return first?.abstract && !shapeOnly ? undefined : (first?.counterexample as Cex);
}

// Cells the solver left unconstrained get distinct values so that a dropped or
// misplaced store is visible at runtime.
const filler = (i: number) => 1000.5 + i;

describe('strided Float64Array row writes', () => {
  const source = readFileSync('examples/isolated/strided-write.js', 'utf8');
  /** Runs setXYZ on a concrete layout and checks result, the row and every other cell. */
  function replay(code: string, cex: Cex) {
    const { Positions } = evaluate(code, 'Positions');
    const stride = num(cex, 'this.stride', 4);
    const offset = num(cex, 'this.offset', 1);
    const index = num(cex, 'index', 1);
    const length = num(cex, 'this.array.length', (index + 1) * stride + 1);
    // Too large to allocate.
    if (length > 1e6) return replay(code, undefined);
    const [x, y, z] = ['x', 'y', 'z'].map((k, i) => num(cex, k, -7 - i));
    const array = Float64Array.from({ length }, (_, i) => filler(i));
    const before = array.slice();
    let outside = false;
    const watched = new Proxy(array, {
      set(target, key, value) {
        outside ||= !(Number(key) in target);
        return Reflect.set(target, key, value);
      },
    });
    const self = Object.assign(new Positions(), { array: watched, stride, offset });
    const result = self.setXYZ(index, x, y, z);
    const base = index * stride + offset;
    const row = [x, y, z];
    return (
      !outside &&
      result === self &&
      [...array].every((v, i) => Object.is(v, i >= base && i < base + 3 ? row[i - base] : before[i]))
    );
  }

  test('the original verifies and holds at runtime', async () => {
    expect(await check(source)).toEqual({ verified: ['Positions.setXYZ'], diagnostics: [] });
    expect(replay(source, undefined)).toBe(true);
  });

  const row = 'this.array[index] = x;\n    this.array[index + 1] = y;\n    this.array[index + 2] = z;';
  test.each([
    ['wrong component', 'index + 2] = z', 'index + 2] = y'],
    ['swapped components', row, row.replace('= x', '= T').replace('= y', '= x').replace('= T', '= y')],
    ['shifted store', 'index + 2] = z', 'index + 3] = z'],
    ['dropped store', 'this.array[index + 2] = z;', ''],
    ['dropped offset', 'index * this.stride + this.offset', 'index * this.stride'],
    ['dropped stride', 'index * this.stride + this.offset', 'index + this.offset'],
    ['next row', 'index * this.stride + this.offset', '(index + 1) * this.stride + this.offset'],
    ['clobbered neighbor', 'return this;', 'this.array[index - 1] = x;\n    return this;'],
    ['clobbered next row', 'return this;', 'this.array[index + 3] = x;\n    return this;'],
    ['duplicate store', 'this.array[index + 1] = y;', 'this.array[index + 1] = y;\n    this.array[index + 1] = x;'],
    ['wrong result', 'return this;', 'return this.array;'],
  ])('rejects %s and the counterexample replays', async (_, from, to) => {
    const mutant = source.replace(from, to);
    expect(mutant).not.toBe(source);
    const cex = await rejected(mutant, 'Positions.setXYZ');
    expect(replay(mutant, cex)).toBe(false);
  });
});

describe('disjoint Float64Array copy loop', () => {
  const source = `class Samples {
  /** @param {number} index
    * @requires disjointFloat64( this.input, this.output )
    * @requires this.input.length === 4
    * @requires this.output.length === 2
    * @requires this.stride === 2
    * @requires index === 1
    * @ensures result === this.output
    * @ensures Object.is(result[0],this.input[2])
    * @ensures Object.is(result[1],this.input[3])
    */
  copy(index){
    const input=this.input, output=this.output, stride=this.stride, offset=index*stride;
    for(let i=0;i!==stride;++i){
      output[i]=input[offset+i];
    }
    return output;
  }
}`;
  function replay(code: string, cex: Cex) {
    const { Samples } = evaluate(code, 'Samples');
    const input = Float64Array.from({ length: 4 }, (_, i) => num(cex, 'this.input.' + i, filler(i)));
    const output = Float64Array.from({ length: 2 }, (_, i) => num(cex, 'this.output.' + i, -filler(i)));
    const self = Object.assign(new Samples(), { input, output, stride: 2 });
    const result = self.copy(1);
    return result === output && Object.is(result[0], input[2]) && Object.is(result[1], input[3]);
  }

  test('the original verifies and holds at runtime', async () => {
    expect(await check(source)).toEqual({ verified: ['Samples.copy'], diagnostics: [] });
    expect(replay(source, undefined)).toBe(true);
  });

  test.each([
    ['reversed source', 'input[offset+i]', 'input[3-i]'],
    ['source off by one', 'input[offset+i]', 'input[offset+i-1]'],
    ['unscaled offset', 'offset=index*stride', 'offset=index'],
    ['short loop', 'i!==stride', 'i!==1'],
    ['fixed destination', 'output[i]=', 'output[0]='],
    ['returns the input', 'return output;', 'return input;'],
  ])('rejects %s and the counterexample replays', async (_, from, to) => {
    const mutant = source.replace(from, to);
    const cex = await rejected(mutant, 'Samples.copy');
    expect(replay(mutant, cex)).toBe(false);
  });
});

describe('in-place Float64Array copy', () => {
  const source = `class Samples {
  /**
   * @param {Float64Array} data
   * @param {number} start
   * @param {number} stride
   * @requires data.length === 4
   * @requires start === 2
   * @requires stride === 2
   * @ensures Object.is(data[0],old(data[0]))
   * @ensures Object.is(data[1],old(data[1]))
   * @ensures Object.is(data[2],old(data[0]))
   * @ensures Object.is(data[3],old(data[1]))
   */
  copy(data,start,stride) {
    for(let i=0;i!==stride;++i){
      const j = start + i;
      data[j] = data[i];
    }
  }
}`;
  function replay(code: string, cex: Cex) {
    const { Samples } = evaluate(code, 'Samples');
    const data = Float64Array.from({ length: 4 }, (_, i) => num(cex, 'data.' + i, filler(i)));
    const old = data.slice();
    new Samples().copy(data, 2, 2);
    return [old[0], old[1], old[0], old[1]].every((v, i) => Object.is(data[i], v));
  }

  test('the original verifies and holds at runtime', async () => {
    expect(await check(source)).toEqual({ verified: ['Samples.copy'], diagnostics: [] });
    expect(replay(source, undefined)).toBe(true);
  });

  test.each([
    ['reversed direction', 'data[j] = data[i]', 'data[i] = data[j]'],
    ['overlapping destination', 'start + i', 'start + i - 1'],
    ['short loop', 'i!==stride', 'i!==1'],
    ['wrong source cell', 'data[j] = data[i]', 'data[j] = data[j - 1]'],
  ])('rejects %s and the counterexample replays', async (_, from, to) => {
    const mutant = source.replace(from, to);
    const cex = await rejected(mutant, 'Samples.copy');
    expect(replay(mutant, cex)).toBe(false);
  });
});

describe('single float64View store', () => {
  const source = `class Vertex {
  /** @param {number} i
   * @param {number} x
   * @requires float64View(this.data)
   * @requires this.data.length === 4
   * @requires this.stride === 2
   * @requires this.normalized === false
   * @requires i === 1
   * @ensures result === this
   * @ensures Object.is(this.data[2],x)
   * @ensures Object.is(this.data[3],old(this.data[3]))
   */
  set(i,x) {
    i *= this.stride;
    if(this.normalized) x=this.normalize(x);
    this.data[i]=x;
    return this;
  }
}`;
  function replay(code: string, cex: Cex) {
    const { Vertex } = evaluate(code, 'Vertex');
    const data = Float64Array.from({ length: 4 }, (_, i) => num(cex, 'this.data.' + i, filler(i)));
    const x = num(cex, 'x', -3);
    const old = data.slice();
    const self = Object.assign(new Vertex(), { data, stride: 2, normalized: false });
    const result = self.set(1, x);
    return result === self && Object.is(data[2], x) && Object.is(data[3], old[3]);
  }

  test('the original verifies and holds at runtime', async () => {
    expect(await check(source)).toEqual({ verified: ['Vertex.set'], diagnostics: [] });
    expect(replay(source, undefined)).toBe(true);
  });

  test.each([
    ['next cell', 'this.data[i]=x;', 'this.data[i+1]=x;'],
    ['additive index', 'i *= this.stride;', 'i += this.stride;'],
    ['unscaled index', 'i *= this.stride;', ''],
    ['extra store', 'this.data[i]=x;', 'this.data[i]=x; this.data[i+1]=x;'],
    ['negated value', 'this.data[i]=x;', 'this.data[i]=-x;'],
  ])('rejects %s and the counterexample replays', async (_, from, to) => {
    const mutant = source.replace(from, to);
    const cex = await rejected(mutant, 'Vertex.set');
    expect(replay(mutant, cex)).toBe(false);
  });
});

describe('DataView reads', () => {
  const es = { compilerOptions: node };
  const spec = (requires: string, ensures: string, body: string) => `export function read(v: DataView): number
  requires ${requires};
  ensures result === ${ensures};
{ return ${body}; }`;
  /**
   * Evaluates the body against a DataView whose shape comes from the
   * counterexample. Byte contents are not reported, so try a fixed pattern
   * and then a few pseudo-random fills.
   */
  function violated(cex: Cex, requires: string, ensures: string, body: string) {
    const length = num(cex, 'v.byteLength', 8);
    const offset = num(cex, 'v.byteOffset', 0);
    const holds = new Function(
      'v',
      `if (!(${requires})) return true; const result = ${body}; return ${ensures} === result;`,
    );
    let seed = 1;
    for (let attempt = 0; attempt < 64; attempt++) {
      const bytes = new Uint8Array(offset + length);
      for (let i = 0; i < bytes.length; i++)
        bytes[i] = attempt ? (seed = (seed * 1103515245 + 12345) % 2 ** 31) & 255 : 0x81 + 0x13 * i;
      try {
        if (!holds(new DataView(bytes.buffer, offset, length))) return 'postcondition';
      } catch (error) {
        if (error instanceof RangeError) return 'range';
        throw error;
      }
    }
    return 'holds';
  }

  const requires = 'v.byteLength >= 4';
  const ensures = 'v.getInt32(0, true)';
  test('the original verifies and holds at runtime', async () => {
    const report = await check(spec(requires, ensures, 'v.getInt32(0, true)'), es, 'rts');
    expect(report).toEqual({ verified: ['read'], diagnostics: [] });
    expect(violated(undefined, requires, ensures, 'v.getInt32(0, true)')).toBe('holds');
  });

  test.each([
    ['big endian', requires, 'v.getInt32(0, false)', 'postcondition'],
    ['default byte order', requires, 'v.getInt32(0)', 'postcondition'],
    ['unsigned', requires, 'v.getUint32(0, true)', 'postcondition'],
    [
      'unsigned bytes',
      requires,
      'v.getUint8(0) + 256 * v.getUint8(1) + 65536 * v.getUint8(2) + 16777216 * v.getUint8(3)',
      'postcondition',
    ],
    ['signed low half', requires, 'v.getInt16(0, true) + 65536 * v.getInt16(2, true)', 'postcondition'],
    ['shifted offset', 'v.byteLength >= 5', 'v.getInt32(1, true)', 'postcondition'],
    ['short view', 'v.byteLength >= 3', 'v.getInt32(0, true)', 'range'],
    ['overrun at the end', requires, 'v.getInt32(v.byteLength - 3, true)', 'range'],
  ])('rejects %s and the counterexample replays', async (_, pre, body, failure) => {
    const cex = await rejected(spec(pre, ensures, body), 'read', es, 'rts', true);
    expect(violated(cex, pre, ensures, body)).toBe(failure);
  });
});

describe('shared views across a strided store', () => {
  const base = readFileSync('examples/isolated/strided-write.js', 'utf8');
  // The saved view starts `shift` elements into the written array. Rows are
  // three wide, so setXYZ(1, ...) writes cells 3..5 of the array.
  const source = (shift: number, lo: number, hi: number) =>
    base.replace(
      '   * @reads',
      `   * @requires this.stride === 3
   * @requires this.offset === 0
   * @requires index === 1
   * @requires this.array.length === 9
   * @requires this.saved.length === ${9 - shift}
   * @requires sharedFloat64(this.saved, this.array, ${shift})
   * @ensures unchangedRange(this.saved, ${lo}, ${hi})
   * @reads`,
    );
  function holds(code: string, shift: number, lo: number, hi: number) {
    const { Positions } = evaluate(code, 'Positions');
    const array = Float64Array.from({ length: 9 }, (_, i) => filler(i));
    const saved = array.subarray(shift);
    const before = saved.slice();
    Object.assign(new Positions(), { array, saved, stride: 3, offset: 0 }).setXYZ(1, -1, -2, -3);
    return before.slice(lo, hi).every((v, i) => Object.is(v, saved[lo + i]));
  }

  test('every accepted unchanged range is preserved at runtime', async () => {
    let accepted = 0;
    for (const shift of [4])
      for (let lo = 0; lo < 9 - shift; lo++)
        for (let hi = lo + 1; hi <= 9 - shift; hi++) {
          const code = source(shift, lo, hi);
          const report = await check(code);
          if (!report.verified.length) continue;
          accepted++;
          expect(holds(code, shift, lo, hi), `shift ${shift} range ${lo}..${hi}`).toBe(true);
        }
    expect(accepted).toBeGreaterThan(5);
  }, 120000);
});
