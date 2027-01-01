import { Z3_decl_kind as Op, type Arith, type BitVec, type Bool, type Context, type Expr } from 'z3-solver';
import { isHidden, isViewCells } from './ir.js';
import type { HeapField, Sort } from './ir.js';
import {
  difference,
  reference,
  type Apart,
  type ObjectTerm,
  type Place,
  type Term,
  type NullableTerm,
  type AnyTerm,
  type UnknownTerm,
} from './terms.js';

export type FieldValue = Term | NullableTerm | UnknownTerm;

/** The current value of one field in every object, or of every element of the views. Merging branches and writing a field make a new map. */
export type FieldMap = {
  sort: 'field';
  read: (object: Place) => FieldValue;
  /** Where the object has no value, for {@link Heap.unset}. */
  unset: (object: ObjectTerm) => Bool | undefined;
};
/**
 * When an object can come to exist: where `holds`, it is there with these fields, which satisfy its invariants. A result
 * of a call has one such moment, and an object that the method does not know has one for the entry and for each call.
 */
export type Moment = { holds: Bool; fields: ReadonlyMap<string, FieldMap> };
/** What the entry heap needs from the execution that owns it. */
interface Host {
  ctx: Context;
  symbol(sort: Sort, name: string): FieldValue;
  /** Equality that also tells NaN from numbers and -0 from +0. */
  same(a: FieldValue, b: FieldValue): Bool;
  select: (test: Bool, yes: FieldValue, no: FieldValue) => FieldValue;
  assume(fact: Bool): void;
  /** Whether a read can depend on the variable of a quantifier. */
  bound(): boolean;
  /** An unknown value of the declared type for every integer. */
  elements(field: HeapField): (address: Arith) => Term;
  /** What the declared type of a field says about its entry value. */
  domain(field: HeapField, value: Term | UnknownTerm): Bool | undefined;
  /** Called once for each object that is there at entry or `since` these moments, when it is first read. */
  entered(object: ObjectTerm, declared: Pick<HeapField, 'class' | 'nullable'>, since?: Moment[]): void;
}

/** The words of the objects at entry are below this one, and those of the objects made later are not. */
const half = 2 ** 31;

// The entry heap is a total function of each field, so these facts hold on
// every path. Its values for an object that is made later mean nothing, and
// `unset` says where a read could use one. Nothing here assumes that two
// references at entry are distinct.
export class Heap {
  /** The entry value of each field. */
  readonly entry = new Map<string, FieldMap>();
  /** Entry values that the method or its contract reads, for counterexamples. */
  readonly inputs: { name: string; value: FieldValue }[] = [];
  /** Entry objects by the first path that leads to them. */
  readonly objects: { name: string; value: ObjectTerm }[] = [];
  readonly null: ObjectTerm;
  /** The first cell in the backing store of each sharing view. */
  private readonly shared = new Map<number, Place>();
  /** The objects that are made while the method runs. */
  private readonly made: ObjectTerm[] = [];
  /** The objects of {@link some} and those that their fields lead to. No object made after `now` is one of them. */
  private readonly calls = new Map<number, { value: ObjectTerm; now?: boolean; since?: Moment[] }>();
  /** The private objects of the module. No reference outside the method leads to one. */
  readonly globals: { name: string; value: ObjectTerm; fixed: boolean }[] = [];
  /** The terms of {@link objects} and of null. */
  private readonly there = new Map<number, ObjectTerm>();
  /** Pairs that are distinct wherever the current path is taken, in order. */
  private distinct: readonly string[] = [];
  /** The pairs that the preconditions of the checked method separate, on every path. */
  private always: readonly string[] = [];
  /** Z3 can use the number of a term again after the last reference to it, so these stay. */
  private readonly terms = new Map<number, Expr>();
  private count = 0;
  /** The integers whose value a precondition states, by the number of their term. */
  private readonly values = new Map<number, bigint>();

  constructor(
    private readonly host: Host,
    readonly fields: HeapField[],
    /** How many parameters the method has. Counterexamples number the inputs after them. */
    private readonly params: number,
    /** Whether a call can return an object that it made. Then a reference can lead to one that no list here has. */
    readonly foreign = false,
  ) {
    this.null = this.reference('null');
    this.there.set(this.id(this.null), this.null);
    for (const field of fields) this.entry.set(field.name, this.arbitrary(field));
  }

  private reference(name: string): ObjectTerm {
    return { sort: 'object', z: reference(this.host.ctx, name, this.count) };
  }

