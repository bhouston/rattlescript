import type { TypeArguments } from './generics.js';
// 'number' is the original exact safe-integer sort. Float32 values
// are represented by binary64 terms constrained to the binary32 subset.
// 'object' is a reference or null. Only method-lowering.ts produces it.
// 'unknown' is any JavaScript value. It already admits null and undefined.
export type Sort = Scalar | Generic | 'object' | 'unknown' | Nullable;
export type Scalar = 'bigint' | 'number' | 'boolean' | 'float64' | 'float32' | 'string';
/** The kinds of values that have a text. Every number is a `float64` where the sort is 'unknown'. */
export type Kind = Scalar | 'null' | 'undefined';
/**
 * The values of a type parameter, such as `<T>`. If its constraint leaves out null, undefined or every number, the sort
 * says so, as in `<T without null, undefined>`.
 */
export type Generic = `<${string}>`;
export function isGeneric(sort: string | undefined): sort is Generic {
  return !!sort?.startsWith('<') && sort.endsWith('>');
}
export function excluded(sort: Generic): string[] {
  return / without (.*)>$/.exec(sort)?.[1]!.split(', ') ?? [];
}
/** The sort of the input that says whether there is an array. Of any value, `Array.isArray` says so. */
export type Presence = Nullable | 'unknown';
type Nil = 'null' | 'undefined' | 'null|undefined';
/** A scalar that can also be null or undefined, such as `number|null`. An expression without a scalar, such as `null`, has no base. */
export type Nullable = Nil | `${Scalar | Generic}|${Nil}`;
export function isNullable(sort: string | undefined): sort is Nullable {
  return /(?:^|\|)(?:null|undefined)$/.test(sort ?? '');
}
/** A sort whose values have no single encoding. */
export type Mixed = Nullable | Generic | 'unknown';
export const isMixed = (sort: string | undefined): sort is Mixed =>
  sort === 'unknown' || isNullable(sort) || isGeneric(sort);
/** What a sort admits besides its base. */
export function sortParts(sort: Sort): { base?: Exclude<Sort, Nullable>; null: boolean; undefined: boolean } {
  const parts = sort.split('|');
  const base = parts.find((part) => !isNullable(part)) as Exclude<Sort, Nullable> | undefined;
  return { ...(base && { base }), null: parts.includes('null'), undefined: parts.includes('undefined') };
}
export function nullable(base: Sort | undefined, nil: { null: boolean; undefined: boolean }): Sort {
  if (base === 'unknown') return base;
  return [base, nil.null && 'null', nil.undefined && 'undefined'].filter(Boolean).join('|') as Sort;
}
export const numberFormats = ['toFixed', 'toExponential', 'toPrecision'] as const;
/** The forms of `s.normalize(form)`, with the default first. */
export const normalForms: readonly string[] = ['NFC', 'NFD', 'NFKC', 'NFKD'];
export type StringMethod =
  // args[0] is the number, and args[1] the digits. Only toFixed always has it.
  | (typeof numberFormats)[number]
  | 'length'
  | 'index'
  | 'charAt'
  | 'charCodeAt'
  | 'codePointAt'
  | 'indexOf'
  | 'includes'
  | 'startsWith'
  | 'endsWith'
  | 'slice'
  | 'substr'
  | 'substring'
  | 'replace'
  | 'replaceAll'
  // A global replacement callback surrounding a single capture with args[1] and args[2].
  | 'replaceCapture'
  // The same with the text that a callback gives, in which a `$` has no meaning. A pattern of `replaceAllBy` is a text.
  | 'replaceBy'
  | 'replaceAllBy'
  // args[2] is the literal index of the part that is read, or -1 for the last one.
  | 'split'
  // The number of parts.
  | 'split().length'
  | 'lastIndexOf'
  | 'at'
  | 'repeat'
  | 'padStart'
  | 'padEnd'
  | 'reverseCodePoints'
  | 'trim'
  | 'trimStart'
  | 'trimEnd'
  | 'toLowerCase'
  | 'toUpperCase'
  // args[1] is a literal language tag, or '' for the language of the host.
  | 'toLocaleLowerCase'
  | 'toLocaleUpperCase'
  // args[2] is a literal with the language tag and the options.
  | 'localeCompare'
  // args[1] is a literal form, if the call has one.
  | 'normalize'
  | 'test'
  | 'search'
  // The text of the first match of a pattern, or '' without a match, and the text after it, which is '' without a match.
  // `it.next()` of a `matchAll` has both, for a pattern without ^ and $ that is never empty. A callback of `replace` has
  // the first one, also for a pattern whose match is not known exactly.
  | 'match'
  | 'afterMatch'
  // String(x) of a number or bigint; args[0] is the number.
  | 'String'
  | 'radixText'
  | 'fromCharCode'
  | 'fromCodePoint'
  | 'decodeURIComponent'
  | 'encodeURIComponent'
  /** The text of `JSON.stringify` for a string. */
  | 'quote';
/** Whether a `math` method is `Number(x)` of a bigint or `BigInt(x)` of a number. */
export const isConversion = (method: string) => method === 'Number' || method === 'BigInt';
export type ArraySort = `${Scalar | Generic | 'unknown'}[]` | `(${Nullable})[]`;
export function isArray(sort: Param['sort'] | undefined): sort is ArraySort {
  return !!sort?.endsWith('[]');
}
export function arrayOf(element: Exclude<Sort, 'object'>): ArraySort {
  return isNullable(element) ? `(${element})[]` : `${element}[]`;
}
export function elementSort(sort: ArraySort): Exclude<Sort, 'object'> {
  return sort.replace(/^\(?(.*?)\)?\[\]$/, '$1') as Exclude<Sort, 'object'>;
}

/**
 * The parameter that an array belongs to. An array of records is one array for each leaf field, all of one length and
 * named by the path of the field, such as `xs[].price`.
 */
