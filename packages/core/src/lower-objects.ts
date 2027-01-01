import { builtIn } from './extensions.js';
import ts from 'typescript';
import {
  type Expr,
  type ExternalCall,
  type ExternalMethod,
  type Location,
  type Param,
  type Sort,
  type Stmt,
  nullable,
  numericRefinement,
  sortParts,
} from '@verifyscript/ir';
import { nilOf } from './declared-sorts.js';
import {
  type Library,
  packFile,
  packOf,
  pageObjects,
  platformFile,
  platformGlobal,
  timerFunctions,
} from './library.js';
import type { Scope } from './loop-inference.js';
import { convert, nothing, executable, type Lowering, type Mode } from './lowering.js';
import { unwrap } from './module-writes.js';
import { webAttribute, webDeclaration, webType } from './patches.js';
import { packageName } from './schema-parts.js';
import { parsedText, type Typed } from './scalar.js';
import { isGlobal } from './scopes.js';
import { fail, location } from './unsupported.js';
import { unsupportedStyle } from './unsupported-styles.js';

/** A standard ArrayBuffer or SharedArrayBuffer, including either alternative of ArrayBufferLike. */
export function platformBuffer(type: ts.Type): boolean {
  if (type.isUnion()) return type.types.every(platformBuffer);
  const symbol = type.getSymbol();
  return (
    !!symbol &&
    (symbol.name === 'ArrayBuffer' || symbol.name === 'SharedArrayBuffer') &&
    !!symbol.declarations?.every((d) => platformFile(d.getSourceFile()) || packFile(d.getSourceFile()))
  );
}

/** The unobservable identity of an ES buffer, when a comparison or a call needs it. */
export function bufferIdentity(lowering: Lowering, path: string) {
  const library = lowering.objects.get(path);
  if (
    !library ||
    packOf(library.file) !== 'es' ||
    (library !== lowering.libs.get('ArrayBuffer') && library !== lowering.libs.get('SharedArrayBuffer'))
  )
    return;
  const name = path + '.#buffer';
  if (!lowering.fn.params.some((p) => p.name === name)) lowering.fn.params.push({ name, sort: 'bigint' });
  return name;
}

/** Buffer identity includes the length, but distinct buffers can have equal lengths. */
export function sameBuffer(lowering: Lowering, node: ts.BinaryExpression): Typed | undefined {
  if (!lowering.objects.size || !ts.isIdentifier(node.left) || !ts.isIdentifier(node.right)) return;
  const left = lowering.nameOf(node.left);
  const right = lowering.nameOf(node.right);
  if (!lowering.objects.has(left) || !lowering.objects.has(right)) return;
  const loc = location(node);
  const identity = '.#buffer';
  if (!bufferIdentity(lowering, left) || !bufferIdentity(lowering, right)) return;
  const same = (key: string): Expr => ({
    kind: 'binary',
    op: '===',
    left: input(lowering, loc, left + key, guardOf(lowering, left)),
    right: input(lowering, loc, right + key, guardOf(lowering, right)),
    loc,
  });
  return { sort: 'boolean', expr: { kind: 'binary', op: '&&', left: same(identity), right: same('.byteLength'), loc } };
}

// Every field with a scalar type is an input of the function.
export function libraryInputs(name: string, library: Library, mixed: boolean, at: ts.Node): Param[] {
  return [...library.fields].flatMap(([field, { nullable, state, ...info }]) => {
    if (info.sort.startsWith('float') && !mixed) {
      if (state) return [];
      fail(at, 'Floating library fields require mixed mode');
    }
    const path = name + '.' + field;
    return [{ name: path, ...info }, ...(nullable ? [{ name: path + ' !== null', sort: 'boolean' as const }] : [])];
  });
}

// A library object is never a value. A path such as `event.target` names its fields, which become
// inputs when the path is first used, because types such as Node contain themselves.
export function objectPath(lowering: Lowering, node: ts.Expression): string | undefined {
  const { objects } = lowering;
  // Every read through the path checks that it is not null.
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return objectPath(lowering, node.expression);
  if (ts.isIdentifier(node)) {
    const name = lowering.nameOf(node);
    return objects.has(name) ? name : undefined;
  }
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
  const owner = objectPath(lowering, node.expression);
  if (!owner) return;
  const key = node.name.text;
  const { fields, objects: nested, accessors } = objects.get(owner)!;
  if (nested.has(key)) return nestedPath(lowering, owner, key, node);
  return fields.has(key) ||
    accessors.has(key) ||
    webField(node, lowering.checker) ||
    isPageWrite(node, lowering.checker)
    ? undefined
    : fail(node, 'Expected a declared library field');
}

/** The path of the object in a field of another one. Its fields become inputs. */
export function nestedPath(lowering: Lowering, owner: string, key: string, node: ts.Node): string {
  const { libs, fn, objects, mixed, guards } = lowering;
  const name = owner + '.' + key;
  if (objects.has(name)) return name;
  const field = objects.get(owner)!.objects.get(key)!;
  const library = libs.get(field.type)!;
  objects.set(name, library);
  const inputs = libraryInputs(name, library, mixed, node);
  fn.params.push(...inputs);
  if (field.nullable) fn.params.push({ name: name + ' !== null', sort: 'boolean' });
  guards.set(name, [...guardOf(lowering, owner), ...(field.nullable ? [name + ' !== null'] : [])]);
  lowering.refine(inputs);
  return name;
}

export function guardOf(lowering: Lowering, path: string) {
  const { fieldsRead, guards } = lowering;
  const flags = guards.get(path) ?? [];
  for (const flag of flags) fieldsRead.add(flag);
  return flags;
}

// A field with a scalar type, as the path of its object and its name. A const can name one that can be null.
export function fieldPath(lowering: Lowering, node: ts.Expression): [owner: string, key: string] | undefined {
  const { objects } = lowering;
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return fieldPath(lowering, node.expression);
  if (ts.isIdentifier(node)) {
    const name = lowering.nameOf(node);
    const dot = name.lastIndexOf('.');
    const owner = name.slice(0, dot);
    // The name of an array in a record has a dot too, as `r.data`.
    return dot > 0 && objects.has(owner) && !objects.has(name) ? [owner, name.slice(dot + 1)] : undefined;
  }
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
  const owner = objectPath(lowering, node.expression);
  return owner && objects.get(owner)!.fields.has(node.name.text) ? [owner, node.name.text] : undefined;
}

export function input(lowering: Lowering, loc: Location, name: string, guard: string[]): Expr {
  const { fieldsRead } = lowering;
  for (const key of [name, ...guard]) fieldsRead.add(key);
  return { loc, kind: 'var', name, ...(guard.length && { guard }) };
}

export function fieldValue(lowering: Lowering, loc: Location, [owner, key]: [string, string]): Typed {
  const { objects } = lowering;
  const { sort, nullable } = objects.get(owner)!.fields.get(key)!;
  const name = owner + '.' + key;
  return {
    sort,
    expr: input(lowering, loc, name, [...guardOf(lowering, owner), ...(nullable ? [name + ' !== null'] : [])]),
  };
}

