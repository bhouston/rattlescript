import { RegExpParser, visitRegExpAST, type AST } from '@eslint-community/regexpp';
import { CharSet, JS } from 'refa';
import type { Context, Re } from 'z3-solver';
import { stringLiteral } from './terms.js';

// Patterns consume UTF-16 code units, the alphabet of our Z3 strings. With the u flag, `encode` writes a code point as units.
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
/** The most ranges of a set with a Unicode property that stay exact. The solver needs too long for more of them. */
const MAX_RANGES = 16;
const lineTerminators = { kind: 'units', units: CharSet.fromCharacters(0xffff, [10, 13, 0x2028, 0x2029]) } as const;
export const anyUnit: Regex = { kind: 'units', units: CharSet.all(0xffff) };
export const anything = { kind: 'repeat', body: anyUnit, min: 0, max: Infinity } as const;
const nothing: Regex = { kind: 'seq', items: [] };
const highs = CharSet.empty(0xffff).union([{ min: 0xd800, max: 0xdbff }]);
const lows = CharSet.empty(0xffff).union([{ min: 0xdc00, max: 0xdfff }]);
const lineStart: Regex = { kind: 'alt', items: [nothing, { kind: 'seq', items: [anything, lineTerminators] }] };
const lineEnd: Regex = { kind: 'alt', items: [nothing, { kind: 'seq', items: [lineTerminators, anything] }] };

/** No string at all. */
const never: Regex = { kind: 'units', units: CharSet.empty(0xffff) };
const alternatives = (items: Regex[]): Regex => (items.length === 1 ? items[0]! : { kind: 'alt', items });
const anyOf = (items: Regex[]): Regex => {
  const some = items.filter((item) => item !== never);
  return some.length ? alternatives(some) : never;
};
const inOrder = (...items: Regex[]): Regex => (items.includes(never) ? never : { kind: 'seq', items });
const oneOf = (units: CharSet): Regex => (units.isEmpty ? never : { kind: 'units', units });
/** The rest of an input that starts with a unit of a set, or that does not. */
const ahead = (units: CharSet, starts = true): Regex =>
  starts
    ? inOrder(oneOf(units), anything)
    : { kind: 'alt', items: [nothing, inOrder(oneOf(units.negate()), anything)] };

/** The set of the last unit before a position, or undefined at the start of the input. */
type Before = CharSet | undefined;
/** The strings that the rest of a pattern matches up to the end of the input. `looks`: they depend on what is before. */
type Rest = { looks: boolean; at: (before?: Before) => Regex };
function restOf(looks: boolean, make: (before: Before) => Regex): Rest {
  const known = new Map<Before, Regex>();
  return {
    looks,
    at(given) {
      const before = looks ? given : undefined;
      const regex = known.get(before) ?? make(before);
      known.set(before, regex);
      return regex;
    },
  };
}

/** The parser with the u flag of a literal, which changes the syntax. */
const parsePattern = (literal: string): AST.Pattern => {
  const end = literal.lastIndexOf('/');
  const unicode = literal.includes('u', end);
  return new RegExpParser().parsePattern(literal.slice(1, end), undefined, undefined, { unicode });
};
type Branch = { start: boolean; end: boolean; items: Regex[] };
interface Pattern {
  branches: Branch[];
  multiline: boolean;
  delimitedCapture: boolean;
  lazy: boolean;
  /** Why only `membership` is known, and not the match. `branches` is then empty. */
  membershipOnly?: string;
  membership?: Regex;
  /** Strings that surely match, if `membership` also has strings that may not match. */
  surely?: Regex;
  match?: Match;
}

/**
 * A set with fewer ranges that has all characters of a large set, or that has only characters of it. Both have the same
 * ones up to U+00FF and the same surrogates.
 */
function near(set: CharSet, within: boolean): CharSet {
  const exact = [
    { min: 0, max: 0xff },
    { min: 0xd800, max: 0xdfff },
  ].flatMap((range) => set.intersect(range).ranges);
  const others = [
    { min: 0x100, max: 0xd7ff },
    { min: 0xe000, max: 0xffff },
    { min: 0x10000, max: 0x10ffff },
  ].flatMap((range) => {
    const { ranges } = set.intersect(range);
    if (!ranges.length) return [];
    if (!within) return [{ min: ranges[0]!.min, max: ranges.at(-1)!.max }];
    return [ranges.reduce((a, b) => (b.max - b.min > a.max - a.min ? b : a))];
  });
  return CharSet.empty(set.maximum).union(exact, others);
}

function unsupported(literal: string, what: string): never {
  throw new Error('Unsupported regular expression ' + literal + ': ' + what);
}

const surrogates = highs.union(lows);
const isWide = (set: CharSet) => set.maximum > 0xffff && !set.isDisjointWith({ min: 0xd800, max: 0xdfff });
const basic = (set: CharSet) =>
  CharSet.empty(0xffff).union(
    set.ranges.filter(({ min }) => min <= 0xffff).map(({ min, max }) => ({ min, max: Math.min(max, 0xffff) })),
  );

