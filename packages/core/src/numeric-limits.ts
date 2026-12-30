import { clauseSyntax, type ClauseSyntax } from './clause-syntax.js';
import ts from 'typescript';

// Contract syntax only. Never look up a property on a user-supplied object.
const limits = new Map<string, string>();
for (const width of [8, 16, 32, 64]) {
  const half = 1n << BigInt(width - 1);
  const suffix = width === 64 ? 'n' : '';
  limits.set(`Int${width}.MIN_VALUE`, String(-half) + suffix);
  limits.set(`Int${width}.MAX_VALUE`, String(half - 1n) + suffix);
  limits.set(`Uint${width}.MIN_VALUE`, '0' + suffix);
  limits.set(`Uint${width}.MAX_VALUE`, String(2n * half - 1n) + suffix);
}
for (const [width, max, min] of [
  [16, 65504, 2 ** -24],
  [32, (2 - 2 ** -23) * 2 ** 127, 2 ** -149],
  [64, Number.MAX_VALUE, Number.MIN_VALUE],
] as const) {
  limits.set(`Float${width}.MAX_VALUE`, String(max));
  limits.set(`Float${width}.MIN_VALUE`, String(min));
}

const mathConstants = ['E', 'LN10', 'LN2', 'LOG10E', 'LOG2E', 'PI', 'SQRT1_2', 'SQRT2'] as const;
/** The value of a constant such as `Math.LN2`. ECMAScript fixes each one as the binary64 value nearest to the real number. */
export function mathConstant(node: ts.Node): number | undefined {
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
  const key = ts.isIdentifier(node.expression) && node.expression.text === 'Math' && node.name.text;
  const name = mathConstants.find((constant) => constant === key);
  return name && Math[name];
}

const rangeLimits = new Map(limits);
rangeLimits.set('Number.MAX_SAFE_INTEGER', String(Number.MAX_SAFE_INTEGER));
rangeLimits.set('Number.MIN_SAFE_INTEGER', String(Number.MIN_SAFE_INTEGER));

export function rangePair(text: string) {
  const parts = text
    .trim()
    .split(/\s+/)
    .map((part) => rangeLimits.get(part) ?? part);
  if (parts.length !== 2 || !parts.every((part) => /^-?\d+$/.test(part))) return;
  return { min: Number(parts[0]), max: Number(parts[1]) };
}

// Replace only complete property reads. Group negative values so subtraction
// cannot become a decrement. Leave malformed expressions to the caller.
export function limitEdits(input: string | ClauseSyntax, base: number) {
  const edits: { start: number; end: number; text: string }[] = [];
  if (!(typeof input === 'string' ? input : input.text).includes('_VALUE')) return edits;
  const { source: file, diagnostics } = typeof input === 'string' ? clauseSyntax(input) : input;
  if (diagnostics.length) return edits;
  function visit(node: ts.Node) {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && !node.questionDotToken) {
      const value = limits.get(node.expression.text + '.' + node.name.text);
      if (value !== undefined) {
        edits.push({
          start: base + node.getStart() - 1,
          end: base + node.end - 1,
          text: value.startsWith('-') ? '(' + value + ')' : value,
        });
        return;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return edits;
}

export function expandLimits(text: string, offsets?: number[]): string {
  let output = '',
    cursor = 0;
  for (const edit of limitEdits(text, 0)) {
    if (offsets) {
      for (let i = cursor; i < edit.start; i++) offsets.push(i);
      for (let i = 0; i < edit.text.length; i++) offsets.push(edit.start);
    }
    output += text.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  if (offsets && cursor) for (let i = cursor; i < text.length; i++) offsets.push(i);
  return output + text.slice(cursor);
}
