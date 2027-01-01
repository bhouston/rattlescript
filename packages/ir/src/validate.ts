// Checks that lowering produced well-formed code, before the engine reads it. It also reads the code that the engine
// skips, such as the statements after a `return`. The engine itself rejects an operation that it has no meaning for.
import { instantiateSort } from './generics.js';
import {
  collectionParts,
  declaredName,
  elementSort,
  arrayOf,
  isGeneric,
  sortParts,
  isArray,
  isCollection,
  numberFormats,
  resultField,
  type Expr,
  type ExternalCall,
  type Fn,
  type Location,
  type Param,
  type Sort,
  type Stmt,
} from './ir.js';
import { resultArrays } from './shapes.js';

type AnySort = Param['sort'];
/** What each name stands for. The sort is undefined where only the engine can tell. */
type Scope = Map<string, AnySort | undefined>;

/** A mistake of the lowering, at the source of the code that it lowered. */
class Malformed extends Error {
  constructor(
    readonly loc: Location,
    message: string,
  ) {
    super(message);
  }
}
const refuse = (loc: Location, message: string): never => {
  throw new Malformed(loc, message);
};

/** The engine has one encoding for both kinds of floats, and the codes of a type parameter include `undefined`. */
const encoding = (sort: AnySort) => {
  if (sort === 'float32') return 'float64';
  const base = isArray(sort) || isCollection(sort) ? undefined : sortParts(sort).base;
  return base && isGeneric(base) ? base : sort;
};
const agree = (a: AnySort | undefined, b: AnySort | undefined) => !a || !b || encoding(a) === encoding(b);

const numbers = new Set(['length', 'indexOf', 'lastIndexOf', 'search', 'split().length']);
const tests = new Set(['test', 'includes', 'startsWith', 'endsWith']);
const texts = new Set<string>([
  ...numberFormats,
  'charAt',
  'slice',
  'substr',
  'substring',
  'replace',
  'replaceAll',
  'replaceCapture',
  'replaceBy',
  'replaceAllBy',
  'repeat',
  'padStart',
  'padEnd',
  'reverseCodePoints',
  'trim',
  'trimStart',
  'trimEnd',
  'toLowerCase',
  'toUpperCase',
  'toLocaleLowerCase',
  'toLocaleUpperCase',
  'normalize',
  'match',
  'afterMatch',
  'String',
  'radixText',
  'fromCharCode',
  'fromCodePoint',
  'decodeURIComponent',
  'encodeURIComponent',
  'quote',
]);

class Validator {
  /** What an unlabeled jump can leave here. */
  private jumps = { break: false, continue: false };
  /** The arrays that can change. The engine keeps them with the locals, and looks there first. */
  private readonly held = new Set<string>();
  /** The results of calls to functions that were refused earlier. Only their names are known. */
  private readonly open: string[] = [];
  /** A refused call can also supply an unnamed result, for example the array in f().slice(2). */
  private missingCallee = false;

  constructor(
    private readonly functions: ReadonlyMap<string, Fn>,
    private readonly fn: Fn,
  ) {}

  run() {
    const { fn } = this;
    const scope: Scope = new Map();
    for (const { name, sort } of fn.params) {
      if (scope.has(name)) refuse(fn.loc, `Parameter ${name} is declared twice`);
      scope.set(name, sort);
    }
    for (const name of fn.presenceChoices ?? []) {
      if (!name.startsWith('#has:') || scope.has(name)) refuse(fn.loc, 'Invalid field presence choice');
      scope.set(name, 'boolean');
    }
    for (const { name, fields } of fn.globals ?? []) {
      for (const [, value] of fields) this.expr(value, new Map());
      scope.set(name, 'object');
    }
    for (const { expr } of fn.invariants ?? []) this.test(expr, new Map([['this', 'object']]));
    for (const e of fn.requires) this.test(e, scope);
    if (fn.decreases) this.expr(fn.decreases, scope);
    for (const { object, field } of fn.preserves ?? []) {
      this.expr(object, scope);
      this.field(field, object.loc);
    }
    for (const { contract } of fn.callbackObligations ?? []) this.contract(contract);
    // Nothing runs the body of a trusted function, unless it says which fields a call can change.
    const end = fn.trusted && !fn.expanded ? scope : this.block(fn.body, scope);
    for (const { result, expr, exit = [] } of fn.ensures) {
      for (const name of exit) this.named(scope, name, expr.loc);
      // The guarantees of a method can read the snapshots at the start of its body.
      const after = new Map(fn.heap ? end : scope);
      this.results(after, result, fn);
      if (!after.has(result) || !fn.arrayResult) after.set(result, fn.sort);
      this.test(expr, after);
    }
  }