/** The surrogate pairs of the code points of a set. */
function pairs(set: CharSet): Regex {
  let full = CharSet.empty(0xffff);
  const partial = new Map<number, CharSet>();
  for (const { min, max } of set.ranges)
    // One high surrogate for each block of 1024 code points.
    for (let from = Math.max(min, 0x10000); from <= max; from = (from | 0x3ff) + 1) {
      const high = 0xd7c0 + (from >> 10);
      const low = { min: 0xdc00 + (from & 0x3ff), max: 0xdc00 + (Math.min(max, from | 0x3ff) & 0x3ff) };
      if (low.min === 0xdc00 && low.max === 0xdfff) full = full.union([{ min: high, max: high }]);
      else partial.set(high, (partial.get(high) ?? CharSet.empty(0xffff)).union([low]));
    }
  return anyOf([
    inOrder(oneOf(full), oneOf(lows)),
    ...Array.from(partial, ([high, low]) => inOrder(oneOf(CharSet.fromCharacters(0xffff, [high])), oneOf(low))),
  ]);
}

/** One character of a set. With the u flag it is a code point, and the set has no surrogate. */
const encode = (set: CharSet): Regex =>
  set.maximum > 0xffff ? anyOf([oneOf(basic(set)), pairs(set)]) : { kind: 'units', units: set };

/**
 * From `min` to `max` code points of a set with surrogates. A surrogate is one only without its other half, so a string
 * with a pair outside the set does not match, and the fewest parts of a string are its code points.
 */
function codePoints(set: CharSet, min: number, max: number): Regex {
  const one = anyOf([oneOf(basic(set)), pairs(set)]);
  const items: Regex[] = [{ kind: 'repeat', body: one, min: Math.min(min, 1), max }];
  const others = pairs(set.negate());
  if (others !== never) items.push({ kind: 'not', items: [inOrder(anything, others, anything)] });
  if (min > 1) items.push({ kind: 'not', items: [{ kind: 'repeat', body: one, min: 0, max: min - 1 }] });
  return items.length === 1 ? items[0]! : { kind: 'both', items };
}

/** The code points of a class with a property such as `\p{L}`, by the Unicode tables of this Node.js. */
const properties = new Map<string, CharSet>();
function propertySet(raw: string, flags: string): CharSet {
  const key = flags + raw;
  let set = properties.get(key);
  if (!set) {
    const regex = new RegExp(`^${raw}$`, flags);
    const ranges: { min: number; max: number }[] = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      if (!regex.test(String.fromCodePoint(code))) continue;
      if (ranges.at(-1)?.max === code - 1) ranges.at(-1)!.max = code;
      else ranges.push({ min: code, max: code });
    }
    set = CharSet.empty(0x10ffff).union(ranges);
    if (properties.size === 64) properties.clear();
    properties.set(key, set);
  }
  return set;
}

