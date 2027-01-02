/* oxlint-disable unicorn/consistent-function-scoping -- replay helpers stay next to their fixtures */
// Mutation suites for @scratch temporaries and @fixed constants (#174).
import { describe, expect, test } from 'vitest';
import { checker, evaluate, num } from './adversarial-helpers.js';

const check = checker('verifyscript-adversarial-scratch-');

describe('@scratch temporaries', () => {
  const temp = '/** @scratch */\nconst tmp = new Point();';
  const source = (body: string, contract: string, declaration = temp) => `
class Point {
  x = 0;
  /** @param {number} x */
  set(x){this.x = x;return this;}
  /** @param {Point|Holder} p */
  copy(p){this.x = p.x;return this;}
  /** @param {number} x */
  add(x){this.x += x;return this;}
}
${declaration}
class Holder {
  prepare(){return tmp.set(1);}
  /** @ensures ${contract} */
  value(){${body}}
}`;
  /** Calls value() on a fresh module and evaluates the postcondition. */
  function holds(code: string, contract: string, x = 4) {
    const { Holder } = evaluate(code, 'Holder');
    const holder = Object.assign(new Holder(), { x, flag: false });
    const result = holder.value();
    return new Function('result', 'return ' + contract).call(holder, result);
  }

  test('the originals verify and hold at runtime', async () => {
    for (const [body, contract] of [
      ['const p = this.prepare(); tmp.add(2); return p.x;', 'result === 3'],
      ['tmp.copy(this); tmp.add(1); return tmp.x;', 'Object.is(result, this.x + 1)'],
    ]) {
      const code = source(body, contract);
      expect(await check(code)).toEqual({ verified: ['Holder.value'], diagnostics: [] });
      expect(holds(code, contract)).toBe(true);
    }
  });

  test.each([
    ['stale alias of a prepared temporary', 'const p = this.prepare(); tmp.add(2); return p.x;', 'result === 1', temp],
    [
      'reuse between two results',
      'const a = tmp.set(1); const b = tmp.set(2); return a.x + b.x;',
      'result === 3',
      temp,
    ],
    ['write through a local alias', 'const q = tmp; tmp.set(4); q.set(5); return tmp.x;', 'result === 4', temp],
    [
      'identity with the temporary',
      'const p = this.prepare(); if (p === tmp) return 1; return 2;',
      'result === 2',
      temp,
    ],
    ['copy then update', 'tmp.copy(this); tmp.add(1); return tmp.x;', 'Object.is(result, this.x)', temp],
    [
      'second declaration aliasing the first',
      'tmp.set(2); other.set(5); return tmp.x + other.x;',
      'result === 7',
      temp + '\n/** @scratch */\nconst other = tmp;',
    ],
    ['uninitialized read', 'return tmp.x;', 'result === 1', temp],
    ['conditional initialization', 'if (this.flag) tmp.set(1); return tmp.x;', 'result === 1', temp],
    ['returned temporary', 'return tmp.set(1);', 'result !== tmp', temp],
    [
      'unmarked shared object',
      'const p = this.prepare(); tmp.add(2); return p.x;',
      'result === 1',
      temp.replace('@scratch', 'shared'),
    ],
  ])('rejects %s and a runtime call breaks it', async (_, body, contract, declaration) => {
    const code = source(body, contract, declaration);
    const report = await check(code);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.length).toBeGreaterThan(0);
    // `result !== tmp` names the module binding, which the runtime check can see.
    const runtime =
      contract === 'result !== tmp' ? code.replace('class Holder', 'globalThis.tmp = tmp;\nclass Holder') : code;
    expect(holds(runtime, contract)).toBe(false);
  });
});

