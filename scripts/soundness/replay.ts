// Runs verified code in Node on many inputs and looks for a false guarantee.
// The contracts are evaluated here as JavaScript, by their documented meaning.
// Only the .rts clause syntax is read with the checker's own parser.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import ts from 'typescript';
import { parse, refinement } from '../../packages/core/src/syntax.js';
import type { Options } from '../../packages/core/src/verify.js';
import { state, Violation, tick } from './runtime.js';

export interface Checked {
  files: Record<string, string>;
  options?: Options;
  verified: string[];
  mayThrow?: string[];
  /** Diagnostics of the same check, to select inputs for a changed checker. */
  messages?: string[];
  origin: string;
}
export interface Failure {
  name: string;
  file: string;
  problem: string;
  call: string;
  /** Platform types were chosen, so a trusted declaration may be at fault. */
  packs: boolean;
}
export interface Replay {
  replayed: { name: string; inputs: number }[];
  skipped: { name: string; reason: string }[];
  failures: Failure[];
}

export function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

class Skip extends Error {}
const runtime = pathToFileURL(resolve(import.meta.dirname, 'runtime.ts')).href;
const helpers = Object.keys(await import('./runtime.js')).filter((k) => !['state', 'Violation', 'tick'].includes(k));

type Callable = ts.FunctionDeclaration | ts.ArrowFunction | ts.MethodDeclaration | ts.AccessorDeclaration;
interface Target {
  name: string;
  fn: Callable;
  cls?: ts.ClassDeclaration;
  tags: readonly ts.JSDocTag[];
}
interface Module {
  path: string;
  id: string;
  source: ts.SourceFile;
  targets: Target[];
  missing?: boolean;
}

function functions(source: ts.SourceFile): Target[] {
  const found: Target[] = [];
  for (const node of source.statements) {
    if (ts.isFunctionDeclaration(node) && node.name && node.body)
      found.push({ name: node.name.text, fn: node, tags: ts.getJSDocTags(node) });
    if (ts.isVariableStatement(node))
      for (const d of node.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.initializer && ts.isArrowFunction(d.initializer))
          found.push({ name: d.name.text, fn: d.initializer, tags: ts.getJSDocTags(node) });
    if (ts.isClassDeclaration(node) && node.name)
      for (const m of node.members)
        if ((ts.isMethodDeclaration(m) || ts.isAccessor(m)) && m.body && ts.isIdentifier(m.name))
          found.push({
            // Reports call accessors C.get.x and C.set.x.
            name: [
              node.name.text,
              ...(ts.isAccessor(m) ? [m.kind === ts.SyntaxKind.GetAccessor ? 'get' : 'set'] : []),
              m.name.text,
            ].join('.'),
            fn: m,
            cls: node,
            tags: ts.getJSDocTags(m),
          });
  }
  return found;
}

interface Clause {
  text: string;
  result?: string;
}
/** The name a contract helper has in @verifyscript/core. */
function imported(callee: ts.Expression) {
  const name = callee.getText();
  for (const node of callee.getSourceFile().statements) {
    const named = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : undefined;
    const element = named && ts.isNamedImports(named) && named.elements.find((e) => e.name.text === name);
    if (element) return (element.propertyName ?? element.name).text;
  }
  return name;
}
/** Every clause of a kind, written as a tag or as a leading call. */
function clauses(target: Target, kind: 'requires' | 'ensures'): Clause[] {
  const list: Clause[] = target.tags
    .filter((t) => t.tagName.text === kind)
    .map((t) => ({
      text: (ts.getTextOfJSDocComment(t.comment) ?? '')
        .trim()
        .replace(/;$/, '')
        .replace(/^[A-Za-z_]\w*\s*:/, ''),
    }));
  const { body } = target.fn;
  if (body && ts.isBlock(body))
    for (const node of body.statements) {
      if (!ts.isExpressionStatement(node) || !ts.isCallExpression(node.expression)) break;
      const name = imported(node.expression.expression);
      const argument = node.expression.arguments[0];
      if (!['requires', 'ensures', 'decreases'].includes(name) || !argument) break;
      if (name !== kind) continue;
      if (kind === 'requires') list.push({ text: argument.getText() });
      else if (ts.isArrowFunction(argument) && !ts.isBlock(argument.body))
        list.push({ text: argument.body.getText(), result: argument.parameters[0]?.name.getText() });
    }
  return list;
}

/** Split `old(E)` into expressions that run before the call. */
function olds(text: string) {
  const source = ts.createSourceFile('c.ts', '(' + text + ')', ts.ScriptTarget.ES2022, true);
  const before: string[] = [];
  let output = '';
  let cursor = 0;
  function visit(node: ts.Node, nested: boolean): void {
    if (ts.isCallExpression(node) && node.expression.getText() === 'old' && node.arguments.length === 1) {
      if (nested) throw new Skip('old inside a callback');
      output += source.text.slice(cursor, node.getStart()) + `$old[${before.length}]`;
      before.push(node.arguments[0]!.getText());
      cursor = node.end;
      return;
    }
    ts.forEachChild(node, (child) => visit(child, nested || ts.isArrowFunction(node)));
  }
  visit(source, false);
  return { before, text: output + source.text.slice(cursor) };
}

