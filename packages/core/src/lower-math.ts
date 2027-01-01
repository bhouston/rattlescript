import { builtIn } from './extensions.js';
import ts from 'typescript';
import type { Expr, Sort } from '@verifyscript/ir';
import { abstractMathArity, isGeneric, isNullable, nullable, sortParts } from '@verifyscript/ir';
import type { Scope } from './loop-inference.js';
import { arrayValue } from './lower-arrays.js';
import { guardedPrimitive } from './lower-unknown.js';
import { external } from './lower-objects.js';
import { convert, type Lowering, type Mode } from './lowering.js';
import { unwrap } from './module-writes.js';
import { integer } from './lower-strings.js';
import { builtinAlias, mathBinding, namedConstant, resolveSymbol, valueSymbol } from './module-scope.js';
import {
  binary as scalarBinary,
  common,
  compoundOperator,
  numeric,
  opaque,
  optionalNumber,
  parameterName,
  truth,
  untested,
  convertAny,
  word,
  type Typed,
} from './scalar.js';
import { written } from './object-writes.js';
import { fail, location } from './unsupported.js';
import { countedRange, moduleScalar, numberVariable } from './var-scope.js';

/** Whether an expression can run other code or change a variable. */
const hasEffects = (node: ts.Node): boolean =>
  ts.isCallExpression(node) ||
  ts.isNewExpression(node) ||
  ts.isAwaitExpression(node) ||
  ts.isTaggedTemplateExpression(node) ||
  !!written(node) ||
  !!ts.forEachChild(node, hasEffects);
const isNumber = (node: ts.Expression): boolean =>
  ts.isNumericLiteral(ts.isPrefixUnaryExpression(node) ? node.operand : node);

// `Number.EPSILON` and other constants. Returns undefined for one without a meaning in this mode.
export function numberConstant(lowering: Lowering, node: ts.PropertyAccessExpression): Typed | undefined {
  const { checker, libs, mixed, float64 } = lowering;
  const loc = location(node);
  const key = node.name.text;
  const hasIntrinsic = libs.get('NumberConstructor')?.intrinsics?.has(key);
  if (
    (float64 &&
      (key === 'MAX_VALUE' ||
        key === 'MIN_VALUE' ||
        key === 'EPSILON' ||
        key === 'NaN' ||
        key === 'POSITIVE_INFINITY' ||
        key === 'NEGATIVE_INFINITY')) ||
    // Exact in every mode, so no contract pack is needed.
    key === 'MIN_SAFE_INTEGER' ||
    key === 'MAX_SAFE_INTEGER'
  ) {
    const binding = checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
    if (!builtIn(binding)) fail(node, 'Expected the global Number object');
    const floating = float64 && (!mixed || !Number.isSafeInteger(Number[key]));
    return {
      sort: floating ? 'float64' : 'number',
      expr: {
        kind: 'literal',
        loc,
        floating,
        value: Number[key],
        intrinsic: hasIntrinsic ? 'NumberConstructor.' + key : undefined,
      },
    };
  }
}

