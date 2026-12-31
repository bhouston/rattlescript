import { RegExpParser, visitRegExpAST, type AST } from '@eslint-community/regexpp';
import { CharSet, JS } from 'refa';
import type { Context, Re } from 'z3-solver';
import { stringLiteral } from './terms.js';

// Without u or v patterns consume UTF-16 code units, the alphabet of our Z3 strings.
export type Regex =
  | { kind: 'units'; units: CharSet }
  /** `both` is the intersection of the items, `not` the complement of its one item. */
  | { kind: 'seq' | 'alt' | 'both' | 'not'; items: Regex[] }
  | { kind: 'repeat'; body: Regex; min: number; max: number };

const MAX_COUNT = 1000;
/** The most texts of a group with a backreference: what follows the group is copied for each of them. */
const MAX_TEXTS = 64;
/** The most elements that lowering visits, with those copies. */
const MAX_VISITS = 4096;
const lineTerminators = { kind: 'units', units: CharSet.fromCharacters(0xffff, [10, 13, 0x2028, 0x2029]) } as const;
export const anyUnit: Regex = { kind: 'units', units: CharSet.all(0xffff) };
export const anything = { kind: 'repeat', body: anyUnit, min: 0, max: Infinity } as const;
const nothing: Regex = { kind: 'seq', items: [] };
const lineStart: Regex = { kind: 'alt', items: [nothing, { kind: 'seq', items: [anything, lineTerminators] }] };
const lineEnd: Regex = { kind: 'alt', items: [nothing, { kind: 'seq', items: [lineTerminators, anything] }] };

/** No string at all. */
const never: Regex = { kind: 'units', units: CharSet.empty(0xffff) };
const alternatives = (items: Regex[]): Regex => (items.length === 1 ? items[0]! : { kind: 'alt', items });
type Branch = { start: boolean; end: boolean; items: Regex[] };
interface Pattern {
  branches: Branch[];
  multiline: boolean;
  delimitedCapture: boolean;
  lazy: boolean;
  /** Why only `membership` is known, and not the match. `branches` is then empty. */
  membershipOnly?: string;
  membership?: Regex;
  match?: Match;
}

function unsupported(literal: string, what: string): never {
  throw new Error('Unsupported regular expression ' + literal + ': ' + what);
}

