import ts from 'typescript';
import type { TrustedDeclaration } from './assumptions.js';
import {
  arrayType,
  declared,
  generic,
  allKinds,
  isAny,
  literalValues,
  nilOf,
  hasDate,
  scalarUnion,
  primitive,
  refuseFalsy,
  reliedOn,
  scalarAnnotation,
  type Policy,
} from './declared-sorts.js';
import { collectionParts, elementSort, isArray, isCollection, isGeneric, isNullable, sortParts } from './ir.js';
import type { Expr, Location, Fn, Nullable, Param, Scalar, Shape, Sort, Stmt, When } from './ir.js';
import { numericAnnotationName } from './jsdoc-numeric.js';
import { platformFile, type Libraries } from './library.js';
import type { Scope } from './loop-inference.js';
import { implementation, resolveSymbol, type CheckedFunction, type Constants } from './module-scope.js';
import { numericRefinement } from './numeric-refinement.js';
import { ifPresent } from './tagged-unions.js';
import { bindings } from './records.js';
import { listedValues } from './string-tokens.js';
import { convert as convertScalar, truth, type ObjectType, type Typed } from './scalar.js';
import { parameterType } from './signature-types.js';
import { refinement } from './syntax.js';
import { fail, location } from './unsupported.js';
import { resultAnnotation } from './lower-await.js';
import { thisUnsupported } from './unsupported-styles.js';

/**
 * What surrounds an expression, which decides what the expression may contain. A nested expression
 * gets a new value, so it cannot change what the expressions after it may contain.
 */
export interface Mode {
  /** In a contract, a loop annotation, a loop test, a ghost or the arguments of a lemma. Nothing with an effect may run. */
  readonly inContract?: boolean;
  /** In `assert(...)`. Unlike a contract, it can call a verified function. */
  readonly inAssertion?: boolean;
  /** In the test of a loop. It is as pure as a contract, but it runs, so nothing proof-only is allowed. */
  readonly loopTest?: boolean;
  /** Evaluated for every index of a range or an array. */
  readonly quantified?: boolean;
  /** In an inline array callback. Only pure expressions are admitted. */
  readonly inCallback?: boolean;
  /** The values of the callback locals declared so far. */
  readonly callbackLocals?: ReadonlyMap<ts.Symbol, Typed>;
  /** Every callback local, including those that are not declared yet. */
  readonly callbackDeclared?: ReadonlySet<ts.Symbol>;
  /** In a postcondition, where `old` has a meaning. */
  readonly post?: boolean;
  /** Fields have their values at entry, as in `old(...)`. */
  readonly entry?: boolean;
}

export const executable: Mode = {};
export const contract: Mode = { inContract: true };
export const postcondition: Mode = { inContract: true, post: true };
export const assertion: Mode = { inAssertion: true };
export const loopTest: Mode = { inContract: true, loopTest: true };

/** What the statement or expression directly around an expression does with its value. */
export interface Use {
  /** A standalone statement, which may call a lemma. */
  lemma?: boolean;
  /** A standalone statement, which drops the result. */
  statement?: boolean;
  /** The const that a record result is bound to. */
  bind?: string;
  /** An array result is bound to a const or returned. */
  array?: boolean;
  /** Only whether the value is true matters. */
  condition?: boolean;
  /** The position of the object that `find` gives, or -1. */
  position?: boolean;
}

/**
 * Whether an expression names an array, a Map or a Set. It is true as a condition and equals neither null nor undefined.
 * A record is left out, because TypeScript accepts the false value '' for a type such as { length: number }.
 */
export function neverMissing(lowering: Lowering, node: ts.Expression, scope: Scope): boolean {
  if (ts.isParenthesizedExpression(node)) return neverMissing(lowering, node.expression, scope);
  if (!ts.isIdentifier(node)) return false;
  const { checker, recordParams } = lowering;
  const nil = nilOf(checker.getTypeAtLocation(node));
  if (nil.null || nil.undefined) return false;
  const sort = scope.get(lowering.irName(node));
  return isArray(sort) || isCollection(sort) || !!recordParams.get(checker.getSymbolAtLocation(node)!)?.array;
}

/** Evaluate a value that `body` uses several times once. */
export function once(lowering: Lowering, value: Typed, body: (value: Typed) => Typed): Typed {
  const { kind, loc } = value.expr;
  // A name or a literal has nothing to evaluate, and gives the same formula as `some`.
  if (kind === 'literal' || (kind === 'var' && !value.expr.guard)) return body(value);
  const name = lowering.freshCallbackBinding();
  const result = body({ sort: value.sort, expr: { kind: 'var', loc, name } });
  return { ...result, expr: { kind: 'binding', loc, name, value: value.expr, body: result.expr } };
}

