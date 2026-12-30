// Suggests a narrower type for a plain `number`. Each suggestion must be true for every value that the code accepts, or
// say when it is.
import { children, type Expr, type Fn } from './ir.js';

const listed = (names: string[]) => (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' : '') + names.at(-1);

/** What to do about a number that has to be whole. */
export const declareInt = (names: string[]) =>
  `Declare ${listed(names)} as int if ${names.length > 1 ? 'they are' : 'it is'} always whole`;

/**
 * The parameters that make a value an integer if they are all an `int`, or none if that is not enough. `plain` has the
 * parameters without a numeric type.
 */
function sources(e: Expr, plain: ReadonlySet<string>): string[] | undefined {
  if (e.kind === 'var') return plain.has(e.name) ? [e.name] : undefined;
  if (e.kind === 'literal') return Number.isSafeInteger(e.value) ? [] : undefined;
  if (e.kind === 'convert' && e.target === 'float64') return [];
  if (e.kind === 'unary' && e.op === '-') return sources(e.operand, plain);
  const parts =
    e.kind === 'binary' && /^[-+*]$/.test(e.op)
      ? [e.left, e.right]
      : e.kind === 'conditional'
        ? [e.yes, e.else]
        : undefined;
  const found = parts?.map((part) => sources(part, plain));
  return found?.every((names) => names) ? found.flatMap((names) => names!) : undefined;
}

/** Add a hint to each conversion to an integer that a type would make unnecessary. */
export function suggestIntegers(exprs: Iterable<Expr>, plain: ReadonlySet<string>): void {
  const visit = (e: Expr): void => {
    if (e.kind === 'convert' && e.target === 'number') {
      const names = [...new Set(sources(e.operand, plain))];
      if (names.length) e.hint = declareInt(names);
    }
    children(e).forEach(visit);
  };
  for (const e of exprs) visit(e);
}

/** The type that says the same as the preconditions about a whole number, or less than they do. */
export function wholeType(name: string, requires: Expr[]): string | undefined {
  let whole = false;
  let safe = false;
  let min = -Infinity;
  let max = Infinity;
  const strip = (e: Expr): Expr => (e.kind === 'convert' ? strip(e.operand) : e);
  const constant = (e: Expr): number | undefined => {
    if (e.kind === 'unary' && e.op === '-') {
      const value = constant(strip(e.operand));
      return value === undefined ? value : -value;
    }
    return e.kind === 'literal' && typeof e.value === 'number' ? e.value : undefined;
  };
  const isName = (e: Expr | undefined) => e?.kind === 'var' && e.name === name;
  const read = (clause: Expr): void => {
    if (clause.kind === 'math' && /^is(?:Safe)?Integer$/.test(clause.method) && isName(strip(clause.args[0]!))) {
      whole = true;
      safe ||= clause.method === 'isSafeInteger';
    }
    if (clause.kind !== 'binary') return;
    const [left, right] = [strip(clause.left), strip(clause.right)];
    if (clause.op === '&&') return [left, right].forEach(read);
    const order = clause.op.match(/^([<>])(=?)$/);
    const limit = constant(isName(left) ? right : left);
    if (!order || limit === undefined || !(isName(left) || isName(right))) return;
    // The name is on the smaller side.
    if ((order[1] === '<') === isName(left)) max = Math.min(max, order[2] ? Math.floor(limit) : Math.ceil(limit) - 1);
    else min = Math.max(min, order[2] ? Math.ceil(limit) : Math.floor(limit) + 1);
  };
  requires.forEach(read);
  if (!whole) return undefined;
  const top = Number.MAX_SAFE_INTEGER;
  if (safe) [min, max] = [Math.max(min, -top), Math.min(max, top)];
  if (min === 0 && max === 255) return 'uint8';
  if (min === 0 && max === 2 ** 32 - 1) return 'uint32';
  if (min === 0 && max === top) return 'NonNegativeInteger';
  return min >= -top && max <= top ? 'int' : undefined;
}

/** For a check without an answer: a type can be easier to prove than the same fact in a precondition. */
export function suggestWhole({ params, requires, loc }: Fn): string | undefined {
  for (const { name, sort } of params) {
    const type = sort === 'float64' ? wholeType(name, requires) : undefined;
    if (type) {
      const syntax = /\.[cm]?tsx?$/i.test(loc.file)
        ? `. Use import type { ${type} } from '@verifyscript/core' and write ${name}: ${type}`
        : '';
      return `The preconditions say that ${name} is whole. Declare it as ${type}, which can be easier to prove${syntax}`;
    }
  }
  return undefined;
}
