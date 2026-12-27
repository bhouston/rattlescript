import { verify, type Options } from '../packages/core/src/verify.js';

/** Compiler options that choose the DOM or Node contracts. The ES contracts are always loaded. */
export const dom: Options['compilerOptions'] = { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] };
export const node: Options['compilerOptions'] = { types: ['node'] };
export const platform = { ...dom, ...node };
export const platforms = { es: {}, dom, node };

/** The errors that a declaration file reports when it is part of a check. */
export async function packErrors(path: string) {
  return (await verify(['examples/native/clamp.rts', path])).diagnostics.map((d) => d.message).join('\n');
}
