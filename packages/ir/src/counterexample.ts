import { captureInputs, replayArrays, replayWitnesses } from './replay-arrays.js';
import { type Arith, type Bool, type Context, type IntNum, type Model } from 'z3-solver';
import { type Coll } from './collections.js';
import * as fp from './float64.js';
import { showGeneric } from './generics.js';
import {
  arrayName,
  elementName,
  identities,
  isArray,
  isCollection,
  isNullable,
  presenceOf,
  sourceNames,
  unionOf,
  withIndexes,
} from './ir.js';
import { holdsPair } from './shapes.js';
import type { When } from './ir.js';
import { quote, showString } from './strings.js';
import { listed } from './numeric-refinement.js';
import { isDate, tags, timeOf, type AnyTerm, type ObjectTerm, type Term } from './terms.js';

import type { Problem, Query } from './answer.js';
/** Whether the tag has one of the values, given the tag as a counterexample shows it. */
const shows = ({ sort, values }: When, tag: string) =>
  isNullable(sort)
    ? tag !== 'null' && tag !== 'undefined'
    : // An array is the only object in its union. See `arrayUnion`.
      sort === 'unknown'
      ? tag.startsWith('object ')
      : listed(values)!.some(
          (value) =>
            (typeof value === 'string' ? quote(value.split('').map((c) => c.charCodeAt(0))) : String(value)) === tag,
        ) ||
        (tag === '-0' && listed(values)!.includes(0));

function display(ctx: Context, model: Model, term: AnyTerm | Coll): string {
  if (term.sort === 'unknown') {
    const evaluated = (z: Arith) => (model.eval(z, true) as IntNum).value();
    const tag = tags[Number(evaluated(term.tag))]!;
    if (tag === 'undefined' || tag === 'null') return tag;
    const view = term.views[tag];
    if (view) return display(ctx, model, view) + (tag === 'bigint' ? 'n' : '');
    if (tag === 'object' && ctx.isTrue(model.eval(isDate(term), true)))
      return `new Date(${fp.displayFloat(ctx, model, timeOf(term).z)})`;
    return `${tag} ${term.identity ? evaluated(term.identity) : ''}`.trim();
  }
  if (term.sort === 'nullable') {
    if (ctx.isTrue(model.eval(term.null, true))) return 'null';
    return !term.value || ctx.isTrue(model.eval(term.undefined, true)) ? 'undefined' : display(ctx, model, term.value);
  }
  if (term.sort === 'string') return showString(ctx, model, term.z);
  if (term.sort === 'number' && term.negativeZero && ctx.isTrue(model.eval(term.negativeZero, true))) return '-0';
  const x = term.z;
  if (ctx.isFP(x)) return fp.displayFloat(ctx, model, x);
  const v = model.eval(x, true);
  if (term.sort === 'generic' && ctx.isIntVal(v)) return showGeneric(v.value());
  if (ctx.isIntVal(v)) return v.value().toString();
  // oxlint-disable-next-line typescript/no-base-to-string -- Z3 expressions define toString
  const text = v.toString();
  // A term with a quantifier that the model does not decide.
  return text.startsWith('(') ? 'unknown' : text;
}

/** The fields of an object as text. A nested object has fields of its own. */
type Fields = Map<string, string | Fields>;

function setField(fields: Fields, [key, ...rest]: string[], value: string) {
  if (!rest.length) return void fields.set(key!, value);
  const inner = (fields.get(key!) as Fields | undefined) ?? new Map();
  fields.set(key!, inner);
  setField(inner, rest, value);
}

const showFields = (fields: Fields): string => {
  const values = [...fields].map(([key, value]) => [key, typeof value === 'string' ? value : showFields(value)]);
  // An array with a fixed length. No object has a field with such a name.
  return fields.has('0')
    ? `[${values.map(([, value]) => value).join(', ')}]`
    : `{ ${values.map(([key, value]) => `${key}: ${value}`).join(', ')} }`;
};

// Print at most this many array cells in a counterexample.
export const CELLS = 8;

/** The name of an array in a counterexample. An array in a union with scalars has the name of its parameter. */
export const shownArray = (name: string) => unionOf(arrayName(name)) ?? arrayName(name);

