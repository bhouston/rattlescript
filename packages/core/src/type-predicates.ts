import ts from 'typescript';
import { isGeneric, predicate, presenceOf, sortParts, type Expr, type Sort } from '@verifyscript/ir';
import { allOfOneKind, anything, arrayPredicate, literalValues } from './declared-sorts.js';
import { builtIn } from './extensions.js';
import { platformFile } from './library.js';
import { convert, type Lowering } from './lowering.js';
import type { CheckedFunction } from './module-scope.js';
import { numericNames, overloads } from './overloads.js';
import { truth } from './scalar.js';
import { fail, location } from './unsupported.js';

const unproved = 'The checker cannot prove that the value has this type. Return a boolean instead';

const members = (type: ts.Type) => (type.isUnion() ? type.types : [type]);
const isNil = (type: ts.Type) => !!(type.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void));

/** The only type for each function: `Function` or `(...args: any[]) => any`. */
function anyFunction(type: ts.Type, checker: ts.TypeChecker): boolean {
  const { name, declarations } = type.getSymbol() ?? {};
  if (name === 'Function' && declarations?.every(builtIn)) return true;
  const [signature, ...others] = type.getCallSignatures();
  const [rest, ...more] = signature?.parameters ?? [];
  const list = rest?.valueDeclaration;
  if (!signature || others.length || more.length || signature.typeParameters || type.getProperties().length)
    return false;
  if (!list || !ts.isParameter(list) || !list.dotDotDotToken || checker.getTypePredicateOfSignature(signature))
    return false;
  return (
    !!checker.getTypeOfSymbol(rest).getNumberIndexType() &&
    anything(checker.getTypeOfSymbol(rest).getNumberIndexType()!) &&
    anything(signature.getReturnType())
  );
}

/**
 * Whether a value of any type is one of a type: `yes` follows from it and `no` excludes it. They differ for a class that
 * a platform can lack, and `no` is left out where a test finds only some values of the type, as `instanceof Map` does for
 * a ReadonlyMap. There is none for a type that no test decides, such as an object with fields.
 */