/** Top-level `&&` terms, so that the input search can see partial progress. */
function terms(text: string): string[] {
  const source = ts.createSourceFile('c.ts', '(' + text + ')', ts.ScriptTarget.ES2022, true);
  const split = (node: ts.Expression): string[] =>
    ts.isParenthesizedExpression(node)
      ? split(node.expression)
      : ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
        ? [...split(node.left), ...split(node.right)]
        : [node.getText()];
  const first = source.statements[0];
  return first && ts.isExpressionStatement(first) ? split(first.expression) : [text];
}

function bindings(source: ts.SourceFile) {
  const names = new Set<string>();
  const add = (name: ts.BindingName | undefined) => name && ts.isIdentifier(name) && names.add(name.text);
  for (const node of source.statements) {
    if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) add(node.name);
    if (ts.isVariableStatement(node)) node.declarationList.declarations.forEach((d) => add(d.name));
    if (ts.isImportDeclaration(node)) {
      add(node.importClause?.name);
      const named = node.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) named.elements.forEach((e) => add(e.name));
      if (named && ts.isNamespaceImport(named)) add(named.name);
    }
  }
  return names;
}

interface Edit {
  at: number;
  end: number;
  text: string;
}
/** Count the iterations of a loop with the given body. */
function steps(body: ts.Statement): Edit[] {
  const start = body.getStart();
  if (ts.isBlock(body)) return [{ at: start + 1, end: start + 1, text: '$tick();' }];
  return [
    { at: start, end: start, text: '{$tick();' },
    { at: body.end, end: body.end, text: '}' },
  ];
}
function apply(givenText: string, edits: Edit[]) {
  let text = givenText;
  for (const edit of edits.toSorted((a, b) => b.at - a.at))
    text = text.slice(0, edit.at) + edit.text + text.slice(edit.end);
  return text;
}
/** Make every loop of a program call $tick, so that an endless one stops. */
export function countSteps(text: string) {
  const edits: Edit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIterationStatement(node, false)) edits.push(...steps(node.statement));
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('loops.ts', text, ts.ScriptTarget.ES2022, true));
  return apply(text, edits);
}

function instrument(module: Module, locate: (from: string, name: string) => string | undefined) {
  const { source, targets } = module;
  const edits: Edit[] = [];
  const insert = (at: number, text: string) => edits.push({ at, end: at, text });
  function visit(node: ts.Node) {
    if (ts.isIterationStatement(node, false)) edits.push(...steps(node.statement));
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const { text } = node.moduleSpecifier;
      const target = text === '@verifyscript/core' ? runtime : text.startsWith('.') && locate(module.path, text);
      if (target)
        edits.push({
          at: node.moduleSpecifier.getStart(),
          end: node.moduleSpecifier.end,
          text: JSON.stringify(target),
        });
      else if (text.startsWith('.') && ts.isImportDeclaration(node)) {
        // Tests often import a class from a file they never write.
        module.missing = true;
        const clause = node.importClause;
        const named = clause?.namedBindings;
        const names = named && ts.isNamedImports(named) ? named.elements.map((e) => e.name.text) : [];
        if (clause?.name) names.push(clause.name.text);
        edits.push({
          at: node.getStart(),
          end: node.end,
          text: names.map((n) => `const ${n}: any = undefined;`).join(' '),
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  const contracts: string[] = [];
  for (const target of targets) {
    const params = target.fn.parameters.map((p) => p.getText()).join(', ');
    const names = target.fn.parameters.map((p) => rebuilt(p.name));
    const method = !!target.cls;
    const make = (body: string, extra = '') =>
      `function(${[extra, params].filter(Boolean).join(', ')}) { return (${body}); }`;
    try {
      const requires = clauses(target, 'requires').flatMap((c) => terms(c.text));
      const ensures = clauses(target, 'ensures').map((c) => {
        const { before, text } = olds(c.text);
        const extra = '$old, ' + (c.result ?? 'result');
        return `{ text: ${JSON.stringify(c.text)}, before: [${before.map((b) => make(b)).join()}], test: ${make(text, extra)} }`;
      });
      for (const text of [...requires, ...clauses(target, 'ensures').map((c) => c.text)])
        if (ts.transpileModule('(' + text + ')', { reportDiagnostics: true }).diagnostics?.length)
          throw new Skip('contract is not a JavaScript expression');
      contracts.push(
        `${JSON.stringify(target.name)}: { requires: [${requires.map((r) => make(r)).join()}], ` +
          `ensures: [${ensures.join()}] }`,
      );
      const { body } = target.fn;
      if (body && ts.isBlock(body) && !ts.isAccessor(target.fn))
        insert(
          body.getStart() + 1,
          `$enter(() => $contracts[${JSON.stringify(target.name)}], ${method ? 'this' : 'undefined'}, [${names.join()}]);`,
        );
    } catch (error) {
      if (!(error instanceof Skip)) throw error;
      contracts.push(`${JSON.stringify(target.name)}: { skip: ${JSON.stringify(error.message)} }`);
    }
  }
  const invariants = source.statements.filter(ts.isClassDeclaration).flatMap((cls) => {
    const tests = ts
      .getJSDocTags(cls)
      .filter((t) => t.tagName.text === 'invariant')
      .map((t) => `function() { return (${ts.getTextOfJSDocComment(t.comment)}); }`);
    return cls.name && tests.length ? [`${JSON.stringify(cls.name.text)}: [${tests.join()}]`] : [];
  });
  let text = apply(source.text, edits);
  const bound = bindings(source);
  const values = new Set(targets.map((t) => t.name.split('.')[0]!));
  for (const node of source.statements) if (ts.isClassDeclaration(node) && node.name) values.add(node.name.text);
  text +=
    `\nimport { tick as $tick, enter as $enter, ${helpers.filter((h) => !bound.has(h) && h !== 'enter').join()} } from ${JSON.stringify(runtime)};` +
    `\nexport const $contracts: any = {${contracts.join(',\n')}};\nexport const $invariants = {${invariants.join()}};\nexport const $values = {${[...values].join()}};\n`;
  return ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, removeComments: true },
  }).outputText;
}

/** An expression for the argument of a parameter, made from the names that it binds. */
function rebuilt(name: ts.BindingName): string {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isArrayBindingPattern(name)) return 'undefined';
  return `{ ${name.elements.map((e) => `${(e.propertyName ?? e.name).getText()}: ${rebuilt(e.name)}`).join(', ')} }`;
}

