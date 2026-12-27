import ts from 'typescript';

/** The declared type of the result. A getter can declare it with `@type`. */
export const returnType = (method: ts.Node) =>
  ts.getJSDocReturnType(method) ?? (ts.isGetAccessorDeclaration(method) ? ts.getJSDocType(method) : undefined);