  /** The names for the parts of a result. */
  private results(scope: Scope, result: string, { fields, ...fn }: Fn, types = {}) {
    for (const { name, sort } of fields ?? []) scope.set(resultField(result, name), instantiateSort(sort, types));
    for (const { name, sort } of resultArrays(fn)) scope.set(result + name, instantiateSort(sort, types));
  }

  private contract({ input, requires, ensures }: NonNullable<Fn['callbackContract']>) {
    const scope: Scope = new Map([[input, 'bigint']]);
    for (const e of requires) this.test(e, scope);
    for (const e of ensures) this.test(e, new Map(scope).set('result', 'bigint'));
  }

  private field(name: string, loc: Location): Sort {
    const field = this.fn.heap?.find((other) => other.name === name);
    return field?.sort ?? refuse(loc, `Unknown field ${name}`);
  }

  private named(scope: Scope, name: string, loc: Location, what = 'variable') {
    if (!scope.has(name) && !this.open.some((bind) => name.startsWith(bind))) refuse(loc, `Unknown ${what} ${name}`);
    return scope.get(name);
  }

  private array(scope: Scope, name: string, loc: Location) {
    const sort = this.named(scope, name, loc, 'array');
    if (sort && !isArray(sort)) refuse(loc, `${name} is no array`);
    return sort as Extract<AnySort, `${string}[]`> | undefined;
  }

  private element(scope: Scope, name: string, loc: Location) {
    const sort = this.array(scope, name, loc);
    return sort && elementSort(sort);
  }

  private collection(scope: Scope, name: string, loc: Location) {
    const sort = this.named(scope, name, loc, 'collection');
    if (!sort || !isCollection(sort)) return refuse(loc, `${name} is no Map or Set`);
    return { sort, ...collectionParts(sort) };
  }

  /** Check an expression whose value goes where only this sort does. */
  private expect(e: Expr, sort: AnySort | undefined, scope: Scope, what: string) {
    const given = this.expr(e, scope);
    if (!agree(given, sort)) refuse(e.loc, `Expected ${sort} for ${what}, got ${given}`);
  }

  private test(e: Expr, scope: Scope) {
    this.expect(e, 'boolean', scope, 'a condition');
  }

  /** Check statements in a scope of their own, and return it. */
  private block(body: Stmt[], outer: Scope): Scope {
    const scope = new Map(outer);
    for (const stmt of body) this.statement(stmt, scope);
    // The engine gives an outer name the value of an inner one with the same name, so nothing may read it again.
    for (const stmt of body) if (stmt.kind === 'const' || stmt.kind === 'let') outer.delete(stmt.name);
    return scope;
  }

  /** Check statements that a jump can leave in these ways. */
  private within(jumps: Validator['jumps'], body: Stmt[], scope: Scope) {
    const outer = this.jumps;
    this.jumps = jumps;
    this.block(body, scope);
    this.jumps = outer;
  }