// Recognize the local binding (including import aliases), never the spelling
// of a call. A shadowing parameter called "requires" is not a contract.
export function marker(checker: ts.TypeChecker, call: ts.CallExpression) {
  if (!ts.isIdentifier(call.expression)) return;
  const binding = checker.getSymbolAtLocation(call.expression)?.declarations?.[0];
  if (!binding || !ts.isImportSpecifier(binding) || binding.isTypeOnly) return;
  const clause = binding.parent.parent;
  const source = clause.parent.moduleSpecifier;
  if (
    clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
    !ts.isStringLiteral(source) ||
    source.text !== '@rattlescript/core'
  )
    return;
  return (binding.propertyName ?? binding.name).text;
}

/** Whether a name is the global undefined, which has no declaration. */
export const isUndefined = (lowering: Lowering, node: ts.Expression, scope: Scope): boolean =>
  ts.isParenthesizedExpression(node)
    ? isUndefined(lowering, node.expression, scope)
    : ts.isIdentifier(node) &&
      node.text === 'undefined' &&
      !lowering.checker.getSymbolAtLocation(node)?.declarations?.length &&
      !scope.has('#undefined');

/** Whether a call stands for a clause in a comment or a .rts file, which runs no code. */
export const generated = (call: ts.CallExpression) => call.expression.getText().startsWith('__rattlescript_');

/** The types of the platform whose fields are plain data. Reading them runs no code. */
const plain = new Set(['Array', 'ReadonlyArray', 'String', 'Math', 'NumberConstructor']);

/** Whether reading a property can run a getter. A declaration file does not say, as for the `size` of a `Set`. */
function isGetter(name: ts.Node, checker: ts.TypeChecker): boolean {
  const symbol = checker.getSymbolAtLocation(name);
  if (!symbol || symbol.flags & ts.SymbolFlags.Accessor) return true;
  return !!symbol.declarations?.some(
    ({ parent }) =>
      parent.getSourceFile().isDeclarationFile &&
      !(ts.isInterfaceDeclaration(parent) && plain.has(parent.name.text) && platformFile(parent.getSourceFile())),
  );
}

/** Whether a call runs in a node, outside the statements in it. Each step of `for...of` calls an iterator. */
export function hasCall(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) return !(ts.isCallExpression(node) && generated(node));
  if (ts.isForOfStatement(node) || ts.isObjectBindingPattern(node)) return true;
  // A Proxy can run code or throw.
  if (node.kind === ts.SyntaxKind.InstanceOfKeyword) return true;
  if (ts.isPropertyAccessExpression(node) && isGetter(node.name, checker)) return true;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
    if (isGetter(node.argumentExpression, checker)) return true;
  return !!ts.forEachChild(node, (child) => !ts.isStatement(child) && hasCall(child, checker));
}

export type DestructuredParameter = ts.ParameterDeclaration & { name: ts.ObjectBindingPattern };

/** Whether a parameter is an object pattern. Only a function has one, and `patternShape` checks what it contains. */
export const isDestructured = (param: ts.ParameterDeclaration): param is DestructuredParameter =>
  ts.isObjectBindingPattern(param.name) && ts.isFunctionLike(param.parent) && !ts.isClassElement(param.parent);

/** The name of a parameter. One of a function can have a default, be optional or be a rest parameter. */
export function parameterName(param: ts.ParameterDeclaration, defaults = false) {
  if (!ts.isIdentifier(param.name))
    fail(
      param,
      'Only object patterns in the parameters of top-level functions can be destructured. Name the parameter',
    );
  if (param.name.text === 'this') fail(param, thisUnsupported);
  if (((param.dotDotDotToken || param.questionToken || param.initializer) && !defaults) || param.modifiers?.length) {
    return fail(param, 'Only simple required parameters are supported');
  }
  return param.name;
}

/** The forms that only a method has, because they use objects. The others are lowered as in a function. */
export interface ObjectForms {
  /** The parameters and locals that are references, by IR name. */
  known: Map<string, ObjectType>;
  result?: ObjectType;
  /** Whether a parameter can be undefined. */
  nullable: boolean;
  /** Whether an expression is `this`, a reference, or read from or called on one. It lowers nothing. */
  refers(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): boolean;
  /** Both return undefined for the forms that a function has too. */
  expression(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode, use: Use): Typed | undefined;
  statement(lowering: Lowering, node: ts.Statement, scope: Scope): Stmt[] | undefined;
  /** The field initializers that run before the body of a constructor. */
  initializers?(lowering: Lowering): Stmt[];
  /** What runs in place of the body, if only the contract of the method matters. */
  instead?(lowering: Lowering): Stmt[];
}