/** `Number(x)`, `BigInt(x)`, `Boolean(x)`, `isNaN(x)` and `isFinite(x)`. Returns undefined for a call of anything but these built-ins. */
export function conversion(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return;
  const initializer = namedConstant(node.expression, lowering.checker, lowering.constants)?.initializer;
  const callee =
    initializer && ts.isIdentifier(initializer) && ['isNaN', 'isFinite'].includes(initializer.text)
      ? initializer
      : node.expression;
  const method = callee.text;
  // The global functions convert their argument with Number(x), so on a number they are those of Number.
  const test = method === 'isNaN' || method === 'isFinite';
  if (!test && method !== 'Number' && method !== 'BigInt' && method !== 'Boolean') return;
  if (!builtIn(lowering.checker.getSymbolAtLocation(callee)?.valueDeclaration)) return;
  const [arg] = node.arguments;
  if (node.questionDotToken || node.arguments.length !== 1 || ts.isSpreadElement(arg!))
    return fail(node, `Expected ${method}(x) with one argument`);
  const value = lowering.expression(arg!, scope, mode);
  const { sort, expr } = value;
  if (method === 'Boolean') return { sort: 'boolean', expr: truth(value, arg!, fail) };
  if (sort === 'boolean' && method === 'Number') {
    const loc = location(node);
    return integer(lowering, {
      kind: 'conditional',
      test: expr,
      yes: { kind: 'literal', value: 1, loc },
      else: { kind: 'literal', value: 0, loc },
      loc,
    });
  }
  if (sort === 'unknown' && method === 'Number')
    return {
      sort: 'float64',
      expr: convertAny(expr, 'float64', !!value.kinds || guardedPrimitive(arg!, lowering.checker)),
    };
  // The text decides the number, and the engine knows only that it is one. Nothing else runs.
  if (sort === 'string' && method === 'Number')
    return { sort: 'float64', expr: { kind: 'coerce', loc: location(node), to: 'float64', operand: expr, text: true } };
  const optional = method === 'Number' && optionalNumber(value);
  if (optional) return optional;
  if (sort === 'unknown') fail(node, untested(`${method}(x)`));
  // A value of the type stays as it is, also NaN and -0.
  if (method === 'Number' ? numeric(sort) : !test && sort === 'bigint') return value;
  if (method === 'Number' ? sort !== 'bigint' : !numeric(sort) && (method !== 'BigInt' || sort !== 'string')) {
    const { base } = sortParts(sort);
    const way = isNullable(sort)
      ? 'Compare the value with null or undefined first'
      : base === 'boolean'
        ? `Write x ? ${method === 'BigInt' ? '1n : 0n' : '1 : 0'}`
        : base === 'string'
          ? 'Convert the string in the code that calls the function, and pass the result'
          : `It needs a ${method === 'Number' ? 'bigint' : 'number'}`;
    fail(node, `${method}(${numeric(sort) ? 'number' : parameterName(sort)}) is unsupported. ${way}`);
  }
  const call: Expr = { kind: 'math', loc: location(node), method, args: [expr] };
  if (test) return { sort: 'boolean', expr: call };
  return method === 'BigInt' ? { sort: 'bigint', expr: call } : integer(lowering, call);
}

/** A call of the global `parseFloat` or `parseInt`, or of a constant that names a function of Math or Number, as in `const nativeMax = Math.max`. */
export function aliasCall(lowering: Lowering, node: ts.CallExpression, scope: Scope, mode: Mode): Typed | undefined {
  const { checker, constants, fn } = lowering;
  const parsed = ts.isIdentifier(node.expression) && external(lowering, node, scope, mode);
  if (parsed) return { sort: parsed.spec.sort as Sort, expr: parsed };
  const math = mathBinding(node.expression, checker, constants);
  if (math) {
    if ((mode.inContract && !mode.loopTest) || fn.spec || fn.lemma)
      fail(node, 'Calls inside contracts are unsupported');
    const known = mathCall(lowering, node, math.receiver, math.method, scope, mode);
    if (known) return known;
    const call = external(lowering, node, scope, mode, math.receiver, math.method);
    if (!call || call.spec.sort === 'void') fail(node, 'Unsupported library method Math.' + math.method);
    return { sort: call.spec.sort as Sort, expr: call };
  }
  let member = ts.isIdentifier(node.expression)
    ? namedConstant(node.expression, checker, constants)?.initializer
    : undefined;
  if (member) member = builtinAlias(member, checker) ?? member;
  while (member && ts.isParenthesizedExpression(member)) member = member.expression;
  // `const parse = parseFloat` names the same function as `const parse = Number.parseFloat`.
  const named = member && ts.isIdentifier(member) && external(lowering, node, scope, mode, member);
  if (named) return { sort: named.spec.sort as Sort, expr: named };
  if (!member || !ts.isPropertyAccessExpression(member)) return;
  // The name is one of the program, like that of a function.
  if ((mode.inContract && !mode.loopTest) || fn.spec || fn.lemma) fail(node, 'Calls inside contracts are unsupported');
  const known = mathCall(lowering, node, member.expression, member.name.text, scope, mode);
  if (known) return known;
  const call = external(lowering, node, scope, mode, member);
  if (!call || call.spec.sort === 'void')
    return fail(node, `Unsupported library method ${member.getText()}, which ${node.expression.getText()} names`);
  return { sort: call.spec.sort as Sort, expr: call };
}

