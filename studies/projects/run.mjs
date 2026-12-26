// Adds one contract at a time to a pinned checkout, runs the CLI and restores the file.
// Usage: node studies/projects/run.mjs <project> <checkout> [--every]
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, '../../packages/cli/dist/cli.js');
const [project, folder, every] = process.argv.slice(2);
const study = JSON.parse(readFileSync(join(here, 'contracts.json'), 'utf8'))[project];
const checkout = resolve(folder);
const tsconfig = join(checkout, study.tsconfig);

const declarations = (file) =>
  file.statements.flatMap((statement) => {
    const names = ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.flatMap((d) => (ts.isIdentifier(d.name) ? [d.name.text] : []))
      : statement.name
        ? [statement.name.text]
        : [];
    return names.map((name) => ({ name, statement }));
  });

// The types of the project, to write out aliases such as `Mode` as 'light' | 'dark' in an excerpt.
const parsed = ts.getParsedCommandLineOfConfigFile(
  tsconfig,
  {},
  { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} },
);
const program = ts.createProgram(parsed.fileNames, parsed.options);
const checker = program.getTypeChecker();
const scalar = ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.StringLike | ts.TypeFlags.BigIntLike;

const parse = (path, text) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);

// Every overload has the same name. The contract belongs to the declaration with a body, which is the last.
const target = (file, name) => declarations(file).findLast((d) => d.name === name).statement;

// Adds the tags to the existing JSDoc comment of the declaration, or writes a new comment.
function annotate(path, text, name, tags) {
  const statement = target(parse(path, text), name);
  const lines = tags.map((tag) => ` * ${tag}\n`).join('');
  const comment = ts.getJSDocCommentsAndTags(statement).findLast((node) => ts.isJSDoc(node));
  if (!comment) return `${text.slice(0, statement.getStart())}/**\n${lines} */\n${text.slice(statement.getStart())}`;
  return `${text.slice(0, comment.end - 2).trimEnd()}\n${lines} ${text.slice(comment.end - 2)}`;
}

// The function with only the imports and declarations of its file that it reaches. Names of scalar types in its
// signature are written out.
function excerpt(path, original, name) {
  const source = program.getSourceFile(path);
  const declared = target(source, name);
  const fn = ts.isVariableStatement(declared)
    ? declared.declarationList.declarations.find((d) => d.name.getText() === name).initializer
    : declared;
  let text = original;
  for (const node of [fn.type, ...fn.parameters.map((p) => p.type)]
    .filter((n) => n && ts.isTypeReferenceNode(n))
    .toSorted((a, b) => b.pos - a.pos)) {
    const type = checker.getTypeFromTypeNode(node);
    const members = type.isUnion() ? type.types : [type];
    if (!members.every((t) => t.flags & scalar)) continue;
    const written = members.map((t) => checker.typeToString(t)).join(' | ');
    text = text.slice(0, node.getStart()) + written + text.slice(node.end);
  }
  const file = parse(path, text);
  const all = declarations(file);
  const kept = new Set();
  const used = new Set();
  const visit = (node) => {
    if (ts.isIdentifier(node) && !used.has(node.text)) {
      used.add(node.text);
      for (const d of all) if (d.name === node.text) keep(d.statement);
    }
    ts.forEachChild(node, visit);
  };
  const keep = (statement) => {
    if (kept.has(statement)) return;
    kept.add(statement);
    visit(statement);
  };
  keep(target(file, name));
  const parts = file.statements.flatMap((statement) => {
    if (kept.has(statement)) return [statement.getFullText()];
    if (!ts.isImportDeclaration(statement) || !statement.importClause) return [];
    const { name: whole, namedBindings: named, phaseModifier } = statement.importClause;
    const items = [];
    if (whole && used.has(whole.text)) items.push(whole.text);
    if (named && ts.isNamespaceImport(named) && used.has(named.name.text)) items.push(named.getText());
    if (named && ts.isNamedImports(named)) {
      const elements = named.elements.filter((e) => used.has(e.name.text)).map((e) => e.getText());
      if (elements.length) items.push(`{ ${elements.join(', ')} }`);
    }
    const kind = phaseModifier === ts.SyntaxKind.TypeKeyword ? 'import type' : 'import';
    return items.length ? [`${kind} ${items.join(', ')} from ${statement.moduleSpecifier.getText()};\n`] : [];
  });
  return parts.join('');
}