  private statement(s: Stmt, scope: Scope): void {
    const { fn } = this;
    switch (s.kind) {
      case 'external':
        this.external(s, scope);
        return;
      case 'const':
      case 'let': {
        const sort = this.expr(s.expr, scope);
        if (sort && isArray(sort)) {
          if (s.kind === 'let' || s.expr.kind === 'fresh') this.held.add(s.name);
          else if (this.held.delete(s.name) && scope.has(s.name))
            refuse(s.loc, `${s.name} is declared twice, and only one of them can change`);
        }
        scope.set(s.name, sort);
        return;
      }
      case 'assign': {
        const sort = this.named(scope, s.name, s.loc);
        this.expect(s.expr, sort, scope, s.name);
        return;
      }
      case 'lemma':
        this.expr(s.expr, scope);
        return;
      case 'assert':
        this.test(s.expr, scope);
        return;
      case 'write': {
        this.expr(s.object, scope);
        for (const e of [s.index, s.count, s.from?.object, s.from?.index]) if (e) this.expr(e, scope);
        if (s.reordered) this.expect(s.reordered, 'number', scope, 'an array length');
        for (const e of s.moved ? [s.moved.from, s.moved.offset] : []) this.expect(e, 'number', scope, 'an index');
        // Nothing reads the entries of a map with another type, which have no field.
        const hidden = s.field.startsWith('#') && !fn.heap?.some(({ name }) => name === s.field);
        const sort = hidden ? undefined : this.field(s.field, s.loc);
        if (s.value) this.expect(s.value, sort, scope, `the field ${s.field}`);
        return;
      }
      case 'return':
        this.returned(s, scope);
        return;
      case 'yield':
        this.returned(s, scope);
        return;
      case 'while': {
        const head = () => {
          // The engine drops a guessed invariant that it cannot evaluate.
          for (const e of s.invariants) this.test(e, scope);
          this.expr(s.decreases, scope);
          this.test(s.test, scope);
        };
        head();
        const jumps = { break: true, continue: true };
        this.within(jumps, s.body, scope);
        this.within(jumps, s.update, scope);
        // The next pass reads the names that the last one leaves.
        head();
        return;
      }
      case 'if':
        this.test(s.test, scope);
        for (const body of [s.yes, s.else]) {
          const inner = this.block(body, scope);
          // The engine names an array that cannot change for the whole function. A choice between two arrays makes
          // each in the branch that needs it, and reads them after both.
          for (const stmt of body) {
            if (stmt.kind !== 'const' || this.held.has(stmt.name)) continue;
            const sort = inner.get(stmt.name);
            if (sort ? isArray(sort) : this.open.length) scope.set(stmt.name, sort);
          }
        }
        return;
      case 'throw':
      case 'start':
        for (const e of s.values) this.expr(e, scope);
        return;
      case 'try':
        for (const body of [s.body, s.catch, s.finally]) if (body) this.block(body, scope);
        return;
      case 'switch':
        this.within({ ...this.jumps, break: true }, s.body, scope);
        return;
      case 'wait':
        for (const name of [...s.names, ...s.kept]) this.named(scope, name, s.loc);
        for (const e of [...s.facts, ...(s.after ?? [])]) this.test(e, scope);
        return;
      case 'break':
      case 'continue':
        if (!this.jumps[s.kind]) refuse(s.loc, `A ${s.kind} has nothing to leave`);
        return;
      default: {
        const { kind, loc } = s as Stmt;
        refuse(loc, `Unknown kind of statement ${kind}`);
      }
    }
  }

  private returned(
    { kind, expr, fields = [], loc }: Extract<Stmt, { kind: 'return' | 'assert' | 'yield' }>,
    scope: Scope,
  ) {
    const { fn } = this;
    const sort = this.expr(expr, scope);
    const sorts = fields.map((e) => this.expr(e, scope));
    // A return of a generator only ends its body.
    if (fn.generator && kind === 'return') return;
    const wanted = sort && isArray(sort) ? fn.arrayResult : fn.sort;
    if (!agree(sort, wanted ?? fn.sort)) refuse(expr.loc, `Expected ${wanted ?? fn.sort} for the result, got ${sort}`);
    // The sorts of what a refused function gives are not known.
    if (this.open.length || (this.missingCallee && [sort, ...sorts].includes(undefined))) return;
    const isList = (one: AnySort | undefined) => !!one && isArray(one);
    const parts = [
      [sorts.filter((one) => !isList(one)), (fn.fields ?? []).map((field) => field.sort)],
      [[sort, ...sorts].filter(isList), resultArrays(fn).map((array) => array.sort)],
    ];
    for (const [given, declared] of parts)
      if (given!.length !== declared!.length || given!.some((one, i) => !agree(one, declared![i])))
        refuse(
          loc,
          `Expected ${declared!.join(', ') || 'nothing'} for the parts of the result, got ${given!.join(', ')}`,
        );
  }

  private external({ spec, receiver, args, date, guard, loc }: ExternalCall, scope: Scope): AnySort | undefined {
    this.guard(guard, scope, loc);
    for (const field of spec.fields) this.named(scope, receiver + '.' + field, loc, 'receiver field');
    if (args.length > spec.params.length || spec.params.slice(args.length).some(({ optional }) => !optional))
      // The one argument of a method that gives an array is the length.
      if (!isArray(spec.sort as AnySort)) refuse(loc, `Incorrect argument count for ${spec.name}`);
    args.forEach((e, i) => this.expect(e, spec.params[i]?.sort, scope, `an argument of ${spec.name}`));
    if (date) this.expr(date, scope);
    return spec.sort === 'void' ? undefined : spec.sort;
  }

  private guard(names: string[] | undefined, scope: Scope, loc: Location) {
    for (const name of names ?? []) this.named(scope, name, loc, 'condition');
  }