// Whether an object or a field is there, for one that can be null.
export function presence(lowering: Lowering, node: ts.Expression): Expr | undefined {
  const { objects } = lowering;
  const object = objectPath(lowering, node);
  const field = object ? undefined : fieldPath(lowering, node);
  if (object) {
    const flags = guardOf(lowering, object);
    return flags.at(-1) === object + ' !== null'
      ? input(lowering, location(node), flags.at(-1)!, flags.slice(0, -1))
      : undefined;
  }
  if (field && objects.get(field[0])?.fields.get(field[1])?.nullable)
    return input(lowering, location(node), field.join('.') + ' !== null', guardOf(lowering, field[0]));
}

export function whole(lowering: Lowering, node: ts.Expression): never {
  const hint = presence(lowering, node) ? '. Compare this one with null' : '';
  return fail(node, 'Whole library objects cannot be used as values' + hint);
}

const primitives =
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.StringLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined;
const primitive = (type: ts.Type): boolean =>
  type.isUnion()
    ? type.types.every(primitive)
    : type.isIntersection()
      ? type.types.some(primitive)
      : !!(type.flags & primitives);

/** An object of a class that a package declares. */
export function packageObject(type: ts.Type): Library | undefined {
  const symbol = type.flags & ts.TypeFlags.Object ? type.getSymbol() : undefined;
  const declarations = symbol?.declarations ?? [];
  const ofPackage = (d: ts.Declaration) => {
    const file = d.getSourceFile();
    // A class can have a namespace with its name.
    const kind = ts.isClassDeclaration(d) || ts.isModuleDeclaration(d);
    return kind && file.isDeclarationFile && !!packageName(file.fileName) && !platformFile(file);
  };
  if (!symbol || !declarations.some(ts.isClassDeclaration) || !declarations.every(ofPackage)) return;
  return {
    file: declarations[0]!.getSourceFile().fileName,
    fields: new Map(),
    objects: new Map(),
    methods: new Map(),
    external: new Map(),
    accessors: new Map(),
    unknown: symbol.name,
  };
}

/** Whether a function calls a method of a parameter, itself or through a function that it passes the parameter to. */
function callsMethod(
  param: ts.ParameterDeclaration,
  checker: ts.TypeChecker,
  seen = new Set<ts.ParameterDeclaration>(),
): boolean {
  if (seen.has(param) || !ts.isIdentifier(param.name)) return false;
  seen.add(param);
  const symbol = checker.getSymbolAtLocation(param.name);
  const isParam = (node: ts.Expression) => ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol;
  const visit = (node: ts.Node): boolean => {
    if (ts.isCallExpression(node)) {
      const { expression: callee } = node;
      if (ts.isPropertyAccessExpression(callee) && isParam(callee.expression))
        if ((checker.getSymbolAtLocation(callee.name)?.flags ?? 0) & ts.SymbolFlags.Method) return true;
      const parameters = checker.getResolvedSignature(node)?.declaration?.parameters;
      const passed = node.arguments.some((arg, i) => {
        const to = isParam(arg) ? parameters?.[i] : undefined;
        return !!to && ts.isParameter(to) && callsMethod(to, checker, seen);
      });
      if (passed) return true;
    }
    return !!ts.forEachChild(node, visit);
  };
  return visit(param.parent);
}

/**
 * The parameter of a checked function whose type is a class of a package without contracts, if a method of it is called.
 * Any other one is read as a record, whose fields do not change.
 */
export function packageParameter(
  param: ts.ParameterDeclaration,
  fn: ts.FunctionLikeDeclaration,
  checker: ts.TypeChecker,
  approves: (name: string) => boolean,
) {
  const opaque = (p: ts.ParameterDeclaration) => {
    const found = packageObject(checker.getTypeAtLocation(p));
    return found && callsMethod(p, checker) ? found : undefined;
  };
  const object = opaque(param);
  if (!object) return;
  const from = packageName(object.file)!;
  if (!approves(from) && !approves(object.file))
    fail(param, `Cannot use ${object.unknown}: the types of ${from} are not approved`);
  // Nothing says what its methods change. They cannot reach a primitive value or an object that the function makes.
  const changed = fn.parameters.find((p) => p !== param && !primitive(checker.getTypeAtLocation(p)) && !opaque(p));
  if (changed)
    fail(
      changed,
      `The methods of ${param.name.getText()} can change this object, because no contract describes ${object.unknown}. Pass the values that the function needs`,
    );
  return object;
}

/** A call of a method that a package declares without a contract. It can throw, and only the type of its result is known. */
function packageCall(
  lowering: Lowering,
  call: ts.CallExpression,
  receiver: string,
  type: string,
  scope: Scope,
  mode: Mode,
  presenceOnly = false,
): ExternalCall {
  const { checker, mixed, float64 } = lowering;
  if (lowering.proofContext(mode) || mode.quantified)
    fail(call, 'External methods are only supported in executable code');
  const name = type + '.' + (call.expression as ts.PropertyAccessExpression).name.text;
  const signature = checker.getResolvedSignature(call);
  const at = signature?.declaration;
  if (!at || !(ts.isMethodDeclaration(at) || ts.isMethodSignature(at)))
    return fail(call, `Expected a method that the package declares, found ${name}`);
  // The caller chooses the type arguments, so the package does not declare what they say about the result.
  if (at.typeParameters)
    fail(call, `${name} has type parameters of its own, so its declaration does not give the type of its result`);
  const result = checker.getReturnTypeOfSignature(signature);
  const sort = presenceOnly ? 'boolean' : result.flags & ts.TypeFlags.Void ? 'void' : scalarSort(result, checker);
  if (!sort)
    return fail(
      call,
      `${name} gives an object. Expected a scalar result or a nullable instance of the same class tested against null`,
    );
  if (sort.startsWith('float') && !mixed && !float64) fail(call, `${name} gives a number, which requires float64 mode`);
  const args = call.arguments.map((arg) => {
    if (ts.isSpreadElement(arg) || !primitive(checker.getTypeAtLocation(arg)))
      fail(arg, `Pass only scalars to ${name}, because no contract says what it changes`);
    return lowering.expression(arg, scope, executable);
  });
  return {
    kind: 'external',
    loc: location(call),
    receiver,
    args: args.map(({ expr }) => expr),
    guard: [],
    spec: {
      name,
      params: args.map((arg, i) => ({ name: 'arg' + i, sort: arg.sort })),
      fields: new Set(),
      float64: sort.startsWith('float'),
      sort,
      requires: [],
      ensures: [],
      throws: true,
      declaration: {
        package: packageName(at.getSourceFile().fileName),
        name,
        declaration: at.getText(),
        ...location(at),
      },
    },
  };
}