// Writes the annotated text, checks the project and puts everything back. An excerpt gets a project of its own, so
// that the other files and global declarations of the real project are left out.
function check(path, original, text, name) {
  const file = parse(path, text);
  const statement = target(file, name);
  const line = (position) => file.getLineAndCharacterOfPosition(position).line + 1;
  const [first, last] = [line(statement.getStart(file, true)), line(statement.end)];
  const config = original === undefined ? join(dirname(tsconfig), 'tsconfig.rts-excerpt.json') : tsconfig;
  const started = performance.now();
  let run;
  try {
    writeFileSync(path, text);
    if (config !== tsconfig)
      writeFileSync(config, JSON.stringify({ extends: `./${basename(tsconfig)}`, files: [path], include: [] }));
    run = spawnSync(process.execPath, [cli, 'check', '--all', '--json', '--project', config], {
      cwd: checkout,
      encoding: 'utf8',
      maxBuffer: 2 ** 28,
    });
  } finally {
    if (original === undefined) for (const extra of [path, config]) rmSync(extra, { force: true });
    else writeFileSync(path, original);
  }
  const seconds = Number(((performance.now() - started) / 1000).toFixed(1));
  let report;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    return { status: 'error', seconds, message: (run.stderr || run.stdout).trim().slice(0, 500) };
  }
  const own = [];
  const rest = [];
  const imports = [];
  for (const d of report.diagnostics) {
    const entry = { at: `${d.file.replace(`${checkout}/`, '')}:${d.line}`, message: d.message };
    if (d.counterexample) entry.counterexample = d.counterexample;
    if (resolve(checkout, d.file) !== path) imports.push(entry);
    else if (first <= d.line && d.line <= last) own.push(entry);
    else rest.push(entry);
  }
  const verified = report.verified.some((v) => v === name || v.startsWith(`${name} (`));
  const status = verified
    ? 'verified'
    : own.some((d) => d.counterexample)
      ? 'refuted'
      : own.some((d) => d.message.startsWith('Inconclusive'))
        ? 'inconclusive'
        : 'rejected';
  return { status, seconds, own, file: rest, imports };
}

// A function that always verifies on its own. If it does not verify here, the rest of the file or its imports stop it.
const control = `
/** @ensures result >= 0 */
export function rtsControl(x: number): number {
  return x > 0 ? x : 0;
}
`;

function measure({ file, name, contract, wrong }) {
  const path = join(checkout, study.source, file);
  const original = readFileSync(path, 'utf8');
  const beside = path.slice(0, -extname(path).length) + `.rts-excerpt${extname(path)}`;
  const result = { file, name, inPlace: check(path, original, annotate(path, original, name, contract), name) };
  result.control = check(path, original, original + control, 'rtsControl');
  const alone = annotate(beside, excerpt(path, original, name), name, contract);
  result.excerpt = check(beside, undefined, alone, name);
  if (wrong) {
    const tags = [...contract.filter((tag) => !tag.startsWith('@ensures')), wrong];
    result.wrongInPlace = check(path, original, annotate(path, original, name, tags), name);
    result.wrongExcerpt = check(beside, undefined, annotate(beside, excerpt(path, original, name), name, tags), name);
  }
  return result;
}

let functions = study.functions;
if (every) {
  const select = spawnSync(process.execPath, [join(here, 'select.mjs'), tsconfig, join(checkout, study.source)], {
    encoding: 'utf8',
  });
  functions = select.stdout
    .trimEnd()
    .split('\n')
    .map((row) => {
      const [, file, name] = /^[* ] (.+):\d+ (\S+)$/.exec(row);
      return { file, name, contract: ['@ensures true'] };
    });
}
const results = [];
for (const entry of functions) {
  results.push(measure(entry));
  const { name, inPlace, excerpt: alone, control: other, wrongInPlace, wrongExcerpt } = results.at(-1);
  const wrong = wrongInPlace ? `, wrong contract ${wrongInPlace.status}/${wrongExcerpt.status}` : '';
  console.error(`${name}: ${inPlace.status} in place, ${alone.status} as an excerpt, control ${other.status}${wrong}`);
}
console.log(JSON.stringify(results, null, 2));
