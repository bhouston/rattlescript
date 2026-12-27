import ts from 'typescript';
import { isClause } from './contract-expression.js';
import { scalarAnnotation } from './declared-sorts.js';
import { changedParameter } from './field-types.js';
import { isFunctionValue, strip, type Inner } from './inner-functions.js';
import { declaredName, needsProof, sortParts, type Fn, type Sort } from './ir.js';
import { numericAnnotationName } from './jsdoc-numeric.js';
import { platformFile } from './library.js';
import { isScalar } from './local-functions.js';
import { marker, type Lowering, type Signature } from './lowering.js';
import { functionBinding, resolveSymbol, type CheckedFunction } from './module-scope.js';
import { isCallable, unreadParameter } from './read-keys.js';
import { bindingOf } from './scopes.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

const same = [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken];
const loose = [ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken];
const chooses = [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken];
const constants = [ts.SyntaxKind.NullKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword];
const anything = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
const tests = ['Object.is', 'Array.isArray'];

/**
 * The functions that a name or a function literal means and reaches, if no arguments can make them change anything. An
 * error if that is not clear. Code that is not checked can call the function, so its types say nothing about the
 * arguments, and code that they rule out can run. So this reads the source, and accepts only forms that run no code of a
 * value. A literal can also read what `read` gives a value and nothing changes, because it can be called later.
 */