/** Describe both the original model and any simpler one with the same source names and replay data. */
export function counterexample(ctx: Context, problem: Problem, q: Query, captureReplay?: boolean) {
  const { fn, args } = problem;
  // A method can have other names with a number, such as `this.elements.1`.
  const pairs = [...(fn.records ?? []), ...(fn.object ? [fn.object] : [])].some((r) => holdsPair(r.sort));
  const written = (name: string) => (pairs ? withIndexes(name) : name);
  const inSource = ({ cells, witness, counterexample, ...rest }: ReturnType<typeof describe>) => {
    const model = Object.fromEntries(Object.entries(counterexample).map(([name, value]) => [written(name), value]));
    if (cells.size) replayArrays.set(model, cells);
    if (witness) replayWitnesses.set(model, witness);
    // Only synthetic alias flags can mean two object parameters are identical.
    // A real field may also have a name such as alias.a.b.
    if (
      !q.hint &&
      q.kind === 'postcondition' &&
      problem.firstAlias !== undefined &&
      !fn.params.some((p) => p.name === 'this' || p.name === 'alias')
    ) {
      for (const { name } of fn.params.slice(problem.firstAlias)) {
        if (counterexample[name] !== 'true') continue;
        const parts = name.split('.');
        if (parts.length !== 3) continue;
        const [, a, b] = parts;
        if (![a, b].every((id) => fn.params.some((p) => p.name === id && p.sort === 'object'))) continue;
        return {
          ...rest,
          counterexample: model,
          hint: `The model uses the same object for ${a} and ${b}. Handle that case, or write @requires !Object.is(${a}, ${b}) if callers always pass distinct objects`,
        };
      }
    }
    return { ...rest, counterexample: model };
  };
  const describe = (model: Model) => {
    const complete = new Map<string, readonly string[]>();
    // Objects are different unless a line says otherwise.
    const distinct = (i: number) =>
      problem.firstAlias !== undefined &&
      i >= problem.firstAlias &&
      !ctx.isTrue(model.eval((args[i] as Term).z as Bool, true));
    const counterexample = Object.fromEntries(
      fn.params.flatMap(({ name, sort, range, set }, i) =>
        sort === 'object' || (range && range.min === range.max) || distinct(i)
          ? []
          : [
              [
                problem.arrays.has(name)
                  ? shownArray(name) +
                    (set || fn.records?.some((r) => r.map && r.name === arrayName(name)) ? '.size' : '.length')
                  : isCollection(sort)
                    ? name + '.size'
                    : name,
                display(ctx, model, args[i]!),
              ],
            ],
      ),
    );
    for (const [i, { name, nullable }] of fn.params.entries())
      if (nullable && ctx.isTrue(model.eval(problem.heap!.isNull(args[i] as ObjectTerm), true))) {
        for (const key of Object.keys(counterexample))
          if (key.replace('alias.', '').split('.').includes(name)) delete counterexample[key];
        counterexample[name] = nullable;
      }
    // A field that the object does not have.
    for (const { name, when } of fn.params)
      if (when && (!(when.tag in counterexample) || !shows(when, counterexample[when.tag]!)))
        delete counterexample[name];
    // A length can be any value, even for a function. Follow the terms so a local alias
    // still shows the input name, and stop before reads after the failure.
    const names = new Map(args.map((arg, i) => [arg, fn.params[i]!.name]));
    for (const earlier of problem.queries) {
      if (earlier === q) break;
      if (!('lengthRead' in earlier) || !earlier.lengthRead) continue;
      const { value, length, path } = earlier.lengthRead;
      const name = names.get(value);
      if (!name || !Object.hasOwn(counterexample, name) || !ctx.isTrue(model.eval(path, true))) continue;
      const key = name + '.length';
      names.set(length, key);
      counterexample[key] = display(ctx, model, length);
    }
    // An array that is missing has no elements. One that is there shows them, so it needs no other line.
    const without = new Set<string>();
    for (const { name, sort, when } of fn.params) {
      const array = arrayName(name);
      const nil = isArray(sort) ? counterexample[presenceOf(array)] : undefined;
      // Another value of a union with an array is shown under the name of the parameter already.
      const other = when?.sort === 'unknown' && !!nil && !shows(when, nil);
      if (nil === 'null' || nil === 'undefined' || other) without.add(array);
    }
    for (const array of without) {
      const name = shownArray(array);
      counterexample[name] = counterexample[presenceOf(array)]!;
      delete counterexample[name + '.length'];
      delete counterexample[name + '.size'];
    }
    for (const { name } of fn.params) if (name === presenceOf(sourceNames(name))) delete counterexample[name];
    for (const { name, object } of fn.params)
      if (object && /^(?:true|false)$/.test(counterexample[name]!)) counterexample[name] = '{…}';
    const records = new Map<string, Fields[]>();
    const objects: { at: string; id: string; fields: Fields }[] = [];
    for (const [array, name] of problem.inputs) {
      if (without.has(arrayName(name))) continue;
      const length = Number(display(ctx, model, { sort: 'number', z: array.length }));
      const cell = (k: number) => display(ctx, model, array.read(ctx.Int.val(k)));
      // Long arrays list only the cells read on the failing path. A quantifier in the path, such as the range
      // of uint8 elements, can stay open in the model, so only a path that is false counts as another one.
      const cells = new Set<number>(length <= CELLS ? Array(length).keys() : []);
      for (const read of length <= CELLS ? [] : problem.reads) {
        if (read.array !== array || ctx.isFalse(model.eval(read.path, true))) continue;
        const k = Number(display(ctx, model, { sort: 'number', z: read.index }));
        if (Number.isInteger(k) && k >= 0 && k < length) cells.add(k);
      }
      if (name === identities(arrayName(name))) {
        if (!problem.touched.has(name)) continue;
        const fields = [...problem.inputs].filter(([, other]) => other.startsWith(arrayName(name) + '[].'));
        for (const k of cells)
          objects.push({
            at: elementName(name, String(k)),
            id: cell(k),
            fields: new Map(
              fields.map(([from, own]) => [own.split('[]')[1]!, display(ctx, model, from.read(ctx.Int.val(k)))]),
            ),
          });
        continue;
      }
      if (length <= CELLS) {
        const values = [...cells].map(cell);
        const [own, path] = name.split('[].') as [string, string?];
        const root = shownArray(own);
        // Each field of an array of records is an array of its own.
        if (path && !records.has(root))
          records.set(
            root,
            values.map((): Fields => new Map()),
          );
        // An element has no value for a field that its tag excludes.
        const input = path ? fn.params.find((p) => p.name === name) : undefined;
        const has = (when: When | undefined, k: number): boolean => {
          const tagged = when && [...problem.inputs].find(([, other]) => other === when.tag)?.[0];
          if (!tagged) return true;
          const outer = fn.params.find((p) => p.name === when.tag)!.when;
          return has(outer, k) && shows(when, display(ctx, model, tagged.read(ctx.Int.val(k))));
        };
        // An object that is there shows its fields.
        const there = (value: string) => !!input?.object && /^(?:true|false)$/.test(value);
        if (path)
          records.get(root)!.forEach((fields, k) => {
            if (has(input?.when, k) && !there(values[k]!)) setField(fields, path.split('.'), values[k]!);
          });
        if (!path) complete.set(written(root), values);
        counterexample[root] = '[' + (path ? records.get(root)!.map(showFields) : values).join(', ') + ']';
        continue;
      }
      for (const k of [...cells].toSorted((a, b) => a - b).slice(0, CELLS))
        counterexample[elementName(unionOf(name) ?? name, String(k))] = cell(k);
      if (cells.size > CELLS) counterexample[elementName(unionOf(name) ?? name, '…')] = '…';
    }
    // Elements are different objects unless a line says otherwise.
    type Element = (typeof objects)[number];
    const same = (a: Element, b: Element) =>
      a.id === b.id && [...a.fields].every(([field, value]) => (b.fields.get(field) ?? value) === value);
    for (const [i, one] of objects.entries()) {
      const other = objects.slice(0, i).find((o) => same(o, one));
      if (other) counterexample[`${other.at} === ${one.at}`] = 'true';
    }
    // Of elements with different types, the first can be equal to the second and the second to the third, but
    // the first not to the third. No objects are like that.
    const impossible = objects.some((b) => {
      const equal = objects.filter((o) => same(o, b));
      return equal.some((a) => equal.some((c) => !same(a, c)));
    });
    for (const [key, value] of q.state ?? []) counterexample[sourceNames(key)] = display(ctx, model, value);
    const whole = fn.object?.nil && q.result ? display(ctx, model, q.result) : undefined;
    // What can be a scalar has the kind before the number of the object.
    const none =
      whole === 'null' || whole === 'undefined' || (fn.object?.nil === 'unknown' && !/^(object|function)/.test(whole!));
    q.fields?.forEach((value, i) => {
      const field = fn.fields![i];
      if (field.payload && counterexample['$result.ok'] === 'false') return;
      // Without an object, its fields have no values.
      if (none) return;
      const shown = display(ctx, model, value);
      // Whether there is an array. Another result has no name for it.
      if (fn.missing) {
        if (!/^(?:true|false)$/.test(shown)) counterexample.$result = shown;
      } else counterexample['$result.' + field.name] = shown;
    });
    // Identities say which object a method returns.
    if (q.result && q.result.sort !== 'object') {
      let key = '$result';
      while (Object.hasOwn(counterexample, key)) key = '$' + key;
      counterexample[key] = !fn.object || none ? display(ctx, model, q.result) : '{…}';
    }
    for (const { dateSetter, literalArguments, loc, interrupted } of problem.guardedCalls) {
      if (!ctx.isTrue(model.eval(interrupted, false))) continue;
      let key = '$throw';
      while (Object.hasOwn(counterexample, key)) key = '$' + key;
      const reason = literalArguments ? 'if the stack is full' : 'while evaluating an argument or if the stack is full';
      counterexample[key] =
        `${dateSetter} at line ${loc.line} may throw ${reason}. On this path the Date keeps its previous time`;
    }
    // Inputs are concrete only when every array is a fully printed parameter.
    const partial = [...problem.arrays.values()].some(
      (array) => !problem.inputs.has(array) || !Object.hasOwn(counterexample, shownArray(problem.inputs.get(array)!)),
    );
    const abstract = problem.hasFreshSymbols || partial || impossible || fn.params.some((p) => p.range);
    const witness = captureReplay && problem.inputs.size ? captureInputs(ctx, model, problem, CELLS) : undefined;
    return { cells: complete, witness, counterexample, ...(abstract ? { abstract: true } : {}) };
  };
  return { describe, inSource, written };
}
