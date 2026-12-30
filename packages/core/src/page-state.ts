import ts from 'typescript';
import {
  blocks,
  children,
  expressions,
  mapChildren,
  statements,
  type Expr,
  type ExternalMethod,
  type Location,
  type Param,
  type Stmt,
} from '@verifyscript/ir';
import { type Library, packOf } from './library.js';
import type { Lowering, PageChange, Signature } from './lowering.js';
import { givesPromise } from './lower-await.js';
import { fail, location } from './unsupported.js';

// A proof takes the fields of a library object as inputs. Code can change them in two ways. A write such as
// `element.hidden = true` can change every field of the page, also of another object. The drawing state of a canvas,
// which the pack declares with a contract on `set`, changes with a write, with a call of a method such as `restore()`
// and with a call of a checked function that does one of these. Two parameters can be the same object. So after such a
// statement the inputs have any values of their types, except for what the contract of the setter or of the called
// function says. The postconditions read what each return leaves.

type Call = Extract<Expr, { kind: 'call' }>;

/** The objects of `es` and `node`, such as a DataView, are not part of the page. */
const onPage = ({ file }: Library) => !['es', 'node'].includes(packOf(file) ?? '');

const namesIn = (e: Expr): string[] => [
  ...('name' in e && typeof e.name === 'string' ? [e.name] : []),
  ...('guard' in e && e.guard ? e.guard : []),
  ...children(e).flatMap(namesIn),
];

const simple = new Set(['var', 'literal', 'binary', 'unary', 'conditional', 'convert', 'math', 'string']);

