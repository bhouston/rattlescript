import type { Permissions, FieldAccess, MethodFields } from './field-access.js';
import { resolve } from 'node:path';
import ts from 'typescript';
import {
  dependencies,
  declaredName,
  isArray,
  type Location,
  type NumericAssumptions,
  type TrustedDeclaration,
} from '@verifyscript/ir';
import { sourceOfMethod } from './extensions.js';
import type { CheckedSignature, Signature } from './lowering.js';
import type { Libraries } from './library.js';
import { instanceFields } from './records.js';
import { tagValues } from './tagged-unions.js';

export function numericAssumptions(policy: Signature['policy']): NumericAssumptions {
  return {
    numericMode: policy.mixed ? 'mixed' : policy.floating ? 'float64' : 'safe-integer',
    defaultNumber: policy.defaultSort === 'number' ? 'safe-integer' : 'float64',
  };
}

/** Conservative inventory of inputs to a successful proof, including transitive dependencies. */
export interface Assumptions extends Location, NumericAssumptions {
  /** Assumed accuracy of first-quadrant sin and cos and of asin and acos on [0, 1]. */
  inverseTrig?: {
    /** Runtime and version named by the caller. */
    implementation: string;
    /** Maximum absolute error relative to each real function, with angles in radians. */
    maxAbsError: number;
  };
  /** Additional runtime accuracy assumption for Math.sin and Math.cos, with input in radians. */
  smallAngleTrig?: {
    /** Runtime and version named by the caller. */
    implementation: string;
    /** Largest absolute argument in radians covered by the assumption. */
    maxAbsInput: number;
    /** Maximum absolute error relative to the real sine or cosine. */
    maxAbsError: number;
  };
  /** All consumers of exported regular expressions are present and use static ES module imports. */
  closedRegexImports?: true;
  /** All consumers of exported readonly sets and maps are supplied and use static ES imports. */
  closedCollectionImports?: true;
  /** All consumers of exported default helper objects are present and use static ES module imports. */
  closedHelperImports?: true;
  /** Assume other modules cannot replace built-ins through their parameters. */
  assumeStableGlobals?: true;
  /** Assume parameters in unrelated modules do not alias checked instances. */
  assumeNoExternalAliasing?: true;
  /** Verified function or method. */
  name: string;
  /** Class fields that supply record inputs to this function or functions it calls. */
  instanceFields?: string[];
  /** Global objects whose properties must be ordinary writable data with their declared types. */
  globalObjects?: string[];
  /** Ordinary writable global array with the native push method. */
  nativeQueuePush?: string;
  /** Whole-module analysis or an isolated JavaScript projection. */
  scope: 'module' | 'isolated';
  /** Lowered input names and types, including any density and stability assumptions. */
  parameters: {
    /** Name in the lowered function signature. */
    name: string;
    /** Internal type, such as bigint or float64. */
    sort: string;
    /** Additional type predicate required on entry. */
    refinement?: string;
    /** For a field that only some members of a union have: when it exists. */
    when?: string;
    /** Array indices must all be present. */
    dense?: true;
    /** Array contents must remain unchanged during the call. */
    stable?: true;
  }[];
  /** Receiver and argument accesses when isolated analysis can track them. */
  fields?: FieldAccess[];
  /** Declared field access and callback permissions. */
  permissions?: Permissions;
  /** Reachable function names, including indirect dependencies. */
  callees: string[];
  /** External declarations and functions with `@trusted` used by this function or its callees. */
  trusted: TrustedDeclaration[];
}

// Keep the declaration text alongside the location. A range or byte order
// edit can change the meaning of an existing proof without changing its JS.
export function declarationIndex(sources: ts.SourceFile[]) {
  const index = new Map<string, TrustedDeclaration>();
  for (const source of sources) {
    for (const node of source.statements) {
      if (!ts.isInterfaceDeclaration(node)) continue;
      const elements = ts.getJSDocTags(node)[0];
      if (elements) {
        const name = node.name.text + '.[index]';
        const { line, character } = source.getLineAndCharacterOfPosition(elements.getStart(source));
        index.set(name, {
          name,
          file: source.fileName,
          line: line + 1,
          column: character + 1,
          declaration: elements.getText(source).trim(),
        });
      }
      for (const member of node.members) {
        const indexed = ts.isIndexSignatureDeclaration(member);
        const name = node.name.text + '.' + (indexed ? '[index]' : (member.name as ts.Identifier).text);
        const { line, character } = source.getLineAndCharacterOfPosition(member.getStart(source));
        const tag = indexed ? elements?.getText(source).trim() : undefined;
        const text = (tag ? tag + '\n' : '') + member.getFullText(source).trim();
        // A field with both `get` and `set` has two declarations.
        const other = ts.isAccessor(member) && index.get(name);
        const declaration = other ? other.declaration + '\n' + text : text;
        index.set(name, { name, file: source.fileName, line: line + 1, column: character + 1, declaration });
      }
    }
  }
  return index;
}