export const arrayName = (name: string) => name.split('[]')[0]!;
/** The array that has a number for each object in an array of records. No field has this name. */
export const identities = (name: string) => name + '[]#id';
/** An `apply` of this name is the number of a new object, of which nothing is known. */
export const newObject = '#object';
/** How the source reads an element: `xs[i]`, or `xs[i].price` in an array of records. */
export const elementName = (name: string, index: string) =>
  name.includes('[]') ? name.replace(/\[\](#id$)?/, () => `[${index}]`) : `${name}[${index}]`;

// A JS Map or Set with scalar keys compared by SameValueZero. A value is a scalar or null or undefined. Parameters are
// readonly. Locals start empty and can leave through a return. A Set parameter is an array instead, see Param.
type CollectionKey = Scalar | `${Scalar}|${Nil}`;
export type CollectionSort = `Map<${CollectionKey},${string}>` | `Set<${CollectionKey}>`;
export function isCollection(sort: Param['sort'] | undefined): sort is CollectionSort {
  return !!sort && (sort.startsWith('Map<') || sort.startsWith('Set<'));
}
export function collectionParts(sort: CollectionSort): { key: Sort; value?: Sort } {
  const [key, value] = sort.slice(4, -1).split(',') as Sort[];
  return { key: key!, ...(value && { value }) };
}

/** A source position in the original input. */
export interface Location {
  /** Path or diagnostic source identifier. */
  file: string;
  /** One-based line number. */
  line: number;
  /** One-based column number. */
  column: number;
}
/** Compares two places in one file. A negative number says that the first one is before the other. */
export const byPlace = (a: Location, b: Location) => a.line - b.line || a.column - b.column;
/** An error or an obligation that the verifier could not establish. */
export interface Diagnostic extends Location {
  /** Description of the problem or failed obligation. */
  message: string;
  /** Contracts that this error in a separate declaration prevents the verifier from checking. */
  affected?: (Location & {
    /** The qualified name of the function or method with the contract. */
    name: string;
  })[];
  /** Label of the failing postcondition, when named in the source. */
  clause?: string;
  /** True when a model may describe an unreachable state, for example after a loop. */
  abstract?: boolean;
  /** Model values keyed by name and formatted as strings, when available. */
  counterexample?: Record<string, string>;
  /** Names in `counterexample` that this failure does not depend on. It happens for every value of these inputs. */
  irrelevant?: string[];
  /** What to check for a possible alias, unusual floating-point values or a narrower type. */
  hint?: string;
}
/** What the solver could not establish, for code that treats some failures differently. Never read it from the message. */
export type FailureKind =
  | 'inconclusive'
  | 'division-by-zero'
  | 'index-out-of-bounds'
  | 'integer-conversion'
  | 'precondition'
  | 'infeasible-inputs'
  | 'postcondition'
  | 'code-unit-conversion'
  | 'code-unit'
  | 'assertion'
  | 'needed-integer'
  | 'overflow'
  | 'too-long'
  | 'other';
/** The wording of the kinds that an isolated projection can turn into another. */
export const failed = { postcondition: 'Postcondition failed', assertion: 'Assertion failed' };
/** A diagnostic inside the verifier. `analyze` removes the kind from its report. */
export interface ProofDiagnostic extends Diagnostic {
  /** Present on every failure from the solver, and absent on code that never reached it. */
  kind?: FailureKind;
  /** The obligation that an inconclusive attempt was checking, for retries such as integer widening. */
  obligation?: FailureKind;
  /** The function whose precondition failed. */
  callee?: string;
  /** Diagnostic before appending the list of lines, for source remapping. */
  loopMessage?: string;
  /** The loops that need an invariant. Their lines end the message. */
  loops?: Location[];
}

/** Attach loop locations after mapping them into the coordinate system of the diagnostic. */
export function withLoopLines(d: ProofDiagnostic, loops: Location[]): ProofDiagnostic {
  const loopMessage = d.loopMessage ?? d.message;
  const lines = [...new Set(loops.map(({ line }) => line))].join(', ');
  return {
    ...d,
    loopMessage,
    loops,
    message: loopMessage + '. No inferred invariant proves it. Write an invariant for the loop at line ' + lines,
  };
}
/**
 * A field that only some members of a tagged union have: the values of the tag in those, as in `"square"|"circle"`. Or
 * a field of an object that can be null or undefined. The tag is then the input that says whether there is one. Of an
 * array in a union with scalars, the tag is the parameter itself, and the values are `Array`.
 */
export interface When {
  tag: string;
  sort: Sort;
  values: string;
}
export interface CallbackContract {
  name: string;
  input: string;
  requires: Expr[];
  ensures: Expr[];
}

export interface Param {
  refinement?: string;
  /** The value means something, and has the refinement, only then. */
  when?: When;
  /** The refinements of a field that has another type in some members of a tagged union. */
  cases?: { refinement: string; when: When }[];
  /**
   * The value only says whether there is an object or an array: any boolean if there is one, or null or undefined. That
   * of an array has the name from `presenceOf`.
   */
  object?: true;
  range?: Range;
  name: string;
  sort: Sort | ArraySort | CollectionSort;
  /** The array has the values of a Set in their order. */
  set?: true;
  /** The array can be a typed array, which can have more elements than an ordinary one. */
  typed?: true;
  /** Runtime family of a required array parameter represented by a heap reference. */
  arrayKind?: 'ordinary' | 'view';
  /** The class of an object, if the class has invariants. */
  class?: string;
  /** The null object stands for this value of a parameter of a method. */
  nullable?: 'null' | 'undefined';
}
/** A declaration the verifier relied on without checking its implementation. */
export interface TrustedDeclaration extends Location {
  /** The package that a library function comes from, with its version if known. Absent for a contract pack and for `@trusted`. */
  package?: string;
  /** Qualified name of the declaration in its pack or module. */
  name: string;
  /** Declaration text captured from the pack, the package or the file. */
  declaration: string;
}
export interface Range {
  min: number;
  max: number;
}
export interface ReadMethod extends Range {
  width: number;
  encoding?: 'le' | 'be' | 'view';
  lengthField?: 'byteLength';
  littleEndian?: boolean;
}
export interface ExternalMethod {
  name: string;
  params: { name: string; sort: Sort; optional?: boolean }[];
  fields: Set<string>;
  float64: boolean;
  /** Only a value that no pack declares is an array. Its length is then the one argument. */
  sort: Sort | ArraySort | 'void';
  requires: Expr[];
  /** What to report instead for a failed precondition with the same index. */
  asks?: string[];
  ensures: Expr[];
  /** Whether the call can throw for a permitted input, as `safeParse` does if the function of a `.refine` throws. */
  throws?: true;
  /** What the report of assumptions says of a method that no pack declares, such as the `parse` of a schema. */
  declaration?: TrustedDeclaration;
  /** The value is calculated from other values, so nothing is assumed of its length. Such a fact can hide a counterexample. */
  calculated?: true;
}
export interface ExternalCall {
  kind: 'external';
  loc: Location;
  receiver: string;
  spec: ExternalMethod;
  /** Can be shorter than the parameters, if the others are optional. */
  args: Expr[];
  guard?: Guard;
  /** The time value of the receiver, if it is a Date. The result is NaN exactly if this is. */
  date?: Expr;
  /** Whether this is a Date of the platform and not of a subclass, so that equal times give equal results. */
  host?: boolean;
}
/**
 * Boolean inputs that must be true before a value can be read: the `ok` of a record result, or a
 * flag named after its meaning, such as `node.parentNode !== null`.
 */
export type Guard = string[];
export type Expr = { loc: Location } & (
  | { kind: 'symbol'; id: string; binding: string }
  | ExternalCall
  | {
      kind: 'literal';
      value: bigint | boolean | number | string | null | undefined;
      floating?: boolean;
      intrinsic?: string;
    }
  // `message` names the place that needs an integer, or explains why a value can be null.
  // A 'bigint' is an integer without a limit, for layouts in contracts.
  // Between a scalar and a nullable sort or 'unknown', it keeps the value and obliges it to be one that the target has.
  // `hint` names a type that makes the conversion unnecessary.
  | { kind: 'convert'; target: Exclude<Sort, 'object'>; operand: Expr; message?: string; hint?: string }
  // `Number(x)` or `String(x)` of an unknown value that is none of the kinds whose result is known. For an object, it
  // runs code of that object, and a symbol has no number. `text` marks an operand that is a string: no code runs and
  // nothing throws. For a primitive union the engine must prove object, function and symbol impossible.
  | { kind: 'coerce'; to: 'float64' | 'string'; operand: Expr; text?: true; primitive?: true }
  // A test of the type of an unknown value. `of` is the text that typeof gives, or the name of a global class. `defined`
  // asks whether that global exists, and has no operand.
  | { kind: 'test'; test: 'typeof' | 'instanceof' | 'isArray' | 'isView' | 'defined'; of: string; operand?: Expr }
  // `x.length` of an unknown value. Oblige it not to be null or undefined. After Array.isArray(x), `array` is set, and the
  // length is that of an array where x is one.
  | { kind: 'lengthOf'; operand: Expr; array?: true }
  // `x[index]` of an unknown value, which can be any value again. Oblige it to be an array.
  | { kind: 'elementOf'; operand: Expr; index: Expr }
  // The time value of a Date, or of `new Date(x)` for a number, a string or a Date. Oblige the operand to be one.
  // The operand can also be the time value of a Date that the function makes itself. `own` is that value, `get` the value
  // of a getter in UTC, and `set` the time value after a setter. Their names have no `set` or `get`, as in `UTCHours`.
  // The setter `Parts` gives the time value of `new Date(year, month, ...)`, whatever the operand is.
  // `made` is a new object with that time value.
  | { kind: 'date'; of: 'time' | 'new' | 'own' | 'made'; operand: Expr }
  | { kind: 'date'; of: 'get' | 'set'; name: string; operand: Expr; args: Expr[] }
  | { kind: 'var'; name: string; guard?: Guard }
  // `==`, `!=` and `??` have an operand that can be null or undefined. Other operands compare with `===` and `!==`.
  | { kind: 'binary'; op: string; left: Expr; right: Expr }
  | { kind: 'unary'; op: string; operand: Expr }
  | { kind: 'conditional'; test: Expr; yes: Expr; else: Expr }
  // Evaluate the initializer once, then evaluate the body in its extended scope.
  | {
      kind: 'binding';
      name: string;
      value: Expr;
      body: Expr;
      check?: { expr: Expr; refinement?: string; message?: string };
    }
  | { kind: 'length'; name: string }
  | { kind: 'index'; name: string; index: Expr }
  | { kind: 'read'; name: string; method: string; offset: Expr; littleEndian?: Expr; spec: ReadMethod; guard?: Guard }
  // `quotient` marks Math.floor/ceil/trunc/round of a safe integer division, or
  // of a constant initialized with one.
  // `Number` of a bigint and `BigInt` of a number are methods here too.
  | { kind: 'math'; method: string; args: Expr[]; quotient?: boolean; spread?: Expr }
  | { kind: 'quantifier'; op: 'forall' | 'exists'; name: string; lower: Expr; upper: Expr; body: Expr }
  | { kind: 'increase'; operand: Expr; contract?: CallbackContract }
  // A string operation. args[0] is the receiver; numeric arguments are safe integers.
  // `regex` is the literal of a RegExp test, whose only argument is the subject. For `replace`, `split` and `search` it
  // stands for args[1], which has its text.
  // fromCharCode can have a `spread` array in place of the arguments.
  | { kind: 'string'; method: StringMethod; args: Expr[]; regex?: string; spread?: Expr }
  | {
      kind: 'call';
      name: string;
      /** What the type parameters of a generic function stand for in this call. */
      types?: TypeArguments;
      bind?: string;
      args: Expr[];
      /** Evaluate an element index once at the first argument that reads the element. */
      indices?: { name: string; value: Expr; at: number }[];
      callback?: { name: string; loc: Location };
      /** What the call passes to each parameter that is a function. */
      functions?: { [parameter: string]: FunctionArgument };
    }
  // An inline pure arrow over a readonly dense array. `map` is array-valued and
  // appears only as a const initializer, a return value or inside another array value.
  | {
      kind: 'iterate';
      method: ArrayMethod;
      name: string;
      element: string;
      position?: string;
      body: Expr;
      /** `Promise.all` waits for the calls that a `map` starts. Only the guarantees of the function are known. */
      waits?: true;
      /** A flatMap of an array field exposes each length, without the cells. */
      chunkLength?: true;
      /** The `map` only reads the elements as another sort, so its value is the array `name` itself. */
      same?: true;
      /** The array has the keys of a Map, and the body tests whether the element is this key. */
      key?: Expr;
      sort?: ArraySort;
    }
  // A left fold with an explicit initial value. Each invariant relates the
  // accumulator before visiting index `position` (or the array length at the end).
  | {
      kind: 'reduce';
      name: string;
      acc: string;
      element: string;
      position?: string;
      init: Expr;
      body: Expr;
      invariants: Expr[];
      /** Only in contracts: the exact value after this number of elements. */
      upper?: Expr;
    }
  // A call of a parameter that is a function. Equal arguments give equal results, and nothing else is known.
  // A `fresh` one is `await p` of a promise parameter: each evaluation gives a value of its own. `#RegExp.source` or
  // `#Error.message` is a
  // property of an object of the sort 'unknown' that nothing changes.
  | { kind: 'apply'; name: string; sort: Sort; args: Expr[]; fresh?: true }
  // An object as a value of a type parameter: a value that has these fields, in the order of `recordFields`. Nothing
  // says that it is another object than any other. With `elements`, it is the array of the objects in an array of
  // records: the values are the arrays of the fields, and `elements` is the array of `identities`.
  | { kind: 'record'; sort: Generic; values: Expr[]; elements?: string }
  // Array-valued forms: an existing binding, a literal, a join or a slice.
  // With `of`, the keys, values or entry identities of a local Map or Set, in an unknown order.
  | { kind: 'array'; name: string; of?: 'key' | 'value' | 'identity' }
  | { kind: 'filled'; length: Expr; value: Expr; sort: ArraySort }
  | { kind: 'heapArray'; object: Expr; cells: string; sort: ArraySort }
  | { kind: 'rowCopy'; length: Expr; identity: Expr; sort: ArraySort }
  | { kind: 'elements'; values: Expr[]; sort: ArraySort }
  // The elements of several arrays of one sort in order, as in `[...xs, x]`.
  | { kind: 'join'; arrays: Expr[]; sort: ArraySort; spreadArgs?: true }
  // `name.slice(from, to)`. The positions are safe integers and can be negative.
  | { kind: 'slice'; name: string; from?: Expr; to?: Expr }
  // The length of a `slice` or a `filter` that has no name.
  | { kind: 'count'; array: Expr }
  // `array.join(separator)` for an array of strings. `implicit` marks the text of an array in a template or `String(x)`,
  // which calls `toString` and `join` without their names in the source.
  | { kind: 'joined'; array: Expr; separator: Expr; implicit?: true }
  // The row lengths of consecutive slices with a stride of at least one.
  | { kind: 'chunks'; name: string; stride: Expr }
  // The elements of `name` at the positions in the array `at`, which are all inside.
  | { kind: 'pick'; name: string; at: string }
  // The positions of the elements of `name`, which are numbers, in the order of their values. Equal ones keep theirs.
  // If one is NaN, nothing is known about the order.
  // With `values`, the elements themselves.
  | { kind: 'sorted'; name: string; descending: boolean; values?: true; unordered?: true }
  // Array.from consumes a fresh matchAll iterator and maps each whole match to its length.
  | { kind: 'matchLengths'; operand: Expr; regex: string; floating: boolean }
  // The texts of all matches in a string, as `s.match(/a/g)` gives them. Without a match there are none.
  | { kind: 'matches'; operand: Expr; regex: string }
  // Array.from(segmenter.segment(text)) gives opaque records. Only the array length bounds are known.
  | { kind: 'segments'; operand: Expr }
  // The parts of a string between the matches of a separator, which is the literal of a RegExp if `regex` is given.
  // At most `limit` parts are kept, modulo 2^32. It is a number or a float64.
  | { kind: 'parts'; operand: Expr; separator: Expr; regex?: string; limit?: Expr }
  // `Object.keys(o)`: a new array of strings, about which nothing else is known. `checks` prove that there is an object.
  // With valuesOf, a parallel array of unknown values of the same length as the named keys.
  | { kind: 'keys'; checks: Expr[]; valuesOf?: string }
  // An unaliased local array that the function may mutate. `fresh` creates it
  // from a dense literal; `push` and `store` are the values of the assignments
  // that lower `name.push(...values)` and `name[index] = value`.
  | { kind: 'fresh'; values: Expr[]; sort: ArraySort }
  | { kind: 'push'; name: string; values: Expr[] }
  /** Keep the prefix of a mutable array, proving the length cannot grow. */
  | { kind: 'truncate'; name: string; length: Expr }
  /** `append` lets the index be the length, where the store adds an element. */
  | { kind: 'store'; name: string; index: Expr; value: Expr; append?: boolean }
  // A function of the contents of an array of records, such as the contents after a `shift`. The contents are the
  // last argument. Only the fact that it is a function is known.
  | { kind: 'sequence'; op: string; args: Expr[] }
  // Lowering guards each raw Map value read with a presence check or a conditional.
  | { kind: 'size'; name: string }
  | { kind: 'has'; name: string; key: Expr }
  | { kind: 'get'; name: string; key: Expr }
  // A new empty local Map or Set and the values of the assignments that lower
  // its mutation statements.
  | { kind: 'collection'; sort: CollectionSort }
  | { kind: 'update'; name: string; method: 'set' | 'add' | 'delete' | 'clear'; key?: Expr; value?: Expr }
  | { kind: 'null' }
  // A fresh object. A shared view has its own identity but addresses cells of its source.
  | { kind: 'new'; shared?: { object: Expr; index: Expr } }
  // The value of a data field now, or at entry for a read inside old(...). With an index, an element of a view
  // or, for a field with `keys`, the value for a key.
  | { kind: 'field'; object: Expr; field: string; index?: Expr; entry?: boolean }
);
/**
 * Rebuild an expression with `f` applied to each expression directly inside it, in the order that
 * `children` returns them. Every traversal of `Expr` depends on this function. A nested call that
 * it leaves out is not checked for a verified callee.
 */
export function mapChildren(e: Expr, f: (child: Expr) => Expr): Expr {
  switch (e.kind) {
    case 'symbol':
    case 'literal':
    case 'var':
    case 'length':
    case 'array':
    case 'pick':
    case 'sorted':
    case 'size':
    case 'collection':
    case 'null':
      return e;
    case 'new':
      return e.shared ? { ...e, shared: { object: f(e.shared.object), index: f(e.shared.index) } } : e;
    case 'external':
      return { ...e, args: e.args.map((x) => f(x)), ...(e.date && { date: f(e.date) }) };
    case 'math':
    case 'string':
      return { ...e, args: e.args.map((x) => f(x)), ...(e.spread && { spread: f(e.spread) }) };
    case 'sequence':
    case 'apply':
      return { ...e, args: e.args.map((x) => f(x)) };
    case 'call': {
      const indices = e.indices?.map((index) => ({ ...index, value: f(index.value) }));
      const args = e.args.map((x) => f(x));
      const call = { ...e, args, ...(indices && { indices }) };
      if (!e.functions) return call;
      const functions = Object.entries(e.functions).map(([name, given]) => [
        name,
        'body' in given ? { ...given, body: f(given.body) } : given,
      ]);
      return { ...call, functions: Object.fromEntries(functions) };
    }
    case 'filled':
      return { ...e, length: f(e.length), value: f(e.value) };
    case 'heapArray':
      return { ...e, object: f(e.object) };
    case 'rowCopy':
      return { ...e, length: f(e.length), identity: f(e.identity) };
    case 'elements':
    case 'fresh':
    case 'push':
    case 'record':
      return { ...e, values: e.values.map((x) => f(x)) };
    case 'join':
      return { ...e, arrays: e.arrays.map((x) => f(x)) };
    case 'keys':
      return { ...e, checks: e.checks.map((x) => f(x)) };
    case 'chunks':
      return { ...e, stride: f(e.stride) };
    case 'count':
      return { ...e, array: f(e.array) };
    case 'joined':
      return { ...e, array: f(e.array), separator: f(e.separator) };
    case 'truncate':
      return { ...e, length: f(e.length) };
    case 'slice':
      return { ...e, ...(e.from && { from: f(e.from) }), ...(e.to && { to: f(e.to) }) };
    case 'date':
      return { ...e, operand: f(e.operand), ...('args' in e && { args: e.args.map((x) => f(x)) }) };
    case 'convert':
    case 'coerce':
    case 'lengthOf':
    case 'unary':
    case 'increase':
    case 'matchLengths':
    case 'matches':
    case 'segments':
      return { ...e, operand: f(e.operand) };
    case 'parts':
      return {
        ...e,
        operand: f(e.operand),
        separator: f(e.separator),
        ...(e.limit && { limit: f(e.limit) }),
      };
    case 'elementOf':
      return { ...e, operand: f(e.operand), index: f(e.index) };
    case 'test':
      return e.operand ? { ...e, operand: f(e.operand) } : e;
    case 'binary':
      return { ...e, left: f(e.left), right: f(e.right) };
    case 'conditional':
      return { ...e, test: f(e.test), yes: f(e.yes), else: f(e.else) };
    case 'binding':
      return {
        ...e,
        value: f(e.value),
        ...(e.check && { check: { ...e.check, expr: f(e.check.expr) } }),
        body: f(e.body),
      };
    case 'index':
      return { ...e, index: f(e.index) };
    case 'field':
      return { ...e, object: f(e.object), ...(e.index && { index: f(e.index) }) };
    case 'read':
      return { ...e, offset: f(e.offset), ...(e.littleEndian && { littleEndian: f(e.littleEndian) }) };
    case 'quantifier':
      return { ...e, lower: f(e.lower), upper: f(e.upper), body: f(e.body) };
    case 'iterate':
      return { ...e, body: f(e.body), ...(e.key && { key: f(e.key) }) };
    case 'reduce':
      return {
        ...e,
        init: f(e.init),
        body: f(e.body),
        invariants: e.invariants.map((x) => f(x)),
        ...(e.upper && { upper: f(e.upper) }),
      };
    case 'store':
      return { ...e, index: f(e.index), value: f(e.value) };
    case 'has':
    case 'get':
      return { ...e, key: f(e.key) };
    case 'update':
      return { ...e, ...(e.key && { key: f(e.key) }), ...(e.value && { value: f(e.value) }) };
    default: {
      // A new kind is a compile error here until it has a case above.
      const missing: never = e;
      return missing;
    }
  }
}

/** The fields that an expression reads from any object. */
export const fieldsRead = (e: Expr): string[] => [
  ...(e.kind === 'field' ? [e.field] : []),
  ...children(e).flatMap(fieldsRead),
];

/** The expressions directly inside an expression. */
export function children(e: Expr): Expr[] {
  const found: Expr[] = [];
  mapChildren(e, (child) => {
    found.push(child);
    return child;
  });
  return found;
}

export type ArrayMethod =
  | 'every'
  | 'some'
  | 'find'
  | 'findIndex'
  | 'findLast'
  | 'findLastIndex'
  | 'map'
  | 'flatMap'
  | 'filter';
/** `calls` says that the source has a call here, also if nothing below shows it, such as `Math.abs(x)` or a getter. */
export type Stmt = {
  loc: Location;
  /** A name identifies the call in an abstract counterexample if the model lets it throw. */
  calls?: boolean | { dateSetter: string; literalArguments: boolean };
  /**
   * The check of a default. No caller that leaves the argument out gives a value that a requirement could restrict, so
   * the check assumes only the requirements up to `after`, or none of them.
   */
  early?: { after?: Expr };
} & (
  | ExternalCall
  // A build erases a `ghost`.
  | { kind: 'const' | 'let' | 'assign'; name: string; expr: Expr; ghost?: true }
  | { kind: 'lemma'; expr: Expr }
  // Without a value, the field gets an unknown one.
  // For a direct scalar store through an object parameter, the owner temporary
  // always names that same parameter throughout a loop.
  // With a count, it writes that many elements of a view from the index on: the value, or what the elements of the
  // view `from` were before. Without either, each index gets an independent unknown element.
  // With `moved`, each element of an array from the index `from` on gets the one at `offset + index`, or at
  // `offset - index` if reversed. Without such an element it gets an unknown value.
  | {
      kind: 'write';
      object: Expr;
      field: string;
      index?: Expr;
      value?: Expr;
      objectParameter?: string;
      count?: Expr;
      from?: { object: Expr; index: Expr };
      moved?: { from: Expr; offset: Expr; reversed?: true };
      /** Reorder the first n elements. Each new value comes from an unknown index in the original range. */
      reordered?: Expr;
    }
  | { kind: 'return' | 'assert'; expr: Expr; fields?: Expr[]; refinement?: string }
  | {
      kind: 'while';
      test: Expr;
      invariants: Expr[];
      decreases: Expr;
      // `hint` belongs to an overflow in the step of `counter`, which can only happen if nothing bounds the limit.
      inferred: { invariant?: string; decreases?: string; counter?: string; hint?: string };
      body: Stmt[];
      /** The last statements of the body, which run after a `continue` too. */
      update: Stmt[];
      // Inferred guesses. Verification keeps only those it proves inductive.
      candidates?: Expr[];
      /** The candidates about an array that the loop fills, which get fewer solver steps. */
      filled?: Set<Expr>;
    }
  // `loops` marks the test at the end of a `do` loop.
  | { kind: 'if'; test: Expr; yes: Stmt[]; else: Stmt[]; loops?: true }
  // Ends the path. The values only make the message, so nothing depends on them but their own checks.
  | { kind: 'throw'; values: Expr[] }
  // The caught value is unknown. A rethrow is a `throw` without values.
  | { kind: 'try'; body: Stmt[]; catch?: Stmt[]; finally?: Stmt[] }
  // The clauses of a `switch`, each behind its test. A `break` in them leaves it.
  | { kind: 'switch'; body: Stmt[] }
  // Other code ran, so these inputs can have any value of their type, of which only the facts are known. Those in
  // `kept` are parameters of the type unknown: each is the same value, but an object can have changed. With `heap`, every
  // field of every object can have another value too, and only the class invariants are known. The facts hold for all
  // values of the inputs. What is known only right after this statement is in `after`.
  | { kind: 'wait'; names: string[]; kept: string[]; facts: Expr[]; after?: Expr[]; heap?: true }
  // `Promise.all` starts these calls, whose results come later. So what they need holds without the guarantees of others.
  | { kind: 'start'; values: Expr[] }
  // A generator gives its consumer a value, for which the postconditions have to hold at once: no `finally` runs
  // before the consumer has it. The statements after it say what the consumer can do.
  | { kind: 'yield'; expr: Expr; fields?: Expr[] }
  // Unlabeled jumps to the innermost loop, or switch for `break`.
  | { kind: 'break' }
  | { kind: 'continue' }
);
/** The statement lists directly inside a statement. Every traversal of statements depends on it. */
export function blocks(s: Stmt): Stmt[][] {
  if (s.kind === 'while' || s.kind === 'switch') return [s.body];
  if (s.kind === 'if') return [s.yes, s.else];
  return s.kind === 'try' ? [s.body, s.catch ?? [], s.finally ?? []] : [];
}
/** A list of statements with all that are inside them. */
export function* statements(body: Stmt[]): Generator<Stmt> {
  for (const s of body) {
    yield s;
    for (const inner of blocks(s)) yield* statements(inner);
  }
}
/** The expressions of a statement, without those of the statements inside it. */
export function expressions(s: Stmt): Expr[] {
  switch (s.kind) {
    case 'while':
      return [s.test, ...s.invariants, s.decreases];
    case 'if':
      return [s.test];
    case 'write':
      return [
        s.object,
        s.index,
        s.value,
        s.count,
        s.from?.object,
        s.from?.index,
        s.reordered,
        s.moved?.from,
        s.moved?.offset,
      ].filter((e) => e !== undefined);
    case 'throw':
    case 'start':
      return s.values;
    case 'wait':
      return [...s.facts, ...(s.after ?? [])];
    case 'external':
      return [s];
    case 'yield':
    case 'return':
    case 'assert':
      return [s.expr, ...(s.fields ?? [])];
    case 'const':
    case 'let':
    case 'assign':
    case 'lemma':
      return [s.expr];
    case 'try':
    case 'switch':
    case 'break':
    case 'continue':
      return [];
    default: {
      // A new kind is a compile error here until it has a case above.
      const missing: never = s;
      return missing;
    }
  }
}
export interface Field {
  name: string;
  sort: Sort;
  // A numeric type such as uint8 that restricts the sort.
  refinement?: string;
  payload?: boolean;
  optional?: true;
}
/**
 * A data field that a method or its callees use. Objects of different classes can be one object, so
 * a name has one sort and one declared type in all of them.
 */
export interface HeapField {
  name: string;
  sort: Sort;
  /** A numeric type such as uint8 that every value has at entry. The lowering checks it at every write. */
  refinement?: string;
  /** Whether a reference can be null. */
  nullable?: boolean;
  /** The class of a reference, if the class has invariants. */
  class?: string;
  /** A dense array's length cannot be negative zero, even though a uint32 can. */
  arrayLength?: true;
  /** The sort of the key, if each object has a value for every key, as the entries of a map. */
  keys?: Sort;
}
/** Whether the lowering made up the name of a field, such as `#map size`. The name of a private field has no space. */
/** The elements of one kind of typed array. A write to them can change those of every other kind. */
export const isViewCells = (field: string) => /^#(?:view|DataView|\w+Array) cells$/.test(field);
export const isHidden = (field: string) => field.startsWith('#') && field.includes(' ');
// A readonly record parameter. Each leaf field is a separate scalar parameter
// named by its path, such as `p.x` or `p.min.y`.
// An `optional` one can be absent, which reads as undefined.
// In a tagged union, the `tag` is in each member, and `when` says which members have a field.
export type Shape = {
  name: string;
  sort: Sort | Shape;
  refinement?: string;
  optional?: true;
  /** A collection field uses the same inputs as a collection parameter. */
  collection?: 'Map' | 'Set';
  /** An array of these. Only the type of a schema gives a field that is one. See `schemas.ts`. */
  array?: true;
  /** The length of an element that is an array itself, whose elements have this sort. See `cellOf`. */
  row?: Exclude<Sort, 'object' | 'unknown'>;
  /** An object that can be null or undefined has an input of this sort under its own name. See `Param.object`. */
  nil?: Nullable;
  /** A key of an index signature. TypeScript leaves the undefined of an absent one out of its type. */
  indexed?: true;
  /** An untagged object union has a member that permits omitting this field. */
  absentInMember?: true;
  /** A function in a tuple result occupies one position with no readable fields. */
  callback?: true;
  tag?: true;
  when?: When;
  cases?: { refinement: string; when: When }[];
}[];
/** The identifier of a function whose name also gives its file, as in `clamp (volume.ts)`. */
export const declaredName = (name: string) => name.split(' ')[0]!;

/** The message for a call in a function literal that a caller with a proof would have to prove something for. */
export const needsProof = (name: string) =>
  `Nothing proves what a call of ${name} needs in a function that this call passes. There, call only functions that did verify, without @requires and with parameters of type unknown, any, number, bigint, boolean or string. A parameter that is not unknown or any takes only a constant such as 1 or 'a', or a number, bigint, boolean or string of the code around that function`;

export const testFirst = "Test its type first, as in typeof x === 'number'";
export const textOnly = 'Conversion to string requires a string, number, bigint, boolean, null or undefined';
export const numberOnly =
  'Conversion to number requires a number, boolean, null or undefined in a contract or a callback';

/** The name of a function in reports, where a method is `Line3.at` instead of `Line3$at`. */
export function displayName(name: string, { methodNames }: { methodNames?: boolean }) {
  if (!methodNames) return name;
  const method = declaredName(name);
  // In Day$$time only the first dollar separates the class from its method.
  return method.replace(/(?<!\$)\$/g, '.') + name.slice(method.length);
}

/** The input for the array that a parameter such as `x: string | readonly string[]` can be. `x` itself has any value. */
export const arrayIn = (parameter: string) => parameter + '#00';
/** The parameter that can be this array, for a name from `arrayIn`. */
export const unionOf = (array: string) => (array.endsWith('#00') ? array.slice(0, -3) : undefined);

/** The input that says whether the array parameter with this name is there. */
export const presenceOf = (array: string) => unionOf(array) ?? array + '#0';

/** The name of a field of a result, or of the value that says whether there is an array. See `Fn.missing`. */
export const resultField = (result: string, field: string) => result + (field.startsWith('#') ? '' : '.') + field;

/** Text about a function without the numbers that keep shadowing bindings apart, as in `x#1`. */
export const sourceNames = (text: string) => text.replaceAll(/#\d+/g, '');

/** How the source reads the input `p.0`, an element of an array with a fixed length: `p[0]`. */
export const withIndexes = (name: string) => name.replaceAll(/\.(\d+)/g, '[$1]');

/**
 * A function that a call passes: a function parameter of the caller, or an expression over parameters of its own and
 * values of the caller. The expression changes nothing, and the engine proves that it has a value for all arguments.
 */
export type FunctionArgument = { parameter: string } | { params: { name: string; sort: Sort }[]; body: Expr };

/** The type of a parameter that is a function. */
export interface FunctionType {
  /** Applications take zero or more arguments of the last parameter's element sort. */
  rest?: true;
  /** A matching unknown parameter holds the function value or null. */
  nullable?: true;
  /** The sort of a collection stands for a Map parameter. */
  params: (Sort | ArraySort | CollectionSort)[];
  sort: Sort;
  /** For a readonly pair, sort describes the first item. */
  second?: Sort;
  /** The generic alternatives for a callback argument such as T | U. */
  alternatives?: Record<number, Sort[]>;
  void?: true;
  /** The parameter is a `Promise<T>` of an async function, and each read of it is a `fresh` call without arguments. */
  promise?: true;
  /** An AsyncIterable<T> parameter supplies a fresh scalar at each successful step. */
  asyncIterable?: true;
}

export interface Fn {
  /** Per-invocation choices for optional record fields whose value can be undefined. */
  presenceChoices?: string[];
  spread?: Location;
  rows?: ArraySort;
  /** Matrix parameters whose representation exposes only the outer length. */
  rowInputs?: string[];
  effectKey?: string;
  /** Set if a proof can rely on a field that the constraint of a type parameter declares, which no guard checks. */
  constrained?: true;
  /** The parameters that are functions, which are not in `params`. */
  functions?: { [name: string]: FunctionType };
  /**
   * The functions that calls pass for a parameter that no check reads, and those that they reach. `called` is set for
   * one that a function literal calls. Nothing proves what that call needs, so it must need nothing.
   */
  passes?: { name: string; loc: Location; called?: true }[];
  // Record parameters and arrays of records by source name, in declaration order. A Map is the array of its entries,
  // which have the fields `key` and `value`.
  // With `kinds`, a parameter can be a scalar instead of the object. See `object`.
  records?: (Omit<Shape[number], 'nil'> & { nil?: Presence; kinds?: string; map?: true })[];
  /** The property chains of parameters that the body copies into fields which the called function cannot read. */
  copied?: { name: string; optional?: boolean; nil?: Nullable }[][];
  // Record returns carry ordered projections alongside a boolean completion
  // value. The completion value is never accessible as a source expression.
  fields?: Field[];
  // A private function may take one abstract callback before its scalar parameters.
  callback?: string;
  callbackContext?: string;
  callbackContract?: CallbackContract;
  callbackObligations?: { contract: CallbackContract; loc: Location }[];
  // The result is an array. `sort` is then 'number' and stands for its length.
  arrayResult?: ArraySort;
  /** The returned arrays stand for the entries of a Map or the values of a Set. */
  buckets?: true;
  collectionResult?: 'Map' | 'Set';
  // The result type is `T[]`, so code that is not checked can change the array. Every return gives a new one.
  newArray?: true;
  /**
   * A return gives an array parameter itself, possibly as one arm of a union result. The caller can have this array
   * already. Callers never take it for a new one. See `returnsInput`.
   */
  sharesInput?: true;
  /** A call gives a promise, and the contract describes its value. */
  promise?: true;
  /**
   * A generator. An async generator has `promise` too. `sort` and `ensures` describe each value that it yields. The IR of a
   * consumer has a call where it gets one, and a return of the generator only ends its body.
   */
  generator?: true;
  // The result is an element of an array of records, which can be missing if it is `optional`, or an array of them. Each
  // leaf field is an array of its own. `sort` is then 'number' and stands for their length, which is at most 1 for an
  // element. The result is any object, also a new one, if it is `made`, which only the type of a schema gives.
  recordResult?: { sort: Shape; array?: true; optional?: boolean; made?: true };
  // An array result that can be null or undefined. `fields` is then only the value that says whether there is an array.
  missing?: Nullable;
  // The result is one object, or can be null or undefined instead of one. `sort` is then `nil`, whose value is a boolean
  // if there is an object, and `fields` has the scalars in the object by their paths. The arrays in it are the others,
  // each with a length of its own. `made` has the paths to those that a caller could change, which are always new.
  // With `kinds`, it can be a scalar instead of an object. `sort` is then 'unknown', and `kinds` are all of these.
  // With keys, the boolean fields record membership of these names in a fresh object literal.
  object?: { sort: Shape; nil?: Presence; kinds?: string; made?: string[]; keys?: string[] };
  // A concrete callback owes this proof even if it has no declared postcondition.
  growthObligation?: Location;
  spec?: boolean;
  lemma?: boolean;
  // The fields of the objects that a method uses, shared with its callees.
  heap?: HeapField[];
  /** The global whose properties the function uses, which is its first parameter. See `page-globals.ts`. */
  page?: string;
  // What every object of a class satisfies at entry, over a variable `this`. Shared like the heap.
  invariants?: { class: string; expr: Expr }[];
  // For each class whose invariant a write to an object in a field can break: one more object of the class, which the
  // method does not know. `shared` says how the object can hold an array that the method changes.
  others?: { class: string; shared?: string }[];
  // The private objects of the module, by the variable that holds each one everywhere. They have only these fields.
  globals?: { name: string; fields: [string, Expr][] }[];
  // The fields that no write may reach while the method runs. Each object is the one at the start of the method.
  preserves?: { object: Expr; field: string; path: string }[];
  // A method that is only a callee, or a function inside this one. Each call runs its body, and it has no proof of its own.
  expanded?: boolean;
  /** Verified and reported by the pass before this one. It is proved again, because the methods here call it. */
  linked?: true;
  /** The functions inside this one whose bodies have statements, one for each call. They are `expanded`. */
  locals?: Fn[];
  /**
   * A method summary needs a proof for the method and each possible override. Its `expanded` body gives
   * new values to the fields listed in `@writes` or inferred for a direct call with a checked frame.
   */
  relies?: string[];
  /**
   * An `expanded` function that can call itself, also through others. A call relies on its contract, which the function
   * in `relies` proves, and forgets each field that the body or its callees write.
   */
  recursive?: true;
  /** The result of such a call can be any object. `class` is its class if that has invariants. */
  someObject?: { class?: string };
  /** A proof that this method keeps the contract of one that it overrides. The report has only the method. */
  overrides?: string;
  /** The direct fields accessed by the independently lowered method body, when all paths are known. */
  fieldEffects?: { reads: string[]; writes: string[] };
  /** The field permissions used by a direct summary. The engine compares these against the proved body. */
  callFrame?: Fn['fieldEffects'];
  /** Why a call with dynamic dispatch cannot rely on this contract. */
  unlisted?: string;
  /** The messages for `requires`, if the calls of an override are checked. */
  asks?: string[];
  /** Why this proof cannot be made. It matters only if a call relies on it. */
  refused?: string;
  /** Check explicit postconditions for feedback, but never publish a proof of this guard. */
  unprovedPredicate?: { loc: Location; message: string };
  // A constructor. Its first parameter is a new object, whose invariants hold once the body has run.
  constructs?: boolean;
  /** Whether the object that a method returns can be null. */
  nullable?: boolean;
  /** A call uses the body together with the guarantees, at any depth. */
  inline?: boolean;
  // Returns nothing. The sort is then 'boolean', and the value says only that the function returned.
  void?: boolean;
  /** A synchronous throw helper declared to return never. Check its literal boolean guarantee. */
  noReturn?: true;
  // Declared by a library or marked with `@trusted`. Calls assume its contract, and its body is never checked.
  trusted?: boolean;
  /** An effect that a caller cannot account for, such as a setter on a Date parameter. */
  standaloneEffect?: string;
  /** Marked with `@fresh`: each call makes the object that it returns, and nothing else holds it. */
  fresh?: true;
  loc: Location;
  // Unique in a run, and shown in reports. See functionNames.
  name: string;
  params: Param[];
  sort: Sort;
  requires: Expr[];
  decreases?: Expr;
  /**
   * A guarantee that another clause implies has its own `message`. The names in `exit` are inputs that the body changes,
   * and the clause reads what each return leaves. Callers do not get such a guarantee from the engine.
   */
  ensures: { result: string; expr: Expr; refinement?: string; message?: string; exit?: string[] }[];
  body: Stmt[];
}
/** Common result of a verification run. An empty diagnostics array means the check passed. */
export interface Report {
  /** With proofLevels enabled, one entry per successful proof in verified order. */
  proofLevels?: (Location & {
    /** Display name of the function or method. */
    name: string;
    /** Whether the proof needs assumptions beyond the core model. */
    level: 'core' | 'conditional';
    /** Additional premises, including those of reachable callees. */
    reasons: string[];
  })[];
  /** Names of functions whose obligations were established. */
  verified: string[];
  /** Names of the functions with `@trusted`, whose contracts were assumed and not checked. Absent if there are none. */
  trusted?: string[];
  /** Source errors, unsupported constructs and unsuccessful proof obligations. */
  diagnostics: Diagnostic[];
  /** The names in `verified` whose code can throw, itself or in a call. Their postconditions hold whenever they return. */
  mayThrow?: string[];
  /** Functions and methods skipped in other project files, components without a contract and functions in rejected groups. */
  unchecked?: number;
  /** With `contractsOnly`, how many functions have no contract, are not needed by one that has, and were not checked. */
  withoutContract?: number;
  /**
   * With `contractsOnly`, the type errors that contracts depend on, with the number of these contracts. The error with
   * the most contracts comes first.
   */
  typeErrors?: (Diagnostic & {
    /** How many contracts depend on the error. */
    contracts: number;
  })[];
  /** Where code without a contract calls or names a function with a precondition. Nothing checks that it holds there. */
  uncheckedCalls?: (Location & {
    /** The name that the code uses. */
    name: string;
  })[];
  /** Files with contracts that were not checked because only their types are imported. They count in `unchecked`. */
  typesOnly?: {
    /** Path of the file. */
    file: string;
    /** Number of functions and class members with a contract. */
    contracts: number;
  }[];
  /** JSDoc tag formatting and, with `warnNumberTypes`, unrefined numbers. Warnings do not fail verification. */
  warnings?: (Diagnostic & {
    /** Original JSDoc tag name without the leading at sign, when applicable. */
    tag?: string;
  })[];
}
export interface ProofReport extends Report {
  diagnostics: ProofDiagnostic[];
}

/** The methods of a `math` expression that compare a value with an error budget. */
export const errorChecks = ['withinAbsolute', 'withinRelative', 'withinUlps', 'withinMidpoint'];