// Signatures are keyed by the name that functionNames gives each function.
export interface Signature {
  policy: Policy;
  returnsVoid: boolean;
  /** Set for a function with a parameter of type `never`. No value has the type, so nothing can call it, and it is not checked. */
  uncallable?: true;
  // Set for a function of a package, whose declaration has a contract and no code, and for one with `@trusted`.
  trusted?: TrustedDeclaration;
  preconditions: number;
  declaration: CheckedFunction | ts.MethodDeclaration | ts.AccessorDeclaration | ts.ConstructorDeclaration;
  /** Set for a method that is lowered from its class. */
  methods?: ObjectForms;
  fn: Fn;
  // Library parameters retain their original names here, even though the
  // solver sees only the individual scalar fields.
  objects: Libraries;
  /** For a function inside another one: gives what it reads of the function around it a name among its parameters. */
  captured?: (lowering: Lowering, params: Scope) => void;
}

/** What the report needs. A method lowered from its class has no function declaration. */
export type CheckedSignature = Omit<Signature, 'declaration'>;

export function convert(value: Typed, sort: Sort, node: ts.Node): Expr {
  return convertScalar(value, sort, node, fail);
}

export const nothing = (value: null | undefined, loc: Location): Typed => ({
  sort: value === null ? 'null' : 'undefined',
  expr: { kind: 'literal', loc, value },
});

/** The value with a sort that admits less. The engine has to prove that the value is one of the sort. */
export function narrowTo(value: Typed, sort: Sort, message?: string): Typed {
  if (sort === value.sort) return value;
  const { loc } = value.expr;
  return {
    sort,
    expr: { kind: 'convert', target: sort as Nullable, operand: value.expr, loc, ...(message && { message }) },
  };
}

export function declaredFunction(symbol: ts.Symbol | undefined, functions: Map<ts.Declaration, string>) {
  const found = symbol?.declarations?.flatMap((d) => (implementation(d) ? [] : (functions.get(d) ?? [])));
  // Scripts share one scope, so a name can have a function in each. Which one runs depends on their order.
  return found?.length === 1 ? found[0] : undefined;
}

/** A record parameter or a part of one. In an array of records, `index` says which element it belongs to. */
export interface RecordPath {
  name: string;
  sort: Sort | Shape;
  index?: Expr;
  /** The array itself. */
  array?: true;
  /** The entries of a local Map, or one of them. */
  map?: true;
  /** For a field that only some members of a tagged union have, or of an object that can be missing. */
  when?: When;
  /** The object can be null or undefined. See `Param.object`. */
  nil?: Nullable;
  /** The local that says whether there is an object, for one that `?.` led to. Without it, the input `name` says it. */
  state?: string;
  /** A key of an index signature. See `Shape`. */
  indexed?: true;
  /** For a field behind `?.`, the object that can be missing. */
  optional?: RecordPath;
}

export const pairsOfSet = 'The entries() of a Set give each value twice. Write for (const x of set) or set.values()';

/** The receiver and the method of `x.keys()`, `x.values()` and `x.entries()`, or the expression itself. */
export function visitedPart(node: ts.Expression): { of: ts.Expression; part?: 'keys' | 'values' | 'entries' } {
  if (ts.isParenthesizedExpression(node)) return visitedPart(node.expression);
  if (!ts.isCallExpression(node) || node.arguments.length || ts.isOptionalChain(node)) return { of: node };
  const { expression: callee } = node;
  if (!ts.isPropertyAccessExpression(callee) || !['keys', 'values', 'entries'].includes(callee.name.text))
    return { of: node };
  return { of: callee.expression, part: callee.name.text as 'keys' };
}

/** The keys and the values of a local Map or Set that `x`, `x.keys()`, `x.values()` or `x.entries()` visits. */
export function localLists(lowering: Lowering, node: ts.Expression, scope: Scope) {
  const { of, part } = visitedPart(node);
  const name = ts.isIdentifier(of) ? lowering.irName(of) : '';
  const sort = scope.get(name);
  if (!isCollection(sort) || !lowering.collections.has(name)) return;
  const { key, value } = collectionParts(sort);
  if (!value && part === 'entries') fail(node, pairsOfSet);
  const list = (field: 'key' | 'value', own: Sort) => {
    const expr: Expr = { kind: 'array', name, of: field, loc: location(node) };
    return { name: field, sort: own, expr };
  };
  const lists = [list('key', key), ...(value ? [list('value', value)] : [])];
  return {
    name,
    map: !!value,
    lists: !value || part === 'keys' ? lists.slice(0, 1) : part === 'values' ? lists.slice(1) : lists,
  };
}

/** The checks of a tag are on scalar fields, so an array behind one is read through a name that has the check. */
export const unprovedArray = (node: ts.Expression) =>
  `Read an array of a parse result through a name for its data, as in const data = result.data, where success is known to be true. ${node.getText()} is unsupported`;