/** A nullable result of the same class as the opaque receiver. The call chooses whether it is present. */
export function packageResult(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode) {
  if (
    !ts.isCallExpression(node) ||
    node.questionDotToken ||
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.questionDotToken ||
    !ts.isIdentifier(node.expression.expression)
  )
    return;
  const receiver = node.expression.expression;
  const path = objectPath(lowering, receiver);
  const library = path && lowering.objects.get(path);
  if (!path || !library || !library.unknown) return;
  const { checker } = lowering;
  const signature = checker.getResolvedSignature(node);
  if (!signature || !signature.declaration || !ts.isClassDeclaration(signature.declaration.parent)) return;
  const cls = signature.declaration.parent;
  const result = checker.getReturnTypeOfSignature(signature);
  const nil = nilOf(result);
  const type = checker.getNonNullableType(result);
  if (
    !nil.null ||
    nil.undefined ||
    type !== checker.getTypeAtLocation(receiver) ||
    cls.typeParameters ||
    cls.heritageClauses ||
    cls.getSourceFile().fileName !== library.file ||
    type.symbol?.valueDeclaration !== cls
  )
    return;
  return { call: packageCall(lowering, node, path, library.unknown, scope, mode, true), type };
}

/** A call can change an earlier result. Keep its readonly fields only until a direct return without calls. */
export function packageLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope) {
  if (
    !d.initializer ||
    !ts.isCallExpression(d.initializer) ||
    d.type ||
    !ts.isIdentifier(d.name) ||
    !ts.isVariableDeclarationList(d.parent) ||
    d.parent.declarations.length !== 1 ||
    !(d.parent.flags & ts.NodeFlags.Const)
  )
    return;
  const statement = d.parent.parent;
  const block = statement.parent;
  if (!ts.isBlock(block) || block !== lowering.declaration.body || block.statements.at(-2) !== statement) return;
  const last = block.statements.at(-1);
  if (!last || !ts.isReturnStatement(last) || !last.expression) return;
  const found = packageResult(lowering, d.initializer, scope, executable);
  if (!found) return;
  const { call, type } = found;
  const { checker } = lowering;
  const symbol = checker.getSymbolAtLocation(d.name)!;
  const simple = (expr: ts.Expression): boolean => {
    if (ts.isConditionalExpression(expr))
      return simple(expr.condition) && simple(expr.whenTrue) && simple(expr.whenFalse);
    if (ts.isParenthesizedExpression(expr)) return simple(expr.expression);
    if (ts.isBinaryExpression(expr))
      return (
        ['===', '!==', '&&', '||'].includes(expr.operatorToken.getText()) && simple(expr.left) && simple(expr.right)
      );
    if (ts.isPropertyAccessExpression(expr))
      return ts.isIdentifier(expr.expression) && checker.getSymbolAtLocation(expr.expression) === symbol;
    return ts.isIdentifier(expr) || expr.kind === ts.SyntaxKind.NullKeyword || ts.isLiteralExpression(expr);
  };
  if (!simple(last.expression)) fail(last, 'Return the package object without another call or change');
  const fields: { name: string; sort: Sort }[] = [];
  for (const property of type.getProperties()) {
    const at = property.valueDeclaration;
    if (at && ts.isMethodDeclaration(at)) continue;
    const sort = at && scalarSort(checker.getTypeOfSymbolAtLocation(property, at), checker);
    if (
      !at ||
      !ts.isPropertyDeclaration(at) ||
      !ts.isIdentifier(at.name) ||
      at.questionToken ||
      !at.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) ||
      !sort ||
      (sort.startsWith('float') && !lowering.mixed && !lowering.float64)
    )
      fail(d, 'A package result needs readonly scalar data fields');
    fields.push({ name: property.name, sort });
  }
  const name = lowering.introduce(d.name, scope);
  const loc = location(d);
  const made: Stmt[] = [
    {
      kind: 'const',
      name,
      loc,
      expr: {
        kind: 'conditional',
        test: call,
        yes: convert({ sort: 'boolean', expr: { kind: 'literal', value: true, loc } }, 'boolean|null', d),
        else: convert(nothing(null, loc), 'boolean|null', d),
        loc,
      },
    },
  ];
  for (const field of fields) {
    const spec = unknownField(call.spec.name + '.' + field.name, field.sort);
    made.push({
      kind: 'const',
      name: name + '.' + field.name,
      loc,
      expr: { kind: 'external', loc, receiver: call.receiver, spec, args: [] },
    });
  }
  return { name, symbol, fields, made };
}

export function external(
  lowering: Lowering,
  call: ts.CallExpression,
  scope: Scope,
  mode: Mode,
  access: ts.Expression = call.expression,
  mathMethod?: string,
): ExternalCall | undefined {
  const { checker, libs, objects, mixed, float64, fieldsRead } = lowering;
  // The global parseFloat and parseInt are the functions of Number with these names.
  const parse =
    ts.isIdentifier(access) &&
    (access.text === 'parseFloat' || access.text === 'parseInt') &&
    builtIn(checker.getSymbolAtLocation(access)?.valueDeclaration);
  if (call.questionDotToken) return;
  if (!mathMethod && !parse && (!ts.isPropertyAccessExpression(access) || access.questionDotToken)) return;
  const owner = mathMethod ? access : ts.isPropertyAccessExpression(access) ? access.expression : undefined;
  const path = !mathMethod && owner ? objectPath(lowering, owner) : undefined;
  const object = path ? objects.get(path) : undefined;
  const receiver = path ?? owner?.getText() ?? 'Number';
  const global = receiver === 'Math' ? receiver : ['Number', 'Date'].includes(receiver) && receiver + 'Constructor';
  const method = mathMethod ?? (ts.isPropertyAccessExpression(access) ? access.name.text : access.getText());
  if (object?.unknown) return packageCall(lowering, call, path!, object.unknown, scope, mode);
  if (
    object &&
    object === libs.get('SVGPathElement') &&
    webMethod(call, 'getTotalLength', checker) &&
    !call.arguments.length
  ) {
    if (!mixed && !float64) fail(call, 'getTotalLength requires float64 mode');
    if (lowering.proofContext(mode) || mode.quantified)
      fail(call, 'Read the SVG length into a local before checking it');
    const spec = unknownField('SVGPathElement.getTotalLength', 'float64');
    spec.throws = true;
    const at = checker.getResolvedSignature(call)!.declaration!;
    spec.declaration = { name: spec.name, declaration: at.getText(), ...location(at) };
    return { kind: 'external', receiver, spec, loc: location(call), args: [], guard: guardOf(lowering, receiver) };
  }
  if (object && webMethod(call, 'matches', checker)) return matchCall(lowering, call, path!, scope, mode);
  const spec = (object ?? (global ? libs.get(global) : undefined))?.external.get(method);
  if (!spec) return;
  if (owner && !object && !builtIn(checker.getSymbolAtLocation(owner)?.valueDeclaration))
    fail(call, 'Expected the global ' + receiver + ' object');
  if (!mixed && spec.float64 !== float64)
    fail(call, spec.name + ' requires ' + (spec.float64 ? 'float64' : 'safe-integer') + ' mode');
  const parsed =
    mode.inCallback &&
    !lowering.proofContext(mode) &&
    !object &&
    spec.name === 'NumberConstructor.parseFloat' &&
    spec.sort === 'float64';
  if (!parsed && (lowering.proofContext(mode) || mode.quantified))
    fail(call, 'External methods are only supported in executable code');
  const required = spec.params.filter((p) => !p.optional).length;
  if (call.typeArguments || call.arguments.length < required || call.arguments.length > spec.params.length)
    fail(call, 'Invalid argument count for ' + spec.name);
  for (const key of [...spec.fields].map((field) => receiver + '.' + field)) fieldsRead.add(key);
  const parses = /^NumberConstructor\.parse(?:Float|Int)$/.test(spec.name);
  const args = call.arguments.map((arg, i) => {
    const value = lowering.expression(arg, scope, mode);
    return (parses && !i && parsedText(value)) || convert(value, spec.params[i]!.sort, arg);
  });
  return {
    kind: 'external',
    loc: location(call),
    receiver,
    spec,
    args,
    ...(path && { guard: guardOf(lowering, path) }),
  };
}

