// The few Node functions the verifier calls, over an in-memory file map.
// FILES is defined by build.mjs.
/* global FILES */
export const files = new Map(Object.entries(FILES));

export function readFileSync(path) {
  const text = files.get(path);
  if (text === undefined) throw new Error('No such file: ' + path);
  return text;
}

export const sep = '/';
export const isAbsolute = (path) => path.startsWith('/');
export function resolve(...paths) {
  let path = '';
  for (const part of paths) path = isAbsolute(part) ? part : path + '/' + part;
  const parts = [];
  for (const part of path.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return '/' + parts.join('/');
}
export const dirname = (path) => path.slice(0, Math.max(path.lastIndexOf('/'), 1));
export function basename(path, suffix = '') {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
}
export const fileURLToPath = (url) => new URL(url).pathname;

// The playground has one file, which cannot import another.
export const isBuiltin = () => false;

function unavailable() {
  throw new Error('Unavailable in the playground');
}
// Used only for generated tests, incremental sessions, directory arguments and projects.
export {
  unavailable as stripTypeScriptTypes,
  unavailable as join,
  unavailable as relative,
  unavailable as isDeepStrictEqual,
};
