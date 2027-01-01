import { isNullable, sortParts, type Expr, type Location, type Scalar, type Sort } from './ir.js';

// These are restrictions on JavaScript numbers. They never coerce or wrap values.
// The underlying integer sort already enforces integrality and safe range.
// `sort` is that of the value, or of each element. It says nothing about null and undefined.
export function numericRefinement(
  type: string,
  name: string,
  loc: Location,
  array: boolean,
  sort?: Sort,
): Expr | undefined {
  const admitted = (operand: Expr): Expr | undefined => {
    const base = sort && sortParts(sort).base;
    if (!isNullable(sort)) return predicate(type, operand, base);
    const test = predicate(type, { kind: 'convert', target: base as Scalar, operand, loc }, base);
    if (!test) return;
    const nothing: Expr = { kind: 'literal', value: null, loc };
    const missing: Expr = { kind: 'binary', op: '==', left: operand, right: nothing, loc };
    return { kind: 'conditional', test: missing, yes: { kind: 'literal', value: true, loc }, else: test, loc };
  };
  if (!array) return admitted({ kind: 'var', name, loc });
  // Quantify only over actual elements. The same obligation is checked at calls
  // where the caller may have a wider array type.
  const index: Expr = { kind: 'var', name: '#element', loc };
  const body = admitted({ kind: 'index', name, index, loc });
  if (!body) return;
  return {
    kind: 'quantifier',
    op: 'forall',
    name: index.name,
    loc,
    lower: { kind: 'literal', value: 0, loc },
    upper: { kind: 'length', name, loc },
    body,
  };
}