  /** An object that is there at entry. Any two of these can be the same object. */
  object(name: string, type?: string, nullable = false): ObjectTerm {
    const value = this.reference('object' + ++this.count);
    if (!nullable) this.host.assume(this.isNull(value).not());
    this.enter(name, value, { class: type, nullable });
    return value;
  }

  private enter(name: string, value: ObjectTerm, declared: Pick<HeapField, 'class' | 'nullable'>) {
    this.objects.push({ name, value });
    this.there.set(this.id(value), value);
    if (this.made.length) this.older(value);
    this.host.entered(value, declared);
  }

  private older({ z }: ObjectTerm) {
    this.host.assume((z as BitVec<32>).ult(half));
  }

  /**
   * One that is there at entry, one that the method makes, or a new one of a call. A call returns it `now`, or it can be
   * from any time.
   */
  some(declared: Pick<HeapField, 'class' | 'nullable'>, since: Moment[], now = false): ObjectTerm {
    const value = this.reference('object' + ++this.count);
    if (!declared.nullable) this.host.assume(this.isNull(value).not());
    this.returned(value, declared, { since, now });
    return value;
  }

  // The entry map has the fields that a new object of a call got there. An object in such a field is as old as its holder.
  private returned(
    value: ObjectTerm,
    declared: Pick<HeapField, 'class' | 'nullable'>,
    { now, since }: { now?: boolean; since?: Moment[] } = {},
  ) {
    this.calls.set(this.id(value), { value, now, since });
    // No call that can run an override gets a private object, so none returns one.
    for (const global of this.globals) this.host.assume(value.z.neq(global.value.z));
    if (since) this.host.entered(value, declared, since);
  }

  /** Make an object without any field. It is not one that is there at entry, whenever that one is first read. */
  make(shared?: Place): ObjectTerm {
    if (!this.made.length) for (const object of this.there.values()) this.older(object);
    const object: ObjectTerm = { sort: 'object', z: this.host.ctx.BitVec.val(half + this.made.length, 32) };
    this.made.push(object);
    if (shared) this.shared.set(this.id(object), shared);
    for (const { value, now } of this.calls.values()) if (now) this.host.assume(value.z.neq(object.z));
    return object;
  }

  /** Make a private object of the module, with the fields that nothing changes. */
  global(name: string, fields: [string, Term][]) {
    const value = this.make();
    this.globals.push({ name, value, fixed: fields.length > 0 });
    for (const [field, constant] of fields) this.entry.set(field, this.write(this.entry.get(field)!, value, constant));
  }

  /** Where the object is a private one of the module, or one of those with fixed fields. */
  isGlobal(object: ObjectTerm, fixed = false) {
    return this.among(
      object,
      this.globals.flatMap((global) => (global.fixed || !fixed ? global.value : [])),
    );
  }

  /** The preconditions of the checked method say that the term has this value. */
  state(z: Arith, value: bigint) {
    this.values.set(this.id({ z }), value);
  }

  /** The difference of two integers, if the preconditions determine it. */
  difference(a: Arith, b: Arith) {
    return difference(a, b, this.values);
  }

  /** A conditional reference could select a sharing view on just one branch. */
  knownStorage(view: ObjectTerm) {
    return (
      !this.shared.size || this.there.has(this.id(view)) || this.made.some((object) => object.z.eqIdentity(view.z))
    );
  }

  /** The element of a view at an index inside it. */
  element(view: ObjectTerm, index: Arith): Place {
    const parent = this.shared.get(this.id(view));
    if (parent) return this.element(parent, parent.index!.add(index));
    const value = this.difference(index, this.host.ctx.Int.val(0));
    return { ...view, index: value === undefined ? index : this.host.ctx.Int.val(value) };
  }

  private start(view: ObjectTerm) {
    return (this.entry.get('#view start')!.read({ sort: 'object', z: view.z }) as Term).z as Arith;
  }

  /** Where no element of one view is an element of the other. */
  disjoint(a: ObjectTerm, b: ObjectTerm) {
    const [x, y] = [a, b].map((view) => ({ start: this.start(view), size: this.size(view) }));
    const before = (p: typeof x, q: typeof x) => p!.start.add(p!.size).le(q!.start);
    return this.host.ctx.Or(before(x, y), before(y, x), x!.size.eq(0), y!.size.eq(0));
  }

  /** The length of a view, which never changes. */
  size(view: ObjectTerm) {
    return (this.entry.get('length')!.read(view) as Term).z as Arith;
  }

