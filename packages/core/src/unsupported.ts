import ts from 'typescript';
import type { Location, ProofDiagnostic } from '@verifyscript/ir';

// Files that hold the text of another one with contracts inserted. Their locations are those of the original.
const inserted = new WeakMap<ts.SourceFile, (offset: number) => Location>();
export function locate(source: ts.SourceFile, original: (offset: number) => Location) {
  inserted.set(source, original);
}

export function location(node: ts.Node): Location {
  const source = node.getSourceFile();
  const original = inserted.get(source);
  if (original) return original(node.getStart());
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart());
  return { file: source.fileName, line: line + 1, column: character + 1 };
}

/** Frontend context used only while diagnosing an unchecked declaration. */
export interface FrontendDiagnostic extends ProofDiagnostic {
  subject?: string;
  unannotatedClass?: true;
  unresolvedClass?: string;
}

export class UnresolvedClass extends Error {
  constructor(
    readonly reference: string,
    message: string,
  ) {
    super(message);
  }
}

export class Unsupported extends Error {
  constructor(
    readonly node: ts.Node,
    message: string,
    readonly reason?: 'unannotated-class',
  ) {
    super(message);
  }
}

export const dateHint = 'Date is unsupported here. Use a timestamp number, such as date.getTime()';

export const literalResult =
  'Declare the new object with required readonly scalar fields in the return type, as in { readonly x: number }';
export const argumentsUnsupported = 'arguments is unsupported in checked code. Give each value a named parameter';
export const holesUnsupported = 'Arrays with holes are unsupported. Write a value for every element';
export const enumUnsupported = (name: string) =>
  `${name} is an enum, which is unsupported in checked code. Declare a constant for each value, or a union of the values as a type`;
export const namespaceUnsupported = (name: string) =>
  `${name} is a namespace, which is unsupported in checked code. Declare its members at the top level of a file`;
/** The message for `eval`, `Function` and `with`, which can give any name another value. */
export const replacesNames = (node: ts.Identifier | ts.WithStatement) =>
  ts.isIdentifier(node)
    ? `${node.text} is unsupported, because it runs text that is not checked and may replace any name. Write the code as a function`
    : 'with is unsupported, because any name in it may be a field of the object. Write the object before each field, as in p.x';

export const jsxUnsupported =
  'JSX is unsupported in a function with a contract. Move the calculation to its own function';

/** The first JSX expression in a function or class. */
export function findJsx(node: ts.Node): ts.Node | undefined {
  return ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)
    ? node
    : ts.forEachChild(node, findJsx);
}

export function fail(node: ts.Node, message: string): never {
  throw new Unsupported(node, message);
}