// Lower only our supported subset. The parser accepts Annex B syntax, including identity and octal
// escapes and character classes with a class escape at a range boundary. Check their original spelling.
// `within` is about large sets: whether to find only strings that surely match.
function lower(literal: string, within = false): Pattern {
  const refuse = (what: string) => unsupported(literal, what);
  const delimiter = literal.lastIndexOf('/');
  const source = literal.slice(1, delimiter);
  const flags = literal.slice(delimiter + 1);
  for (const flag of flags)
    if (!'imsu'.includes(flag)) refuse('the ' + flag + ' flag' + ('gy'.includes(flag) ? ' makes test() stateful' : ''));
  if (new Set(flags).size !== flags.length) refuse('duplicate flags');
  const multiline = flags.includes('m');
  const dotAll = flags.includes('s');
  const ignoreCase = flags.includes('i');
  const unicode = flags.includes('u');
  let lazy = false;

  function check({ raw, start }: AST.Character, inClass: boolean) {
    // The syntax with the u flag has none of these forms.
    if (unicode || !raw.startsWith('\\')) return;
    if (raw === '\\0' && /\d/.test(source.charAt(start + 2))) refuse('the escape \\0');
    if (/^\\(?:[tnvfr0^$\\.*+?()[\]{}|/-]|x[\da-fA-F]{2}|u[\da-fA-F]{4})$/.test(raw) || (inClass && raw === '\\b'))
      return;
    const c = source[start + 1];
    if (c && /[1-9]/.test(c)) refuse('backreferences');
    refuse('the escape ' + source.slice(start, start + (c === 'u' ? 6 : c === 'x' ? 4 : 2)));
  }

  const sets = new Map<AST.Element, CharSet>();
  let large = false;
  /** The characters of a class, an escape or a single character: code points with the u flag, and code units without it. */
  function setOf(node: AST.Character | AST.CharacterSet | AST.CharacterClass): CharSet {
    const known = sets.get(node);
    if (known) return known;
    if (node.type === 'CharacterClass') {
      if (node.unicodeSets) return refuse('Unicode sets');
      node.elements.forEach((part, i, list) => {
        if (part.type === 'CharacterClassRange') {
          check(part.min, true);
          check(part.max, true);
        } else if (part.type === 'Character') {
          check(part, true);
          if (
            !unicode &&
            part.raw === '-' &&
            list[i - 1] &&
            list[i - 1]!.type !== 'CharacterClassRange' &&
            list[i + 1] &&
            (list[i - 1]!.type === 'CharacterSet' || list[i + 1]!.type === 'CharacterSet')
          )
            refuse('a range with a class escape');
        }
      });
    } else if (node.type === 'Character') check(node, false);
    const property =
      node.type === 'CharacterClass'
        ? node.elements.some((part) => part.type === 'CharacterSet' && part.kind === 'property')
        : node.type === 'CharacterSet' && node.kind === 'property';
    let set = property
      ? propertySet(node.raw, ignoreCase ? 'iu' : 'u')
      : JS.parseCharSet(node as AST.Character, { dotAll, ignoreCase, unicode });
    if (property && set.ranges.length > MAX_RANGES) {
      if (negated(node)) refuse('a large Unicode property in a negative lookahead or lookbehind');
      large = true;
      set = near(set, within);
    }
    sets.set(node, set);
    return set;
  }
  const wide = contains((node) => unicode && setNode(node) && isWide(setOf(node)));

  /** The code units that each group with a backreference has consumed. */
  type Texts = ReadonlyMap<AST.CapturingGroup, number[]>;
  const plainGroup = (node: AST.Group | AST.CapturingGroup) => {
    if (node.type === 'Group' && node.modifiers) refuse('modifiers');
  };
  /** One unit of the text of a group again. */
  function again(code: number): Regex {
    if (!unicode || !surrogates.has(code)) return encode(JS.createCharSet([code], { ignoreCase, unicode }));
    if (ignoreCase) refuse('a backreference to a surrogate pair with the i flag');
    return oneOf(CharSet.fromCharacters(0xffff, [code]));
  }

  /** An element without an assertion. Only the texts of earlier groups can change what it matches. */
  function atom(node: AST.Element, texts: Texts = new Map()): Regex {
    switch (node.type) {
      case 'Assertion':
        return refuse('an assertion here');
      case 'Backreference': {
        const codes = node.ambiguous ? undefined : texts.get(node.resolved);
        if (!codes) return refuse('a backreference to a group that is not always matched before it');
        return { kind: 'seq', items: codes.map(again) };
      }
      case 'CapturingGroup':
      case 'Group':
        plainGroup(node);
        return alternatives(
          node.alternatives.map(({ elements }) =>
            elements.some(refersBack)
              ? sequence(elements, end, texts).at()
              : { kind: 'seq', items: elements.map((element) => atom(element, texts)) },
          ),
        );
      case 'Quantifier': {
        const body = atom(node.element, texts);
        if (!node.greedy) lazy = true;
        return { kind: 'repeat', body, ...countOf(node) };
      }
      case 'ExpressionCharacterClass':
        return refuse('Unicode sets');
      default: {
        const set = setOf(node);
        return isWide(set) ? refuse(wideInside) : encode(set);
      }
    }
  }
  function countOf({ min, max }: AST.Quantifier) {
    if (min > MAX_COUNT || (max !== Infinity && max > MAX_COUNT)) refuse('repetition counts above ' + MAX_COUNT);
    return { min, max };
  }

  const words =
    unicode && ignoreCase ? JS.createCharSet([{ kind: 'word', negate: false }], { ignoreCase, unicode }) : undefined;
  const word = words ? basic(words) : JS.createCharSet([{ kind: 'word', negate: false }], {});
  /** What the last unit before a lookbehind has to be, and whether it holds at the start, if that decides it. */
  function lastUnit({ alternatives: all }: AST.LookbehindAssertion): { units: CharSet; start: boolean } | undefined {
    let units = CharSet.empty(0xffff);
    let start = false;
    for (const { elements } of all) {
      const [node, ...others] = elements;
      if (!node || others.length) return;
      if (node.type === 'Assertion' && node.kind === 'start') {
        start = true;
        if (multiline) units = units.union(lineTerminators.units);
      } else if (setNode(node)) {
        const set = setOf(node);
        // The last unit of a pair stands for its code point only if the set has all of them, or none.
        const [some, every] = [
          set.maximum > 0xffff && !set.isDisjointWith({ min: 0x10000, max: 0x10ffff }),
          set.maximum > 0xffff && set.isSupersetOf({ min: 0x10000, max: 0x10ffff }),
        ];
        if ((some || isWide(set)) && !(every && set.isSupersetOf({ min: 0xd800, max: 0xdfff }))) return;
        units = units.union(basic(set));
      } else return;
    }
    return { units, start };
  }
  /** The sets that the last unit before a position can be in, one of which decides each assertion about it. */
  let classes: CharSet[] = [CharSet.all(0xffff)];
  const tell = (set: CharSet) => {
    classes = classes.flatMap((one) => [one.intersect(set), one.without(set)]).filter((one) => !one.isEmpty);
  };

  const end = restOf(false, () => nothing);
  /** Anything after the match. With the u flag, a match does not end inside a surrogate pair. */
  const padding = restOf(unicode, (before) => (before?.isSubsetOf(highs) ? ahead(lows, false) : anything));
  /** A part without assertions, and then the rest. Its last unit matters only if the rest looks at what is before it. */
  function joined(item: Regex, rest: Rest): Rest {
    if (!rest.looks) return restOf(false, () => inOrder(item, rest.at()));
    const empty = nullable(item);
    let some: Regex[] | undefined;
    return restOf(empty, (before) => {
      some ??= classes.map((last) => inOrder(endingIn(item, last), rest.at(last)));
      return anyOf([...some, ...(empty ? [rest.at(before)] : [])]);
    });
  }

  let visits = 0;
  /**
   * The strings that `elements` and then `rest` match up to the end of the input, so that an assertion can restrict all
   * that follows it.
   */
  function sequence(elements: AST.Element[], rest: Rest, texts: Texts, from = 0): Rest {
    if (++visits > MAX_VISITS) refuse('too many combinations of its parts');
    const node = elements[from];
    if (!node) return rest;
    const next = (known = texts) => sequence(elements, rest, known, from + 1);
    if (node.type === 'Assertion') return assertion(node, next(), texts);
    if (!asserts(node) && !wide(node)) {
      const item = atom(node, texts);
      if (node.type !== 'CapturingGroup' || !node.references.length) return joined(item, next());
      const found = textsOf(item) ?? refuse(`a backreference to a group that can match more than ${MAX_TEXTS} texts`);
      return either(
        found.map((codes) => {
          const units = codes.map((code): Regex => oneOf(CharSet.fromCharacters(0xffff, [code])));
          return joined({ kind: 'seq', items: units }, next(new Map(texts).set(node, codes)));
        }),
      );
    }
    if (node.type === 'Quantifier') {
      const { min, max } = countOf(node);
      if (setNode(node.element)) return span(setOf(node.element), min, max, next());
      if (max !== 1) return refuse(asserts(node) ? 'an assertion in a repeated group' : wideInside);
      const others = next();
      const taken = sequence([node.element], others, texts);
      return min ? taken : either([taken, others]);
    }
    if (setNode(node)) return span(setOf(node), 1, 1, next());
    if (node.type !== 'CapturingGroup' && node.type !== 'Group') return refuse('an assertion here');
    plainGroup(node);
    const others = next();
    return either(node.alternatives.map((branch) => sequence(branch.elements, others, texts)));
  }
  const either = (all: Rest[]): Rest =>
    restOf(
      all.some(({ looks }) => looks),
      (before) => anyOf(all.map(({ at }) => at(before))),
    );
  /** Code points of a set with surrogates. After a high surrogate, a low one is no code point of its own. */
  function span(set: CharSet, min: number, max: number, rest: Rest): Rest {
    const item = codePoints(set, min, max);
    const plain = joined(item, rest);
    const inside = joined({ kind: 'both', items: [item, ahead(lows, false)] }, rest);
    return restOf(true, (before) => (before?.isSubsetOf(highs) ? inside : plain).at(before));
  }

  function assertion(node: AST.Assertion, rest: Rest, texts: Texts): Rest {
    if (node.kind === 'lookahead') {
      const found = either(node.alternatives.map((branch) => sequence(branch.elements, padding, texts)));
      return restOf(found.looks || rest.looks, (before) => {
        const [first, all] = [found.at(before), rest.at(before)];
        if (first === never) return node.negate ? all : never;
        return all === never ? never : both(node.negate ? { kind: 'not', items: [first] } : first, all);
      });
    }
    if (node.kind === 'end')
      return restOf(rest.looks, (before) => {
        const all = rest.at(before);
        return multiline ? both(lineEnd, all) : nullable(all) ? nothing : never;
      });
    if (node.kind === 'word')
      return restOf(true, (before) => {
        const inWord = !!before?.isSubsetOf(word);
        const all = rest.at(before);
        return all === never ? never : both(ahead(word, inWord === node.negate), all);
      });
    let holds = (before: Before) => !before || (multiline && before.isSubsetOf(lineTerminators.units));
    if (node.kind === 'lookbehind') {
      const last = lastUnit(node);
      if (!last) return refuse('a lookbehind of more than one character after another part');
      holds = (before) => (before ? before.isSubsetOf(last.units) : last.start) !== node.negate;
    }
    return restOf(true, (before) => (holds(before) ? rest.at(before) : never));
  }

  /** The strings before a position where a lookbehind holds. */
  function textsBefore(node: AST.LookbehindAssertion): Regex {
    const all = alternatives(
      node.alternatives.map(({ elements }) => {
        const start = elements[0]?.raw === '^';
        const first = start ? (multiline ? lineStart : nothing) : anything;
        return { kind: 'seq', items: [first, ...elements.slice(start ? 1 : 0).map((element) => atom(element))] };
      }),
    );
    return node.negate ? { kind: 'not', items: [all] } : all;
  }

  /** The inputs in which an alternative of the pattern matches somewhere. */
  function search({ elements }: AST.Alternative): Regex {
    // Between the halves of a surrogate pair, V8 finds some empty matches that the standard does not allow.
    if (unicode && elements[0]?.raw !== '^' && elements.every(canBeEmpty) && elements.some(looksAround))
      refuse('an assertion in a pattern that can match an empty string, with the u flag');
    // An assertion in front of everything else is about the input before the match.
    const leading = elements.slice(0, elements.findIndex((node) => node.type !== 'Assertion') >>> 0);
    const behind = leading.filter(
      (node) => node.type === 'Assertion' && node.kind === 'lookbehind' && !lastUnit(node),
    ) as AST.LookbehindAssertion[];
    const rest = sequence(
      elements.filter((node) => !behind.includes(node as AST.LookbehindAssertion)),
      padding,
      new Map(),
    );
    const from = (before: Regex, after: Regex) =>
      inOrder(
        behind.reduce((all, node) => both(textsBefore(node), all), before),
        after,
      );
    if (!rest.looks) return from(anything, rest.at());
    return anyOf([
      from(nothing, rest.at()),
      ...classes.map((last) => from(inOrder(anything, oneOf(last)), rest.at(last))),
    ]);
  }

  let pattern: AST.Pattern;
  try {
    pattern = parsePattern(literal);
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
    const last = elements.at(-1)?.raw === '$';
    return { start, end: last, elements: elements.slice(start ? 1 : 0, last ? -1 : undefined) };
  });
  /** Only the matching strings are known, and with a large set only some that match and some that do not. */
  const onlyMembership = (what: string, membership: Regex): Pattern => ({
    branches: [],
    multiline,
    lazy,
    delimitedCapture: false,
    membershipOnly: what,
    membership,
    ...(large && !within && { surely: lower(literal, true).membership }),
  });
  const parted = edges.some(({ elements }) => elements.some((element) => asserts(element) || refersBack(element)));
  if (parted || edges.some(({ elements }) => elements.some(wide))) {
    if (unicode) tell(highs);
    visitRegExpAST(pattern, {
      onAssertionEnter(node) {
        if (node.kind === 'word') tell(word);
        if (node.kind === 'start' && multiline) tell(lineTerminators.units);
        if (node.kind === 'lookbehind') tell(lastUnit(node)?.units ?? CharSet.empty(0xffff));
      },
    });
    return onlyMembership(
      parted
        ? 'backreferences, lookahead, lookbehind, word boundaries and anchors inside the pattern'
        : 'a set such as . or [^a] with the u flag',
      alternatives(pattern.alternatives.map(search)),
    );
  }
  const branches = edges.map(({ start, end: last, elements }) => ({
    start,
    end: last,
    items: elements.map((e) => atom(e)),
  }));
  if (large) return onlyMembership('a large Unicode property', padded(branches, multiline));
  const parts = pattern.alternatives[0]!.elements;
  const delimitedCapture = parts.length === 3 && parts[1]?.type === 'CapturingGroup';
  return { branches, multiline, lazy, delimitedCapture };
}