/** Whether TypeScript's own library declares the method that is called for the DOM. */
const webMethod = (call: ts.Expression, name: string, checker: ts.TypeChecker): call is WebCall =>
  ts.isCallExpression(call) &&
  !call.questionDotToken &&
  ts.isPropertyAccessExpression(call.expression) &&
  !call.expression.questionDotToken &&
  call.expression.name.text === name &&
  !!checker.getSymbolAtLocation(call.expression.name)?.declarations?.every(webType);
type WebCall = ts.CallExpression & { expression: ts.PropertyAccessExpression };

// Selectors with names, classes, IDs and attributes. Every browser accepts them, and only the page changes what they match.
const identifier = '-?[A-Za-z_][\\w-]*';
const compound = `(?=[^\\s,])(?:${identifier}|\\*)?(?:[.#]${identifier}|\\[${identifier}(?:[~^$*]?="[^"\\\\\\n\\r\\f]*")?\\])*`;
const plainSelector = new RegExp(`^${compound}(?:\\s*,\\s*${compound})*$`);

/** A literal selector or membership query is stable until the page changes. */
export function matchInput({ fn }: Lowering, path: string, selector: string, method = 'matches'): string {
  const name = `${path}.${method}(${JSON.stringify(selector)})`;
  if (!fn.params.some((p) => p.name === name)) fn.params.push({ name, sort: 'boolean' });
  return name;
}

/** `element.matches('button')`, which stays the same until something changes the page, like a field of the element. */
export function selectorMatch(lowering: Lowering, node: ts.Expression): Typed | undefined {
  const has = webMethod(node, 'has', lowering.checker);
  if (!has && !webMethod(node, 'matches', lowering.checker)) return;
  const [selector] = node.arguments;
  const path = objectPath(lowering, node.expression.expression);
  if (!path || !selector || !ts.isStringLiteralLike(selector) || node.arguments.length !== 1) return;
  if (has) {
    const object = lowering.objects.get(path)!;
    if (
      packOf(object.file) !== 'dom' ||
      !['Headers', 'FormData', 'URLSearchParams'].some((type) => object === lowering.libs.get(type))
    )
      return;
    if (object === lowering.libs.get('Headers') && !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(selector.text))
      fail(selector, 'Headers.has needs a valid HTTP field name');
  } else if (!plainSelector.test(selector.text)) return;
  // Any method of an object of a package can change the page, so `packageCall` gives each call a value of its own.
  if (lowering.objects.get(path)?.unknown) return;
  const name = matchInput(lowering, path, selector.text, has ? 'has' : 'matches');
  return { sort: 'boolean', expr: input(lowering, location(node), name, guardOf(lowering, path)) };
}

/** A call of `matches` with any other selector. It throws for an invalid one, and the state of the page can decide. */
function matchCall(
  lowering: Lowering,
  call: ts.CallExpression,
  receiver: string,
  scope: Scope,
  mode: Mode,
): ExternalCall {
  if (lowering.proofContext(mode) || mode.quantified)
    fail(
      call,
      'A contract can call matches only with a text of names, classes, IDs and attributes, such as "button, .link"',
    );
  const at = lowering.checker.getResolvedSignature(call)!.declaration!;
  const name = 'Element.matches';
  const args = call.arguments.map((arg) => lowering.expected(arg, scope, mode, 'string'));
  return {
    kind: 'external',
    loc: location(call),
    receiver,
    args,
    guard: guardOf(lowering, receiver),
    spec: {
      name,
      params: [{ name: 'selectors', sort: 'string' }],
      fields: new Set(),
      float64: false,
      sort: 'boolean',
      requires: [],
      ensures: [],
      throws: true,
      declaration: { name, declaration: at.getText(), ...location(at) },
    },
  };
}

/**
 * A null target is never an Element. On a real target the answer can go either way,
 * including for an element from another realm.
 */
export function elementTest(lowering: Lowering, node: ts.Expression, mode: Mode): Typed | undefined {
  if (
    !ts.isBinaryExpression(node) ||
    node.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword ||
    !platformGlobal(node.right, lowering.checker) ||
    node.right.text !== 'Element' ||
    lowering.proofContext(mode) ||
    mode.quantified
  )
    return;
  const path = objectPath(lowering, node.left);
  if (!path || lowering.objects.get(path) !== lowering.libs.get('EventTarget')) return;
  const loc = location(node);
  const present = presence(lowering, node.left);
  const test: Expr = { kind: 'apply', name: '#element', sort: 'boolean', args: [], fresh: true, loc };
  return { sort: 'boolean', expr: present ? { kind: 'binary', op: '&&', left: present, right: test, loc } : test };
}

/** The object whose `getBoundingClientRect()` an expression calls. */
function measuredObject(lowering: Lowering, givenNode: ts.Expression): string | undefined {
  const node = unwrap(givenNode);
  return webMethod(node, 'getBoundingClientRect', lowering.checker) && lowering.libs.has('DOMRect')
    ? objectPath(lowering, node.expression.expression)
    : undefined;
}

/** `element.getBoundingClientRect().left`. Each call gives values of its own, because the layout can change. */
export function measuredField(lowering: Lowering, node: ts.Expression, mode: Mode): Typed | undefined {
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
  const receiver = measuredObject(lowering, node.expression);
  if (receiver) return freshRead(lowering, node, mode, 'DOMRect', { receiver, guard: guardOf(lowering, receiver) });
}

/** `const rect = element.getBoundingClientRect()`. Nothing else has this object, so its fields are constants. */
export function measurement(
  lowering: Lowering,
  id: ts.Identifier,
  value: ts.Expression,
  scope: Scope,
): Stmt[] | undefined {
  const receiver = measuredObject(lowering, value);
  if (!receiver) return;
  if (!lowering.mixed) fail(value, 'Floating library fields require mixed mode');
  const library = lowering.libs.get('DOMRect')!;
  const path = lowering.freshCallbackBinding();
  lowering.introduce(id, scope, false, path);
  lowering.objects.set(path, library);
  lowering.measured.add(path);
  const loc = location(value);
  const guard = guardOf(lowering, receiver);
  return [...library.fields].map(([key, { sort }]) => ({
    kind: 'const',
    name: path + '.' + key,
    loc,
    expr: { kind: 'external', loc, receiver, guard, args: [], spec: unknownField('DOMRect.' + key, sort) },
  }));
}

