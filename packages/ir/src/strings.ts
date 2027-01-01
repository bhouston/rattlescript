import { Z3_decl_kind as Op, type Arith, type Bool, type Context, type IntNum, type Model, type Seq } from 'z3-solver';
import { fromWhole } from './float64.js';
import type { ArrayValue } from './arrays.js';
import { normalForms, type StringMethod } from './ir.js';
import {
  anything,
  capturePattern,
  countDelimiter,
  exactMatch,
  matchElements,
  matchFacts,
  codePoint,
  matchForm,
  removedUnit,
  parseMatch,
  parseRegex,
  parseSeparator,
  regexTerm,
  templateParts,
  without,
} from './regex.js';
import {
  aroundFirst,
  cased,
  decodedComponent,
  encodedComponent,
  expandedMatch,
  filled,
  firstMatch,
  lastPart,
  literalPattern,
  localeCased,
  localeCompared,
  matchCount,
  matchIndex,
  matchTest,
  normalized,
  padding,
  partCount,
  partsTerm,
  quoted,
  replaced,
  replacedMatches,
  splitMatch,
  trimmed,
} from './string-functions.js';
import { safe, slicePosition, stringLiteral } from './terms.js';

// A JS string is a Z3 string over the BMP alphabet (see getContext). One SMT
// character is one UTF-16 code unit, never a code point.
export type StringTerm = { sort: 'string'; z: Seq; decimalInteger?: Arith };
/** The most copies that `repeat` writes out, for a string that is not constant. */
export const maxRepeat = 100;
type Operand = StringTerm | { sort: 'number' | 'bigint'; z: Arith };
type Result = Operand | { sort: 'boolean'; z: Bool };

/** A JS string literal, with non-printable code units and surrogates as \uXXXX. */
export function quote(units: number[]): string {
  let out = '"';
  for (const c of units) {
    if (c === 0x22 || c === 0x5c) out += '\\' + String.fromCharCode(c);
    else if (c >= 0x20 && c <= 0x7e) out += String.fromCharCode(c);
    else out += '\\u' + c.toString(16).padStart(4, '0');
  }
  return out + '"';
}

export function modelStringUnits(ctx: Context, model: Model, z: Seq) {
  // A term that depends on a quantifier can stay symbolic even with model completion.
  const int = (x: Arith) => {
    const value = model.eval(x, true);
    return ctx.isIntVal(value) ? Number(value.value()) : NaN;
  };
  const length = int(z.length());
  if (Number.isNaN(length)) return;
  // ponytail: per-unit model evaluation; long witnesses print only their length.
  if (length > 4096) return length;
  const units: number[] = [];
  for (let i = 0; i < length; i++) units.push(int(z.at(i).toCode()));
  return units.some(Number.isNaN) ? length : units;
}

export function showString(ctx: Context, model: Model, z: Seq): string {
  const units = modelStringUnits(ctx, model, z);
  if (units === undefined) return '<string>';
  return typeof units === 'number' ? '<string of length ' + units + '>' : quote(units);
}

/** Whether no text around `value` can make an occurrence of `pattern` that has a character of `value`. */
function apart(pattern: string, value: string): boolean {
  if (pattern.includes(value) || value.includes(pattern)) return false;
  // Check each UTF-16 boundary, including the one between two surrogates.
  for (let k = 1; k < value.length; k++)
    if (pattern.endsWith(value.slice(0, k)) || pattern.startsWith(value.slice(k))) return false;
  return true;
}

