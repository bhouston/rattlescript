import { basename, dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { arrayType, changedCollection } from './declared-sorts.js';
import type { TrustedDeclaration } from '@verifyscript/ir';
import { confusedLimit } from './contract-expression.js';
import { typescriptFile } from './extensions.js';
// oxlint-disable-next-line import/no-cycle -- the verifier stages call each other; breaking the cycle needs a redesign
import { annotate, contractImports } from './jsdoc.js';
import { declaredNames } from './entry-value.js';
import { ambientModule as ambient, packFile, platformFile, platformModule } from './library.js';
import type { ImportUse } from './module-scope.js';
import { ownCall, ownLimit } from './module-writes.js';
// oxlint-disable-next-line import/no-cycle -- the verifier stages call each other; breaking the cycle needs a redesign
import { withoutAliases } from './project.js';
import { contractErrors } from './untrusted.js';

// Contracts of external libraries. TypeScript resolves the package and its
// declaration files. This module gives each declared function a body made of
// contract calls, so that lowering reads it like a function of the project.

/** Fields a package guard promises on success. Existing fields keep exactly
 * the same declarations by type and all fields are readonly scalar data.
 */
export function packageGuard(node: ts.FunctionDeclaration, checker: ts.TypeChecker) {
  if (node.parameters.length !== 1) return;
  const param = node.parameters[0]!;
  const guard = node.type;
  if (
    !guard ||
    !ts.isTypePredicateNode(guard) ||
    guard.assertsModifier ||
    !guard.type ||
    !ts.isIdentifier(param.name) ||
    !ts.isIdentifier(guard.parameterName) ||
    guard.parameterName.text !== param.name.text ||
    param.questionToken ||
    param.dotDotDotToken
  )
    return;
  const given = checker.getTypeAtLocation(param);
  const wanted = checker.getTypeFromTypeNode(guard.type);
  if (
    ![given, wanted].every(
      (t) =>
        t.isClassOrInterface() &&
        !t.getStringIndexType() &&
        !t.getNumberIndexType() &&
        !t.getCallSignatures().length &&
        !t.isClass(),
    )
  )
    return;
  const fields = new Map<string, string>();
  for (const field of wanted.getProperties()) {
    const declarations = field.declarations;
    const one = declarations?.[0];
    if (
      !one ||
      declarations!.length !== 1 ||
      !ts.isPropertySignature(one) ||
      !one.type ||
      !ts.isIdentifier(one.name) ||
      one.questionToken ||
      !one.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)
    )
      return;
    const original = given.getProperty(field.name);
    if (original) {
      if (checker.getTypeOfSymbol(original) !== checker.getTypeOfSymbol(field)) return;
      continue;
    }
    const kind = one.type.getText();
    if (!['string', 'number', 'bigint', 'boolean'].includes(kind) || field.name in Object.prototype) return;
    fields.set(field.name, kind);
  }
  if (!fields.size || !given.getProperties().length) return;
  return { given, fields, name: param.name.text };
}

interface LibraryFunction {
  /** The declaration as the library wrote it. */
  original: ts.FunctionDeclaration;
  contract: boolean;
  problem?: string;
}
const library = new WeakMap<ts.Node, LibraryFunction>();

const numericWord = /\b(?:int|float32|float64|uint8|uint32|NonNegativeInteger|FiniteNumber|NormalizedFloat)\b/g;
const numeric = (text: string) => text.search(numericWord) >= 0;
const contractWord = /@\w*(?:req|ens|decr|inv)/i;

interface Edit {
  start: number;
  end: number;
  text: string;
}

// Every function that a module of this file can export, including through a namespace.
function functions(source: ts.SourceFile) {
  const found: ts.FunctionDeclaration[] = [];
  function visit(statements: readonly ts.Statement[]) {
    for (const node of statements) {
      if (ts.isFunctionDeclaration(node)) found.push(node);
      if (ts.isModuleDeclaration(node) && node.body && ts.isModuleBlock(node.body)) visit(node.body.statements);
    }
  }
  visit(ts.isExternalModule(source) ? source.statements : source.statements.filter(ambient));
  return found;
}

// JSDoc types in the comments around a node. TypeScript attaches
// only a comment that starts on its own line, and the others must not be lost.
function tagTypes(node: ts.Node, tags: string): string[] {
  const { text } = node.getSourceFile();
  const after = (ts.getTrailingCommentRanges(text, node.end) ?? []).map((c) => text.slice(c.pos, c.end));
  const around = [text.slice(node.pos, node.getStart()), ...after].join('');
  return [...around.matchAll(new RegExp(`@(?:${tags})\\s*\\{([^}]*)`, 'g'))].map((m) => m[1]!.trim());
}

