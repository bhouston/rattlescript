import { possibleUnderflow, possibleCancellation } from './verified-es.js';
import { predicate, rank, type BoundContract } from './error-budget.js';
export type { BoundContract } from './error-budget.js';
import ts from 'typescript';
import { singleExpression } from './contract-expression.js';

/** A single input or a closed interval of binary64 values. */
export type Binary64Domain = number | readonly [number, number];
/** Enclosure of possible results including a separate NaN flag. */
export interface Binary64Range {
  /** Both endpoints are NaN if no ordered value is possible. */
  min: number;
  /** Upper endpoint of the ordered results. */
  max: number;
  /** Whether the result can be NaN. */
  mayNaN: boolean;
}
/** Potential source of numerical error. */
export type NumericHazard = 'overflow' | 'underflow' | 'cancellation' | 'division-by-zero';
/** Result of checking a binary64 expression against a bound. */
export interface BoundResult {
  /** Whether the analysis established or refuted the contract. */
  status: 'proved' | 'refuted' | 'inconclusive';
  /** Computed enclosure of expression values. */
  range: Binary64Range;
  /** Numerical hazards the analysis could not rule out. */
  possible: NumericHazard[];
}

const tiny = Number.MIN_VALUE;

const largest = Number.MAX_VALUE;
export function hull(values: number[]): Binary64Range {
  const ordered = values.filter((x) => !Number.isNaN(x));
  return {
    min: ordered.length ? Math.min(...ordered) : NaN,
    max: ordered.length ? Math.max(...ordered) : NaN,
    mayNaN: ordered.length !== values.length,
  };
}

function domain(input: Binary64Domain) {
  if (typeof input === 'number') return hull([input]);
  if (
    !Array.isArray(input) ||
    input.length !== 2 ||
    typeof input[0] !== 'number' ||
    typeof input[1] !== 'number' ||
    Number.isNaN(input[0]) ||
    Number.isNaN(input[1]) ||
    rank(input[0]) > rank(input[1])
  )
    throw new Error('Expected an ordered binary64 domain');
  return hull([...input]);
}

// On each rectangle of fixed sign and class (infinity, nonzero finite,
// signed zero, NaN), the rounded basic operations are monotone in each
// operand or constant. Include both finite neighbors of each discontinuity.
export function corners({ min, max: upper, mayNaN }: Binary64Range) {
  if (Number.isNaN(min)) return [NaN];
  const values = [min];
  if (!Object.is(min, upper)) {
    for (const v of [-largest, -tiny, -0, 0, tiny, largest])
      if (rank(min) < rank(v) && rank(v) < rank(upper)) values.push(v);
    values.push(upper);
  }
  if (mayNaN) values.push(NaN);
  return values;
}

export const operations = new Map<string, (x: number, y: number) => number>([
  ['+', (x, y) => x + y],
  ['-', (x, y) => x - y],
  ['*', (x, y) => x * y],
  ['/', (x, y) => x / y],
]);

/** A separate proof for the given expression and domains. Does not execute source or add solver premises. */
export function verifyBounds(
  expression: string,
  domains: Record<string, Binary64Domain>,
  contract: BoundContract,
): BoundResult {
  const accept = predicate(contract);
  const variables = new Map(Object.entries(domains).map(([name, input]) => [name, domain(input)]));
  if (variables.has('Math') || variables.has('Number')) throw new Error('Reserved intrinsic name');
  const source = ts.createSourceFile('bounds.js', '(' + expression + ')', ts.ScriptTarget.ES2022, true);
  const statement = source.statements[0];
  if (
    !singleExpression(expression) ||
    (source as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length ||
    !statement ||
    !ts.isExpressionStatement(statement) ||
    source.statements.length !== 1
  )
    throw new Error('Expected one numeric expression');
  const possible = new Set<NumericHazard>();

  function evaluate(node: ts.Expression): Binary64Range {
    if (ts.isParenthesizedExpression(node)) return evaluate(node.expression);
    if (ts.isIdentifier(node)) {
      const value = variables.get(node.text);
      if (!value) throw new Error('Missing domain for ' + node.text);
      return value;
    }
    if (ts.isNumericLiteral(node)) return hull([Number(node.text)]);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken)
      return hull(corners(evaluate(node.operand)).map((x) => -x));
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.getText();
      const apply = operations.get(op);
      if (!apply) throw new Error('Unsupported binary operation ' + op);
      const left = corners(evaluate(node.left)),
        right = corners(evaluate(node.right));
      const results: number[] = [];
      for (const x of left)
        for (const y of right) {
          const value = apply(x, y);
          results.push(value);
          if (op === '/' && y === 0) possible.add('division-by-zero');
          if (!Number.isFinite(x) || !Number.isFinite(y) || (op === '/' && y === 0)) continue;
          if (!Number.isFinite(value)) possible.add('overflow');
          if ((op === '*' || op === '/') && possibleUnderflow(x, y, value)) possible.add('underflow');
          if ((op === '+' || op === '-') && possibleCancellation(x, y, op === '-')) possible.add('cancellation');
        }
      return hull(results);
    }
    if (ts.isCallExpression(node) && node.arguments.length === 1) {
      const name = node.expression.getText();
      const inputs = corners(evaluate(node.arguments[0]!));
      if (name === 'Math.sqrt') return hull(inputs.map(Math.sqrt));
      if (name === 'Math.abs') return hull(inputs.map(Math.abs));
      // Trusted range only, no approximation quality or monotonicity.
      if (name === 'Math.sin' || name === 'Math.cos')
        return hull(inputs.flatMap((x) => (Number.isFinite(x) ? [-1, 1] : [NaN])));
    }
    if (
      ts.isConditionalExpression(node) &&
      ts.isCallExpression(node.condition) &&
      node.condition.expression.getText() === 'Number.isFinite' &&
      node.condition.arguments.length === 1
    ) {
      const test = corners(evaluate(node.condition.arguments[0]!));
      const yes = evaluate(node.whenTrue);
      const no = evaluate(node.whenFalse);
      if (test.every(Number.isFinite)) return yes;
      if (!test.some(Number.isFinite)) return no;
      return hull([...corners(yes), ...corners(no)]);
    }
    throw new Error('Unsupported bound expression ' + node.getText());
  }

  const range = evaluate(statement.expression);
  // All supported acceptance sets are convex in rank. A failed endpoint
  // alone need not be reachable because interval operations lose correlations.
  const proved = !range.mayNaN && accept(range.min) && accept(range.max);
  const singleton = Object.is(range.min, range.max) && !accept(range.min);
  return { range, possible: [...possible], status: proved ? 'proved' : singleton ? 'refuted' : 'inconclusive' };
}
