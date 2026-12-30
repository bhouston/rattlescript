import { basename, dirname, join, relative, resolve } from 'node:path';
import { sourceProgram } from './class-types.js';
import { contractDocs, Inexpressible, type ContractSource } from './contract-docs.js';
import { isLemma, isNative, proofOnly } from './syntax.js';
import ts from 'typescript';
import { isEntryDeclaration } from './entry-value.js';

// Statements that both the module and its compiled text contain, in the same order.
const documented = (source: ts.SourceFile) =>
  source.statements.filter(
    (s) =>
      (ts.isFunctionDeclaration(s) ||
        ts.isInterfaceDeclaration(s) ||
        ts.isTypeAliasDeclaration(s) ||
        ts.isVariableStatement(s)) &&
      !proofOnly(s) &&
      !isEntryDeclaration(s),
  );

const comments = (node: ts.Node) => node.getChildren().filter(ts.isJSDoc);
function comment(lines: string[]) {
  if (lines.length < 2) return lines.length ? `/** ${lines[0]} */\n` : '';
  return ['/**', ...lines.map((line) => (line ? ' * ' + line : ' *')), ' */\n'].join('\n');
}

function variables(root: ts.Node): ts.VariableDeclaration[] {
  const inner: ts.VariableDeclaration[] = [];
  ts.forEachChild(root, (child) => void inner.push(...variables(child)));
  return ts.isVariableDeclaration(root) ? [root, ...inner] : inner;
}

// The lines of a JSDoc comment, with a new text for some of its tags.
function docLines(doc: ts.JSDoc, tags: Map<ts.JSDocTag, { end: number; text: string }>) {
  const { text } = doc.getSourceFile();
  let output = '';
  let cursor = doc.getStart() + 3;
  for (const [tag, edit] of tags) {
    if (tag.parent !== doc) continue;
    output += text.slice(cursor, tag.getStart()) + edit.text;
    cursor = edit.end;
  }
  const lines = (output + text.slice(cursor, doc.end - 2))
    .split(/\r?\n/)
    .map((l, i) => (i ? l.replace(/^\s*\*? ?/, '') : l.trimStart()).trimEnd());
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines.at(-1)) lines.pop();
  return lines;
}

// One comment for a function: its own text, with the types and clauses of the native signature.
function functionDoc(
  node: ts.FunctionDeclaration,
  docs: ReturnType<typeof contractDocs>,
  declarations: boolean,
  safeInteger: boolean,
) {
  const own = comments(node);
  const tags = own.flatMap((doc) => [...(doc.tags ?? [])]);
  const edits = new Map<ts.JSDocTag, { end: number; text: string }>();
  const added: string[] = [];
  // A tag without the constraint would state the contract for more types.
  const templates = new Map(
    node.typeParameters?.map(({ name, constraint }) => [
      name.text,
      `@template ${constraint ? `{${docs.typeText(constraint, safeInteger)}} ` : ''}${name.text}`,
    ]),
  );
  for (const tag of tags.filter(ts.isJSDocTemplateTag)) {
    const names = tag.typeParameters.map(({ name }) => name.text);
    const lines = names.flatMap((name) => templates.get(name) ?? []);
    if (lines.length) edits.set(tag, { end: tag.typeParameters.at(-1)!.end, text: lines.join('\n') });
    names.forEach((name) => templates.delete(name));
  }
  added.push(...templates.values());
  const params = tags.filter(ts.isJSDocParameterTag);
  const names = new Set(node.parameters.map((p) => p.name.getText()));
  // TypeScript finds the tag of a destructured parameter by its position, so then all tags are written again in order.
  const ordered = node.parameters.some((p) => !ts.isIdentifier(p.name));
  if (ordered) for (const tag of params) edits.set(tag, { end: tag.end, text: '' });
  for (const [i, p] of node.parameters.entries()) {
    const named = ts.isIdentifier(p.name);
    const at = params[i];
    const tag = named
      ? params.find((t) => t.name.getText() === p.name.getText())
      : at && !names.has(at.name.getText())
        ? at
        : undefined;
    let name = named ? p.name.getText() : (tag?.name.getText() ?? 'param' + i);
    while (!named && !tag && names.has(name)) name += '_';
    const text = `@param {${docs.typeText(p.type!, safeInteger)}} ${p.questionToken ? `[${name}]` : name}`;
    if (ordered) {
      const about = ts.getTextOfJSDocComment(tag?.comment)?.trim();
      added.push(...(about ? `${text} ${about}` : text).split(/\r?\n/));
      continue;
    }
    if (!tag) {
      added.push(text);
      continue;
    }
    const end = Math.max(tag.name.end, tag.typeExpression?.end ?? 0);
    edits.set(tag, { end: tag.isBracketed ? node.getSourceFile().text.indexOf(']', end) + 1 : end, text });
  }
  const result = `@returns {${docs.typeText(node.type!, safeInteger)}}`;
  const returns = tags.find(ts.isJSDocReturnTag);
  if (returns) edits.set(returns, { end: returns.typeExpression?.end ?? returns.tagName.end, text: result });
  else added.push(result);
  const inOrder = new Map([...edits].toSorted(([a], [b]) => a.pos - b.pos));
  const clauses = docs.clauses(node, declarations);
  // A checked function is safe to call. Without a clause its declaration would not say so.
  if (declarations && !clauses.some((c) => !c.startsWith('@decreases'))) clauses.push('@requires true');
  return comment([...own.flatMap((doc) => docLines(doc, inOrder)), ...added, ...clauses]);
}