const wholeCodes = 'String.fromCodePoint throws a RangeError unless each argument is a whole number from 0 to 0x10FFFF';

/** `String.fromCharCode(...)` and `String.fromCodePoint(...)`. */
export function codeText(lowering: Lowering, call: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return;
  const { checker } = lowering;
  const { name, expression: owner } = call.expression;
  const method = name.text;
  if (
    (method !== 'fromCharCode' && method !== 'fromCodePoint') ||
    !ts.isIdentifier(owner) ||
    owner.text !== 'String' ||
    !builtIn(checker.getSymbolAtLocation(owner)?.valueDeclaration) ||
    !checker.getSymbolAtLocation(name)?.declarations?.every(builtIn)
  )
    return;
  const loc = location(call);
  if (ts.isOptionalChain(call) || call.typeArguments || !call.arguments.length)
    return fail(call, `Expected String.${method}(code) with one or more numbers`);
  const codes = call.arguments.flatMap((arg): readonly ts.Expression[] => {
    const list = ts.isSpreadElement(arg) && unwrap(arg.expression);
    return list && ts.isArrayLiteralExpression(list) ? list.elements : [arg];
  });
  if (codes.some(ts.isSpreadElement)) {
    const [first, ...others] = codes;
    if (method === 'fromCodePoint' || others.length || !first || !ts.isSpreadElement(first))
      return fail(call, 'Only String.fromCharCode(...codes) takes a spread array, without other arguments');
    if (lowering.proofContext(mode))
      return fail(first, 'Spread arguments to String.fromCharCode are unsupported in a contract');
    const array = arrayValue(lowering, first.expression, scope, mode, undefined, true);
    if (!array || (array.sort !== 'number[]' && array.sort !== 'float64[]'))
      return fail(first, 'The spread in String.fromCharCode needs a number[]');
    return { sort: 'string', expr: { kind: 'string', loc, method, args: [], spread: array.expr } };
  }
  const args = codes.map((arg) => {
    const code = lowering.expected(arg, scope, mode, 'number');
    return method === 'fromCodePoint' && code.kind === 'convert' ? { ...code, message: wholeCodes } : code;
  });
  return { sort: 'string', expr: { kind: 'string', loc, method, args } };
}

const roundingMethods = ['floor', 'ceil', 'trunc', 'round'];

/** The type suggests branches. A proof obligation checks the actual key before the argument runs. */
export function indexedRounding(
  lowering: Lowering,
  node: ts.CallExpression,
  scope: Scope,
  mode: Mode,
): Typed | undefined {
  const access = node.expression;
  if (
    !ts.isElementAccessExpression(access) ||
    ts.isOptionalChain(node) ||
    !ts.isIdentifier(access.expression) ||
    access.expression.text !== 'Math'
  )
    return;
  const key = access.argumentExpression;
  const type = lowering.checker.getTypeAtLocation(key);
  const methods = (type.isUnion() ? type.types : [type]).map((t) => (t.isStringLiteral() ? t.value : ''));
  const first = methods[0];
  if (!first || methods.some((m) => !roundingMethods.includes(m))) return;
  const value = lowering.expected(key, scope, mode, 'string');
  // All four operations share argument conversions and the integer quotient rule.
  const call = mathCall(lowering, node, access.expression, first, scope, mode);
  if (call?.expr.kind !== 'math') return;
  const { expr, sort } = call;
  const loc = location(key);
  const name = lowering.freshCallbackBinding();
  const is = (method: string): Expr => ({
    kind: 'binary',
    op: '===',
    left: { kind: 'var', name, loc },
    right: { kind: 'literal', value: method, loc },
    loc,
  });
  let body: Expr = expr;
  let allowed = is(first);
  for (const method of methods.slice(1)) {
    const test = is(method);
    body = { kind: 'conditional', test, yes: { ...expr, method }, else: body, loc };
    allowed = { kind: 'binary', op: '||', left: allowed, right: test, loc };
  }
  return {
    sort,
    expr: {
      kind: 'binding',
      name,
      value,
      body,
      loc,
      check: { expr: allowed, message: 'Expected a rounding method of Math' },
    },
  };
}

