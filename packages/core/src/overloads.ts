import ts from 'typescript';
import { hasContractTag } from './contract-expression.js';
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
import { nullable, sortParts } from '@verifyscript/ir';
import { numericAnnotationName } from './jsdoc-numeric.js';
import { platformFile } from './library.js';
import { isAsync } from './lower-await.js';
import { narrowTo, type Lowering, type Signature, type Use } from './lowering.js';
import { functionBinding, resolveSymbol, type CheckedFunction } from './module-scope.js';
import { numeric, type Typed } from './scalar.js';
import { constantType, parameterType, resultType, returnType, type Given } from './signature-types.js';
import { fail } from './unsupported.js';
import { commentReturnType, commentType } from './syntax.js';

/** The overload signatures of a function, also those of `@overload` tags. */
export function overloads(node: CheckedFunction, checker: ts.TypeChecker) {
  const { name } = functionBinding(node);
  const symbol = name && checker.getSymbolAtLocation(name);
  if (!symbol) return [];
  const signatures = checker.getSignaturesOfType(checker.getTypeOfSymbol(symbol), ts.SignatureKind.Call);
  return signatures.flatMap(({ declaration }) => (declaration && declaration !== node ? [declaration] : []));
}

export function numericNames(node: ts.Node | undefined, checker: ts.TypeChecker) {
  const found = new Map<string, ts.Node>();
  (function visit(child: ts.Node) {
    const name = ts.isTypeNode(child) && numericAnnotationName(child, checker);
    if (name) found.set(name, child);
    ts.forEachChild(child, visit);
  })(node ?? ts.factory.createEmptyStatement());
  return found;
}

/** The declarations of the type or the value that a type names. */
function named(node: ts.Node, checker: ts.TypeChecker): ts.Declaration[] {
  const name = ts.isTypeReferenceNode(node)
    ? node.typeName
    : ts.isExpressionWithTypeArguments(node)
      ? node.expression
      : ts.isTypeQueryNode(node)
        ? node.exprName
        : ts.isImportTypeNode(node)
          ? node.qualifier
          : undefined;
  const declarations = name ? resolveSymbol(name, checker)?.declarations : undefined;
  return declarations?.filter((d) => !platformFile(d.getSourceFile())) ?? [];
}

/** The numeric names in a type and in each declaration that it names, but not in `except`. */
function reachableNames(node: ts.Node | undefined, checker: ts.TypeChecker, except?: ts.Node) {
  const found = new Map<string, ts.Node>();
  const seen = new Set<ts.Node | undefined>([except]);
  const visit = (child: ts.Node | undefined): void => {
    if (!child || seen.has(child) || ts.isBlock(child)) return;
    seen.add(child);
    const name = ts.isTypeNode(child) && numericAnnotationName(child, checker);
    if (name) {
      found.set(name, child);
      return;
    }
    if (ts.isParameter(child) || ts.isVariableDeclaration(child)) visit(commentType(child));
    if (ts.isFunctionLike(child)) visit(commentReturnType(child));
    named(child, checker).forEach(visit);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/** Refuse a contract on the type of a constant in another file. In the same file, it is a tag without a function. */
function checkTypeContract(type: ts.TypeNode, checker: ts.TypeChecker) {
  const seen = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    for (const d of named(node, checker)) {
      if (seen.has(d) || !(ts.isTypeAliasDeclaration(d) || ts.isInterfaceDeclaration(d) || ts.isJSDocTypedefTag(d)))
        continue;
      seen.add(d);
      if (d.getSourceFile() !== type.getSourceFile() && hasContractTag(ts.isJSDocTypedefTag(d) ? d.parent : d))
        fail(type, `The contract on the type ${d.name!.getText()} has no effect here. Write it on the function`);
      visit(d);
    }
    // The types of its parameters are not the type of the function.
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  visit(type);
}

/** Reject what an overload says beyond the types of TypeScript, because only the implementation is checked. */
export function checkOverloads(node: CheckedFunction, checker: ts.TypeChecker) {
  const given = constantType(node, checker);
  if (given) checkTypeContract(given.type, checker);
  for (const overload of overloads(node, checker)) {
    checkClaims(overload as ts.FunctionLikeDeclaration, checker);
    if (given && !ts.isJSDocSignature(overload)) {
      checkGiven(node, given, overload, checker);
      continue;
    }
    for (const [i, part] of [...overload.parameters, overload.type].entries()) {
      const own = node.parameters[i];
      const stated = i === overload.parameters.length ? resultType(node, checker) : own && parameterType(own, checker);
      const checked = numericNames(stated, checker);
      for (const [name, at] of numericNames(part, checker))
        if (!checked.has(name))
          fail(
            at,
            `An overload signature is not checked, so ${name} has no effect here. Write it on the implementation`,
          );
    }
  }
}

/** The same for the type of a constant, which the function can replace with types of its own. */
function checkGiven(node: CheckedFunction, given: Given, signature: ts.SignatureDeclaration, checker: ts.TypeChecker) {
  // A parameter for `this` is left out by the arrow function. A type of Closure has parameters without names.
  const parameters = signature.parameters.filter((p) => (p.name as ts.Node | undefined)?.getText() !== 'this');
  const rest = node.parameters.at(-1)?.dotDotDotToken;
  const pairs = parameters.flatMap((part, i) => {
    const own = node.parameters[i];
    // The function never reads a value that it has no parameter for.
    return own || rest ? [[part, given.params[i], own && parameterType(own, checker)] as const] : [];
  });
  for (const [part, written, own] of [...pairs, [signature, given.result, resultType(node, checker)] as const]) {
    if (written && written === own) continue;
    const checked = reachableNames(own, checker);
    // A type that the code does not write out can come from any part of the type of the constant.
    const result = part === signature ? (signature.type ?? commentReturnType(signature)) : part;
    const sources = written
      ? [reachableNames(written, checker)]
      : [reachableNames(result, checker), reachableNames(given.type, checker, signature)];
    for (const [name, at] of sources.flatMap((names) => [...names]))
      if (!checked.has(name))
        fail(
          at.getSourceFile() === node.getSourceFile() ? at : given.type,
          `The function does not state this type, so ${name} has no effect here. Write it on the function`,
        );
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
    const params = target.declaration.parameters;
    const parameter = params[i] ?? params.at(-1)!;
    const declared = checker.getTypeAtLocation(parameter);
    const taken =
      parameter.dotDotDotToken && !ts.isSpreadElement(arg)
        ? checker.getIndexTypeOfType(declared, ts.IndexKind.Number)
        : declared;
    if (!taken || !accepts(taken, checker.getTypeAtLocation(arg), checker))
      fail(arg, `The implementation of ${name} does not take a value of this type, although ${other} does`);
  }
  // The value of a call of an async function is that of its promise.
  const settled = (given: ts.Type) => (isAsync(target.declaration) && checker.getAwaitedType(given)) || given;
  const type = settled(checker.getTypeAtLocation(node));
  if (type.flags & ts.TypeFlags.Never)
    fail(node, `The overload says that ${name} never returns, which the checker does not prove. Throw an error here`);
  if (use.statement) return value;
  const own = settled(returnType(target.declaration, checker));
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