  /** The name of the fact that two views are {@link disjoint}. */
  storage(a: ObjectTerm, b: ObjectTerm) {
    return 'storage ' + this.pair(a, b);
  }

  /**
   * Whether two terms certainly name the same place. A write without a key changes every entry of the map, and one
   * without an index every element of a new view, whose buffer no other view has.
   */
  private same(a: Place, b: Place) {
    if (!a.z.eqIdentity(b.z) || (a.key && b.key && !a.key.z.eqIdentity(b.key.z))) return false;
    return !a.index || !b.index || this.difference(a.index, b.index) === 0n;
  }

  /** Where two terms name the same place. */
  private equal(a: Place, b: Place): Bool {
    if (a.key && b.key) {
      const equal = this.host.same(a.key, b.key);
      return a.z.eqIdentity(b.z) ? equal : a.z.eq(b.z).and(equal);
    }
    if (!a.index || !b.index) return a.z.eq(b.z);
    if (a.z.eqIdentity(b.z)) return a.index.eq(b.index);
    return this.start(a).add(a.index).eq(this.start(b).add(b.index));
  }

  /**
   * Whether two terms that do not name the same place are distinct ones wherever the current path is taken. An index
   * outside its view is an error of its own, so an element of a view is in no view that is disjoint from it.
   */
  private apart(a: Place, b: Place, distinct = this.distinct): boolean {
    if (a.key?.sort === 'object' && b.key?.sort === 'object' && this.apart(a.key, b.key, distinct)) return true;
    if (!(a.index && b.index) && a.z.eqIdentity(b.z)) return false;
    if (a.index && b.index && a.z.eqIdentity(b.z)) return !!this.difference(a.index, b.index);
    // Two views can be distinct objects with one buffer, but element() has already followed any shared view to its backing store.
    if (distinct.includes(a.index && b.index ? this.storage(a, b) : this.pair(a, b))) return true;
    const isMade = ({ z }: ObjectTerm) => this.made.some((object) => object.z.eqIdentity(z));
    const isThere = (object: ObjectTerm) => this.there.has(this.id(object));
    return (isMade(a) && (isThere(b) || isMade(b))) || (isMade(b) && isThere(a));
  }

  /** Where the object is one of these, or undefined if it is none. */
  among(object: ObjectTerm, objects: ObjectTerm[]): Bool | undefined {
    const possible = objects.filter((other) => other.z.eqIdentity(object.z) || !this.apart(other, object));
    return possible.length ? this.host.ctx.Or(...possible.map((other) => other.z.eq(object.z))) : undefined;
  }

  /** Where a read of the field finds no value, or undefined if it always finds one. */
  unset(map: FieldMap, object: ObjectTerm): Bool | undefined {
    const id = this.id(object);
    // A result has its fields, like an object that is there at entry. The solver does not know that it is no object of
    // another class, which lacks them.
    if (!this.made.length || this.there.has(id) || this.calls.has(id)) return;
    const { ctx } = this.host;
    const arms = this.arms(object);
    if (!arms) return map.unset(object);
    const { test } = arms;
    const [a, b] = [arms.yes, arms.no].map((arm) => this.unset(map, arm));
    const never = ctx.Bool.val(false);
    return a || b ? ctx.If(test, a ?? never, b ?? never) : undefined;
  }

  /** The two places that a branch chose between, if a call can return an object that no list here has. */
  private arms(object: Place) {
    if (!this.foreign || !this.host.ctx.isApp(object.z) || object.z.decl().kind() !== Op.Z3_OP_ITE) return;
    const [test, yes, no] = object.z.children() as [Bool, ObjectTerm['z'], ObjectTerm['z']];
    return { test, yes: { ...object, z: yes }, no: { ...object, z: no } };
  }

  private id({ z }: { z: Expr }) {
    const id = z.id();
    if (!this.terms.has(id)) this.terms.set(id, z);
    return id;
  }

  /** The name of a pair of references, in either order. */
  pair(a: ObjectTerm, b: ObjectTerm) {
    return [this.id(a), this.id(b)].toSorted((x, y) => x - y).join('/');
  }

  /** Assume for every later read that these pairs are distinct. */
  separate(pairs: readonly string[] = []) {
    this.distinct = this.always = [...new Set([...this.always, ...pairs])].toSorted();
  }

