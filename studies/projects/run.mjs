// Adds one contract at a time to a pinned checkout, runs the CLI and restores the file.
// Usage: node studies/projects/run.mjs <project> <checkout> [--every | --coverage]
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, '../../packages/cli/dist/cli.js');
const [project, folder, mode] = process.argv.slice(2);
const read = (file) => JSON.parse(readFileSync(join(here, file), 'utf8'));
const study = mode === '--coverage' ? read(`coverage/${project}.json`) : read('contracts.json')[project];
const checkout = resolve(folder);
const tsconfig = join(checkout, study.tsconfig);

const declarations = (file) =>
  file.statements.flatMap((statement) => {
    const names = ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.flatMap((d) => (ts.isIdentifier(d.name) ? [d.name.text] : []))
      : statement.name
        ? [statement.name.text]
        : [];
    const found = names.map((name) => ({ name, statement }));
    // Methods have the names of the report: `Point.clone`, and `Point.get.x` for an accessor.
    for (const member of ts.isClassDeclaration(statement) && names.length ? statement.members : []) {
      if (!member.body || !member.name) continue;
      const kind = ts.isGetAccessor(member) ? 'get.' : ts.isSetAccessor(member) ? 'set.' : '';
      found.push({ name: `${names[0]}.${kind}${member.name.getText()}`, statement: member });
    }
    return found;
  });

// The types of the project, to write out aliases such as `Mode` as 'light' | 'dark' in an excerpt.
const parsed = ts.getParsedCommandLineOfConfigFile(
  tsconfig,
  {},
  { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} },
);
const program = ts.createProgram(parsed.fileNames, parsed.options);
// Declarations of the project, such as an overload of `filter`. Other files need them without an import.
const ambient = parsed.fileNames.filter((file) => /\.d\.[cm]?ts$/.test(file));
const checker = program.getTypeChecker();
const scalar = ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.StringLike | ts.TypeFlags.BigIntLike;

const parse = (path, text) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);

// Every overload has the same name. The contract belongs to the declaration with a body, which is the last.
const target = (file, name) => declarations(file).findLast((d) => d.name === name).statement;

// The function itself, where the declaration is a constant.
const fn = (statement, name) =>
  ts.isVariableStatement(statement)
    ? statement.declarationList.declarations.find((d) => d.name.getText() === name).initializer
    : statement;

const comment = (tags) => `/**\n${tags.map((tag) => ` * ${tag}\n`).join('')} */\n`;

// Adds the tags to the existing JSDoc comment of the declaration, or writes a new comment. `loops` has the tags of
// each loop in the order of the text.
function annotate(path, original, name, tags, loops = []) {
  let text = original;
  const starts = [];
  const visit = (node) => {
    if (ts.isIterationStatement(node, false)) starts.push(node.getStart());
    ts.forEachChild(node, visit);
  };
  visit(target(parse(path, text), name));
  for (const [i, own] of [...loops.entries()].toReversed())
    text = text.slice(0, starts[i]) + comment(own) + text.slice(starts[i]);
  const statement = target(parse(path, text), name);
  const existing = ts.getJSDocCommentsAndTags(statement).findLast((node) => ts.isJSDoc(node));
  if (!existing) return text.slice(0, statement.getStart()) + comment(tags) + text.slice(statement.getStart());
  const lines = tags.map((tag) => ` * ${tag}\n`).join('');
  return `${text.slice(0, existing.end - 2).trimEnd()}\n${lines} ${text.slice(existing.end - 2)}`;
}

// Gives numbers an explicit type, such as `int` or `float64`, in the source: `types` has it for each parameter and the
// `result` of a function, or for each field and constructor parameter of a class, interface or object type. Only types
// change.
function retype(path, text, types, find) {
  const file = parse(path, text);
  const edits = [];
  const set = (label, node, end) => {
    if (!types[label]) return;
    if (!node) edits.push([end, end, `: ${types[label]}`]);
    const visit = (part) => {
      if (part.kind === ts.SyntaxKind.NumberKeyword) edits.push([part.getStart(), part.end, types[label]]);
      else ts.forEachChild(part, visit);
    };
    if (node) visit(node);
  };
  const parameters = (owner, prefix = '') => {
    for (const p of owner.parameters) set(prefix + p.name.getText(), p.type, p.name.end);
  };
  const node = find(file);
  const members = node.members ?? node.type?.members;
  if (members)
    for (const member of members) {
      if (ts.isPropertyDeclaration(member) || ts.isPropertySignature(member))
        set(member.name.getText(), member.type, member.name.end);
      if (ts.isConstructorDeclaration(member) && member.body) parameters(member, 'constructor.');
    }
  else {
    parameters(node);
    set('result', node.type, (node.equalsGreaterThanToken ?? node.body)?.getFullStart());
  }
  return edits
    .toSorted((a, b) => b[0] - a[0])
    .reduce((out, [start, end, type]) => out.slice(0, start) + type + out.slice(end), text);
}

