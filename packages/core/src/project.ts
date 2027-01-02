import { basename, dirname, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { loadsNothing } from './module-scope.js';
import { proofImport } from './proof-imports.js';
import { anything } from './declared-sorts.js';
import * as helpers from './annotations.js';
import { snapshotCall } from './entry-value.js';
import { markers } from './emit.js';
import {
  builtIn,
  compilesTo,
  declarationFile,
  describedScript,
  extensionOf,
  javascriptFile,
  pathCandidates,
  typescriptFile,
  ownPackage,
} from './extensions.js';
// oxlint-disable-next-line import/no-cycle -- the verifier stages call each other; breaking the cycle needs a redesign
import { annotate, withoutExamples } from './jsdoc.js';
import { globalTypes, knownNumericType } from './jsdoc-numeric.js';
import { platformFile } from './library.js';
import { hasContractTag } from './contract-expression.js';

// `include` patterns also match .vts files.
const extraFileExtensions = [{ extension: '.vts', isMixedContent: false, scriptKind: ts.ScriptKind.Deferred }];

// Used when no tsconfig.json applies.
const defaults: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  types: [],
  lib: ['lib.es2022.d.ts'],
  jsx: ts.JsxEmit.ReactJSX,
};

// Options that choose declarations and resolve imports, and one that keeps undefined in types such as Required<T>.
// Nothing else is read from a project, so a new or loose option can never weaken a check.
const honoured = [
  'target',
  'lib',
  'types',
  'typeRoots',
  'module',
  'moduleResolution',
  'moduleSuffixes',
  'baseUrl',
  'paths',
  'rootDirs',
  'customConditions',
  'resolvePackageJsonExports',
  'resolvePackageJsonImports',
  'preserveSymlinks',
  'jsx',
  'jsxFactory',
  'jsxFragmentFactory',
  'jsxImportSource',
  'reactNamespace',
  'allowArbitraryExtensions',
  'allowImportingTsExtensions',
  'rewriteRelativeImportExtensions',
  'exactOptionalPropertyTypes',
  'configFilePath',
  // Set by TypeScript's parser. Paths are relative to it.
  'pathsBasePath',
];

/** The options of one checker run. A proof relies on every fixed option. */
export function checkerOptions(project: ts.CompilerOptions = {}): ts.CompilerOptions {
  const chosen = Object.fromEntries(
    honoured.flatMap((key) => (project[key] === undefined ? [] : [[key, project[key]]])),
  );
  return {
    // A tsconfig.json that omits an option gets the default of tsc. Before TypeScript 6, that was every type package.
    ...(chosen.configFilePath ? { types: ['*'] } : defaults),
    ...chosen,
    strict: true,
    allowJs: true,
    checkJs: true,
    noEmit: true,
    // A library function that a checked file imports is checked too.
    skipLibCheck: false,
    libReplacement: false,
    // TypeScript 6 gives errors for options that projects with an older version can use.
    ignoreDeprecations: '6.0',
    moduleDetection: ts.ModuleDetectionKind.Force,
  };
}

/** The bundled packs that describe the platform types selected by `lib` and `types`. */
export function platformPacks(project: ts.CompilerOptions = {}): string[] {
  const options = checkerOptions(project);
  const libs = options.lib ?? [ts.getDefaultLibFileName(options)];
  const types = ts.getAutomaticTypeDirectiveNames(options, ts.sys);
  return [
    'es',
    // The default library of every target includes the DOM.
    ...(libs.some((name) => /^lib\.(?:dom\.|es6\.|.+\.full\.)?d\.ts$/.test(name)) ? ['dom'] : []),
    ...(types.includes('node') ? ['node'] : []),
  ];
}

/** Where to find a project and which of its files to return. All settings are optional. */
export interface ProjectSettings {
  /** A tsconfig.json, or a folder that contains one, as in `tsc --project`. Set false with explicit isolated files to omit tsconfig discovery. */
  project?: string | false;
  /** Overrides `lib`, in the form of `tsc --lib`, such as `es2022,dom`. */
  lib?: string;
  /** Overrides `types`, in the form of `tsc --types`, such as `node`. */
  types?: string;
  /** Return only the `.vts` files, or only the JavaScript files: `.js`, `.mjs`, `.cjs` and `.jsx`. */
  only?: '.js' | '.vts';
}

