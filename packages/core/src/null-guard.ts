import ts from 'typescript';
import { listedValues } from './string-tokens.js';
import { jsdocNumericName } from './jsdoc-numeric.js';

export const notNumber = 'A nullable field is not a number: compare it with === null or === undefined';
/** Why code cannot use the value of a field that is neither a number nor an object of a known class. */
export const unreadable = (key: string, type: ts.TypeNode) =>
  `The value of the field ${key} cannot be used here, because its type ${type.getText()} names no class that is found. Import the class with \`import\` or \`@import\`, or only compare the field with null, set it to null or copy it to a field that can be null too`;
/** Why code cannot use a result that is neither null nor an object of a known class. */
export const unreadableResult =
  'The value of a result that can be null or undefined is known only for an object of a class that is found, as in {?Box}. Compare any other such result with null or undefined, in the contract of its method';

// A field may hold null or undefined only if its declaration says so, as in
// `@type {number|null}`, `@type {?Array<number>}` or `@type {number|undefined}`.
// `numeric` names the only other member when that member is a number. `text` tracks strings and string literal unions. A boolean field carries its own payload. Any
// other present value is opaque: it is known only to be neither null nor
// undefined.
export type NullableDomain = {
  null: boolean;
  undefined: boolean;
  numeric?: string;
  text?: true | string;
  boolean?: true;
  bigint?: true;
};

const isNull = (t: ts.TypeNode) => ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword;
const isUndefined = (t: ts.TypeNode) => t.kind === ts.SyntaxKind.UndefinedKeyword;

export function nullableDomain(type: ts.TypeNode | undefined): NullableDomain | undefined {
  if (!type) return;
  if (ts.isParenthesizedTypeNode(type)) return nullableDomain(type.type);
  const members = ts.isJSDocNullableType(type) ? [type.type] : ts.isUnionTypeNode(type) ? [...type.types] : [];
  const domain: NullableDomain = {
    null: ts.isJSDocNullableType(type) || members.some(isNull),
    undefined: members.some(isUndefined),
  };
  if (!domain.null && !domain.undefined) return;
  const rest = members.filter((t) => !isNull(t) && !isUndefined(t));
  const only = rest.length === 1 ? rest[0]! : undefined;
  const numeric =
    only && (jsdocNumericName(only) ?? (only.kind === ts.SyntaxKind.NumberKeyword ? 'number' : undefined));
  if (numeric) domain.numeric = numeric;
  if (only?.kind === ts.SyntaxKind.BigIntKeyword) domain.bigint = true;
  if (only?.kind === ts.SyntaxKind.BooleanKeyword) domain.boolean = true;
  if (only?.kind === ts.SyntaxKind.StringKeyword) domain.text = true;
  else if (only) {
    const listed = listedValues(only);
    if (listed) domain.text = listed;
  } else if (rest.length && rest.every((t) => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal))) {
    domain.text = rest
      .map((t) => listedValues(t)!)
      .toSorted()
      .join('|');
  }
  return domain;
}
