import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const move = `
type Port = { readonly x: number; readonly y: number }
type Route = { readonly id: string; readonly port: Port }
/**
 * @ensures target: result.length === routes.length
 * @ensures implies(routes.length > 0, result[0].id === routes[0].id)
 * @ensures implies(routes.length > 0, Object.is(result[0].port.x, x))
 * @ensures implies(routes.length > 0, Object.is(result[0].port.y, routes[0].port.y))
 */
export function moveAll(routes: readonly Route[], x: number): Route[] {
  return routes.map((route) => ({ ...route, port: { ...route.port, x } }))
}`;
test('copies required fields and applies nested overrides', async () => {
  await expectProofPair({
    source: move,
    name: 'moveAll',
    property: 'result.length === routes.length',
    replacement: 'result.length !== routes.length',
    witness: {},
  });
});

test('a nested override replaces the spread value', async () => {
  const property = 'Object.is(result[0].port.x, x)';
  await expectProofPair({
    source: move.replace(
      '@ensures target: result.length === routes.length',
      '@requires routes.length === 1 && x === 3\n * @ensures target: ' + property,
    ),
    name: 'moveAll',
    property,
    replacement: 'result[0].port.x === 4',
    witness: { x: '3' },
  });
});

test('a mapped spread cannot assume an optional property was copied', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mapped-spread-'));
  try {
    const file = join(dir, 'test.ts');
    writeFileSync(file, move.replace('readonly id:', 'readonly id?:'));
    const report = await verify([file]);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]?.message).toMatch(/Only required scalar fields/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
