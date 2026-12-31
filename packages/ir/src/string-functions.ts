import { type CharSet, JS } from 'refa';
import { Z3_decl_kind as Op, type Arith, type Bool, type Context, type Re, type Seq } from 'z3-solver';
import {
  anything,
  anyUnit,
  matchFacts,
  parseMatch,
  parseRegex,
  regexTerm,
  runsRegex,
  without,
  type Regex,
  type Run,
} from './regex.js';
import { safe, stringLiteral } from './terms.js';

// String methods that Z3 lacks. Each is an uninterpreted function with facts about this one application, so equal
// arguments give equal results. Every fact holds for every string, so it can be assumed on every path.

type Assume = (fact: Bool) => void;

const matches = (z: Seq, pattern: string) => z.ctx.InRe(z, regexTerm(z.ctx, parseRegex(pattern)));

// `\s` is WhiteSpace and LineTerminator, the characters that trimming removes. One expression for the whole string
// is far easier for the solver than a test of its first or last character.
const isTrimmed = {
  trim: '/^(?:\\S|\\S[\\s\\S]*\\S)?$/',
  trimStart: '/^(?:\\S[\\s\\S]*)?$/',
  trimEnd: '/^(?:[\\s\\S]*\\S)?$/',
};

function declare(ctx: Context, name: string) {
  // oxlint-disable-next-line unicorn/no-array-sort
  const sort = ctx.String.sort();
  const f = ctx.Function.declare('#string.' + name, sort, sort);
  return (s: Seq) => f.call(s) as Seq;
}

/** §22.1.3.32 to §22.1.3.34. Only one string can remain, because it has no white space at a trimmed end. */
export function trimmed(ctx: Context, s: Seq, method: keyof typeof isTrimmed, assume: Assume): Seq {
  const trim = declare(ctx, method);
  const rest = trim(s);
  const start = declare(ctx, method + 'First')(s);
  const end = declare(ctx, method + 'Last')(s);
  const [first, last] = [method !== 'trimEnd', method !== 'trimStart'];
  assume(s.eq(first ? start.concat(last ? rest.concat(end) : rest) : rest.concat(end)));
  for (const removed of [...(first ? [start] : []), ...(last ? [end] : [])]) assume(matches(removed, '/^\\s*$/'));
  assume(matches(rest, isTrimmed[method]));
  // These follow from the definition, but the solver needs long to find out.
  assume(matches(s, isTrimmed[method]).eq(rest.eq(s)));
  assume(trim(rest).eq(rest));
  return rest;
}

/**
 * ECMA-262 encodeURIComponent. A normal return has only the unescaped characters and percent escapes.
 * The model allows extra results, including malformed escapes, but fixes unescaped inputs
 * and single ASCII characters.
 */
export function encodedComponent(ctx: Context, source: Seq, assume: Assume): Seq {
  const result = declare(ctx, 'encodeURIComponent')(source);
  const safe = "/^[A-Za-z0-9_.!~*'()-]*$/";
  assume(matches(result, "/^[A-Za-z0-9_.!~*'()%-]*$/"));
  assume(matches(source, safe).implies(result.eq(source)));
  // The escape of any longer text with replaceAll costs the solver far more, also in proofs that need none of it.
  for (let code = 0; code < 0x80; code++) {
    const unit = String.fromCharCode(code);
    const escaped = encodeURIComponent(unit);
    if (escaped !== unit) assume(source.eq(stringLiteral(ctx, unit)).implies(result.eq(stringLiteral(ctx, escaped))));
  }
  assume(result.length().ge(source.length()));
  return result;
}

/**
 * ECMA-262 §25.5.2.3 QuoteJSONString. It escapes the quote, the backslash, the control characters and each surrogate
 * without its pair. Any other code unit stays, and no escape has more than six units.
 */
export function quoted(ctx: Context, source: Seq, assume: Assume): Seq {
  const inner = declare(ctx, 'quote')(source);
  assume(matches(inner, '/^(?:[^"\\\\\\0-\\x1f]|\\\\(?:["\\\\bfnrt]|u[0-9a-f]{4}))*$/'));
  assume(inner.length().ge(source.length()));
  assume(inner.length().le(source.length().mul(6)));
  // A surrogate with its pair stays too, which this leaves out.
  assume(matches(source, '/^[^"\\\\\\0-\\x1f\\ud800-\\udfff]*$/').implies(inner.eq(source)));
  // JSON.parse gives the text back, so different texts have different results.
  assume(declare(ctx, 'unquote')(inner).eq(source));
  const quote = ctx.String.val('"');
  return quote.concat(inner).concat(quote);
}