const unknownField = (name: string, sort: Sort): ExternalMethod => ({
  name,
  params: [],
  fields: new Set(),
  float64: sort.startsWith('float'),
  sort,
  requires: [],
  ensures: [],
});

/** The Window contract guarantees both the document and its element factory on a page.
 * Check the global first, even when the result is needed only as a condition. */
export function documentTest(lowering: Lowering, node: ts.Expression, condition: boolean): Typed | undefined {
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
  const { checker, libs } = lowering;
  const call = node.parent;
  if (
    !condition &&
    !(
      ts.isCallExpression(call) &&
      call.arguments[0] === node &&
      platformGlobal(call.expression, checker) &&
      call.expression.text === 'Boolean'
    )
  )
    return;
  const doc = node.name.text === 'createElement' ? node.expression : node;
  if (
    !ts.isPropertyAccessExpression(doc) ||
    doc.questionDotToken ||
    doc.name.text !== 'document' ||
    !platformGlobal(doc.expression, checker) ||
    doc.expression.text !== 'window' ||
    !libs.get('Window')?.objects.has('document')
  )
    return;
  const loc = location(node);
  const spec = unknownField(doc === node ? 'Window.document' : 'Window.document.createElement', 'boolean');
  // The pack declares the document. The factory is a method from TypeScript's DOM library.
  if (doc !== node) {
    const declarations = checker.getSymbolAtLocation(node.name)?.declarations;
    const at = declarations?.[0];
    if (!at || !declarations!.every(webType)) return;
    spec.declaration = { name: spec.name, declaration: at.getText(), ...location(at) };
  }
  spec.requires.push({ kind: 'test', test: 'defined', of: 'window', loc });
  spec.asks = ["window does not exist everywhere. Test typeof window !== 'undefined' first"];
  spec.ensures.push({ kind: 'var', name: 'result', loc });
  return { sort: 'boolean', expr: { kind: 'external', receiver: 'window', spec, args: [], loc } };
}

/** Direct lookup can throw where the binding is missing. On normal return it tests the same
 * presence bit as a typeof check. */
export function pagePresence(lowering: Lowering, id: ts.Expression, differs: boolean, mode: Mode): Typed | undefined {
  if (
    !platformGlobal(id, lowering.checker) ||
    !pageObjects.includes(id.text) ||
    !lowering.libs.get('Window')?.objects.has(id.text) ||
    lowering.proofContext(mode) ||
    mode.quantified
  )
    return;
  const loc = location(id);
  const spec = unknownField('Window.' + id.text, 'boolean');
  spec.throws = true;
  spec.ensures.push({
    kind: 'binary',
    op: differs ? '===' : '!==',
    left: { kind: 'var', name: 'result', loc },
    right: { kind: 'test', test: 'defined', of: id.text, loc },
    loc,
  });
  return { sort: 'boolean', expr: { kind: 'external', receiver: id.text, spec, args: [], loc } };
}

/** Browser operations with a fresh scalar result on each normal return. Keep the throw path for
 * missing globals, invalid encoded data and invalid URLs. */
export function hostResult(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!ts.isCallExpression(node) && !(ts.isPropertyAccessExpression(node) && ts.isNewExpression(node.expression)))
    return;
  const { checker, libs } = lowering;
  const loc = location(node);
  const call = (name: string, spec: ExternalMethod, args: Expr[]): Typed => {
    if (lowering.proofContext(mode) || mode.quantified || mode.inCallback)
      fail(node, name + ' requires executable code outside a callback');
    if (ts.isCallExpression(node) && name !== 'performance') {
      const at = checker.getResolvedSignature(node)?.declaration;
      if (at) spec.declaration = { name: spec.name, declaration: at.getText(), ...location(at) };
    }
    return {
      sort: spec.sort as Sort,
      expr: { kind: 'external', receiver: name, spec: { ...spec, throws: true }, loc, args },
    };
  };
  const dom = (type: string) => libs.has(type) && packOf(libs.get(type)!.file) === 'dom';
  const text = (name: string, arg: ts.Expression, decode = false) => {
    const spec = unknownField(name, 'string');
    spec.params.push({ name: 'text', sort: 'string' });
    if (decode) {
      const empty = (key: string): Expr => ({
        kind: 'binary',
        op: '===',
        left: { kind: 'var', name: key, loc },
        right: { kind: 'literal', value: '', loc },
        loc,
      });
      spec.ensures.push({
        kind: 'binary',
        op: '||',
        left: { kind: 'unary', op: '!', operand: empty('text'), loc },
        right: empty('result'),
        loc,
      });
    }
    return call(name, spec, [lowering.expected(arg, scope, mode, 'string')]);
  };
  if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && ts.isNewExpression(node.expression)) {
    const made = node.expression;
    if (!platformGlobal(made.expression, checker) || made.expression.text !== 'URL' || !dom('URL')) return;
    if (made.arguments?.length !== 1 || libs.get('URL')!.fields.get(node.name.text)?.sort !== 'string')
      fail(node, 'Read a string property of new URL(text) with one argument');
    return text('URL.' + node.name.text, made.arguments[0]!);
  }
  if (!ts.isCallExpression(node) || node.questionDotToken || node.typeArguments) return;
  const access = node.expression;
  if (platformGlobal(access, checker) && (access.text === 'decodeURI' || (access.text === 'atob' && dom('Window')))) {
    if (node.arguments.length !== 1) fail(node, access.text + ' needs one string');
    return text(access.text, node.arguments[0]!, true);
  }
  if (
    !ts.isPropertyAccessExpression(access) ||
    access.questionDotToken ||
    !platformGlobal(access.expression, checker) ||
    !dom('Window') ||
    node.arguments.length
  )
    return;
  if (
    access.expression.text === 'crypto' &&
    access.name.text === 'randomUUID' &&
    webMethod(node, 'randomUUID', checker)
  )
    return call('crypto', unknownField('Crypto.randomUUID', 'string'), []);
  if (
    access.expression.text === 'performance' &&
    access.name.text === 'now' &&
    webMethod(node, 'now', checker) &&
    dom('Performance')
  ) {
    const spec = libs.get('Performance')!.external.get('now')!;
    if (!lowering.mixed && !lowering.float64) fail(node, 'performance.now requires float64 mode');
    return call('performance', spec, []);
  }
}

/** Whether an expression is the global `clearTimeout` or `clearInterval`. */
export function stopsTimer(callee: ts.Expression, checker: ts.TypeChecker): callee is ts.Identifier {
  if (!ts.isIdentifier(callee) || !timerFunctions.includes(callee.text)) return false;
  // A projection and the method checker can lack the platform's globals.
  return checker.getSymbolAtLocation(callee) ? platformGlobal(callee, checker) : isGlobal(callee);
}

/**
 * `clearTimeout(id)` or `clearInterval(id)`. It changes nothing that the program can read now, for any scalar that
 * converts to a number without running code.
 */
