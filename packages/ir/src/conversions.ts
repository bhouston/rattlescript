import { children, expressions, isMixed, statements, type Expr, type Fn, type Stmt } from './ir.js';

// Reading an object's toJSON or any of its properties can run arbitrary code.
const serializes = (e: Expr) => e.kind === 'external' && e.spec.name === 'JSON.stringify';

/** Whether a statement converts a value that can be an object, whose own code then runs and can throw. */
export const converts = (s: Stmt): boolean => expressions(s).some(converting);
export const converting = (e: Expr): boolean =>
  serializes(e) || (e.kind === 'coerce' && !e.text && !e.primitive) || children(e).some(converting);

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
  (fixed.has(e.kind) || serializes(e)) &&
  !(e.kind === 'test' && ['defined', 'instanceof'].includes(e.test)) &&
  children(e).every(steady);
const calls = (e: Expr): string[] => [...(e.kind === 'call' ? [e.name] : []), ...children(e).flatMap(calls)];
const steadyContract = ({ requires, ensures, decreases }: Fn) =>
  [...requires, ...ensures.map(({ expr }) => expr), ...(decreases ? [decreases] : [])].every(
    (e) => steady(e) && !calls(e).length,
  );

/**
 * The functions that can run the code of an object in a conversion, such as its `valueOf`, with the parameters that can
 * be that object. The code can change every object, array and variable of a module, so such a function uses none, nor
 * does a function that it calls. Elsewhere, the value of a conversion has to be proved to be no object.
 */
export function conversions(functions: Fn[]): Map<string, Set<string>> {
  const found = new Map<string, { objects: Set<string>; called: string[]; runs: boolean }>();
  for (const fn of functions) {
    if (fn.trusted || fn.spec || fn.lemma || fn.heap || fn.globals || fn.records || fn.functions || fn.callback)
      continue;
    if (fn.arrayResult || fn.recordResult || fn.fields) continue;
    if (fn.params.some(({ sort }) => !isMixed(sort) && !scalars.has(sort))) continue;
    const body = [...statements(fn.body)];
    if (
      !steadyContract(fn) ||
      !body.every((s) => s.kind !== 'write' && s.kind !== 'external' && expressions(s).every(steady))
    )
      continue;
    const set = new Set(body.flatMap((s) => ('name' in s ? s.name : [])));
    const objects = new Set(fn.params.flatMap(({ name, sort }) => (sort === 'unknown' && !set.has(name) ? name : [])));
    const called = body.flatMap((s) => expressions(s).flatMap(calls));
    found.set(fn.name, { objects, called, runs: body.some(converts) });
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
      if (!entry.runs && entry.called.some((callee) => found.get(callee)?.runs)) changed = entry.runs = true;
  }
  return new Map([...found].flatMap(([name, { objects, runs }]) => (runs ? [[name, objects] as const] : [])));
}
const scalars = new Set<string>(['number', 'float64', 'float32', 'bigint', 'boolean', 'string']);
