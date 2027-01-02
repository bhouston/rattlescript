import { basename, dirname, isAbsolute, resolve } from 'node:path';
import ts from 'typescript';

// Every test of a file extension. A file of another kind is not a source file.
// `a.d.css.ts` declares the types of `a.css`.
export const declarationFile = /\.d\.(?:[cm]?ts|[^\\/]+\.ts)$/;
export const assetDeclaration = (path: string) => declarationFile.test(path) && !/\.d\.[cm]?ts$/.test(path);
export const typescriptFile = /(?<!\.d)\.(?:[cm]ts|tsx)$|(?<!\.d|\.d\.[^\\/]+)\.ts$/;
export const erasableFile = /(?<!\.d|\.d\.[^\\/]+)\.[cm]?ts$/;
export const javascriptFile = /\.(?:[cm]?js|jsx)$/;
/** Isolated TypeScript keeps its source name but the runtime projection uses JavaScript semantics. */
export const javascriptSource = (source: ts.SourceFile) =>
  javascriptFile.test(source.fileName) || !!(source.flags & ts.NodeFlags.JavaScriptFile);
export const implementationFile = (path: string) => typescriptFile.test(path) || javascriptFile.test(path);

// Read on first use, because the playground sets up TypeScript's file system after it loads this module.
const standardFiles = new WeakMap<ts.SourceFile, boolean>();
let standardLibrary: string | undefined;
/** Whether TypeScript's own library declares a node. Its folder shows that, so no file of a project can pretend it. */
export function builtIn(node: ts.Node | undefined): boolean {
  if (!node) return false;
  const source = node.getSourceFile();
  const known = standardFiles.get(source);
  if (known !== undefined) return known;
  const path = resolve(source.fileName);
  standardLibrary ??= dirname(resolve(ts.getDefaultLibFilePath({})));
  // The folder also has the declarations of the compiler itself.
  const result = dirname(path) === standardLibrary && /^lib\.(?:.+\.)?d\.ts$/.test(basename(path));
  // A relative name can change meaning if the working directory changes.
  if (isAbsolute(source.fileName)) standardFiles.set(source, result);
  return result;
}

/** Whether TypeScript compiles `source` to `target`. The `jsx` option chooses between .js and .jsx for a .tsx file. */
export function compilesTo(source: string, target: string) {
  const compiled = source.replace(typescriptFile, (extension) => extension.replace('t', 'j'));
  return compiled !== source && (compiled === target || compiled === target + 'x');
}

/** The TypeScript file that compiles to a JavaScript file. */
export const typescriptSource = (script: string) =>
  ['.ts', '.tsx', '.mts', '.cts']
    .map((extension) => script.replace(/\.[cm]?jsx?$/, extension))
    .find((source) => compilesTo(source, script) && ts.sys.fileExists(source));

/** Whether an import names a file by its place, as in `./b`, `..` or `../a/b.js`. */
export const relativePath = (name: string) => /^\.\.?(?:\/|$)/.test(name);

/**
 * What an import path without an extension can mean. Tools differ in the extensions they know and in their order,
 * but all of them look for a file before they look in a folder of the same name.
 */
export function pathCandidates(base: string) {
  const typescript = ['.ts', '.tsx', '.mts', '.cts'];
  const others = ['.js', '.jsx', '.mjs', '.cjs', '.json', '.node', '.wasm'];
  const index = resolve(base, 'index');
  const files = [...typescript, ...others].map((extension) => base + extension);
  const sources = typescript.map((extension) => index + extension);
  const folder = others.map((extension) => index + extension);
  return {
    means: (target: string) => implementationFile(target) && [...files, ...sources, ...folder].includes(target),
    /** The first other file that a tool could load in place of `target`. */
    rival: (target: string, exists: (path: string) => boolean) =>
      [base, ...files, resolve(base, 'package.json'), ...folder, ...(files.includes(target) ? [] : sources)].find(
        (path) => path !== target && exists(path),
      ),
  };
}