export function cancelTimer(lowering: Lowering, call: ts.CallExpression, scope: Scope): Stmt[] | undefined {
  const { expression: callee } = call;
  if (!stopsTimer(callee, lowering.checker)) return;
  const loc = location(call);
  if (call.questionDotToken || call.arguments.length > 1) fail(call, `Call ${callee.text} with one argument`);
  if (lowering.fn.lemma || lowering.fn.spec) fail(call, `Use ${callee.text} only in executable code`);
  const given = call.arguments.map((arg): Stmt => {
    const { sort, expr } = lowering.expression(arg, scope, executable);
    const { base } = sortParts(sort);
    if (base && !['number', 'float64', 'float32', 'string'].includes(base))
      fail(arg, `Pass a number to ${callee.text}`);
    return { kind: 'const', name: lowering.freshCallbackBinding(), expr, loc };
  });
  const name = callee.text;
  const declaration = { ...loc, name, declaration: name + ' stops a timer without changing program values' };
  const spec = { ...unknownField(name, 'boolean'), sort: 'void' as const, declaration };
  return [...given, { kind: 'external', receiver: name, loc, args: [], spec }];
}

/**
 * A read or a write of a field that the pack declares with `get` and `set`, as a call of that accessor. Each read gives
 * a value of its own, because a setter can ignore or change what it gets, and another name can have the same object.
 */
export function accessorCall(
  lowering: Lowering,
  node: ts.PropertyAccessExpression,
  kind: 'get' | 'set',
  mode: Mode,
  args: Expr[],
): ExternalCall | undefined {
  const { objects, mixed, float64, fieldsRead } = lowering;
  const path = objectPath(lowering, node.expression);
  const library = path ? objects.get(path)! : undefined;
  const accessors = library?.accessors.get(node.name.text);
  // A field whose setter has a contract is an input.
  if (!path || !accessors || (kind === 'get' && library?.fields.has(node.name.text))) return;
  const text = node.getText();
  if (kind === 'get' && (lowering.proofContext(mode) || mode.quantified))
    fail(
      node,
      `The value of ${text} is unknown in a contract, because the object can ignore or change what code writes`,
    );
  const spec = accessors[kind];
  if (!spec)
    return fail(
      node,
      kind === 'get' ? `The contract of ${text} does not say what a read gives` : `${text} is read-only`,
    );
  if (!mixed && spec.float64 !== float64)
    fail(node, spec.name + ' requires ' + (spec.float64 ? 'float64' : 'safe-integer') + ' mode');
  for (const field of spec.fields) fieldsRead.add(path + '.' + field);
  return { kind: 'external', loc: location(node), receiver: path, spec, args, guard: guardOf(lowering, path) };
}

/** The external call that a write to a field of the page becomes. It can throw, and nothing is known afterwards. */
const pageWrite = (name: string): ExternalMethod => ({
  name,
  params: [],
  fields: new Set(),
  float64: false,
  sort: 'void',
  requires: [],
  ensures: [],
  throws: true,
});

/** Whether code sets a field here that TypeScript's own library declares for the DOM. */
const isPageWrite = (node: ts.PropertyAccessExpression, checker: ts.TypeChecker) => {
  const { parent } = node;
  const written = ts.isBinaryExpression(parent)
    ? parent.left === node &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    : ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent);
  return written && !!checker.getSymbolAtLocation(node.name)?.declarations?.every(webAttribute);
};

/**
 * `context.lineWidth = 2`, `context.globalAlpha *= 0.5` or `element.hidden = true`: a write to a field of a library object.
 * `value` gives the new value, with the given sort if there is one. `given` is the expression on the right of a plain `=`.
 */
export function setField(
  lowering: Lowering,
  left: ts.Expression,
  value: (sort: Sort | undefined, read: () => Typed) => Expr,
  scope: Scope,
  given?: ts.Expression,
): Stmt[] | undefined {
  if (!ts.isPropertyAccessExpression(left) || left.questionDotToken) return;
  const { checker, objects, libs, fieldsRead } = lowering;
  const key = left.name.text;
  const loc = location(left);
  const read = () => lowering.expression(left, scope, executable);
  const call = accessorCall(lowering, left, 'set', executable, []);
  const path = call ? undefined : objectPath(lowering, left.expression);
  const writes = !!path && isPageWrite(left, checker);
  if (writes && lowering.measured.has(path))
    fail(left, 'The result of getBoundingClientRect is read-only here. Store the new value in a local');
  const object = (call || writes) && given ? objectPath(lowering, given) : undefined;
  if (call) {
    if (object) {
      const types = objects.get(call.receiver)!.accessors.get(key)!.objects ?? [];
      if (!types.some((type) => libs.get(type) === objects.get(object))) whole(lowering, given!);
      // The clauses describe a scalar.
      const spec = { ...call.spec, params: [], requires: [] };
      return [{ ...call, spec, guard: [...call.guard!, ...guardOf(lowering, object)] }];
    }
    const set = { ...call, args: [value(call.spec.params[0]!.sort, read)] };
    const field = objects.get(call.receiver)!.fields.get(key);
    if (!field) return [set];
    const name = call.receiver + '.' + key;
    fieldsRead.add(name);
    const type = field.refinement && numericRefinement(field.refinement, 'result', loc, false);
    const spec = { ...call.spec, sort: field.sort, ensures: [...call.spec.ensures, ...(type ? [type] : [])] };
    return [{ kind: 'assign', name, expr: { ...set, spec }, loc }];
  }
  if (path && writes) {
    const name = path + '.' + key;
    const spec = pageWrite(name);
    lowering.pageWrites.add(spec);
    const declared = webField(left, checker)?.sort;
    const stored: Stmt[] = object
      ? []
      : [{ kind: 'const', name: lowering.freshCallbackBinding(), expr: value(declared, read), loc }];
    const guard = [...guardOf(lowering, path), ...(object ? guardOf(lowering, object) : [])];
    return [...stored, { kind: 'external', receiver: path, spec, args: [], guard, loc }];
  }
  if (fieldPath(lowering, left))
    fail(left, `A proof takes ${left.getText()} as fixed during a call, so a checked function cannot set it`);
}

// A field or an element of the object at a path.
export function objectRead(
  lowering: Lowering,
  node: ts.AccessExpression,
  accessed: string,
  scope: Scope,
  mode: Mode,
): Typed {
  const { objects, mixed } = lowering;
  const loc = location(node);
  const object = objects.get(accessed)!;
  if (ts.isElementAccessExpression(node) && object.elements) {
    const offset = lowering.expected(node.argumentExpression, scope, mode, 'number');
    return {
      sort: 'number',
      expr: {
        kind: 'read',
        loc,
        name: accessed,
        offset,
        method: 'indexed read',
        spec: { ...object.elements, width: 1 },
        guard: guardOf(lowering, accessed),
      },
    };
  }
  const key = ts.isPropertyAccessExpression(node) ? node.name.text : '';
  if (object.objects.has(key)) whole(lowering, node);
  if (object.unknown) return fail(node, `No contract describes ${object.unknown}, so only its methods can be used`);
  const read = ts.isPropertyAccessExpression(node) && accessorCall(lowering, node, 'get', mode, []);
  if (read) return { sort: read.spec.sort as Sort, expr: read };
  if (!object.fields.has(key)) {
    const type = [...lowering.libs].find(([, library]) => library === object)![0];
    const call = { receiver: accessed, guard: guardOf(lowering, accessed) };
    const fresh = ts.isPropertyAccessExpression(node) && freshRead(lowering, node, mode, type, call);
    return fresh || fail(node, 'Expected a declared library field');
  }
  if (!mixed && object.fields.get(key)!.state && object.fields.get(key)!.sort === 'float64')
    fail(node, `${node.getText()} requires float64 mode`);
  return fieldValue(lowering, loc, [accessed, key]);
}