/** A normal decode copies unescaped text. Decoding a UTF-8 escape never lengthens it. */
export function decodedComponent(ctx: Context, source: Seq, assume: Assume): Seq {
  const result = declare(ctx, 'decodeURIComponent')(source);
  assume(source.contains('%').or(result.eq(source)));
  assume(result.length().le(source.length()));
  return result;
}

/** A string whose case changed. */
export type Cased = { source: Seq; to: 'Lower' | 'Upper' };

/** The parts of a sum of texts. */
const summands = (s: Seq): Seq[] =>
  s.ctx.isApp(s) && s.decl().kind() === Op.Z3_OP_SEQ_CONCAT ? (s.children() as Seq[]).flatMap(summands) : [s];

/** Whether each code unit is in a set such as `[a-z]`. For a sum, the solver needs long to find out about the parts. */
const unitsIn = (s: Seq, set: string) => s.ctx.And(...summands(s).map((part) => matches(part, `/^${set}*$/`)));

/**
 * What the solver needs long to find out: a short text of which each character is in a set has only such code units.
 * This is only for the parts of a sum, because it makes the search for an input slower.
 */
function shortUnitsIn(s: Seq, set: string, assume: Assume) {
  const { ctx } = s;
  if (summands(s).length < 2) return;
  for (const part of summands(s).filter((each) => ctx.isConst(each))) {
    const each = [0, 1, 2, 3].map((i) => matches(part.at(i), `/^${set}?$/`));
    assume(ctx.And(part.length().le(each.length), ...each).implies(unitsIn(part, set)));
  }
}

const asciiSet = '[\\0-\\x7f]';
const ascii = (s: Seq) => unitsIn(s, asciiSet);

/**
 * §22.1.3.28 and §22.1.3.30. The Unicode tables decide the result, and can change the length, so only facts that
 * hold for every string are known. A test checks them for every code point.
 */
export function cased(ctx: Context, { source, to }: Cased, assume: Assume): Seq {
  const change = declare(ctx, 'to' + to);
  const result = change(source);
  // The ASCII letters that the result cannot have.
  const letters = to === 'Lower' ? 'A-Z' : 'a-z';
  const plain = `[^${letters}]`;
  assume(unitsIn(result, plain));
  assume(change(result).eq(result));
  for (const set of [asciiSet, plain]) shortUnitsIn(source, set, assume);
  assume(ascii(source).implies(result.length().eq(source.length()).and(ascii(result))));
  assume(ascii(source).and(unitsIn(source, plain)).implies(result.eq(source)));
  assume(result.length().eq(0).eq(source.length().eq(0)));
  // Neither end gets white space that it did not have. The converse holds too, but makes the solver slow.
  for (const end of [isTrimmed.trimStart, isTrimmed.trimEnd])
    assume(matches(source, end).implies(matches(result, end)));
  return result;
}

/**
 * ECMA-402 §20.1.2 and §20.1.3, for a language with rules of its own or an unknown one. Such a rule can give an ASCII
 * letter another form outside ASCII, as Turkish does for `i`, but no text becomes empty.
 */
export function localeCased(ctx: Context, source: Seq, method: string, tag: string, assume: Assume): Seq {
  const result = declare(ctx, `${method} ${tag}`)(source);
  assume(ascii(source).implies(result.length().eq(source.length())));
  assume(unitsIn(source, '[\\0-@[-`{-\\x7f]').implies(result.eq(source)));
  assume(result.length().eq(0).eq(source.length().eq(0)));
  return result;
}

/**
 * ECMA-402 §20.1.1. The order of a language is unknown, and `how` names it with the options. The result is never NaN, and
 * ECMA-262 §22.1.3.12 requires a consistent order in which equal texts give 0. Every engine gives a whole number.
 */
export function localeCompared(ctx: Context, a: Seq, b: Seq, how: string, assume: Assume): Arith {
  // oxlint-disable-next-line unicorn/no-array-sort
  const string = ctx.String.sort();
  const compare = ctx.Function.declare(`#string.localeCompare ${how}`, string, string, ctx.Int.sort());
  const [result, reverse] = [compare.call(a, b) as Arith, compare.call(b, a) as Arith];
  assume(safe(result));
  assume(a.eq(b).implies(result.eq(0)));
  assume(result.gt(0).eq(reverse.lt(0)));
  assume(result.lt(0).eq(reverse.gt(0)));
  return result;
}

