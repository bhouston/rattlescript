import ts from 'typescript';
import {
  checkClaims,
  generic,
  holds,
  holdsAny,
  knownSort,
  nilOf,
  numericEnum,
  plain,
  refuseEnum,
} from './declared-sorts.js';
import { nullable, sortParts } from './ir.js';
import { numericAnnotationName } from './jsdoc-numeric.js';
import { narrowTo, type Lowering, type Signature, type Use } from './lowering.js';
import { functionBinding, type CheckedFunction } from './module-scope.js';
import { numeric, type Typed } from './scalar.js';
import { constantType, parameterType, resultType, returnType } from './signature-types.js';
import { fail } from './unsupported.js';

/** The overload signatures of a function, also those of `@overload` tags. */
function overloads(node: CheckedFunction, checker: ts.TypeChecker) {
  const { name } = functionBinding(node);
  const symbol = name && checker.getSymbolAtLocation(name);
  if (!symbol) return [];
  const signatures = checker.getSignaturesOfType(checker.getTypeOfSymbol(symbol), ts.SignatureKind.Call);
  return signatures.flatMap(({ declaration }) => (declaration && declaration !== node ? [declaration] : []));
}

function numericNames(node: ts.Node | undefined, checker: ts.TypeChecker) {
  const found = new Map<string, ts.Node>();
  (function visit(child: ts.Node) {
    const name = ts.isTypeNode(child) && numericAnnotationName(child, checker);
    if (name) found.set(name, child);
    ts.forEachChild(child, visit);
  })(node ?? ts.factory.createEmptyStatement());
  return found;
}

/** Reject what an overload says beyond the types of TypeScript, because only the implementation is checked. */
export function checkOverloads(node: CheckedFunction, checker: ts.TypeChecker) {
  const given = constantType(node, checker);
  for (const overload of overloads(node, checker)) {
    checkClaims(overload as ts.FunctionLikeDeclaration, checker);
    // The type of the constant can have a parameter for `this`, which the arrow function leaves out.
    const parameters = overload.parameters.filter((p) => !given || p.name.getText() !== 'this');
    const signature = [...parameters, overload.type];
    // A type that the code does not write out can also come from a type argument or its default.
    const owner =
      given && ts.findAncestor(overload, (n) => ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n));
    const parts = signature.flatMap((part, i) => {
      const last = i === parameters.length;
      const own = node.parameters[i];
      const stated = last ? resultType(node, checker) : own && parameterType(own, checker);
      const written = given && (last ? given.result : given.params[i]);
      const sources = given && !written ? [part, given.type, ...(owner?.typeParameters ?? [])] : [written ?? part];
      return sources.map((source) => [source, stated] as const);
    });
    for (const [part, own] of parts) {
      const checked = numericNames(own, checker);
      for (const [name, at] of numericNames(part, checker))
        if (!checked.has(name))
          fail(
            at,
            given
              ? `The function does not state this type, so ${name} has no effect here. Write it on the function`
              : `An overload signature is not checked, so ${name} has no effect here. Write it on the implementation`,
          );
    }
  }
}

/** Whether a parameter can take a value of a type, where a type parameter stands for each type that it allows. */
function accepts(parameter: ts.Type, given: ts.Type, checker: ts.TypeChecker): boolean {
  if (checker.isTypeAssignableTo(given, parameter)) return true;
  if (generic(parameter)) {
    const bound = checker.getBaseConstraintOfType(parameter);
    return !bound || checker.isTypeAssignableTo(given, bound);
  }
  if (!checker.isArrayType(parameter) || !checker.isArrayType(given)) return false;
  const [element, other] = [parameter, given].map((t) => checker.getIndexTypeOfType(t, ts.IndexKind.Number)!);
  return generic(element!) && accepts(element!, other!, checker);
}

/**
 * The result of a call to an overloaded function. TypeScript gives the caller the types of an overload and does not
 * check that the implementation keeps them, so the solver has to prove each one that says more than the implementation.
 */
export function overloadResult(
  { checker }: Lowering,
  node: ts.CallExpression,
  target: Signature,
  value: Typed,
  use: Use,
): Typed {
  const resolved = checker.getResolvedSignature(node)?.declaration;
  if (target.trusted?.package || !resolved || resolved === target.declaration) return value;
  const { name } = target.fn;
  const other = ts.isArrowFunction(target.declaration) ? 'its type' : 'an overload';
  for (const [i, arg] of node.arguments.entries()) {
    const parameter = target.declaration.parameters[i]!;
    if (!accepts(checker.getTypeAtLocation(parameter), checker.getTypeAtLocation(arg), checker))
      fail(arg, `The implementation of ${name} does not take a value of this type, although ${other} does`);
  }
  const type = checker.getTypeAtLocation(node);
  if (type.flags & ts.TypeFlags.Never)
    fail(node, `The overload says that ${name} never returns, which the checker does not prove. Throw an error here`);
  if (use.statement) return value;
  const own = returnType(target.declaration, checker);
  if (type === own) return value;
  const known = knownSort(type);
  const { base } = sortParts(value.sort);
  const sort = value.sort === 'unknown' ? known : known && nullable(base, nilOf(type));
  // TypeScript accepts any number for a numeric enum.
  if (holdsAny(own, checker) || holds(type, checker, numericEnum) || !checker.isTypeAssignableTo(own, type)) {
    const { base: wanted } = sortParts(known ?? 'unknown');
    const same = value.sort === 'unknown' || !wanted || wanted === base || (numeric(wanted) && base && numeric(base));
    refuseEnum(type, node, `The overload gives ${name} the result type ${checker.typeToString(type)}. `);
    if (!plain(type) || !same)
      fail(
        node,
        `The overload gives ${name} the result type ${checker.typeToString(type)}, which the checker cannot prove. Declare a wider result type in the overload, or use a function with one signature`,
      );
  }
  // Nothing has to be proved for a union of scalars, whose value stays unknown.
  if (!sort) return value;
  return narrowTo(
    value,
    sort,
    `The implementation of ${name} can return a value that the overload excludes. Exclude it in a postcondition`,
  );
}