/** A field that TypeScript's own library declares for the DOM, whose value no contract describes. */
function webField(node: ts.PropertyAccessExpression, checker: ts.TypeChecker): { sort: Sort; at: ts.Node } | undefined {
  const symbol = checker.getSymbolAtLocation(node.name);
  const at = symbol?.declarations?.[0];
  if (!symbol || !at || !symbol.declarations!.every(webDeclaration)) return;
  // The declared type, not the one that TypeScript narrows after an assignment.
  const declared = checker.getTypeOfSymbol(symbol);
  const sort = nilOf(declared).undefined ? undefined : scalarSort(declared, checker);
  return sort && { sort, at };
}

/** The sort of a string, boolean, number or bigint that can also be null or undefined. */
function scalarSort(declared: ts.Type, checker: ts.TypeChecker): Sort | undefined {
  const nil = nilOf(declared);
  const { flags } = checker.getBaseTypeOfLiteralType(checker.getNonNullableType(declared));
  const sort =
    flags & (ts.TypeFlags.Boolean | ts.TypeFlags.BooleanLiteral)
      ? 'boolean'
      : flags & ts.TypeFlags.String
        ? 'string'
        : flags & ts.TypeFlags.Number
          ? 'float64'
          : flags & ts.TypeFlags.BigInt
            ? 'bigint'
            : undefined;
  return sort && nullable(sort, nil);
}

/**
 * A read that gives a value of its own, because other code can change the field between two reads. The value has the type
 * and the range that the pack or TypeScript's library declares.
 */
function freshRead(
  lowering: Lowering,
  node: ts.PropertyAccessExpression,
  mode: Mode,
  type: string,
  call: Pick<ExternalCall, 'receiver' | 'guard'>,
  exists?: { requires: Expr[]; asks: string[] },
): Typed | undefined {
  const { checker, libs, mixed } = lowering;
  const library = libs.get(type)!;
  const key = node.name.text;
  const field = library.fields.get(key);
  const read = library.accessors.get(key)?.get;
  const web = field || read ? undefined : webField(node, checker);
  const sort = read
    ? (read.sort as Sort)
    : field
      ? nullable(field.sort, { null: !!field.nullable, undefined: false })
      : web?.sort;
  if (!sort) return;
  if (lowering.proofContext(mode) || mode.quantified)
    fail(node, `The value of ${node.getText()} can change, so only executable code can read it. Read it into a const`);
  if (sort.startsWith('float') && !mixed) fail(node, 'Floating library fields require mixed mode');
  const loc = location(node);
  const { range, refinement } = field ?? {};
  if (field?.nullable && (range || refinement))
    fail(node, `${node.getText()} can be null. Pass the value as a parameter`);
  const result: Expr = { kind: 'var', name: 'result', loc };
  const bound = (op: '<=' | '>=', value: number): Expr => ({
    kind: 'binary',
    op,
    left: result,
    right: { kind: 'literal', value, loc },
    loc,
  });
  const domain = refinement && numericRefinement(refinement, 'result', loc, false);
  const name = type + '.' + key;
  const spec: ExternalMethod = read ?? {
    name,
    params: [],
    fields: new Set(),
    float64: sort.startsWith('float'),
    sort,
    requires: [],
    ensures: [...(range ? [bound('>=', range.min), bound('<=', range.max)] : []), ...(domain ? [domain] : [])],
    // Only the type is known, and some getters throw, such as that of `document.cookie`.
    ...(web && { throws: true, declaration: { name, declaration: web.at.getText(), ...location(web.at) } }),
  };
  return { sort, expr: { kind: 'external', loc, ...call, args: [], spec: { ...spec, ...exists } } };
}

/**
 * A field of a global object that the pack declares as a field of `Window`, as `navigator.hardwareConcurrency` or
 * `document.children.length`. The pack leaves out the objects that can be missing, such as `localStorage`, which can
 * throw. Other code can run between two calls, so unlike a field of a parameter, each read gives a value of its own.
 */
export function globalRead(lowering: Lowering, node: ts.Expression, mode: Mode): Typed | undefined {
  const { checker, libs } = lowering;
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
  const path: ts.PropertyAccessExpression[] = [];
  let root = node.expression;
  for (; ts.isPropertyAccessExpression(root) && !root.questionDotToken; root = root.expression) path.unshift(root);
  if (!platformGlobal(root, checker)) return;
  const name = root.text;
  let object = libs.get('Window')?.objects.get(name);
  if (path.length && !object) return;
  for (const { name: key } of path)
    object = object && !object.nullable ? libs.get(object.type)!.objects.get(key.text) : undefined;
  const read =
    object &&
    !object.nullable &&
    freshRead(
      lowering,
      node,
      mode,
      object.type,
      { receiver: node.expression.getText() },
      {
        requires: [{ kind: 'test', test: 'defined', of: name, loc: location(node) }],
        asks: [`${name} does not exist everywhere. Test typeof ${name} !== 'undefined' first`],
      },
    );
  if (read) return read;
  if (object?.nullable) fail(node, `${node.expression.getText()} can be null. Pass the object as a parameter`);
  return fail(
    node,
    `${name} is a global object, and no contract describes ${node.getText()}. Pass the value as a parameter`,
  );
}

