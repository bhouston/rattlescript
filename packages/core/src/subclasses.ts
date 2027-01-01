import ts from 'typescript';
import type { Expr } from '@verifyscript/ir';
import type { ClassRef, Methods } from './methods.js';

type Invariant = { class: string; expr: Expr };

/**
 * The invariants of the base classes of `cls`, as invariants of the class with the name `id`. A method of a base class
 * assumes them for every object that it gets, and such an object can be one of `cls`.
 */
export function inheritedInvariants(
  methods: Methods,
  cls: ts.ClassDeclaration,
  /** Lowers the invariants of a class and gives its name in `lowered`. */
  classOf: (base: ClassRef) => string | undefined,
  lowered: readonly Invariant[],
  id: string,
  /** Matches an invariant about an array of records. */
  sequenceClause: RegExp,
): Invariant[] {
  const base = methods.above(cls);
  if (!base) return [];
  // Such an invariant needs a contract on every member of its own class, and nothing says so for a subclass.
  if (methods.invariants(base).some(({ comment }) => sequenceClause.test(String(comment))))
    throw new Error(
      `An invariant about an array of records is unsupported in ${base.name}, the base class of ${cls.name?.text}. Keep the array in a class without subclasses`,
    );
  const above = classOf(base);
  return lowered.filter((invariant) => invariant.class === above).map(({ expr }) => ({ class: id, expr }));
}

const isSuperCall = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword;

export const hasBase = (cls: ts.ClassLikeDeclaration) =>
  !!cls.heritageClauses?.some(({ token }) => token === ts.SyntaxKind.ExtendsKeyword);

/**
 * Only parameter assignments may precede the single unconditional call of `super(...)`.
 * No expression can use the receiver before the base constructor runs.
 */
export function superCall(constructor: ts.ConstructorDeclaration): ts.CallExpression {
  const name = constructor.parent.name?.text ?? 'the class';
  const setsParameter = (statement: ts.Statement): boolean => {
    if (ts.isBlock(statement)) return statement.statements.every(setsParameter);
    if (ts.isIfStatement(statement))
      return (
        setsParameter(statement.thenStatement) && (!statement.elseStatement || setsParameter(statement.elseStatement))
      );
    if (!ts.isExpressionStatement(statement)) return false;
    const { expression } = statement;
    if (!ts.isBinaryExpression(expression) || expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
    const { left } = expression;
    return (
      ts.isIdentifier(left) && constructor.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === left.text)
    );
  };
  const { statements } = constructor.body!;
  const first = statements.find((s) => !setsParameter(s));
  const call = first && ts.isExpressionStatement(first) && isSuperCall(first.expression) ? first.expression : undefined;
  if (!call) throw new Error(`Expected super(...) as the first statement of the constructor of ${name}`);
  const visit = (node: ts.Node, inCall: boolean): void => {
    if (node !== call && isSuperCall(node))
      throw new Error(`Expected one call of super(...) in the constructor of ${name}`);
    const early = node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword;
    if (inCall && early && node !== call.expression)
      throw new Error(`Cannot use this or super before the call to super(...) has returned`);
    ts.forEachChild(node, (child) => visit(child, inCall || node === call));
  };
  let beforeCall = true;
  for (const statement of statements) {
    if (statement === first) beforeCall = false;
    visit(statement, beforeCall);
  }
  return call;
}

/**
 * The base class if `super()` only runs its field initializers: it has no constructor and no base class of its own, and
 * any fields are in the file of the subclass, where their initializers mean the same.
 */
export function withoutConstructor(base: ts.ClassDeclaration, user: ts.ClassLikeDeclaration, call: ts.CallExpression) {
  if (base.members.some(ts.isConstructorDeclaration)) return false;
  const name = base.name?.text;
  const foreignFields =
    base.getSourceFile().fileName !== user.getSourceFile().fileName && base.members.some(ts.isPropertyDeclaration);
  if (hasBase(base) || foreignFields)
    throw new Error(
      `Expected a constructor in ${name}, the base class of ${user.name?.text}. Write it out` +
        (hasBase(base) ? ', as in `constructor() { super(); }`' : ''),
    );
  if (call.arguments.length) throw new Error(`Unexpected argument of super(...): ${name} has no constructor`);
  return true;
}