// A type with a name in it can stand for a numeric type.
const named = (text: string) =>
  /[\w$]/.test(text.replaceAll(/\b(?:number|bigint|boolean|string|null|undefined)\b/g, ''));

const oneLine = (text: string) => text.replace(/\s*\r?\n[\s*]*/g, ' ');

// A tag with a type in braces, up to the last brace, or a `@type` with the rest of its line.
const typeTag = /@(?:(type)\b[\s*]*|\w+[ \t]*)(?=\{((?:(?!\*\/|@)[^])*)\}|(.*))/g;
const unusedTag = (text: string) =>
  `The type {${oneLine(text).trim()}} in a comment has no effect. Write the type of a parameter in a @param tag, ` +
  'and the type of a field in a @type tag with braces on the line before the field';

// The type in the first tag that states a range without effect, in the comments of a declaration of a package or of
// a type that it uses. This reads all the text, because TypeScript drops most of these comments.
function unusedType(node: ts.FunctionDeclaration, checker: ts.TypeChecker): string | undefined {
  const seen = new Set<ts.Node>();
  const queue: ts.Node[] = [node];
  for (const at of queue) {
    if (seen.has(at)) continue;
    seen.add(at);
    const { text } = at.getSourceFile();
    const applied = new Set<number>();
    const visit = (child: ts.Node) => {
      const tag = ts.isPropertySignature(child) && ts.getJSDocTypeTag(child);
      if (tag && tag.typeExpression.type.getText() === child.type?.getText()) applied.add(tag.getStart());
      if (ts.isIdentifier(child)) {
        let symbol = checker.getSymbolAtLocation(child);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        for (const found of symbol?.declarations ?? []) {
          const file = found.getSourceFile();
          const statement = ts.findAncestor(found, ts.isStatement);
          if (statement && !ts.isModuleDeclaration(statement) && !platformFile(file) && !seen.has(statement))
            if (owner(file.fileName).name !== '@verifyscript/core') queue.push(statement);
        }
      }
      ts.forEachChild(child, visit);
    };
    const signature = ts.isFunctionDeclaration(at) ? at : undefined;
    for (const part of signature ? [...signature.parameters, signature.type] : [at]) if (part) visit(part);
    const end = signature?.body?.getStart() ?? at.end;
    const after = ts.getTrailingCommentRanges(text, at.end)?.at(-1)?.end ?? end;
    for (const [from, to] of [
      [at.pos, end],
      [at.end, after],
    ] as const)
      for (const m of text.slice(from, to).matchAll(typeTag)) {
        const start = from + m.index;
        // The @param and @returns tags before a function have an effect.
        if (applied.has(start) || (signature && !m[1] && start < signature.parameters.pos)) continue;
        const type = m[2] ?? (m[1] ? m[3]!.split('*/')[0]! : '');
        if (numeric(type) || (m[1] && named(type))) return type;
      }
  }
  return;
}