/** Files and options read by {@link loadProject}. */
export interface Project {
  /** Files to check, followed by the declaration files of the project. */
  files: string[];
  /** Options for {@link Options.compilerOptions}. */
  compilerOptions: ts.CompilerOptions;
  /** Project files that were left out because they have no contracts or another extension, without the `tests`. */
  skipped: string[];
  /**
   * Files without contracts that are tests by their name: `.test.` or `.spec.` before the extension, or a folder `test`,
   * `tests`, `__tests__` or `__mocks__` in the project. They are assumed not to run together with the program.
   */
  tests: string[];
  /** The tsconfig.json and every file it extends. Empty when no project applies. */
  configFiles: string[];
}

const testFile = /(?:^|[\\/])(?:tests?|__tests__|__mocks__)[\\/]|\.(?:test|spec)\.\w+$/;

const describe = (errors: readonly ts.Diagnostic[]) =>
  ts
    .formatDiagnostics(errors, {
      getCurrentDirectory: () => process.cwd(),
      getCanonicalFileName: (name) => name,
      getNewLine: () => '\n',
    })
    .trimEnd();

/**
 * Whether a file states a contract or uses a contract helper or numeric type. {@link loadProject} leaves out the others.
 *
 * @param file - Path of a source file.
 */
export function hasContract(file: string): boolean {
  if (file.endsWith('.vts')) return true;
  const written = ts.sys.readFile(file) ?? '';
  const text = withoutExamples(ts.createSourceFile(file, written, ts.ScriptTarget.ES2022, true)) ?? written;
  // A misspelled or misplaced tag also counts, so that it is reported.
  if (annotate(file, text)) return true;
  if (!/@(?:verifyscript|snapshot|reads|writes|preserves|requires|ensures|invariant)\b/.test(text)) return false;
  return ts
    .createSourceFile(file, text, ts.ScriptTarget.ES2022, true)
    .statements.some(
      (node) =>
        (ts.isClassDeclaration(node) && hasContractTag(node)) ||
        (ts.isImportDeclaration(node) &&
          ts.isStringLiteral(node.moduleSpecifier) &&
          node.moduleSpecifier.text === '@verifyscript/core' &&
          !!node.importClause?.namedBindings &&
          ts.isNamedImports(node.importClause.namedBindings) &&
          node.importClause.namedBindings.elements.some((e) => markers.has((e.propertyName ?? e.name).text))),
    );
}

// Suggest a nearby package without making it part of the check.
function projectHint(config: string) {
  const [candidate] = ts.sys.readDirectory(
    dirname(config),
    ['.json'],
    ['**/node_modules', '**/dist', '**/build'],
    ['*/tsconfig.json', '*/*/tsconfig.json'],
    3,
  );
  const example = candidate ? ' For example, vsc check --project ' + relative(process.cwd(), dirname(candidate)) : '';
  return '\nUse --project to select a package folder or tsconfig.json.' + example;
}

function read(path: string, overrides: ts.CompilerOptions, named: boolean) {
  const errors: ts.Diagnostic[] = [];
  const parsed = ts.getParsedCommandLineOfConfigFile(
    process.platform === 'win32' ? path.replaceAll('\\', '/') : path,
    overrides,
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (error) => errors.push(error) },
    undefined,
    undefined,
    extraFileExtensions,
  );
  // An empty file list does not matter when the files are named.
  errors.push(
    ...(parsed ? ts.getConfigFileParsingDiagnostics(parsed) : []).filter(
      (e) => !named || (e.code !== 18002 && e.code !== 18003),
    ),
  );
  if (errors.length) {
    const empty = errors.every((e) => e.code === 18002 || e.code === 18003);
    throw new Error(describe(errors) + (empty ? projectHint(path) : ''));
  }
  return parsed!;
}

/** The referenced projects of a tsconfig.json that has no files of its own. */
function references({ fileNames, projectReferences = [] }: ts.ParsedCommandLine): string[] {
  return fileNames.length ? [] : projectReferences.map((reference) => ts.resolveProjectReferencePath(reference));
}