// Lower only our supported subset. The parser accepts Annex B syntax, including identity and octal
// escapes and character classes with a class escape at a range boundary. Check their original spelling.
function lower(literal: string): Pattern {
  const refuse = (what: string) => unsupported(literal, what);
  const delimiter = literal.lastIndexOf('/');
  const source = literal.slice(1, delimiter);
  const flags = literal.slice(delimiter + 1);
  for (const flag of flags)
    if (!'ims'.includes(flag)) refuse('the ' + flag + ' flag' + ('gy'.includes(flag) ? ' makes test() stateful' : ''));
  if (new Set(flags).size !== flags.length) refuse('duplicate flags');
  const multiline = flags.includes('m');
  const dotAll = flags.includes('s');
  const ignoreCase = flags.includes('i');
  let lazy = false;

  function check({ raw, start }: AST.Character, inClass: boolean) {
    if (!raw.startsWith('\\')) {
      if (!inClass && '{}]'.includes(raw)) refuse('an unescaped ' + raw);
      return;
    }
    if (raw === '\\0' && /\d/.test(source.charAt(start + 2))) refuse('the escape \\0');
    if (/^\\(?:[tnvfr0^$\\.*+?()[\]{}|/-]|x[\da-fA-F]{2}|u[\da-fA-F]{4})$/.test(raw) || (inClass && raw === '\\b'))
      return;
    const c = source[start + 1];
    if (c && /[1-9]/.test(c)) refuse('backreferences');
    refuse('the escape ' + source.slice(start, start + (c === 'u' ? 6 : c === 'x' ? 4 : 2)));
  }

  /** The code units that each group with a backreference has consumed. */
  type Texts = ReadonlyMap<AST.CapturingGroup, number[]>;
  const plainGroup = (node: AST.Group | AST.CapturingGroup) => {
    if (node.type === 'Group' ? node.modifiers : node.name) refuse('named groups and modifiers');
  };

  /** An element without an assertion. Only the texts of earlier groups can change what it matches. */
  function atom(node: AST.Element, texts: Texts = new Map()): Regex {
    switch (node.type) {
      case 'Assertion':
        return refuse('an assertion here');
      case 'Backreference': {
        const codes = node.ambiguous ? undefined : texts.get(node.resolved);
        if (!codes) return refuse('a backreference to a group that is not always matched before it');
        return {
          kind: 'seq',
          items: codes.map((code) => ({ kind: 'units', units: JS.createCharSet([code], { ignoreCase }) })),
        };
      }
      case 'CapturingGroup':
      case 'Group':
        plainGroup(node);
        return alternatives(
          node.alternatives.map(({ elements }) =>
            elements.some(refersBack)
              ? sequence(elements, nothing, texts)
              : { kind: 'seq', items: elements.map((element) => atom(element, texts)) },
          ),
        );
      case 'Quantifier': {
        const body = atom(node.element, texts);
        const { min, max } = node;
        if (min > MAX_COUNT || (max !== Infinity && max > MAX_COUNT)) refuse('repetition counts above ' + MAX_COUNT);
        if (!node.greedy) lazy = true;
        return { kind: 'repeat', body, min, max };
      }
      case 'ExpressionCharacterClass':
        return refuse('Unicode sets');
      case 'CharacterClass':
        if (node.unicodeSets) return refuse('Unicode sets');
        node.elements.forEach((part, i, list) => {
          if (part.type === 'CharacterClassRange') {
            check(part.min, true);
            check(part.max, true);
          } else if (part.type === 'Character') {
            check(part, true);
            if (
              part.raw === '-' &&
              list[i - 1] &&
              list[i - 1]!.type !== 'CharacterClassRange' &&
              list[i + 1] &&
              (list[i - 1]!.type === 'CharacterSet' || list[i + 1]!.type === 'CharacterSet')
            )
              refuse('a range with a class escape');
          }
        });
        break;
      case 'Character':
        check(node, false);
        break;
      case 'CharacterSet':
        if (node.kind === 'property') return refuse('Unicode properties');
        break;
    }
    return { kind: 'units', units: JS.parseCharSet(node, { dotAll, ignoreCase }) };
  }

  let visits = 0;
  /**
   * The strings that `elements` and then `rest` match up to the end of the input, so that an assertion can restrict all
   * that follows it. `start` tells whether they are at the start of the input (or of a line, with the m flag). It is
   * undefined after an element that can consume something.
   */
  function sequence(elements: AST.Element[], rest: Regex, texts: Texts, start?: boolean, from = 0): Regex {
    if (++visits > MAX_VISITS) refuse('too many combinations of its parts');
    const node = elements[from];
    if (!node) return rest;
    const next = (known = texts, first?: boolean) => sequence(elements, rest, known, first, from + 1);
    if (node.type === 'Assertion') {
      if (node.kind === 'lookahead') {
        const ahead = alternatives(
          node.alternatives.map((branch) => sequence(branch.elements, anything, texts, start)),
        );
        return both(node.negate ? { kind: 'not', items: [ahead] } : ahead, next(texts, start));
      }
      if (node.kind === 'word') return refuse('word boundaries');
      if (node.kind === 'lookbehind') return refuse('lookbehind');
      if (node.kind === 'end') return both(multiline ? lineEnd : nothing, next(texts, start));
      if (start === undefined) return refuse('the anchor ^ after another part');
      return start ? next(texts, start) : never;
    }
    if (!asserts(node)) {
      const item = atom(node, texts);
      if (node.type !== 'CapturingGroup' || !node.references.length) return { kind: 'seq', items: [item, next()] };
      const found = textsOf(item) ?? refuse(`a backreference to a group that can match more than ${MAX_TEXTS} texts`);
      return alternatives(
        found.map((codes) => ({
          kind: 'seq',
          items: [
            ...codes.map((code): Regex => ({ kind: 'units', units: CharSet.fromCharacters(0xffff, [code]) })),
            next(new Map(texts).set(node, codes)),
          ],
        })),
      );
    }
    if (node.type === 'Quantifier') {
      if (node.max !== 1) return refuse('an assertion in a repeated group');
      const taken = sequence([node.element], next(), texts, start);
      return node.min ? taken : { kind: 'alt', items: [taken, next()] };
    }
    if (node.type !== 'CapturingGroup' && node.type !== 'Group') return refuse('an assertion here');
    plainGroup(node);
    return alternatives(node.alternatives.map((branch) => sequence(branch.elements, next(), texts, start)));
  }
  let pattern: AST.Pattern;
  try {
    pattern = new RegExpParser().parsePattern(source);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const why = error.message;
    if (/Unterminated group|Unmatched '\)'/.test(why)) return refuse('an unbalanced parenthesis');
    if (why.endsWith('Nothing to repeat')) return refuse('a repeated quantifier');
    if (why.endsWith('numbers out of order in {} quantifier')) return refuse('an out-of-order repetition count');
    return refuse(why);
  }
  const edges = pattern.alternatives.map(({ elements }) => {
    const start = elements[0]?.raw === '^';
    const end = elements.at(-1)?.raw === '$';
    return { start, end, elements: elements.slice(start ? 1 : 0, end ? -1 : undefined) };
  });
  if (edges.some(({ elements }) => elements.some((element) => asserts(element) || refersBack(element)))) {
    const search = ({ elements, raw }: AST.Alternative): Regex[] => {
      const at = (prefix: Regex, start: boolean): Regex[] => {
        const rest = sequence(elements, anything, new Map(), start);
        return rest === never ? [] : [{ kind: 'seq', items: [prefix, rest] }];
      };
      if (!raw.includes('^')) return at(anything, false);
      const later: Regex = multiline
        ? { kind: 'seq', items: [anything, { kind: 'units', units: lineTerminators.units.negate() }] }
        : { ...anything, min: 1 };
      return [...at(multiline ? lineStart : nothing, true), ...at(later, false)];
    };
    return {
      branches: [],
      multiline,
      lazy,
      delimitedCapture: false,
      membershipOnly: 'backreferences, lookahead and anchors inside the pattern',
      membership: alternatives(pattern.alternatives.flatMap(search)),
    };
  }
  const branches = edges.map(({ start, end, elements }) => ({ start, end, items: elements.map((e) => atom(e)) }));
  const parts = pattern.alternatives[0]!.elements;
  const delimitedCapture = parts.length === 3 && parts[1]?.type === 'CapturingGroup';
  return { branches, multiline, lazy, delimitedCapture };
}

