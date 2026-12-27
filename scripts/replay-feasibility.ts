import { deepStrictEqual, ok } from 'node:assert/strict';
import ts from 'typescript';

// Hand-authored examples of legal calls, serialized losslessly in the report.
// Deliberately independent of solver models, the IR and certificate arithmetic.
export type Witness = Record<string, string>;
export const witnesses: Record<string, Witness> = {
  matchesEncodingRange: { min: '0', max: '255', half: '128' },
  fitsCoefficient: { value: '0n', limit: '1n' },
  fitsConjunction: { left: '0', right: '0' },
  pivotMagnitude: { pivot: '1n' },
  fitsWindow: { start: '0', count: '1', limit: '1' },
  withinDomain: { min: '0', max: '1', lower: '0', upper: '1' },
  validEncodingWidth: { width: '1' },
};

function literal(text: string) {
  ok(/^-?(?:0|[1-9]\d*)n?$/.test(text), 'Expected decimal integer: ' + text);
  if (text.endsWith('n')) return BigInt(text.slice(0, -1));
  const value = Number(text);
  ok(Number.isSafeInteger(value), 'Unsafe number: ' + text);
  return value;
}

// Only comparisons joined by && and ||. Parse every arm, including those
// that JavaScript would short circuit. No dynamic evaluation of source text.
export function replayFeasibility(fn: ts.FunctionDeclaration, witness: Record<string, unknown>) {
  const bindings = new Map<string, number | bigint>();
  for (const param of fn.parameters) {
    ok(ts.isIdentifier(param.name) && !param.initializer && !param.dotDotDotToken && !param.questionToken);
    const name = param.name.text;
    ok(!bindings.has(name) && Object.hasOwn(witness, name), 'Missing or duplicate parameter: ' + name);
    const raw = witness[name];
    ok(typeof raw === 'string');
    const value = literal(raw);
    const type = ts.getJSDocType(param)?.getText();
    ok(type === typeof value, 'Wrong sort for ' + name);
    bindings.set(name, value);
  }
  deepStrictEqual(Object.keys(witness).toSorted(), [...bindings.keys()].toSorted());
  const requires = ts.getJSDocTags(fn).filter((tag) => tag.tagName.text === 'requires');
  ok(requires.length, 'Expected a precondition');
  for (const tag of requires) {
    const text = tag.comment;
    ok(typeof text === 'string');
    const alternatives = text.split('||').map((group) => {
      const terms = group.split('&&').map((term) => {
        const match = /^\s*(\w+)\s*(===|!==|<=|>=|<|>)\s*(-?\w+)\s*$/.exec(term);
        ok(match, 'Unsupported feasibility expression: ' + term);
        const [, name, op, rhs] = match;
        const left = bindings.get(name);
        ok(left !== undefined, 'Unknown parameter: ' + name);
        const right = bindings.get(rhs) ?? literal(rhs);
        ok(typeof left === typeof right, 'Mixed comparison sorts');
        switch (op) {
          case '===':
            return left === right;
          case '!==':
            return left !== right;
          case '<=':
            return left <= right;
          case '>=':
            return left >= right;
          case '<':
            return left < right;
          case '>':
            return left > right;
          default:
            throw Error('Unsupported comparison');
        }
      });
      return terms.every(Boolean);
    });
    ok(alternatives.some(Boolean), 'Witness violates ' + text);
  }
}