function locate(files: string[], project: string | undefined): string | undefined {
  if (project !== undefined) {
    if (files.length) throw new Error("Option 'project' cannot be mixed with source files on a command line");
    const path = resolve(project);
    if (!ts.sys.directoryExists(path)) {
      if (!ts.sys.fileExists(path)) throw new Error(`The specified path does not exist: '${project}'`);
      return path;
    }
    const config = join(path, 'tsconfig.json');
    if (!ts.sys.fileExists(config))
      throw new Error(`Cannot find a tsconfig.json file at the specified directory: '${project}'`);
    return config;
  }
  const find = (directory: string) => ts.findConfigFile(directory, (candidate) => ts.sys.fileExists(candidate));
  if (!files.length) {
    const config = find(process.cwd());
    if (!config) throw new Error('Name the files to check, or add a tsconfig.json to check a project');
    return config;
  }
  const owner = (file: string) => {
    const config = find(dirname(resolve(file)));
    if (!config) return;
    const others = references(read(config, {}, true));
    // Editors also look for the file in the projects that an empty one references.
    return (
      others.find((path) => read(path, {}, true).fileNames.some((name) => resolve(name) === resolve(file))) ?? config
    );
  };
  const configs = new Map(files.map((file) => [owner(file), file]));
  if (configs.size > 1)
    throw new Error(
      'These files belong to different projects. Check each project separately:\n' +
        [...configs].map(([config, file]) => `  ${file}: ${config ?? 'no tsconfig.json'}`).join('\n'),
    );
  return [...configs.keys()][0];
}

/**
 * Read the tsconfig.json that applies, as TypeScript does.
 *
 * Without files, this is the nearest one from the working directory upwards, and the project
 * decides which files to check. With files, it is the nearest one from their folder upwards,
 * and supplies the compiler options and declaration files only.
 *
 * @param files - Files to check. Leave it empty to check the project.
 * @param settings - Overrides from the command line.
 * @returns The files and options to pass to {@link verify}.
 * @throws Error for an invalid configuration, or for files that belong to different projects.
 * @example
 * ```ts
 * import { loadProject, verify } from '@verifyscript/core';
 *
 * const { files, compilerOptions, skipped } = loadProject();
 * const report = await verify(files, { compilerOptions, otherFiles: skipped });
 * ```
 */
export function loadProject(files: string[] = [], settings: ProjectSettings = {}): Project {
  const flags = (['lib', 'types'] as const).flatMap((name) =>
    settings[name] === undefined ? [] : ['--' + name, settings[name]],
  );
  const { options: overrides, errors } = ts.parseCommandLine(flags);
  if (errors.length) throw new Error(describe(errors));
  if (settings.project === false && (!files.length || settings.only !== '.js'))
    throw new Error('project: false requires explicit isolated files');
  const config = settings.project === false ? undefined : locate(files, settings.project);
  if (!config) return { files, compilerOptions: overrides, skipped: [], tests: [], configFiles: [] };
  const parsed = read(config, overrides, files.length > 0);
  const others = references(parsed);
  if (others.length)
    throw new Error(
      `${relative(process.cwd(), config)} only references other projects. Check each one with --project: ` +
        others.map((path) => relative(process.cwd(), path)).join(', '),
    );
  const { configFile, ...compilerOptions } = parsed.options;
  const configFiles = [config, ...((configFile as ts.TsConfigSourceFile).extendedSourceFiles ?? [])].map((path) =>
    resolve(path),
  );
  const names = parsed.fileNames.map((name) => resolve(name));
  const declarations = names.filter((name) => declarationFile.test(name));
  if (files.length) return { files: [...files, ...declarations], compilerOptions, skipped: [], tests: [], configFiles };
  const checked: string[] = [];
  const skipped: string[] = [];
  const tests: string[] = [];
  for (const name of names) {
    if (declarationFile.test(name)) continue;
    const wanted = settings.only === '.js' ? javascriptFile.test(name) : name.endsWith(settings.only ?? '');
    const contract = hasContract(name);
    const test = testFile.test(relative(dirname(config), name));
    (contract && wanted ? checked : !contract && test ? tests : skipped).push(name);
  }
  const left = skipped.length + tests.length;
  if (!checked.length)
    throw new Error(
      `No ${settings.only ? settings.only + ' ' : ''}file with contracts in ${relative(process.cwd(), config)}. ` +
        `It includes ${left} source file${left === 1 ? '' : 's'}` +
        (left ? '' : projectHint(config)),
    );
  return { files: [...checked, ...declarations], compilerOptions, skipped, tests, configFiles };
}

const core = '@verifyscript/core';

