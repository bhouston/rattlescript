import type { Context, Model } from 'z3-solver';
import type { Problem } from './answer.js';
import { modelFloat } from './float64.js';
import { arrayName, identities, isArray, isCollection, isGeneric, sortParts } from './ir.js';
import { holdsPair } from './shapes.js';
import { modelStringUnits } from './strings.js';
import type { AnyTerm } from './terms.js';

// Keep the complete cells for generated tests separate from the display text.
export const replayArrays = new WeakMap<Record<string, string>, Map<string, readonly string[]>>();

export type ReplayScalar = number | string | boolean | bigint | null | undefined;
export type ReplayRecord = Record<string, ReplayScalar>;
export type ReplayInput = ReplayScalar | ReplayRecord[] | ReplayScalar[];
type Witness = { reason: string } | { structured: ReplayInput[]; shrinkable: boolean; bindings: Map<string, string> };
export const replayWitnesses = new WeakMap<Record<string, string>, Witness>();

const unknown = Symbol('unknown');
function read(ctx: Context, model: Model, value: AnyTerm): ReplayScalar | typeof unknown {
  if (value.sort === 'nullable') {
    const nil = model.eval(value.null, true);
    if (ctx.isTrue(nil)) return null;
    const absent = model.eval(value.undefined, true);
    if (ctx.isTrue(absent)) return undefined;
    if (!ctx.isFalse(nil) || !ctx.isFalse(absent) || !value.value) return unknown;
    return read(ctx, model, value.value);
  }
  if (value.sort === 'float64') return modelFloat(ctx, model, value.z) ?? unknown;
  if (value.sort === 'string') {
    const units = modelStringUnits(ctx, model, value.z);
    return Array.isArray(units) ? String.fromCharCode(...units) : unknown;
  }
  if (value.sort === 'boolean') {
    const flag = model.eval(value.z, true);
    return ctx.isTrue(flag) ? true : ctx.isFalse(flag) ? false : unknown;
  }
  if (value.sort !== 'number' && value.sort !== 'bigint') return unknown;
  const n = model.eval(value.z, true);
  if (!ctx.isIntVal(n)) return unknown;
  if (value.sort === 'bigint') return n.value();
  if (value.negativeZero && n.value() === 0n) {
    const negative = model.eval(value.negativeZero, true);
    if (ctx.isTrue(negative)) return -0;
    if (!ctx.isFalse(negative)) return unknown;
  }
  return Number.isSafeInteger(Number(n.value())) ? Number(n.value()) : unknown;
}