// The function with only the imports and declarations of its file that it reaches. Names of scalar types in its
// signature are written out.
function excerpt(path, original, name) {
  const source = program.getSourceFile(path);
  const own = fn(target(source, name), name);
  let text = original;
  for (const node of [own.type, ...own.parameters.map((p) => p.type)]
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
// that the other files and global declarations of the real project are left out. With --coverage, so does the file.
function check(path, original, text, name) {
  const file = parse(path, text);
  const statement = target(file, name);
  const line = (position) => file.getLineAndCharacterOfPosition(position).line + 1;
  const [first, last] = [line(statement.getStart(file, true)), line(statement.end)];
  const single = original === undefined || mode === '--coverage';
  const config = single ? join(dirname(tsconfig), 'tsconfig.rts-excerpt.json') : tsconfig;
  const started = performance.now();
  let run;
  try {
    writeFileSync(path, text);
    if (config !== tsconfig)
      writeFileSync(
        config,
        JSON.stringify({ extends: `./${basename(tsconfig)}`, files: [path, ...ambient], include: [] }),
      );
    run = spawnSync(process.execPath, [cli, 'check', '--all', '--json', '--project', config], {
      cwd: checkout,
      encoding: 'utf8',
      maxBuffer: 2 ** 28,
    });
  } finally {
    if (config !== tsconfig) rmSync(config, { force: true });
    if (original === undefined) rmSync(path, { force: true });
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
  // The report adds the end of the path to a name that occurs more than once.
  const verified =
    !own.length &&
    report.verified.some(
      (v) => v === name || (v.startsWith(`${name} (`) && path.endsWith(v.slice(name.length + 2, -1))),
    );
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

const wrongTags = ({ contract, wrong }) => [...contract.filter((tag) => !tag.startsWith('@ensures')), wrong];

function measure(entry) {
  const { file, name, contract, wrong } = entry;
  const path = join(checkout, study.source, file);
  const original = readFileSync(path, 'utf8');
  const beside = path.slice(0, -extname(path).length) + `.rts-excerpt${extname(path)}`;
  const result = { file, name, inPlace: check(path, original, annotate(path, original, name, contract), name) };
  result.control = check(path, original, original + control, 'rtsControl');
  const alone = annotate(beside, excerpt(path, original, name), name, contract);
  result.excerpt = check(beside, undefined, alone, name);
  if (wrong) {
    const tags = wrongTags(entry);
    result.wrongInPlace = check(path, original, annotate(path, original, name, tags), name);
    result.wrongExcerpt = check(beside, undefined, annotate(beside, excerpt(path, original, name), name, tags), name);
  }
  return result;
}

// Puts all contracts in place, since callers need those of their helpers. Then it checks the file of each function,
// once as it is and once with the wrong postcondition of this function.
function cover() {
  const at = ({ file }) => join(checkout, study.source, file);
  const declared = study.declarations ?? [];
  const originals = new Map(
    [...study.functions, ...declared].map((entry) => [at(entry), readFileSync(at(entry), 'utf8')]),
  );
  const annotated = (path, wrong) => {
    const entries = study.functions.filter((entry) => at(entry) === path);
    let text = originals.get(path);
    const used = new Set();
    for (const { name, types } of [...declared.filter((d) => at(d) === path), ...entries]) {
      if (!types) continue;
      text = retype(path, text, types, (file) => fn(target(file, name), name));
      for (const type of Object.values(types)) used.add(type);
    }
    if (used.size)
      text = `import type { ${[...used].toSorted((a, b) => (a < b ? -1 : 1)).join(', ')} } from '@rattlescript/core';\n${text}`;
    for (const entry of entries)
      text = annotate(path, text, entry.name, entry === wrong ? wrongTags(entry) : entry.contract, entry.loops);
    return text;
  };
  try {
    for (const path of originals.keys()) writeFileSync(path, annotated(path));
    return study.functions.map((entry) => {
      const { file, name, wrong } = entry;
      const path = at(entry);
      const text = annotated(path);
      const result = { file, name, inPlace: check(path, text, text, name) };
      if (wrong) result.wrongInPlace = check(path, text, annotated(path, entry), name);
      console.error(`${file} ${name}: ${result.inPlace.status}, wrong contract ${result.wrongInPlace?.status}`);
      return result;
    });
  } finally {
    for (const [path, text] of originals) writeFileSync(path, text);
  }
}

let functions = study.functions;
if (mode === '--every') {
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
const results = mode === '--coverage' ? cover() : [];
for (const entry of mode === '--coverage' ? [] : functions) {
  results.push(measure(entry));
  const { name, inPlace, excerpt: alone, control: other, wrongInPlace, wrongExcerpt } = results.at(-1);
  const wrong = wrongInPlace ? `, wrong contract ${wrongInPlace.status}/${wrongExcerpt.status}` : '';
  console.error(`${name}: ${inPlace.status} in place, ${alone.status} as an excerpt, control ${other.status}${wrong}`);
}
console.log(JSON.stringify(results, null, 2));