/**
 * §22.1.3.15. The Unicode tables decide the result and can make it shorter or longer, so only facts that hold for every
 * string are known. A test checks them for every code point.
 */
export function normalized(ctx: Context, source: Seq, form: string, assume: Assume): Seq {
  const change = declare(ctx, 'normalize' + form);
  const result = change(source);
  assume(change(result).eq(result));
  assume(ascii(source).implies(result.eq(source)));
  assume(result.length().eq(0).eq(source.length().eq(0)));
  return result;
}

/** The ASCII characters that are not letters. */
const uncasedUnits = JS.createCharSet([{ min: 0, max: 0x7f }], {})
  .without({ min: 65, max: 90 })
  .without({ min: 97, max: 122 });

/**
 * What a test of a cased string with a regular expression says about an ASCII source: that it matches
 * the expression in which each letter stands for both cases. For an expression without letters and without characters
 * outside ASCII, it says so about every source: no other text has a case form with such a character.
 */
export function casedTest(test: Bool, { source, to }: Cased, pattern: string): Bool {
  const either = (regex: Regex): Regex => {
    if (regex.kind === 'repeat') return { ...regex, body: either(regex.body) };
    if (regex.kind !== 'units') return { ...regex, items: regex.items.map(either) };
    const letters: number[] = [];
    for (let upper = 0x41; upper <= 0x5a; upper++)
      if (regex.units.has(to === 'Lower' ? upper + 32 : upper)) letters.push(upper, upper + 32);
    const units = regex.units
      .without({ min: 65, max: 90 })
      .without({ min: 97, max: 122 })
      .union(JS.createCharSet(letters, {}));
    return { kind: 'units', units };
  };
  const uncased = (regex: Regex): boolean =>
    regex.kind === 'repeat'
      ? uncased(regex.body)
      : regex.kind === 'units'
        ? regex.units.isSubsetOf(uncasedUnits)
        : regex.items.every(uncased);
  const { ctx } = source;
  const regex = parseRegex(pattern);
  const same = test.eq(ctx.InRe(source, regexTerm(ctx, either(regex))));
  return uncased(regex) ? same : ascii(source).implies(same);
}

/** A pattern for exactly the code units of a string. */
export const literalPattern = (text: string) =>
  Array.from({ length: text.length }, (_, i) => '\\u' + text.charCodeAt(i).toString(16).padStart(4, '0')).join('');

/** `count` copies of a constant string, or none if the count is negative. Only one string has this form and length. */
export function padding(ctx: Context, filler: Seq, count: Arith, assume: Assume): Seq {
  // oxlint-disable-next-line unicorn/no-array-sort
  const [string, int] = [ctx.String.sort(), ctx.Int.sort()];
  const result = ctx.Function.declare('#string.padding', string, int, string).call(filler, count) as Seq;
  assume(ctx.InRe(result, ctx.Star(ctx.Re.toRe(filler) as Re)));
  assume(result.length().eq(ctx.If(count.gt(0), count, ctx.Int.val(0)).mul(filler.length())));
  return result;
}

/**
 * §22.1.3.19.1: what a replacement gives whose text is unknown. For `replace` it is the text in place of the match, for
 * `replaceAll` the whole result. Each argument that decides it is an argument here.
 */
export function replaced(ctx: Context, method: string, args: { z: Seq }[], regex = ''): Seq {
  // oxlint-disable-next-line unicorn/no-array-sort
  const string = ctx.String.sort();
  const f = ctx.Function.declare(`#string.${method} ${regex}`, ...args.map(() => string), string);
  return f.call(...args.map(({ z }) => z)) as Seq;
}

/** Which replacements in `z` with an unknown text cannot make it shorter. This makes the solver slow for other proofs. */
export function replacedLengths(z: Seq, seen = new Set<number>()): Bool[] {
  if (seen.has(z.id()) || !z.ctx.isApp(z)) return [];
  seen.add(z.id());
  const parts = z.children().filter((part) => z.ctx.isString(part));
  const facts = parts.flatMap((part) => replacedLengths(part, seen));
  const name = String(z.decl().name());
  if (!name.startsWith('#string.replaceAll ')) return facts;
  const [s, pattern, value, ...rest] = parts as [Seq, Seq, Seq, ...Seq[]];
  const longer = z.length().ge(s.length());
  // A callback has the whole match in its result. `aroundMatch` refuses others.
  if (rest.length) facts.push(longer);
  // A `$` can stand for an empty text.
  else if (name === '#string.replaceAll ')
    facts.push(value.contains('$').or(value.length().lt(pattern.length())).or(longer));
  return facts;
}