function isOne(type: ts.Type, value: Expr, checker: ts.TypeChecker): { yes: Expr; no?: Expr } | undefined {
  const { loc } = value;
  const { Any, Unknown, Never, Null, Number, String, BigInt, ESSymbol, NonPrimitive } = ts.TypeFlags;
  const { BooleanLiteral, Object } = ts.TypeFlags;
  const both = (expr: Expr | undefined) => expr && { yes: expr, no: expr };
  const constant = (result: boolean) => both({ kind: 'literal', value: result, loc });
  if (type.flags & (Any | Unknown)) return constant(true);
  if (type.flags & Never) return constant(false);
  const parts = members(type);
  const booleans = parts.filter((t) => t.flags & BooleanLiteral).length;
  const any = (left: Expr, right: Expr): Expr => ({ kind: 'binary', op: '||', left, right, loc });
  const tests = parts.map((t): { yes: Expr; no?: Expr } | undefined => {
    const kind = (text: string | undefined) => both(text === undefined ? undefined : predicate(text, value, 'unknown'));
    if (isNil(t)) return kind(t.flags & Null ? 'null' : 'undefined');
    if (t.flags & BooleanLiteral && booleans === 2) return kind('boolean');
    // -0 has the type 0 too, and NaN has none.
    if (t.flags & BooleanLiteral || t.isStringLiteral()) return kind(literalValues(t));
    const scalar = (
      [
        [Number, 'number'],
        [String, 'string'],
        [BigInt, 'bigint'],
        [ESSymbol, 'symbol'],
      ] as const
    ).find(([flag]) => t.flags & flag);
    if (scalar) return kind(scalar[1]);
    if (t.flags & NonPrimitive) return kind('object');
    if (!(t.flags & Object)) return;
    if (anyFunction(t, checker)) return kind('Function');
    const symbol = t.getSymbol();
    const of = symbol?.name;
    const instance = (name: string): Expr => ({ kind: 'test', test: 'instanceof', of: name, operand: value, loc });
    // The structural type says nothing about the sign or integrality of length.
    // Include strings and functions, and guard the read for both nullish values.
    const shape = symbol?.declarations?.[0];
    if (shape && ts.isTypeLiteralNode(shape) && shape.members.length === 1) {
      const field = shape.members[0]!;
      if (
        ts.isPropertySignature(field) &&
        !field.questionToken &&
        ts.isIdentifier(field.name) &&
        field.name.text === 'length' &&
        field.type?.kind === ts.SyntaxKind.NumberKeyword
      ) {
        const present: Expr = {
          kind: 'binary',
          op: '!=',
          left: value,
          right: { kind: 'literal', value: null, loc },
          loc,
        };
        const length: Expr = { kind: 'lengthOf', operand: value, loc };
        return both({ kind: 'binary', op: '&&', left: present, right: predicate('number', length, 'unknown')!, loc });
      }
    }
    // `{}` is each value but null and undefined. TypeScript takes only objects for a Record<string, unknown>.
    if (of === '__type' && !t.getProperties().length && !t.getCallSignatures().length) {
      if (t.getConstructSignatures().length) return;
      const indexes = checker.getIndexInfosOfType(t);
      const nil: Expr = any(kind('null')!.yes, kind('undefined')!.yes);
      if (!indexes.length) return both({ kind: 'unary', op: '!', operand: nil, loc });
      const every = indexes.every((one) => one.keyType.flags & String && anything(one.type));
      return every ? { yes: kind('object')!.yes } : undefined;
    }
    const parameters = (t as ts.TypeReference).target?.typeParameters;
    // The default of a typed array is each buffer that it can have.
    const widest = (arg: ts.Type, i: number) =>
      anything(arg) || (parameters?.[i] && arg === checker.getBaseConstraintOfType(parameters[i]));
    if (!of || !checker.getTypeArguments(t as ts.TypeReference).every(widest)) return;
    // The types of Node.js add a method to these interfaces.
    if (checker.isArrayType(t)) return kind('Array');
    if (/^Readonly(?:Map|Set)$/.test(of) && symbol.declarations?.every(builtIn)) return { yes: instance(of.slice(8)) };
    // A class of the platform is an interface with a global variable. A number has the type of the class Number.
    const variable = symbol.valueDeclaration;
    const primitives = [checker.getNumberType(), checker.getStringType(), checker.getBooleanType()];
    if (
      !variable ||
      !ts.isVariableDeclaration(variable) ||
      !ts.isSourceFile(variable.parent.parent.parent) ||
      !platformFile(variable.getSourceFile()) ||
      !checker.getTypeOfSymbol(symbol).getConstructSignatures().length ||
      [...primitives, checker.getBigIntType(), checker.getESSymbolType()].some((p) => checker.isTypeAssignableTo(p, t))
    )
      return;
    const yes = instance(of);
    const defined: Expr = { kind: 'test', test: 'defined', of, loc };
    return { yes, no: { kind: 'binary', op: '&&', left: defined, right: yes, loc } as Expr };
  });
  if (!tests.every((test) => test !== undefined)) return;
  return tests.reduce((left, right) => ({
    yes: any(left.yes, right.yes),
    no: left.no && right.no && any(left.no, right.no),
  }));
}

type Claim = { result: string; expr: Expr; refinement: string };

/**
 * What the type predicate of a function says about its result, which its body has to prove. TypeScript narrows the
 * argument in both branches, so the result has to be true exactly for the values of the type. After `asserts x is T`,
 * only values of the type are left. TypeScript infers a predicate only from a body that proves it.
 */