const wideInside = 'a set such as . or [^a] in a repeated group or a lookbehind with the u flag';
const negated = (node: AST.Node | null): boolean =>
  !!node && ((node.type === 'Assertion' && 'negate' in node && node.negate) || negated(node.parent));
const setNode = (node: AST.Element): node is AST.Character | AST.CharacterSet | AST.CharacterClass =>
  node.type === 'Character' || node.type === 'CharacterSet' || node.type === 'CharacterClass';
const contains = (test: (node: AST.Element) => boolean) =>
  function inside(node: AST.Element): boolean {
    if (node.type === 'Quantifier') return inside(node.element);
    if (node.type === 'CapturingGroup' || node.type === 'Group')
      return node.alternatives.some(({ elements }) => elements.some(inside));
    return test(node);
  };
const asserts = contains((node) => node.type === 'Assertion');
const refersBack = contains((node) => node.type === 'Backreference');
const looksAround = contains((node) => node.type === 'Assertion' && node.kind !== 'start' && node.kind !== 'end');
function canBeEmpty(node: AST.Element): boolean {
  if (node.type === 'Quantifier') return !node.min || canBeEmpty(node.element);
  if (node.type === 'CapturingGroup' || node.type === 'Group')
    return node.alternatives.some(({ elements }) => elements.every(canBeEmpty));
  return node.type === 'Assertion' || node.type === 'Backreference';
}

