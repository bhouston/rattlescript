import ts from 'typescript';
import { packageName, schemaPackage, type Read, type Schema, type SchemaPackage } from './schema-parts.js';
import { effect } from './schema-plugins/effect.js';
import { zod } from './schema-plugins/zod.js';
import { fail } from './unsupported.js';

interface ParseOperation {
  call: ts.CallExpression;
  receiver: ts.Expression;
  symbol: ts.Symbol;
  method: string;
  result?: { tag: string; value: string; error: string; reason: string };
}

/** A bundled reader describes the library. Shared lowering checks types, approval and proof obligations. */
export interface SchemaProvider extends SchemaPackage {
  supported: string;
  typeNames: string[];
  queryMember?: string;
  /** A parameter's structural type only. Never read by parse or decoder calls. */
  inputRecord?(node: ts.Expression, type: ts.Type, checker: ts.TypeChecker): Schema | undefined;
  output: { member: string; call: boolean };
  read(node: ts.Expression, checker: ts.TypeChecker, inner: Read): Schema | undefined;
  parse(node: ts.Node, checker: ts.TypeChecker, awaited: boolean): ParseOperation | undefined;
  use(id: ts.Identifier, checker: ts.TypeChecker): { method: string; callee?: boolean } | undefined;
  label(name: string, method: string): string;
  validate?(parsed: ParseOperation, schema: Schema): void;
  refuse(symbol: ts.Symbol | undefined, at: ts.Node): void;
  fresh?(node: ts.Node, checker: ts.TypeChecker): boolean;
  varianceException?: boolean;
  missingPlatformNames?: string[];
}

export const providers: readonly SchemaProvider[] = [effect, zod];
export function providerOf(symbol: ts.Symbol | undefined) {
  const name = schemaPackage(symbol);
  return providers.find((provider) => provider.name === name);
}

// Each program has its own checker, even for concurrent verification of the same sources.
const selected = new WeakMap<ts.TypeChecker, readonly SchemaProvider[]>();
export function configureSchemas(checker: ts.TypeChecker, names: readonly string[] | undefined) {
  if (names === undefined) return;
  if (!Array.isArray(names) || names.some((name) => !providers.some((provider) => name === provider.name)))
    throw new Error(
      'Expected schemaPlugins to be an array of supported names: ' + providers.map((p) => p.name).join(', '),
    );
  selected.set(
    checker,
    providers.filter((p) => names.includes(p.name)),
  );
}
const enabled = (checker: ts.TypeChecker) => selected.get(checker) ?? providers;

// Recognize disabled uses so no schema obligation silently becomes an ordinary TypeScript type.
export function requireProvider(provider: SchemaProvider, checker: ts.TypeChecker, at: ts.Node) {
  if (!enabled(checker).includes(provider)) fail(at, 'The ' + provider.name + ' schema plugin is disabled');
}

export function freshSchemaObject(node: ts.Node, checker: ts.TypeChecker) {
  return enabled(checker).some((provider) => provider.fresh?.(node, checker));
}

/** Only for external declarations. The shared reader checks agreement for each value type. */
export function schemaDeclarationException(checker: ts.TypeChecker, source: ts.SourceFile, error: ts.Diagnostic) {
  const name = packageName(source.fileName);
  return enabled(checker).some((provider) => {
    if (name !== provider.name) return false;
    if (error.code === 2636 && provider.varianceException) return true;
    const message = ts.flattenDiagnosticMessageText(error.messageText, ' ');
    return provider.missingPlatformNames?.some((name) => message.startsWith("Cannot find name '" + name + "'"));
  });
}