/** Put JSDoc into the comment-free text of a compiled module. */
function document(
  text: string,
  source: ts.SourceFile,
  contracts: ContractSource,
  docs: ReturnType<typeof contractDocs>,
  declarations: boolean,
  locals: ts.VariableDeclaration[],
) {
  const printed = ts.createSourceFile('module.ts', text, ts.ScriptTarget.ES2022, true);
  const originals = documented(source);
  const inserts: { at: number; text: string }[] = [];
  documented(printed).forEach((target, i) => {
    const node = originals[i]!;
    const add = (at: ts.Node, doc: string) => doc && inserts.push({ at: at.getStart(), text: doc });
    if (ts.isFunctionDeclaration(node)) {
      const safeInteger = contracts.policy(node).defaultSort === 'number';
      add(target, functionDoc(node, docs, declarations, safeInteger));
      // JavaScript infers a type from the first value of a local, which can leave out null or undefined.
      const own = locals.filter((d) => node.pos <= d.pos && d.end <= node.end);
      variables(target).forEach((copy, k) => {
        const type = own[k]!.type && docs.typeText(own[k]!.type, safeInteger);
        const { parent } = copy;
        const alone = ts.isVariableDeclarationList(parent) && parent.declarations.length === 1;
        if (type && /\b(?:null|undefined|void)\b/.test(type))
          add(alone ? parent : copy, `/** @type {${type}} */${alone ? '\n' : ' '}`);
      });
      return;
    }
    add(target, comment(comments(node).flatMap((doc) => docLines(doc, new Map()))));
    // The fields of a record keep numeric types that the emitted type no longer names.
    const fields = (root: ts.Node) => {
      const found: ts.PropertySignature[] = [];
      (function visit(child: ts.Node) {
        if (ts.isPropertySignature(child)) found.push(child);
        ts.forEachChild(child, visit);
      })(root);
      return found;
    };
    const targets = fields(target);
    fields(node).forEach((field, k) => {
      const lines = comments(field).flatMap((doc) => docLines(doc, new Map()));
      let type = '';
      try {
        type = docs.typeText(field.type!, false);
      } catch (e) {
        // A recursive type has no text, and no numeric name to keep.
        if (!(e instanceof Inexpressible)) throw e;
      }
      if (/^[\w |()]+$/.test(type) && /\b(?:int|float32|float64)\b/.test(type)) lines.push(`@type {${type}}`);
      add(targets[k]!, comment(lines));
    });
  });
  let output = '';
  let cursor = 0;
  for (const { at, text: doc } of inserts.toSorted((a, b) => a.at - b.at)) {
    output += text.slice(cursor, at) + doc;
    cursor = at;
  }
  return output + text.slice(cursor);
}

