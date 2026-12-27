// Prints the candidates of one project and marks the ten evenly spaced starting points.
// Usage: node studies/projects/select.mjs <tsconfig.json> <source folder>
import { dirname, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

const MAX_LINES = 15;
const SAMPLE = 10;
const skipped = /(^|\/)(__tests__|tests?|locale|fp)\/|[.-](test|spec|bench)\.|\.d\.[mc]?ts$/;

const [config, folder] = process.argv.slice(2).map((path) => resolve(path));
const { fileNames, options } = ts.getParsedCommandLineOfConfigFile(
  config,
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => {
      throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    },
  },
);
const program = ts.createProgram(fileNames, options);
const checker = program.getTypeChecker();

const scalar = ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.StringLike | ts.TypeFlags.BigIntLike;
const empty = ts.TypeFlags.Null | ts.TypeFlags.Undefined;
// A number, boolean, string or bigint, or a union of them that may include null or undefined.
function returnsScalar(fn) {
  const type = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(fn));
  const parts = type.isUnion() ? type.types : [type];
  return parts.some((t) => t.flags & scalar) && parts.every((t) => t.flags & (scalar | empty));
}

const candidates = [];
const files = program.getSourceFiles().map((file) => [relative(folder, file.fileName).split(sep).join('/'), file]);
files.sort(([a], [b]) => (a < b ? -1 : 1));
for (const [path, file] of files) {
  if (path.startsWith('..') || path.includes('node_modules/') || skipped.test(path)) continue;
  const exported = new Set(
    checker
      .getExportsOfModule(checker.getSymbolAtLocation(file) ?? { exports: new Map(), flags: 0 })
      .map((symbol) => (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol)),
  );
  for (const statement of file.statements) {
    const found = ts.isFunctionDeclaration(statement)
      ? [[statement, statement]]
      : ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.map((d) => [d, d.initializer])
        : [];
    for (const [declaration, fn] of found) {
      if (!fn?.body || !declaration.name) continue;
      if (!ts.isFunctionDeclaration(fn) && !ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) continue;
      if (!exported.has(checker.getSymbolAtLocation(declaration.name))) continue;
      const line = (position) => file.getLineAndCharacterOfPosition(position).line + 1;
      const start = line(statement.getStart());
      if (line(statement.end) - start + 1 > MAX_LINES || !returnsScalar(fn)) continue;
      candidates.push(`${path}:${start} ${declaration.name.text}`);
    }
  }
}

const starts = new Set(Array.from({ length: SAMPLE }, (_, i) => Math.floor((i * candidates.length) / SAMPLE)));
console.error(`${candidates.length} candidates in ${dirname(config)}`);
for (const [i, candidate] of candidates.entries()) console.log(`${starts.has(i) ? '*' : ' '} ${candidate}`);