// A call of a library method: one with a contract, or a modeled read such as `view.getInt8(i)`.
export function methodCall(
  lowering: Lowering,
  node: ts.CallExpression,
  receiver: ts.Expression,
  bound: string,
  method: string,
  scope: Scope,
  mode: Mode,
): Typed {
  const { checker, objects } = lowering;
  const loc = location(node);
  const call = external(lowering, node, scope, mode);
  if (call) {
    if (call.spec.sort === 'void') return fail(node, 'Void method requires a standalone statement');
    // A sum of squares is nonnegative or NaN. Use the total IEEE operation
    // here so NaN propagates instead of assuming the pack's nonnegative result.
    const [sum] = call.args;
    const math = lowering.libs.get('Math');
    const square = (e: Expr) =>
      e.kind === 'binary' && e.op === '**' && e.right.kind === 'literal' && e.right.value === 2;
    if (
      call.spec.name === 'Math.sqrt' &&
      call.spec.sort === 'float64' &&
      call.args.length === 1 &&
      math &&
      packFile({ fileName: math.file }) &&
      !objects.has(bound) &&
      builtIn(checker.getSymbolAtLocation(receiver)?.valueDeclaration) &&
      sum?.kind === 'binary' &&
      sum.op === '+' &&
      square(sum.left) &&
      square(sum.right)
    )
      return { sort: 'float64', expr: { kind: 'math', loc, method: 'sqrt', args: [sum] } };
    return { sort: call.spec.sort as Sort, expr: call };
  }
  const spec = objects.get(bound)?.methods.get(method);
  if (!spec) {
    const type = checker.getTypeAtLocation(receiver).getSymbol()?.name ?? receiver.getText();
    fail(node, unsupportedStyle(node, checker) ?? `Unsupported library method ${type}.${method}`);
  }
  if (!spec.encoding && lowering.proofContext(mode))
    fail(node, 'Unmodeled library reads inside contracts are unsupported');
  if (node.arguments.length !== 1 && !(spec.littleEndian && node.arguments.length === 2))
    fail(node, 'Invalid argument count for ' + method);
  const offset = lowering.expected(node.arguments[0]!, scope, mode, 'number');
  const littleEndian = node.arguments[1] && lowering.expected(node.arguments[1], scope, mode, 'boolean');
  return {
    sort: 'number',
    expr: { loc, kind: 'read', name: bound, method, offset, littleEndian, spec, guard: guardOf(lowering, bound) },
  };
}

function constantGetter(descriptor: ts.ObjectLiteralExpression): boolean {
  const getter = descriptor.properties.at(0);
  if (
    descriptor.properties.length !== 1 ||
    !getter ||
    !ts.isPropertyAssignment(getter) ||
    !ts.isIdentifier(getter.name) ||
    getter.name.text !== 'get'
  )
    return false;
  const read = getter.initializer;
  return (
    ts.isArrowFunction(read) &&
    !read.parameters.length &&
    !read.modifiers &&
    [
      ts.SyntaxKind.TrueKeyword,
      ts.SyntaxKind.FalseKeyword,
      ts.SyntaxKind.StringLiteral,
      ts.SyntaxKind.NumericLiteral,
    ].includes(read.body.kind)
  );
}

function descriptorValue(descriptor: ts.ObjectLiteralExpression): ts.Expression | undefined {
  let value: ts.Expression | undefined;
  for (const p of descriptor.properties) {
    if (!(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) || !ts.isIdentifier(p.name)) return;
    if (p.name.text === 'value' && !value) value = ts.isShorthandPropertyAssignment(p) ? p.name : p.initializer;
    else if (
      !['configurable', 'enumerable', 'writable'].includes(p.name.text) ||
      !ts.isPropertyAssignment(p) ||
      ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(p.initializer.kind)
    )
      return;
  }
  return value;
}

// A fresh object may gain an unobserved getter immediately before it is returned. A dictionary can
// receive a string when it is otherwise unused and only scalar arguments remain visible to the proof.
export function defineProperty(lowering: Lowering, call: ts.CallExpression, scope: Scope): Stmt[] | undefined {
  const { checker, declaration, fn } = lowering;
  const method = call.expression;
  if (
    !ts.isPropertyAccessExpression(method) ||
    method.name.text !== 'defineProperty' ||
    !platformGlobal(method.expression, checker) ||
    method.expression.text !== 'Object'
  )
    return;
  const target = call.arguments[0]!;
  const key = call.arguments[1]!;
  const descriptor = call.arguments[2]!;
  const name = 'Object.defineProperty';
  const reject = () =>
    fail(
      call,
      'Object.defineProperty needs an extra constant getter on a new object or a string value on a write-only dictionary, immediately before return',
    );
  if (
    call.arguments.length !== 3 ||
    call.questionDotToken ||
    method.questionDotToken ||
    !ts.isIdentifier(target) ||
    !ts.isObjectLiteralExpression(descriptor) ||
    !declaration.body ||
    !ts.isBlock(declaration.body) ||
    lowering.methods ||
    lowering.outer ||
    fn.expanded ||
    fn.spec ||
    fn.lemma ||
    fn.promise ||
    fn.generator ||
    fn.callback ||
    fn.page
  )
    return reject();
  const lines = declaration.body.statements;
  const last = lines.at(-1);
  const binding = checker.getSymbolAtLocation(target)?.valueDeclaration;
  if (!last || !ts.isReturnStatement(last) || !last.expression || lines.at(-2) !== call.parent || !binding)
    return reject();
  const otherUse = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === target.text && node !== target) || !!ts.forEachChild(node, otherUse);
  const args: Expr[] = [];
  if (ts.isVariableDeclaration(binding)) {
    const literal = binding.initializer;
    const result = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(declaration)!);
    if (
      lines.at(-3) !== binding.parent.parent ||
      !ts.isVariableDeclarationList(binding.parent) ||
      binding.parent.declarations.length !== 1 ||
      !(binding.parent.flags & ts.NodeFlags.Const) ||
      !literal ||
      !ts.isObjectLiteralExpression(literal) ||
      !ts.isStringLiteralLike(key) ||
      result.isUnion() ||
      checker.getIndexInfosOfType(result).length ||
      checker.getPropertyOfType(result, key.text) ||
      !ts.isIdentifier(last.expression) ||
      checker.getSymbolAtLocation(last.expression)?.valueDeclaration !== binding ||
      literal.properties.some(
        (p) =>
          !(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) ||
          !(ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ||
          p.name.text === key.text ||
          p.name.text === '__proto__',
      ) ||
      !constantGetter(descriptor)
    )
      return reject();
  } else if (ts.isParameter(binding) && binding.parent === declaration) {
    const type = binding.type;
    if (
      !type ||
      !ts.isTypeReferenceNode(type) ||
      !ts.isIdentifier(type.typeName) ||
      type.typeName.text !== 'Record' ||
      !builtIn(checker.getSymbolAtLocation(type.typeName)?.declarations?.[0]) ||
      type.typeArguments?.length !== 2 ||
      !type.typeArguments.every((t) => t.kind === ts.SyntaxKind.StringKeyword) ||
      declaration.parameters.some(
        (p) =>
          p !== binding &&
          !(
            checker.getTypeAtLocation(p).flags &
            (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike)
          ),
      ) ||
      ts.forEachChild(declaration.body, otherUse)
    )
      return reject();
    const value = descriptorValue(descriptor);
    if (!value) return reject();
    args.push(
      lowering.expected(key, scope, executable, 'string'),
      lowering.expected(value, scope, executable, 'string'),
    );
  } else return reject();
  fn.standaloneEffect = 'defines a property';
  const loc = location(call);
  return [
    {
      kind: 'external',
      receiver: 'Object',
      args,
      loc,
      spec: {
        name,
        params: args.map((_, i) => ({ name: i ? 'value' : 'key', sort: 'string' })),
        fields: new Set(),
        float64: false,
        sort: 'void',
        requires: [],
        ensures: [],
        throws: true,
        declaration: {
          name,
          ...loc,
          declaration: 'Defining one property on an ordinary object leaves its other fields unchanged.',
        },
      },
    },
  ];
}