// A call of a Math, BigInt, Number or Object function that the engine models. Returns undefined for any other call.
export function mathCall(
  lowering: Lowering,
  node: ts.CallExpression,
  original: ts.Expression,
  method: string,
  scope: Scope,
  mode: Mode,
): Typed | undefined {
  const { checker, libs, mixed, float64, quotients } = lowering;
  const loc = location(node);
  let receiver = original;
  if (method === 'is') {
    const value = namedConstant(receiver, checker, lowering.constants)?.initializer;
    if (value && ts.isIdentifier(value) && value.text === 'Object') receiver = value;
  }
  const name = receiver.getText();
  if (name === 'BigInt' && (method === 'asUintN' || method === 'asIntN')) {
    if (!builtIn(checker.getSymbolAtLocation(receiver)?.valueDeclaration))
      fail(node, 'Expected the global BigInt object');
    const [width, value] = node.arguments;
    const bits = width && ts.isNumericLiteral(width) ? Number(width.text) : NaN;
    if (node.arguments.length !== 2 || !Number.isInteger(bits) || bits < 0 || bits > 1024)
      return fail(node, `Write BigInt.${method}(bits, value) with a literal width from 0 to 1024`);
    const operand = lowering.expected(value!, scope, mode, 'bigint');
    const operation = (op: string, left: Expr, n: bigint): Expr => ({
      kind: 'binary',
      op,
      left,
      right: { kind: 'literal', value: n, loc },
      loc,
    });
    // Translate the interval to [0, 2^bits), take the low bits, then
    // translate back. Even at width zero, evaluate the operand once.
    const modulus = 1n << BigInt(bits);
    const offset = method === 'asIntN' ? modulus / 2n : 0n;
    const residue = operation('&', offset ? operation('+', operand, offset) : operand, modulus - 1n);
    return { sort: 'bigint', expr: offset ? operation('-', residue, offset) : residue };
  }
  // Specifications can refer to deterministic results. Executable calls still
  // go through the ES pack's domain obligation.
  if (float64 && lowering.proofContext(mode) && name === 'Math' && (method === 'sqrt' || abstractMathArity(method))) {
    if (!builtIn(checker.getSymbolAtLocation(receiver)?.valueDeclaration))
      fail(node, 'Expected the global Math object');
    if (node.arguments.length !== (abstractMathArity(method) || 1)) fail(node, 'Incorrect arity for Math.' + method);
    const args = node.arguments.map((arg) => lowering.expected(arg, scope, mode, 'float64'));
    return { sort: 'float64', expr: { kind: 'math', loc, method, args } };
  }
  if (name === 'Object' && method === 'is') {
    if (!builtIn(checker.getSymbolAtLocation(receiver)?.valueDeclaration))
      fail(node, 'Expected the global Object object');
    if (node.arguments.length !== 2) fail(node, 'Expected two operands for Object.is');
    const values = node.arguments.map((arg) => lowering.expression(arg, scope, mode));
    const [one, two] = values.map(({ sort, kinds }) => (kinds ? undefined : sortParts(sort).base));
    // Only NaN and -0 make a difference between Object.is and ===.
    if (
      one === two &&
      (one === 'string' ||
        one === 'bigint' ||
        one === 'boolean' ||
        (one === 'object' && values.every(({ object }) => object?.type?.name === '<object>' && !object.nil)))
    ) {
      const [a, b] = node.arguments as unknown as [ts.Expression, ts.Expression];
      return scalarBinary(node, loc, '===', a, values[0]!, b, values[1]!, float64, mixed, fail);
    }
    const generic = values.some(({ sort }) => isGeneric(sortParts(sort).base));
    const unknown = values.some(({ sort }) => sort === 'unknown');
    if (!float64 && !generic && !unknown) return;
    // Both sides have one type parameter, or one is only null or undefined.
    if (generic) common(values[0]!.sort, values[1]!.sort, node, fail);
    const [left, right] = values.map((value, i) => {
      const arg = node.arguments[i]!;
      if (unknown) return convert(value, 'unknown', arg);
      if (generic) return value.expr;
      const own = isNullable(value.sort) ? sortParts(value.sort) : undefined;
      if (own && !own.base) return value.expr;
      return convert(value, own ? nullable('float64', own) : 'float64', arg);
    });
    return { sort: 'boolean', expr: { kind: 'binary', op: 'is', loc, left, right } };
  }
  if (
    name === 'Number' &&
    method.startsWith('is') &&
    (libs.get('NumberConstructor')?.intrinsics?.has(method) ||
      (mixed && ['isNaN', 'isFinite', 'isInteger', 'isSafeInteger'].includes(method)))
  ) {
    const binding = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
    if (!builtIn(binding)) fail(node, 'Expected the global Number object');
    if (node.arguments.length !== 1) fail(node, 'Expected one argument to Number.' + method);
    const { sort, expr } = lowering.expression(node.arguments[0]!, scope, mode);
    if (sort === 'object') fail(node, 'Expected a scalar argument to Number.' + method);
    if (method !== 'isNaN' && isGeneric(sortParts(sort).base)) fail(node, opaque('Number.' + method, sort));
    const args = [expr];
    return { sort: 'boolean', expr: { kind: 'math', loc, method, args } };
  }
  let quotient = node.arguments[0];
  while (quotient && ts.isParenthesizedExpression(quotient)) quotient = quotient.expression;
  const rounding = roundingMethods.includes(method);
  const division =
    rounding &&
    node.arguments.length === 1 &&
    ts.isBinaryExpression(quotient) &&
    quotient.operatorToken.kind === ts.SyntaxKind.SlashToken
      ? quotient
      : undefined;
  const local = rounding && quotient && ts.isIdentifier(quotient) && checker.getSymbolAtLocation(quotient);
  if (
    name === 'Math' &&
    (libs.get('Math')?.intrinsics?.has(method) ||
      division ||
      // Exactly modeled in every mode, including -0 and NaN for binary64.
      ['abs', 'sign', 'min', 'max'].includes(method) ||
      (mixed && ['fround', 'round', 'trunc', 'floor', 'ceil'].includes(method)))
  ) {
    const binding = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
    if (!builtIn(binding)) fail(node, 'Expected the global Math object');

    const variadic = method === 'min' || method === 'max';
    const spread = variadic && node.arguments.find(ts.isSpreadElement);
    if (spread && lowering.proofContext(mode))
      fail(
        spread,
        `Spread arguments to Math.${method} are unsupported in a contract. State what holds for all elements, as in xs.every((x) => result ${method === 'min' ? '<=' : '>='} x)`,
      );
    const fixed = node.arguments.filter((arg) => arg !== spread);
    const second = spread && fixed.find(ts.isSpreadElement);
    if (second) fail(second, `Math.${method} supports one spread argument. Call it once for each array`);
    // The engine evaluates the fixed arguments before the array, and JavaScript evaluates all of them in order.
    const after = spread ? node.arguments.slice(node.arguments.indexOf(spread) + 1) : [];
    const late = after.find(hasEffects);
    if (late) fail(late, 'Store this value in a const before the call, or put it before the spread');
    const changed = spread && hasEffects(spread) && after.find((arg) => !isNumber(arg));
    if (changed)
      fail(changed, 'The code in the spread runs before this argument. Store the array in a const before the call');
    const arity = method === 'imul' ? 2 : 1;
    if (variadic ? node.arguments.length < 1 : node.arguments.length !== arity)
      fail(node, 'Invalid argument count for Math.' + method);
    if (division) {
      // Rounding the binary64 quotient of two safe integers is exact.
      // See integerQuotient in engine.ts.
      const left = lowering.expression(division.left, scope, mode);
      let right = lowering.expression(division.right, scope, mode);
      // A literal such as 1e7 is a whole number too.
      const { expr } = right;
      if (
        expr.kind === 'literal' &&
        expr.floating &&
        expr.value &&
        Number.isSafeInteger(expr.value) &&
        left.sort === 'number'
      )
        right = { sort: 'number', expr: { ...expr, floating: false } };
      if (left.sort === 'number' && right.sort === 'number') {
        const args: Expr[] = [{ kind: 'binary', loc: location(division), op: '/', left: left.expr, right: right.expr }];
        return { sort: 'number', expr: { kind: 'math', loc, method, args, quotient: true } };
      }
      const value = scalarBinary(
        division,
        location(division),
        '/',
        division.left,
        left,
        division.right,
        right,
        float64,
        mixed,
        fail,
      );
      return {
        sort: 'float64',
        expr: { kind: 'math', loc, method, args: [convert(value, 'float64', division)] },
      };
    }
    const operands = fixed.map((arg) => lowering.expression(arg, scope, mode));
    if (spread) {
      let source = spread.expression;
      while (ts.isParenthesizedExpression(source)) source = source.expression;
      if (!ts.isArrayLiteralExpression(source) && !checker.isArrayType(checker.getTypeAtLocation(source)))
        fail(source, `Math.${method} spread requires a dense numeric array with standard iteration`);
      const target = ts.isArrayLiteralExpression(source) ? (float64 ? 'float64[]' : 'number[]') : undefined;
      const array = arrayValue(lowering, source, scope, mode, target, true);
      if (!array || (array.sort !== 'number[]' && array.sort !== 'float64[]'))
        fail(source, `Math.${method} spread requires a dense numeric array with standard iteration`);
      if (!fixed.length && !float64)
        fail(node, `Math.${method} of an empty array is infinite. Pass a number before the spread`);
      const sort =
        // Without another argument, an empty array gives an infinite result.
        !fixed.length ||
        array.sort === 'float64[]' ||
        operands.some((x) => x.sort === 'float64' || x.sort === 'float32')
          ? 'float64'
          : 'number';
      const args = operands.map((value, i) => convert(value, sort, fixed[i]!));
      return { sort, expr: { kind: 'math', loc, method, args, spread: array.expr } };
    }
    if (local && quotients.has(local))
      return { sort: 'number', expr: { kind: 'math', loc, method, args: [operands[0]!.expr], quotient: true } };
    const floating =
      method === 'fround' || operands.some((value) => value.sort === 'float64' || value.sort === 'float32');
    if (floating && method === 'clz32') {
      // Math.clz32 reads ToUint32(x), exactly the value of x >>> 0.
      const bits: Expr = {
        kind: 'binary',
        op: '>>>',
        loc,
        left: operands[0]!.expr,
        right: { kind: 'literal', value: 0, loc },
      };
      return word({ kind: 'math', loc, method, args: [bits] }, float64 && !mixed);
    }
    const known = ['abs', 'sign', 'min', 'max', 'fround', 'round', 'trunc', 'floor', 'ceil', 'imul'];
    if (floating && !known.includes(method)) fail(node, 'Unsupported float64 Math.' + method);
    // Each operand converts from its own sort, as for the 32-bit operators.
    if (floating && method === 'imul') {
      const at = operands.findIndex((value) => !numeric(value.sort));
      if (at >= 0) fail(node.arguments[at]!, 'Math.imul requires number operands');
      const args = operands.map((value) => value.expr);
      return word({ kind: 'math', loc, method, args }, float64 && !mixed);
    }
    const args = operands.map((value, i) => convert(value, floating ? 'float64' : 'number', node.arguments[i]));
    return {
      sort: method === 'fround' ? 'float32' : floating ? 'float64' : 'number',
      expr: { kind: 'math', loc, method, args },
    };
  }
}