// A package manager links a workspace dependency into node_modules. Only an explicit
// source export in a different local package can join the consumer's dependency graph.
export function workspaceExport(specifier: ts.StringLiteralLike, target: string, host: ts.CompilerHost) {
  if (!ts.isImportDeclaration(specifier.parent)) return;
  const from = specifier.getSourceFile().fileName;
  if (
    !typescriptFile.test(from) ||
    !typescriptFile.test(target) ||
    declarationFile.test(target) ||
    /[\\/]node_modules[\\/]/.test(from + '/' + target) ||
    !ts.sys.realpath
  )
    return;
  const name = specifier.text;
  const pkg = /^((?:@[\w.-]+\/)?[\w-][\w.-]*)(?:\/[\w-][\w.-]*)*$/.exec(name)?.[1];
  if (!pkg || isBuiltin(name)) return;
  const readManifest = (path: string) => {
    const { config, error } = ts.parseConfigFileTextToJson(path, host.readFile(path) ?? '');
    if (!error && !config?.browser && !config?.alias && !config?.['react-native']) return config;
  };
  const manifest = ts.findConfigFile(dirname(from), (path) => host.fileExists(path), 'package.json');
  if (!manifest) return;
  const consumer = readManifest(manifest);
  const version = consumer?.dependencies?.[pkg];
  if (!consumer?.name || consumer.name === pkg || typeof version !== 'string' || !version.startsWith('workspace:'))
    return;
  const link = ts.findConfigFile(dirname(from), (path) => ts.sys.directoryExists(path), 'node_modules/' + pkg);
  if (!link) return;
  const folder = ts.sys.realpath(link);
  if (/[\\/]node_modules[\\/]/.test(folder)) return;
  const provider = readManifest(join(folder, 'package.json'));
  const entry = provider?.exports?.['.' + name.slice(pkg.length)];
  if (
    provider?.name !== pkg ||
    typeof entry !== 'string' ||
    !/^\.\/[\w./-]+\.ts$/.test(entry) ||
    entry.split('/').includes('..') ||
    resolve(folder, entry) !== resolve(target)
  )
    return;
  if (resolve(ts.sys.realpath(target)) !== resolve(target)) return;
  return join(folder, 'tsconfig.json');
}

// Both sides share one checker. Compare the settings that affect resolution and proof types.
// The consumer supplies the ambient packages. The provider contributes no extra roots.
export function workspaceSettings(project: string, target: string, options: ts.CompilerOptions): string | undefined {
  if (typeof options.configFilePath !== 'string') return 'The consumer needs a tsconfig.json';
  try {
    const provider = read(project, {}, true);
    if (!provider.fileNames.some((name) => resolve(name) === resolve(target)))
      return 'The project does not include this file';
    const consumer = read(options.configFilePath, {}, true);
    const keys = [
      ...honoured.filter((key) => key !== 'types' && key !== 'configFilePath'),
      'strict',
      'strictNullChecks',
      'strictFunctionTypes',
      'verbatimModuleSyntax',
      'noUncheckedIndexedAccess',
      'useDefineForClassFields',
    ];
    const conflict = keys.find((key) => !isDeepStrictEqual(provider.options[key], consumer.options[key]));
    if (conflict) return `Compiler option '${conflict}' differs from ${options.configFilePath}`;
  } catch (error) {
    return String(error);
  }
  return;
}

/**
 * Resolve imports as TypeScript does, except that this package always means the running verifier and an
 * import between .vts files always means the checked source. No project setting can replace either.
 * An import that loads a script means the script, not the declaration file beside it, so that its code is checked.
 */
