// Prints the tables of the study from the saved output of run.mjs.
// Usage: node studies/projects/summarize.mjs <project>=<results.json>...
import { readFileSync } from 'node:fs';

const cause = (message) =>
  message
    .split('\n')[0]
    .replace(/^TS\d+ .*/, 'TypeScript error')
    .replace(/String method \S+ is/, 'String method X is')
    .replace(/found (?!an array)\S.*/, 'found T')
    .replace(/callee .*/, 'callee f')
    .replace(/binary operator \S+.*/, 'binary operator X')
    .replace(/suppressions are unsupported in .*/, 'suppressions are unsupported in f')
    .replace(/^\S+ is an imported constant/, 'X is an imported constant')
    .replace(/^\S+ is a built-in object/, 'X is a built-in object')
    .replace(/regular expression .*/, 'regular expression');

const own = new Map();
const rest = new Map();
const add = (causes, diagnostics, project) => {
  for (const message of new Set(diagnostics.map((d) => cause(d.message)))) {
    const projects = causes.get(message) ?? new Map();
    causes.set(message, projects.set(project, (projects.get(project) ?? 0) + 1));
  }
};

for (const argument of process.argv.slice(2)) {
  const [project, path] = argument.split('=');
  const results = JSON.parse(readFileSync(path, 'utf8'));
  const count = (test) => results.filter(test).length;
  const files = new Map(results.map((r) => [r.file, r.control]));
  const controls = [...files.values()];
  console.log(`${project}: ${results.length} functions in ${files.size} files`);
  for (const status of ['verified', 'refuted', 'inconclusive', 'rejected', 'error'])
    console.log(
      `  ${status}: ${count((r) => r.inPlace.status === status)} in place, ` +
        `${count((r) => r.excerpt.status === status)} as an excerpt`,
    );
  const wrong = results.filter((r) => r.wrongInPlace);
  if (wrong.length) {
    const passed = wrong.filter((r) => [r.wrongInPlace, r.wrongExcerpt].some((x) => x.status === 'verified'));
    console.log(`  wrong contracts verified: ${passed.length} ${passed.map((r) => r.name).join(', ')}`);
  }
  console.log(`  files where the control function verifies: ${controls.filter((c) => c.status === 'verified').length}`);
  for (const { excerpt } of results) add(own, excerpt.own ?? [], project);
  for (const c of controls) if (c.status !== 'verified') add(rest, [...(c.file ?? []), ...(c.imports ?? [])], project);
}

function table(title, causes) {
  console.log(`\n${title}`);
  const rows = [...causes].map(([message, projects]) => {
    const counts = [...projects].map(([project, n]) => `${project} ${n}`).join(', ');
    return [[...projects.values()].reduce((a, b) => a + b), `${message} (${counts})`];
  });
  for (const [n, row] of rows.toSorted((a, b) => b[0] - a[0])) console.log(`${String(n).padStart(4)} ${row}`);
}
table('Errors in the function, checked as an excerpt, by number of functions', own);
table('Errors in the rest of the file and its imports, by number of files that stop the control function', rest);