// The original input terms are available only until the solver releases its model.
// Reassemble one dense array from its field columns and identity column.
export function captureInputs(ctx: Context, model: Model, problem: Problem, limit: number): Witness {
  const { fn, args } = problem;
  const incomplete = { reason: 'incomplete-model' };
  const unsupported = { reason: 'unsupported-input' };
  const aliases = { reason: 'unknown-aliasing' };
  const structured: ReplayInput[] = [];
  const bindings = new Map<string, string>();
  const columns = new Map([...problem.inputs].map(([a, name]) => [name, a]));
  const roots = new Set([...columns.keys()].map(arrayName));
  // The model has no general representation for shared array references.
  if (roots.size !== 1) return aliases;
  const [root] = roots;
  const entry = fn.records?.find((r) => r.name === root);
  if (fn.records && (fn.records.length !== 1 || !entry?.array || entry.map || entry.nil)) return unsupported;
  const fields = entry?.sort;
  if (
    fields &&
    (!Array.isArray(fields) ||
      holdsPair(fields) ||
      fields.some(
        (f) => typeof f.sort !== 'string' || f.collection || f.array || f.optional || f.when || f.indexed || f.nil,
      ))
  )
    return unsupported;
  let shrinkable = true;
  const raw: ReplayScalar[] = [];
  const records: ReplayRecord[] = [];
  let arrayIndex: number | undefined;
  for (const [i, p] of fn.params.entries()) {
    if (p.object || p.set || p.class || p.when || isCollection(p.sort)) return unsupported;
    if (p.refinement || p.range || p.cases) shrinkable = false;
    if (!isArray(p.sort)) {
      if (isGeneric(sortParts(p.sort).base)) return unsupported;
      const arg = args[i]!;
      if (arg.sort === 'collection') return unsupported;
      const value = read(ctx, model, arg);
      if (value === unknown) return incomplete;
      bindings.set(p.name, 'inputs[' + structured.length + ']');
      structured.push(value);
      continue;
    }
    if (arrayIndex === undefined) {
      arrayIndex = structured.length;
      structured.push(fields ? records : raw);
    }
    const column = columns.get(p.name);
    if (!column) return incomplete;
    const size = model.eval(column.length, true);
    if (!ctx.isIntVal(size) || size.value() < 0n || size.value() > BigInt(limit)) return incomplete;
    const length = Number(size.value());
    const array = 'inputs[' + arrayIndex + ']';
    if (p.name === identities(root!)) {
      bindings.set(p.name, array);
      continue;
    }
    const field = fields?.find((f) => root + '[].' + f.name === p.name);
    if (fields && !field) return unsupported;
    if (field?.refinement || field?.cases) shrinkable = false;
    bindings.set(p.name, field ? array + '.map(row => row[' + JSON.stringify(field.name) + '])' : array);
    for (let k = 0; k < length; k++) {
      const value = read(ctx, model, column.read(ctx.Int.val(k)));
      if (value === unknown) return incomplete;
      if (field) (records[k] ??= Object.create(null) as ReplayRecord)[field.name] = value;
      else raw.push(value);
    }
  }
  if (fields) {
    const name = identities(root!);
    const ids = columns.get(name);
    if (!ids || !fields.length || records.some((row) => fields.some((f) => !Object.hasOwn(row, f.name))))
      return incomplete;
    // The verifier compares the identity and all fields. An untouched identity
    // column never constrained the violation, so use distinct records then.
    if (problem.touched.has(name)) {
      const seen = new Map<bigint, ReplayRecord[]>();
      for (const [k, row] of records.entries()) {
        const id = read(ctx, model, ids.read(ctx.Int.val(k)));
        if (typeof id !== 'bigint') return aliases;
        const group = seen.get(id) ?? [];
        const previous = group.find((other) => fields.every((f) => Object.is(row[f.name], other[f.name])));
        if (previous) records[k] = previous;
        else seen.set(id, [...group, row]);
      }
    }
  }
  return { structured, bindings, shrinkable };
}

function scalar(value: ReplayScalar): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'bigint') return String(value) + 'n';
  if (Object.is(value, -0)) return '-0';
  return String(value);
}

// Bind each object once, including repeated references. Computed keys keep
// "__proto__" a plain data property even in the emitted object literal.
export function renderInputs(inputs: ReplayInput[]): string {
  const rows = inputs.flat().filter((v): v is ReplayRecord => v !== null && typeof v === 'object');
  const aliases = new Set(rows.filter((row, i) => rows.indexOf(row) !== i));
  const names = new Map<ReplayRecord, string>();
  const declarations: string[] = [];
  const item = (v: ReplayScalar | ReplayRecord) => {
    if (v === null || typeof v !== 'object') return scalar(v);
    const old = names.get(v);
    if (old) return old;
    const props = Object.entries(v).map(([key, x]) => '[' + JSON.stringify(key) + ']: ' + scalar(x));
    const literal = '{' + props.join(', ') + '}';
    if (!aliases.has(v)) return literal;
    const name = 'row' + names.size;
    names.set(v, name);
    declarations.push('const ' + name + ' = ' + literal + ';');
    return name;
  };
  const args = inputs.map((v) => (Array.isArray(v) ? '[' + v.map(item).join(', ') + ']' : scalar(v)));
  const array = '[' + args.join(', ') + ']';
  return declarations.length ? '(() => { ' + declarations.join(' ') + ' return ' + array + '; })()' : array;
}