/** Whether some match of a pattern can be empty. A backreference counts as one that can. */
export const hasEmptyMatch = (literal: string): boolean =>
  parsePattern(literal).alternatives.some(({ elements }) => elements.every(canBeEmpty));

/** Whether a pattern matches the empty string. */
function nullable(regex: Regex): boolean {
  switch (regex.kind) {
    case 'units':
      return false;
    case 'repeat':
      return !regex.min || nullable(regex.body);
    case 'not':
      return !nullable(regex.items[0]!);
    case 'alt':
      return regex.items.some(nullable);
    default:
      return regex.items.every(nullable);
  }
}

/** The strings of a pattern that end in a unit of a set. */
function endingIn(regex: Regex, set: CharSet): Regex {
  switch (regex.kind) {
    case 'units':
      return oneOf(regex.units.intersect(set));
    case 'alt':
      return anyOf(regex.items.map((item) => endingIn(item, set)));
    case 'repeat': {
      const { body, min, max } = regex;
      if (!max) return never;
      return inOrder({ kind: 'repeat', body, min: Math.max(min - 1, 0), max: max - 1 }, endingIn(body, set));
    }
    case 'seq': {
      const last = regex.items.findLastIndex((item) => !nullable(item));
      return anyOf(
        regex.items.flatMap((item, i) => (i < last ? [] : [inOrder(...regex.items.slice(0, i), endingIn(item, set))])),
      );
    }
    default:
      return both(inOrder(anything, oneOf(set)), regex);
  }
}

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
const padded = (branches: Branch[], multiline: boolean): Regex =>
  alternatives(
    branches.map(({ start, end, items }) => ({
      kind: 'seq',
      items: [
        start ? (multiline ? lineStart : nothing) : anything,
        ...items,
        end ? (multiline ? lineEnd : nothing) : anything,
      ],
    })),
  );

