import * as modules from 'node:module';
import ts from 'typescript';
import type { Diagnostic } from '@verifyscript/ir';

/** Strip only syntax the Node runtime erases. Keep the original path and UTF-16 offsets. */
export function isolatedTypeScript(file: string, text: string): string | Diagnostic {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const problem = (at: number, message: string): Diagnostic => {
    const { line, character } = source.getLineAndCharacterOfPosition(at);
    return { file, line: line + 1, column: character + 1, message: message + '. Check without --isolated' };
  };
  const issue = (source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.at(0);
  if (issue) return problem(issue.start ?? 0, ts.flattenDiagnosticMessageText(issue.messageText, '\n'));
  if (typeof modules.stripTypeScriptTypes !== 'function')
    return problem(0, 'Isolated TypeScript requires Node.js with stripTypeScriptTypes (22.13 or later)');
  let stripped: string;
  try {
    stripped = modules.stripTypeScriptTypes(text);
  } catch (error) {
    // Node includes the offending line and a caret in the syntax error, but no structured offset.
    const marker = error instanceof Error && /^:(\d+)\r?\n(?:[^\n]*\n)?[^\n]*\n([ \t]*)\^/.exec(error.stack ?? '');
    const start = marker && source.getLineStarts()[Number(marker[1]) - 1];
    const at = typeof start === 'number' && marker ? Math.min(text.length, start + marker[2]!.length) : 0;
    return problem(at, error instanceof Error ? error.message : 'Cannot strip TypeScript syntax');
  }
  // An erased signature or type must never donate a precondition to the next function.
  function unsupported(node: ts.Node): Diagnostic | undefined {
    if (ts.isDecorator(node)) return problem(node.getStart(), 'Decorators are unsupported in isolated TypeScript');
    if (
      (ts.isStatement(node) || ts.isClassElement(node)) &&
      ts.getJSDocTags(node).some((tag) => !ts.isJSDocParameterTag(tag) || tag.typeExpression) &&
      !/[^;\s]/.test(stripped.slice(node.getStart(), node.end))
    )
      return problem(node.getStart(), 'A contract on an erased TypeScript declaration has no runtime implementation');
    return ts.forEachChild(node, unsupported);
  }
  if (
    stripped.length !== text.length ||
    source.getLineStarts().some((start) => start > 0 && stripped[start - 1] !== text[start - 1])
  )
    return problem(0, 'Type stripping changed source locations');
  return unsupported(source) ?? stripped;
}
