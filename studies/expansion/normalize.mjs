// Experimental study adapter. Operate on full TypeScript modules in memory.
import ts from 'typescript';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';

function scalar(t, c) {
  if (t.isUnion()) return t.types.every((x) => scalar(x, c));
  if (c.isArrayType(t))
    return (
      t.getSymbol()?.name === 'ReadonlyArray' &&
      c.getIndexTypeOfType(t, ts.IndexKind.Number)?.flags === ts.TypeFlags.String
    );
  return !!(
    t.flags &
    (ts.TypeFlags.String |
      ts.TypeFlags.StringLiteral |
      ts.TypeFlags.Number |
      ts.TypeFlags.BooleanLiteral |
      ts.TypeFlags.Null |
      ts.TypeFlags.Undefined)
  );
}

// Mapped equality by itself loses call signatures, accessors and private
// members. Check the declaration origins before comparing record fields.
function record(t, n, c) {
  const keys = new Set();
  for (const part of t.isIntersection() ? t.types : [t]) {
    if (!(part.flags & ts.TypeFlags.Object) || part.isClassOrInterface()) return;
    const node = c.typeToTypeNode(part, n, ts.NodeBuilderFlags.InTypeAlias | ts.NodeBuilderFlags.NoTruncation);
    if (!node || !ts.isTypeLiteralNode(node) || !node.members.length) return;
    for (const item of node.members) {
      if (
        !ts.isPropertySignature(item) ||
        !ts.isIdentifier(item.name) ||
        !item.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) ||
        keys.has(item.name.text)
      )
        return;
      keys.add(item.name.text);
    }
  }

  if (c.getIndexInfosOfType(t).length || t.getCallSignatures().length || t.getConstructSignatures().length) return;
  const fields = c.getPropertiesOfType(t);
  if (!fields.length || fields.length !== keys.size) return;
  const out = [];
  for (const field of fields) {
    if (
      !keys.has(field.name) ||
      !/^[a-zA-Z_$][\w$]*$/.test(field.name) ||
      field.name === '__proto__' ||
      field.declarations?.length !== 1
    )
      return;
    const d = field.declarations[0];
    if (
      (!ts.isPropertySignature(d) && !ts.isPropertyAssignment(d)) ||
      !ts.isIdentifier(d.name) ||
      d.name.text !== field.name
    )
      return;
    const type = c.getTypeOfSymbolAtLocation(field, n);
    if (!scalar(type, c)) return;
    const text = c.typeToString(type, n, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias);
    out.push('readonly ' + field.name + (field.flags & ts.SymbolFlags.Optional ? '?' : '') + ': ' + text + ';');
  }
  return '{ ' + out.join(' ') + ' }';
}

function project(files, options, source = new Map()) {
  const host = ts.createCompilerHost(options),
    read = host.readFile.bind(host);
  host.readFile = (f) => source.get(f) ?? read(f);
  const p = ts.createProgram(files, options, host);
  const errors = ts.getPreEmitDiagnostics(p);
  if (errors.length) throw Error(ts.formatDiagnostics(errors.slice(0, 3), host));
  for (const [path, text] of source) assert.equal(p.getSourceFile(path).text, text);
  return p;
}

export function normalize(root, config, cases) {
  const { options, errors } = ts.getParsedCommandLineOfConfigFile(
    resolve(root, config),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(d) {
        throw Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
      },
    },
  );
  assert.equal(errors.length, 0, 'Invalid project configuration');
  assert(!options.noCheck && !options.emitDecoratorMetadata);
  assert(
    options.strict &&
      options.strictNullChecks !== false &&
      options.exactOptionalPropertyTypes &&
      options.noUncheckedIndexedAccess,
  );
  const files = [...new Set(cases.map((c) => resolve(root, c.file)))];
  const original = project(files, options),
    c = original.getTypeChecker();
  const revised = new Map(),
    proofs = new Map(),
    edits = [];
  for (const path of files) {
    const src = original.getSourceFile(path);
    const changes = [],
      checks = [];
    for (const target of cases.filter((t) => resolve(root, t.file) === path)) {
      const nodes = src.statements.filter((n) => ts.isFunctionDeclaration(n) && n.name?.text === target.name);
      if (nodes.length !== 1 || !nodes[0].body || nodes[0].typeParameters) continue;
      const fn = nodes[0];
      for (const param of fn.parameters) {
        const type = param.type;
        if (!type || !ts.isIdentifier(param.name)) continue;
        const t = c.getTypeFromTypeNode(type),
          element = c.isArrayType(t) ? c.getIndexTypeOfType(t, ts.IndexKind.Number) : t;
        const given =
          t === element
            ? type
            : ts.isTypeOperatorNode(type) && ts.isArrayTypeNode(type.type)
              ? type.type.elementType
              : ts.isTypeReferenceNode(type) &&
                  type.typeArguments?.length === 1 &&
                  t.getSymbol()?.name === 'ReadonlyArray'
                ? type.typeArguments[0]
                : undefined;
        if (!given || ts.isTypeLiteralNode(given) || c.getTypeFromTypeNode(given) !== element) continue;
        const text = record(element, given, c);
        if (!text) continue;
        const old = given.getText();
        if (/[\r\n]|\/[*/]/.test(old)) continue;
        const replace = (node) => {
          if (changes.some((ch) => ch.start === node.getStart())) return;
          changes.push({ start: node.getStart(), end: node.end, text });
          edits.push({ file: target.file, name: target.name, old, text, start: node.getStart(), end: node.end });
        };
        replace(given);
        if (fn.type)
          for (const part of ts.isUnionTypeNode(fn.type) ? fn.type.types : [fn.type]) {
            if (part.getText() === old && c.getTypeFromTypeNode(part) === element) replace(part);
          }
        checks.push(`type __vsTest${checks.length} = __vsAssert<__vsEqual<__vsFields<${old}>, __vsFields<${text}>>>;`);
        checks.push(`type __vsFit${checks.length} = __vsAssert<__vsBoth<${old}, ${text}>>;`);
      }
    }
    if (!changes.length) continue;
    const text = changes
      .toSorted((a, b) => b.start - a.start)
      .reduce((s, x) => s.slice(0, x.start) + x.text + s.slice(x.end), src.text);
    const emit = (s) =>
      ts.transpileModule(s, {
        fileName: path,
        compilerOptions: { ...options, noEmit: false, removeComments: true, inlineSourceMap: false, sourceMap: false },
      }).outputText;
    assert.equal(emit(text), emit(src.text));
    revised.set(path, text);
    proofs.set(
      path,
      src.text +
        `
type __vsBoth<T,U>=[T] extends [U]?([U] extends [T]?true:false):false;
type __vsFields<T>={[K in keyof T]: T[K]};
type __vsAssert<T extends true>=T;
type __vsEqual<T,U>=(<V>()=>V extends T?1:2) extends (<V>()=>V extends U?1:2)?([T] extends [U]?([U] extends [T]?true:false):false):false;
` +
        checks.join('\n'),
    );
  }
  if (edits.length) {
    project(files, options, proofs);
    project(files, options, revised);
  }
  return { revised, edits };
}