/** The declarations that every function of a module group is lowered with. */
export interface Environment {
  signatures: Map<string, Signature>;
  checker: ts.TypeChecker;
  libs: Libraries;
  constants: Constants;
  functions: Map<ts.Declaration, string>;
  predicates: Map<ts.Declaration, string>;
  projected: boolean;
}

/**
 * The locals of type `number` that start at an integer. The checker keeps one as an integer where it can, because that
 * makes proofs about counters possible. See `inferNumbers`.
 */
export interface Numbers {
  /** Those that hold any number. */
  floats: Set<ts.VariableDeclaration>;
  /** Those that code needs as an integer, with the place that does. */
  whole: Map<ts.VariableDeclaration, { loc: Location; loop?: boolean }>;
  /** All that are declared so far, with their IR names. */
  names: Map<ts.VariableDeclaration, string>;
  /** The integers that get a value of another numeric type. */
  widened: Set<ts.VariableDeclaration>;
  /** Whether the accumulator of a `reduce` that starts at an integer holds any number. */
  folds: boolean;
}

/**
 * The state of lowering one function. The `lower-*` modules each handle one feature and receive it
 * as their first argument. They lower a nested expression or statement through it.
 */
export class Lowering {
  readonly signatures: Environment['signatures'];
  readonly checker: ts.TypeChecker;
  readonly libs: Libraries;
  readonly constants: Constants;
  readonly functions: Environment['functions'];
  readonly predicates: Environment['predicates'];
  readonly projected: boolean;
  readonly declaration: Signature['declaration'];
  readonly methods?: ObjectForms;
  readonly fn: Fn;
  readonly objects: Libraries;
  readonly returnsVoid: boolean;
  readonly policy: Policy;
  readonly mixed: boolean;
  readonly float64: boolean;
  /** Whether values can be null or undefined. Methods have rules of their own for them. */
  readonly nullable: boolean;
  /** For a function inside another one that is lowered as a function of its own: the lowering of the outermost one. */
  outer?: Lowering;
  /** How many loops enclose the statement. */
  loops = 0;
  /** How many `switch` statements enclose the statement. */
  switches = 0;
  /** The first statement in a block that the solver has to prove unreachable. The rest of the block needs no meaning. */
  readonly unreachable = new Map<ts.Node, ts.Statement>();
  /** The value of each `++` or `--` in a loop test, whose update is lowered as a statement before the test. */
  readonly updates = new Map<ts.Expression, Typed>();
  numbers: Numbers = { floats: new Set(), whole: new Map(), names: new Map(), widened: new Set(), folds: false };
  /** The locals that start as undefined because their declaration gives them no value. */
  readonly unset = new Set<string>();
  /** The arrays without a name that a statement reads, which its first statements make. See `unnamed`. */
  readonly parts = new Map<ts.Expression, { name: string; records?: RecordPath }>();
  /** The arm of an object argument such as `c ? a : b` that the call now being lowered passes. */
  readonly arms = new Map<ts.Expression, ts.Expression>();
  /** Constants whose initializer divides two safe integers, with the divisor. */
  readonly quotients = new Map<ts.Symbol, Expr>();
  readonly ghosts = new Set<ts.Symbol>();
  /**
   * Locals written by `x.push(...)` or `x[i] = e`. Such a local must be a
   * fresh literal that never escapes, so its state can live in the environment.
   */
  readonly mutated = new Set<ts.Symbol>();
  /** The IR names of the mutated locals in scope. */
  readonly mutable = new Set<string>();
  /** The IR names of the constants that hold an array which the function made. */
  readonly newArrays = new Set<string>();
  /** The calls and promises that a `Promise.all` waits for, with what it does with each value. */
  readonly started = new Map<ts.Node, Use>();
  /** The IR names of the local Maps and Sets in scope. */
  readonly collections = new Set<string>();
  /** The IR names of the local Dates in scope, whose sort is that of their time value. */
  readonly dates = new Set<string>();
  /** The library fields that the function or a method contract mentions. */
  readonly fieldsRead = new Set<string>();
  /**
   * Record values cannot escape. Only a direct field read on a known binding
   * can use one, including in the result parameter of a postcondition.
   */
  readonly records = new Map<ts.Symbol, NonNullable<Fn['fields']>>();
  /**
   * Record parameters, arrays of records and names of the objects in one are never values. A field path names one scalar
   * input, or one array and an index.
   */
  readonly recordParams = new Map<ts.Symbol, RecordPath>();
  /** The value of each record that a call gives to a type parameter, by the name of the record. See `givenRecord`. */
  readonly codes = new Map<string, Expr>();
  /** The flags that must hold before a field of an object can be read. */
  readonly guards = new Map<string, string[]>();
  /** How many calls the source has where no call is written, or where no statement is lowered. */
  hiddenCalls = 0;
  private readonly identifiers = new Set<string>();
  private callbackBinding = 0;
  // Scopes are keyed by IR name. `introduce` is the only way a source binding gets
  // one, and `irName` the only way to look one up, so a name always means the
  // binding TypeScript resolved. Globals, module bindings and locals that are
  // not declared yet have no IR name and are never found in a scope.
  // A binding that shadows an outer one gets a fresh name. The entry `#name` of a
  // scope says that `name` is taken there.
  // A const that names a library object has the path of the object as its IR name.
  private readonly names = new Map<ts.Symbol, string>();
  private renamed = 0;

