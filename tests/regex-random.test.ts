import { expect, test } from 'vitest';
import { parseRegex, type Regex } from '../packages/ir/src/regex.js';

// Random patterns, compared with the regular expressions of Node.js on every short string. A small matcher for the
// languages of `parseRegex` replaces the solver, so that thousands of comparisons take seconds.

/** Whether a string is in the language of a pattern. */
function member(regex: Regex, s: string): boolean {
  const known = new Map<Regex, Set<number>[]>();
  /** Where the strings of a language that start at `from` can end. */
  const ends = (part: Regex, from: number): Set<number> => {
    let places = known.get(part);
    if (!places) known.set(part, (places = []));
    return (places[from] ??= new Set(find(part, from)));
  };
  const step = (part: Regex, starts: Iterable<number>) =>
    new Set(Array.from(starts).flatMap((at) => Array.from(ends(part, at))));
  function find(part: Regex, from: number): Iterable<number> {
    switch (part.kind) {
      case 'units':
        return from < s.length && part.units.has(s.charCodeAt(from)) ? [from + 1] : [];
      case 'seq':
        return part.items.reduce((starts, item) => step(item, starts), new Set([from]));
      case 'alt':
        return part.items.flatMap((item) => Array.from(ends(item, from)));
      case 'both':
        return Array.from(ends(part.items[0]!, from)).filter((at) => part.items.every((i) => ends(i, from).has(at)));
      case 'not': {
        const others = ends(part.items[0]!, from);
        return Array.from({ length: s.length - from + 1 }, (_, i) => from + i).filter((at) => !others.has(at));
      }
      case 'repeat': {
        const found = new Set(part.min ? [] : [from]);
        let starts = new Set([from]);
        // More repetitions than units only add empty ones.
        for (let count = 1; count <= Math.min(part.max, part.min + s.length); count++) {
          starts = step(part.body, starts);
          if (count >= part.min) for (const at of starts) found.add(at);
        }
        return found;
      }
    }
  }
  return ends(regex, 0).has(s.length);
}

function strings(units: string[], length: number): string[] {
  const all = [''];
  for (let from = 0, k = 0; k < length; k++) {
    const to = all.length;
    for (; from < to; from++) all.push(...units.map((unit) => all[from]! + unit));
  }
  return all;
}

const quantifiers = ['', '', '', '?', '*', '+', '{2}', '{1,2}', '{2,}', '*?'];
test.each([
  {
    unicode: '',
    leaves: ['a', 'b', '-', '.', '[^a]', '\\w', '\\W', '\\n', '1', '[ab]'],
    inputs: strings(['a', 'b', '-', '\n', '1'], 4),
  },
  {
    unicode: 'u',
    leaves:
      'a|-|.|[^a]|[^-]|\\ud83d|\\ude00|😀|\\w|\\W|\\p{White_Space}|\\P{White_Space}|[a-\\u{1f600}]|[^😀]|\\u{1d400}'.split(
        '|',
      ),
    inputs: strings(['a', '-', '\ud83d', '\ude00', '\u{1d400}'], 4),
  },
])(
  'random patterns with the flag "$unicode" match what they match in Node.js',
  ({ unicode, leaves, inputs }) => {
    let state = 2239;
    const next = (n: number) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return Math.floor((state / 2147483648) * n);
    };
    const pick = <T>(from: T[]) => from[next(from.length)]!;
    const atom = (depth: number): string => (depth && !next(4) ? `(?:${pattern(depth - 1)})` : pick(leaves));
    const assertion = (depth: number): string =>
      pick([
        () => '\\b',
        () => '\\B',
        () => '^',
        () => '$',
        () => `(?<=${atom(0)})`,
        () => `(?<!${atom(0)})`,
        () => `(?<=^|${atom(0)})`,
        () => '(?<!^)',
        () => '(?<!^a|-a)',
        () => `(?<=${atom(0)}a)`,
        () => `(?=${sequence(Math.max(depth - 1, 0))})`,
        () => `(?!${sequence(Math.max(depth - 1, 0))})`,
      ])();
    const sequence = (depth: number): string =>
      Array.from({ length: 1 + next(3) }, () => (next(3) ? atom(depth) + pick(quantifiers) : assertion(depth))).join(
        '',
      );
    const pattern = (depth: number): string => sequence(depth) + (next(4) ? '' : '|' + sequence(depth));
    let count = 0;
    for (let k = 0; k < 700; k++) {
      const regex = new RegExp(pattern(2), unicode + pick(['', '', 'm', 's', 'i']));
      let language: Regex;
      try {
        language = parseRegex(String(regex));
      } catch (error) {
        expect((error as Error).message).toMatch(
          /in a repeated group|more than one character after another part|can match an empty string, with the u flag/,
        );
        continue;
      }
      count++;
      expect({ regex: String(regex), wrong: inputs.filter((s) => member(language, s) !== regex.test(s)) }).toEqual({
        regex: String(regex),
        wrong: [],
      });
    }
    expect(count).toBeGreaterThan(200);
  },
  120_000,
);