/**
 * What is known of `s` after each match of a regular expression, of which there is at least one, or only the first one
 * became `text`.
 */
export function replacedMatches(s: Seq, result: Seq, text: string, literal: string, global = true): Bool[] {
  const { ctx } = s;
  const { min, max, units } = matchFacts(literal);
  const facts: Bool[] = [];
  // A nonempty match that needs the entire input leaves no prefix, suffix or second match.
  if (min > 0)
    facts.push(
      s
        .length()
        .eq(min)
        .implies(result.eq(stringLiteral(ctx, text))),
    );
  // Each match changes the length in the same direction, or not at all.
  if (!global || text.length <= min) facts.push(result.length().le(s.length().add(text.length - min)));
  if (global ? text.length >= max : max < Infinity) facts.push(result.length().ge(s.length().add(text.length - max)));
  if (global && !units.isEmpty) {
    // Each unit of the set was in a match, so the others and those of the text are left.
    const codes = Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
    const left = units.negate().union(JS.createCharSet(codes, {}));
    facts.push(
      ctx.InRe(result, regexTerm(ctx, { kind: 'repeat', body: { kind: 'units', units: left }, min: 0, max: Infinity })),
    );
  }
  return facts;
}

export function partsTerm(ctx: Context, s: Seq, separator: Seq): Arith {
  // oxlint-disable-next-line unicorn/no-array-sort
  const [string, int] = [ctx.String.sort(), ctx.Int.sort()];
  return ctx.Function.declare('#string.parts', string, string, int).call(s, separator) as Arith;
}

/** §22.1.3.23: the length of `s.split(separator)` for a nonempty constant separator. */
export function partCount(ctx: Context, s: Seq, separator: Seq, assume: Assume): Arith {
  const count = partsTerm(ctx, s, separator);
  const [n, width] = [s.length(), separator.length()];
  // Without the matches, which do not overlap, the string is shorter by their length.
  const rest = s.replaceAll(separator, ctx.String.val(''));
  assume(count.sub(1).mul(width).eq(n.sub(rest.length())));
  assume(count.ge(1));
  assume(count.sub(1).mul(width).le(n));
  // The solver knows little about replaceAll, so state how the first matches relate to the count.
  let start: Arith = ctx.Int.val(0);
  let found = ctx.Bool.val(true);
  for (let k = 1; k <= 2; k++) {
    const at = s.indexOf(separator, start);
    found = found.and(at.ge(0));
    assume(count.gt(k).eq(found));
    start = at.add(width);
  }
  return count;
}