  constructor(
    signature: Signature,
    environment: Environment,
    // The dispatchers in frontend.ts, which import every feature.
    private readonly lowerExpression: (
      lowering: Lowering,
      node: ts.Expression,
      scope: Scope,
      mode: Mode,
      use: Use,
    ) => Typed,
    private readonly lowerStatement: (lowering: Lowering, node: ts.Statement, scope: Scope) => Stmt[],
    private readonly lowerFunction: (signature: Signature, environment: Environment, numbers: Numbers) => void,
  ) {
    ({
      signatures: this.signatures,
      checker: this.checker,
      libs: this.libs,
      constants: this.constants,
      functions: this.functions,
      predicates: this.predicates,
      projected: this.projected,
    } = environment);
    ({
      declaration: this.declaration,
      methods: this.methods,
      fn: this.fn,
      objects: this.objects,
      returnsVoid: this.returnsVoid,
      policy: this.policy,
    } = signature);
    this.mixed = this.policy.mixed;
    this.float64 = this.policy.floating;
    this.nullable = this.methods?.nullable ?? true;
    this.scan(this.declaration);
    for (const entry of this.fn.records ?? []) {
      const { name } = this.declaration.parameters.find((p) => p.name.getText() === entry.name)!;
      // A pattern binds names of its own, and those of its scalar fields are ordinary parameters.
      const bound = ts.isObjectBindingPattern(name) ? bindings(name, entry.sort as Shape) : [[name, entry] as const];
      const { array } = entry;
      for (const [id, { sort, nil }] of bound)
        if (typeof sort !== 'string')
          this.recordParams.set(this.checker.getSymbolAtLocation(id)!, {
            name: id.getText(),
            sort,
            ...(array && { array }),
            ...(nil && { nil }),
          });
    }
  }

  /** Collect the identifiers and the mutated locals of the function. */
  private scan(node: ts.Node) {
    if (ts.isIdentifier(node)) this.identifiers.add(node.text);
    const target =
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'push'
        ? node.expression.expression
        : ts.isBinaryExpression(node) &&
            node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
            ts.isElementAccessExpression(node.left)
          ? node.left.expression
          : undefined;
    const binding = target && ts.isIdentifier(target) && this.checker.getSymbolAtLocation(target);
    if (binding) this.mutated.add(binding);
    ts.forEachChild(node, (child) => this.scan(child));
  }