  private call(e: Extract<Expr, { kind: 'call' }>, scope: Scope): AnySort | undefined {
    const callee = this.functions.get(e.name);
    const inner = e.indices?.length ? new Map(scope) : scope;
    for (const { name, value } of e.indices ?? []) inner.set(name, this.expr(value, scope));
    const name = declaredName(e.name);
    const types = e.types ?? {};
    // More arguments are values that the callee does not read.
    if (callee && e.args.length < callee.params.length) refuse(e.loc, `Incorrect argument count for ${name}`);
    e.args.forEach((arg, i) => {
      const param = callee?.params[i];
      const whole = !!param && (isArray(param.sort) || isCollection(param.sort));
      const given =
        arg.kind === 'var' && (whole || !param) ? this.named(inner, arg.name, arg.loc) : this.expr(arg, inner);
      // An array parameter also takes the entries of a local Map or Set.
      if (!param || (isArray(param.sort) && given && isCollection(given))) return;
      if (!agree(given, instantiateSort(param.sort, types)))
        refuse(arg.loc, `Expected ${param.sort} for ${param.name} of ${name}, got ${given}`);
    });
    for (const given of Object.values(e.functions ?? {})) {
      if ('parameter' in given) this.parameter(given.parameter, e.loc);
      else this.expr(given.body, new Map([...inner, ...given.params.map((p) => [p.name, p.sort] as const)]));
    }
    if (e.bind) {
      if (callee) this.results(scope, e.bind, callee, types);
      else this.open.push(e.bind);
    }
    // The engine says that the callee has no proof.
    if (!callee) {
      this.missingCallee = true;
      return;
    }
    return instantiateSort(callee.arrayResult ?? callee.sort, types);
  }

  /** A parameter that is a function. */
  private parameter(name: string, loc: Location) {
    if (!this.fn.functions?.[name]) refuse(loc, `Unknown function parameter ${name}`);
  }