/** A mandatory first ASCII character, even when the rest has several variable-length runs. */
export function anchoredCharacter(literal: string): string | undefined {
  const { branches, multiline } = parsed(literal);
  const branch = branches[0];
  if (multiline || branches.length !== 1 || !branch?.start) return;
  const initial = branch.items.flatMap(flat)[0];
  const part = initial?.kind === 'repeat' && initial.min > 0 ? initial.body : initial;
  if (part?.kind !== 'units' || part.units.size !== 1) return;
  const code = part.units.ranges[0]!.min;
  if (code < 128) return String.fromCharCode(code);
}

/** Strings that surely match, and all that may match. Both are the same unless the pattern has a large Unicode property. */
export function matchBounds(literal: string): { surely: Regex; maybe: Regex } {
  const pattern = parsed(literal);
  const maybe = (pattern.membership ??= padded(pattern.branches, pattern.multiline));
  return { surely: pattern.surely ?? maybe, maybe };
}

/** The strings that match, for a pattern without a large Unicode property. */
export function parseRegex(literal: string): Regex {
  const { surely, maybe } = matchBounds(literal);
  return surely === maybe ? maybe : unsupported(literal, 'a large Unicode property here');
}

/** For replacement without capture references, (a|b) and a|b consume exactly the same unit as [ab].
 * Keep split on the original pattern because its output includes captures. */