/** The paths that an import can mean. Node and bundlers read a URL, so `./c.js?x`, `./c.js#x` and `./c%2Ejs` load `./c.js`. */
export function urlPaths(name: string): string[] {
  const path = name.replace(/(?!^)[?#].*$/s, '');
  const paths = new Set([name, path]);
  try {
    paths.add(decodeURIComponent(path));
  } catch {
    // This is no URL, so only a tool that reads the text as it is can load it.
  }
  return [...paths];
}

/** The file that an import such as `#c`, an alias or the name of the own package loads. Libraries are left out. */
export function ownModule(name: string, from: string, given?: ts.CompilerOptions): string | undefined {
  if (relativePath(name) || name.startsWith('/')) return;
  for (const path of urlPaths(name))
    for (const moduleResolution of [ts.ModuleResolutionKind.NodeNext, ts.ModuleResolutionKind.Bundler]) {
      const options = { ...given, moduleResolution, allowJs: true };
      const { resolvedModule } = ts.resolveModuleName(path, resolve(from), options, ts.sys);
      if (resolvedModule && !resolvedModule.isExternalLibraryImport)
        return resolvedModule.resolvedFileName.replace(/\.d\.([mc]?)ts$/, '.$1js');
    }
}

/**
 * Why the files of a package can be part of the checked code: it has the name of the nearest `package.json`, or its
 * folder in `node_modules` is a link to another folder, as in a workspace. The package need not be built.
 */
export function packageProblem(name: string, from: string): string | undefined {
  const parts = name.split('/').slice(0, name.startsWith('@') ? 2 : 1);
  const config = ts.findConfigFile(dirname(from), (path) => ts.sys.fileExists(path), 'package.json');
  const own = config && ts.parseConfigFileTextToJson(config, ts.sys.readFile(config) ?? '').config?.name;
  if (own === parts.join('/')) return ownPackage(name);
  const folder = ts.findConfigFile(
    dirname(from),
    (path) => ts.sys.directoryExists(path),
    `node_modules/${parts.join('/')}`,
  );
  const real = folder && (ts.sys.realpath?.(folder) ?? folder);
  if (real && !/[\\/]node_modules[\\/]/.test(real))
    return `Cannot import '${name}' with --isolated: it is a link to ${real}, whose files can be checked too. Check the project without --isolated`;
}

export const ownPackage = (name: string) =>
  `Cannot import '${name}': this is the package being checked. Import it by its relative path, so that it is checked`;

/** A literal package subpath to JavaScript with no choice of runtime files. */
export function packageScript(from: string, name: string): string | undefined {
  const match = /^((?:@[\w.-]+\/)?[\w-][\w.-]*)\/([\w.-]+\.m?js)$/.exec(name);
  if (!match || packageProblem(name, from)) return;
  const folder = ts.findConfigFile(dirname(from), (path) => ts.sys.directoryExists(path), 'node_modules/' + match[1]);
  if (!folder) return;
  const manifest = resolve(folder, 'package.json');
  const text = ts.sys.readFile(manifest);
  if (!text) return;
  const { config, error } = ts.parseConfigFileTextToJson(manifest, text);
  if (error || config?.name !== match[1] || config.type !== 'module' || config.exports !== undefined) return;
  const path = resolve(folder, match[2]!);
  if (ts.sys.fileExists(path) && !mapped(path)) return path;
}

/** The scripts that an import such as `./c.js?x` in the file `from` can load. TypeScript finds no file for it. */
export function urlScripts(name: string, from: string, options: ts.CompilerOptions): string[] {
  const [, ...paths] = urlPaths(name);
  const files =
    relativePath(name) || name.startsWith('/')
      ? paths.flatMap((path) => sourceCandidates(resolve(dirname(from), path)))
      : paths.length
        ? [ownModule(name, from, options) ?? []].flat()
        : [];
  return files.map((path) => resolve(path)).filter((path) => implementationFile(path) && ts.sys.fileExists(path));
}

/** Every path of a source file that an import of `path` can mean, for some tool. */
export function sourceCandidates(path: string): string[] {
  const extensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
  const names = [path, path.replace(/\.[mc]?jsx?$/, ''), resolve(path, 'index')];
  return [path, ...names.flatMap((name) => extensions.map((ext) => name + ext))].filter(implementationFile);
}

/**
 * The JavaScript file that a relative import in the file `from` loads. A path without an extension must have one meaning
 * for every tool. A file named with its extension need not exist. If only the TypeScript source of that file exists, the
 * result is the path of its JavaScript form. Node reads the characters of a URL in a path.
 */
export function importedScript(from: string, name: string, stripped?: ReadonlyMap<string, string>): string | undefined {
  if (!relativePath(name) || /[%?#\\]/.test(name)) return;
  const path = resolve(dirname(from), name);
  // Use only explicit runtime inputs. Never trust a declaration or choose between rival implementations.
  if (stripped?.size && stripped.has(path)) return mapped(path) ? undefined : path;
  if (javascriptFile.test(name)) {
    const source = ts.sys.fileExists(path) ? undefined : typescriptSource(path);
    if (!source) return path;
    // A compiler can choose .ts or .tsx for the same .js specifier.
    if (source.endsWith('.ts') && ts.sys.fileExists(source + 'x')) return;
    if (stripped?.has(source)) return mapped(source) ? undefined : source;
    // Ordinary class projections use the synthetic path a.ts.js. A real file there
    // must never stand in for the source of an import of a.js.
    const generated = source + '.js';
    return ts.sys.fileExists(generated) ? undefined : generated;
  }
  if (stripped?.size) {
    const paths = pathCandidates(path);
    for (const source of stripped.keys()) {
      if (paths.means(source))
        return !paths.rival(source, (file) => ts.sys.fileExists(file)) && !mapped(source) ? source : undefined;
    }
  }
  const target = [path, resolve(path, 'index')]
    .flatMap((stem) => ['.js', '.jsx', '.mjs', '.cjs'].map((extension) => stem + extension))
    .find((file) => ts.sys.fileExists(file));
  return target && !pathCandidates(path).rival(target, (file) => ts.sys.fileExists(file)) ? target : undefined;
}

/**
 * The JavaScript file that a relative import in the file `from` loads although TypeScript finds the declaration file
 * beside it, as in a published package. The declarations of a package and those without a script stay as they are.
 */
export function describedScript(found: ts.ResolvedModule | undefined, from: string, name: string): string | undefined {
  if (!found || found.isExternalLibraryImport || declarationFile.test(from)) return;
  const declaration = resolve(found.resolvedFileName);
  if (!declarationFile.test(declaration)) return;
  const script = importedScript(from, name);
  const beside = script?.replace(/\.([cm]?)jsx?$/, '.d.$1ts') === declaration;
  return beside && ts.sys.fileExists(script!) ? script : undefined;
}

// The files that are accepted as not code: shaders, styles, images, fonts, audio, video and plain text. A bundler can
// load any other file as a script, whatever its extension.
export const assetExtension = new RegExp(
  `\\.(?:${[
    'frag vert comp geom tesc tese glsl wgsl hlsl metal',
    'css scss sass less styl',
    'png jpg jpeg gif webp avif bmp ico tif tiff ktx ktx2 dds basis hdr exr',
    'woff woff2 ttf otf eot',
    'mp3 wav ogg oga m4a aac flac opus',
    'mp4 webm ogv mov m4v',
    'txt csv tsv',
  ]
    .join(' ')
    .replaceAll(' ', '|')})$`,
  'i',
);

// Many imports share the same ancestors. A new checker must see edits to their package maps.
const packageMaps = new WeakMap<ts.TypeChecker, Map<string, ReturnType<typeof readMaps>>>();

function readMaps(manifest: string) {
  if (!ts.sys.fileExists(manifest)) return [];
  const json = ts.parseConfigFileTextToJson(manifest, ts.sys.readFile(manifest) ?? '').config;
  return ['browser', 'react-native', 'alias'].flatMap((field) => {
    const map = json?.[field];
    return map && typeof map === 'object' ? Object.keys(map).map((key) => ({ field, key })) : [];
  });
}

/** The package map that can replace a file or its compiled output when a bundler loads it. */
export function mapped(path: string, checker?: ts.TypeChecker): string | undefined {
  let cache = checker && packageMaps.get(checker);
  if (checker && !cache) packageMaps.set(checker, (cache = new Map()));
  // A nearer package.json can set only options, so check every parent folder.
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const manifest = resolve(dir, 'package.json');
    const entries = cache?.get(manifest) ?? readMaps(manifest);
    cache?.set(manifest, entries);
    for (const { field, key } of entries) {
      // A bare key such as "fs" names a package. Keep treating any matching asset name as possible code.
      if (implementationFile(path) && !relativePath(key)) continue;
      const file = resolve(dir, key);
      if (file === path || compilesTo(path, file)) return `${field} in ${manifest} maps '${key}'`;
    }
    if (dir === dirname(dir)) return;
  }
}

/**
 * The file that is not code and that a relative import in the file `from` loads through a bundler, such as `./a.frag` or
 * `./a.css?raw`. A path that can also lead to code, or to a file that does not exist, has none.
 */
export function assetFile(from: string, name: string, extension = assetExtension): string | undefined {
  const [given] = name.split('?') as [string];
  if (!relativePath(name) || /[%#!\\]/.test(name) || !extension.test(given)) return;
  const path = resolve(dirname(from), given);
  const exists = (file: string) => ts.sys.fileExists(file);
  const scripts = [...sourceCandidates(path), path + '.es6', path + '.es'];
  const real = ts.sys.realpath?.(path) ?? path;
  if (!exists(path) || !extension.test(real) || scripts.some(exists) || [path, real].some((file) => mapped(file)))
    return;
  return path;
}

const methodMark = '#methods';
/**
 * The file name in the locations of methods lowered from the source itself. An isolated check rewrites the
 * other declarations of that file, so a position in the same file can mean the source or the rewritten text.
 */
export const methodFile = (path: string) => (path.endsWith(methodMark) ? path : path + methodMark);
/** The path of the source that {@link methodFile} names, or undefined for any other file. */
export const sourceOfMethod = (path: string) =>
  path.endsWith(methodMark) ? path.slice(0, -methodMark.length) : undefined;

export const extensionOf = (path: string) => /\.\w+$/.exec(path)?.[0];

/** Runtime project files whose writes can affect proofs. */
export const isImplementation = (program: ts.Program) => (source: ts.SourceFile) =>
  !source.isDeclarationFile &&
  !program.isSourceFileFromExternalLibrary(source) &&
  !/[\\/]annotations\.ts$/.test(source.fileName);