/** The text of a constant, or undefined for another term. */
export function constant(z: Seq): string | undefined {
  try {
    // Z3 writes some characters as escapes, and a backslash always.
    return z.asString().replaceAll(/\\u\{([0-9a-f]+)\}/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
  } catch {
    return undefined;
  }
}

/**
 * Whether the result of a replacement is known. A `$` in the replacement can stand for matched text, and more
 * arguments are the text around the match in a callback.
 */
export function exactReplacement(method: StringMethod, args: Operand[], regex?: string): boolean {
  const [, pattern, value] = (args as StringTerm[]).map(({ z }) => constant(z));
  if (args.length > 3 || (value ?? '$').includes('$')) return false;
  // SMT-LIB differs from JavaScript for an empty pattern of replaceAll.
  return method === 'replace' ? !regex || !!exactMatch(regex) : !regex && !!pattern;
}

/** A callback for the first match keeps each use of it, of which there is at least one, and adds the other texts. */
function keepMatch(args: StringTerm[], found: Bool, result: Seq, lemma: (fact: Bool) => void) {
  if (args.length < 4) return;
  const length = args.slice(2).reduce((sum: Arith, { z }) => sum.add(z.length()), args[0]!.z.length());
  lemma(found.implies(args.length === 4 ? result.length().eq(length) : result.length().ge(length)));
}

/** What is put in place of a match, or `unknown` if a callback or a `$` gives another text. */
function replacementOf(ctx: Context, args: StringTerm[], unknown: Seq, regex?: string, match?: () => Seq): Seq {
  const value = args[2]!.z;
  if (args.length > 3) return unknown;
  const literal = constant(value);
  if (literal === undefined) return ctx.If(value.contains('$'), unknown, value);
  if (!literal.includes('$')) return value;
  if (!match) return unknown;
  const { elements, groups } = regex ? matchElements(regex) : { elements: [], groups: 0 };
  const parts = templateParts(literal, groups);
  return (parts && expandedMatch(match(), parts, elements)) ?? unknown;
}

// A single unit excluded by a global replacement is also absent in every part of its result.
const excluded = new WeakMap<Seq, Seq>();

/** The result of a replacement whose text is unknown, and what is known of it. */
function unknownText(
  ctx: Context,
  args: StringTerm[],
  regex: string | undefined,
  global: boolean,
  lemma: (fact: Bool) => void,
): Seq {
  const [s, pattern, value] = args.map(({ z }) => z) as [Seq, Seq, Seq];
  const found = regex ? matchTest(s, regex, lemma) : s.contains(pattern);
  const literal = args.length > 3 ? undefined : constant(value);
  let result = replaced(ctx, global ? 'replaceAll' : 'replaceFirst', args, regex);
  if (regex && !global) {
    const { before, match, after } = aroundFirst(ctx, s, regex, found, lemma);
    result = before.concat(replacementOf(ctx, args, result, regex, () => match)).concat(after);
  }
  if (!global) keepMatch(args, found, result, lemma);
  const output = ctx.If(found, result, s);
  if (regex && literal !== undefined) {
    for (const fact of replacedMatches(s, result, literal, regex, global)) lemma(found.implies(fact));
    if (global && !literal.includes('$')) {
      const absent = removedUnit(regex, literal);
      if (absent !== undefined) excluded.set(output, stringLiteral(ctx, absent));
    }
  }
  return output;
}

/** The digits of a radix from `from` on, as in a character class. The letters are lowercase, or both with `both`. */
export function digitSet(radix: number, from = 0, both = false): string {
  const digits = `${from}-${Math.min(radix, 10) - 1}`;
  if (radix <= 10) return digits;
  const last = (radix - 1).toString(36);
  return digits + `a-${last}` + (both ? `A-${last.toUpperCase()}` : '');
}

/** Signed decimal digits. SMT str.from_int returns an empty string for a negative argument. */
export function decimal(ctx: Context, x: Arith): Seq {
  return ctx.If(x.lt(0), ctx.String.val('-').concat(ctx.String.fromInt(x.neg())), ctx.String.fromInt(x));
}

/** The length of {@link decimal} for a safe integer. Z3 needs long to find it. */
export function decimalLength(ctx: Context, x: Arith): Arith {
  const size = ctx.If(x.lt(0), x.neg(), x);
  const digits = Array.from({ length: 15 }, (_, n) => 15 - n).reduceRight<Arith>(
    (rest, n) => ctx.If(size.ge(10 ** n), ctx.Int.val(n + 1), rest),
    ctx.Int.val(1),
  );
  return ctx.If(x.lt(0), digits.add(1), digits);
}

const num = (z: Arith): Result => ({ sort: 'number', z });
const str = (z: Seq): Result => ({ sort: 'string', z });

// A character of a concatenation comes from one of its parts. Under a quantifier, the solver does not always find out.
function charAt(ctx: Context, s: Seq, i: Arith): Seq {
  const known = constant(s);
  if (known !== undefined && ctx.isIntVal(i)) return stringLiteral(ctx, known.charAt(Number(i.value())));
  if (!ctx.isApp(s) || s.decl().kind() !== Op.Z3_OP_SEQ_CONCAT) return s.at(i);
  const parts = s.children() as Seq[];
  let start = i;
  const starts = parts.map((part) => {
    const own = start;
    start = start.sub(part.length());
    return own;
  });
  return parts
    .map((part, k) => charAt(ctx, part, starts[k]!))
    .reduceRight((rest, char, k) => ctx.If(starts[k]!.lt(parts[k]!.length()), char, rest));
}

// A switch can leave a finite choice of literal templates. For a fixed-width
// pattern, find the first match in each template directly. Keep the same
// symbolic replacement, including any dollar substitution, in each branch.
function replaceTemplates(ctx: Context, source: Seq, regex: string, replacement: Seq): Seq | undefined {
  const { runs, start, end } = parseMatch(regex);
  if (start || end || !runs.length || runs.length > 32 || runs.some((run) => run.min !== 1 || run.max !== 1)) return;
  let remaining = 128;
  const visit = (term: Seq): Seq | undefined => {
    if (--remaining < 0) return;
    if (ctx.isApp(term) && term.decl().kind() === Op.Z3_OP_ITE) {
      const [test, yes, no] = term.children() as [Bool, Seq, Seq];
      const left = visit(yes);
      const right = left && visit(no);
      return left && right && ctx.If(test, left, right);
    }
    const template = constant(term);
    if (template === undefined || template.length > 256) return;
    for (let i = 0; i <= template.length - runs.length; i++) {
      if (!runs.every((run, j) => run.units.has(template.charCodeAt(i + j)))) continue;
      const prefix = template.slice(0, i);
      const suffix = template.slice(i + runs.length);
      const first = prefix ? stringLiteral(ctx, prefix).concat(replacement) : replacement;
      return suffix ? first.concat(stringLiteral(ctx, suffix)) : first;
    }
    return term;
  };
  return visit(source);
}

/** Whether a term is its first argument after a trim, or a slice of it. */
const isPart = (ctx: Context, z: Seq) =>
  ctx.isApp(z) &&
  (z.decl().kind() === Op.Z3_OP_SEQ_EXTRACT || /^#string\.trim(?:Start|End)?$/.test(String(z.decl().name())));

/** §22.1.3.20: every match of a pattern that is not empty changes, and `value` is put there as it is. */
function replacedAll(ctx: Context, s: Seq, pattern: Seq, value: Seq, lemma: (fact: Bool) => void): Seq {
  const result = s.replaceAll(pattern, value);
  // A single code unit absent after an earlier replacement can only come from the new text.
  if (ctx.isApp(s) && s.decl().kind() === Op.Z3_OP_SEQ_REPLACE_ALL) {
    const [, previous] = s.children() as [Seq, Seq, Seq];
    lemma(
      previous
        .length()
        .eq(1)
        .and(s.contains(previous).not())
        .and(value.contains(previous).not())
        .implies(result.contains(previous).not()),
    );
  }
  lemma(pattern.length().eq(1).and(value.contains(pattern).not()).implies(result.contains(pattern).not()));
  const [from, to] = [constant(pattern), constant(value)];
  if (from && to !== undefined && apart(from, to)) lemma(result.contains(pattern).not());
  lemma(s.contains(pattern).or(result.eq(s)));
  lemma(pattern.length().neq(value.length()).or(result.length().eq(s.length())));
  return result;
}

/** Whether a term reads one character, so that it has no more than one code unit. */
const singleUnit = (z: Seq) => z.ctx.isApp(z) && z.decl().kind() === Op.Z3_OP_SEQ_AT;

/**
 * §7.2.13 for texts of which one is a single code unit, as in `c >= '0'`, by the first code unit of the other one.
 * Undefined for other texts. `at(0)` is '' for an empty text, and its code is -1, which is below every code unit.
 */
export function comparedUnit(op: '<' | '<=', a: Seq, b: Seq): Bool | undefined {
  const [left, right] = [constant(a), constant(b)];
  const code = (z: Seq) => (singleUnit(z) ? z : z.at(0)).toCode();
  if (right?.length === 1) {
    const unit = right.charCodeAt(0);
    if (op === '<') return code(a).lt(unit);
    return singleUnit(a) ? code(a).le(unit) : code(a).lt(unit).or(a.eq(b));
  }
  if (left?.length !== 1) return;
  const unit = left.charCodeAt(0);
  if (op === '<=') return code(b).ge(unit);
  return singleUnit(b) ? code(b).gt(unit) : code(b).ge(unit).and(b.neq(a));
}

/**
 * Whether `needle` occurs in the constant text `s`, by the code units of `s`. `found` is the same question for the solver,
 * which does not find out that each code unit of a text occurs in it.
 */
function unitIn(s: Seq, needle: Seq, found: Bool, lemma: (fact: Bool) => void): Bool {
  const known = constant(s);
  if (!known || known.length > 200) return found;
  const { ctx } = s;
  const unit = singleUnit(needle);
  // The parts of another term say more themselves, and this would only make them slower.
  const text = unit ? (needle.children()[0] as Seq) : needle;
  if (!ctx.isConst(text) || constant(text) !== undefined) return found;
  const set = (repeat: string) =>
    ctx.InRe(needle, regexTerm(ctx, parseRegex(`/^[${literalPattern(known)}]${repeat}$/`)));
  if (unit) return set('?');
  lemma(set('').implies(found));
  lemma(found.implies(set('*')));
  return found;
}

/** A choice of prefixes is a prefix. A branch can keep all of the original text. */
function startOf(part: Seq, s: Seq): boolean {
  const pending = [part];
  const seen = new Set<number>();
  for (const value of pending) {
    if (value.eqIdentity(s) || seen.has(value.id())) continue;
    seen.add(value.id());
    if (!s.ctx.isApp(value)) return false;
    if (value.decl().kind() === Op.Z3_OP_ITE) {
      pending.push(value.arg(1) as Seq, value.arg(2) as Seq);
      continue;
    }
    if (value.decl().kind() !== Op.Z3_OP_SEQ_EXTRACT) return false;
    const [source, from] = value.children() as [Seq, Arith, Arith];
    if (!source.eqIdentity(s) || !from.eqIdentity(s.ctx.Int.val(0))) return false;
  }
  return true;
}

/** Methods whose result for constants is a constant too, so that more is known of what code does with it. */
const folded = new Set<StringMethod>(['slice', 'substr', 'substring', 'toLowerCase', 'toUpperCase']);

/** The result of a method in `folded` for constants, or undefined if an argument is not a constant. */
function foldedText(method: StringMethod, args: Operand[]): string | undefined {
  if (!folded.has(method)) return;
  const [text, ...rest] = args.map(({ sort, z }) =>
    sort === 'string' ? constant(z) : z.ctx.isIntVal(z) ? Number(z.value()) : undefined,
  );
  if (text === undefined || rest.includes(undefined)) return;
  return (text as unknown as Record<string, (...args: unknown[]) => string>)[method]!(...rest);
}

/**
 * Exact String.prototype semantics (ECMA-262 §22.1.3) on safe-integer
 * arguments. `obligation` records a state in which the JS result would not be
 * the modeled value (undefined or NaN), so the caller must rule it out.
 * `define` records a fact about a function that Z3 does not have. A `lemma` only helps the solver.
 */
export function stringOperation(
  ctx: Context,
  method: StringMethod,
  args: Operand[],
  obligation: (message: string, violation: Bool) => void,
  define: (fact: Bool) => void,
  lemma: (fact: Bool) => void,
  regex?: string,
): Result {
  // The frontend fixes the sort of every argument for each method.
  const text = (i: number) => (args[i] as StringTerm).z;
  const int = (i: number) => (args[i] as { z: Arith }).z;
  const optional = (i: number) => (args.length > i ? int(i) : undefined);
  if (method === 'radixText') {
    const radix = Number((int(1) as IntNum).value());
    const x = int(0);
    if (radix === 10) return str(decimal(ctx, x));
    if (!(radix >= 2 && radix <= 36)) throw new Error('Invalid radix');
    const magnitude = ctx.If(x.lt(0), x.neg(), x);
    const lower = '0123456789abcdefghijklmnopqrstuvwxyz';
    const alphabet = args.length === 3 ? lower.toUpperCase() : lower;
    let text = ctx.String.val('');
    let digits: Arith = ctx.Int.val(1);
    // The first digit always prints. Higher digits are present up to the highest nonzero one.
    for (let place = 1, width = 1; place <= Number.MAX_SAFE_INTEGER; place *= radix, width++) {
      const digit = magnitude.div(place).mod(radix);
      const unit = ctx.String.val(alphabet).at(digit);
      text = place === 1 ? unit : ctx.If(magnitude.ge(place), unit.concat(text), text);
      if (place > 1) digits = ctx.If(magnitude.ge(place), ctx.Int.val(width), digits);
    }
    const result = ctx.If(x.lt(0), ctx.String.val('-').concat(text), text);
    lemma(result.length().eq(ctx.If(x.lt(0), digits.add(1), digits)));
    if (args[0]!.sort === 'bigint') {
      // The digits of a larger bigint are not known, but its text has the same form.
      const digits = (from: number) =>
        args.length === 3 ? digitSet(radix, from).toUpperCase() : digitSet(radix, from);
      const name = `#digits${radix}${alphabet[10]}`;
      // oxlint-disable-next-line unicorn/no-array-sort
      const any = ctx.Function.declare(name, ctx.Int.sort(), ctx.String.sort()).call(x) as Seq;
      lemma(ctx.InRe(any, regexTerm(ctx, parseRegex(`/^-?(?:0|[${digits(1)}][${digits(0)}]*)$/`))));
      lemma(any.length().ge(1));
      lemma(ctx.String.val('-').prefixOf(any).eq(x.lt(0)));
      lemma(safe(x).implies(any.eq(result)));
      return str(any);
    }
    // Different safe integers have different texts, so a function of the text gives the integer.
    const inverse = ctx.Function.declare(`#radix${radix}${alphabet[10]}`, ctx.String.sort(), ctx.Int.sort());
    lemma(safe(x).implies((inverse.call(result) as Arith).eq(x)));
    return str(result);
  }
  const joinUnits = (parts: Seq[]) => str(parts.reduce((all, part) => all.concat(part), ctx.String.val('')));
  if (method === 'fromCharCode') return joinUnits(args.map((_, k) => ctx.String.fromCode(int(k).mod(65536))));
  if (method === 'fromCodePoint')
    // §22.1.2.2. A code point above U+FFFF has two code units.
    return joinUnits(
      args.map((_, k) => {
        const code = int(k);
        const message =
          'String.fromCodePoint throws a RangeError unless each argument is a whole number from 0 to 0x10FFFF';
        obligation(message, code.lt(0).or(code.gt(0x10ffff)));
        const above = code.sub(0x10000);
        const pair = ctx.String.fromCode(above.div(1024).add(0xd800)).concat(
          ctx.String.fromCode(above.mod(1024).add(0xdc00)),
        );
        return ctx.If(code.lt(0x10000), ctx.String.fromCode(code), pair);
      }),
    );
  if (method === 'String') return { sort: 'string', z: decimal(ctx, int(0)), decimalInteger: int(0) };
  const fold = foldedText(method, args);
  if (fold !== undefined) return str(stringLiteral(ctx, fold));
  const s = text(0);
  const n = s.length();
  // A prefix or suffix of the end piece also borders the concatenation.
  const border = (needle: Seq, first: boolean) => {
    const check = (piece: Seq) => (first ? needle.prefixOf(piece) : needle.suffixOf(piece));
    const all = check(s);
    let piece = s;
    while (ctx.isApp(piece) && piece.decl().kind() === Op.Z3_OP_SEQ_CONCAT) {
      const empty = ctx.String.val('');
      const parts = (piece.children() as Seq[]).filter((part) => part.id() !== empty.id());
      if (!parts.length) return all;
      piece = parts.at(first ? 0 : -1)!;
    }
    // Enough copies of the filler settle the test. With fewer copies the next piece may still supply the rest.
    if (ctx.isApp(piece) && piece.decl().name() === '#string.padding') {
      const [filler, count] = piece.children() as [Seq, Arith];
      const unit = constant(filler);
      const text = constant(needle);
      if (unit && text && text.length % unit.length === 0 && unit.repeat(text.length / unit.length) === text)
        return count.ge(text.length / unit.length).or(all);
    }
    return all;
  };
  const clamp = (x: Arith) => ctx.If(x.lt(0), ctx.Int.val(0), ctx.If(x.gt(n), n, x));
  switch (method) {
    case 'decodeURIComponent':
      return str(decodedComponent(ctx, s, define));
    case 'encodeURIComponent':
      return str(encodedComponent(ctx, s, define));
    case 'quote': {
      const known = constant(s);
      return str(known === undefined ? quoted(ctx, s, define) : stringLiteral(ctx, JSON.stringify(known)));
    }
    case 'length':
      return num(n);
    case 'index': {
      const i = int(1);
      obligation('String index out of bounds', i.lt(0).or(i.ge(n)));
      return str(charAt(ctx, s, i));
    }
    case 'at': {
      const i = int(1);
      const at = ctx.If(i.lt(0), i.add(n), i);
      obligation('the string has no code unit at this index (the result is undefined)', at.lt(0).or(at.ge(n)));
      return str(charAt(ctx, s, at));
    }
    case 'charAt':
      // str.at is "" outside [0, length), exactly like charAt.
      return str(charAt(ctx, s, int(1)));
    case 'charCodeAt': {
      const i = int(1);
      obligation('String index out of bounds in charCodeAt (the result would be NaN)', i.lt(0).or(i.ge(n)));
      return num(charAt(ctx, s, i).toCode());
    }
    case 'codePointAt': {
      // §22.1.3.4. A high surrogate forms a code point with a low one after it.
      const i = int(1);
      obligation('the string has no code unit at this index (the result is undefined)', i.lt(0).or(i.ge(n)));
      const [code, next] = [charAt(ctx, s, i).toCode(), charAt(ctx, s, i.add(1)).toCode()];
      const pair = code.ge(0xd800).and(code.le(0xdbff)).and(next.ge(0xdc00)).and(next.le(0xdfff));
      return num(ctx.If(pair, code.sub(0xd800).mul(1024).add(next.sub(0xdc00)).add(0x10000), code));
    }
    case 'indexOf': {
      // §22.1.3.9: the start clamps to [0, length]; an empty needle matches there.
      const from = optional(2);
      const needle = text(1);
      const start = from ? clamp(from) : ctx.Int.val(0);
      const at = s.indexOf(needle, start);
      lemma(
        at.eq(-1).or(at.ge(start).and(at.add(needle.length()).le(n)).and(s.extract(at, needle.length()).eq(needle))),
      );
      if (!from) lemma(at.ge(0).eq(unitIn(s, needle, at.ge(0), lemma)));
      return num(at);
    }
    case 'lastIndexOf': {
      // §22.1.3.10: the last match that starts at or before the clamped position.
      const t = text(1);
      const from = optional(2);
      const start = from ? clamp(from) : n;
      const within = from ? s.extract(0, start.add(t.length())) : s;
      const at = within.lastIndexOf(t);
      lemma(at.eq(-1).or(at.ge(0).and(at.add(t.length()).le(n))));
      return num(ctx.If(t.length().eq(0), start, at));
    }
    case 'includes': {
      const from = optional(2);
      const needle = text(1);
      const found = from ? s.indexOf(needle, clamp(from)).ge(0) : unitIn(s, needle, s.contains(needle), lemma);
      // A single code unit found in a nonempty suffix occurs at the first position or in the remaining suffix.
      if (!from && ctx.isApp(s) && s.decl().kind() === Op.Z3_OP_SEQ_EXTRACT && constant(needle)?.length === 1) {
        const [source, start, count] = s.children() as [Seq, Arith, Arith];
        if (count.eqIdentity(source.length().sub(start))) {
          const next = start.add(1);
          const tail = source.extract(next, source.length().sub(next));
          lemma(
            found
              .and(needle.length().eq(1))
              .and(start.ge(0))
              .and(start.lt(source.length()))
              .implies(source.at(start).toCode().eq(needle.toCode()).or(tail.contains(needle))),
          );
        }
      }
      // A match of a concatenation witnesses a match of each part, even
      // when a helper's contract hides the position of the whole match.
      if (ctx.isApp(needle) && needle.decl().kind() === Op.Z3_OP_SEQ_CONCAT) {
        for (const part of needle.children() as Seq[]) lemma(found.implies(s.contains(part)));
      }
      // A string that contains a text contains the trimmed text too, and each slice of it.
      for (let part = needle; isPart(ctx, part);) {
        const whole = part.children()[0] as Seq;
        if (!whole.eqIdentity(s)) lemma(s.contains(whole).implies(s.contains(part)));
        part = whole;
      }
      return { sort: 'boolean', z: found };
    }
    case 'startsWith': {
      const t = text(1);
      const from = optional(2);
      // The part from the start is a prefix, whatever the solver makes of its end.
      if (!from) return { sort: 'boolean', z: startOf(t, s) ? ctx.Bool.val(true) : border(t, true) };
      const start = clamp(from);
      return { sort: 'boolean', z: start.add(t.length()).le(n).and(s.extract(start, t.length()).eq(t)) };
    }
    case 'endsWith': {
      const t = text(1);
      const end = optional(2);
      if (end) {
        const start = clamp(end).sub(t.length());
        return { sort: 'boolean', z: start.ge(0).and(s.extract(start, t.length()).eq(t)) };
      }
      const integer = (args[0] as StringTerm).decimalInteger;
      const digit = constant(t);
      if (integer && digit && /^[0-9]$/.test(digit))
        return { sort: 'boolean', z: ctx.If(integer.lt(0), integer.neg(), integer).mod(10).eq(Number(digit)) };
      // The solver does not relate a suffix that is not a literal to the equal slice, so compare the slice itself.
      if (ctx.isConst(s) && constant(t) === undefined)
        return { sort: 'boolean', z: n.ge(t.length()).and(s.extract(n.sub(t.length()), t.length()).eq(t)) };
      return { sort: 'boolean', z: border(t, false) };
    }
    case 'slice': {
      const from = slicePosition(int(1), n);
      const end = optional(2);
      // The start is clamped to [0, n]. Without an end the slice is always a suffix, even at n.
      if (!end) {
        const suffix = s.extract(from, n.sub(from));
        lemma(suffix.suffixOf(s));
        return str(suffix);
      }
      const to = slicePosition(end, n);
      if (ctx.isIntVal(int(1)) && int(1).eqIdentity(ctx.Int.val(0))) {
        const prefix = s.extract(0, to);
        // A nonempty needle cannot occur before its first match. If absent, no prefix contains it.
        if (ctx.isApp(end) && end.decl().kind() === Op.Z3_OP_SEQ_INDEX) {
          const [source, needle, start] = end.children() as [Seq, Seq, Arith];
          if (source.eqIdentity(s) && start.eqIdentity(ctx.Int.val(0))) {
            lemma(needle.length().gt(0).implies(prefix.contains(needle).not()));
            lemma(end.eq(-1).implies(s.contains(needle).not()));
          }
        }
        return str(prefix);
      }
      return str(s.extract(from, ctx.If(to.gt(from), to.sub(from), ctx.Int.val(0))));
    }
    case 'substr': {
      const from = slicePosition(int(1), n);
      const count = optional(2);
      // SMT extract truncates at the end and returns empty for a negative count.
      return str(s.extract(from, count ?? n.sub(from)));
    }
    case 'substring': {
      // §22.1.3.25: clamp both ends, then order them.
      const a = clamp(int(1));
      const end = optional(2);
      const b = end ? clamp(end) : n;
      const lo = ctx.If(a.lt(b), a, b);
      const hi = ctx.If(a.lt(b), b, a);
      // A substring starting at zero is a prefix, including when the end clamps to zero.
      if (ctx.isIntVal(int(1)) && int(1).eqIdentity(ctx.Int.val(0))) return str(s.extract(0, b));
      return str(s.extract(lo, hi.sub(lo)));
    }
    case 'replace': {
      if (regex && !exactMatch(regex)) return str(unknownText(ctx, args as StringTerm[], regex, false, lemma));
      // Only the first occurrence. An empty pattern prepends the replacement, as in JS.
      const unknown = replaced(ctx, method, args as StringTerm[], regex);
      const value = replacementOf(ctx, args as StringTerm[], unknown, undefined, regex ? undefined : () => text(1));
      if (regex) {
        if (ctx.isApp(s) && s.decl().kind() === Op.Z3_OP_ITE) {
          const templates = replaceTemplates(ctx, s, regex, value);
          if (templates) return str(templates);
        }
        const first = firstMatch(ctx, s, regex, define);
        const { found, before, after } = first;
        const put = replacementOf(ctx, args as StringTerm[], unknown, regex, () => first.match);
        // The solver finds a counterexample for parts of the match more easily if they are only in one case.
        if (put !== unknown && put !== value) return str(ctx.If(found, before.concat(put).concat(after), s));
        const result = before.concat(ctx.If(found, put, ctx.String.val(''))).concat(after);
        const literal = constant(text(2));
        if (put === unknown && args.length === 3 && literal !== undefined)
          for (const fact of replacedMatches(s, result, literal, regex, false)) lemma(found.implies(fact));
        keepMatch(args as StringTerm[], found, result, lemma);
        return str(result);
      }
      const result = s.replace(text(1), value);
      keepMatch(args as StringTerm[], s.contains(text(1)), result, lemma);
      return str(result);
    }
    case 'replaceBy': {
      if (!regex) return str(s.replace(text(1), text(2)));
      const exact = exactMatch(regex) && firstMatch(ctx, s, regex, define);
      const found = exact ? exact.found : ctx.InRe(s, regexTerm(ctx, parseRegex(regex)));
      const { before, after } = exact ?? aroundFirst(ctx, s, regex, found, lemma);
      return str(ctx.If(found, before.concat(text(2)).concat(after), s));
    }
    case 'replaceCapture': {
      const found = ctx.InRe(s, regexTerm(ctx, parseRegex(regex!)));
      const whole = ctx.InRe(s, regexTerm(ctx, capturePattern(regex!)!));
      const exact = text(1)
        .concat(s.extract(1, n.sub(2)))
        .concat(text(2));
      const other = replaced(ctx, method, args as StringTerm[], regex);
      return str(ctx.If(found, ctx.If(whole, exact, other), s));
    }
    case 'replaceAll':
    case 'replaceAllBy': {
      // §22.1.3.20
      const [pattern, value] = [text(1), text(2)];
      if (method === 'replaceAll' && !exactReplacement(method, args, regex))
        return str(unknownText(ctx, args as StringTerm[], regex, true, lemma));
      return str(replacedAll(ctx, s, pattern, value, lemma));
    }
    case 'split': {
      // §22.1.3.23: the part at a constant index, between the matches of a nonempty separator.
      const separator = text(1);
      const index = Number((int(2) as IntNum).value());
      if (regex && index < 0) return str(lastPart(ctx, s, regex, define));
      // Connect the count to just the matches this read needs, even beyond the first two.
      const matches: Bool[] = [];
      const requireMatch = (found: Bool) => {
        obligation('split has no part at this index (the result is undefined)', found.not());
        matches.push(found);
      };
      if (regex) {
        let rest = s;
        for (let k = index; k > 0; k--) {
          const { found, after } = splitMatch(ctx, rest, regex, define);
          requireMatch(found);
          rest = after;
        }
        const match = exactMatch(regex);
        const delimiter = match && countDelimiter(match);
        if (index && delimiter)
          lemma(
            partsTerm(ctx, s, stringLiteral(ctx, delimiter))
              .gt(index)
              .eq(ctx.And(...matches)),
          );
        return str(splitMatch(ctx, rest, regex, define).before);
      }
      if (index < 0) {
        // The frontend admits only a separator that cannot overlap itself, so split finds the last match too.
        const at = s.lastIndexOf(separator);
        const from = ctx.If(at.lt(0), ctx.Int.val(0), at.add(separator.length()));
        const last = s.extract(from, n.sub(from));
        lemma(last.contains(separator).not());
        lemma(last.suffixOf(s).and(s.eq(s.extract(0, from).concat(last))));
        return str(last);
      }
      let start: Arith = ctx.Int.val(0);
      for (let k = index; k > 0; k--) {
        const at = s.indexOf(separator, start);
        requireMatch(at.ge(0));
        start = at.add(separator.length());
      }
      if (index > 2)
        lemma(
          partsTerm(ctx, s, separator)
            .gt(index)
            .eq(ctx.And(...matches)),
        );
      const end = s.indexOf(separator, start);
      const part = s.extract(start, ctx.If(end.lt(0), n, end).sub(start));
      lemma(part.contains(separator).not());
      // The solver needs the whole equation where the string is itself a part, as in `s.split('?')[0].split('/')[0]`.
      // For a parameter it costs proofs that the shorter fact allows.
      const rest = s.extract(part.length(), n.sub(part.length()));
      if (!index) lemma(s.children().length ? s.eq(part.concat(rest)) : part.prefixOf(s));
      return str(part);
    }
    case 'split().length':
      return num(regex ? matchCount(ctx, s, regex, define) : partCount(ctx, s, text(1), define));
    case 'repeat': {
      // §22.1.3.18. The frontend admits a constant string or a constant count.
      const count = int(1);
      obligation('repeat throws a RangeError for a negative count', count.lt(0));
      const times = ctx.isIntVal(count) ? Number(count.value()) : Infinity;
      if (times > maxRepeat) return str(padding(ctx, s, count, define));
      if (times <= 0) return str(ctx.String.val(''));
      return str(Array.from({ length: times }, () => s).reduce((all, one) => all.concat(one)));
    }
    case 'padStart':
    case 'padEnd': {
      const filler = args.length > 2 ? text(2) : ctx.String.val(' ');
      const pad = filled(ctx, filler, constant(filler), int(1).sub(n), define);
      return str(method === 'padStart' ? pad.concat(s) : s.concat(pad));
    }
    case 'reverseCodePoints': {
      const literal = constant(s);
      if (literal !== undefined) return str(stringLiteral(ctx, Array.from(literal).reverse().join('')));
      const text = ctx.String.sort();
      const result = ctx.Function.declare('#reverseCodePoints', text, text).call(s) as Seq;
      lemma(result.length().eq(n));
      // A second reversal can pair previously unpaired surrogates.
      return str(ctx.If(n.le(1), s, result) as Seq);
    }
    case 'trim':
    case 'trimStart':
    case 'trimEnd': {
      const result = trimmed(ctx, s, method, define);
      // Trimming the end of a prefix still gives a prefix of the original text.
      if (method === 'trimEnd' && ctx.isApp(s) && s.decl().kind() === Op.Z3_OP_SEQ_EXTRACT) {
        const [source, start] = s.children() as [Seq, Arith, Arith];
        if (start.eqIdentity(ctx.Int.val(0))) lemma(result.prefixOf(source));
      }
      return str(result);
    }
    case 'toLowerCase':
      return str(cased(ctx, { source: s, to: 'Lower' }, define));
    case 'toUpperCase':
      return str(cased(ctx, { source: s, to: 'Upper' }, define));
    case 'toLocaleLowerCase':
    case 'toLocaleUpperCase':
      return str(localeCased(ctx, s, method, text(1).asString(), define));
    case 'localeCompare':
      return num(localeCompared(ctx, s, text(1), text(2).asString(), define));
    case 'normalize':
      return str(normalized(ctx, s, args.length > 1 ? text(1).asString() : normalForms[0]!, define));
    case 'search': {
      // §22.1.3.21: the search starts at 0 and leaves lastIndex as it was, so the g flag changes nothing.
      if (!exactMatch(regex!)) return num(matchIndex(ctx, s, regex!, define));
      const { found, before } = firstMatch(ctx, s, regex!, define);
      return num(ctx.If(found, before.length(), ctx.Int.val(-1)));
    }
    case 'match': {
      if (exactMatch(regex!)) return str(firstMatch(ctx, s, regex!, define).match);
      const found = ctx.InRe(s, regexTerm(ctx, parseRegex(regex!)));
      return str(ctx.If(found, aroundFirst(ctx, s, regex!, found, lemma).match, ctx.String.val('')));
    }
    case 'afterMatch':
      return str(firstMatch(ctx, s, regex!, define).after);
    case 'toFixed':
    case 'toExponential':
    case 'toPrecision':
      throw new Error('The engine evaluates numeric formatting');
    case 'test':
      throw new Error('The engine evaluates RegExp tests with regexTerm');
  }
}

/** Whether a string can start inside another occurrence of itself, as in `aa` or `aba`. */
export const overlaps = (text: string) =>
  Array.from({ length: text.length }, (_, k) => k).some((k) => k && text.startsWith(text.slice(k)));

/**
 * §22.1.3.23: the array of `s.split(separator)`. It is a function of the string and the separator. The first parts and,
 * where `split` finds it, the last one are those that a read with a literal index gives, and every part has the facts of
 * a part.
 */
export function splitParts(
  ctx: Context,
  s: Seq,
  text: Seq,
  regex: string | undefined,
  assumed: (fact: Bool) => void,
): ArrayValue {
  const separator = constant(text);
  const unit = (index: Arith) => charAt(ctx, s, index);
  const own = {
    sort: 'string',
    ...(!regex && { parts: { of: s, separator: text, from: 0 } }),
    within: { of: s, apart: regex ? ctx.Int.val(matchFacts(regex).min) : text.length() },
  } as const;
  const array = (length: Arith, read: (index: Arith) => Seq): ArrayValue => ({
    ...own,
    length,
    read: (index) => ({ sort: 'string', z: read(index) }),
  });
  // The parts for an empty separator are the code units.
  if (separator === '') return array(s.length(), unit);
  const some = text.length().gt(0);
  const assume = separator === undefined ? (fact: Bool) => assumed(some.implies(fact)) : assumed;
  const operands: Operand[] = [
    { sort: 'string', z: s },
    { sort: 'string', z: text },
  ];
  const length = regex ? matchCount(ctx, s, regex, assume) : partCount(ctx, s, text, assume, separator !== undefined);
  // oxlint-disable-next-line unicorn/no-array-sort
  const [string, int] = [ctx.String.sort(), ctx.Int.sort()];
  const at = (index: Arith) => {
    if (separator === undefined)
      return ctx.Function.declare('#string.partBy', string, string, int, string).call(s, text, index) as Seq;
    const parts = ctx.Function.declare(`#string.part ${regex ?? JSON.stringify(separator)}`, string, int, string);
    return parts.call(s, index) as Seq;
  };
  const known = regex ? parseSeparator(regex) : undefined;
  const exact = (index: number, place: Arith) => {
    const missing: Bool[] = [];
    const operand: Operand = { sort: 'number', z: ctx.Int.val(index) };
    const add = (_: string, violation: Bool) => missing.push(violation);
    // The facts about every part say what the lemmas about the first ones do.
    const lemma = index < 0 ? assume : () => {};
    const { z } = stringOperation(ctx, 'split', [...operands, operand], add, assume, lemma, regex);
    assume(ctx.Or(...missing, at(place).eq(z as Seq)));
  };
  for (const k of [0, 1, 2]) exact(k, ctx.Int.val(k));
  const last = known ? known.ends : separator !== undefined && !overlaps(separator);
  if (last) exact(-1, length.sub(1));
  const absent = excluded.get(s);
  const facts = (part: Seq) => {
    const all = [s.contains(part), part.length().le(s.length())];
    if (absent) all.push(part.contains(absent).not());
    if (!regex) all.push(part.contains(text).not());
    else if (known!.units) all.push(ctx.InRe(part, regexTerm(ctx, without(known!.units))));
    else all.push(ctx.InRe(part, regexTerm(ctx, parseRegex(regex))).not());
    return ctx.And(...all);
  };
  // The solver seldom finds this instance by itself.
  if (!last) {
    const end = at(length.sub(1));
    const from = s.length().sub(end.length());
    assume(ctx.And(from.ge(0), end.suffixOf(s), s.extract(from, end.length()).eq(end), facts(end)));
  }
  const k = ctx.Int.const('#part');
  assume(
    ctx.ForAll(
      [k],
      k
        .ge(0)
        .and(k.lt(length))
        .implies(facts(at(k))),
    ),
  );
  if (separator !== undefined) return array(length, at);
  return array(ctx.If(some, length, s.length()), (index) => ctx.If(some, at(index), unit(index)));
}

/** The most elements of an array whose `join` is written out. */
const maxJoin = 100;

/** The parts of a string from `from` to `to`, with the separator between them. Undefined if this is not known. */
function partsJoined(
  ctx: Context,
  { of: s, separator: text, from, to }: NonNullable<ArrayValue['parts']>,
  lemma: (fact: Bool) => void,
): Seq | undefined {
  const separator = constant(text);
  if (!separator) return from || to !== undefined ? undefined : s;
  // Only the last match and the first ones are known.
  if (from < 0 || from > 8 || (to !== undefined && (to < -1 || to > 8)) || (to === -1 && overlaps(separator))) return;
  const n = s.length();
  /** Where the part starts, or a place after the end of the string if there is none. */
  const start = (index: number) => {
    let at: Arith = ctx.Int.val(0);
    let missing: Bool = ctx.Bool.val(false);
    for (let k = 0; k < index; k++) {
      const found = s.indexOf(text, at);
      missing = missing.or(found.lt(0));
      at = found.add(separator.length);
    }
    return index ? ctx.If(missing, n.add(separator.length), at) : at;
  };
  const first = start(from);
  // A part ends where the separator before the next one starts.
  const last = s.lastIndexOf(text);
  const end = to === undefined ? n : to < 0 ? last : start(to).sub(separator.length);
  const result = s.extract(first, ctx.If(end.gt(first), end.sub(first), ctx.Int.val(0)));
  // These follow from the result, but the solver needs long to find out.
  if (!from) lemma(result.prefixOf(s));
  if (!from && to === -1) lemma(last.lt(0).or(result.concat(text).prefixOf(s)));
  return result;
}

/**
 * §23.1.3.18: `array.join(separator)` for an array of strings. It is exact for a few elements, for the parts of a
 * string with their own separator and for all of them with another one. For others it is `other`, about which `define` gets facts.
 */
export function joinedText(
  ctx: Context,
  array: ArrayValue,
  separator: Seq,
  other: () => { all: Seq; rest: Seq },
  define: (fact: Bool) => void,
  lemma: (fact: Bool) => void,
): { z: Seq; exact: boolean } {
  const { length, parts, within } = array;
  const text = constant(separator);
  if (parts) {
    const from = constant(parts.separator);
    if (parts.separator.eqIdentity(separator) || (from !== undefined && from === text)) {
      const known = partsJoined(ctx, parts, lemma);
      if (known) return { z: known, exact: true };
    } else if (from && !parts.from && parts.to === undefined)
      return { z: replacedAll(ctx, parts.of, parts.separator, separator, lemma), exact: true };
  }
  const at = (index: Arith | number) =>
    (array.read(typeof index === 'number' ? ctx.Int.val(index) : index) as StringTerm).z;
  const upTo = (count: number) =>
    Array.from({ length: count }, (_, k) => at(k)).reduce(
      (all, next, k) => (k ? all.concat(separator).concat(next) : next),
      ctx.String.val(''),
    );
  if (ctx.isIntVal(length) && Number(length.value()) <= maxJoin)
    return { z: upTo(Number(length.value())), exact: true };
  const { all, rest } = other();
  for (const count of [0, 1, 2, 3]) define(length.eq(count).implies(all.eq(upTo(count))));
  const more = length.gt(1);
  define(more.implies(all.eq(at(0).concat(separator).concat(rest))));
  define(more.implies(separator.concat(at(length.sub(1))).suffixOf(all)));
  if (text) define(more.implies(all.length().ge(length.sub(1).mul(text.length))));
  if (within) define(separator.length().le(within.apart).implies(all.length().le(within.of.length())));
  const k = ctx.Int.const('#joined');
  const inside = k.ge(0).and(k.lt(length));
  define(ctx.ForAll([k], inside.implies(all.contains(at(k)).and(at(k).length().le(all.length())))));
  return { z: all, exact: false };
}

/**
 * §22.2.6.8: the texts of the matches of a pattern with the g flag, which is not in `literal`. The first ones are exact if
 * the first match of the pattern is. Every other one only has what each match has.
 */
export function matchTexts(ctx: Context, s: Seq, literal: string, assume: (fact: Bool) => void): ArrayValue {
  // oxlint-disable-next-line unicorn/no-array-sort
  const [string, int] = [ctx.String.sort(), ctx.Int.sort()];
  const texts = ctx.Function.declare('#string.match ' + literal, string, int, string);
  const at = (index: Arith) => texts.call(s, index) as Seq;
  const { min, max } = matchFacts(literal);
  const { text, once } = matchForm(literal);
  const exact = exactMatch(literal);
  let length: Arith;
  if (exact && !exact.start && !exact.end) {
    let k = 0;
    const count = matchCount(ctx, s, literal, assume, ({ found, match }) => {
      assume(found.implies(at(ctx.Int.val(k++)).eq(match)));
    });
    length = count.sub(1);
  } else {
    length = ctx.Function.declare('#string.matches ' + literal, string, int).call(s) as Arith;
    assume(length.ge(0));
    if (once) assume(length.le(1));
    if (exact?.start) {
      const { found, match } = firstMatch(ctx, s, literal, assume);
      assume(found.implies(at(ctx.Int.val(0)).eq(match)));
    }
  }
  assume(length.gt(0).eq(ctx.InRe(s, regexTerm(ctx, parseRegex(literal)))));
  // An empty match can also be at the end.
  assume(min ? length.mul(min).le(s.length()) : length.le(s.length().add(1)));
  const k = ctx.Int.const('#match');
  const part = at(k);
  const facts = [s.contains(part), part.length().le(s.length()), part.length().ge(min)];
  if (max < Infinity) facts.push(part.length().le(max));
  if (text !== anything) facts.push(ctx.InRe(part, regexTerm(ctx, text)));
  if (literal === codePoint) {
    assume(length.mul(2).ge(s.length()));
    assume(
      length.gt(0).implies(
        at(ctx.Int.val(0))
          .prefixOf(s)
          .and(at(length.sub(1)).suffixOf(s)),
      ),
    );
    // Without the first half of a pair, each code unit is an element. A fact for each index would make the search for a
    // counterexample slow.
    const single = ctx.InRe(s, regexTerm(ctx, parseRegex('/^[^\\uD800-\\uDBFF]*$/')));
    assume(single.implies(length.eq(s.length())));
  }
  assume(
    ctx.ForAll(
      [k],
      k
        .ge(0)
        .and(k.lt(length))
        .implies(ctx.And(...facts)),
    ),
  );
  return { length, sort: 'string', read: (index) => ({ sort: 'string', z: at(index) }) };
}

/** Each nonempty match adds one part to split. The same prefix decomposition gives its UTF-16 length. */
export function matchLengths(
  ctx: Context,
  s: Seq,
  literal: string,
  floating: boolean,
  assume: (fact: Bool) => void,
): ArrayValue {
  const prefix: Arith[] = [];
  const count = matchCount(ctx, s, literal, assume, ({ before, after }, rest) => {
    prefix.push(rest.length().sub(before.length()).sub(after.length()));
  });
  const length = count.sub(1);
  // Later matches are abstract. Repeated reads must agree, including for a second copy from the same string.
  // oxlint-disable-next-line unicorn/no-array-sort
  const later = ctx.Function.declare(
    '#string.matchLength ' + literal,
    ctx.String.sort(),
    ctx.Int.sort(),
    ctx.Int.sort(),
  );
  function sizeAt(index: Arith) {
    const position = ctx.isIntVal(index) ? Number(index.value()) : undefined;
    if (position !== undefined && prefix[position]) return prefix[position];
    const unknown = later.call(s, index) as Arith;
    let z = ctx.If(unknown.gt(0).and(unknown.le(s.length())), unknown, ctx.Int.val(1));
    if (position === undefined) for (const [i, size] of prefix.entries()) z = ctx.If(index.eq(i), size, z);
    return z;
  }
  return {
    length,
    sort: floating ? 'float64' : 'number',
    read(index) {
      const z = sizeAt(index);
      return floating
        ? fromWhole({ valid: ctx.Bool.val(true), z, limit: Number.MAX_SAFE_INTEGER })
        : { sort: 'number', z };
    },
  };
}
