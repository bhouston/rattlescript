import { children, expressions, isMixed, statements, type Expr, type Fn, type Stmt } from './ir.js';

// Reading an object's toJSON or any of its properties can run arbitrary code.
const serializes = (e: Expr) => e.kind === 'external' && e.spec.name === 'JSON.stringify';

/** Whether a statement converts a value that can be an object, whose own code then runs and can throw. */
export const converts = (s: Stmt): boolean => expressions(s).some(converting);
export const converting = (e: Expr): boolean =>
  serializes(e) || (e.kind === 'coerce' && !e.text && !e.primitive) || children(e).some(converting);

/** A callback may change state when called or converted to text. */
export const functionEffect = (e: Expr): boolean =>
  e.kind === 'external' && !!e.spec.calculated && (e.spec.name === 'String' || e.spec.name === '#effectCallback');
const runsFunction = (e: Expr): boolean => functionEffect(e) || children(e).some(runsFunction);

/** What cannot see a change that other code makes. A new kind of expression has to be added here on purpose. */
const fixed = new Set<Expr['kind']>([
  'literal',
  'var',
  'convert',
  'coerce',
  'test',
  'unary',
  'binary',
  'conditional',
  'binding',
  'math',
  'string',
  'call',
]);
const steady = (e: Expr): boolean =>
  (fixed.has(e.kind) || functionEffect(e) || serializes(e)) &&
  !(e.kind === 'test' && ['defined', 'instanceof'].includes(e.test)) &&
  children(e).every(steady);
const calls = (e: Expr): string[] => [...(e.kind === 'call' ? [e.name] : []), ...children(e).flatMap(calls)];
const steadyContract = ({ requires, ensures, decreases }: Fn) =>
  [...requires, ...ensures.map(({ expr }) => expr), ...(decreases ? [decreases] : [])].every(
    (e) => steady(e) && !calls(e).length,
  );

export interface Conversions {
  /** Parameters that may be objects with a custom conversion. */
  objects: Set<string>;
  /** This function or a callee invokes an effectful callback or converts a function to text. */
  callback: boolean;
}

/**
 * The functions that can run the code of an object in a conversion, such as its `valueOf`, with the parameters that can
 * be that object. The code can change every object, array and variable of a module, so such a function uses none, nor
 * does a function that it calls. Elsewhere, the value of a conversion has to be proved to be no object.
 */
export function conversions(functions: Fn[]): Map<string, Conversions> {
  const terminal = new Map<string, Conversions>();
  const found = new Map<string, Conversions & { called: string[]; runs: boolean }>();
  for (const fn of functions) {
    if (fn.trusted || fn.spec || fn.lemma || fn.heap || fn.globals || fn.records || fn.callback) continue;
    if (fn.arrayResult || fn.recordResult || fn.fields) continue;
    if (fn.params.some(({ sort }) => !isMixed(sort) && !scalars.has(sort))) continue;
    const body = [...statements(fn.body)];
    // An initial instanceof guard can return a platform exception field before any conversion.
    // The fallback can then run user code because no later observation depends on the guard.
    // Keep these functions out of the transitive set: a caller could convert before calling one.
    const [guard, last] = fn.body;
    if (
      !fn.functions &&
      fn.body.length === 2 &&
      guard?.kind === 'if' &&
      guard.test.kind === 'test' &&
      guard.test.test === 'instanceof' &&
      guard.test.operand?.kind === 'var' &&
      !guard.else.length &&
      guard.yes.length === 1 &&
      guard.yes[0]?.kind === 'return' &&
      guard.yes[0].expr.kind === 'binding' &&
      guard.yes[0].expr.body.kind === 'apply' &&
      guard.yes[0].expr.body.name === '#Error.message' &&
      last?.kind === 'return' &&
      steady(last.expr) &&
      converts(last) &&
      steadyContract(fn) &&
      body.every((s) => expressions(s).every((e) => calls(e).length === 0))
    )
      terminal.set(fn.name, {
        objects: new Set(fn.params.filter((p) => p.sort === 'unknown').map((p) => p.name)),
        callback: false,
      });
    if (
      !steadyContract(fn) ||
      !body.every((s) => s.kind !== 'write' && s.kind !== 'external' && expressions(s).every(steady))
    )
      continue;
    const callback = body.some((s) => expressions(s).some(runsFunction));
    const set = new Set(body.flatMap((s) => ('name' in s ? s.name : [])));
    // A function parameter permits its own conversion or effectful call. Keep the existing restriction on unknown arguments.
    const objects = new Set(
      fn.functions ? [] : fn.params.flatMap(({ name, sort }) => (sort === 'unknown' && !set.has(name) ? name : [])),
    );
    const called = body.flatMap((s) => expressions(s).flatMap(calls));
    found.set(fn.name, { objects, called, runs: !fn.functions && body.some(converts), callback });
  }
  const trusted = new Set(functions.flatMap((fn) => (fn.trusted && steadyContract(fn) ? fn.name : [])));
  for (let size = -1; size !== found.size;) {
    ({ size } = found);
    for (const [name, { called }] of found)
      if (!called.every((callee) => trusted.has(callee) || found.has(callee))) found.delete(name);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const entry of found.values())
      for (const effect of ['runs', 'callback'] as const)
        if (!entry[effect] && entry.called.some((callee) => found.get(callee)?.[effect]))
          changed = entry[effect] = true;
  }
  for (const [name, entry] of found) if (entry.runs || entry.callback) terminal.set(name, entry);
  return terminal;
}
const scalars = new Set<string>(['number', 'float64', 'float32', 'bigint', 'boolean', 'string']);