/**
 * A read or a write of a top-level `let` with a scalar. Any call, and code that runs during an `await`, can change it, so
 * each read gives another unknown value and nothing is known after a write.
 */
export function moduleVariable(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const { checker, float64, mixed, declaration } = lowering;
  const step =
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && compoundOperator(node.operator)
      ? node
      : undefined;
  const store =
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      ? node
      : undefined;
  const target = store ? unwrap(store.left) : step ? unwrap(step.operand) : node;
  // The checker does not know a copy, such as the default of a callee. A module variable there stays refused.
  if (!ts.isIdentifier(target) || node.getSourceFile() !== declaration.getSourceFile()) return;
  const local = valueSymbol(target, checker)?.valueDeclaration;
  const variable = local ?? resolveSymbol(target, checker)?.valueDeclaration;
  if (!variable) return;
  const problem = !!local && numberVariable(variable, checker);
  if (problem) fail(target, problem);
  const scalar = !lowering.projected && moduleScalar(variable, checker);
  if (problem === false && !scalar) return;
  const sort = scalar || 'float64';
  // A projection leaves out other code of the file.
  const range = scalar || lowering.projected ? undefined : countedRange(variable as Parameters<typeof countedRange>[0]);
  const name = target.getText();
  if (lowering.proofContext(mode) || mode.quantified)
    fail(node, `The module variable ${name} can change, so only executable code can read it. Read it into a const`);
  if (!scalar && !float64 && !mixed)
    fail(node, `The module variable ${name} can hold any number, so a function that uses it needs the float64 mode`);
  for (let at: ts.Node = node; at.parent !== declaration; at = at.parent) {
    const { parent } = at;
    const again =
      (ts.isForStatement(parent) && (parent.condition === at || parent.incrementor === at)) ||
      ((ts.isWhileStatement(parent) || ts.isDoStatement(parent)) && parent.expression === at);
    if (again || ts.isFunctionLike(parent) || ts.isSourceFile(parent))
      fail(
        node,
        `The module variable ${name} can have another value each time that this code runs. ${again ? 'Read it into a const before the loop' : 'Read it into a const outside this function'}`,
      );
  }
  const loc = location(node);
  const read: Typed = {
    sort,
    expr: {
      kind: 'external',
      receiver: '',
      spec: {
        name: '',
        params: [],
        fields: new Set(),
        float64: true,
        sort,
        requires: [],
        // The engine refuses a callback that assumes something, because one value would stand for all of its calls.
        ensures: range
          ? range.map((value, i) => ({
              kind: 'binary',
              op: i ? '<=' : '>=',
              left: { kind: 'var', name: 'result', loc },
              right: { kind: 'literal', value, floating: true, loc },
              loc,
            }))
          : [{ kind: 'literal', value: true, loc }],
      },
      args: [],
      loc,
    },
  };
  if (store?.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    return { sort, expr: lowering.expected(store.right, scope, mode, sort) };
  if (!store && !ts.isPrefixUnaryExpression(node)) return read;
  const operator = compoundOperator(store ? store.operatorToken.kind : step!.operator);
  if (!operator) return fail(node, `Write ${name} = ... with the new value`);
  const one: Typed = { sort: 'float64', expr: { kind: 'literal', value: 1, floating: true, loc } };
  const right = store ? lowering.expression(store.right, scope, mode) : one;
  const value = scalarBinary(node, loc, operator, target, read, store?.right ?? target, right, float64, mixed, fail);
  return { sort: 'float64', expr: convert(value, 'float64', node) };
}
