import ts from 'typescript';
import type { Expr, Stmt } from '@verifyscript/ir';
import type { Scope } from './loop-inference.js';
import { executable, type Lowering } from './lowering.js';
import { typeofSwitch } from './lower-unknown.js';
import { closed } from './module-scope.js';
import { binary, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';
import { isVoidZero } from './scopes.js';

/**
 * A `switch` runs the bodies of its clauses in order, from the first case that equals the value, or from the default if
 * none does. So a body runs if that place is its own or an earlier one, and no `break` has left the switch before.
 */
export function switchStatement(lowering: Lowering, node: ts.SwitchStatement, scope: Scope): Stmt[] {
  const { checker, constants, float64, mixed } = lowering;
  const loc = location(node);
  const { clauses } = node.caseBlock;
  const name = '#switch:' + node.pos;
  const type = typeofSwitch(lowering, node.expression, scope);
  const value: Typed = type
    ? { sort: 'unknown', expr: type.expr }
    : lowering.expression(node.expression, scope, executable);
  const kept: Expr = { kind: 'var', name, loc: location(node.expression) };
  const matches = (label: ts.Expression): Expr => {
    if (type) return type.is(kept, label);
    const missing = isVoidZero(label) || (ts.isIdentifier(label) && label.text === 'undefined');
    if (!missing && !closed(label, checker, constants, true))
      fail(label, 'A case needs a constant, such as a literal. Use if and else for other conditions');
    const found = lowering.expression(label, new Map(), executable);
    return binary(
      label,
      location(label),
      '===',
      node.expression,
      { sort: value.sort, expr: kept },
      label,
      found,
      float64,
      mixed,
      fail,
    ).expr;
  };
  const tests = clauses.map((clause) => (ts.isCaseClause(clause) ? [matches(clause.expression)] : []));
  const constant = (on: boolean): Expr => ({ kind: 'literal', value: on, loc });
  const any = (group: Expr[]) =>
    group.length ? group.reduce((left, right) => ({ kind: 'binary', op: '||', left, right, loc })) : constant(false);
  const fallback = clauses.findIndex(ts.isDefaultClause);
  const entered = (at: number): Expr => {
    const reached = tests.slice(0, at + 1).flat();
    if (fallback < 0 || fallback > at) return any(reached);
    if (at === clauses.length - 1) return constant(true);
    return any([...reached, { kind: 'unary', op: '!', operand: any(tests.flat()), loc }]);
  };
  lowering.switches++;
  const body = clauses.flatMap((clause, i): Stmt[] => {
    // The clauses share the names of one block. A name of another clause is not in this scope, so its use is an error.
    const inner = new Map(scope);
    // A caller of a component accessor must rule out the throwing default. A
    // normal throw alone would end the path without a proof obligation.
    const yes = clause.statements.flatMap((s): Stmt[] =>
      lowering.methods && ts.isDefaultClause(clause) && ts.isThrowStatement(s)
        ? [{ kind: 'assert', expr: constant(false), loc: location(s) }]
        : lowering.statement(s, inner),
    );
    return yes.length ? [{ kind: 'if', test: entered(i), yes, else: [], loc: location(clause) }] : [];
  });
  lowering.switches--;
  return [
    { kind: 'const', name, expr: value.expr, loc },
    { kind: 'switch', body, loc },
  ];
}
