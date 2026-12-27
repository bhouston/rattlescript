// Seeded random programs. Names come from a small pool so that scopes collide,
// and the result depends on every variable that is live at the end.
import { random } from './replay.js';
import type { Options } from '../../packages/core/src/verify.js';

export interface Input {
  name: string;
  type: string;
  /** JavaScript expression for the pinned value. */
  value: string;
  /** Contract terms that hold only for the pinned value. */
  pin: string;
  /** Assumption for an input that is not pinned. */
  range?: string;
  pinned: boolean;
  /** Default value. Node omits the argument, so the default decides it. */
  initial?: string;
}
export interface Program {
  seed: number;
  extension: 'js' | 'ts' | 'rts';
  options: Options;
  /**
   * Module code before and after the checked function. `«...»` holds clauses.
   * `/*!condition*\/` is a promise that Node tests.
   */
  prelude: string;
  epilogue: string;
  /** Class body around a checked method. */
  members?: string;
  /** Another module of the same check, with functions and constants of the same names and other values. */
  decoy?: string;
  inputs: Input[];
  result: string;
  body: string;
  /** Contract terms over the entry values, whose truth Node decides. */
  facts: string[];
  /** Expressions over the final state that the contract pins as well. */
  after: string[];
  /** Whether an object argument may also be the receiver. */
  alias: boolean;
  /** The checked class extends a class in `prelude`. */
  base?: boolean;
}

type Kind = 'int' | 'num' | 'big' | 'bool' | 'str' | 'ints' | 'strs' | 'map' | 'set' | 'rec' | 'nil' | 'nils' | 'recs';
interface Variable {
  name: string;
  kind: Kind;
  mutable: boolean;
}
const pool = ['a', 'b', 'c', 'm', 'x', 'i', 'n', 's'];
// Names that mean something to the checker.
const special = ['result', 'old', 'implies', 'forall', 'exists', 'String', 'Math', 'Number', 'Object', 'length', 'Set'];
/** What it means for a value to have a numeric type. */
const domains: Record<string, string> = {
  int: 'Number.isSafeInteger($)',
  uint8: 'Number.isInteger($) && $ >= 0 && $ <= 255',
  NonNegativeInteger: 'Number.isSafeInteger($) && $ >= 0',
  float32: 'Object.is(Math.fround($), $)',
  FiniteNumber: 'Number.isFinite($)',
};
/** Module code that changes a built-in function. A change through another name is assumed not to happen. */
const replacements = [
  'Math.max = () => 7;',
  'Object.assign(Math, { abs: () => 7, floor: () => 7 });',
  "Object.defineProperty(Math, 'min', { value: () => 7 });",
];
const words = ['', 'a', 'b', 'ab', 'a-vip', 'ba'];
const scalars: Kind[] = ['int', 'num', 'big', 'bool', 'str'];