const contains = (test: (node: AST.Element) => boolean) =>
  function inside(node: AST.Element): boolean {
    if (node.type === 'Quantifier') return inside(node.element);
    if (node.type === 'CapturingGroup' || node.type === 'Group')
      return node.alternatives.some(({ elements }) => elements.some(inside));
    return test(node);
  };
const asserts = contains((node) => node.type === 'Assertion');
const refersBack = contains((node) => node.type === 'Backreference');

/** The strings in both languages. */
const both = (a: Regex, b: Regex): Regex => (a === b || b === anything ? a : { kind: 'both', items: [a, b] });

/** All texts of a pattern as code units, or undefined if there are more than `MAX_TEXTS`. */
function textsOf(regex: Regex): number[][] | undefined {
  if (regex.kind === 'units') {
    if (regex.units.size > MAX_TEXTS) return;
    return regex.units.ranges.flatMap(({ min, max }) => Array.from({ length: max - min + 1 }, (_, i) => [min + i]));
  }
  if (regex.kind === 'both' || regex.kind === 'not') return;
  const join = (left: number[][], right: number[][] | undefined) =>
    right && left.length * right.length <= MAX_TEXTS ? left.flatMap((a) => right.map((b) => [...a, ...b])) : undefined;
  const all: number[][] = [];
  if (regex.kind === 'repeat') {
    const { min, max } = regex;
    if (max > MAX_TEXTS) return;
    const body = textsOf(regex.body);
    let texts: number[][] | undefined = [[]];
    for (let count = 0; texts; count++) {
      if (count >= min && all.push(...texts) > MAX_TEXTS) return;
      if (count === max) return all;
      texts = join(texts, body);
    }
    return;
  }
  if (regex.kind === 'seq')
    return regex.items.reduce<number[][] | undefined>((texts, item) => texts && join(texts, textsOf(item)), [[]]);
  for (const item of regex.items) {
    const texts = textsOf(item);
    if (!texts || all.push(...texts) > MAX_TEXTS) return;
  }
  return all;
}