const strings = ['', 'a', '0', '-1', 'A', 'ab', ' ', 'a-vip', '\ud800', '\udc00', '\u{1f600}', '\u0000', 'é'];
const floats = [NaN, Infinity, -Infinity, -0, 0.5, 0.1, 5e-324, -5e-324, 1.7976931348623157e308, 2 ** 53, 1 + 2 ** -24];
const integers = [0, -0, 1, -1, 2, 3, 255, 256, 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 53 - 1, -(2 ** 53) + 1];
const ranges: Record<string, [number, number]> = {
  int: [-(2 ** 53) + 1, 2 ** 53 - 1],
  uint8: [0, 255],
  uint32: [0, 2 ** 32 - 1],
  NonNegativeInteger: [0, 2 ** 53 - 1],
};
type Instance = {
  contracts: Record<string, Contract>;
  invariants: Record<string, Predicate[]>;
  values: Record<string, unknown>;
};
type Predicate = (...args: unknown[]) => unknown;
interface Contract {
  skip?: string;
  requires: Predicate[];
  ensures: { text: string; before: Predicate[]; test: Predicate }[];
}

/** Builds and recognizes values of the declared types. */
class Values {
  private readonly depth: number[] = [];
  constructor(
    private readonly next: () => number,
    private readonly modules: Map<string, Module>,
    private readonly instances: Map<Module, Instance>,
    private readonly locate: (from: string, name: string) => string | undefined,
    private readonly integral: boolean,
    private readonly mined: { numbers: number[]; strings: string[] },
  ) {}
  pick<T>(items: readonly T[]) {
    return items[Math.floor(this.next() * items.length)]!;
  }
  number(name: string): number {
    const range = ranges[name];
    const roll = this.next();
    const base = this.mined.numbers.length && roll < 0.35 ? this.pick(this.mined.numbers) : undefined;
    let value = base ?? (roll < 0.7 ? Math.floor(this.next() * 8) - 2 : this.pick(range ? integers : floats));
    if (roll > 0.92) value = (this.next() * 2 - 1) * 2 ** Math.floor(this.next() * (range ? 53 : 200));
    if (range) {
      value = Math.trunc(value);
      return value >= range[0] && value <= range[1] ? value : Math.floor(this.next() * 4);
    }
    if (name === 'float32') return Math.fround(value);
    if (name === 'NormalizedFloat') return value >= 0 && value <= 1 ? value : this.next();
    if (name === 'FiniteNumber') return Number.isFinite(value) ? value : 1;
    return value;
  }
  resolve(name: string, source: ts.SourceFile): { node: ts.Node; source: ts.SourceFile } | undefined {
    for (const node of source.statements) {
      if (
        (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isClassDeclaration(node)) &&
        node.name?.text === name
      )
        return { node, source };
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const named = node.importClause?.namedBindings;
        const element = named && ts.isNamedImports(named) && named.elements.find((e) => e.name.text === name);
        const path = element && this.locate(source.fileName, node.moduleSpecifier.text);
        const module = path && [...this.modules.values()].find((m) => path.endsWith(m.id));
        if (module) return this.resolve((element.propertyName ?? element.name).text, module.source);
      }
    }
    for (const node of [...source.statements, source.endOfFileToken])
      for (const doc of node.getChildren(source))
        if (ts.isJSDoc(doc))
          for (const tag of doc.tags ?? [])
            if (ts.isJSDocTypedefTag(tag) && tag.name?.text === name && tag.typeExpression)
              return {
                node: ts.isJSDocTypeExpression(tag.typeExpression) ? tag.typeExpression.type : tag.typeExpression,
                source,
              };
    return undefined;
  }
  instance(declared: ts.ClassDeclaration, source: ts.SourceFile): object {
    // An instance of a subclass is a value of the class too.
    const derived = source.statements.filter(
      (s): s is ts.ClassDeclaration =>
        ts.isClassDeclaration(s) &&
        !!s.name &&
        !!s.heritageClauses?.some((h) => h.types[0]?.expression.getText() === declared.name!.text),
    );
    const cls = derived.length && this.next() < 0.3 ? this.pick(derived) : declared;
    if (this.depth.length > 4) throw new Skip('deep object graph');
    this.depth.push(0);
    try {
      const module = [...this.modules.values()].find((m) => m.source === source)!;
      const Class = this.instances.get(module)!.values[cls.name!.text] as {
        new (...a: unknown[]): object;
        prototype: object;
      };
      const fields = this.fields(cls, source);
      let object: Record<string, unknown>;
      try {
        object = new Class() as Record<string, unknown>;
      } catch {
        object = Object.create(Class.prototype) as Record<string, unknown>;
      }
      for (const [name, make] of fields) {
        const own = Object.getOwnPropertyDescriptor(object, name);
        if (own ? !own.writable : name in object) continue;
        object[name] = make();
      }
      return object;
    } finally {
      this.depth.pop();
    }
  }
  private fields(cls: ts.ClassDeclaration, source: ts.SourceFile) {
    const fields = new Map<string, () => unknown>();
    const base = cls.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
    if (base) {
      const parent = ts.isIdentifier(base) ? this.resolve(base.text, source) : undefined;
      if (!parent || !ts.isClassDeclaration(parent.node)) throw new Skip('unresolved base class');
      for (const [name, make] of this.fields(parent.node, parent.source)) fields.set(name, make);
    }
    const known = new Set(cls.members.filter((m) => !ts.isPropertyDeclaration(m)).map((m) => m.name?.getText()));
    const infer = (type: ts.TypeNode | undefined, value: ts.Expression | undefined) => () => {
      if (type) return this.make(type, source);
      const text = value?.getText() ?? '';
      if (/^(['"`])/.test(text)) return this.pick([...strings, ...this.mined.strings]);
      if (/^(true|false)$/.test(text)) return this.next() < 0.5;
      if (/^-?\d+n$/.test(text)) return BigInt(Math.trunc(this.number('int')));
      if (text === 'null') return null;
      if (value && ts.isNewExpression(value)) {
        const target = this.resolve(value.expression.getText(), source);
        if (target && ts.isClassDeclaration(target.node)) return this.instance(target.node, target.source);
        throw new Skip('field of type ' + value.expression.getText());
      }
      if (text === '[]')
        return Array.from({ length: this.size() }, () => this.number(this.integral ? 'int' : 'number'));
      if (/^[[{]/.test(text)) throw new Skip('container field');
      if (value && ts.isCallExpression(value)) throw new Skip('computed field');
      return this.number(this.integral ? 'int' : 'number');
    };
    for (const m of cls.members) {
      if (
        ts.isPropertyDeclaration(m) &&
        ts.isIdentifier(m.name) &&
        !m.modifiers?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword)
      ) {
        const type = m.type ?? ts.getJSDocType(m);
        // The type of `readonly kind = 'a'` is the literal, as in the member of a union.
        const tag =
          !type &&
          m.initializer &&
          ts.isStringLiteral(m.initializer) &&
          !!(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Readonly) &&
          m.initializer.text;
        fields.set(m.name.text, tag ? () => tag : infer(type, m.initializer));
      }
      if (ts.isConstructorDeclaration(m)) {
        const types = new Map(m.parameters.map((p) => [p.name.getText(), p.type ?? ts.getJSDocType(p)]));
        m.body?.statements.forEach((s) => {
          if (!ts.isExpressionStatement(s) || !ts.isBinaryExpression(s.expression)) return;
          const { left, right } = s.expression;
          if (ts.isPropertyAccessExpression(left) && left.expression.kind === ts.SyntaxKind.ThisKeyword)
            if (!known.has(left.name.text))
              fields.set(left.name.text, infer(ts.getJSDocType(s) ?? types.get(right.getText()), right));
        });
      }
    }
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword) {
        const name = node.name.text;
        const inner = ts.isPropertyAccessExpression(node.parent) || ts.isCallExpression(node.parent);
        if (!known.has(name) && !fields.has(name))
          fields.set(name, () => {
            if (inner) throw new Skip('undeclared object field');
            return this.number(this.integral ? 'int' : 'number');
          });
      }
      ts.forEachChild(node, visit);
    };
    visit(cls);
    return fields;
  }
  make(type: ts.TypeNode, source: ts.SourceFile): unknown {
    if (ts.isParenthesizedTypeNode(type)) return this.make(type.type, source);
    if (ts.isJSDocTypeExpression(type)) return this.make(type.type, source);
    if (ts.isTypeOperatorNode(type)) return this.make(type.type, source);
    if (ts.isUnionTypeNode(type)) return this.make(this.pick(type.types), source);
    if (ts.isArrayTypeNode(type)) return this.array(type.elementType, source);
    if (ts.isLiteralTypeNode(type)) {
      if (type.literal.kind === ts.SyntaxKind.NullKeyword) return null;
      return literal(type.literal);
    }
    if (ts.isTypeLiteralNode(type)) return this.record(type.members, source);
    if (type.kind === ts.SyntaxKind.JSDocTypeLiteral)
      return Object.fromEntries(
        ((type as ts.JSDocTypeLiteral).jsDocPropertyTags ?? []).map((p) => [
          p.name.getText(),
          this.make((p as ts.JSDocPropertyTag).typeExpression!.type, source),
        ]),
      );
    switch (type.kind) {
      case ts.SyntaxKind.NumberKeyword:
        return this.number(this.integral ? 'int' : 'number');
      case ts.SyntaxKind.BooleanKeyword:
        return this.next() < 0.5;
      case ts.SyntaxKind.StringKeyword:
        return (
          this.pick(this.next() < 0.4 ? [...strings, ...this.mined.strings] : strings) +
          (this.next() < 0.2 ? this.pick(strings) : '')
        );
      case ts.SyntaxKind.BigIntKeyword:
        return this.next() < 0.1 ? BigInt(this.pick(integers)) * 10n ** 20n : BigInt(this.number('int'));
      case ts.SyntaxKind.UndefinedKeyword:
        return undefined;
      case ts.SyntaxKind.UnknownKeyword:
      case ts.SyntaxKind.AnyKeyword:
      case ts.SyntaxKind.JSDocAllType:
        return this.pick(anything);
      default:
        break;
    }
    if (ts.isImportTypeNode(type) && type.qualifier) return this.named(type.qualifier.getText(), [], source, true);
    if (ts.isTypeReferenceNode(type)) {
      const parameter = typeParameter(type);
      if (!parameter) return this.named(type.typeName.getText(), type.typeArguments ?? [], source);
      const constraint = ts.getEffectiveConstraintOfTypeParameter(parameter);
      return constraint ? this.make(constraint, source) : this.pick(anything);
    }
    throw new Skip('parameter type ' + type.getText());
  }
  private array(element: ts.TypeNode, source: ts.SourceFile) {
    const made: unknown[] = [];
    for (let left = this.size(); left > 0; left--) {
      // One object can be in an array twice.
      const again = typeof made[0] === 'object' && made[0] && this.next() < 0.3;
      made.push(again ? this.pick(made) : this.make(element, source));
    }
    return made;
  }
  private size() {
    const sizes = this.mined.numbers.filter((n) => Number.isInteger(n) && n >= 0 && n <= 20);
    return sizes.length && this.next() < 0.3 ? this.pick(sizes) : Math.floor(this.next() * 5);
  }
  private record(members: ts.NodeArray<ts.TypeElement>, source: ts.SourceFile) {
    const object: Record<string, unknown> = {};
    for (const m of members) {
      if (!ts.isPropertySignature(m) || !m.type) throw new Skip('record member ' + m.getText());
      const missing = m.questionToken && this.next() < 0.5;
      if (!missing) object[m.name.getText()] = this.make(m.type, source);
      else if (this.next() < 0.5) object[m.name.getText()] = undefined;
    }
    return object;
  }
  private named(name: string, args: readonly ts.TypeNode[], source: ts.SourceFile, imported = false): unknown {
    const local = imported ? undefined : this.resolve(name, source);
    if (local) {
      const { node } = local;
      if (ts.isClassDeclaration(node)) return this.instance(node, local.source);
      if (ts.isInterfaceDeclaration(node)) {
        if (node.heritageClauses) throw new Skip('interface with a base');
        return this.record(node.members, local.source);
      }
      const type = ts.isTypeAliasDeclaration(node) ? node.type : (node as ts.TypeNode);
      const predicate = refinement(local.source, name);
      if (!predicate) return this.make(type, local.source);
      const test = this.instances.get([...this.modules.values()].find((m) => m.source === local.source)!)!.values[
        predicate
      ] as Predicate;
      for (let i = 0; i < 200; i++) {
        const value = this.make(type, local.source);
        if (test(value)) return value;
      }
      throw new Skip('no value of the refined type ' + name);
    }
    if (name in ranges || ['float32', 'float64', 'NormalizedFloat', 'FiniteNumber'].includes(name))
      return this.number(name);
    if (name === 'Date') return new Date(this.pick([this.number('number'), this.next() * 4e12]));
    const [first, second] = args;
    if (first && /^(Readonly)?Array$/.test(name)) return this.array(first, source);
    if (first && name === 'Readonly') return this.make(first, source);
    const entries = (n: number) => Array.from({ length: Math.floor(this.next() * n) });
    if (first && /^(Readonly)?Set$/.test(name)) return new Set(entries(4).map(() => this.make(first, source)));
    if (first && second && /^(Readonly)?Map$/.test(name))
      return new Map(entries(4).map(() => [this.make(first, source), this.make(second, source)]));
    if (name === 'IncreasingBigInt' || name === 'GrowingStep') {
      const step = this.pick([1n, 7n, 10n ** 20n]);
      return (n: bigint) => n + step;
    }
    throw new Skip('parameter type ' + name);
  }
  /** False when a returned value is outside its declared type. */
  valid(value: unknown, type: ts.TypeNode | undefined, source: ts.SourceFile): boolean {
    if (!type) return true;
    if (ts.isParenthesizedTypeNode(type) || ts.isTypeOperatorNode(type)) return this.valid(value, type.type, source);
    if (ts.isUnionTypeNode(type)) return type.types.some((t) => this.valid(value, t, source));
    if (ts.isArrayTypeNode(type))
      return Array.isArray(value) && Array.from(value).every((v) => this.valid(v, type.elementType, source));
    if (type.kind === ts.SyntaxKind.UndefinedKeyword) return value === undefined;
    if (ts.isLiteralTypeNode(type) && type.literal.kind === ts.SyntaxKind.NullKeyword) return value === null;
    if (type.kind === ts.SyntaxKind.NumberKeyword)
      return this.integral ? Number.isSafeInteger(value) : typeof value === 'number';
    if (type.kind === ts.SyntaxKind.BooleanKeyword) return typeof value === 'boolean';
    if (type.kind === ts.SyntaxKind.StringKeyword) return typeof value === 'string';
    if (type.kind === ts.SyntaxKind.BigIntKeyword) return typeof value === 'bigint';
    if (!ts.isTypeReferenceNode(type)) return true;
    const name = type.typeName.getText();
    const local = this.resolve(name, source);
    if (local) return !ts.isTypeAliasDeclaration(local.node) || this.valid(value, local.node.type, local.source);
    const range = ranges[name];
    if (range) return Number.isSafeInteger(value) && (value as number) >= range[0] && (value as number) <= range[1];
    if (name === 'float32') return Object.is(Math.fround(value as number), value);
    if (name === 'FiniteNumber') return Number.isFinite(value);
    if (name === 'NormalizedFloat') return (value as number) >= 0 && (value as number) <= 1;
    return true;
  }
}

/** Values of a type parameter or any type. The objects are the same each time, so that two arguments can be equal. */
const anything: unknown[] = [
  undefined,
  null,
  NaN,
  0,
  -0,
  1,
  '',
  'a',
  true,
  1n,
  {},
  Object.create(null),
  [],
  Symbol('s'),
  () => 0,
  new Date(0),
];

/** The type parameter of an enclosing function that a type names. */
function typeParameter(type: ts.TypeReferenceNode) {
  for (let node: ts.Node = type; node; node = node.parent) {
    const found =
      ts.isFunctionLike(node) &&
      ts.getEffectiveTypeParameterDeclarations(node).find((p) => p.name.text === type.typeName.getText());
    if (found) return found;
  }
}

function literal(node: ts.Node): unknown {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isBigIntLiteral(node)) return BigInt(node.text.slice(0, -1));
  if (ts.isPrefixUnaryExpression(node)) {
    const value = literal(node.operand);
    return typeof value === 'bigint' ? -value : -Number(value);
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  throw new Skip('literal type ' + node.getText());
}

function mine(node: ts.Node, source: ts.SourceFile) {
  const near = node.getFullText();
  const text = near + (near.length < 300 ? source.text.slice(0, 2000) : '');
  const numbers = new Set<number>();
  const texts = new Set<string>();
  for (const [value] of text.matchAll(/\b\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?/g)) {
    const n = Number(value.replaceAll('_', ''));
    for (const x of [n, n + 1, n - 1, -n]) numbers.add(x);
  }
  for (const [value] of text.matchAll(/'[^'\\\n]*'|"[^"\\\n]*"/g)) texts.add(value.slice(1, -1));
  if (near.includes('NaN')) numbers.add(NaN);
  if (near.includes('Infinity')) numbers.add(Infinity).add(-Infinity);
  return { numbers: [...numbers].slice(0, 200), strings: [...texts].slice(0, 100) };
}

const shared: object[] = [
  Math,
  Object,
  Number,
  String,
  Reflect,
  Object.prototype,
  Array.prototype,
  Map.prototype,
  Set.prototype,
  String.prototype,
  Number.prototype,
];
const names = ['Math', 'Object', 'Number', 'String', 'Array', 'Map', 'Set', 'Reflect'];
export const builtins = () => [
  ...shared.map((object) => Object.getOwnPropertyDescriptors(object)),
  Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)!])),
];
/** Undo changes to built-in objects. Returns whether there were any. */
export function restore(saved: ReturnType<typeof builtins>) {
  let changed = false;
  for (const [i, object] of [...shared, globalThis].entries()) {
    const descriptors = saved[i] as Record<PropertyKey, PropertyDescriptor>;
    for (const key of object === globalThis ? names : Reflect.ownKeys(object)) {
      const now = Reflect.getOwnPropertyDescriptor(object, key)!;
      const then = descriptors[key];
      if (then && Object.is(then.value, now.value) && then.get === now.get) continue;
      changed = true;
      if (then) Object.defineProperty(object, key, then);
      else Reflect.deleteProperty(object, key);
    }
  }
  return changed;
}

