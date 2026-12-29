import ts from 'typescript';
import { arrayName, byPlace, children, type Expr } from './ir.js';
import { location } from './unsupported.js';

/**
 * What an expression can leave behind as a fact: what a call ensures, because a call that throws does not return, and
 * the longest length of a string or an array, because a longer one throws. A sum of two strings leaves nothing, because
 * the lengths of two strings that exist are far below the limit that the engine assumes.
 */
const informs = (e: Expr): boolean =>
  ['call', 'external', 'increase', 'string', 'parts', 'join', 'joined'].includes(e.kind) || children(e).some(informs);

/** Whether an expression has no check and no call. It lists what is safe, so a new kind of expression is not. */
const unchecked = (e: Expr): boolean =>
  (['literal', 'length', 'size', 'array', 'conditional'].includes(e.kind) ||
    (e.kind === 'var' && !e.guard) ||
    // An argument that is left out is undefined, with the type of its parameter.
    ((e.kind === 'convert' || (e.kind === 'unary' && e.op === '-')) && e.operand.kind === 'literal') ||
    (e.kind === 'unary' && e.op === '!') ||
    (e.kind === 'binary' && ['===', '!==', '<', '<=', '>', '>=', '&&', '||'].includes(e.op))) &&
  children(e).every(unchecked);

/** The expressions inside this one that JavaScript may not evaluate, or may evaluate several times. */
function uncertain(e: Expr): Expr[] {
  if (e.kind === 'conditional') return [e.yes, e.else];
  if (e.kind === 'binary') return ['&&', '||', '??'].includes(e.op) ? [e.right] : [];
  if (e.kind === 'reduce') return [e.body, ...e.invariants];
  return e.kind === 'iterate' || e.kind === 'quantifier' ? [e.body] : [];
}

/**
 * Whether `part` can be evaluated before all of `whole`, the call or the statement around it. JavaScript evaluates what
 * is to the left of `part` first, and a check there must not rely on what a call in `part` ensures. So nothing to the
 * left may have a check or a call, and JavaScript has to reach `part`, unless `part` leaves no fact behind.
 *
 * `values` are the expressions that run early, `name` is what they are kept in, and `result` is what `whole` has become.
 * In `result`, the parts to the left are those that do not read `name` and whose place is before that of `part`.
 *
 * The state is not compared: no expression in a function changes a value, but a call in a method can.
 */
export function canRunFirst(
  part: ts.Expression,
  whole: ts.Node,
  { values, name, result }: { values: readonly Expr[]; name: string; result: readonly Expr[] },
): boolean {
  if (!values.some(informs)) return true;
  const [start, end] = [location(whole), location(part)];
  const reads = (e: Expr): boolean =>
    ('name' in e && (arrayName(e.name) === name || e.name.startsWith(name + '.'))) ||
    (e.kind === 'pick' && e.at === name) ||
    children(e).some(reads);
  const keeps = (e: Expr): boolean => {
    // The default of a parameter is a constant from another place.
    if (!reads(e)) return byPlace(e.loc, start) < 0 || byPlace(e.loc, end) >= 0 || unchecked(e);
    const maybe = uncertain(e);
    // What starts with `part` or after it has evaluated `part`, so only what starts before it can leave it out.
    const reached =
      byPlace(e.loc, end) >= 0 ||
      !maybe.some(reads) ||
      children(e).some((child) => !maybe.includes(child) && reads(child));
    return reached && children(e).every(keeps);
  };
  return result.every(keeps);
}

/** Whether a statement that evaluates a node always does so, exactly once. */
export function always(node: ts.Node, statement: ts.Statement): boolean {
  const { parent } = node;
  if (parent === statement) return true;
  if (ts.isConditionalExpression(parent) && parent.condition !== node) return false;
  // The default of a name in a pattern.
  if (ts.isBindingElement(parent)) return false;
  if (
    ts.isBinaryExpression(parent) &&
    parent.right === node &&
    ['&&', '||', '??', '&&=', '||=', '??='].includes(parent.operatorToken.getText())
  )
    return false;
  // A call can be a contract, which does not run, or have a callback. `?.` can skip what follows it.
  if (ts.isCallLikeExpression(parent) || ts.isFunctionLike(parent)) return false;
  if (ts.isOptionalChain(parent) && parent.expression !== node) return false;
  return always(parent, statement);
}