/** The first match of a regular expression, and the text on both sides. Without one, all of the string is before it and the match is empty. */
export function firstMatch(ctx: Context, s: Seq, literal: string, assume: Assume) {
  // Build the match text only when read. Extra terms change solver search even for a split that discards them.
  const { start, end, runs, lead, pivot, tail, uniquePrefix } = parseMatch(literal);
  const none = ctx.String.val('');
  const matching = (z: Seq, ...items: Regex[]) => ctx.InRe(z, regexTerm(ctx, { kind: 'seq', items }));
  const join = (parts: Seq[]) => parts.reduce((all, next) => all.concat(next));
  const part = (name: string) => declare(ctx, `${name} ${literal}`)(s);
  const one = (units: CharSet): Regex => ({ kind: 'units', units });
  // No length is -1.
  const full = (z: Seq, { max }: Run) => z.length().eq(max === Infinity ? -1 : max);
  if (start && end) {
    const found = matching(s, runsRegex(runs));
    return {
      found,
      before: ctx.If(found, none, s),
      get match() {
        return ctx.If(found, s, none);
      },
      after: none,
    };
  }
  if (uniquePrefix) {
    const pattern = runsRegex(runs);
    const found = matching(s, pattern, anything);
    const match = part('match');
    const after = part('after');
    assume(s.eq(match.concat(after)));
    assume(ctx.If(found, matching(match, pattern), after.eq(none)));
    return {
      found,
      before: ctx.If(found, none, s),
      get match() {
        return ctx.If(found, match, none);
      },
      after,
    };
  }
  const before = part('before');
  if (end) {
    const found = matching(s, anything, runsRegex(runs));
    const match = part('match');
    assume(s.eq(before.concat(match)));
    assume(ctx.If(found, matching(match, runsRegex(runs)), match.eq(none)));
    // Every other pattern at the end has one place where it can start.
    const [only, second] = runs;
    if (only && !second) assume(found.implies(full(match, only).or(matching(before, anything, one(only.units)).not())));
    return { found, before, match, after: none };
  }
  const fixed: Regex = { kind: 'seq', items: pivot.map(one) };
  const first = lead && part('lead');
  const upTo = first ? [before, first] : [before];
  const middle = part('pivot');
  const rest = tail.map((_, k) => part('tail' + k));
  const after = part('after');
  const found = start
    ? matching(s, runsRegex(lead ? [lead] : []), fixed, anything)
    : matching(s, anything, fixed, anything);
  assume(s.eq(join([...upTo, middle, ...rest, after])));
  assume(found.not().implies(before.eq(s)));
  assume(found.implies(matching(middle, fixed)));
  if (start) assume(found.implies(before.eq(none)));
  // The pivot is where it can be for the first time.
  else if (pivot.length === 1) assume(matching(before, without(pivot[0]!)).or(found.not()));
  else assume(matching(join([...upTo, middle]), anything, fixed, anything, anyUnit).not());
  if (lead) {
    assume(matching(first!, runsRegex([lead])));
    // It takes as many units as it can.
    if (!start) assume(found.implies(full(first!, lead).or(matching(before, anything, one(lead.units)).not())));
  }
  for (const [k, run] of tail.entries()) {
    assume(matching(rest[k]!, runsRegex([run])));
    const next = join([...rest.slice(k + 1), after]);
    assume(found.implies(full(rest[k]!, run).or(matching(next, one(run.units), anything).not())));
  }
  return {
    found,
    before,
    get match() {
      return join([...(first ? [first] : []), middle, ...rest]);
    },
    after,
  };
}

/** The index of the first match for a pattern of which only the matching strings are known. */
export function matchIndex(ctx: Context, s: Seq, literal: string, assume: Assume): Arith {
  // oxlint-disable-next-line unicorn/no-array-sort
  const at = ctx.Function.declare('#string.search ' + literal, ctx.String.sort(), ctx.Int.sort()).call(s) as Arith;
  assume(ctx.If(matches(s, literal), at.ge(0).and(at.le(s.length())), at.eq(-1)));
  return at;
}

/** What comes after the last match, for a pattern whose matches are all the units of one set. */
export function lastPart(ctx: Context, s: Seq, literal: string, assume: Assume): Seq {
  const set: Regex = { kind: 'units', units: parseMatch(literal).pivot[0]! };
  const [start, last] = ['toLast', 'last'].map((name) => declare(ctx, `${name} ${literal}`)(s)) as [Seq, Seq];
  assume(s.eq(start.concat(last)));
  assume(ctx.InRe(last, regexTerm(ctx, without(set.units))));
  assume(start.eq(ctx.String.val('')).or(ctx.InRe(start, regexTerm(ctx, { kind: 'seq', items: [anything, set] }))));
  return last;
}

/** The length of `s.split(regex)`. Only the first parts are counted one by one. */
export function matchCount(ctx: Context, s: Seq, literal: string, assume: Assume, lengths?: Arith[]): Arith {
  // oxlint-disable-next-line unicorn/no-array-sort
  const count = ctx.Function.declare('#string.parts ' + literal, ctx.String.sort(), ctx.Int.sort());
  const partsOf = (z: Seq) => count.call(z) as Arith;
  assume(partsOf(s).le(s.length().add(1)));
  let rest = s;
  for (let k = 0; k < 3; k++) {
    const { found, before, after } = firstMatch(ctx, rest, literal, assume);
    lengths?.push(rest.length().sub(before.length()).sub(after.length()));
    assume(partsOf(rest).eq(ctx.If(found, partsOf(after).add(1), ctx.Int.val(1))));
    assume(partsOf(after).ge(1));
    // Every remaining match consumes at least one unit. Bound the suffix as well as the full input.
    if (lengths) assume(partsOf(after).le(after.length().add(1)));
    rest = after;
  }
  return partsOf(s);
}