// Lowering and execution share only context-free data. Bound retained source length even in a long-lived editor.
const patterns = new Map<string, Pattern>();
const budget = 32768;
let retained = 0;
function parsed(literal: string): Pattern {
  const known = patterns.get(literal);
  if (known) return known;
  const pattern = lower(literal);
  if (literal.length <= budget) {
    while (retained + literal.length > budget) {
      const oldest = patterns.keys().next().value!;
      retained -= oldest.length;
      patterns.delete(oldest);
    }
    patterns.set(literal, pattern);
    retained += literal.length;
  }
  return pattern;
}

/** test() succeeds on a substring. Pad each top-level alternative unless an anchor pins that side. */
export function parseRegex(literal: string): Regex {
  const pattern = parsed(literal);
  const { branches, multiline } = pattern;
  return (pattern.membership ??= alternatives(
    branches.map(({ start, end, items }) => ({
      kind: 'seq',
      items: [
        start ? (multiline ? lineStart : nothing) : anything,
        ...items,
        end ? (multiline ? lineEnd : nothing) : anything,
      ],
    })),
  ));
}

/** For replacement without capture references, (a|b) and a|b consume exactly the same unit as [ab].
 * Keep split on the original pattern because its output includes captures. */
export function replacementPattern(literal: string): string {
  if (!/[(|]/.test(literal)) return literal;
  // Validate the original escapes, flags and group forms first.
  if (parsed(literal).membershipOnly) return literal;
  const pattern = new RegExpParser().parsePattern(literal.slice(1, literal.lastIndexOf('/')));
  const parts = pattern.alternatives.length > 1 ? [pattern] : pattern.alternatives[0]!.elements;
  let result = literal;
  for (const part of parts.toReversed()) {
    if (part.type !== 'Pattern' && part.type !== 'CapturingGroup' && part.type !== 'Group') continue;
    if (part.alternatives.length < 2) continue;
    const units: string[] = [];
    for (const { elements } of part.alternatives) {
      if (elements.length !== 1 || elements[0]?.type !== 'Character') return literal;
      units.push('\\u' + elements[0].value.toString(16).padStart(4, '0'));
    }
    result = result.slice(0, part.start + 1) + '[' + units.join('') + ']' + result.slice(part.end + 1);
  }
  return result;
}

/** The fewest and the most units of a string of a pattern. */
function lengthsOf(regex: Regex): [min: number, max: number] {
  if (regex.kind === 'units') return [1, 1];
  if (regex.kind === 'repeat') {
    const [min, max] = lengthsOf(regex.body);
    return [min * regex.min, max && regex.max && max * regex.max];
  }
  if (regex.kind !== 'seq' && regex.kind !== 'alt') return [0, Infinity];
  const lengths = regex.items.map(lengthsOf);
  const [least, most] = [lengths.map(([min]) => min), lengths.map(([, max]) => max)];
  if (regex.kind === 'alt') return [Math.min(...least), Math.max(...most)];
  const sum = (all: number[]) => all.reduce((a, b) => a + b, 0);
  return [sum(least), sum(most)];
}

/** How many units each string of a pattern has, or undefined if it depends on the string. */
function widthOf(regex: Regex): number | undefined {
  const [min, max] = lengthsOf(regex);
  return min === max ? min : undefined;
}

/** The capturing groups of a pattern, in the order of their numbers, and the elements of its first alternative. */
function groupsOf(literal: string): { groups: AST.CapturingGroup[]; elements: AST.Element[] } {
  const groups: AST.CapturingGroup[] = [];
  const pattern = new RegExpParser().parsePattern(literal.slice(1, literal.lastIndexOf('/')));
  visitRegExpAST(pattern, { onCapturingGroupEnter: (group) => void groups.push(group) });
  return { groups, elements: pattern.alternatives[0]!.elements };
}
export const hasGroups = (literal: string): boolean => groupsOf(literal).groups.length > 0;

/**
 * The parts of a replacement text such as `<$1>` for a pattern with this number of groups: texts, and the numbers of
 * groups, where 0 is the match. Undefined for a `$` that can stand for something else.
 */
export function templateParts(text: string, groups: number): (string | number)[] | undefined {
  // With ten groups, `$10` would not be the first group and a 0.
  if (groups > 9) return;
  const parts: (string | number)[] = [];
  let at = 0;
  for (const { 0: part, 1: sign, 2: group, index } of text.matchAll(/\$(?:([$&])|0?([1-9]))|\$(?![`'<\d])|[^$]+/g)) {
    if (index !== at || Number(group ?? 0) > groups) return;
    at += part.length;
    parts.push(group ? Number(group) : sign === '&' ? 0 : (sign ?? part));
  }
  return at < text.length ? undefined : parts;
}

/** A part of a pattern that each match has: the fewest and the most units, and the number of the group that it is. */
export type MatchElement = { min: number; max: number; group?: number };
/**
 * How many parts the match of a pattern has, of which each match has all, and how many groups. A pattern with
 * alternatives, or of which only the matching strings are known, is one part.
 */
export function matchElements(literal: string): { elements: MatchElement[]; groups: number } {
  const { branches } = parsed(literal);
  const { groups } = groupsOf(literal);
  const [branch, ...others] = branches;
  if (!branch || others.length) {
    const { min, max } = matchFacts(literal);
    return { elements: [{ min, max }], groups: groups.length };
  }
  const elements = branch.items.map((item): MatchElement => {
    const [min, max] = lengthsOf(item);
    return { min, max };
  });
  for (const [i, group] of groups.entries())
    if (group.parent.type === 'Alternative' && group.parent.parent.type === 'Pattern')
      elements[group.parent.elements.indexOf(group) - Number(branch.start)]!.group = i + 1;
  return { elements, groups: groups.length };
}

/** What a match consists of, if more than the matching strings are known. */
export function matchShape(literal: string): { start: boolean; end: boolean; match?: Regex; first?: CharSet } {
  const { branches, multiline } = parsed(literal);
  if (!branches.length) return { start: false, end: false };
  const at = (side: 'start' | 'end') => !multiline && branches.every((branch) => branch[side]);
  const [branch, ...others] = branches;
  const run = others.length || branch!.start ? undefined : branch!.items.flatMap(flat)[0];
  return {
    start: at('start'),
    end: at('end'),
    match: alternatives(branches.map(({ items }) => ({ kind: 'seq', items }))),
    // One more unit before a match gives another match, so the first match has none before it.
    ...(run?.kind === 'repeat' && run.max === Infinity && run.body.kind === 'units' && { first: run.body.units }),
  };
}

/**
 * What holds for each match of a pattern, also of one with alternatives: the fewest and the most units, and the units
 * that are never left between the matches of a global search.
 */
export function matchFacts(literal: string): { min: number; max: number; units: CharSet } {
  const { branches } = parsed(literal);
  const units = CharSet.empty(0xffff);
  if (!branches.length) return { min: 0, max: Infinity, units };
  const [min, max] = lengthsOf({ kind: 'alt', items: branches.map(({ items }) => ({ kind: 'seq', items })) });
  // An alternative that can match an empty string can win over the one for a unit, and the search then skips the unit.
  if (!min) return { min, max, units };
  const sets = branches.flatMap(({ start, end, items }) => {
    const [part, ...others] = start || end ? [] : items.flatMap(flat).filter((item) => lengthsOf(item)[0]);
    if (!part || others.length) return [];
    const one = part.kind === 'repeat' && part.min === 1 ? part.body : part;
    return one.kind === 'units' ? [one.units] : [];
  });
  return { min, max, units: units.union(...sets) };
}

/** The arguments of a `slice` of the input. */
export type Place = { from: number; to?: number };
/**
 * Where a match and its groups are, if each match that the pattern allows has them there, or undefined. The match has
 * the index 0. The place of a group follows from what has a fixed width between it and `^` or `$`. A group inside
 * another element has no place, because it may not take part in the match. Record top-level groups that
 * consume at least one code unit in `nonempty`, even when their exact place is unknown.
 */
export function groupPlaces(literal: string, nonempty?: Set<number>): (Place | undefined)[] | undefined {
  const { branches, multiline } = parsed(literal);
  const [branch, ...others] = branches;
  if (multiline || !branch || others.length) return;
  const { start, end, items } = branch;
  const { groups, elements: all } = groupsOf(literal);
  const elements = all.slice(start ? 1 : 0);
  const widths = items.map(widthOf);
  const sum = (some: (number | undefined)[]) =>
    some.reduce((all, width) => (all === undefined || width === undefined ? undefined : all + width), 0);
  const place = (first: number, count: number): Place | undefined => {
    const before = start ? sum(widths.slice(0, first)) : undefined;
    const width = sum(widths.slice(first, first + count));
    const after = end ? sum(widths.slice(first + count)) : undefined;
    // The end of the input is no negative index.
    const from = before ?? (after !== undefined && width ? -(after + width) : undefined);
    if (from === undefined) return;
    if (before !== undefined && width !== undefined) return { from, to: before + width };
    return after === undefined ? undefined : after ? { from, to: -after } : { from };
  };
  return [
    place(0, items.length),
    ...groups.map((group, i) => {
      const index = elements.indexOf(group);
      if (index >= 0 && lengthsOf(items[index]!)[0] > 0) nonempty?.add(i + 1);
      return index < 0 ? undefined : place(index, 1);
    }),
  ];
}

/**
 * The first top-level alternative of a pattern, and the others. The first starts with `^`, so if it matches, its match
 * is the first one of the pattern. Otherwise the match is that of the others.
 */
export function startAlternative(literal: string): [first: string, others: string] | undefined {
  const { branches, multiline } = parsed(literal);
  if (multiline || branches.length < 2 || !branches[0]!.start) return;
  const at = literal.lastIndexOf('/');
  const { end } = new RegExpParser().parsePattern(literal.slice(1, at)).alternatives[0]!;
  const others = literal.slice(end + 2, at);
  // An empty pattern is a comment.
  return [literal.slice(0, end + 1) + literal.slice(at), '/' + (others || '(?:)') + literal.slice(at)];
}

/**
 * The parts of a pattern such as `/^\s+|\s+$/` with an alternative at the start and one at the end, neither of which
 * matches an empty string. A global search finds the match at the start, and then that at the end of the rest. If the
 * alternative for the end is the first one, it wins where it matches the whole input, as `whole` tells.
 */
export function endAlternatives(literal: string): { first: string; last: string; whole?: string } | undefined {
  const { branches, multiline } = parsed(literal);
  const at = branches.findIndex(({ start }) => start);
  const [first, last] = [branches[at], branches[1 - at]];
  if (multiline || branches.length !== 2 || !first || !last || first.end || last.start || !last.end) return;
  if (![first, last].every(({ items }) => lengthsOf({ kind: 'seq', items })[0])) return;
  const flags = literal.lastIndexOf('/');
  const parts = new RegExpParser().parsePattern(literal.slice(1, flags)).alternatives;
  const pattern = (text: string) => '/' + text + literal.slice(flags);
  const end = parts[1 - at]!.raw;
  return { first: pattern(parts[at]!.raw), last: pattern(end), ...(at && { whole: pattern('^' + end) }) };
}

/** A single capture between two one-unit delimiters, with no delimiter in the capture.
 * If the entire input has this form, there is exactly one match, and the capture is the interior.
 */
export function capturePattern(literal: string): Regex | undefined {
  const { branches, delimitedCapture } = parsed(literal);
  if (!delimitedCapture || branches.length !== 1) return;
  const { items } = branches[0]!;
  const [left, group, right] = items;
  if (left?.kind !== 'units' || right?.kind !== 'units' || group?.kind !== 'seq' || group.items.length !== 1) return;
  const [item] = group.items;
  const unit = item?.kind === 'repeat' ? item.body : item;
  if (unit?.kind !== 'units' || !unit.units.isDisjointWith(left.units) || !unit.units.isDisjointWith(right.units))
    return;
  return { kind: 'seq', items };
}

/** From `min` to `max` code units of one set. */
export type Run = { units: CharSet; min: number; max: number };
/**
 * A pattern whose match is the same for every engine that follows the standard: it starts as far to the left as it can,
 * and each quantifier takes as much as it can.
 */
export type Match = {
  start: boolean;
  end: boolean;
  /** All of the pattern. */
  runs: Run[];
  /** The pattern can match at most one prefix, so no greedy choices are needed. */
  uniquePrefix?: boolean;
  /** Units before the pivot. None of them can start the pivot. */
  lead?: Run;
  /** One set for each unit of the part that every match has. */
  pivot: CharSet[];
  /** What can follow the pivot. */
  tail: Run[];
};

/** A part of a pattern without the groups around it, which do not change what matches. */
function flat(item: Regex): Regex[] {
  if (item.kind === 'seq') return item.items.flatMap(flat);
  if (item.kind === 'repeat') {
    const [body, ...others] = flat(item.body);
    return [body?.kind === 'units' && !others.length ? { ...item, body } : item];
  }
  if (item.kind !== 'alt') return [item];
  const sets = item.items.flatMap((branch) => {
    const [part, ...others] = flat(branch);
    return part?.kind === 'units' && !others.length ? [part.units] : [];
  });
  return [sets.length < item.items.length ? item : { kind: 'units', units: CharSet.empty(0xffff).union(...sets) }];
}

const maxPivot = 20;
const meet = (a: CharSet, b: CharSet) => !a.isDisjointWith(b);

/** Parse a pattern whose match can be told exactly, or throw an Error that says why it cannot. */
export function parseMatch(literal: string): Match {
  const pattern = parsed(literal);
  return (pattern.match ??= extract(literal, pattern));
}

function extract(literal: string, { branches, lazy, multiline, membershipOnly }: Pattern): Match {
  const refuse = (what: string) => unsupported(literal, what);
  if (membershipOnly) refuse(membershipOnly);
  if (multiline) refuse('the m flag');
  if (lazy) refuse('a lazy quantifier');
  if (branches.length !== 1) refuse('alternatives');
  const { start, end, items } = branches[0]!;
  const runs = items.flatMap(flat).map((item): Run => {
    if (item.kind === 'units') return { units: item.units, min: 1, max: 1 };
    if (item.kind === 'repeat' && item.body.kind === 'units') return { ...item, units: item.body.units };
    return refuse('a group');
  });
  const whole = { start, end, runs, pivot: [], tail: [] };
  if (end) {
    const [first, ...rest] = runs;
    // The match ends at the end of the string, so it is the longest end of the string that the pattern matches.
    const one = !rest.length;
    const fixed = runs.every(({ min, max }) => min === max);
    // No later unit can start another match.
    const once = first?.min === 1 && first.max === 1 && !rest.some(({ units: later }) => meet(first.units, later));
    // Only the last run of the first set can start one, and `firstMatch` takes all of it.
    const run = !!first?.min && first.max === Infinity && !rest.some(({ units: later }) => meet(first.units, later));
    if (!start && !one && !fixed && !once && !run) refuse('a match at the end that can start in several places');
    return whole;
  }
  if (start) {
    // With one variable-length run, a mandatory delimiter outside its set
    // fixes its end. Everything before and after it has a fixed length.
    const variable = runs.findIndex(({ min, max }) => min !== max);
    const delimiter = runs.at(variable + 1);
    if (
      variable >= 0 &&
      delimiter?.min &&
      !meet(runs[variable]!.units, delimiter.units) &&
      runs.slice(variable + 1).every(({ min, max }) => min === max)
    )
      return { ...whole, uniquePrefix: true };
  }
  const at = runs.findIndex(({ min }) => min > 0);
  if (at < 0) {
    if (!start) refuse('a pattern that can match an empty string');
    return { ...whole, tail: runs };
  }
  if (at > 1) refuse('several optional parts before the part that every match has');
  const pivot: CharSet[] = [];
  const tail: Run[] = [];
  for (const { units: set, min, max } of runs.slice(at)) {
    if (tail.length && min) refuse('a part of fixed length after one that can repeat');
    for (let k = 0; k < min; k++) pivot.push(set);
    if (max > min) tail.push({ units: set, min: 0, max: max - min });
  }
  if (pivot.length > maxPivot) refuse(`a match of more than ${maxPivot} characters`);
  const lead = at ? runs[0] : undefined;
  if (lead && meet(lead.units, pivot[0]!)) refuse('an optional part that can take the character after it');
  return { ...whole, ...(lead && { lead }), pivot, tail };
}

/** The same, or undefined if the match cannot be told exactly. */
export function exactMatch(literal: string): Match | undefined {
  try {
    return parseMatch(literal);
  } catch {
    return undefined;
  }
}

/** Every match consumes exactly one occurrence of this delimiter. The optional lead is already
 * disjoint from the pivot by construction. Optional suffixes must leave the next delimiter alone. */
export function countDelimiter({ start, end, pivot, tail }: Match): string | undefined {
  const unit = pivot[0]!;
  if (start || end || pivot.length !== 1 || unit.size !== 1 || tail.some((run) => meet(unit, run.units))) return;
  return String.fromCharCode(unit.ranges[0]!.min);
}

/** Count matches of one repeated character set in a literal, without executing a user pattern. */
export function literalParts(text: string, { runs, start, end }: Match): number | undefined {
  const run = runs[0]!;
  if (start || end || runs.length !== 1 || run.min !== 1) return;
  let parts = 1;
  for (let i = 0; i < text.length; i++) {
    if (!run.units.has(text.charCodeAt(i))) continue;
    parts++;
    const limit = Math.min(text.length, i + run.max);
    while (i + 1 < limit && run.units.has(text.charCodeAt(i + 1))) i++;
  }
  return parts;
}

/** The text of a pattern that matches only one string. */
export function fixedText({ start, end, runs }: Match): string | undefined {
  const codes = runs.map(({ units: set, min, max }) => {
    return min === 1 && max === 1 && set.size === 1 ? set.ranges[0]!.min : -1;
  });
  return start || end || !codes.length || codes.includes(-1) ? undefined : String.fromCharCode(...codes);
}

/** The text that `$` patterns in `text` give for a match that is always `match`, unless a part of it is not known. */
export function fixedReplacement(match: string, text: string, literal?: string): string | undefined {
  const { elements, groups } = literal === undefined ? { elements: [], groups: 0 } : matchElements(literal);
  const texts = templateParts(text, groups)?.map((part) => {
    if (typeof part === 'string') return part;
    if (part === 0) return match;
    const at = elements.findIndex(({ group }) => group === part);
    const from = elements.slice(0, at).reduce((sum, { min }) => sum + min, 0);
    return at < 0 ? undefined : match.slice(from, from + elements[at]!.min);
  });
  return texts?.includes(undefined) ? undefined : texts?.join('');
}

/** Whether each unit that can be in a match starts one, so that nothing in a set of units is left between matches. */
export const coversSet = ({ start, end, lead, pivot, tail }: Match): boolean =>
  !start && !end && !lead && pivot.length === 1 && tail.every((run) => run.units.isSubsetOf(pivot[0]!));

/** The strings that some runs match, one after the other. */
export const runsRegex = (runs: Run[]): Regex => ({
  kind: 'seq',
  items: runs.map(({ units: set, min, max }) => ({ kind: 'repeat', body: { kind: 'units', units: set }, min, max })),
});
/** The strings that have no unit of a set. */
export const without = (set: CharSet): Regex => ({
  kind: 'repeat',
  body: { kind: 'units', units: set.negate() },
  min: 0,
  max: Infinity,
});

/** The language of strings for which `regex.test(s)` is true. */
export function regexTerm(ctx: Context, regex: Regex): Re {
  const sort = ctx.Re.sort(ctx.String.sort());
  switch (regex.kind) {
    case 'units': {
      const ranges: Re[] = [];
      for (const { min: lo, max: hi } of regex.units.ranges) {
        const unit = (c: number) => stringLiteral(ctx, String.fromCharCode(c));
        ranges.push(lo === 0 && hi === 0xffff ? ctx.AllChar(sort) : ctx.Range(unit(lo), unit(hi)));
      }
      return ranges.length === 0 ? ctx.Empty(sort) : ranges.length === 1 ? ranges[0]! : ctx.Union(...ranges);
    }
    case 'seq': {
      const items = regex.items.map((item) => regexTerm(ctx, item));
      return items.length === 0 ? ctx.Re.toRe('') : items.length === 1 ? items[0]! : ctx.ReConcat(...items);
    }
    case 'alt':
      return ctx.Union(...regex.items.map((item) => regexTerm(ctx, item)));
    case 'both':
      return ctx.Intersect(...regex.items.map((item) => regexTerm(ctx, item)));
    case 'not':
      return ctx.Complement(regexTerm(ctx, regex.items[0]!));
    case 'repeat': {
      const body = regexTerm(ctx, regex.body);
      const { min, max } = regex;
      // Z3's Loop reads an upper bound of 0 as unbounded.
      if (max === 0) return ctx.Re.toRe('');
      if (max !== Infinity) return ctx.Loop(body, min, max);
      return min === 0 ? ctx.Star(body) : ctx.ReConcat(ctx.Loop(body, min, min), ctx.Star(body));
    }
  }
}