export function resolveImports(
  host: ts.CompilerHost,
  options: ts.CompilerOptions,
  native: ReadonlyMap<string, unknown>,
) {
  const annotations = fileURLToPath(new URL('./annotations', import.meta.url));
  const api = fileURLToPath(new URL('../dist/index.d.ts', import.meta.url));
  // The full declaration graph includes the verifier itself. Load it only for callers of the API.
  function needsApi(source: ts.SourceFile) {
    let needed = false;
    for (const node of source.statements) {
      if (
        !ts.isImportDeclaration(node) ||
        !ts.isStringLiteral(node.moduleSpecifier) ||
        node.moduleSpecifier.text !== core
      )
        continue;
      const bindings = node.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      // methodContracts adds this private marker. The method checker loads only the direct
      // module, so it needs the numeric declarations themselves, even beside an API import.
      if (bindings.elements.some((specifier) => specifier.name.text === snapshotCall)) return false;
      needed ||= bindings.elements.some((specifier) => {
        const name = (specifier.propertyName ?? specifier.name).text;
        return !Object.hasOwn(helpers, name) && !knownNumericType(name) && !markers.has(name);
      });
    }
    return needed;
  }
  const found = (path: string, extension: ts.Extension) => ({
    resolvedModule: { resolvedFileName: path.replaceAll('\\', '/'), extension },
  });
  const cache = ts.createModuleResolutionCache(
    host.getCurrentDirectory(),
    (name) => host.getCanonicalFileName(name),
    options,
  );
  // Without it, TypeScript reads the package.json again for each file of a package, and keeps every copy.
  host.getModuleResolutionCache = () => cache;
  host.resolveModuleNameLiterals = (literals, from, redirected, _, source) =>
    literals.map((literal) => {
      if (
        literal.text === core &&
        needsApi(source) &&
        host.fileExists(api) &&
        withoutAliases(literal, source, options, host)
      )
        return found(api, ts.Extension.Dts);
      if (literal.text === core)
        return host.fileExists(annotations + '.d.ts')
          ? found(annotations + '.d.ts', ts.Extension.Dts)
          : found(annotations + '.ts', ts.Extension.Ts);
      const proof = resolve(dirname(from), literal.text + '.ts');
      if ((native.has(resolve(from)) || proofImport(literal.parent)) && native.has(proof))
        return found(proof, ts.Extension.Ts);
      const mode = ts.getModeForUsageLocation(source, literal, options);
      const resolved = ts.resolveModuleName(literal.text, from, options, host, cache, redirected, mode);
      const sourceFile = resolved.resolvedModule;
      if (
        sourceFile?.isExternalLibraryImport &&
        !aliasPaths(literal.text, options).length &&
        workspaceExport(literal, sourceFile.resolvedFileName, host) &&
        withoutAliases(literal, source, options, host) === sourceFile.resolvedFileName
      )
        return { ...resolved, resolvedModule: { ...sourceFile, isExternalLibraryImport: false } };
      const script = describedScript(resolved.resolvedModule, from, literal.text);
      // TypeScript keeps one file for all imports of a name. Without one that loads code, only the types matter.
      const { imports } = source as ts.SourceFile & { imports: readonly ts.StringLiteralLike[] };
      const loads = script && imports.some(({ text, parent }) => text === literal.text && !loadsNothing(parent, false));
      return loads ? found(script, extensionOf(script) as ts.Extension) : resolved;
    });
  host.resolveTypeReferenceDirectiveReferences = (references, from, redirected, _, source) =>
    references.map((reference) => {
      const name = typeof reference === 'string' ? reference : reference.fileName;
      if (name === core + '/jsdoc')
        return { resolvedTypeReferenceDirective: { primary: true, resolvedFileName: globalTypes } };
      const mode =
        typeof reference === 'string' ? undefined : ts.getModeForFileReference(reference, source?.impliedNodeFormat);
      return ts.resolveTypeReferenceDirective(name, from, options, host, redirected, undefined, mode);
    });
}

/** The file that an import means to a tool that ignores `paths` and `baseUrl`, as Node.js does. */
export function withoutAliases(
  specifier: ts.StringLiteralLike,
  source: ts.SourceFile,
  options: ts.CompilerOptions,
  host: ts.CompilerHost,
) {
  const plain = { ...options, paths: undefined, baseUrl: undefined };
  const mode = ts.getModeForUsageLocation(source, specifier, options);
  return ts.resolveModuleName(specifier.text, source.fileName, plain, host, undefined, undefined, mode).resolvedModule
    ?.resolvedFileName;
}

/** The paths that `paths` and `baseUrl` give a name, in the order in which tools try them. */
// oxlint-disable-next-line typescript/no-deprecated -- a project can still use baseUrl
function aliasPaths(name: string, { paths = {}, baseUrl, pathsBasePath }: ts.CompilerOptions): string[] {
  const matches = (pattern: string) => {
    const [before, after] = pattern.split('*') as [string, string?];
    if (after === undefined) return name === pattern;
    return name.length >= before.length + after.length && name.startsWith(before) && name.endsWith(after);
  };
  // As in TypeScript, an exact name wins, and then the longest text before the star.
  const rank = (pattern: string) => (pattern.includes('*') ? pattern.indexOf('*') : Infinity);
  const [best] = Object.keys(paths)
    .filter(matches)
    .toSorted((a, b) => rank(b) - rank(a));
  const [before = '', after = ''] = best?.split('*') ?? [];
  const star = name.slice(before.length, name.length - after.length);
  const root = baseUrl ?? (pathsBasePath as string | undefined) ?? '';
  return [
    ...(best === undefined ? [] : paths[best]!).map((path) =>
      resolve(
        root,
        path.replace('*', () => star),
      ),
    ),
    ...(baseUrl === undefined ? [] : [resolve(baseUrl, name)]),
  ];
}