export const markers = new Set([
  'IncreasingBigInt',
  'GrowingStep',
  'int',
  'float64',
  'float32',
  'requires',
  'ensures',
  'assert',
  'invariant',
  'decreases',
  'forall',
  'exists',
]);

/**
 * Emit a verified standalone module. The checker must own the original AST.
 * `imported` has the .vts sources whose types the declarations import from the same folder.
 */
export function emit(
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  contracts?: ContractSource,
): { javascript: string; declarations: string; imported: string[] } {
  // Collect local import symbols before visiting bodies. The normalizer appends
  // its import, and a spelling alone cannot distinguish an alias or shadow.
  const imports = new Set<ts.ImportDeclaration>();
  const bindings = new Set<ts.Symbol>();
  const types = new Map<ts.ImportDeclaration, ts.ImportSpecifier[]>();
  const imported: string[] = [];
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node)) continue;
    const names = node.importClause?.namedBindings;
    // The compiled module still calls its packages.
    if (isNative(source) && /^['"](?!@verifyscript\/core['"])[^.]/.test(node.moduleSpecifier.getText())) continue;
    if (!ts.isStringLiteral(node.moduleSpecifier) || !names || !ts.isNamedImports(names) || node.importClause?.name) {
      throw new Error('Only named contract imports can be erased');
    }
    for (const spec of names.elements) {
      const binding = checker.getSymbolAtLocation(spec.name);
      const typeOnly = node.importClause!.phaseModifier === ts.SyntaxKind.TypeKeyword || spec.isTypeOnly;
      if (
        typeOnly &&
        binding &&
        node.moduleSpecifier.text.endsWith('.vts') &&
        !checker.getAliasedSymbol(binding).declarations?.some(proofOnly)
      ) {
        types.set(node, [...(types.get(node) ?? []), spec]);
        continue;
      }
      if (
        !binding ||
        (node.moduleSpecifier.text === '@verifyscript/core'
          ? !markers.has((spec.propertyName ?? spec.name).text)
          : !checker.getAliasedSymbol(binding).declarations?.some(proofOnly))
      )
        throw new Error('Unrecognized contract import');
      bindings.add(binding);
    }
    imports.add(node);
    if (types.has(node)) imported.push(resolve(dirname(source.fileName), node.moduleSpecifier.text));
  }

  // The variables of the output, in its order.
  const kept: ts.VariableDeclaration[] = [];
  const erase: ts.TransformerFactory<ts.SourceFile> = (context) => {
    const visit: ts.Visitor = (node) => {
      if (
        ts.isTypeReferenceNode(node) &&
        ts.isIdentifier(node.typeName) &&
        ['int', 'float32', 'float64'].includes(node.typeName.text)
      ) {
        const binding = checker.getSymbolAtLocation(node.typeName);
        if (binding && bindings.has(binding)) return context.factory.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);
      }
      if ((ts.isVariableStatement(node) || ts.isFunctionDeclaration(node)) && proofOnly(node)) return undefined;
      if (isEntryDeclaration(node)) return undefined;
      if (ts.isImportDeclaration(node) && imports.has(node)) {
        const names = types.get(node);
        if (!names) return undefined;
        const { factory } = context;
        // Every output goes to one folder, under the name of its source.
        const module = `./${basename((node.moduleSpecifier as ts.StringLiteral).text, '.vts')}.js`;
        return factory.createImportDeclaration(
          undefined,
          factory.createImportClause(
            ts.SyntaxKind.TypeKeyword,
            undefined,
            factory.createNamedImports(
              names.map(({ propertyName, name }) => factory.createImportSpecifier(false, propertyName, name)),
            ),
          ),
          factory.createStringLiteral(module, true),
        );
      }
      if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
        const binding = checker.getSymbolAtLocation(node.expression.expression);
        if (binding && (bindings.has(binding) || (binding.valueDeclaration && isLemma(binding.valueDeclaration)))) {
          // An unbraced branch needs a statement even when its only effect
          // was an assertion. Keep the branch and its condition intact.
          return ts.isBlock(node.parent) ? undefined : context.factory.createBlock([]);
        }
      }
      if (ts.isVariableDeclaration(node)) kept.push(node);
      return ts.visitEachChild(node, visit, context);
    };
    return (file) => ts.visitEachChild(file, visit, context);
  };
  const transformed = ts.transform(source, [erase]);
  let text: string;
  try {
    text = ts
      .createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
      .printFile(transformed.transformed[0]);
  } finally {
    transformed.dispose();
  }

  const options: ts.TranspileOptions = {
    fileName: 'module.ts',
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleDetection: ts.ModuleDetectionKind.Force,
      newLine: ts.NewLineKind.LineFeed,
    },
    reportDiagnostics: true,
  };
  const docs = contracts && contractDocs(source, checker, contracts);
  const commented = (declarations: boolean) =>
    docs ? document(text, source, contracts, docs, declarations, kept) : text;
  const js = ts.transpileModule(commented(false), options);
  const dts = ts.transpileDeclaration(commented(true), options);
  for (const output of [js, dts]) {
    const error = output.diagnostics?.find((d) => d.category === ts.DiagnosticCategory.Error);
    if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  }
  return { javascript: js.outputText, declarations: dts.outputText, imported };
}