// A type in JSDoc can say more than the declared type, as in `@param {int} x`
// on a number. TypeScript ignores it, so check that the two agree.
function documentedTypes(node: ts.FunctionDeclaration, edits: Edit[]): string {
  const seen = new Set<ts.Node>();
  let checks = '';
  const tags = node.getChildren().flatMap((child) => (ts.isJSDoc(child) ? [...(child.tags ?? [])] : []));
  const names = 'param|arg|argument|returns?';
  if (
    tagTypes(node, names).filter(numeric).length !==
    tags.filter((tag) => RegExp(`^@(?:${names})\\s*\\{`).test(tag.getText()) && numeric(tag.getText().split('}')[0]!))
      .length
  )
    throw new Error('Write numeric types in the JSDoc comment on the lines before the function');
  for (const tag of tags) {
    if ((!ts.isJSDocParameterTag(tag) && !ts.isJSDocReturnTag(tag)) || !tag.typeExpression) continue;
    const { typeExpression } = tag;
    if (ts.isJSDocTypeLiteral(typeExpression.type)) throw new Error('Nested @param tags are unsupported');
    const text = oneLine(typeExpression.getText().slice(1, -1).trim());
    const target = ts.isJSDocParameterTag(tag)
      ? // A destructured parameter has no name, so its tag is the one at its position.
        node.parameters.find((p, i) =>
          ts.isIdentifier(p.name) ? p.name.text === tag.name.getText() : tag === tags.filter(ts.isJSDocParameterTag)[i],
        )
      : node;
    const parsed = ts.createSourceFile('type.ts', 'type T = ' + text, ts.ScriptTarget.ES2022);
    if ((parsed as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length)
      throw new Error('Expected a TypeScript type in @' + tag.tagName.text + ' {' + text + '}');
    if (!target?.type || seen.has(target)) {
      // Such a tag also moves the position of those for the patterns.
      if (numeric(tag.getText()) || node.parameters.some((p) => ts.isObjectBindingPattern(p.name)))
        throw new Error('Cannot match @' + tag.tagName.text + ' {' + text + '} to a type');
      continue;
    }
    seen.add(target);
    const declared = target.type.getText();
    checks += `((value: ${oneLine(declared)}): ${text} => value);((value: ${text}): ${oneLine(declared)} => value);`;
    if (text === oneLine(declared)) continue;
    if (numeric(declared)) {
      if (numeric(text)) throw new Error('The types {' + text + '} and ' + oneLine(declared) + ' differ');
    } else if (numeric(text) || named(text)) {
      const inner = /@type\b[\s*]*\{?([^}]*)/.exec(declared);
      if (inner) throw new Error(unusedTag(inner[1]!));
      edits.push({ start: target.type.getStart(), end: target.type.end, text });
    }
  }
  return checks;
}

function contractBody(node: ts.FunctionDeclaration, edits: Edit[]): string | undefined {
  const { text } = node.getSourceFile();
  // A comment after the declaration on its line belongs to it as well. One on
  // the line before does not, and the semicolon keeps it apart.
  const end = ts.getTrailingCommentRanges(text, node.end)?.at(-1)?.end ?? node.end;
  const at = text[node.end - 1] === ';' ? node.end - 1 : node.end;
  const head = (node.pos ? ';' : '') + text.slice(node.pos, at) + '{';
  const chunk = head + '}' + text.slice(node.end, end);
  if (!contractWord.test(chunk)) return;
  // Preserve declaration-file semantics for promise results despite the temporary body.
  const parsed = annotate('library.d.ts', chunk);
  if (!parsed) return;
  if ('message' in parsed) throw new Error(parsed.message);
  const added = parsed.text.lastIndexOf('\nimport { ') - chunk.length;
  const calls = parsed.text.slice(head.length, head.length + added);
  const checks = documentedTypes(node, edits);
  edits.push({ start: at, end: node.end, text: '{' + calls + checks + 'throw 0;}' });
  return calls;
}

const declares = (statements: readonly ts.Statement[], name: string): boolean =>
  statements.some(
    (node) =>
      declaredNames(node).has(name) ||
      (ts.isModuleDeclaration(node) &&
        !!node.body &&
        ts.isModuleBlock(node.body) &&
        declares(node.body.statements, name)),
  );

/** Turn the contract tags of a declaration file into the calls that lowering reads. */
export function annotateDeclarations(source: ts.SourceFile, options: ts.ScriptTarget | ts.CreateSourceFileOptions) {
  // A library cannot switch off the checks of its contracts.
  const text = source.text.replace(/@ts-(?=ignore|nocheck|expect-error)/g, '@ts_');
  if (!numeric(text) && !contractWord.test(text) && text === source.text) return source;
  const original = ts.createSourceFile(source.fileName, text, options, true);
  const edits: Edit[] = [];
  const found: LibraryFunction[] = [];
  const limit = ownLimit(original);
  const ownImplies = declares(original.statements, 'implies');
  for (const node of functions(original)) {
    const entry: LibraryFunction = { original: node, contract: false };
    found.push(entry);
    const own: Edit[] = [];
    try {
      const calls = contractBody(node, own);
      if (calls && limit) throw new Error(confusedLimit(limit.text));
      // `implies` is replaced by name before the checker could resolve it.
      if (calls && ownImplies && /\bimplies\s*\(/.test(node.getFullText())) throw new Error(ownCall('implies'));
      entry.contract = !!calls && /\b__verifyscript_js_(?:requires|ensures)\(/.test(calls);
      edits.push(...own);
    } catch (e) {
      entry.problem = (e as Error).message;
    }
  }
  // `/** @type {int} */ readonly count: number` in a record.
  (function fields(node: ts.Node) {
    const field = ts.isPropertySignature(node) && node.type?.getText();
    const written = field ? tagTypes(node, 'type').filter((text) => text !== field && named(text)).length : 0;
    if (written) {
      const { type } = node as ts.PropertySignature & { type: ts.TypeNode };
      const name = written === 1 ? (ts.getJSDocTypeTag(node)?.typeExpression.type.getText() ?? '') : '';
      // The names of the numeric types are the only difference, as in `number | null` with `@type {int | null}`.
      const same = oneLine(name).replaceAll(numericWord, 'number') === oneLine(type.getText());
      if (type.getText() !== name && !edits.some((e) => e.start <= type.pos && type.end <= e.end))
        // No record can have a field of type never, so a mismatch is reported where the record is used.
        edits.push({ start: type.getStart(), end: type.end, text: same ? name : 'never' });
    }
    ts.forEachChild(node, fields);
  })(original);
  // The end of a module is the only place for its import that moves no line.
  const add = (end: number, statements: ts.NodeArray<ts.Statement>[]) => {
    const names = new Set(statements.flatMap((list) => list.flatMap((s) => [...declaredNames(s)])));
    const types = [...new Set(text.match(numericWord))].filter((name) => !names.has(name));
    const imports = [...types.map((name) => 'type ' + name), contractImports((name) => names.has(name))].join(', ');
    const last = statements[0]!.at(-1);
    const separate = last && ts.isTypeAliasDeclaration(last) && text[last.end - 1] !== ';';
    const line = end === original.end ? '\n' : separate ? '; ' : ' ';
    edits.push({ start: end, end, text: `${line}import { ${imports} } from '@verifyscript/core';` });
  };
  if (ts.isExternalModule(original)) add(original.end, [original.statements]);
  for (const node of original.statements)
    if (ambient(node)) add(node.body.end - 1, [node.body.statements, original.statements]);
  let output = '';
  let cursor = 0;
  for (const edit of edits.toSorted((a, b) => a.start - b.start)) {
    output += text.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  const result = ts.createSourceFile(source.fileName, output + text.slice(cursor), options, true);
  functions(result).forEach((node, i) => library.set(node, found[i]!));
  return result;
}

/** A use of an import whose declaration is not in a checked file. */
export type LibraryUse = ImportUse & { module: ts.StringLiteral };

/** A function of a package that a checked function calls. */
export interface LibraryImport {
  use: LibraryUse;
  declaration: ts.FunctionDeclaration;
  trusted: TrustedDeclaration;
}

interface Owner {
  dir: string;
  name?: string;
  version?: string;
}

// The package that a file belongs to. A package.json without a name only sets
// options for its folder, as in dist/esm.
function owner(file: string): Owner {
  for (let dir = dirname(ts.sys.realpath!(file)); ; dir = dirname(dir)) {
    let manifest: Partial<Owner> = {};
    try {
      manifest = JSON.parse(ts.sys.readFile(join(dir, 'package.json')) ?? '{}');
    } catch {
      // An unreadable manifest names no package.
    }
    const { name, version } = manifest;
    if (name || dirname(dir) === dir || basename(dirname(dir)) === 'node_modules') return { dir, name, version };
  }
}

const place = (node: ts.Node) => {
  const source = node.getSourceFile();
  const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  return relative(process.cwd(), source.fileName) + ':' + line;
};

/** Say which import a problem in a library declaration concerns, and where that declaration is. */
export function importProblem({ module, name }: LibraryUse, reason: string, at?: ts.Node) {
  return `Cannot use ${name} from '${module.text}': ${reason}` + (at ? ` (${place(at)})` : '');
}

const noContract = (module: string) =>
  'it has no contract. Its types do not say whether it can run forever or change something. ' +
  `Add @requires or @ensures to its declaration, or describe it in a .d.ts file with declare module '${module}'`;

// `net.createConnection(port, host)` returns before the socket connects, and tells the rest to its listeners.
const events =
  'its result reports what happens later through events, which no contract can describe. ' +
  'Call it in an async function that returns the outcome, and mark that function with @trusted';

// Whether the author of a declaration tried to state a contract.
const documented = (node: ts.Node) => !!library.get(node)?.contract || !!library.get(node)?.problem;

export type LibraryImports = ReturnType<typeof libraryImports>;

/**
 * Decide which imported declarations are trusted. `files` are all the files that this run checks. `approved`
 * limits trust to these packages and declaration files.
 */
export function libraryImports(
  program: ts.Program,
  options: ts.CompilerOptions,
  host: ts.CompilerHost,
  files: string[],
  approved?: ReadonlySet<string>,
  /** The files that only type imports reach. */
  types: ts.SourceFile[] = [],
  /** Whether an import of names that all have `type` still loads the module, as `verbatimModuleSyntax` says. */
  verbatim = false,
) {
  const checked = new Set(files.map((file) => ts.sys.realpath!(file)));
  const owners = files.map((file) => owner(file.replace(/\.vts\.ts$/, '.vts')));
  const own = (file: string) => owners.some(({ dir }) => dir === owner(file).dir);

  /** Why a function without a contract cannot be used, and what to do about it. */
  const missing = (node: ts.FunctionDeclaration, module: string) => {
    const checker = program.getTypeChecker();
    const result = checker.getSignatureFromDeclaration(node)?.getReturnType();
    return result && checker.getPropertyOfType(result, 'once') ? events : noContract(module);
  };

  /** A representative declaration behind an import, if it lies outside the checked code. Throws otherwise. */
  function declaration(use: LibraryUse, type = false): ts.Declaration {
    const literal = use.module;
    const module = literal.text;
    const from = literal.getSourceFile();
    const reject = (reason: string, at?: ts.Node): never => {
      throw new Error(importProblem(use, reason, at));
    };
    const relativePath = '. Import it by its relative path, so that it is checked';
    const parts = use.symbol?.declarations ?? [];
    // In a type position the value of a variable contributes no fields to its namesake.
    const declared = type ? parts.filter((d) => !ts.isVariableDeclaration(d)) : parts;
    const [local] = declared;
    // A workspace package can re-export its own source through a declaration file.
    if (
      type &&
      local &&
      declared.length === 1 &&
      (ts.isInterfaceDeclaration(local) || ts.isTypeAliasDeclaration(local)) &&
      checked.has(ts.sys.realpath!(local.getSourceFile().fileName))
    )
      return local;
    if (module.startsWith('#') || owners.some(({ name }) => name && (module + '/').startsWith(name + '/')))
      reject('this is the package being checked' + relativePath);
    const cls = declared.find(ts.isClassDeclaration);
    // A namespace with the name of a class adds nothing to its objects.
    const [found, ...others] = cls
      ? [cls, ...declared.filter((d) => d !== cls && !(ts.isModuleDeclaration(d) && d.parent === cls.parent))]
      : declared;
    if (!found || (ts.isModuleDeclaration(found) && !found.body)) return reject('it has no type declaration');
    const source = found.getSourceFile();
    if (!source.isDeclarationFile)
      reject('it resolves to source code, not to a declaration file' + relativePath, found);
    // A separate contract describes the supported calls, without merging an overload into Node's declarations.
    const modeled =
      others.length &&
      ts.isFunctionDeclaration(found) &&
      others.every((d) => d.parent === found.parent && (ts.isFunctionDeclaration(d) || ts.isModuleDeclaration(d))) &&
      packed(found);
    if (
      !modeled &&
      others.length &&
      ts.isFunctionDeclaration(found) &&
      [found, ...others].every((d) => ts.isFunctionDeclaration(d) && !documented(d))
    )
      reject(missing(found, module), found);
    // TypeScript supplies the merged fields. Keep a single provenance check only
    // when every part belongs to the very same declaration scope.
    const merged =
      ts.isInterfaceDeclaration(found) &&
      others.every((d) => ts.isInterfaceDeclaration(d) && d.parent === found.parent);
    if (others.length && !merged && !modeled)
      reject('it has several declarations. Only interface declarations in the same scope can be combined', found);
    const [resolved] = host.resolveModuleNameLiterals!([literal], from.fileName, undefined, options, from, undefined);
    const target = resolved?.resolvedModule?.resolvedFileName;
    if (ts.findAncestor(found, ambient)) {
      if (ts.isExternalModule(source)) reject('a module augmentation cannot add a contract', found);
      // TypeScript prefers this declaration to the module itself, which may be checked code.
      if (target && (own(target) || typescriptFile.test(target)))
        reject(`it hides the source code in ${relative(process.cwd(), target)}` + relativePath, found);
    } else {
      const direct = withoutAliases(literal, from, options, host);
      if (target !== direct)
        reject(
          direct
            ? `the import is ambiguous. Without paths and baseUrl, it is ${relative(process.cwd(), direct)}`
            : `paths and baseUrl cannot name a declaration file. Describe a library with declare module '${module}'`,
          found,
        );
      if (own(source.fileName)) reject('its declaration belongs to a package being checked' + relativePath, found);
    }
    return found;
  }

  /** A bundled contract or an explicit project declaration for a function of @types/node. */
  function packed(node: ts.Declaration): ts.Declaration | undefined {
    const module = ts.findAncestor(node, ambient);
    if (!module || !ts.isFunctionDeclaration(node) || !node.name || !platformFile(node.getSourceFile())) return;
    const name = `"${platformModule(module.name.text)}"`;
    const found = program
      .getTypeChecker()
      .getAmbientModules()
      .find((other) => other.name === name);
    const declarations = found?.exports?.get(node.name.escapedText)?.declarations;
    const bundled = declarations?.find((d) => packFile(d.getSourceFile()));
    if (bundled) return bundled;
    if (declarations?.length !== 1) return;
    const contract = declarations[0]!;
    const source = contract.getSourceFile();
    if (
      !source.isDeclarationFile ||
      ts.isExternalModule(source) ||
      !program.getRootFileNames().includes(source.fileName) ||
      !own(source.fileName) ||
      !ts.isFunctionDeclaration(contract) ||
      !documented(contract)
    )
      return;
    return contract;
  }

  /** A function with a readable contract. */
  function contract(use: LibraryUse): LibraryImport {
    const found = declaration(use);
    const node = packed(found) ?? found;
    const reject = (reason: string): never => {
      throw new Error(importProblem(use, reason, node));
    };
    if (ts.isVariableDeclaration(node))
      return reject(
        'it is a constant or variable, whose value is not in its declaration, and only function declarations are supported. Pass the value as a parameter, or declare a constant in your own code',
      );
    if (!ts.isFunctionDeclaration(node)) return reject('only function declarations are supported');
    if (node.typeParameters)
      reject(
        'generic functions are unsupported. Declare it with the types of your calls in place of its type parameters',
      );
    if (node.type && ts.isTypePredicateNode(node.type) && !packageGuard(node, program.getTypeChecker()))
      reject('type predicates are unsupported');
    const source = node.getSourceFile();
    const module = use.module.text;
    const { name, version } = owner(source.fileName);
    const inPackage = !ts.findAncestor(node, ambient) && !!name;
    const from = inPackage ? name : module;
    if (approved && !approved.has(from) && !approved.has(resolve(source.fileName)))
      reject(`the contracts of ${from} are not approved`);
    const { original, contract: known, problem } = library.get(node) ?? { original: node, contract: false };
    if (problem) reject(problem);
    if (!known) reject(missing(node, module));
    for (const p of node.parameters) {
      if (arrayType(p.type, program.getTypeChecker())?.readonly === false)
        reject(`it can change the array ${p.name.getText()}. Only readonly array parameters are supported`);
      const changed = changedCollection(p, program.getTypeChecker());
      if (changed) reject(`it can change the ${changed} ${p.name.getText()}. Declare it as Readonly${changed}`);
    }
    const unused = unusedType(node, program.getTypeChecker());
    if (unused) reject(unusedTag(unused));
    const issue =
      program.getSyntacticDiagnostics(source)[0] ??
      program
        .getSemanticDiagnostics(source)
        // The body that holds the contract is not ambient. A pattern can be optional without one, and a call gives a
        // value to every parameter and field that can be undefined.
        .find((d) => !contractErrors.includes(d.code) && node.getStart() <= d.start! && d.start! < node.end);
    if (issue) reject(`TS${issue.code} ${ts.flattenDiagnosticMessageText(issue.messageText, '\n')}`);
    const { line, character } = original.getSourceFile().getLineAndCharacterOfPosition(original.getStart());
    return {
      use,
      declaration: node,
      trusted: {
        name: module + '.' + use.name,
        package: inPackage && version ? name + '@' + version : from,
        file: source.fileName,
        line: line + 1,
        column: character + 1,
        declaration: original.getFullText().trim(),
      },
    };
  }
  /** Why a type of a file that is not checked cannot be used. An error in it can give it another meaning. */
  function typeProblem(node: ts.Declaration): string | undefined {
    const source = node.getSourceFile();
    const error = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)].find(
      ({ start }) => node.pos <= start! && start! < node.end,
    );
    return error && `TS${error.code} ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}`;
  }
  /** Whether the contracts of a file of the project that have `@trusted`, or those of a package by its name, count. */
  const approves = (name: string) => !approved || approved.has(name) || approved.has(resolve(name));
  return { declaration, contract, typeProblem, types, verbatim, approves };
}