export function replacementPattern(literal: string): string {
  if (!/[(|]/.test(literal)) return literal;
  // Validate the original escapes, flags and group forms first.
  if (parsed(literal).membershipOnly) return literal;
  const pattern = parsePattern(literal);
  const parts = pattern.alternatives.length > 1 ? [pattern] : pattern.alternatives[0]!.elements;
  let result = literal;
  for (const part of parts.toReversed()) {
    if (part.type !== 'Pattern' && part.type !== 'CapturingGroup' && part.type !== 'Group') continue;
    if (part.alternatives.length < 2) continue;
    const units: string[] = [];
    for (const { elements } of part.alternatives) {
      if (elements.length !== 1 || elements[0]?.type !== 'Character' || elements[0].value > 0xffff) return literal;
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

/** Its matches in a text are what the iterator of the text gives: a pair of surrogates, or any other code unit. */
export const codePoint = '/[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]|[\\s\\S]/';

/** What the text of each match has the form of, and whether only the start of the input can have one. */
export function matchForm(literal: string): { text: Regex; once: boolean } {
  const { branches, multiline } = parsed(literal);
  const text = branches.length ? alternatives(branches.map(({ items }) => ({ kind: 'seq', items }))) : anything;
  return { text, once: !multiline && !!branches.length && branches.every(({ start }) => start) };
}

/** The capturing groups of a pattern, in the order of their numbers, and the elements of its first alternative. */
function groupsOf(literal: string): { groups: AST.CapturingGroup[]; elements: AST.Element[] } {
  const groups: AST.CapturingGroup[] = [];
  const pattern = parsePattern(literal);
  visitRegExpAST(pattern, { onCapturingGroupEnter: (group) => void groups.push(group) });
  return { groups, elements: pattern.alternatives[0]!.elements };
}
export const hasGroups = (literal: string): boolean => groupsOf(literal).groups.length > 0;

/** For each group, a pattern for its whole text, and whether it takes part in every match. */
export function groupPatterns(literal: string): { whole?: string; always: boolean }[] {
  const flags = literal.slice(literal.lastIndexOf('/'));
  const { branches } = parsed(literal);
  const always = (node: AST.Node | null): boolean =>
    !node ||
    (node.type !== 'Assertion' &&
      !('alternatives' in node && node.alternatives.length > 1) &&
      !(node.type === 'Quantifier' && !node.min) &&
      always(node.parent));
  // An assertion can ask for a text around the group, and a backreference for another group.
  return groupsOf(literal).groups.map((group) => ({
    ...(branches.length && { whole: `/^${group.raw}$${flags}` }),
    always: always(group),
  }));
}

/** A pattern for the whole text of a match, or undefined if an assertion can ask for a text around it. */
export function wholeMatch(literal: string): { whole: string; min: number } | undefined {
  if (!parsed(literal).branches.length) return;
  const at = literal.lastIndexOf('/');
  const whole = `/^(?:${literal.slice(1, at)})$${literal.slice(at)}`;
  try {
    parseRegex(whole);
  } catch {
    // An anchor in an alternative is supported in fewer places than one at an end of the pattern.
    return;
  }
  return { whole, min: matchFacts(literal).min };
}

/**
 * The parts of a replacement text such as `<$1>` for a pattern with this number of groups: texts, and the numbers of
 * groups, where 0 is the match. Undefined for a `$` that can stand for something else, such as `$<name>` for a name that
 * is not that of one group.
 */
export function templateParts(text: string, groups: number, names?: Groups['names']): (string | number)[] | undefined {
  // With ten groups, `$10` would not be the first group and a 0.
  if (groups > 9) return;
  const parts: (string | number)[] = [];
  let at = 0;
  const each = /\$(?:([$&])|0?([1-9])|<([^>]*)>)|\$(?![`'<\d])|[^$]+/g;
  for (const { 0: part, 1: sign, 2: number, 3: name, index } of text.matchAll(each)) {
    const [named, ...others] = (name !== undefined && names?.get(name)) || [];
    if (name !== undefined && (!named || others.length)) return;
    const group = Number(number ?? named ?? 0);
    if (index !== at || group > groups) return;
    at += part.length;
    parts.push(group || (sign === '&' ? 0 : (sign ?? part)));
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

/** What is known of a pattern as the separator of `split`. */
export interface Separator {
  /**
   * The strings that a match can be, if `parseMatch` cannot tell the match. A match starts at the first of `units`, and
   * its text is the first of `texts` that the string has there, if these are given.
   */
  loose?: { choices: Regex; texts?: string[] };
  /** Each match has one of these units, and no part has any, which already says that no match is left in a part. */
  units?: CharSet;
  /** Each match ends with one of `units`, so the last part is what follows the last of them. */
  ends: boolean;
}

/** Parse the separator of a split, or throw an Error that says why it is unsupported. */
export function parseSeparator(literal: string): Separator {
  const pattern = parsed(literal);
  if (hasGroups(literal))
    unsupported(literal, 'a capturing group in split, which adds its text to the parts. Use (?:...)');
  const match = exactMatch(literal);
  const { units } = matchFacts(literal);
  if (match && !match.start && !match.end) {
    const ends = match.pivot.length === 1 && match.tail.every((run) => run.units.isSubsetOf(units));
    return { ...(match.pivot.length === 1 && { units }), ends };
  }
  if (pattern.membershipOnly) unsupported(literal, pattern.membershipOnly);
  const { branches } = pattern;
  if (branches.some(({ start, end }) => start || end)) unsupported(literal, 'the anchors ^ and $ in split');
  const items = branches.map((branch): Regex => ({ kind: 'seq', items: branch.items }));
  const choices: Regex = { kind: 'alt', items };
  if (!lengthsOf(choices)[0]) unsupported(literal, 'a pattern that can match an empty string');
  // Texts that start and end with a unit that is a match by itself. If none of the texts of an alternative starts another
  // one, the place where a match starts and the alternative tell its text.
  const texts = items.map(textsOf);
  const known = (codes: number[]) => units.has(codes[0]!) && units.has(codes.at(-1)!);
  const starts = (a: number[], b: number[]) => a !== b && a.length <= b.length && a.every((code, i) => b[i] === code);
  const ordered = texts.every((all) =>
    all?.every((a) => known(a) && !all.some((b) => starts(a, b) && a.length < b.length)),
  );
  if (!ordered) return { loose: { choices }, ends: false };
  return {
    loose: { choices, texts: texts.flatMap((all) => all!.map((codes) => String.fromCharCode(...codes))) },
    units,
    ends: true,
  };
}

/** A single code unit that a global search cannot skip and the literal replacement does not put back. */
export function removedUnit(literal: string, text: string): string | undefined {
  const [unit, other] = matchFacts(literal).units.ranges;
  if (!unit || other || unit.min !== unit.max) return;
  const char = String.fromCharCode(unit.min);
  return text.includes(char) ? undefined : char;
}

/** The arguments of a `slice` of the input. */
export type Place = { from: number; to?: number };
/**
 * Where a match and its groups are, if each match that the pattern allows has them there, or undefined. The match has
 * the index 0. The place of a group follows from what has a fixed width between it and `^` or `$`. A group inside
 * another element has no place, because it may not take part in the match. Record top-level groups that
 * consume at least one code unit in `nonempty`, even when their exact place is unknown. With `inMatch`, the places are
 * those in the text of the match itself.
 */
export function groupPlaces(
  literal: string,
  nonempty?: Set<number>,
  inMatch = false,
): (Place | undefined)[] | undefined {
  const { branches, multiline } = parsed(literal);
  const [branch, ...others] = branches;
  if ((multiline && !inMatch) || !branch || others.length) return;
  const { items } = branch;
  const [start, end] = [inMatch || branch.start, inMatch || branch.end];
  const { groups, elements: all } = groupsOf(literal);
  const elements = all.slice(branch.start ? 1 : 0);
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

/** What a pattern says of its groups, by their numbers. */
export interface Groups {
  /** Those that have a text in each match: no alternative, quantifier or negative lookahead can leave them out. */
  certain: Set<number>;
  /** Groups inside lookahead or lookbehind can capture text outside the match. */
  assertions: Set<number>;
  /** Those with a name. Groups in several alternatives can share one. */
  names: Map<string, number[]>;
}
export function groupFacts(literal: string): Groups {
  const certain = new Set<number>();
  const assertions = new Set<number>();
  const inAssertion = (node: AST.Node | null): boolean =>
    !!node && (node.type === 'Assertion' || inAssertion(node.parent));
  const names = new Map<string, number[]>();
  const always = (node: AST.Node): boolean => {
    if (node.type === 'Quantifier' && !node.min) return false;
    if (node.type === 'Assertion' && 'negate' in node && node.negate) return false;
    if ('alternatives' in node && node.alternatives.length > 1) return false;
    return !node.parent || always(node.parent);
  };
  for (const [i, { name, parent }] of groupsOf(literal).groups.entries()) {
    if (always(parent)) certain.add(i + 1);
    if (inAssertion(parent)) assertions.add(i + 1);
    if (name) names.set(name, [...(names.get(name) ?? []), i + 1]);
  }
  return { certain, names, assertions };
}

/**
 * The first top-level alternative of a pattern, and the others. The first starts with `^`, so if it matches, its match
 * is the first one of the pattern. Otherwise the match is that of the others.
 */
export function startAlternative(literal: string): [first: string, others: string] | undefined {
  const { branches, multiline } = parsed(literal);
  if (multiline || branches.length < 2 || !branches[0]!.start) return;
  const at = literal.lastIndexOf('/');
  const { end } = parsePattern(literal).alternatives[0]!;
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
  const parts = parsePattern(literal).alternatives;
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
  const names = literal === undefined ? undefined : groupFacts(literal).names;
  const texts = templateParts(text, groups, names)?.map((part) => {
    if (typeof part === 'string') return part;
    if (part === 0) return match;
    const at = elements.findIndex(({ group }) => group === part);
    const from = elements.slice(0, at).reduce((sum, { min }) => sum + min, 0);
    return at < 0 ? undefined : match.slice(from, from + elements[at]!.min);
  });
  return texts?.includes(undefined) ? undefined : texts?.join('');
}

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
export function regexTerm(ctx: Context, regex: Regex, known = new Map<Regex, Re>()): Re {
  // Several parts can share what follows them.
  let term = known.get(regex);
  if (!term) known.set(regex, (term = lowered(ctx, regex, known)));
  return term;
}
function lowered(ctx: Context, regex: Regex, known: Map<Regex, Re>): Re {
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
      const items = regex.items.map((item) => regexTerm(ctx, item, known));
      return items.length === 0 ? ctx.Re.toRe('') : items.length === 1 ? items[0]! : ctx.ReConcat(...items);
    }
    case 'alt':
      return ctx.Union(...regex.items.map((item) => regexTerm(ctx, item, known)));
    case 'both':
      return ctx.Intersect(...regex.items.map((item) => regexTerm(ctx, item, known)));
    case 'not':
      return ctx.Complement(regexTerm(ctx, regex.items[0]!, known));
    case 'repeat': {
      const body = regexTerm(ctx, regex.body, known);
      const { min, max } = regex;
      // Z3's Loop reads an upper bound of 0 as unbounded.
      if (max === 0) return ctx.Re.toRe('');
      if (max !== Infinity) return ctx.Loop(body, min, max);
      return min === 0 ? ctx.Star(body) : ctx.ReConcat(ctx.Loop(body, min, min), ctx.Star(body));
    }
  }
}

/** A literal that matches the texts without a character that has a meaning of its own in a pattern. */
export const plainText = '/^[^\\\\^$.*+?()[\\]{}|]*$/';

/**
 * Whether each match of a pattern contains the unknown texts that are between `texts`, if they are all `plainText`. The
 * pattern has no u or v flag.
 */
export function containsParts(texts: string[]): boolean {
  const hole = '\ue000';
  // An unknown text can go on with an escape such as \x4 or \1, or with a repetition count.
  const open = /(?<!\\)(?:\\\\)*\\(?:x[\da-f]?|u[\da-f]{0,3}|c|\d+)?$|\{[^}]*$/i;
  if (texts.some((text) => text.includes(hole)) || texts.slice(0, -1).some((text) => open.test(text))) return false;
  try {
    const { alternatives } = new RegExpParser().parsePattern(texts.join(hole));
    const parts = alternatives[0]!.elements.filter((part) => part.type === 'Character' && part.raw === hole);
    return alternatives.length === 1 && parts.length === texts.length - 1;
  } catch {
    return false;
  }
}