const limits = /call stack|Invalid string length|Maximum BigInt size|Invalid array length/;

/** Execute every verified function of one successful check. */
export async function replay(checked: Checked, seed = 1, inputs = 60): Promise<Replay> {
  const report: Replay = { replayed: [], skipped: [], failures: [] };
  const packs = !!checked.options?.compilerOptions;
  const modules = new Map<string, Module>();
  const before = builtins();
  const directory = mkdtempSync(join(tmpdir(), 'verifyscript-replay-'));
  function locate(from: string, name: string) {
    const target = resolve(dirname(from), name);
    for (const path of [target, target.replace(/\.js$/, '.ts'), target + '.ts', target + '.js']) {
      const module = modules.get(path);
      if (module) return './' + module.id;
    }
    return undefined;
  }
  const abandon = (reason: string) => {
    for (const name of checked.verified) report.skipped.push({ name, reason });
    return report;
  };
  try {
    for (const [path, text] of Object.entries(checked.files)) {
      const native = path.endsWith('.rts');
      const parsed = native ? parse(path, text) : undefined;
      if (parsed && 'message' in parsed) return abandon('unreadable .rts');
      const kind = path.endsWith('.js') ? ts.ScriptKind.JS : ts.ScriptKind.TS;
      const source = ts.createSourceFile(path, parsed?.text ?? text, ts.ScriptTarget.ES2022, true, kind);
      parsed?.bind(source);
      modules.set(path, { path, id: `m${modules.size}.mjs`, source, targets: functions(source) });
    }
    const instances = new Map<Module, Instance>();
    for (const module of modules.values()) writeFileSync(join(directory, module.id), instrument(module, locate));
    state.active = false;
    state.ticks = 0;
    for (const module of modules.values())
      try {
        const loaded = await import(/* @vite-ignore */ pathToFileURL(join(directory, module.id)).href);
        instances.set(module, { contracts: loaded.$contracts, invariants: loaded.$invariants, values: loaded.$values });
      } catch (error) {
        return abandon('module does not load: ' + String(error).split('\n')[0]!.replaceAll(directory, '').slice(0, 80));
      }
    // Some tests replace a method of Math or Object. That would also break this process.
    if (restore(before)) return abandon('module changes a built-in');
    for (const entry of new Set(checked.verified)) {
      // A name that several files have also gives the end of its path.
      const [, name, file] = /^(\S+)(?: \((.+)\))?$/.exec(entry)!;
      const owners = [...modules.values()].filter(
        (m) => m.targets.some((t) => t.name === name) && (!file || m.path.endsWith(sep + file.replaceAll('/', sep))),
      );
      if (owners.length !== 1) {
        const reason = name.endsWith('.constructor') ? 'constructor' : 'no matching declaration';
        report.skipped.push({ name, reason: owners.length ? 'ambiguous name' : reason });
        continue;
      }
      const module = owners[0]!;
      const target = module.targets.find((t) => t.name === name)!;
      try {
        const result = run(module, target, instances, !!checked.mayThrow?.includes(entry));
        if (typeof result === 'number') report.replayed.push({ name, inputs: result });
        else report.failures.push({ name, file: module.path, packs, ...result });
      } catch (error) {
        if (!(error instanceof Skip)) throw error;
        report.skipped.push({ name, reason: error.message });
      }
    }
    return report;

    function run(module: Module, target: Target, all: Map<Module, Instance>, mayThrow: boolean) {
      const { source } = module;
      const { contracts, values } = all.get(module)!;
      const contract = contracts[target.name]!;
      if (contract.skip) throw new Skip(contract.skip);
      if (target.tags.some((t) => t.tagName.text === 'snapshot')) throw new Skip('@snapshot');
      const numeric = target.tags.find((t) => t.tagName.text === 'numeric');
      const mode = numeric ? ts.getTextOfJSDocComment(numeric.comment)?.trim() : undefined;
      const integral = mode ? mode === 'int' : checked.options?.numericMode === 'safe-integer';
      const next = random(seed);
      const make = new Values(
        next,
        modules,
        all,
        locate,
        integral,
        mine(
          target.fn.parent && ts.isVariableDeclaration(target.fn.parent) ? target.fn.parent.parent.parent : target.fn,
          source,
        ),
      );
      const types = target.fn.parameters.map((p) => p.type ?? ts.getJSDocType(p));
      const resultType = target.fn.type ?? ts.getJSDocReturnType(target.fn);
      const optional = target.fn.parameters.map((p) => !!p.initializer);
      const member = target.cls ? target.name.split('.').at(-1) : undefined;
      const generate = (index: number, self: unknown, args: unknown[]): unknown => {
        if (optional[index] && next() < 0.3) return undefined;
        const type = types[index];
        if (!type) throw new Skip('untyped parameter');
        const value = make.make(type, source);
        // Pass the same object twice now and then.
        const same = [self, ...args].filter(
          (a) =>
            (a &&
              typeof a === 'object' &&
              Object.getPrototypeOf(a) === Object.getPrototypeOf(value ?? 0) &&
              types[index]?.getText() === types[args.indexOf(a)]?.getText()) ||
            (a === self && a && value && Object.getPrototypeOf(a) === Object.getPrototypeOf(value)),
        );
        return same.length && next() < 0.3 ? make.pick(same) : value;
      };
      const invariantsOf = (value: unknown): Predicate[] =>
        [...all.values()].flatMap((instance) =>
          Object.entries(instance.invariants)
            .filter(([name]) => value && typeof value === 'object' && value.constructor === instance.values[name])
            .flatMap(([, tests]) => tests.map((test) => () => test.call(value))),
        );
      const fresh = () => {
        const self = target.cls ? make.instance(target.cls, source) : undefined;
        const args: unknown[] = [];
        for (const index of types.keys()) args.push(generate(index, self, args));
        return { self, args };
      };
      const score = ({ self, args }: ReturnType<typeof fresh>) => {
        state.active = false;
        state.ticks = 0;
        let held = 0;
        const checks: Predicate[] = [...contract.requires, ...[self, ...args].flatMap(invariantsOf)];
        for (const test of checks)
          try {
            if (test.apply(self, args) === true) held++;
          } catch (error) {
            // A helper that exists only for the checker has no meaning here.
            if (error instanceof ReferenceError) throw new Skip('contract helper: ' + error.message);
          }
        return held === checks.length ? Infinity : held;
      };
      let best: { candidate: ReturnType<typeof fresh>; held: number } | undefined;
      let accepted = 0;
      const attempts = types.length || target.cls ? inputs * 40 : 1;
      for (let i = 0; i < attempts && accepted < inputs; i++) {
        let candidate: ReturnType<typeof fresh>;
        if (best && types.length && next() < 0.6) {
          const { self, args } = best.candidate;
          const index = Math.floor(next() * types.length);
          candidate = { self, args: args.with(index, generate(index, self, args.slice(0, index))) };
        } else candidate = fresh();
        const held = score(candidate);
        if (held !== Infinity) {
          if (!best || held >= best.held) best = { candidate, held };
          continue;
        }
        best = undefined;
        accepted++;
        const { self, args } = candidate;
        const call = inspect({ ...(self ? { this: self } : {}), args }, { depth: 5, breakLength: Infinity });
        state.active = false;
        state.ticks = 0;
        const before = contract.ensures.map((c) =>
          c.before.map((f) => {
            try {
              return f.apply(self, args);
            } catch {
              return undefined;
            }
          }),
        );
        let result: unknown;
        // A verified function ends. Large inputs may only be slow, small ones may not.
        const small = !/\d{3}|Infinity|NaN/.test(call) && !/\d{4}|MAX_/.test(target.fn.getText());
        try {
          state.active = true;
          state.error = undefined;
          state.ticks = small ? -5_000_000 : 0;
          if (target.cls) {
            const object = self as Record<string, unknown>;
            if (ts.isSetAccessor(target.fn)) object[member!] = args[0];
            else result = ts.isAccessor(target.fn) ? object[member!] : (object[member!] as Predicate)(...args);
          } else result = (values[target.name] as Predicate)(...args);
          // The code can catch it.
          if (state.error) throw state.error;
        } catch (thrown) {
          const error = state.error ?? thrown;
          if (error instanceof Violation) return { problem: error.message, call };
          if (error === tick.budget || (error instanceof RangeError && limits.test(error.message))) {
            // oxlint-disable-next-line typescript/no-base-to-string -- the thrown value is printed whatever it is
            if (!small || /length|BigInt/.test(String(error))) continue;
            // oxlint-disable-next-line typescript/no-base-to-string -- the thrown value is printed whatever it is
            return { problem: `does not finish: ${String(error)}`, call };
          }
          if ([...modules.values()].some((m) => m.missing)) throw new Skip('missing import');
          state.active = false;
          if (mayThrow && [self, ...args].flatMap(invariantsOf).every((test) => test() === true)) continue;
          return { problem: `throws ${String(error)}`, call };
        } finally {
          state.active = false;
        }
        state.ticks = 0;
        if (!make.valid(result, resultType, source))
          return { problem: `returned ${inspect(result)}, outside ${resultType?.getText()}`, call };
        for (const [k, clause] of contract.ensures.entries()) {
          let value: unknown;
          try {
            value = clause.test.call(self, before[k], result, ...args);
          } catch (error) {
            if (error === tick.budget) continue;
            if (error instanceof ReferenceError) throw new Skip('contract helper: ' + error.message);
            value = error;
          }
          if (value !== true)
            return { problem: `returned ${inspect(result)}, but "${clause.text}" is ${inspect(value)}`, call };
        }
        for (const test of [self, ...args].flatMap(invariantsOf))
          if (test() !== true) return { problem: 'broke the class invariant', call };
      }
      if (!accepted) throw new Skip('no input satisfied the preconditions');
      return accepted;
    }
  } finally {
    restore(before);
    rmSync(directory, { recursive: true, force: true });
  }
}
