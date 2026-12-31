import ts from 'typescript';
import { builtIn } from './extensions.js';
import { arrowBinding, inertArrowBinding, resolveSymbol } from './module-scope.js';
import { isNative, commentReturnType, commentType } from './syntax.js';

const { Never, Undefined, Void } = ts.TypeFlags;

/** The types that the type of a constant gives its arrow function. */
export interface Given {
  /** The type of each parameter, or undefined if no type in the code says it. */
  params: (ts.TypeNode | undefined)[];
  result: ts.TypeNode | undefined;
  /** The type of the constant. */
  type: ts.TypeNode;
  /** Why the type cannot be used. */
  problem?: string;
}

/** The type that a parameter or a function states itself. TypeScript reads one in a comment only in JavaScript. */
const stated = (node: ts.ParameterDeclaration | ts.SignatureDeclaration): ts.TypeNode | undefined =>
  node.type ?? (ts.isParameter(node) ? commentType(node) : commentReturnType(node));

/** A fully typed arrow can stand on its own when every signature admits just its result.
 * Check parameters in the direction of a call, including omitted arguments and rest elements.
 */
function explicitArrow(fn: ts.ArrowFunction, signatures: ts.Signature[], checker: ts.TypeChecker) {
  if (!fn.type || fn.typeParameters || fn.parameters.some((p) => !p.type || p.initializer)) return false;
  const result = checker.getTypeFromTypeNode(fn.type);
  const element = (type: ts.Type) => checker.isArrayType(type) && checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  return signatures.every((signature) => {
    if (
      signature.typeParameters ||
      checker.getTypePredicateOfSignature(signature) ||
      signature.getReturnType() !== result
    )
      return false;
    const last = signature.parameters.at(-1);
    const rest =
      last?.valueDeclaration && ts.isParameter(last.valueDeclaration) && last.valueDeclaration.dotDotDotToken;
    return fn.parameters.every((param, i) => {
      const taken = checker.getTypeAtLocation(param);
      if (rest && i >= signature.parameters.length - 1) {
        const given = element(checker.getTypeOfSymbol(last!));
        const own = param.dotDotDotToken ? element(taken) : param.questionToken && taken;
        return !!given && !!own && checker.isTypeAssignableTo(given, own);
      }
      const supplied = signature.parameters[i];
      if (param.dotDotDotToken) return false;
      if (!supplied) return !!param.questionToken;
      return checker.isTypeAssignableTo(checker.getTypeOfSymbol(supplied), taken);
    });
  });
}

/** The type that `F<int>` gives the type parameter `T` of `F`. */
function argument(node: ts.TypeNode, type: ts.TypeNode, checker: ts.TypeChecker) {
  if (!ts.isTypeReferenceNode(node) || !ts.isTypeReferenceNode(type)) return;
  const own = checker.getSymbolAtLocation(node.typeName)?.declarations?.find(ts.isTypeParameterDeclaration);
  if (!own || !resolveSymbol(type.typeName, checker)?.declarations?.includes(own.parent as ts.Declaration)) return;
  const { typeParameters } = own.parent as ts.TypeAliasDeclaration;
  return type.typeArguments?.[typeParameters!.indexOf(own)];
}

// Lowering compares annotations by identity. Keep one view per use of an alias and written array.
const arrays = new WeakMap<ts.TypeNode, Map<ts.TypeNode, ts.TypeNode>>();

/** Substitute a direct array element without moving the argument out of its scope. */
function arrayArgument(node: ts.TypeNode, type: ts.TypeNode, checker: ts.TypeChecker, expected: ts.Type) {
  if (!checker.isArrayType(expected)) return;
  const prior = arrays.get(type)?.get(node);
  if (prior) return prior;
  const inner = ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword ? node.type : node;
  let result: ts.TypeNode;
  if (ts.isArrayTypeNode(inner)) {
    const element = argument(inner.elementType, type, checker);
    if (!element) return;
    result = ts.factory.updateArrayTypeNode(inner, element);
    if (ts.isTypeOperatorNode(node)) {
      const readonly = ts.factory.updateTypeOperatorNode(node, result);
      Object.assign(result, { parent: readonly, flags: inner.flags });
      result = readonly;
    }
  } else {
    if (
      !ts.isTypeReferenceNode(node) ||
      node.typeArguments?.length !== 1 ||
      !['Array', 'ReadonlyArray'].includes(node.typeName.getText()) ||
      !builtIn(checker.getSymbolAtLocation(node.typeName)?.declarations?.[0])
    )
      return;
    const element = argument(node.typeArguments[0]!, type, checker);
    if (!element) return;
    result = ts.factory.updateTypeReferenceNode(node, node.typeName, ts.factory.createNodeArray([element]));
  }
  // The checker follows a synthetic node back to its generic original. Keep the parsed
  // flags on the copy and require the checker to recover exactly the instantiated type.
  Object.assign(result, { parent: node.parent, flags: node.flags });
  if (checker.getTypeFromTypeNode(result) !== expected) return;
  const cache = arrays.get(type) ?? new Map<ts.TypeNode, ts.TypeNode>();
  cache.set(node, result);
  arrays.set(type, cache);
  return result;
}

