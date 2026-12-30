import { RegExpParser, visitRegExpAST, type AST } from '@eslint-community/regexpp';
import { CharSet, JS } from 'refa';
import type { Context, Re } from 'z3-solver';
import { stringLiteral } from './terms.js';

// Without u or v patterns consume UTF-16 code units, the alphabet of our Z3 strings.
export type Regex =
  | { kind: 'units'; units: CharSet }
  | { kind: 'seq' | 'alt'; items: Regex[] }
  | { kind: 'repeat'; body: Regex; min: number; max: number };

const MAX_COUNT = 1000;
const lineTerminators: Regex = { kind: 'units', units: CharSet.fromCharacters(0xffff, [10, 13, 0x2028, 0x2029]) };
export const anyUnit: Regex = { kind: 'units', units: CharSet.all(0xffff) };
export const anything: Regex = { kind: 'repeat', body: anyUnit, min: 0, max: Infinity };
const nothing: Regex = { kind: 'seq', items: [] };
const lineStart: Regex = { kind: 'alt', items: [nothing, { kind: 'seq', items: [anything, lineTerminators] }] };
const lineEnd: Regex = { kind: 'alt', items: [nothing, { kind: 'seq', items: [lineTerminators, anything] }] };

const alternatives = (items: Regex[]): Regex => (items.length === 1 ? items[0]! : { kind: 'alt', items });
type Branch = { start: boolean; end: boolean; items: Regex[] };
interface Pattern {
  branches: Branch[];
  multiline: boolean;
  delimitedCapture: boolean;
  lazy: boolean;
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

  function atom(node: AST.Element): Regex {
    switch (node.type) {
      case 'Assertion':
        if (node.kind === 'word') return refuse('word boundaries');
        if (node.kind === 'start' || node.kind === 'end')
          return refuse('anchors are only supported at the start or end of a top-level alternative');
        return refuse('lookaround, named groups and modifiers');
      case 'Backreference':
        return refuse('backreferences');
      case 'CapturingGroup':
      case 'Group':
        if (node.type === 'Group' ? node.modifiers : node.name) return refuse('lookaround, named groups and modifiers');
        return alternatives(node.alternatives.map(({ elements }) => ({ kind: 'seq', items: elements.map(atom) })));
      case 'Quantifier': {
        const body = atom(node.element);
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
  const branches = pattern.alternatives.map(({ elements }) => {
    const start = elements[0]?.raw === '^';
    const end = elements.at(-1)?.raw === '$';
    return { start, end, items: elements.slice(start ? 1 : 0, end ? -1 : undefined).map(atom) };
  });
  const parts = pattern.alternatives[0]!.elements;
  const delimitedCapture = parts.length === 3 && parts[1]?.type === 'CapturingGroup';
  return { branches, multiline: flags.includes('m'), lazy, delimitedCapture };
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

/** For replacement without capture references, (a|b) consumes exactly the same unit as [ab].
 * Keep split on the original pattern because its output includes captures. */
export function replacementPattern(literal: string): string {
  if (!literal.includes('(')) return literal;
  // Validate the original escapes, flags and group forms first.
  parsed(literal);
  const source = literal.slice(1, literal.lastIndexOf('/'));
  const pattern = new RegExpParser().parsePattern(source);
  let result = literal;
  for (const part of pattern.alternatives.flatMap((branch) => branch.elements).toReversed()) {
    if ((part.type !== 'CapturingGroup' && part.type !== 'Group') || part.alternatives.length < 2) continue;
    const units: string[] = [];
    for (const { elements } of part.alternatives) {
      if (elements.length !== 1 || elements[0]?.type !== 'Character') return literal;
      units.push('\\u' + elements[0].value.toString(16).padStart(4, '0'));
    }
    result = result.slice(0, part.start + 1) + '[' + units.join('') + ']' + result.slice(part.end + 1);
  }
  return result;
}

/** How many units each string of a pattern has, or undefined if it depends on the string. */
function widthOf(regex: Regex): number | undefined {
  if (regex.kind === 'units') return 1;
  if (regex.kind === 'repeat') {
    const width = regex.min === regex.max ? widthOf(regex.body) : undefined;
    return width === undefined ? undefined : width * regex.min;
  }
  const widths = regex.items.map(widthOf);
  if (regex.kind === 'alt') return widths.every((width) => width === widths[0]) ? widths[0] : undefined;
  return widths.reduce((sum, width) => (sum === undefined || width === undefined ? undefined : sum + width), 0);
}

/** The arguments of a `slice` of the input. */
export type Place = { from: number; to?: number };
/**
 * Where a match and its groups are, if each match that the pattern allows has them there, or undefined. The match has
 * the index 0. The place of a group follows from what has a fixed width between it and `^` or `$`. A group inside
 * another element has no place, because it may not take part in the match.
 */
export function groupPlaces(literal: string): (Place | undefined)[] | undefined {
  const { branches, multiline } = parsed(literal);
  const [branch, ...others] = branches;
  if (multiline || !branch || others.length) return;
  const { start, end, items } = branch;
  const groups: AST.CapturingGroup[] = [];
  const pattern = new RegExpParser().parsePattern(literal.slice(1, literal.lastIndexOf('/')));
  visitRegExpAST(pattern, { onCapturingGroupEnter: (group) => void groups.push(group) });
  const elements = pattern.alternatives[0]!.elements.slice(start ? 1 : 0);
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
    ...groups.map((group) => {
      const index = elements.indexOf(group);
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

const maxPivot = 20;
const meet = (a: CharSet, b: CharSet) => !a.isDisjointWith(b);

/** Parse a pattern whose match can be told exactly, or throw an Error that says why it cannot. */
export function parseMatch(literal: string): Match {
  const pattern = parsed(literal);
  return (pattern.match ??= extract(literal, pattern));
}

function extract(literal: string, { branches, lazy, multiline }: Pattern): Match {
  const refuse = (what: string) => unsupported(literal, what);
  if (multiline) refuse('the m flag');
  if (lazy) refuse('a lazy quantifier');
  if (branches.length !== 1) refuse('alternatives');
  const { start, end, items } = branches[0]!;
  const runs = items.map((item): Run => {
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
    if (!start && !one && !fixed && !once) refuse('a match at the end that can start in several places');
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