  /** The values that the function assigns to a local with `=`. */
  assigned(local: ts.Symbol): ts.Expression[] {
    const values: ts.Expression[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(node.left) &&
        this.checker.getSymbolAtLocation(node.left) === local
      )
        values.push(node.right);
      ts.forEachChild(node, visit);
    };
    visit(this.declaration);
    return values;
  }

  noteQuotient(name: ts.Identifier, { expr }: Typed) {
    // Division converts each safe-integer operand to binary64.
    if (expr.kind !== 'binary' || expr.op !== '/') return;
    const { left, right } = expr;
    const symbol = this.checker.getSymbolAtLocation(name);
    if (symbol && left.kind === 'convert' && right.kind === 'convert') this.quotients.set(symbol, right.operand);
  }

  freshCallbackBinding() {
    let name: string;
    do name = '__rts_callback_' + ++this.callbackBinding;
    while (this.identifiers.has(name));
    this.identifiers.add(name);
    return name;
  }

  // Assume the numeric type of each input.
  refine(inputs: Param[]) {
    this.fn.requires.push(...this.requirements(inputs));
  }

  /** What the types of these inputs say about their values. */
  requirements(inputs: Param[]): Expr[] {
    const found: Expr[] = [];
    for (const input of inputs) {
      if (input.range) continue;
      const { refinement, name, sort, when: own } = input;
      for (const { refinement: type, when } of input.cases ?? (refinement ? [{ refinement, when: own }] : [])) {
        const requirement = isArray(sort)
          ? numericRefinement(type.slice(0, -2), name, this.fn.loc, true, elementSort(sort))
          : numericRefinement(type, name, this.fn.loc, false, sort as Sort);
        // In an array of records, each element has its own tag.
        if (requirement && when && requirement.kind === 'quantifier' && isArray(sort))
          found.push({ ...requirement, body: ifPresent(when, requirement.body, requirement.name) });
        else if (requirement) found.push(when ? ifPresent(when, requirement) : requirement);
      }
    }
    return found;
  }

  proofContext(mode: Mode) {
    return !mode.loopTest && (mode.inContract || mode.inAssertion || this.fn.spec || this.fn.lemma);
  }

  introduce(id: ts.Identifier, scope: Scope, allowed = false, path?: string) {
    let name = id.text;
    // Projections move code between scopes by text, so a shadowed name there could mean another binding.
    if (this.projected && !allowed && scope.has('#' + name)) fail(id, 'Shadowing is unsupported in isolated mode');
    while (scope.has('#' + name)) name = id.text + '#' + ++this.renamed;
    scope.set('#' + name, 'boolean');
    // These describe a binding of the same name in a scope that has ended.
    this.mutable.delete(name);
    this.newArrays.delete(name);
    this.collections.delete(name);
    this.dates.delete(name);
    this.names.set(this.checker.getSymbolAtLocation(id)!, path ?? name);
    return name;
  }

  /** The array that a field of an object holds, as in `order.items`. */
  fieldArray(node: ts.Expression): RecordPath | undefined {
    if (!ts.isPropertyAccessExpression(node)) return;
    const pathOf = (at: ts.Expression): RecordPath | undefined => {
      if (ts.isParenthesizedExpression(at) || ts.isNonNullExpression(at)) return pathOf(at.expression);
      const part = this.parts.get(at);
      if (part) return part.records;
      if (ts.isIdentifier(at)) return this.recordParams.get(this.checker.getSymbolAtLocation(at)!);
      if (!ts.isPropertyAccessExpression(at) || at.questionDotToken) return;
      const object = pathOf(at.expression);
      if (!object || typeof object.sort === 'string' || object.array) return;
      const field = object.sort.find(({ name }) => name === at.name.text);
      return (
        field && {
          name: object.name + '.' + field.name,
          sort: field.sort,
          ...(field.array && { array: field.array }),
          ...((field.when ?? object.when) && { when: field.when ?? object.when }),
        }
      );
    };
    const path = pathOf(node);
    if (path?.array && path.when) fail(node, unprovedArray(node));
    return path?.array && path;
  }

  /** Whether an expression has an IR name: an identifier, an array in a field, or an array that got a name. */
  isName(node: ts.Expression) {
    return ts.isIdentifier(node) || this.parts.has(node) || !!this.spreadSet(node) || !!this.fieldArray(node);
  }

  /** Whether an expression is the name of a parameter that is a Set. */
  isSet(node: ts.Expression) {
    return ts.isIdentifier(node) && this.fn.params.some((p) => p.set && p.name === this.irName(node));
  }

  /** The entries of a parameter that is a Map. */
  mapOf(node: ts.Expression) {
    let name = node;
    while (ts.isParenthesizedExpression(name) || ts.isNonNullExpression(name)) name = name.expression;
    const path = ts.isIdentifier(name) && this.recordParams.get(this.checker.getSymbolAtLocation(name)!);
    return path && path.array && this.isMap(path) ? path : undefined;
  }

  /** Whether a path leads to the entries of a Map, or into one of them. */
  isMap({ name, map }: RecordPath) {
    const root = name.split('[]')[0];
    return !!map || !!this.fn.records?.some((r) => r.map && r.name === root);
  }

  /** The entries that `map`, `map.entries()` or `[...map]` gives. */
  entriesOf(node: ts.Expression) {
    const { of, part } = visitedPart(this.spreadSet(node) ?? node);
    return part === 'entries' || !part ? this.mapOf(of) : undefined;
  }

  /** The array of a Set or Map parameter that `set.values()`, `map.keys()` or `map.values()` visits. */
  listName(node: ts.Expression): string | undefined {
    const { of, part } = visitedPart(node);
    if (!part) return;
    if (this.isSet(of)) return part === 'entries' ? fail(node, pairsOfSet) : this.irName(of);
    const map = this.mapOf(of);
    return map && part !== 'entries' ? `${map.name}[].${part === 'keys' ? 'key' : 'value'}` : undefined;
  }

  /**
   * The Set or Map parameter whose content `[...set]` has. Nothing changes it, so this copy is the array that stands for
   * it.
   */
  private spreadSet(node: ts.Expression) {
    const [part, ...more] = ts.isArrayLiteralExpression(node) ? node.elements : [];
    return part &&
      !more.length &&
      ts.isSpreadElement(part) &&
      (this.isSet(part.expression) || this.mapOf(visitedPart(part.expression).of) || this.listName(part.expression))
      ? part.expression
      : undefined;
  }

  irName(id: ts.Expression): string {
    const part = this.parts.get(id) ?? this.fieldArray(id);
    if (part) return part.name;
    const set = this.spreadSet(id);
    if (set) return this.listName(set) ?? this.irName(set);
    const binding = ts.isShorthandPropertyAssignment(id.parent)
      ? this.checker.getShorthandAssignmentValueSymbol(id.parent)
      : this.checker.getSymbolAtLocation(id);
    return (binding && this.names.get(binding)) ?? '#unbound:' + id.getText();
  }

  // The function that a name means. A name that is not a checked function has none.
  signatureOf(node: ts.Node | undefined) {
    const name =
      node &&
      (ts.isIdentifier(node)
        ? declaredFunction(resolveSymbol(node, this.checker), this.functions)
        : this.functions.get(node as ts.PropertyAccessExpression));
    return name ? this.signatures.get(name) : undefined;
  }

  /** The values that a type, or the type of the elements, lists, or the kinds of a union of scalars. A specification is defined for each value of the sort. */
  listed(type: ts.TypeNode | undefined, array: boolean) {
    if (!type || this.fn.spec) return;
    const given = this.checker.getTypeFromTypeNode(type);
    const value = array ? this.checker.getIndexTypeOfType(given, ts.IndexKind.Number) : given;
    // A type parameter such as T extends 0 | 1 has at most the values of its constraint.
    const known = value && (hasDate(value) ? value : (this.checker.getBaseConstraintOfType(value) ?? value));
    if (!known) return;
    // The annotation of an optional parameter leaves undefined out.
    const parameter = this.declaration.parameters.find((p) => parameterType(p, this.checker) === type);
    const omitted = !!parameter && !parameter.initializer && nilOf(this.checker.getTypeAtLocation(parameter)).undefined;
    const nil = nilOf(known);
    const kinds = scalarUnion(known, { ...nil, undefined: nil.undefined || omitted }, true);
    return kinds ?? literalValues(this.checker.getNonNullableType(known));
  }

  /** Whether a value is an argument or the result of a checked function whose type lists the values it can have. */
  provesValue(at: ts.Node) {
    const { parent } = at;
    const call = ts.isCallExpression(parent) && this.signatureOf(parent.expression);
    if (call) {
      const parameter =
        call.declaration.parameters[(parent as ts.CallExpression).arguments.indexOf(at as ts.Expression)];
      const type = parameter && parameterType(parameter, this.checker);
      const input = call.fn.params.find(({ name }) => name === parameter?.name.getText());
      return !call.fn.spec && !!input && this.restricts(type, input.sort);
    }
    const { declaration } = this;
    const returned = ts.isReturnStatement(parent) ? ts.findAncestor(at, ts.isFunctionLike) : parent;
    return returned === declaration && this.restricts(resultAnnotation(declaration, this.checker), this.fn.sort);
  }

  restricts(type: ts.TypeNode | undefined, sort: Param['sort']) {
    // TypeScript can find a narrower type for a type parameter than the constraint, which is all that the solver proves.
    if (!type || generic(this.checker.getTypeFromTypeNode(type)) || isArray(sort)) return false;
    const values = this.listed(type, false);
    return !!values && !!numericRefinement(values, '', this.fn.loc, false, sort as Sort);
  }

  // A scalar refinement is a named predicate. Translate it into ordinary
  // obligations so calls, local writes and returns all use the same solver.
  obligation(
    type: ts.TypeNode | undefined,
    name: string,
    at: ts.Node,
    sort: Param['sort'] | undefined,
  ): { expr: Expr; refinement: string } | undefined {
    // The heap has the types of the elements of an array that the program can change.
    if (sort === 'object') return;
    if (isNullable(sort)) {
      const inner = this.freshCallbackBinding();
      const { base } = sortParts(sort);
      const check = this.obligation(scalarAnnotation(type), inner, at, base);
      if (!check) return;
      const loc = location(at);
      const operand: Expr = { kind: 'var', name, loc };
      const missing: Expr = { kind: 'literal', value: null, loc };
      const value: Expr = { kind: 'convert', target: base as Scalar, operand, loc };
      const expr: Expr = {
        kind: 'conditional',
        test: { kind: 'binary', op: '==', left: operand, right: missing, loc },
        yes: { kind: 'literal', value: true, loc },
        else: { kind: 'binding', name: inner, value, body: check.expr, loc },
        loc,
      };
      return { ...check, expr };
    }
    const array = arrayType(type, this.checker);
    const numericType =
      numericAnnotationName(array ? scalarAnnotation(array.element) : type, this.checker) ??
      (this.fn.heap ? listedValues(type) : this.listed(type, isArray(sort)));
    if (numericType) {
      const expr = numericRefinement(
        numericType,
        name,
        location(at),
        isArray(sort) || !!array,
        isArray(sort) ? elementSort(sort) : (sort as Sort | undefined),
      );
      if (expr) return { expr, refinement: isArray(sort) || array ? numericType + '[]' : numericType };
    }
    if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return;
    // A constant or function can share the name of the alias.
    const alias = resolveSymbol(type.typeName, this.checker)?.declarations?.find(ts.isTypeAliasDeclaration);
    if (!alias || !refinement(alias.getSourceFile(), alias.name.text)) return;
    if (this.fn.spec) fail(type, 'Specifications must use unrefined primitive types');
    const loc = location(at);
    const predicate = this.predicates.get(alias);
    const target = predicate && this.signatures.get(predicate)?.fn.params[0]?.sort;
    if (!target || isArray(target) || isCollection(target)) fail(type, 'Invalid refinement parameter');
    const actual = declared(primitive(this.checker.getTypeAtLocation(type), type), type, this.checker, this.policy);
    const input = convert({ sort: actual, expr: { kind: 'var', name, loc } }, target, type);
    const expr: Expr = { kind: 'call', name: predicate, args: [input], loc };
    return { expr, refinement: type.typeName.text };
  }

  write(stmt: Stmt, type: ts.TypeNode | undefined, name: string, at: ts.Node, sort: Sort): Stmt[] {
    const check = this.obligation(type, name, at, sort);
    return check ? [stmt, { kind: 'assert', loc: location(at), ...check }] : [stmt];
  }

  /** Lower the body of a function inside this one as a function of its own, with the same declarations and numbers. */
  inner(signature: Signature) {
    this.lowerFunction(signature, this, this.numbers);
  }

  expression(node: ts.Expression, scope: Scope, mode: Mode, use: Use = {}): Typed {
    const value = this.lowerExpression(this, node, scope, mode, use);
    if (value.sort === 'unknown') value.kinds = allKinds(this.checker.getTypeAtLocation(node));
    if (!this.nullable || use.statement || use.array || this.proofContext(mode)) return value;
    // The checker does not know the default of a parameter in another file, or a getter there.
    if (node.getSourceFile() !== this.declaration.getSourceFile()) return value;
    const proved = (at: ts.Node) => this.provesValue(at);
    const type = this.checker.getTypeAtLocation(node);
    const { flags } = type;
    // A wrong type predicate can lead here. TypeScript accepts such a value for every type and leaves it out of a union.
    // A value of a type parameter stays opaque.
    if (flags & ts.TypeFlags.Never && !isGeneric(sortParts(value.sort).base) && reliedOn(node, this.checker, proved))
      fail(
        node,
        'TypeScript finds that no value can get here, which the checker does not prove. If that is right, write a throw here',
      );
    const integer = sortParts(value.sort).base === 'number';
    refuseFalsy(node, this.checker, integer, proved, (left) => neverMissing(this, left, scope));
    // TypeScript accepts it for a type such as 0 | 1, but no sort does.
    if (isAny(type) && value.sort !== 'unknown') return { sort: 'unknown', expr: convert(value, 'unknown', node) };
    return value;
  }

  statement(node: ts.Statement, scope: Scope): Stmt[] {
    return this.withCalls(node, () => this.lowerStatement(this, node, scope));
  }

  /** Lower statements, and mark them if the source has a call outside the statements in it. */
  withCalls(node: ts.Node, lower: () => Stmt[]): Stmt[] {
    const { hiddenCalls } = this;
    const made = lower();
    if (hasCall(node, this.checker) || this.hiddenCalls > hiddenCalls) for (const stmt of made) stmt.calls ??= true;
    return made;
  }

  /** A test that asks only whether a value is true. The operands of its `&&` and `||` can have different sorts. */
  condition(node: ts.Expression, scope: Scope, mode: Mode): Expr {
    if (ts.isParenthesizedExpression(node)) return this.condition(node.expression, scope, mode);
    const op = ts.isBinaryExpression(node) ? node.operatorToken.getText() : '';
    if (!ts.isBinaryExpression(node) || !/^(?:&&|\|\|)$/.test(op))
      return truth(this.expression(node, scope, mode, { condition: true }), node, fail);
    const [left, right] = [node.left, node.right].map((side) => this.condition(side, scope, mode));
    return { kind: 'binary', op, left: left!, right: right!, loc: location(node) };
  }

  expected(node: ts.Expression, scope: Scope, mode: Mode, sort: Sort): Expr {
    return convert(this.expression(node, scope, mode), sort, node);
  }
}