/** What the type `F` of `const f: F = (x) => x` says about the parameters and the result. */
export function constantType(fn: ts.Node, checker: ts.TypeChecker): Given | undefined {
  const d = fn.parent;
  if (!ts.isArrowFunction(fn) || !inertArrowBinding(d) || arrowBinding(d) || isNative(d.getSourceFile())) return;
  const type = d.type ?? commentType(d);
  if (!type) return;
  const refuse = (problem: string): Given => ({ params: [], result: undefined, type, problem });
  const whole = checker.getTypeFromTypeNode(type);
  const [signature, ...others] = checker.getSignaturesOfType(whole, ts.SignatureKind.Call);
  if (
    signature &&
    !whole.isUnion() &&
    (others.length || fn.parameters.at(-1)?.dotDotDotToken) &&
    checker.isTypeAssignableTo(checker.getTypeAtLocation(fn), whole) &&
    explicitArrow(fn, [signature, ...others], checker)
  )
    return { params: [], result: undefined, type };
  if (!signature || others.length || whole.isUnion()) return refuse('it does not have exactly one call signature');
  if (signature.typeParameters?.length) return refuse('its signature has type parameters');
  if (checker.getTypePredicateOfSignature(signature)) return refuse('its result is a type predicate');
  if (!checker.isTypeAssignableTo(checker.getTypeAtLocation(fn), whole)) return refuse('the function does not fit it');

  // A node says the type if TypeScript reads the same type there. Inside a generic type it can name a type parameter.
  const written = (node: ts.TypeNode | undefined, same: () => boolean) =>
    node && (same() ? node : argument(node, type, checker));
  const declarations = signature.parameters.map((p) => p.valueDeclaration);
  if (!declarations.every((at) => !!at && ts.isParameter(at))) return refuse('it does not write its parameters out');
  const types = signature.parameters.map((p) => checker.getTypeOfSymbol(p));
  const params = declarations.map((at, i) => written(stated(at), () => types[i] === checker.getTypeAtLocation(at)));
  const last = declarations.at(-1);
  const rest = last && (last.dotDotDotToken ?? last.type?.kind === ts.SyntaxKind.JSDocVariadicType);
  for (const [i, own] of fn.parameters.entries()) {
    const wanted = types[i];
    if (rest && i >= types.length - 1) return refuse(`its rest parameter covers ${own.name.getText()}`);
    if (!stated(own)) {
      // Where the implementation states a type, checkGiven must still inspect the original alias.
      const at = declarations[i] && stated(declarations[i]);
      if (wanted && at) params[i] ??= arrayArgument(at, type, checker, wanted);
      if (wanted && !params[i]) return refuse(`it does not write the type of ${own.name.getText()} out`);
    } else if (wanted) {
      // TypeScript lets the parameter of a method take less than its type says.
      const taken = checker.getTypeAtLocation(own);
      const values = wanted.isUnion() ? wanted.types : [wanted];
      if (!values.every((t) => (!!own.initializer && !!(t.flags & Undefined)) || checker.isTypeAssignableTo(t, taken)))
        return refuse(`it lets callers pass a value to ${own.name.getText()} that the function does not take`);
    }
  }
  const result = signature.getReturnType();
  const returned = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(fn)!);
  if (result.flags & Void && !(returned.flags & (Void | Undefined | Never)))
    return refuse('its result is void, but the function returns a value');
  const { declaration } = signature;
  const at = declaration && !ts.isJSDocSignature(declaration) ? stated(declaration) : undefined;
  let node = written(at, () => checker.getTypeFromTypeNode(at!) === result);
  if (at && !stated(fn)) node ??= arrayArgument(at, type, checker, result);
  if (!node && !stated(fn)) return refuse('it does not write the type of the result out');
  return { params, result: node, type };
}

/** The type of a parameter, also from the type of the constant that holds the function. */
export const parameterType = (param: ts.ParameterDeclaration, checker: ts.TypeChecker): ts.TypeNode | undefined =>
  stated(param) ?? constantType(param.parent, checker)?.params[param.parent.parameters.indexOf(param)];

/** The type of the result of a function, also from the type of the constant that holds it. */
export const resultType = (node: ts.SignatureDeclaration, checker: ts.TypeChecker): ts.TypeNode | undefined =>
  stated(node) ?? constantType(node, checker)?.result;

/** The type that callers can rely on, where TypeScript could infer a narrower one from the body. */
export function returnType(node: ts.SignatureDeclaration, checker: ts.TypeChecker): ts.Type {
  const given = stated(node) ? undefined : constantType(node, checker)?.result;
  return given
    ? checker.getTypeFromTypeNode(given)
    : checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(node)!);
}