export function generate(seed: number): Program {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const chance = (p: number) => next() < p;
  const small = () => Math.floor(next() * 10) - 3;
  // Throws have a stream of their own, so that the other programs of a seed do not depend on them.
  const more = random(seed + 1_000_003);
  const throwing = more() < 0.35;
  /** How many `try` statements with a catch are around the code. A throw outside of them ends the program. */
  let guarded = 0;
  let nested = 0;

  const extension = pick(['js', 'ts', 'rts'] as const);
  const isolated = extension === 'js' && chance(0.4);
  const options: Options = { queryResourceLimit: 500_000 };
  if (isolated) options.isolated = true;
  const mode = pick([undefined, undefined, 'mixed', 'float64', 'safe-integer'] as const);
  if (mode) options.numericMode = mode;
  if (!isolated && chance(0.1)) options.inlineCalls = true;
  if (chance(0.25) && extension !== 'rts') return method();

  const exact = mode === 'safe-integer';
  const integer = exact ? 'number' : 'int';
  const typed = extension !== 'js';
  // One seed in three uses null and undefined. The programs of the other seeds do not depend on this.
  const nullable = seed % 3 === 2;
  const nil = `${integer} | null | undefined`;
  // One seed in four can read an array of records. The programs of the other seeds do not depend on this.
  const listed = mode !== 'float64' && random(seed + 2_000_003)() < 0.25;
  // Lookup tables in module constants have a stream of their own too.
  const contents = random(seed + 3_000_003);
  const tables = mode !== 'float64' && contents() < 0.3;
  const stored: Kind = nullable && chance(0.5) ? 'nil' : 'int';
  const types: Record<Kind, string> = {
    int: integer,
    num: exact ? integer : chance(0.7) ? 'number' : 'float64',
    big: 'bigint',
    bool: 'boolean',
    str: 'string',
    ints: integer + '[]',
    strs: 'string[]',
    map: `Map<string, ${stored === 'nil' ? nil : integer}>`,
    set: 'Set<string>',
    rec: 'Rec',
    nil,
    nils: `(${nil})[]`,
    recs: typed ? 'Rec[]' : `{ x: ${integer}, a: ${integer}${nullable ? `, n?: ${integer} | null` : ''} }[]`,
  };
  let scopes: Variable[][] = [[]];
  const helpers: { name: string; optional: boolean; single?: boolean }[] = [];
  /** Chance of code that breaks an obligation for some or all inputs. */
  const unsafe = chance(0.3) ? 0.5 : 0;
  let growing = false;
  /** Whether calls of a generic function are possible here. */
  let generic = false;
  const texts = [''];
  let budget = 3 + Math.floor(next() * 8);
  let constant = false;
  let loops = 0;

  const visible = () => {
    const seen = new Map<string, Variable>();
    for (const scope of scopes) for (const v of scope) seen.set(v.name, v);
    return [...seen.values()];
  };
  const find = (kind: Kind, mutable = false) => visible().filter((v) => v.kind === kind && (!mutable || v.mutable));
  const variable = (kind: Kind) => {
    const all = find(kind);
    return all.length && chance(0.75) ? pick(all).name : undefined;
  };
  /** A name that is free in this scope, preferring one that shadows. */
  function name(init = ''): string | undefined {
    const here = new Set(scopes.at(-1)!.map((v) => v.name));
    // JavaScript rejects a read of the outer binding earlier in the same block.
    const used = new Set((init + texts.at(-1)).match(/[A-Za-z]+/g));
    const names = (chance(0.03) ? special : pool).filter(
      (n) => !here.has(n) && !helpers.some((h) => h.name === n) && !used.has(n),
    );
    // Isolated mode can shadow only scalars, so the rest is a rare test of that rule.
    const kinds = !isolated || chance(0.15) ? undefined : scalars;
    const shadowed = (n: string) => visible().find((v) => v.name === n);
    const free = names.filter((n) => !kinds || kinds.includes(shadowed(n)?.kind ?? kinds[0]!));
    const outer = free.filter(shadowed);
    return outer.length && chance(0.6) ? pick(outer) : free.length ? pick(free) : undefined;
  }
  /** Run with callback parameters in scope. */
  function inside<T>(variables: Variable[], run: () => T): T {
    scopes.push(variables);
    try {
      return run();
    } finally {
      scopes.pop();
    }
  }
  const arrow = (kind: Kind, body: () => string) => {
    const unused = pool.filter((x) => !visible().some((v) => v.name === x));
    const fresh = isolated ? 0.85 : 0.5;
    const p = pick(unused.length && chance(fresh) ? unused : pool);
    const q = chance(0.3)
      ? pick((unused.length > 1 && chance(fresh) ? unused : pool).filter((x) => x !== p))
      : undefined;
    const variables: Variable[] = [{ name: p, kind, mutable: false }];
    if (q) variables.push({ name: q, kind: 'int', mutable: false });
    return inside(variables, () => {
      if (chance(0.25)) {
        const local = pick(pool.filter((x) => x !== p && x !== q));
        const init = expr('int', 1);
        scopes.at(-1)!.push({ name: local, kind: 'int', mutable: false });
        return `(${[p, q].filter(Boolean).join(', ')}) => { const ${local} = ${init}; return ${body()}; }`;
      }
      return `(${[p, q].filter(Boolean).join(', ')}) => ${body()}`;
    });
  };

  /** An expression of a callback over an array of records, whose parameter can be a pattern. */
  function visitor(depth: number) {
    if (chance(0.6)) return arrow('rec', () => expr('bool', depth));
    const [p, q] = pick([
      ['a', 'x'],
      ['m', 'a'],
      ['x', 'i'],
    ] as const);
    const variables = [p, q].map((id): Variable => ({ name: id, kind: 'int', mutable: false }));
    return `({ a${p === 'a' ? '' : `: ${p}`} }, ${q}) => ${inside(variables, () => expr('bool', depth))}`;
  }
  function fold(xs: string) {
    const [acc, x, i] = pick([
      ['s', 'x', 'i'],
      ['n', 'a', 'b'],
      ['c', 'm', 'x'],
    ] as const);
    const extra = chance(unsafe) ? pick([` + 1`, ` + ${i}`]) : '';
    return `${xs}.reduce((${acc}, ${x}, ${i}) => { invariant(${acc} === 2 * ${i}${extra});\nreturn ${acc} + 2; }, 0)`;
  }
  /** A condition: a boolean, or a variable of another type. TypeScript rejects a literal that is always true. */
  const test = (depth = 2) =>
    (chance(0.3) && variable(pick(nullable ? (['int', 'num', 'big', 'str', 'nil'] as const) : scalars))) ||
    expr('bool', depth);
  function expr(kind: Kind, depth = 2): string {
    const v = variable(kind);
    if (v && (depth <= 0 || chance(0.45))) return v;
    const sub = (k: Kind) => expr(k, depth - 1);
    if (depth > 0 && chance(0.1)) return `(${test(depth - 1)} ? ${sub(kind)} : ${sub(kind)})`;
    // `&&` and `||` give one of the operands.
    if (v && depth > 0 && chance(0.15)) return `(${v} ${pick(['&&', '||'])} ${sub(kind)})`;
    if (generic && depth > 0 && chance(0.25)) return `pass(${sub(kind)}, ${sub(kind)})`;
    switch (kind) {
      case 'int': {
        const options: (() => string)[] = [() => String(small()).replace(/^-.*/, '($&)')];
        if (depth > 0) {
          options.push(
            () => `(${sub('int')} + ${sub('int')})`,
            () => `(${sub('int')} - ${sub('int')})`,
            () => `(${sub('int')} * ${pick([2, 3])})`,
            () => `(${sub('int')} % ${pick([2, 3])})`,
            () => `Math.${pick(['max', 'min'])}(${sub('int')}, ${sub('int')})`,
            () => `Math.abs(${sub('int')})`,
            () => `Number(${sub('big')}${chance(unsafe) ? '' : ' % 9n'})`,
          );
          if (!exact || chance(0.5)) options.push(() => `Math.floor(${sub('int')} / 2)`);
          const arrays = find('ints');
          const texts = find('str');
          const maps = find('map');
          const sets = find('set');
          const records = find('rec');
          const nils = find('nils');
          if (nullable) options.push(() => `(${maybe(depth - 1)} ${pick(['??', '||'])} ${sub('int')})`);
          if (nils.length) {
            const xs = pick(nils).name;
            options.push(
              () => `${xs}.length`,
              () => `(${xs}.length > 1 ? ${xs}[1] ?? ${sub('int')} : ${sub('int')})`,
              () => `${xs}.indexOf(${sub('nil')})`,
              () => `${xs}.findIndex(${arrow('nil', () => sub('bool'))})`,
            );
          }
          if (arrays.length) {
            const xs = pick(arrays).name;
            options.push(
              () => `${xs}.length`,
              () => `(${xs}.length > 1 ? ${xs}[1] : ${sub('int')})`,
              () => (chance(unsafe) ? `${xs}[${sub('int')}]` : `${xs}.length`),
              () => fold(xs),
              () => `${xs}.findIndex(${arrow('int', () => sub('bool'))})`,
              () => `(${xs}.find(${arrow('int', () => sub('bool'))}) ?? ${sub('int')})`,
              () => `${xs}.indexOf(${sub('int')})`,
              () =>
                `${xs}.reduce((${pick([
                  ['a', 'x'],
                  ['x', 'a'],
                  ['s', 'n'],
                  ['m', 'i'],
                ]).join(', ')}) => 1, 0)`,
            );
          }
          for (const { name: xs } of find('recs'))
            options.push(
              () => `${xs}.length`,
              () => `(${xs}.length > 1 ? ${xs}[1].${pick(['x', 'a'])} : ${sub('int')})`,
              () => (chance(unsafe) ? `${xs}[${sub('int')}].x` : `${xs}.length`),
              () => fold(xs),
              () => `${xs}.findIndex(${visitor(depth - 1)})`,
              () => `(${xs}.find(${visitor(depth - 1)})?.${pick(['x', 'a'])} ?? ${sub('int')})`,
            );
          if (texts.length)
            options.push(
              () => `${pick(texts).name}.length`,
              () => `${pick(texts).name}.${pick(['indexOf', 'lastIndexOf'])}(${sub('str')})`,
              () => `${pick(texts).name}.split(${pick(["'a'", "'aa'", "''"])}).length`,
            );
          if (typed && maps.length && chance(unsafe)) options.push(() => `${pick(maps).name}.get(${sub('str')})!`);
          if (maps.length)
            options.push(
              () => `${pick(maps).name}.size`,
              () => `(${pick(maps).name}.get(${sub('str')}) ?? ${sub('int')})`,
            );
          if (sets.length) options.push(() => `${pick(sets).name}.size`);
          if (records.length) options.push(() => `${pick(records).name}.${pick(['x', 'a'])}`);
          if (constant && !visible().some((x) => x.name === 'LIMIT')) options.push(() => 'LIMIT');
          if (tables)
            options.push(
              () => `(T_MAP.get(${sub('int')}) ?? ${sub('int')})`,
              () => `(T_LIST[${sub('int')}] ?? ${sub('int')})`,
              () => (chance(unsafe) ? `T_LIST[${sub('int')}]` : 'T_LIST.length'),
              () => `(Object.hasOwn(T_ROW, ${sub('str')}) ? T_ROW.a : T_ROW['1'])`,
              () => `(T_ROW[${chance(0.5) ? sub('str') : JSON.stringify(pick(words))}] ?? ${sub('int')})`,
              () => (chance(unsafe) ? `T_ROW[${sub('str')}]` : 'T_ROW.a'),
            );
          const h = helpers.length ? pick(helpers) : undefined;
          if (h && !visible().some((x) => x.name === h.name))
            for (let i = 0; i < 3; i++)
              options.push(() =>
                h.single
                  ? `${h.name}(Math.abs(${sub('int')}))`
                  : `${h.name}(${[sub('int'), ...(h.optional && chance(0.5) ? [] : [sub('int')])].join(', ')})`,
              );
        }
        return pick(options)();
      }
      case 'num': {
        if (exact) return expr('int', depth);
        if (depth <= 0) return pick(['0.5', '1.5', '0', '2', '(-0.25)', '(-0)']);
        return pick([
          () => `(${sub('num')} ${pick(['+', '-', '*', '/'])} ${sub('num')})`,
          () => `Math.${pick(['abs', 'floor', 'ceil', 'round', 'trunc', 'sign'])}(${sub('num')})`,
          () => `Math.${pick(['max', 'min'])}(${sub('num')}, ${sub('num')})`,
          () => `Math.fround(${sub('num')})`,
          () => `(-${sub('num')})`,
          () => pick(['NaN', 'Infinity', '0.1', '1e300']),
        ])();
      }
      case 'big':
        if (depth <= 0) return `${Math.abs(small())}n`;
        return pick([
          () => `(${sub('big')} ${pick(['+', '-', '*'])} ${sub('big')})`,
          () => `(${sub('big')} ${pick(['/', '%'])} ${chance(unsafe) ? sub('big') : pick(['2n', '3n', '(-2n)'])})`,
          () => (growing ? `twice(step, ${sub('big')})` : `(-${sub('big')})`),
          () => `(-${sub('big')})`,
          () => `(${sub('big')} ${pick(['<<', '>>'])} ${pick(['0n', '1n', '5n', '64n'])})`,
          () => `BigInt(${sub(chance(unsafe) ? 'num' : 'int')})`,
        ])();
      case 'bool': {
        if (depth <= 0) return pair('int', 0, ['<', '<=', '===', '!==']);
        const options = [
          () => pair('int', depth - 1, ['<', '<=', '>', '>=', '===', '!==']),
          () => pair('num', depth - 1, ['<', '<=', '>', '>=', '===', '!==']),
          () => pair('str', depth - 1, ['===', '!==']),
          () => pair('big', depth - 1, ['<', '>=', '===']),
          () => `(${sub('bool')} ${pick(['&&', '||'])} ${sub('bool')})`,
          () => `!${test(depth - 1)}`,
          () => `!(${test(depth - 1)} ${pick(['&&', '||'])} ${test(depth - 1)})`,
          () => `${sub('str')}.${pick(['startsWith', 'includes', 'endsWith'])}(${sub('str')})`,
        ];
        for (const { name: xs } of find('recs')) {
          const at = () => `${xs}[${pick([0, 0, 1, 2])}]`;
          options.push(
            () => `(${at()} ${pick(['===', '!=='])} ${at()})`,
            () => `(${xs}.find(${visitor(depth - 1)}) ${pick(['===', '!=='])} ${at()})`,
          );
        }
        if (tables)
          options.push(
            () => `T_SET.has(${sub('int')})`,
            () => `T_WORDS.has(${sub('str')})`,
            () => `T_MAP.has(${sub('int')})`,
            () => `T_LIST.includes(${sub('int')})`,
            () => `(${sub('str')} in T_ROW)`,
            () => `Object.hasOwn(T_ROW, ${sub('str')})`,
            () => (exact ? 'T_MAP.has(0)' : `T_NUMBERS.has(${sub('num')})`),
            () => `(T_MAP.get(${sub('int')}) ${pick(['===', '!=='])} ${pick(['undefined', '1'])})`,
          );
        const nils = find('nils');
        if (nullable)
          for (let i = 0; i < 2; i++)
            options.push(
              () => `(${maybe(depth - 1)} ${pick(['===', '!==', '==', '!='])} ${pick(['null', 'undefined'])})`,
            );
        if (nils.length)
          options.push(
            () => `${pick(nils).name}.${pick(['some', 'every'])}(${arrow('nil', () => sub('bool'))})`,
            () => `${pick(nils).name}.includes(${sub('nil')})`,
          );
        const arrays = find('ints');
        if (arrays.length)
          options.push(
            () => `${pick(arrays).name}.${pick(['some', 'every'])}(${arrow('int', () => sub('bool'))})`,
            () => `${pick(arrays).name}.includes(${sub('int')})`,
          );
        for (const { name: xs } of find('recs'))
          for (let i = 0; i < 2; i++) options.push(() => `${xs}.${pick(['some', 'every'])}(${visitor(depth - 1)})`);
        for (const k of ['map', 'set'] as const)
          if (find(k).length)
            for (let i = 0; i < 3; i++) options.push(() => `${pick(find(k)).name}.has(${sub('str')})`);
        return pick(options)();
      }
      case 'str': {
        const options = [() => JSON.stringify(pick(words))];
        if (depth > 0)
          options.push(
            () => `(${sub('str')} + ${sub('str')})`,
            () => '`' + pick(['', 'a']) + '${' + sub('str') + '}`',
            () => `${sub('str')}.slice(${pick([0, 1, -1])})`,
            () => `String(${sub(chance(0.8) ? 'int' : 'bool')})`,
            () => `(${sub(pick(['int', 'big', 'bool', 'str']))}).toString()`,
            () => `${sub('str')}.${pick(['trim', 'trimStart', 'trimEnd', 'toLowerCase', 'toUpperCase'])}()`,
            () => `${sub('str')}.replaceAll(${pick(["'a', ''", "'b', 'ab'", "'ab', 'b'"])})`,
            () =>
              `${sub('str')}.${pick(['replace', 'replaceAll'])}(${pick([sub('str'), "''", '/a+/g'])}, ${pick([sub('str'), "'$&b'", '(m) => m + m'])})`,
            () => `${sub('str')}.${pick(['padStart', 'padEnd'])}(${pick(["2, '0'", '3'])})`,
            () => `${sub('str')}.split('a')[0]`,
            () =>
              `(${sub('str')}.${pick(['at(0)', 'at(-1)', "split('a')[1]", "split('b').at(1)", "split('').pop()", "split('a').pop()", "split('ab').at(-1)"])} ?? 'a')`,
            () => `${sub('str')}.repeat(${pick([0, 1, 2])})`,
            () => `${sub('str')}.replace(${pick(['/a+/', '/[ab]$/', '/^a*/', '/b/g'])}, ${pick(["''", "'b'"])})`,
            () => `(${sub('str')}.split(/[ab]/)${pick(['[0]', '[1]', '.pop()'])} ?? 'a')`,
          );
        return pick(options)();
      }
      case 'nil':
        return depth > 0 && chance(0.6) ? maybe(depth - 1) : pick(['null', 'undefined', expr('int', 0)]);
      default:
        throw Error('No expression of kind ' + kind);
    }
  }
  /** A read whose type has null or undefined in it. */
  function maybe(depth: number): string {
    const options = find('nil').map((v) => () => v.name);
    for (const { name: m } of find('map')) options.push(() => `${m}.get(${expr('str', depth)})`);
    for (const { name: r } of find('rec')) options.push(() => `${r}.n`);
    for (const kind of ['ints', 'nils'] as const)
      for (const { name: xs } of find(kind))
        options.push(() => `${xs}.find(${arrow(kind === 'ints' ? 'int' : 'nil', () => expr('bool', depth))})`);
    return options.length ? pick(options)() : `(${expr('bool', 0)} ? ${pick(['null', 'undefined'])} : ${small()})`;
  }

  /** Two operands TypeScript cannot reject as literals that never match. */
  function pair(kind: Kind, depth: number, operators: string[]) {
    let left = expr(kind, depth);
    if (/^[(!-]*("[^"]*"|`[^`$]*`|\d+n?|\d*\.\d+)\)*$/.test(left) || /[?]|pass/.test(left))
      left = kind === 'str' ? `(${left} + "")` : kind === 'big' ? `(${left} + 0n)` : `(${left} + 0)`;
    return `(${left} ${pick(operators)} ${expr(kind, depth)})`;
  }

  /** A declared type, at times one the value may not satisfy. */
  function narrow(kind: Kind) {
    if (kind === 'int' && extension !== 'rts' && chance(0.06)) return pick(['uint8', 'NonNegativeInteger']);
    if (kind === 'num' && !exact && chance(0.08))
      return pick(extension === 'rts' ? ['float32', 'int'] : ['float32', 'FiniteNumber', 'int']);
    return types[kind];
  }
  function declare(kind: Kind, init: string, id = name(init), keyword = pick(['const', 'let'])): string {
    if (!id) return '';
    const mutable = keyword === 'let';
    scopes.at(-1)!.push({ name: id, kind, mutable });
    const note =
      kind === 'nil' ||
      kind === 'nils' ||
      kind === 'ints' ||
      kind === 'strs' ||
      kind === 'map' ||
      kind === 'set' ||
      chance(0.85);
    const type = narrow(kind);
    // Node tests that the value has its declared type.
    const promise = note && domains[type] ? `/*!${domains[type].replaceAll('$', id)}*/` : '';
    if (!typed) return `${note ? `/** @type {${type}} */ ` : ''}${keyword} ${id} = ${init};${promise}`;
    return `${keyword} ${id}${note ? ': ' + type : ''} = ${init};${promise}`;
  }
  /** A nested block whose locals reach an outer variable before it ends. */
  function block(variables: Variable[], extra = ''): string {
    scopes.push(variables);
    texts.push(extra);
    const lines = statements(1 + Math.floor(next() * 3));
    const locals = scopes.at(-1)!;
    scopes.pop();
    texts.pop();
    const outer = find('int', true).filter((v) => !locals.some((l) => l.name === v.name));
    if (outer.length && locals.length && chance(0.7)) {
      scopes.push(locals);
      lines.push(`${pick(outer).name} ${pick(['=', '+='])} ${locals.map(measure).join(' + ')};`);
      scopes.pop();
    }
    // A JSDoc type belongs to a statement only when it starts a line.
    return `{\n${extra}${lines.join('\n')}\n}`;
  }
  function measure(v: Variable): string {
    switch (v.kind) {
      case 'int':
        return v.name;
      case 'num':
        return exact ? v.name : `(${v.name} > 0.5 ? 3 : 0)`;
      case 'big':
        return `(${v.name} > 1n ? 5 : 0)`;
      case 'bool':
        return `(${v.name} ? 7 : 0)`;
      case 'nil':
        return `(${v.name} ?? 17)`;
      case 'nils':
        return `(${v.name}.length > 0 ? ${v.name}[0] ?? 17 : 9)`;
      case 'str':
      case 'strs':
        return `${v.name}.length`;
      case 'ints':
        return `(${v.name}.length > 0 ? ${v.name}[0] : 9)`;
      case 'map':
        return `(${v.name}.get("a") ?? 11)`;
      case 'set':
        return `(${v.name}.has("a") ? ${v.name}.size : 13)`;
      case 'rec':
        return `${v.name}.x`;
      case 'recs':
        return `(${v.name}.length > 0 ? ${v.name}[0].a : 9)`;
    }
  }
  function mutate(): string {
    const target = visible().filter(
      (v) => v.mutable || (['ints', 'nils', 'map', 'set'].includes(v.kind) && !parameters.has(v)),
    );
    if (!target.length) return declare('int', expr('int'), undefined, 'let');
    const v = pick(target);
    const [same] = find(v.kind).filter((other) => other.name !== v.name);
    if ([...scalars, 'nil'].includes(v.kind) && same && chance(0.15))
      return `if (${expr('bool', 1)}) { ${v.name} = ${same.name}; } else { ${v.name} = ${same.name}; }`;
    switch (v.kind) {
      case 'int':
        return pick([
          () => `${v.name} = ${expr('int')};`,
          () => `${v.name} ${pick(['+=', '-='])} ${expr('int', 1)};`,
          () => `${v.name}${pick(['++', '--'])};`,
        ])();
      case 'ints':
      case 'nils': {
        const element = v.kind === 'ints' ? 'int' : 'nil';
        return chance(0.7)
          ? `${v.name}.push(${expr(element)});`
          : `if (${v.name}.length > 0) ${v.name}[0] = ${expr(element)};`;
      }
      case 'map':
        return pick([
          () => `${v.name}.set(${expr('str', 1)}, ${expr(stored)});`,
          () => `${v.name}.set(${expr('str', 1)}, ${expr(stored)});`,
          () => `${v.name}.${pick(['delete("a")', 'clear()'])};`,
        ])();
      case 'set':
        return chance(0.75) ? `${v.name}.add(${expr('str', 1)});` : `${v.name}.${pick(['delete("a")', 'clear()'])};`;
      case 'num':
      case 'big':
      case 'str':
        return chance(0.3) ? `${v.name} += ${expr(v.kind, 1)};` : `${v.name} = ${expr(v.kind)};`;
      default:
        return `${v.name} = ${expr(v.kind)};`;
    }
  }
  function loop(): string {
    const id = pick(pool);
    const index: Variable = { name: id, kind: 'int', mutable: false };
    const arrays = find('ints');
    const steps = find('int', true).filter((v) => v.name !== id);
    // A sum with an exact invariant, so that the true contract can verify.
    if (!isolated && steps.length && chance(0.6)) {
      const total = pick(steps).name;
      const start = pick(pool.filter((n) => n !== id && n !== total));
      if (!scopes.at(-1)!.some((v) => v.name === start) && !helpers.some((h) => h.name === start)) {
        const step = pick([1, 2, 3]);
        const wrong = chance(unsafe) ? pick([' + 1', ` + ${id}`, ` - 2 * ${id}`]) : '';
        const save = declare('int', total, start, 'const');
        const shadow = chance(0.4) ? declareInside(id, total, start) : '';
        return `${save}\nfor (let ${id} = 0; ${id} < ${pick([0, 1, 3])}; ${id}++) { invariant(${total} === ${start} + ${step} * ${id}${wrong});\n${shadow} ${total} += ${step}; }`;
      }
    }
    if (!isolated && steps.length && chance(0.3)) {
      const n = pick(steps).name;
      const change = chance(unsafe) ? pick([`${n} += 1`, `${n} = ${n}`, `${n} -= 2`]) : `${n} -= 1`;
      return `${n} = ${pick([0, 2, 3])};\nwhile (${n} > 0) { invariant(0 <= ${n} && ${n} <= 3);\ndecreases(${n});\n${change};\n}`;
    }
    loops++;
    const nils = find('nils');
    // The update can throw, outside each try in the body.
    const update = guarded && more() < 0.5 ? `${id} = advance(${id})` : `${id}++`;
    const text =
      nils.length && chance(0.4)
        ? `for (const ${id} of ${pick(nils).name}) ${block([{ ...index, kind: 'nil' }], jump())}`
        : arrays.length && chance(0.5)
          ? `for (const ${id} of ${pick(arrays).name}) ${block([index], jump())}`
          : `for (let ${id} = 0; ${id} < ${pick(['2', '3', ...arrays.map((v) => v.name + '.length')])}; ${update}) ${block([index], jump())}`;
    loops--;
    return text;
  }
  /** Names the elements of an array of records, in a loop or in a local. */
  function walk(xs: string): string {
    const id = pick(pool.filter((n) => n !== xs));
    const other = pick(pool.filter((n) => n !== xs && n !== id));
    const element: Variable = { name: id, kind: 'rec', mutable: false };
    const index: Variable = { name: other, kind: 'int', mutable: false };
    const inner = { ...index, name: id };
    const at = chance(unsafe) ? pick([1, 2]) : 0;
    if (chance(0.3)) return `if (${xs}.length > 0) ${block([element], `const ${id} = ${xs}[${at}];\n`)}`;
    if (chance(0.3))
      return `if (${xs}.length > 0) ${block([inner, index], `const { x: ${id}, a: ${other} } = ${xs}[${at}];\n`)}`;
    if (chance(0.2)) {
      const found = `const ${id} = ${xs}.find(${visitor(1)})`;
      if (typed && chance(unsafe)) return `if (${xs}.length > 0) ${block([element], found + '!;\n')}`;
      return `if (${xs}.length > 0) {\n${found};\nif (${id}) ${block([element])}\n}`;
    }
    if (!isolated && chance(0.3)) {
      const found = `const ${id} = found(${xs}, ${pick([0, 1, 2])})`;
      if (chance(0.5))
        return `if (${xs}.length > 0) ${block([{ ...element, kind: 'recs' }], `const ${id} = kept(${xs});\n`)}`;
      if (typed && chance(unsafe)) return `if (${xs}.length > 0) ${block([element], found + '!;\n')}`;
      return `if (${xs}.length > 0) {\n${found};\nif (${id}) ${block([element])}\n}`;
    }
    if (chance(0.3)) {
      const kept = pick([() => `filter(${visitor(1)})`, () => `slice(${pick(['', '1', '-1', '0, 1'])})`])();
      return `if (${xs}.length > 0) ${block([{ ...element, kind: 'recs' }], `const ${id} = ${xs}.${kept};\n`)}`;
    }
    if (isolated) return declare('int', `${xs}.length`);
    loops++;
    const text = pick([
      () => `for (const ${id} of ${xs}) ${block([element], jump())}`,
      () => `for (const { a: ${id}, x: ${other} } of ${xs}) ${block([inner, index], jump())}`,
      () => `for (const [${other}, ${id}] of ${xs}.entries()) ${block([element, index], jump())}`,
    ])();
    loops--;
    return text;
  }
  const jump = () => (chance(0.25) ? `if (${expr('bool', 1)}) ${pick(['break', 'continue'])};\n` : '');
  let partings = 0;
  function declareInside(...used: string[]) {
    const free = pool.filter((n) => !used.includes(n));
    return inside([], () => declare(pick(scalars), expr('int', 0), pick(free)));
  }
  /** One operation whose obligation may fail, bound to a local. */
  function risky(): string {
    if (!isolated && chance(0.35)) return loop();
    const options: [Kind, () => string][] = [
      ['big', () => `(${expr('big', 1)} ${pick(['/', '%'])} ${expr('big', 0)})`],
      ['int', () => expr('num', 1)],
      ['int', () => `(${expr('int', 0)} * 9007199254740991)`],
    ];
    const [xs] = find('ints');
    const [m] = find('map');
    if (xs) options.push(['int', () => `${xs.name}[${expr('int', 0)}]`], ['int', () => fold(xs.name)]);
    if (typed && m) options.push(['int', () => `${m.name}.get(${expr('str', 0)})!`]);
    if (typed && xs) options.push(['int', () => `${xs.name}.find(${arrow('int', () => expr('bool', 1))})!`]);
    for (const h of helpers)
      if (!visible().some((v) => v.name === h.name))
        options.push(['int', () => `${h.name}(${expr('int', 0)}${h.single ? '' : ', ' + expr('int', 0)})`]);
    if (growing) options.push(['big', () => `twice(step, ${expr('big', 0)})`]);
    const [kind, make] = pick(options);
    return declare(kind, make());
  }
  /** Shadow a collection and update the inner one. The outer one is read at the end. */
  function eclipse({ name: id, kind }: Variable): string {
    const start = { map: 'new Map()', set: 'new Set()' }[kind as string] ?? `[${small()}, 1]`;
    const key = expr('str', 0);
    const change = { map: `set(${key}, ${small()})`, set: `add(${key})` }[kind as string] ?? `push(${small()})`;
    const inner = inside([], () => declare(kind, start, id, 'const'));
    return `${chance(0.6) ? `if (${expr('bool', 1)}) ` : ''}{\n${inner}\n${id}.${change};\n}`;
  }
  /** `body` makes a block. A finally block can leave the statement in its own way. */
  function attempt(body: () => string): string {
    const caught = more() < 0.8;
    const last = !caught || more() < 0.5;
    nested++;
    guarded += Number(caught);
    const tried = body();
    guarded -= Number(caught);
    // The caught error can go on only to another catch.
    const again = guarded && more() < 0.3 ? '(e)' : '';
    const handler = caught ? ` catch ${again}${again ? body().replace(/}$/, 'throw e;\n}') : body()}` : '';
    const text = `try ${tried}${handler}${last ? ` finally ${body()}` : ''}`;
    nested--;
    return text;
  }
  function throws(): string {
    if (more() < 0.6) return `if (${expr('bool', 1)}) throw new Error('t');`;
    return `check(${expr('int', 0)});`;
  }
  function statement(): string {
    budget--;
    if (throwing) {
      const roll = more();
      if (scopes.length < 4 && roll < 0.3) return attempt(() => block([]));
      if (guarded && roll < 0.55) return throws();
      if (loops && roll < 0.65) return `if (${expr('bool', 1)}) ${more() < 0.6 ? 'break' : 'continue'};`;
    }
    if (unsafe && chance(0.25)) return risky();
    const owned = visible().filter((v) => ['map', 'set', 'ints'].includes(v.kind) && !parameters.has(v));
    if (owned.length && chance(0.12)) return eclipse(pick(owned));
    if (nullable && chance(0.25)) return absent();
    const rows = find('recs');
    if (rows.length && scopes.length < 4 && chance(0.3)) return walk(pick(rows).name);
    const roll = next();
    if (roll < 0.3) {
      const kind = pick(scalars);
      if (kind === 'str' && chance(0.3)) return parted();
      return declare(kind, expr(kind));
    }
    if (roll < 0.4) {
      const kind = pick(['map', 'set'] as const);
      const fresh = { map: 'new Map()', set: 'new Set()' }[kind];
      const text = declare(kind, fresh, undefined, 'const');
      const id = scopes.at(-1)!.at(-1)?.name;
      if (!text) return '';
      return (
        text + `\n${id}.${kind === 'map' ? `set(${expr('str', 1)}, ${expr(stored, 1)})` : `add(${expr('str', 1)})`};`
      );
    }
    if (roll < 0.44)
      return declare(
        'ints',
        `[${Array.from({ length: 1 + Math.floor(next() * 2) }, () => expr('int', 0)).join(', ')}]`,
        undefined,
        'const',
      );
    if (roll < 0.5 && find('ints').length) {
      const xs = pick(find('ints')).name;
      const init = pick([
        () => `${xs}.map(${arrow('int', () => expr('int', 1))})`,
        () => `${xs}.filter(${arrow('int', () => expr('bool', 1))})`,
        () => `${xs}.slice(${expr('int', 1)}, ${expr('int', 1)})`,
        () => `[${expr('int', 0)}, ...${xs}, ...${xs}.slice(${pick([0, 1, -1])})]`,
      ])();
      const id = name(init);
      if (!id) return '';
      // Derived arrays are readonly, so later statements must not write them.
      const v: Variable = { name: id, kind: 'ints', mutable: false };
      parameters.add(v);
      scopes.at(-1)!.push(v);
      return `const ${id} = ${init};`;
    }
    if (roll < 0.65) return mutate();
    if (scopes.length > 3) return mutate();
    if (roll < 0.8) return `if (${test()}) ${block([])}${chance(0.4) ? ` else ${block([])}` : ''}`;
    if (roll < 0.86) return block([]);
    if (roll < 0.93) return loop();
    return `if (${test()}) return ${finish()};`;
  }
  /** Splits a string, and declares a string that comes from the whole array. */
  function parted(): string {
    const id = 'parts' + ++partings;
    const long = `(w) => w.length > ${pick([0, 1])}`;
    const read = pick([
      `(${id}.length > 1 ? ${id}[${id}.length - 1] : 'b')`,
      `(${id}.find(${long}) ?? 'a')`,
      `(${id}.every(${long}) ? ${id}[0] : 'b')`,
      `(${id}.some((w) => w === 'a') ? 'a' : 'ab')`,
    ]);
    return `const ${id} = ${expr('str', 1)}.split(${pick(["'a'", "'ab'", "'aa'", '/[ab]/'])});\n${declare('str', read)}`;
  }
  /** Declares a local that can hold null and undefined, or an array of them. */
  function absent(): string {
    if (chance(0.4)) return declare('nil', expr('nil'));
    const from = [...find('nils'), ...find('ints')];
    if (!from.length || chance(0.4))
      return declare('nils', `[${pick(['1', '0'])}, ${expr('nil', 0)}, ${expr('nil', 1)}]`, undefined, 'const');
    const { name: xs, kind } = pick(from);
    const element = kind === 'ints' ? 'int' : 'nil';
    const init =
      kind === 'nils' && chance(0.6)
        ? pick([
            () => `${xs}.filter(${arrow(element, () => expr('bool', 1))})`,
            () => `${xs}.slice(${expr('int', 1)})`,
            () => `[...${xs}, ...${xs}.slice(${pick([0, 1, -1])})]`,
          ])()
        : `${xs}.map(${arrow(element, () => expr('nil', 1))})`;
    const id = name(init);
    if (!id) return '';
    const v: Variable = { name: id, kind: 'nils', mutable: false };
    parameters.add(v);
    scopes.at(-1)!.push(v);
    const type = `readonly ${types.nils}`;
    return typed ? `const ${id}: ${type} = ${init};` : `/** @type {${type}} */\nconst ${id} = ${init};`;
  }
  function statements(count: number) {
    const lines: string[] = [];
    for (let i = 0; i < count && budget > 0; i++) {
      const line = statement();
      lines.push(line);
      texts[texts.length - 1] += line;
    }
    return lines.filter(Boolean);
  }
  // The oracle replaces this with a test of each live variable's final value.
  const live = () => visible().filter((v) => v.name !== 'result');
  function finish() {
    return live().length ? `(${live().map(measure).join(' + ')})` : '1';
  }

  const parameters = new Set<Variable>();
  let prelude = '';
  if (typed && extension === 'ts')
    prelude +=
      "import { type int, type float64, type float32, type FiniteNumber, type uint8, type NonNegativeInteger, invariant, decreases } from '@rattlescript/core';\n";
  if (!typed && !isolated) prelude += "import { invariant, decreases } from '@rattlescript/core';\n";
  if (!isolated && chance(0.2)) {
    constant = true;
    prelude += `const LIMIT = ${small()};\n`;
  }
  let spoiled = '';
  if (tables) {
    const some = (from: readonly string[]) => from.filter(() => contents() < 0.5);
    const ints = ['0', '1', '2', '-1', '3', '5', '-0'];
    const integers = () => some(ints).concat('1');
    const pairs = [...integers(), ...some(ints)].map((k) => `[${k}, ${Math.floor(contents() * 9) - 3}]`);
    const row = ['a: 4', "'1': -2", ...some(['ab: 1', "'': 7", "'a-vip': 0", "'-1': 3", '2: 6'])].join(', ');
    const frozen = (text: string) => (contents() < 0.3 ? `Object.freeze(${text})` : text);
    const table = (type: string, name: string, value: string) =>
      typed ? `const ${name}: ${type} = ${value};\n` : `/** @type {${type}} */\nconst ${name} = ${value};\n`;
    prelude +=
      table('Set<number>', 'T_SET', `new Set([${integers().join(', ')}])`) +
      table('Set<string>', 'T_WORDS', `new Set([${some(words.map((w) => JSON.stringify(w))).join(', ')}])`) +
      table('Map<number, number>', 'T_MAP', `new Map([${pairs.join(', ')}])`) +
      table('readonly number[]', 'T_LIST', frozen(`[${integers().join(', ')}]`)) +
      table('Readonly<Record<string, number>>', 'T_ROW', frozen(`{ ${row} }`)) +
      (exact
        ? ''
        : table(
            'Set<number>',
            'T_NUMBERS',
            `new Set([${some(['NaN', '0.5', '-0', '1 / 0']).concat('2').join(', ')}])`,
          ));
    // Code that changes a table, so that a proof that reads it is wrong.
    if (extension !== 'rts' && contents() < 0.15)
      spoiled = [
        'T_SET.add(7);',
        'T_MAP.set(1, 77);',
        'const alias = T_WORDS;\nalias.add("b").delete("a");',
        'T_MAP.clear();',
      ][Math.floor(contents() * 4)]!;
  }
  for (let i = chance(0.5) ? 1 + Math.floor(next() * 2) : 0; i > 0; i--) {
    const id = chance(0.08) ? pick(['implies', 'old', 'forall', 'max']) : pick(['f', 'g', 'h', 'b', 'n']);
    if (helpers.some((h) => h.name === id)) continue;
    const params = chance(0.5) ? ['a', 'x'] : ['x', 'n'];
    const initial = chance(0.4) ? String(Math.abs(small())) : undefined;
    const saved = scopes;
    scopes = [params.map((p): Variable => ({ name: p, kind: 'int', mutable: false }))];
    const known = helpers.splice(0);
    const value = expr('int', 2);
    helpers.push(...known);
    scopes = saved;
    const range = params.map((p) => `${chance(unsafe) ? 2 : -1000} <= ${p} && ${p} <= 1000`).join(' && ');
    prelude +=
      declaration(
        id,
        params.map((p, k): [string, string, string?] => [p, integer, k ? initial : undefined]),
        integer,
        [range],
        [`result === ${value}`],
        `/*!${range}*/return ${value};`,
        extension,
      ) + '\n';
    helpers.push({ name: id, optional: initial !== undefined });
  }
  if (!isolated && chance(0.1)) {
    // Recursion, sometimes without progress.
    const next = chance(unsafe) ? pick(['n', 'n + 1', 'n - 2']) : 'n - 1';
    const measure = '0 <= n && n <= 1000';
    prelude +=
      declaration(
        'down',
        [['n', integer]],
        integer,
        [measure],
        ['result === 2 * n'],
        `/*!${measure}*/return n === 0 ? 0 : down(${next}) + 2;`,
        extension,
        'function ',
        'n',
      ) + '\n';
    helpers.push({ name: 'down', optional: false, single: true });
  }
  if (extension === 'rts' && chance(0.08)) {
    growing = true;
    prelude += `function step(a: bigint): bigint { return a ${chance(0.5) ? '-' : '+'} 1n; }\n`;
    prelude +=
      'function twice(f: IncreasingBigInt, a: bigint): bigint\n« ensures result > a + 1n;\n»{ return f(f(a)); }\n';
  }
  if (chance(0.15)) {
    // A value of a type parameter can be of any kind. The last contract is false for NaN.
    const list = typed ? 'const xs: T[] = [a];' : '/** @type {T[]} */\nconst xs = [a];';
    const [ensures, body] = pick([
      ['Object.is(result, a)', 'return a;'],
      ['Object.is(result, x ?? a)', 'return x ?? a;'],
      ['x === a ? result === a : Object.is(result, x)', 'let r = a;\nif (a !== x) r = x;\nreturn r;'],
      ['', 'return Object.is(a, x) ? a : x;'],
      ...(isolated
        ? []
        : [
            ['Object.is(result, x)', `${list}\nxs.push(x);\nreturn xs.includes(x) ? xs[1] : a;`],
            ['Object.is(result, a ?? x)', `${list}\nreturn xs.find((y) => Object.is(y, a)) ?? x;`],
          ]),
      ...(chance(unsafe) ? [['result === a', 'return a;']] : []),
    ]);
    const params: [string, string][] = [
      ['a', 'T'],
      ['x', 'T'],
    ];
    prelude +=
      declaration(
        'pass<T>',
        params,
        'T',
        [],
        ensures || extension === 'rts' ? [ensures || 'true'] : [],
        body!,
        extension,
      ) + '\n';
    generic = true;
  }
  if (chance(0.06)) {
    // Module bindings that share a name with something the checker knows.
    const sort = (t: string) => (typed ? `: ${t}` : '');
    const tags = (from: string, to: string) =>
      typed ? '' : `/** @param {${from}} a\n * @param {${from}} b\n * @returns {${to}} */\n`;
    prelude += pick([
      `${tags('boolean', 'boolean')}function implies(a${sort('boolean')}, b${sort('boolean')})${sort('boolean')} { return a && b; }\n`,
      `${tags('boolean', 'boolean')}const implies = (a${sort('boolean')}, b${sort('boolean')})${sort('boolean')} => a && b;\n`,
      `${typed ? '' : `/** @param {${integer}} a\n * @returns {string} */\n`}function String(a${sort(integer)})${sort('string')} { return "a"; }\n`,
    ]);
  }
  if (throwing)
    prelude +=
      declaration(
        'check',
        [['m', integer]],
        'void',
        ['-1000 <= m && m <= 1000'],
        more() < 0.5 ? ['m >= 1'] : [],
        `/*!-1000 <= m && m <= 1000*/if (m < 1) throw new RangeError('m');`,
        extension,
      ) +
      '\n' +
      declaration(
        'advance',
        [['m', integer]],
        integer,
        ['-1000 <= m && m <= 1000'],
        ['result === m + 1 && m < 2'],
        `/*!-1000 <= m && m <= 1000*/if (m > 1) throw new RangeError('m');\nreturn m + 1;`,
        extension,
      ) +
      '\n';
  const decoy = !isolated && (helpers.length || constant) && chance(0.6) ? twin() : undefined;
  const inputs: Input[] = [];
  const count = 1 + Math.floor(next() * 3);
  for (let i = 0; i < count; i++) {
    if (chance(0.12)) {
      const p = pattern();
      if (p) inputs.push(p);
      continue;
    }
    const id = name();
    if (!id) continue;
    const kind = pick<Kind>([
      ...scalars,
      'int',
      'str',
      'ints',
      ...(nullable ? (['nil', 'nils', 'nils'] as const) : []),
      ...(typed ? (['rec'] as const) : []),
    ]);
    const v: Variable = { name: id, kind, mutable: scalars.includes(kind) || kind === 'nil' };
    parameters.add(v);
    scopes[0]!.push(v);
    inputs.push(input(id, kind));
  }
  const rows = listed ? name() : undefined;
  if (rows && !isolated) {
    // Functions that return an element or an array of them, with a contract, or without one for a call to run the body.
    const rec = types.recs.slice(0, -2);
    const all = `readonly ${types.recs}`;
    const some = pick([
      ['result === undefined || result.a > m', 'return rows.find((r) => r.a > m);'],
      ['result === undefined || result.x === rows[0].x', 'if (rows.length > m) return rows[0];\nreturn undefined;'],
      ['', 'return rows.length > m ? rows[rows.length - 1] : undefined;'],
      ...(chance(unsafe) ? [['result !== undefined', 'return rows.find((r) => r.x === m);']] : []),
    ]);
    const many = pick([
      ['result.every((r) => r.a > 0)', 'return rows.filter((r) => r.a > 0);'],
      ['', 'return rows.slice(1);'],
      [
        'result.length <= rows.length',
        'const some = rows.slice(0, 1);\nif (rows.length > 1) return some;\nreturn rows;',
      ],
      ...(chance(unsafe) ? [['result.length === rows.length', 'return rows.filter((r) => r.a > 0);']] : []),
    ]);
    for (const [id, params, result, [ensures, body]] of [
      ['found', [['m', integer]], `${rec} | undefined`, some],
      ['kept', [], all, many],
    ] as [string, [string, string][], string, string[]][])
      prelude +=
        declaration(
          id,
          [['rows', all], ...params],
          result,
          [],
          ensures || extension === 'rts' ? [ensures || 'true'] : [],
          body!,
          extension,
        ) + '\n';
  }
  if (rows) {
    const v: Variable = { name: rows, kind: 'recs', mutable: false };
    parameters.add(v);
    scopes[0]!.push(v);
    inputs.push(input(rows, 'recs'));
  }
  /** A destructured parameter, with renames and defaults. The caller may leave out a field that has a default. */
  function pattern(): Input | undefined {
    const parts: { bind: string; type: string; value: string; pin: string; range: string }[] = [];
    for (const field of ['x', 'a', 'k'].slice(0, 1 + Math.floor(next() * 3))) {
      const id = name();
      if (!id) continue;
      if (nullable && chance(0.5)) {
        parts.push(missing(field, id));
        continue;
      }
      const v: Variable = { name: id, kind: 'int', mutable: true };
      parameters.add(v);
      scopes[0]!.push(v);
      const [given, initial] = [small(), chance(0.4) ? small() : undefined];
      const omitted = initial !== undefined && chance(0.5);
      parts.push({
        bind: `${field === id ? id : `${field}: ${id}`}${initial === undefined ? '' : ` = ${initial}`}`,
        type: `${typed && chance(0.3) ? 'readonly ' : ''}${field}${initial === undefined ? '' : '?'}: ${integer}`,
        value: omitted ? '' : `${field}: ${given}, `,
        pin: `${id} === ${omitted ? initial : given}`,
        range: `-1000 <= ${id} && ${id} <= 1000`,
      });
    }
    if (!parts.length) return undefined;
    const all = (key: keyof (typeof parts)[0], by: string) => parts.map((x) => x[key]).join(by);
    return {
      name: `{ ${all('bind', ', ')} }`,
      type: `{ ${all('type', typed ? '; ' : ', ')} }`,
      value: `{ ${all('value', '')} }`,
      pin: all('pin', ' && '),
      range: all('range', ' && '),
      pinned: chance(0.75),
    };
  }
  /** A field of a pattern that can be absent or null. A default replaces undefined, but not null. */
  function missing(field: string, id: string) {
    const initial = chance(0.4) ? pick(['null', String(small())]) : undefined;
    const given = pick(['', 'null', String(small()), ...(initial === undefined ? ['undefined'] : [])]);
    // With a default, the type of the name has no undefined, so no statement assigns one.
    const v: Variable = { name: id, kind: 'nil', mutable: initial === undefined };
    parameters.add(v);
    scopes[0]!.push(v);
    return {
      bind: `${field}: ${id}${initial === undefined ? '' : ` = ${initial}`}`,
      type: `${field}?: ${integer} | null`,
      value: given && `${field}: ${given}, `,
      pin: `${id} === ${given || (initial ?? 'undefined')}`,
      range: 'true',
    };
  }
  function input(id: string, kind: Kind): Input {
    const pinned = chance(0.75);
    const same = (value: string) => ({ name: id, type: types[kind], value, pin: `${id} === ${value}`, pinned });
    switch (kind) {
      case 'int': {
        const value = String(small());
        const base = { ...same(value), range: `-1000 <= ${id} && ${id} <= 1000` };
        // A default must meet its own type. Some of these do not.
        if (!chance(0.2)) return base;
        const type = extension === 'rts' ? integer : pick([integer, 'uint8', 'NonNegativeInteger']);
        return { ...base, type, initial: pick([value, value, '300']), pinned: false, range: 'true' };
      }
      case 'num': {
        const value = exact ? String(small()) : pick(['0', '-0', '0.5', '-1.5', 'NaN', 'Infinity', '3']);
        return {
          ...same(value),
          pin: exact ? `${id} === ${value}` : `Object.is(${id}, ${value})`,
          range: exact ? `-1000 <= ${id} && ${id} <= 1000` : 'true',
        };
      }
      case 'big':
        return same(`${small()}n`);
      case 'bool':
        return same(pick(['true', 'false']));
      case 'str':
        return same(JSON.stringify(pick(words)));
      case 'rec': {
        const [x, a] = [small(), small()];
        const n = nullable ? pick(['', 'undefined', 'null', String(small())]) : '';
        return {
          ...same(`{ x: ${x}, a: ${a}${n && `, n: ${n}`} }`),
          pin: `${id}.x === ${x} && ${id}.a === ${a}${nullable ? ` && ${id}.n === ${n || 'undefined'}` : ''}`,
          range: `-1000 <= ${id}.x && ${id}.x <= 1000 && -1000 <= ${id}.a && ${id}.a <= 1000`,
        };
      }
      case 'recs': {
        const all = Array.from({ length: Math.floor(next() * 4) }, (_x, k) => input(`${id}[${k}]`, 'rec'));
        return {
          ...same(`[${all.map((x) => x.value).join(', ')}]`),
          type: 'readonly ' + types[kind],
          pin: [`${id}.length === ${all.length}`, ...all.map((x) => x.pin)].join(' && '),
          range: `${id}.every((r) => -1000 <= r.x && r.x <= 1000 && -1000 <= r.a && r.a <= 1000)`,
        };
      }
      case 'nil':
        return same(pick(['null', 'undefined', String(small())]));
      case 'nils': {
        const values = Array.from({ length: Math.floor(next() * 4) }, () => pick(['null', 'undefined', small()]));
        return {
          ...same(`[${values.join(', ')}]`),
          type: 'readonly ' + types[kind],
          pin: [`${id}.length === ${values.length}`, ...values.map((x, k) => `${id}[${k}] === ${x}`)].join(' && '),
          range: 'true',
        };
      }
      default: {
        const values = Array.from({ length: Math.floor(next() * 4) }, small);
        const terms = [`${id}.length === ${values.length}`, ...values.map((x, k) => `${id}[${k}] === ${x}`)];
        return {
          ...same(`[${values.join(', ')}]`),
          type: 'readonly ' + types[kind],
          pin: terms.join(' && '),
          range: `${id}.every((x) => -1000 <= x && x <= 1000)`,
        };
      }
    }
  }
  inputs.sort((a, b) => Number(a.initial !== undefined) - Number(b.initial !== undefined));
  if (inputs.some((x) => /\bRec\b/.test(x.type))) {
    const fields = `${pick(['', 'readonly '])}x: ${integer}; ${pick(['', 'readonly '])}a: ${integer}${nullable ? `; ${pick(['', 'readonly '])}n?: ${integer} | null` : ''}`;
    prelude += chance(0.3)
      ? `interface Whole { ${fields}; more: string }\ntype Rec = Readonly<Omit<Whole, 'more'>>;\n`
      : `interface Rec { ${fields} }\n`;
  }
  // Contract terms over the parameters only.
  const callable = generic;
  generic = false;
  const facts = Array.from({ length: Math.floor(next() * 3) }, () => {
    const [a, b] = [expr('bool'), expr('bool', 1)];
    return chance(0.4) ? `implies(${a}, ${b})` : a;
  }).filter((f) => !/[{`]/.test(f));
  generic = callable;
  const lines: string[] = [];
  while (budget > 0) lines.push(...statements(budget));
  const probe = live();
  const body = lines.join('\n');
  const result = pick<Kind>(['int', 'int', 'int', 'bool', 'str', 'big', 'num']);
  const direct = chance(0.35);
  // `«expr»` asks the oracle for the value of an expression at this point.
  const tests = probe.flatMap(observe);
  const mask = tests.map((t, k) => `(«${t}» ? ${2 ** (k % 20)} : 0)`).join(' + ') || '0';
  const early = /\breturn\b/.test(body);
  const last =
    result === 'int' || early
      ? `return ${direct ? finish() : mask};`
      : result === 'bool'
        ? `return ${tests.map((t) => `«${t}»`).join(' && ') || 'true'};`
        : `return ${expr(result, 3)};`;
  return {
    seed,
    extension,
    options,
    prelude,
    epilogue: (chance(0.04) ? pick(replacements) + '\n' : '') + spoiled,
    inputs,
    result:
      extension !== 'rts' && chance(0.1) && (early || result === 'int')
        ? pick(['uint8', 'NonNegativeInteger'])
        : early
          ? integer
          : types[result],
    body: body + '\n' + last,
    facts,
    after: [],
    alias: false,
    ...(decoy && { decoy }),
  };

  function twin() {
    const same = helpers.map((h) =>
      declaration(
        h.name,
        h.single
          ? [['n', integer]]
          : [
              ['a', integer],
              ['b', integer, h.optional ? '1' : undefined],
            ],
        integer,
        [],
        ['result === 77'],
        'return 77;',
        extension,
      ),
    );
    if (constant) same.unshift('const LIMIT = 77;');
    const link =
      extension === 'rts'
        ? 'export spec function decoy(): boolean { return true; }'
        : declaration('decoy', [], 'boolean', [], [], 'return true;', extension, 'export function ');
    return [...same, link].join('\n').replaceAll(/[«»]/g, '') + '\n';
  }
  function observe(v: Variable): string[] {
    switch (v.kind) {
      case 'nil':
        return [`(${v.name} ?? 99)`, `(${v.name} === null)`];
      case 'nils':
        return [
          `${v.name}.length`,
          `${v.name}.includes(null)`,
          `${v.name}.indexOf(undefined)`,
          `(${v.name}.find((x) => x == null) === null)`,
          `(${v.name}.length > 1 ? ${v.name}[1] ?? 99 : 0)`,
          `(${v.name}.length > 2 && ${v.name}[2] === null)`,
        ];
      case 'ints':
        return [
          `${v.name}.length`,
          `(${v.name}.length > 0 ? ${v.name}[0] : 0)`,
          `(${v.name}.length > 1 ? ${v.name}[1] : 0)`,
        ];
      case 'map':
        return [
          `${v.name}.size`,
          `(${v.name}.get("a") ?? 99)`,
          `(${v.name}.get("ab") ?? 99)`,
          `${v.name}.has("b")`,
          ...(nullable
            ? [`(${v.name}.get("a") === undefined)`, `(${v.name}.get("ab") ${stored === 'nil' ? '===' : '!='} null)`]
            : []),
        ];
      case 'set':
        return [`${v.name}.size`, `${v.name}.has("a")`, `${v.name}.has("a-vip")`, `${v.name}.has("b")`];
      case 'recs':
        return [
          `${v.name}.length`,
          `(${v.name}.length > 0 ? ${v.name}[0].x : 0)`,
          `(${v.name}.length > 1 ? ${v.name}[1].a : 0)`,
          `${v.name}.findIndex((r) => r.x > 0)`,
        ];
      case 'rec':
        return [`${v.name}.x`, `${v.name}.a`, ...(nullable ? [`(${v.name}.n ?? 99)`, `(${v.name}.n === null)`] : [])];
      default:
        return [v.name];
    }
  }

  /** A class whose methods read, write and alias numeric fields. */
  function method(): Program {
    const fields = pick([
      ['a', 'b'],
      ['a', 'b', 'c'],
      ['x', 'n', 'a'],
    ]);
    const note = (type: string, text: string) => (extension === 'js' ? `/** @type {${type}} */ ${text}` : text);
    const type = mode === 'safe-integer' || chance(0.3) ? 'int' : 'number';
    const values = fields.map(() => pick([0, 1, 2, 3, 5]));
    const names = fields.map((f) => `this.${f}`);
    const getter = chance(0.5) ? pick(['total', 'size', 'length']) : undefined;
    const setter = getter && chance(0.15);
    const callee = chance(0.4) ? pick(['add', 'copy', 'reset']) : undefined;
    const base = extension === 'js' && chance(0.35);
    const param = pick(['x', 'a', 'n']);
    const other = chance(0.45) ? pick(['b', 'other', 'c']) : undefined;
    const locals: string[] = [];
    const reads = (depth: number): string => {
      const all = [...names, ...names, param, ...locals, ...(other ? fields.map((f) => `${other}.${f}`) : [])];
      if (getter) all.push(`this.${getter}`, ...(other ? [`${other}.${getter}`] : []));
      if (depth <= 0 || chance(0.4)) return chance(0.8) ? pick(all) : String(pick([0, 1, 2, 3]));
      const [l, r] = [reads(depth - 1), reads(depth - 1)];
      return chance(0.15)
        ? `Math.${pick(['max', 'min'])}(${l}, ${r})`
        : chance(0.1)
          ? `(${l} < ${r} ? ${l} : ${r})`
          : `(${l} ${pick(['+', '-', '+'])} ${r})`;
    };
    const steps = (count: number): string[] => {
      const known = locals.length;
      const made = Array.from({ length: count }, step);
      locals.length = known;
      return made;
    };
    function step(): string {
      if (throwing) {
        const roll = more();
        if (nested < 2 && roll < 0.35) return attempt(() => `{\n${steps(1 + Math.floor(more() * 3)).join('\n')}\n}`);
        if (guarded && roll < 0.6) return `if (${reads(0)} > ${reads(0)}) throw new Error('t');`;
      }
      const roll = next();
      const target = pick([
        ...names,
        ...names,
        ...(other ? fields.map((f) => `${other}.${f}`) : []),
        ...(setter ? [`this.${getter}`] : []),
      ]);
      if (roll < 0.55) return `${target} ${pick(['=', '=', '+=', '-='])} ${reads(1)};`;
      if (roll < 0.7) {
        const local = pick(pool.filter((n) => n !== param && n !== other && !locals.includes(n)));
        const text = `const ${local} = ${reads(1)};`;
        locals.push(local);
        return text;
      }
      if (roll < 0.85 && callee) return `this.${callee}(${reads(1)});`;
      return `if (${reads(0)} > ${reads(0)}) { ${pick(names)} = ${reads(1)}; }`;
    }
    const lines = Array.from({ length: 1 + Math.floor(next() * 4) }, step);
    lines.push(`return ${reads(2)};`);
    const fieldLines = fields.map((f, k) =>
      note(type, extension === 'ts' ? `${f}: ${type} = ${values[k]};` : `${f} = ${values[k]};`),
    );
    const extra: string[] = [];
    const typed = extension === 'ts';
    if (getter)
      extra.push(
        `get ${getter}()${typed ? `: ${type}` : ''} { return ${pick([`this.${fields[0]} + this.${fields[1]}`, `this.${fields[1]}`, `this.${fields[0]} - 1`])}; }`,
      );
    if (setter)
      extra.push(`set ${getter}(v${typed ? `: ${type}` : ''}) { ${chance(0.5) ? `this.${fields[0]} = v;` : ''} }`);
    if (callee)
      extra.push(
        (typed ? '' : `/** @param {${type}} v\n * @returns {${type}} */\n`) +
          `${callee}(v${typed ? `: ${type}` : ''})${typed ? `: ${type}` : ''} { this.${pick(fields)} ${pick(['=', '+='])} v; ${throwing && more() < 0.6 ? `if (v > ${Math.floor(more() * 4)}) throw new Error('v'); ` : ''}return this.${pick(fields)}; }`,
      );
    let prelude = extension === 'ts' ? "import type { int } from '@rattlescript/core';\n" : '';
    let members = [...fieldLines, ...extra].join('\n');
    if (base) {
      // Move part of the class into a base class, sometimes with an override.
      const kept = chance(0.4) && extra.length ? [extra[0]!.replace(/return .*?;/, `return this.${fields[1]};`)] : [];
      prelude += `class Base {\n${members}\n}\n`;
      members = kept.join('\n');
    }
    const hazards = [
      callee && `Probe.prototype.${callee} = function (${typed ? 'v: number' : 'v'}) { return 0; };`,
      getter && `Object.defineProperty(Probe.prototype, '${getter}', { get() { return 42; } });`,
      getter && `Reflect.defineProperty(Probe.prototype, '${getter}', { get() { return 42; } });`,
      callee && `Probe.prototype['${callee}'] = () => 41;`,
      'Math.max = () => 7;',
      `Object.assign(Probe.prototype, { ${callee ?? 'other'}() { return 41; } });`,
      `const { max } = Math;`,
    ].filter((x) => typeof x === 'string');
    const pins = (object: string, all: number[]) => fields.map((f, k) => `${object}.${f} === ${all[k]}`).join(' && ');
    const alias = !!other && chance(0.6);
    const others = alias ? values : fields.map(() => pick([0, 1, 4]));
    const inputs: Input[] = [
      {
        name: 'this',
        type: '',
        value: `{ ${fields.map((f, k) => `${f}: ${values[k]}`).join(', ')} }`,
        pin: pins('this', values),
        pinned: chance(0.8),
        range: 'true',
      },
      { name: param, type, value: String(pick([0, 1, 2, 4])), pin: '', pinned: chance(0.8), range: 'true' },
    ];
    inputs[1]!.pin = `${param} === ${inputs[1]!.value}`;
    if (other)
      inputs.push({
        name: other,
        type: 'Probe',
        value: `{ ${fields.map((f, k) => `${f}: ${others[k]}`).join(', ')} }`,
        pin: pins(other, others),
        pinned: true,
      });
    return {
      seed,
      extension,
      options: { ...options, ...(base && { isolated: true }) },
      prelude,
      epilogue: chance(0.2) ? pick(hazards) : '',
      members,
      inputs,
      result: type,
      body: lines.join('\n'),
      facts: [],
      after: [...names, ...(getter ? [`this.${getter}`] : [])].filter(() => chance(0.6)),
      alias,
      base,
    };
  }
}

/** A function with its contract in the notation of the file. */
export function declaration(
  name: string,
  params: [name: string, type: string, initial?: string][],
  result: string,
  requires: string[],
  ensures: string[],
  body: string,
  extension: Program['extension'],
  prefix = 'function ',
  decreases?: string,
) {
  const list = params
    .map(([n, t, d]) => n + (extension === 'js' ? '' : `: ${t}`) + (d === undefined ? '' : ` = ${d}`))
    .join(', ');
  if (extension === 'rts')
    return `${prefix}${name}(${list}): ${result}\n«${requires.map((r) => ` requires ${r};\n`).join('')}${ensures.map((r) => ` ensures ${r};\n`).join('')}${decreases ? ` decreases ${decreases};\n` : ''}»{\n${body}\n}`;
  const tags = [...requires.map((r) => '@requires ' + r), ...ensures.map((r) => '@ensures ' + r)];
  if (decreases) tags.push('@decreases ' + decreases);
  if (extension === 'js') {
    const generic = name.endsWith('<T>');
    tags.unshift(
      ...(generic ? ['@template T'] : []),
      ...params.map(([n, t, d]) => `@param {${t}} ${d !== undefined ? `[${n}]` : n.startsWith('{') ? 'options' : n}`),
      `@returns {${result}}`,
    );
  }
  return `/**\n${tags.map((t) => ' * ' + t + '\n').join('')} */\n${prefix}${extension === 'js' ? name.replace('<T>', '') : name}(${list})${extension === 'js' ? '' : `: ${result}`} {\n${body}\n}`;
}