  /** Check an expression, and return the sort of its value if that is known here. */
  private expr(e: Expr, scope: Scope): AnySort | undefined {
    const { loc } = e;
    const all = (list: Expr[]) => list.map((x) => this.expr(x, scope));
    switch (e.kind) {
      case 'external':
        return this.external(e, scope);
      case 'symbol':
        return 'unknown';
      case 'literal':
        if (e.value === null) return 'null';
        if (typeof e.value === 'number') return e.floating ? 'float64' : 'number';
        return typeof e.value as 'bigint' | 'boolean' | 'string' | 'undefined';
      case 'convert':
        this.expr(e.operand, scope);
        return e.target;
      case 'coerce':
        this.expr(e.operand, scope);
        return e.to;
      case 'test':
        if (e.operand) this.expr(e.operand, scope);
        return 'boolean';
      case 'lengthOf':
        this.expr(e.operand, scope);
        return 'unknown';
      case 'elementOf':
        this.expr(e.operand, scope);
        this.expect(e.index, 'number', scope, 'an index');
        return 'unknown';
      case 'date':
        this.expr(e.operand, scope);
        if ('args' in e) all(e.args);
        return e.of === 'made' ? undefined : 'float64';
      case 'var': {
        this.guard(e.guard, scope, loc);
        const sort = this.named(scope, e.name, loc);
        if (sort && (isArray(sort) || isCollection(sort))) refuse(loc, `${e.name} is no single value`);
        return sort;
      }
      case 'binary': {
        const [left, right] = all([e.left, e.right]);
        if (/^(?:[=!]==?|[<>]=?|is)$/.test(e.op)) return 'boolean';
        if (/^(?:&&|\|\|)$/.test(e.op)) return left === 'boolean' && right === 'boolean' ? left : undefined;
        return /^(?:[-+*/%]|\*\*)$/.test(e.op) && left && right && agree(left, right) ? encoding(left) : undefined;
      }
      case 'unary': {
        const sort = this.expr(e.operand, scope);
        return e.op === '-' ? sort : e.op === '~' ? 'number' : e.op.startsWith('!') ? 'boolean' : undefined;
      }
      case 'conditional': {
        this.test(e.test, scope);
        const [yes, no] = [e.yes, e.else].map((x) => this.expr(x, new Map(scope)));
        // Code that a user wrote can lead to two sorts, and the engine has a message for it.
        return agree(yes, no) ? (yes ?? no) : undefined;
      }
      case 'binding': {
        const value = this.expr(e.value, scope);
        const inner = new Map(scope).set(e.name, value);
        if (e.check) this.test(e.check.expr, inner);
        return this.expr(e.body, inner);
      }
      case 'length':
        this.array(scope, e.name, loc);
        return 'number';
      case 'index':
        this.expect(e.index, 'number', scope, 'an index');
        return this.element(scope, e.name, loc);
      case 'read':
        this.guard(e.guard, scope, loc);
        this.named(scope, e.name + '.' + (e.spec.lengthField ?? 'length'), loc);
        all([e.offset, ...(e.littleEndian ? [e.littleEndian] : [])]);
        return 'number';
      case 'math': {
        const sorts = all(e.args);
        if (e.spread) this.expr(e.spread, scope);
        if (/^(?:is|within)/.test(e.method)) return 'boolean';
        if (e.method === 'BigInt') return 'bigint';
        if (e.quotient) return 'number';
        return e.method !== 'Number' && (!sorts.length || sorts[0] === 'float64') ? 'float64' : undefined;
      }
      case 'quantifier':
        for (const x of [e.lower, e.upper]) this.expect(x, 'number', scope, 'a bound');
        this.test(e.body, new Map(scope).set(e.name, 'number'));
        return 'boolean';
      case 'increase':
        this.expect(e.operand, 'bigint', scope, 'the input of a callback');
        if (e.contract) this.contract(e.contract);
        return 'bigint';
      case 'string':
        all(e.args);
        if (e.spread) this.expr(e.spread, scope);
        if (e.method === 'codePointAt') return 'number|undefined';
        if (numbers.has(e.method)) return 'number';
        return tests.has(e.method) ? 'boolean' : texts.has(e.method) ? 'string' : undefined;
      case 'call':
        return this.call(e, scope);
      case 'iterate': {
        const element = this.element(scope, e.name, loc);
        const inner: Scope = new Map(scope).set(e.element, element);
        if (e.position) inner.set(e.position, 'number');
        if (e.key) this.expr(e.key, scope);
        if (e.method === 'map' || e.method === 'flatMap') {
          const body = this.expr(e.body, inner);
          const wanted = e.sort && (e.method === 'map' ? elementSort(e.sort) : e.chunkLength ? 'number' : e.sort);
          // `Promise.all` waits for calls whose results nothing reads.
          if (!e.waits && !agree(body, wanted)) refuse(e.body.loc, `Expected ${wanted} for an element, got ${body}`);
          return e.sort;
        }
        this.test(e.body, inner);
        if (e.method === 'filter') return e.sort;
        if (e.method === 'every' || e.method === 'some') return 'boolean';
        return e.method.endsWith('Index') ? 'number' : undefined;
      }
      case 'reduce': {
        const sort = this.expr(e.init, scope);
        const state: Scope = new Map(scope).set(e.acc, sort);
        if (e.position) state.set(e.position, 'number');
        for (const x of e.invariants) this.test(x, state);
        if (e.upper) this.expect(e.upper, 'number', scope, 'a count');
        this.expect(e.body, sort, state.set(e.element, this.element(scope, e.name, loc)), 'the accumulator');
        return sort;
      }
      case 'apply':
        all(e.args);
        // The other names are a field of a type parameter and the number of a new object.
        // A function that gets an array has the array in its name, as in `f, 0 xs`.
        if (!/^[.#]/.test(e.name)) this.parameter(e.name.split(', ')[0]!, loc);
        return e.sort;
      case 'record':
        all(e.values);
        if (!e.elements) return e.sort;
        this.array(scope, e.elements, loc);
        return `${e.sort}[]`;
      case 'array': {
        if (!e.of) return this.array(scope, e.name, loc);
        const { key, value } = this.collection(scope, e.name, loc);
        if (e.of === 'identity') return 'bigint[]';
        const element = e.of === 'key' ? key : value;
        return element && arrayOf(element as Exclude<Sort, 'object'>);
      }
      case 'filled':
        this.expect(e.length, 'number', scope, 'an array length');
        this.expect(e.value, elementSort(e.sort), scope, 'a fill value');
        return e.sort;
      case 'heapArray':
        this.expect(e.object, 'object', scope, 'an array reference');
        if (
          this.field('length', loc) !== 'number' ||
          !e.cells.startsWith('#array cells') ||
          this.field(e.cells, loc) !== elementSort(e.sort)
        )
          refuse(loc, 'Expected matching array length and element fields');
        return e.sort;
      case 'rowCopy':
        this.expect(e.length, 'number', scope, 'a row length');
        this.expect(e.identity, 'bigint', scope, 'a row identity');
        return e.sort;
      case 'elements':
      case 'fresh':
        for (const x of e.values) this.expect(x, elementSort(e.sort), scope, 'an element');
        return e.sort;
      case 'join':
        for (const x of e.arrays) this.expect(x, e.sort, scope, 'a part of an array');
        return e.sort;
      case 'slice':
        for (const x of [e.from, e.to]) if (x) this.expect(x, 'number', scope, 'a position');
        return this.array(scope, e.name, loc);
      case 'count':
        this.expr(e.array, scope);
        return 'number';
      case 'joined':
        this.expr(e.array, scope);
        this.expect(e.separator, 'string', scope, 'a separator');
        return 'string';
      case 'chunks': {
        const stride = this.expr(e.stride, scope);
        if (stride !== 'number' && stride !== 'float64') this.expect(e.stride, 'number', scope, 'a stride');
        this.array(scope, e.name, loc);
        return 'number[]';
      }
      case 'sorted': {
        const sort = this.array(scope, e.name, loc);
        return e.values ? sort : 'number[]';
      }
      case 'pick':
        this.array(scope, e.at, loc);
        return this.array(scope, e.name, loc);
      case 'matchLengths':
        this.expect(e.operand, 'string', scope, 'a text');
        return e.floating ? 'float64[]' : 'number[]';
      case 'matches':
        this.expect(e.operand, 'string', scope, 'a text');
        return 'string[]';
      case 'segments':
        this.expect(e.operand, 'string', scope, 'a text');
        return 'unknown[]';
      case 'parts':
        this.expect(e.operand, 'string', scope, 'a text');
        this.expect(e.separator, 'string', scope, 'a separator');
        if (e.limit && this.expr(e.limit, scope) !== 'float64') this.expect(e.limit, 'number', scope, 'a limit');
        return 'string[]';
      case 'keys':
        all(e.checks);
        if (e.valuesOf) this.array(scope, e.valuesOf, loc);
        return e.valuesOf ? 'unknown[]' : 'string[]';
      case 'truncate':
        this.expect(e.length, 'number', scope, 'an array length');
        return this.array(scope, e.name, loc);
      case 'push':
      case 'store': {
        const element = this.element(scope, e.name, loc);
        if (e.kind === 'store') this.expect(e.index, 'number', scope, 'an index');
        for (const x of e.kind === 'push' ? e.values : [e.value]) this.expect(x, element, scope, 'an element');
        return scope.get(e.name);
      }
      case 'sequence':
        all(e.args);
        return 'bigint';
      case 'size':
        this.collection(scope, e.name, loc);
        return 'number';
      case 'has':
      case 'get': {
        const { key, value } = this.collection(scope, e.name, loc);
        this.expect(e.key, key, scope, 'a key');
        return e.kind === 'has' ? 'boolean' : value;
      }
      case 'collection':
        return e.sort;
      case 'update': {
        const { sort, key, value } = this.collection(scope, e.name, loc);
        if (e.key) this.expect(e.key, key, scope, 'a key');
        if (e.value) this.expect(e.value, value, scope, 'an entry');
        return sort;
      }
      case 'null':
        return 'object';
      case 'new':
        if (e.shared) {
          this.expect(e.shared.object, 'object', scope, 'a backing store');
          this.expect(e.shared.index, 'number', scope, 'a view offset');
        }
        return 'object';
      case 'field':
        this.expect(e.object, 'object', scope, 'an object');
        if (e.index) this.expr(e.index, scope);
        return this.field(e.field, loc);
      default: {
        const { kind } = e as Expr;
        return refuse(loc, `Unknown kind of expression ${kind}`);
      }
    }
  }
}

/** The first mistake in each function that is not well formed. */
export function validate(functions: Fn[], known: Fn[] = functions): Map<Fn, Location & { message: string }> {
  const named = new Map(known.map((fn) => [fn.name, fn]));
  const found = new Map<Fn, Location & { message: string }>();
  for (const fn of functions) {
    try {
      if (named.get(fn.name) !== fn) refuse(fn.loc, `${fn.name} is declared twice`);
      new Validator(named, fn).run();
    } catch (error) {
      if (!(error instanceof Malformed)) throw error;
      found.set(fn, {
        ...error.loc,
        message: `VerifyScript produced malformed code for ${declaredName(fn.name)}: ${error.message}. This is a bug in VerifyScript, so nothing is proved. Please report it at https://github.com/bhouston/verifyscript/issues`,
      });
    }
  }
  return found;
}