describe('@fixed constants', () => {
  const source = `class Position {
  constructor(x,y,z){this.x=x;this.y=y;this.z=z;}
  /** @param {Position} axis */
  shift(axis){this.x+=axis.x;this.y+=axis.y;this.z+=axis.z;return this;}
}
/** @fixed x y z */
const X = new Position(1,0,0);
class Scene {
  constructor(){
    const pos = new Position(0,0,0);
    Object.defineProperties(this,{
      /** @type {Position} */
      position:{enumerable:true, value:pos}
    });
  }
  /** @ensures result === this
   * @ensures Object.is(this.position.x,old(this.position.x)+1)
   * @ensures Object.is(this.position.y,old(this.position.y)+0)
   * @ensures Object.is(this.position.z,old(this.position.z)+0)
   */
  translate(){this.position.shift(X);return this;}
}`;
  function holds(code: string, cex?: Record<string, string>) {
    const { Scene } = evaluate(code, 'Scene');
    const scene = new Scene();
    const p = scene.position;
    [p.x, p.y, p.z] = ['x', 'y', 'z'].map((k, i) => num(cex, 'this.position.' + k, 2.5 + i));
    const [x, y, z] = [p.x, p.y, p.z];
    const result = scene.translate();
    return result === scene && Object.is(p.x, x + 1) && Object.is(p.y, y + 0) && Object.is(p.z, z + 0);
  }

  test('the original verifies and holds at runtime', async () => {
    expect(await check(source)).toEqual({ verified: ['Scene.translate'], diagnostics: [] });
    expect(holds(source)).toBe(true);
  });

  test('a type comment on a descriptor cannot hide a bad value', async () => {
    const wrong = source.replace('new Position(0,0,0)', '42');
    expect((await check(wrong)).verified).toEqual([]);
  });

  function rejectedAndReplays(code: string) {
    return async () => {
      expect(code).not.toBe(source);
      const report = await check(code);
      expect(report.verified).toEqual([]);
      const [first] = report.diagnostics;
      expect(first).toBeDefined();
      expect(holds(code, first?.abstract ? undefined : first?.counterexample)).toBe(false);
    };
  }

  test.each([
    ['constant mutated before use', 'this.position.shift(X)', 'X.shift(this.position);this.position.shift(X)'],
    ['wrong literal', 'new Position(1,0,0)', 'new Position(1,0,1)'],
    ['wrong axis field', 'this.z+=axis.z', 'this.z+=axis.x'],
  ])('rejects %s and the counterexample replays', (_, from, to) => rejectedAndReplays(source.replace(from, to))());

  // `@fixed` is a trusted assertion: the docs make it the author's obligation
  // that the constructor stores each argument unchanged, in order, and that no
  // other code mutates or exposes the constant. These mutants break that
  // obligation, so they fall outside the documented assumptions and are
  // currently accepted, yet fail at runtime. They pass once the checker
  // validates the obligation: https://github.com/bhouston/verifyscript/issues/209
  const ctor = 'this.x=x;this.y=y;this.z=z;';
  const trusted = [
    ['constructor swaps fields', ctor, 'this.y=x;this.x=y;this.z=z;'],
    ['constructor scales an argument', ctor, 'this.x=x*2;this.y=y;this.z=z;'],
    ['constructor defaults a zero', ctor, 'this.x=x;this.y=y||1;this.z=z;'],
    ['constructor updates after storing', ctor, ctor + 'this.x+=1;'],
    ['constructor ignores an argument', ctor, 'this.x=x;this.y=x;this.z=z;'],
    ['module code mutates the constant', 'const X = new Position(1,0,0);', 'const X = new Position(1,0,0);\nX.x = 2;'],
    [
      'module code exposes the constant',
      'const X = new Position(1,0,0);',
      'const X = new Position(1,0,0);\nglobalThis.axis = X;\nX.y = 1;',
    ],
  ];
  test.each(trusted)('trusted obligation: %s fails at runtime', (_, from, to) => {
    expect(holds(source.replace(from, to))).toBe(false);
  });
  test.each(trusted)('trusted obligation: %s is rejected', (_, from, to) =>
    rejectedAndReplays(source.replace(from, to))(),
  );
});