export function predicateClaims(lowering: Lowering, result: string, written: ts.TypeNode | undefined): Claim[] {
  const { checker, declaration, fn } = lowering;
  const at = written ?? declaration;
  const loc = location(at);
  const not = (operand: Expr): Expr => ({ kind: 'unary', op: '!', operand, loc });
  const either = (left: Expr, right: Expr): Expr => ({ kind: 'binary', op: '||', left, right, loc });
  const every = (conditions: Expr[]): Expr =>
    conditions.reduce((left, right): Expr => ({ kind: 'binary', op: '&&', left, right, loc }), {
      kind: 'literal',
      value: true,
      loc,
    });
  const holds: Expr = { kind: 'var', name: result, loc };
  const claim = (signature: ts.SignatureDeclaration | ts.JSDocSignature): Claim[] => {
    const claimed = checker.getSignatureFromDeclaration(signature as ts.SignatureDeclaration);
    const found = claimed && checker.getTypePredicateOfSignature(claimed);
    if (!found) return [];
    if (ts.isJSDocSignature(signature)) return fail(at, unproved);
    const { type } = found;
    const { This, AssertsThis, AssertsIdentifier } = ts.TypePredicateKind;
    if (found.kind === This || found.kind === AssertsThis) return fail(at, unproved);
    const parameter = signature.parameters[found.parameterIndex];
    const own = declaration.parameters[found.parameterIndex];
    // An argument can be undefined where the parameter has a default.
    if (!parameter || !own || !ts.isIdentifier(own.name) || own.initializer || own.dotDotDotToken)
      return fail(at, unproved);
    const name = own.name.text;
    const sort = fn.params.find((p) => p.name === name)?.sort;
    const scalar = typeof sort === 'string' && !sort.endsWith('[]') && sort !== 'object' && !sort.includes('<');
    const variable: Expr = { kind: 'var', name, loc };
    const value = scalar ? convert({ sort: sort as Sort, expr: variable }, 'unknown', own) : undefined;
    if (!type) {
      if (!value) return fail(at, unproved);
      return [
        { result, expr: truth({ sort: sort as Sort, expr: variable }, own, fail), refinement: `asserts ${name}` },
      ];
    }
    const given = checker.getTypeAtLocation(parameter);
    const refinement = `${name} is ${literalValues(type) ?? checker.typeToString(type)}`;
    // A name such as uint8 says more than its type, and float64 does not.
    const written = numericNames(parameter, checker);
    if ([...numericNames(signature.type, checker).keys()].some((text) => text !== 'float64' && !written.has(text)))
      fail(at, unproved);
    let test = value && isOne(type, value, checker);
    // Structural narrowing can be checked field by field if the parameter
    // already supplies every input. A target must not add any hidden claims.
    if (!test && signature === declaration && type.flags & ts.TypeFlags.Object && !lowering.policy.changes) {
      const record = fn.records?.find((r) => r.name === name);
      const fields = type.getProperties();
      if (
        record &&
        !record.array &&
        !record.nil &&
        typeof record.sort !== 'string' &&
        fields.length &&
        !checker.getIndexInfosOfType(type).length &&
        !type.getCallSignatures().length &&
        !type.getConstructSignatures().length
      ) {
        const shape = record.sort;
        const checks = fields.map((field) => {
          const prop = field.valueDeclaration;
          if (
            !prop ||
            !ts.isPropertySignature(prop) ||
            !ts.isIdentifier(prop.name) ||
            prop.questionToken ||
            !(ts.getCombinedModifierFlags(prop) & ts.ModifierFlags.Readonly) ||
            !prop.type ||
            ![
              ts.SyntaxKind.NumberKeyword,
              ts.SyntaxKind.StringKeyword,
              ts.SyntaxKind.BooleanKeyword,
              ts.SyntaxKind.BigIntKeyword,
            ].includes(prop.type.kind)
          )
            return;
          const input = shape.find((f) => f.name === field.name);
          if (!input || input.array || input.when || input.optional || typeof input.sort !== 'string') return;
          const expr: Expr = { kind: 'var', name: name + '.' + field.name, loc };
          return isOne(checker.getTypeOfSymbol(field), convert({ sort: input.sort, expr }, 'unknown', own), checker)
            ?.yes;
        });
        if (checks.every((item) => item !== undefined)) {
          const matches = every(checks);
          test = { yes: matches, no: matches };
        }
      }
    }
    // The other types of the parameter decide it if a test tells them from this one, as null does for T | null.
    const [wanted, all] = [members(type), members(given)];
    if (!test && wanted.every((t) => all.includes(t))) {
      const others = all.filter((t) => !wanted.includes(t));
      const open = wanted.some((t) => !(t.flags & ts.TypeFlags.Object) && !isNil(t));
      const apart = others.every(
        (t) =>
          isNil(t) ||
          (!open && !(t.flags & ts.TypeFlags.Object) && !wanted.some((w) => checker.isTypeAssignableTo(t, w))),
      );
      if (apart && value) {
        const rest = others.map((t) => isOne(t, value, checker));
        if (rest.every((one) => one !== undefined)) {
          const no = every(rest.map((one) => not(one.yes)));
          test = { yes: no, no };
        }
      } else if (others.every(isNil)) {
        const nothing = (t?: ts.Type): Expr => ({
          kind: 'literal',
          value: t && t.flags & ts.TypeFlags.Null ? null : undefined,
          loc,
        });
        const differs = (left: Expr, t: ts.Type): Expr => ({ kind: 'binary', op: '!==', left, right: nothing(t), loc });
        // An array or an object has an input of its own that says whether it is there.
        const flag = wanted.some(isNil)
          ? undefined
          : fn.params.find((p) => p.name === presenceOf(name) || p.name === `${name} !== null`);
        const own: Expr | undefined = flag && { kind: 'var', name: flag.name, loc };
        const there: Expr | undefined =
          !others.length || (!own && sort && isGeneric(sortParts(sort as Sort).base))
            ? every(others.map((t) => differs(variable, t)))
            : flag?.sort === 'boolean'
              ? own
              : own && { kind: 'binary', op: '!=', left: own, right: nothing(), loc };
        test = there && { yes: there, no: there };
      }
    }
    if (
      !test &&
      signature === declaration &&
      type.flags & ts.TypeFlags.TemplateLiteral &&
      found.kind === ts.TypePredicateKind.Identifier &&
      sort === 'string'
    ) {
      fn.unprovedPredicate = { loc, message: unproved };
      return [];
    }
    if (!test) return fail(at, unproved);
    if (found.kind === AssertsIdentifier) return [{ result, expr: test.yes, refinement }];
    if (fn.sort !== 'boolean' || !test.no) return fail(at, unproved);
    // An overload says nothing about the values that it does not take.
    const taken = signature === declaration ? undefined : value && isOne(given, value, checker);
    const expr: Expr = { kind: 'conditional', test: holds, yes: test.yes, else: not(test.no), loc };
    return [{ result, expr: taken?.no ? either(not(taken.no), expr) : expr, refinement }];
  };

  /** The predicate about an array that `x: number[] | string[]` stands for, whose elements decide it. */
  const ofArray = (): Claim[] | undefined => {
    const found = arrayPredicate(declaration, checker);
    if (!found) return;
    if (fn.sort !== 'boolean' || fn.params.find(({ name }) => name === found.name)?.sort !== 'unknown[]')
      fail(at, unproved);
    const [yes, no] = [found.yes, found.no].map((kinds) => allOfOneKind(kinds, found.name, loc)) as [Expr, Expr];
    const expr: Expr = { kind: 'conditional', test: holds, yes, else: no, loc };
    return [{ result, expr, refinement: `${found.name} is ${found.yes.join('[] | ')}[]` }];
  };
  // TypeScript can infer a predicate where the source has another result, as in `const f: (x: 0 | 1) => boolean`.
  const own = written && ts.isTypePredicateNode(written) ? (ofArray() ?? claim(declaration)) : [];
  return [...own, ...overloads(declaration as CheckedFunction, checker).flatMap(claim)];
}