/** Forget what each statement can change, once the function is lowered and all its inputs are known. */
export function forgetPage(lowering: Lowering, signature: Signature) {
  const { fn, objects, signatures, declaration } = lowering;
  const inputs = new Map(fn.params.map((p) => [p.name, p]));
  const page = new Set<string>();
  /** The inputs of the drawing state, with the key that the same object has under another name. */
  const state = new Map<string, string>();
  const methods = new Set<ExternalMethod>();
  for (const [path, library] of objects) {
    if (!onPage(library)) continue;
    const add = (name: string) => inputs.has(name) && page.add(name);
    add(path + ' !== null');
    for (const [key, field] of library.fields) {
      const name = path + '.' + key;
      add(name);
      add(name + ' !== null');
      if (field.state && inputs.has(name)) state.set(name, key);
    }
    if ([...library.fields.values()].some((field) => field.state))
      for (const method of library.external.values()) if (method.sort === 'void') methods.add(method);
  }

  const typed = (names: string[], loc: Location) =>
    typeFacts(
      lowering,
      names.map((name) => inputs.get(name)!),
      loc,
    );
  const forget = (names: string[], loc: Location, after: Expr[] = []): Stmt[] =>
    names.length
      ? [{ kind: 'wait', names, kept: [], facts: typed(names, loc), ...(after.length && { after }), loc }]
      : [];
  const changedBy = (change: PageChange) => (change === 'page' ? [...page] : [...state.keys()]);
  const larger = (changes: (PageChange | undefined)[]): PageChange | undefined =>
    changes.includes('page') ? 'page' : changes.find(Boolean);
  const calls = (e: Expr): Call[] => [
    ...(e.kind === 'call' && signatures.get(e.name)?.changes ? [e] : []),
    ...children(e).flatMap(calls),
  ];
  const changeOf = (s: Stmt): PageChange | undefined =>
    larger([
      s.kind === 'wait' || (s.kind === 'external' && lowering.pageWrites.has(s.spec)) ? 'page' : undefined,
      (s.kind === 'assign' && state.has(s.name)) || (s.kind === 'external' && methods.has(s.spec))
        ? 'state'
        : undefined,
      ...expressions(s)
        .flatMap(calls)
        .map((call) => signatures.get(call.name)!.changes),
    ]);
  const refuse = ({ line, column }: Location, message: string): never => {
    const find = (node: ts.Node): ts.Node | undefined => {
      const at = location(node);
      return at.line === line && at.column === column ? node : ts.forEachChild(node, find);
    };
    return fail(find(declaration) ?? declaration, message);
  };

  /** What the contract of a called function says about the inputs that it changed, in terms of the caller. */
  const promised = (call: Call, forgotten: Set<string>, result?: string): Expr[] => {
    const callee = signatures.get(call.name)!.fn;
    const passed = new Map(callee.params.map(({ name }, i) => [name, call.args[i]!]));
    return callee.ensures.flatMap((post) => {
      if (!post.exit) return [];
      let known = true;
      const fixed = (e: Expr): boolean =>
        simple.has(e.kind) &&
        !('name' in e && (e.name === result || forgotten.has(e.name as string))) &&
        children(e).every(fixed);
      const translate = (e: Expr): Expr => {
        // A name that the clause binds could be one of the caller.
        if (!simple.has(e.kind)) known = false;
        if (e.kind === 'var' && e.name === post.result && result) return { ...e, name: result };
        const value = 'name' in e ? passed.get(e.name as string) : undefined;
        // The caller has to find the value under the same name after the call.
        const kept =
          value &&
          (fixed(value) ||
            (value.kind === 'var' && value.name !== result && 'name' in e && post.exit!.includes(e.name as string)));
        if ('name' in e && (e.name === post.result || (value && !(kept && e.kind === 'var')))) known = false;
        return value ? { ...value, loc: e.loc } : mapChildren(e, translate);
      };
      const fact = translate(post.expr);
      return known ? [fact] : [];
    });
  };

  const changed = new Set<string>();
  let change: PageChange | undefined;
  /** Whether a statement of this function changes the page, and not only other code while it waits. */
  let writes = false;
  const visit = (body: Stmt[]): void => {
    for (let i = 0; i < body.length; i++) {
      const s = body[i]!;
      if (s.kind === 'wait') {
        // Other code runs, also if this function uses the object for the first time later.
        const names = [...page].filter((name) => !s.names.includes(name));
        s.names.push(...names);
        s.facts.push(...typed(names, s.loc));
        for (const name of page) changed.add(name);
        change = 'page';
        continue;
      }
      const found = expressions(s).flatMap(calls);
      if (s.kind === 'return' && found.length) {
        if (s.fields || fn.arrayResult || fn.recordResult)
          refuse(s.loc, 'Store the result of this call in a const, and return the const');
        const name = lowering.freshCallbackBinding();
        const { loc, expr, calls: called } = s;
        body.splice(
          i--,
          1,
          { kind: 'const', name, expr, loc, calls: called },
          { ...s, expr: { kind: 'var', name, loc } },
        );
        continue;
      }
      // The body of a loop ends with its update, which is also a list of its own.
      const inner = s.kind === 'while' ? s.body.splice(0, s.body.length - s.update.length) : [];
      const inside = s.kind === 'while' ? [inner, s.update] : blocks(s);
      const thrown = s.kind === 'try' ? larger([...statements(inside.flat())].map(changeOf)) : undefined;
      for (const block of inside) visit(block);
      if (s.kind === 'while') s.body.splice(0, s.body.length, ...inner, ...s.update);
      // A throw can leave a block between a change and the statement that forgets it.
      if (s.kind === 'try' && thrown)
        for (const block of [s.catch, s.finally]) block?.unshift(...forget(changedBy(thrown), s.loc));
      const level = changeOf(s);
      if (!level) continue;
      change = larger([change, level]);
      writes ||= level === 'page';
      // A write to the drawing state gives the field its new value. The same object can have another name.
      const written = s.kind === 'assign' && state.has(s.name) ? s.name : undefined;
      if (written) changed.add(written);
      const names =
        written && !found.length
          ? [...state.keys()].filter((name) => name !== written && state.get(name) === state.get(written))
          : changedBy(level);
      for (const name of names) changed.add(name);
      if (!names.length || s.kind === 'throw') continue;
      const forgotten = new Set(names);
      const [call] = found;
      // JavaScript could read the field before or after the call.
      const reads = (e: Expr): boolean =>
        e !== call && (('name' in e && forgotten.has(e.name as string)) || children(e).some(reads));
      if (call && (found.length > 1 || s.kind === 'while' || expressions(s).some(reads)))
        refuse(
          call.loc,
          `${call.name} can change the page. Store its result in a const before the statement that uses it`,
        );
      if (s.kind === 'if') for (const block of [s.yes, s.else]) block.unshift(...forget(names, s.loc));
      else {
        const result = s.kind === 'const' || s.kind === 'let' || s.kind === 'assign' ? s.name : undefined;
        const after =
          call && !written
            ? promised(
                call,
                forgotten,
                result && s.kind !== 'external' && 'expr' in s && s.expr === call ? result : undefined,
              )
            : [];
        body.splice(++i, 0, ...forget(names, s.loc, after));
      }
    }
  };
  visit(fn.body);
  // No check reads the body of a function with `@trusted`, and its contract does not list what it changes.
  if (fn.trusted && objects.size) {
    change = 'page';
    for (const name of page) changed.add(name);
  }
  signature.changes = change;
  if (!page.size) return;
  // The name stands for the path, which can lead to another object now.
  if (writes)
    for (const [name, path] of lowering.pageNames)
      if (readsThrough(lowering, name, path))
        fail(
          name,
          `This function changes the page, and then ${path} can be another object than ${name.text}. Read the fields into constants before the change, or pass the object as a parameter`,
        );
  // A caller of an async function goes on later, so its contract reads only what the inputs were at the call.
  if (givesPromise(declaration)) return;
  for (const post of fn.ensures) {
    const exit = namesIn(post.expr).filter((name) => changed.has(name));
    if (exit.length) post.exit = [...new Set(exit)];
  }
}

/** Whether a const that names an object is used for more than to write a field of an object that is always there. */
function readsThrough({ checker, declaration, guards }: Lowering, name: ts.Identifier, path: string): boolean {
  const symbol = checker.getSymbolAtLocation(name);
  const reads = (node: ts.Node): boolean => {
    if (!ts.isIdentifier(node) || node === name || checker.getSymbolAtLocation(node) !== symbol)
      return !!ts.forEachChild(node, reads);
    const field = node.parent;
    const write = field.parent;
    return !(
      !guards.get(path)?.length &&
      ts.isPropertyAccessExpression(field) &&
      field.expression === node &&
      ts.isBinaryExpression(write) &&
      write.left === field &&
      write.operatorToken.kind === ts.SyntaxKind.EqualsToken
    );
  };
  return reads(declaration);
}

/** What the types say about the values that inputs have after a change. */
function typeFacts(lowering: Lowering, forgotten: Param[], loc: Location): Expr[] {
  const bounds = forgotten.flatMap(({ name, range }) =>
    range
      ? (['>=', '<='] as const).map((op, i): Expr => ({
          kind: 'binary',
          op,
          left: { kind: 'var', name, loc },
          right: { kind: 'literal', value: i ? range.max : range.min, loc },
          loc,
        }))
      : [],
  );
  return [...bounds, ...lowering.requirements(forgotten)];
}