// Only the module itself can name an unexported declaration. A use outside the
// proof (including a named export or a shorthand property) keeps the function.
// Direct eval can also observe local bindings by spelling their names.
const eraseLocalLemmas: ts.TransformerFactory<ts.SourceFile> =
  ({ factory }) =>
  (source) => {
    if (!ts.isExternalModule(source)) return source;
    const statements = source.statements.filter((stmt) => {
      if (
        !ts.isFunctionDeclaration(stmt) ||
        !stmt.name ||
        !stmt.body ||
        !isLemma(stmt) ||
        ts.getCombinedModifierFlags(stmt) & ts.ModifierFlags.Export
      )
        return true;
      const name = stmt.name.text;
      function used(node: ts.Node): boolean {
        if (node === stmt) return false;
        if (ts.isIdentifier(node)) return node.text === name || node.text === 'eval';
        return !!ts.forEachChild(node, used);
      }
      return used(source);
    });
    return statements.length === source.statements.length ? source : factory.updateSourceFile(source, statements);
  };

/**
 * Compile .ts and .js modules as they were written, with their contracts still in comments. The names keep the
 * folders below the one that contains every module, so that relative imports between the outputs work.
 */
export function emitSources(paths: string[], options: ts.CompilerOptions, host: ts.CompilerHost) {
  let root = dirname(paths[0]!);
  while (paths.some((path) => relative(root, path).startsWith('..'))) root = dirname(root);
  const program = sourceProgram(
    paths,
    {
      ...options,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      newLine: ts.NewLineKind.LineFeed,
      rewriteRelativeImportExtensions: true,
      declaration: true,
      noEmit: false,
      // Nothing is written there. TypeScript does not compile a .js file in place.
      rootDir: root,
      outDir: join(root, 'checked'),
    },
    host,
  );
  return paths.map((path) => {
    const output = {
      source: path,
      name: relative(root, path).replaceAll('\\', '/').slice(0, -3),
      javascript: '',
      declarations: '',
    };
    const { diagnostics } = program.emit(
      program.getSourceFile(path),
      (name, text) => {
        output[name.endsWith('.d.ts') ? 'declarations' : 'javascript'] = text;
      },
      undefined,
      false,
      { before: [eraseLocalLemmas] },
    );
    return { output, diagnostics };
  });
}
