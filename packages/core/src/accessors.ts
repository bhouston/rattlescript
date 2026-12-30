import ts from 'typescript';
import { isAsync, promised } from './lower-await.js';
import { commentReturnType, commentType } from './syntax.js';

/** The declared type of the result, for an `async` method the `T` in `Promise<T>`. A getter can declare it with `@type`. */
export function returnType(method: ts.Node): ts.TypeNode | undefined {
  const type = commentReturnType(method) ?? (ts.isGetAccessorDeclaration(method) ? commentType(method) : undefined);
  // `checkAsync` refuses any other type.
  return type && isAsync(method) ? (promised(type) ?? type) : type;
}