// ponytail: no operators that convert and no reads of properties. Accept them for values that are primitive if needed.
export function harmless(
  lowering: Lowering,
  given: ts.Expression,
  callee: string,
  read: (id: ts.Identifier) => Typed,
): NonNullable<Fn['passes']> {
  const { checker } = lowering;
  const reached = new Set<string>();
  /** The functions that a literal calls itself, with the first call of each. */
  const called = new Map<string, ts.Node>();
  // The first part that is not accepted, for the message.
  let problem: ts.Node | undefined;
  const noted = (holds: boolean, node: ts.Node) => {
    if (!holds) problem ??= node;
    return holds;
  };
  /** The sort of what a literal reads from the code around it. */
  const captured = (id: ts.Identifier): Sort => {
    const from = resolveSymbol(id, checker)?.valueDeclaration;
    if (from && ts.isBindingElement(from) && ts.isParameter(ts.walkUpBindingElementsAndPatterns(from)))
      fail(
        id,
        `A function that this call passes cannot read ${id.text}, because it comes from a destructured parameter. Store it in a const before the call and read that`,
      );
    const parameter = !!from && ts.isParameter(from) && bindingOf(id) === from.name && !changedParameter(from);
    const constant = !!from && (ts.getCombinedNodeFlags(from) & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
    if (parameter || constant) {
      const { sort, object } = read(id);
      const any = parameter && checker.getTypeAtLocation(from).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown);
      if (!object && (isScalar(sort) || (sort === 'unknown' && any))) return sort;
    }
    return fail(
      id,
      `${callee} can call this function at any time, so it can read ${id.text} only if that is a constant, a const or a parameter that nothing assigns, and a number, bigint, boolean, string or a parameter of type unknown or any`,
    );
  };
  // No check reads the body of a literal, so nothing would prove what its code needs.
  const claims = (type: ts.TypeNode | undefined, at: ts.Node) => {
    const own = scalarAnnotation(type);
    if (own && (numericAnnotationName(own, checker) || lowering.obligation(own, '#literal', at, undefined)))
      fail(at, `Nothing proves the type ${own.getText()} in a function that this call passes. Leave the type out`);
  };
  const casts = (node: ts.Expression) => {
    const cast =
      ts.isNonNullExpression(node) ||
      (ts.isAssertionExpression(node) && !ts.isConstTypeReference(node.type)) ||
      (ts.isParenthesizedExpression(node) && !!ts.getJSDocTypeTag(node));
    if (cast && !(checker.getTypeAtLocation(node).flags & anything))
      fail(node, `Nothing proves the cast ${node.getText()} in a function that this call passes. Leave it out`);
  };
  const calls = (node: ts.CallExpression) => {
    const { fn, declaration, trusted } = lowering.signatureOf(node.expression)!;
    called.set(fn.name, node);
    if (trusted) return;
    for (const [i, param] of declaration.parameters.entries()) {
      const sort = fn.params.find((p) => p.name === param.name.getText())?.sort;
      const given = node.arguments[i];
      const plain = sort === 'unknown' || (isScalar(sort) && sortParts(sort as Sort).base !== 'number');
      // TypeScript accepts a value of type any for every type.
      const fits = sort === 'unknown' || !given || !(checker.getTypeAtLocation(given).flags & ts.TypeFlags.Any);
      if (!(sort ? plain && fits : unreadParameter(param, checker))) fail(node, needsProof(declaredName(fn.name)));
    }
  };
  const isRequires = (node: ts.Statement) =>
    ts.isExpressionStatement(node) &&
    ts.isCallExpression(node.expression) &&
    marker(checker, node.expression) === 'requires';
  const named = (id: ts.Node, call?: ts.CallExpression) => {
    const target = lowering.signatureOf(id);
    // What a trusted function allows is a question for each call.
    return !!target && ((!target.trusted && reached.has(target.fn.name)) || runs(target, call));
  };
  const onlySignature = (declaration: Signature['declaration']) => {
    const { name } = functionBinding(declaration as CheckedFunction);
    const signatures = name ? checker.getTypeAtLocation(name).getCallSignatures() : [];
    return signatures.length === 1 && signatures[0]!.declaration === declaration;
  };
  const readsArguments = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === 'arguments') || !!ts.forEachChild(node, readsArguments);
  // The contract of a trusted function states that it changes nothing, but only for the arguments that it allows.
  const states = (declaration: Signature['declaration'], given?: ts.CallExpression) =>
    // Its callers see the parameters of an overload, and `arguments` has more than the parameters.
    onlySignature(declaration) &&
    !readsArguments(declaration) &&
    !(declaration.body && ts.isBlock(declaration.body) && declaration.body.statements.some(isRequires)) &&
    declaration.parameters.every((p, i) => {
      const type = checker.getTypeAtLocation(p);
      const argument = given?.arguments[i];
      return (
        !!(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) ||
        (!!argument && isCallable(type) && !!lowering.signatureOf(argument))
      );
    });
  function runs({ fn, declaration, methods, uncallable, trusted }: Signature, given?: ts.CallExpression): boolean {
    if (methods || uncallable || fn.spec || fn.lemma) return false;
    reached.add(fn.name);
    // An isolated check leaves its body out, so nothing shows whether it reads `arguments`.
    if (trusted) return !trusted.package && !lowering.projected && states(declaration, given);
    return (ts.isFunctionDeclaration(declaration) || ts.isArrowFunction(declaration)) && changesNothing(declaration);
  }
  /** Whether a name is a parameter or a local of the function itself. */
  const within = (id: ts.Identifier, declaration: Inner) => {
    const from = checker.getSymbolAtLocation(id)?.valueDeclaration;
    const holds = !!from && (ts.isParameter(from) || ts.isVariableDeclaration(from));
    return holds && ts.findAncestor(from, ts.isFunctionLike) === declaration;
  };
  function changesNothing(declaration: Inner): boolean {
    const { asteriskToken, body, modifiers, parameters } = declaration;
    if (asteriskToken || !body || modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return false;
    const value = (node: ts.Expression): boolean => noted(picks(node), node);
    const picks = (node: ts.Expression): boolean => {
      if (ts.isLiteralExpression(node) || constants.includes(node.kind)) return true;
      if (ts.isIdentifier(node)) {
        if (lowering.signatureOf(node)) return named(node);
        const symbol = checker.getSymbolAtLocation(node);
        if (symbol && checker.isUndefinedSymbol(symbol)) return true;
        return within(node, declaration) || (declaration === given && !!captured(node));
      }
      if (declaration === given) casts(node);
      if (
        ts.isParenthesizedExpression(node) ||
        ts.isAssertionExpression(node) ||
        ts.isSatisfiesExpression(node) ||
        ts.isNonNullExpression(node) ||
        ts.isTypeOfExpression(node) ||
        ts.isVoidExpression(node)
      )
        return value(node.expression);
      if (ts.isPrefixUnaryExpression(node)) {
        const operand = strip(node.operand);
        if (node.operator === ts.SyntaxKind.MinusToken)
          return (
            ts.isNumericLiteral(operand) ||
            (ts.isIdentifier(operand) &&
              declaration === given &&
              !within(operand, declaration) &&
              ['number', 'float64'].includes(captured(operand)))
          );
        return node.operator === ts.SyntaxKind.ExclamationToken && value(node.operand);
      }
      if (ts.isConditionalExpression(node))
        return value(node.condition) && value(node.whenTrue) && value(node.whenFalse);
      if (ts.isBinaryExpression(node)) {
        const { kind } = node.operatorToken;
        const sides = [node.left, node.right];
        // `typeof x == 'object'` compares two strings.
        const loosely =
          sides.some((side) => side.kind === ts.SyntaxKind.NullKeyword) ||
          sides.every((side) => ts.isTypeOfExpression(side) || ts.isStringLiteralLike(side));
        const plain = same.includes(kind) || chooses.includes(kind) || (loose.includes(kind) && loosely);
        return plain && value(node.left) && value(node.right);
      }
      if (!ts.isCallExpression(node) || node.questionDotToken) return false;
      const { expression } = node;
      const test =
        ts.isPropertyAccessExpression(expression) &&
        tests.includes(expression.getText()) &&
        checker.getSymbolAtLocation(expression.expression)?.declarations?.every((d) => platformFile(d.getSourceFile()));
      if (!(test || (ts.isIdentifier(expression) && named(expression, node))) || !node.arguments.every(value))
        return false;
      if (!test && declaration === given) calls(node);
      return true;
    };
    const statement = (node: ts.Statement): boolean => noted(runsOnly(node), node);
    const runsOnly = (node: ts.Statement): boolean => {
      if (ts.isBlock(node)) return node.statements.every(statement);
      if (ts.isEmptyStatement(node)) return true;
      if (ts.isReturnStatement(node)) return !node.expression || value(node.expression);
      if (isClause(node))
        return declaration !== given || fail(node, 'Nothing checks a comment in a function that this call passes');
      if (ts.isExpressionStatement(node)) return value(node.expression);
      if (ts.isIfStatement(node))
        return (
          value(node.expression) &&
          statement(node.thenStatement) &&
          (!node.elseStatement || statement(node.elseStatement))
        );
      // `using` runs a method of the value.
      if (!ts.isVariableStatement(node) || node.declarationList.flags & ts.NodeFlags.Using) return false;
      return node.declarationList.declarations.every(binds);
    };
    const binds = (node: ts.VariableDeclaration | ts.ParameterDeclaration) => {
      const { name, initializer } = node;
      if (declaration === given && initializer) claims(node.type ?? ts.getJSDocType(node), node);
      return noted(ts.isIdentifier(name), name) && (!initializer || value(initializer));
    };
    if (declaration === given) claims(declaration.type ?? ts.getJSDocReturnType(declaration), declaration);
    return (
      parameters.every((p) => noted(!p.dotDotDotToken, p) && binds(p)) &&
      (ts.isBlock(body) ? statement(body) : value(body))
    );
  }
  const literal = isFunctionValue(given);
  if (literal ? changesNothing(given) : named(given))
    return [...reached].map((name) => {
      const call = called.get(name);
      return { name, loc: location(call ?? given), ...(call && { called: true as const }) };
    });
  const name = literal ? 'this function' : given.getText();
  const [line, ...more] = problem?.getText().split('\n') ?? [];
  const found = line === undefined ? '' : `. It does more in ${line}${more.length ? ' ...' : ''}`;
  return fail(
    given,
    `${callee} can call ${name} with any arguments${literal ? ' at any time' : ''}, so ${name} can only pick values, test them with ===, typeof or == null, and call functions that do the same${found}`,
  );
}