const membersOf = (type: string) => type.match(/"(?:[^"\\]|\\.)*"|[^"|]+/g) ?? [];
/** The values of a literal union, from listedValues or literalValues. */
export function listed(type: string) {
  const members = membersOf(type);
  if (!members.every((text) => /^(?:["\d-]|true$|false$)/.test(text))) return;
  return members.map((text) =>
    text.endsWith('n') ? BigInt(text.slice(0, -1)) : (JSON.parse(text) as string | number | boolean),
  );
}

/** Whether a value that can be anything has one of the kinds or values of a scalar union. See `scalarUnion`. */
function oneOf(type: string, value: Expr): Expr | undefined {
  const { loc } = value;
  const tests = membersOf(type).map((text): Expr | undefined => {
    if (/^(?:number|string|bigint|boolean|symbol)$/.test(text))
      return { kind: 'test', test: 'typeof', of: text, operand: value, loc };
    if (text === 'Uint8Array') {
      // Typed arrays are objects with a numeric length. They never satisfy Array.isArray.
      const length: Expr = { kind: 'lengthOf', operand: value, loc };
      const checks: Expr[] = [
        { kind: 'test', test: 'typeof', of: 'object', operand: value, loc },
        { kind: 'test', test: 'instanceof', of: text, operand: value, loc },
        { kind: 'unary', op: '!', operand: { kind: 'test', test: 'isArray', of: 'Array', operand: value, loc }, loc },
        { kind: 'test', test: 'typeof', of: 'number', operand: length, loc },
        {
          kind: 'binary',
          op: '>=',
          left: { kind: 'convert', target: 'float64', operand: length, loc },
          right: { kind: 'literal', value: 0, floating: true, loc },
          loc,
        },
      ];
      return checks.reduce((left, right) => ({ kind: 'binary', op: '&&', left, right, loc }));
    }
    if (text === 'Date' || text === 'RegExp' || text === 'Error') {
      const object: Expr = { kind: 'test', test: 'typeof', of: 'object', operand: value, loc };
      const right: Expr = { kind: 'test', test: 'instanceof', of: text, operand: value, loc };
      return { kind: 'binary', op: '&&', left: object, right, loc };
    }
    // The type `object` of TypeScript also has functions, but not null, for which typeof gives 'object'.
    if (text === 'object' || text === 'NonCallableObject') {
      const [object, called] = ['object', 'function'].map((of): Expr => ({
        kind: 'test',
        test: 'typeof',
        of,
        operand: value,
        loc,
      })) as [Expr, Expr];
      const nothing: Expr = { kind: 'literal', value: null, loc };
      const there: Expr = { kind: 'binary', op: '!==', left: value, right: nothing, loc };
      const record: Expr = { kind: 'binary', op: '&&', left: object, right: there, loc };
      return text === 'NonCallableObject' ? record : { kind: 'binary', op: '||', left: record, right: called, loc };
    }
    if (text === 'Function') return { kind: 'test', test: 'typeof', of: 'function', operand: value, loc };
    if (text === 'Array') return { kind: 'test', test: 'isArray', of: text, operand: value, loc };
    const values = text === 'null' ? [null] : text === 'undefined' ? [undefined] : listed(text);
    if (!values) return;
    const right: Expr = { kind: 'literal', value: values[0], floating: typeof values[0] === 'number', loc };
    return { kind: 'binary', op: '===', left: value, right, loc };
  });
  if (tests.every((test) => test !== undefined))
    return tests.reduce((left, right) => ({ kind: 'binary', op: '||', left, right, loc }));
}

/** The least and the greatest element of the typed arrays with integers. The engine calls these by the name of the array. */
const elements: Record<string, [number, number]> = {
  Int8Array: [-(2 ** 7), 2 ** 7 - 1],
  Uint8Array: [0, 2 ** 8 - 1],
  Uint8ClampedArray: [0, 2 ** 8 - 1],
  Int16Array: [-(2 ** 15), 2 ** 15 - 1],
  Uint16Array: [0, 2 ** 16 - 1],
  Int32Array: [-(2 ** 31), 2 ** 31 - 1],
  Uint32Array: [0, 2 ** 32 - 1],
};

/** Whether a value is one that the type admits. */
export function predicate(type: string, value: Expr, sort: Sort | undefined): Expr | undefined {
  const { loc } = value;
  if (sort === 'unknown') return oneOf(type, value);
  const values = listed(type);
  if (values) {
    const integer = sort === 'number';
    const kind = sort && ['string', 'boolean', 'bigint'].includes(sort) ? sort : 'number';
    // Not every value has the sort, as with 'a' | 1 for a type parameter or 0.5 | 1 for an integer.
    if (sort && !values.every((one) => typeof one === kind && (!integer || Number.isSafeInteger(one)))) return;
    return values
      .map((one): Expr => {
        const right: Expr = {
          kind: 'literal',
          value: one,
          ...(typeof one === 'number' && { floating: !integer }),
          loc,
        };
        return { kind: 'binary', op: '===', left: value, right, loc };
      })
      .reduce((left, right) => ({ kind: 'binary', op: '||', left, right, loc }));
  }
  if (type === 'FiniteNumber') return { kind: 'math', method: 'isFinite', args: [value], loc };
  const floating = type === 'NormalizedFloat';
  function bound(limit: number): Expr {
    return { kind: 'literal', value: limit, floating, loc };
  }
  const element = elements[type];
  const lower: Expr = { kind: 'binary', op: '<=', left: bound(element?.[0] ?? 0), right: value, loc };
  if (type === 'NonNegativeInteger') return lower;
  const max = element ? element[1] : floating ? 1 : type === 'int' ? undefined : integerDomain(type)?.max;
  if (max === undefined) return;
  const upper: Expr = { kind: 'binary', op: '<=', left: value, right: bound(max), loc };
  return { kind: 'binary', op: '&&', left: lower, right: upper, loc };
}

export function numericSort(name: string | undefined) {
  // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- the other cases fall through; an empty default only adds a branch
  switch (name) {
    case 'int':
    case 'uint8':
    case 'uint32':
    case 'NonNegativeInteger':
      return 'number';
    case 'float32':
      return 'float32';
    case 'float64':
    case 'FiniteNumber':
    case 'NormalizedFloat':
      return 'float64';
  }
}

export function integerDomain(name: string | undefined) {
  if (numericSort(name) !== 'number') return;
  return {
    min: name === 'int' ? Number.MIN_SAFE_INTEGER : 0,
    max: name === 'uint8' ? 255 : name === 'uint32' ? 0xffffffff : Number.MAX_SAFE_INTEGER,
  };
}