/** The files that a package.json names for its folder. Tools differ in the fields that they read. */
function entryPoints(path: string): unknown[] {
  const leaves = (value: unknown): unknown[] =>
    value && typeof value === 'object'
      ? Object.entries(value).flatMap(([key, inner]) => (key === 'types' ? [] : leaves(inner)))
      : [value];
  const json = ts.parseConfigFileTextToJson(path, ts.sys.readFile(path) ?? '').config ?? {};
  const main = json.exports?.['.'] ?? json.exports;
  return [json.main, json.module, json.browser, main].filter((value) => value !== undefined).flatMap(leaves);
}

// A literal local entry must name exactly the file being checked. A condition, wildcard or
// extension substitution could select a different implementation when the program runs.
function localImport(name: string, source: ts.SourceFile, target: string, host: ts.CompilerHost) {
  if (!/^#[\w./-]+$/.test(name)) return false;
  const manifest = ts.findConfigFile(dirname(source.fileName), (path) => host.fileExists(path), 'package.json');
  if (!manifest) return false;
  const { config, error } = ts.parseConfigFileTextToJson(manifest, host.readFile(manifest) ?? '');
  const path = config?.imports?.[name];
  if (error || typeof path !== 'string' || !/^\.\/[\w./-]+$/.test(path) || path.split('/').includes('..')) return false;
  if (['browser', 'react-native', 'alias'].some((key) => config[key]?.[name] !== undefined)) return false;
  return resolve(dirname(manifest), path) === resolve(target);
}

/**
 * Explain why an import that is not relative may load another file than the one TypeScript reads.
 * `paths` and `baseUrl` only describe what a bundler does, so a name that also resolves without
 * them, or for which another tool can find a second file, is ambiguous.
 */
export function aliasProblem(
  specifier: ts.StringLiteral,
  source: ts.SourceFile,
  target: string,
  options: ts.CompilerOptions,
  host: ts.CompilerHost,
): string | undefined {
  const name = specifier.text;
  const direct = isBuiltin(name) ? 'a Node.js module' : withoutAliases(specifier, source, options, host);
  if (
    direct === target &&
    !aliasPaths(name, options).length &&
    (localImport(name, source, target, host) || workspaceExport(specifier, target, host))
  )
    return;
  if (direct)
    return direct === target ? ownPackage(name) : `Ambiguous import. Without paths and baseUrl, '${name}' is ${direct}`;
  const stem = target.replace(/\.\w+$/, '');
  const exact = typescriptFile.test(name) && extensionOf(name) === extensionOf(target);
  const rival = ['.js', '.ts', '.mjs', '.cjs', '.jsx', '.tsx', '.mts', '.cts']
    .map((extension) => stem + extension)
    .find((path) => path !== target && !exact && host.fileExists(path));
  const ambiguous = (other: string) => `Ambiguous import. '${name}' can mean ${target} or ${other}`;
  if (rival) return ambiguous(rival);
  const file = resolve(target);
  const means = (path: string) => path === file || compilesTo(file, path) || pathCandidates(path).means(file);
  const loads = (path: string) =>
    means(path) && !pathCandidates(path).rival(file, (candidate) => ts.sys.fileExists(candidate));
  for (const path of aliasPaths(name, options)) {
    const entries = entryPoints(join(path, 'package.json'));
    const agrees = entries.every((entry) => typeof entry === 'string' && loads(resolve(path, entry)));
    // Every tool finds a .js file before the folder. A package.json matters only if it names another file.
    const harmless = (candidate: string) =>
      dirname(candidate) === path && (file === path + '.js' || (agrees && basename(candidate) === 'package.json'));
    const other = pathCandidates(path).rival(file, (candidate) => !harmless(candidate) && ts.sys.fileExists(candidate));
    if (other) return ambiguous(other);
    if (means(path) || (entries.length && agrees)) return;
  }
  return `Ambiguous import. '${name}' means ${target} only through package.json or moduleSuffixes. Name that file in the import`;
}

// Methods that TypeScript itself looks up, for `for...of` and `await`, without a name in the source.
const implicitMethods = new Set(['next', 'return', 'throw', 'then']);

/**
 * Whether an added overload is `isArray(x: any): x is readonly unknown[]`, or the same with elements of type any. The
 * built-in function decides that for every value, and this declaration says nothing else about the elements.
 */
function weakerArrayTest(node: ts.Declaration, checker: ts.TypeChecker): boolean {
  if (!ts.isMethodSignature(node) || node.name.getText() !== 'isArray') return false;
  if (node.questionToken || node.typeParameters || node.parameters.length !== 1) return false;
  const [value] = node.parameters;
  const { type } = node;
  if (!value?.type || value.dotDotDotToken || value.questionToken || !type || !ts.isTypePredicateNode(type))
    return false;
  if (type.assertsModifier || !type.type || type.parameterName.getText() !== value.name.getText()) return false;
  const array = checker.getTypeFromTypeNode(type.type);
  return (
    anything(checker.getTypeFromTypeNode(value.type)) &&
    checker.isArrayType(array) &&
    checker.getTypeArguments(array as ts.TypeReference).every(anything)
  );
}

/**
 * Find declarations that change what the checker assumes about the platform or about this package.
 * TypeScript merges global declarations, and a later one can take precedence. An added overload of a
 * method that no contract pack describes goes to `overloads`, because only its uses are affected.
 */
export function redeclarations(
  program: ts.Program,
  bundled: readonly string[],
  contracts: boolean,
  overloads: Set<ts.Declaration>,
): ts.Node[] {
  const checker = program.getTypeChecker();
  const found: ts.Node[] = [];
  const files = program.getSourceFiles();
  const own = (file: ts.SourceFile) => !platformFile(file) && !bundled.includes(resolve(file.fileName));
  const foreign = (node: ts.Node) => own(node.getSourceFile());
  const standard = (node: ts.Node) => /[\\/]lib\.(?:es|decorators)[^\\/]*$/.test(node.getSourceFile().fileName);
  for (const file of files)
    for (const node of file.statements)
      if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name) && node.name.text === core) found.push(node);
  const augments = (file: ts.SourceFile) => file.statements.some((s) => s.flags & ts.NodeFlags.GlobalAugmentation);
  if (found.length || !files.some((file) => own(file) && (file.isDeclarationFile || augments(file)))) return found;
  // Packs that are not approved count too, because the verifier still models their types.
  const described = new Set(
    bundled.flatMap((path) =>
      [...(ts.sys.readFile(path) ?? '').matchAll(/^interface (\w+)/gm)].map(([, name]) => name),
    ),
  );
  const scope = files.find(builtIn);
  const kinds = ts.SymbolFlags.Interface | ts.SymbolFlags.Function | ts.SymbolFlags.Type;
  for (const symbol of scope ? checker.getSymbolsInScope(scope, kinds) : []) {
    const declarations = symbol.declarations ?? [];
    const added = declarations.filter(foreign);
    if (!added.length) continue;
    // Contracts read these names as numeric types.
    if (contracts && knownNumericType(symbol.name))
      found.push(...added.filter((node) => resolve(node.getSourceFile().fileName) !== globalTypes));
    if (!declarations.some(standard)) continue;
    if (symbol.flags & ts.SymbolFlags.Function) found.push(...added);
    // The member table does not hold names such as `[Symbol.iterator]`, which `for...of` uses.
    for (const node of added.filter(ts.isInterfaceDeclaration))
      found.push(
        ...node.members.filter(
          ({ name }) => name && ts.isComputedPropertyName(name) && /^Symbol\b/.test(name.expression.getText()),
        ),
      );
    symbol.members?.forEach((member) => {
      if (member.flags & ts.SymbolFlags.TypeParameter || !member.declarations?.some(standard)) return;
      for (const node of member.declarations.filter(foreign)) {
        if (symbol.name === 'ArrayConstructor' && weakerArrayTest(node, checker)) continue;
        const overload =
          member.flags & ts.SymbolFlags.Method &&
          ts.isMethodSignature(node) &&
          ts.isIdentifier(node.name) &&
          !node.questionToken &&
          !implicitMethods.has(node.name.text) &&
          !described.has(symbol.name);
        if (overload) overloads.add(node);
        else found.push(node);
      }
    });
  }
  return found;
}