  /**
   * Read with the knowledge that these pairs are distinct. A read then skips the writes that cannot
   * reach it, before the solver sees them. The caller must use the values only where that holds.
   */
  within<R>(pairs: readonly string[] | undefined, run: () => R): R {
    if (!pairs?.length) return run();
    const outer = this.distinct;
    this.distinct = [...new Set([...outer, ...pairs])].toSorted();
    try {
      return run();
    } finally {
      this.distinct = outer;
    }
  }

  /** What {@link within} needs to read a value again where the current path is taken. */
  get known() {
    return this.distinct;
  }

  isNull(object: ObjectTerm) {
    return object.z.eq(this.null.z);
  }

  /**
   * A map that can have any value of the declared type in each object. It is the map at entry, or with `shown`
   * the one at the start of an iteration, which needs a check of that type at every write. `shown` gets the
   * scalar values that are read from the objects in {@link objects}. A field that has a value `before` keeps one.
   */
  arbitrary(field: HeapField, shown?: [string, AnyTerm][], before?: FieldMap): FieldMap {
    const { host } = this;
    const seen: { object: Place; value: FieldValue }[] = [];
    // A quantifier needs the elements as a function of the address. Other reads get constants, which are simpler.
    let elements: ((place: Place) => Term) | undefined;
    const dense = field.name === '#dense element';
    const records = this.fields.some((f) => f.name === '#dense element' && f.sort === 'object');
    const record =
      records &&
      !isHidden(field.name) &&
      !field.keys &&
      !field.refinement &&
      ['float64', 'boolean', 'string', 'bigint'].includes(field.sort);
    const cells = (): ((place: Place) => Term) => {
      const { ctx } = host;
      // Quantified record reads need two functions: an array and index give
      // an identity, and that identity determines the record's field value.
      if (dense && records) {
        const refs = ctx.Function.declare(
          '#records' + ++this.count,
          ctx.BitVec.sort(32),
          ctx.Int.sort(),
          ctx.BitVec.sort(32),
        );
        return (place) => ({ sort: 'object', z: refs.call(place.z as BitVec<32>, place.key!.z as Arith) });
      }
      if (record) {
        const sort =
          field.sort === 'float64'
            ? ctx.Float.sort64()
            : field.sort === 'boolean'
              ? ctx.Bool.sort()
              : field.sort === 'string'
                ? ctx.String.sort()
                : ctx.Int.sort();
        const get = ctx.Function.declare('#recordField' + ++this.count, ctx.BitVec.sort(32), sort);
        return (place) => ({ sort: field.sort, z: get.call(place.z as BitVec<32>) }) as Term;
      }
      // For a dense scalar array, pair an arbitrary integer index with the
      // 32-bit owner. Even masked out-of-bounds keys have distinct addresses.
      const at = host.elements(field);
      return (place) =>
        at(
          dense
            ? (place.key!.z as Arith).mul(2 ** 32).add(host.ctx.BV2Int(place.z as BitVec<32>, false))
            : this.start(place).add(place.index!),
        );
    };
    const link = ({ object, value }: (typeof seen)[number]) => host.assume(host.same(value, elements!(object)));
    const read = (object: Place): FieldValue => {
      const known = seen.find((other) => this.same(other.object, object));
      if (known) return known.value;
      if ((dense ? object.key : record || (object.index && isViewCells(field.name))) && host.bound()) {
        if (!elements) {
          elements = cells();
          for (const entry of seen) if (!dense || entry.object.key) link(entry);
        }
        return elements(object);
      }
      // Each arm tells when an object in its field can come to exist. A read of null is an error of its own.
      const arms = this.arms(object);
      if (arms) {
        const isNull = ({ z }: Place) => z.eqIdentity(this.null.z);
        if (isNull(arms.yes)) return read(arms.no);
        if (isNull(arms.no)) return read(arms.yes);
        return host.select(arms.test, read(arms.yes), read(arms.no));
      }
      // The name of a field that the lowering made up means nothing to the reader.
      const key = object.index && host.ctx.isIntVal(object.index) ? String(object.index.value()) : field.name;
      const owner = isHidden(key) ? undefined : this.objects.find(({ value }) => value.z.eqIdentity(object.z))?.name;
      const name = (owner ?? 'object') + '.' + key;
      const value =
        field.sort === 'object'
          ? this.reference('object' + ++this.count)
          : host.symbol(
              field.sort,
              owner && !shown ? 'p' + (this.params + this.inputs.length) : 'unnamed' + this.count++,
            );
      // One object has one value for each field.
      for (const other of seen)
        if (!this.apart(other.object, object, this.always))
          host.assume(this.equal(other.object, object).implies(host.same(other.value, value)));
      seen.push({ object, value });
      if (elements && (!dense || object.key)) link({ object, value });
      if (value.sort === 'object') {
        if (!field.nullable) host.assume(this.isNull(value).not());
        if (!shown && this.foreign && !this.there.has(this.id(object)))
          this.returned(value, field, this.calls.get(this.id(object)));
        else if (!shown) this.enter(name, value, field);
      } else if (owner) {
        if (shown) shown.push([name + ' (iteration start)', value]);
        else this.inputs.push({ name, value });
      }
      const domain = value.sort !== 'nullable' && host.domain(field, value);
      if (domain) host.assume(domain);
      // A map with a key has an entry.
      const size = !shown && field.keys && this.entry.get('#map size');
      if (size && value.sort === 'boolean')
        host.assume(value.z.implies(((size.read({ sort: 'object', z: object.z }) as Term).z as Arith).ge(1)));
      return value;
    };
    return { sort: 'field', read, unset: before?.unset ?? ((object) => this.among(object, this.made)) };
  }

