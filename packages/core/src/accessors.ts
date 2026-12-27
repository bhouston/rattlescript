import ts from 'typescript';
import { isAsync, promised } from './lower-await.js';

/** The declared type of the result, for an `async` method the `T` in `Promise<T>`. A getter can declare it with `@type`. */
export function returnType(method: ts.Node): ts.TypeNode | undefined {
  const type =
    ts.getJSDocReturnType(method) ?? (ts.isGetAccessorDeclaration(method) ? ts.getJSDocType(method) : undefined);
  // `checkAsync` refuses any other type.
  return type && isAsync(method) ? (promised(type) ?? type) : type;
}