export function collectAssumptions(
  verified: string[],
  signatures: Map<string, CheckedSignature>,
  libs: Libraries,
  index: ReturnType<typeof declarationIndex>,
  projected: boolean,
  usage?: Map<string, MethodFields>,
): Assumptions[] {
  const types = new Map([...libs].map(([name, lib]) => [lib, name]));
  const direct = new Map<
    string,
    { trusted: Set<string>; calls: string[]; instances: string[]; page: string | undefined }
  >();
  // The methods that no pack declares, such as the `parse` of a schema.
  const others = new Map<string, TrustedDeclaration>();
  // A verified method runs the bodies of its expanded callees, so their inputs are its inputs too. A linked
  // function is in the report of another pass.
  const expanded = [...signatures]
    .filter(([, { fn }]) => fn.expanded || fn.overrides || fn.linked)
    .map(([name]) => name);
  for (const name of [...verified, ...expanded]) {
    const { fn, objects } = signatures.get(name)!;
    const trusted = new Set<string>();
    // Every range becomes a premise at function entry, even for a field
    // that the implementation never reads explicitly.
    for (const [path, lib] of objects) {
      for (const field of lib.fields.keys()) trusted.add(types.get(lib) + '.' + field);
      // The field that holds a nested object also states its type.
      const dot = path.lastIndexOf('.');
      if (dot > 0) trusted.add(types.get(objects.get(path.slice(0, dot))!) + path.slice(dot));
    }
    const calls = dependencies(fn, (expr) => {
      if (expr.kind === 'literal' && expr.intrinsic) trusted.add(expr.intrinsic);
      // `objectValue` has no name, because its new value assumes nothing.
      if (expr.kind === 'external' && expr.spec.name) trusted.add(expr.spec.name);
      if (expr.kind === 'external' && expr.spec.declaration) others.set(expr.spec.name, expr.spec.declaration);
      if (expr.kind === 'read') {
        const lib = objects.get(expr.name)!;
        const owner = types.get(lib);
        if (expr.method !== 'indexed read') trusted.add(owner + '.' + expr.method);
        if (lib.elements && (expr.method === 'indexed read' || expr.spec.encoding)) trusted.add(owner + '.[index]');
      }
      if (expr.kind === 'math') {
        const owner = expr.method.startsWith('is') ? 'NumberConstructor' : 'Math';
        if (libs.get(owner)?.intrinsics?.has(expr.method)) trusted.add(owner + '.' + expr.method);
      }
    });
    const own = [];
    for (const callee of [...calls.keys(), ...(fn.passes ?? []).map((given) => given.name)])
      if (signatures.get(callee)!.trusted) trusted.add(callee);
      else own.push(callee);
    const instances = fn.records?.flatMap((record) => instanceFields(record.sort)) ?? [];
    direct.set(name, { trusted, calls: own, instances, page: fn.page });
  }

  return verified.map((name) => {
    const { fn, policy, nativeQueuePush } = signatures.get(name)!;
    const trusted = new Set<string>();
    const instances = new Set<string>();
    const globals = new Set<string>();
    const reachable = new Set([name]);
    for (const target of reachable) {
      const use = direct.get(target);
      // A function that is only passed by name can have a contract that does not hold.
      if (!use) continue;
      if (use.page) globals.add(use.page);
      for (const field of use.instances) instances.add(field);
      for (const key of use.trusted) trusted.add(key);
      for (const callee of use.calls) reachable.add(callee);
    }
    reachable.delete(name);
    const used = usage?.get(resolve(sourceOfMethod(fn.loc.file) ?? fn.loc.file));
    const fields = used?.get(declaredName(name));
    const permissions = used?.permissions?.get(declaredName(name));
    return {
      ...fn.loc,
      ...(fields && { fields }),
      ...(permissions && { permissions }),
      ...(nativeQueuePush && { nativeQueuePush }),
      ...(instances.size && { instanceFields: [...instances].toSorted() }),
      ...(globals.size && { globalObjects: [...globals].toSorted() }),
      name,
      scope: projected ? 'isolated' : 'module',
      ...numericAssumptions(policy),
      parameters: [
        ...(fn.callback
          ? [
              {
                name: fn.callback,
                sort: fn.callbackContract?.name ?? (fn.callbackContext ? 'GrowingStep<T>' : 'IncreasingBigInt'),
              },
            ]
          : []),
        ...Object.entries(fn.functions ?? {}).map(([parameter, { promise, asyncIterable, sort }]) => ({
          name: parameter,
          sort: promise ? 'promise' : asyncIterable ? `AsyncIterable<${sort}>` : 'pure function',
        })),
        ...fn.params.map(({ name: parameter, sort, refinement, when, cases }) => ({
          name: parameter,
          ...(refinement && { refinement }),
          ...(cases && {
            refinement: cases.map((one) => `${one.refinement} if ${one.when.tag} is ${tagValues(one.when)}`).join(', '),
          }),
          ...(when && { when: `${when.tag} is ${tagValues(when)}` }),
          sort: fn.rowInputs?.includes(parameter) ? 'float64[][]' : sort,
          ...(isArray(sort) && { dense: true as const, stable: true as const }),
        })),
        ...(fn.page ? fn.heap! : []).map(({ name: property, sort, refinement }) => ({
          name: `${fn.page}.${property}`,
          sort,
          ...(refinement && { refinement }),
        })),
        ...(fn.callbackContext ? [{ name: fn.callbackContext, sort: 'T' }] : []),
      ],
      callees: [
        ...new Set(
          [...reachable].flatMap((callee) => {
            const { expanded: runs, overrides } = signatures.get(callee)!.fn;
            return runs ? [] : (overrides ?? callee);
          }),
        ),
      ].toSorted(),
      trusted: [...trusted].toSorted().map((key) => {
        const entry = index.get(key) ?? signatures.get(key)?.trusted ?? others.get(key);
        if (!entry) throw new Error('Missing trusted declaration ' + key);
        return entry;
      }),
    };
  });
}