  // A chain of writes would otherwise be read again for every later branch.
  private memo<T>(read: (object: Place) => T): (object: Place) => T {
    const values = new Map<string, T>();
    return (object) => {
      const key = [
        this.id(object),
        ...[object.index, object.key?.z].map((z) => z && this.id({ z })),
        ...this.distinct,
      ].join(' ');
      if (!values.has(key)) values.set(key, read(object));
      return values.get(key)!;
    };
  }

  write(map: FieldMap, object: Place, value: FieldValue): FieldMap {
    const read = this.memo((other) =>
      this.same(other, object)
        ? value
        : this.apart(other, object)
          ? map.read(other)
          : this.host.select(this.equal(other, object), value, map.read(other)),
    );
    // Every element of a view and every entry of a map has a value.
    if (object.index || object.key) return { sort: 'field', read, unset: map.unset };
    const unset = this.memo((other) => {
      if (other.z.eqIdentity(object.z)) return;
      const missing = map.unset(other);
      return this.apart(other, object) ? missing : missing?.and(other.z.neq(object.z));
    });
    return { sort: 'field', read, unset };
  }

  /** Write `count` elements of a view from this place on. Each value belongs to an offset from there. */
  fill(map: FieldMap, to: Place, count: Arith, value: (offset: Arith) => FieldValue): FieldMap {
    const read = this.memo((other) => {
      const same = other.z.eqIdentity(to.z);
      if (!same && this.apart(other, to)) return map.read(other);
      const address = same ? other.index! : this.start(other).add(other.index!).sub(this.start(to));
      const offset = address.sub(to.index!);
      return this.host.select(offset.ge(0).and(offset.lt(count)), value(offset), map.read(other));
    });
    return { sort: 'field', read, unset: map.unset };
  }

  /** Give each element of an array from an index on the one at another index. */
  move(map: FieldMap, array: ObjectTerm, from: Arith, source: (index: Arith) => Arith): FieldMap {
    const read = this.memo((other) => {
      if (this.apart(other, array)) return map.read(other);
      const index = other.key!.z as Arith;
      const moved = map.read({ ...other, key: { sort: 'number', z: source(index) } });
      return this.host.select(other.z.eq(array.z).and(index.ge(from)), moved, map.read(other));
    });
    return { sort: 'field', read, unset: map.unset };
  }

  /** `apart` has the distinct pairs of each side, whose value is used only if that side is taken. */
  merge(test: Bool, yes: FieldMap, no: FieldMap, apart: Apart = {}): FieldMap {
    const decided = (pairs?: readonly string[]) => apart.exact && pairs?.every((pair) => this.distinct.includes(pair));
    const merged = <T>(of: (map: FieldMap) => T, select: (a: T, b: T) => T): T => {
      if (decided(apart.yes)) return of(yes);
      if (decided(apart.no)) return of(no);
      return select(
        this.within(apart.yes, () => of(yes)),
        this.within(apart.no, () => of(no)),
      );
    };
    const { ctx, select } = this.host;
    const never = ctx.Bool.val(false);
    const read = this.memo((object) =>
      merged(
        (map) => map.read(object),
        (a, b) => select(test, a, b),
      ),
    );
    const unset = this.memo((object) =>
      merged(
        (map) => map.unset(object),
        (a, b) => (a ?? b) && ctx.If(test, a ?? never, b ?? never),
      ),
    );
    return { sort: 'field', read, unset };
  }
}
