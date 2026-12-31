import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { publish } from './publish.mjs';

test('first publication creates an independent badge branch', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ sha: 'tree' })
    .mockResolvedValueOnce({ sha: 'new' });
  await publish('83.33', request);
  const file = request.mock.calls[1][2].tree[0];
  expect(file.path).toBe('verified.svg');
  expect(file.content).toContain('<title>verified: 83%</title>');
  expect(file.content).toContain('fill="#555"');
  expect(file.content).toContain('fill="#ffce36"');
  expect(file.content).toContain('fill="#000">83%</text>');
  expect(request.mock.calls[2][2].parents).toEqual([]);
  expect(request).toHaveBeenLastCalledWith('refs', 'POST', { ref: 'refs/heads/verifyscript-badges', sha: 'new' });
});

test.each([
  ['1.75', '2', 80],
  ['9.50', '10', 87],
  ['99.50', '100', 94],
])('verified coverage rounds %s to %s and fits the digits', async (input, rounded, width) => {
  const request = vi.fn().mockResolvedValue({ object: { sha: 'old' }, tree: { sha: 'base' }, sha: 'new' });
  await publish(input, request);
  const { content } = request.mock.calls[2][2].tree[0];
  expect(content).toContain(`width="${width}" height="20"`);
  expect(content).toContain(`aria-label="verified: ${rounded}%"`);
  expect(content).toContain(`>${rounded}%</text>`);
});

test.each([true, false])('existing badge branch, changed = %s', async (changed) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ object: { sha: 'old' } })
    .mockResolvedValueOnce({ tree: { sha: 'base' } })
    .mockResolvedValueOnce({ sha: changed ? 'tree' : 'base' })
    .mockResolvedValueOnce({ sha: 'new' });
  await publish('0', request);
  expect(request.mock.calls[2][2].base_tree).toBe('base');
  if (!changed) expect(request).toHaveBeenCalledTimes(3);
  else {
    expect(request.mock.calls[3][2].parents).toEqual(['old']);
    expect(request).toHaveBeenLastCalledWith('refs/heads/verifyscript-badges', 'PATCH', { sha: 'new', force: false });
  }
});

test('a second badge has its own label, width and file', async () => {
  const request = vi.fn().mockResolvedValue({ object: { sha: 'old' }, tree: { sha: 'base' }, sha: 'new' });
  await publish('98.99', request, 'Test line coverage', 'coverage.svg');
  const file = request.mock.calls[2][2].tree[0];
  expect(file.path).toBe('coverage.svg');
  expect(file.content).toContain('<title>Test line coverage 98.99%</title>');
  expect(file.content).toContain('width="168"');
});

test('labels and file names cannot inject markup or paths', async () => {
  const request = vi.fn();
  await expect(publish('1', request, '</text>')).rejects.toThrow('label');
  await expect(publish('1', request, 'ok', '../x.svg')).rejects.toThrow('SVG file');
  expect(request).not.toHaveBeenCalled();
});

test('invalid percentages never reach GitHub', async () => {
  const request = vi.fn();
  for (const input of ['', '-1', '100.01', '1</text>', 'NaN'])
    await expect(publish(input, request)).rejects.toThrow('percentage');
  expect(request).not.toHaveBeenCalled();
});

test.each([
  ['workflow_dispatch', 'refs/heads/next', '', true],
  ['workflow_dispatch', 'refs/heads/main', '', false],
  ['workflow_dispatch', 'refs/heads/main', 'main', true],
  ['workflow_dispatch', 'refs/heads/next', 'main', false],
  ['push', 'refs/heads/main', 'main', true],
  ['push', 'refs/heads/next', 'main', false],
  ['push', 'refs/tags/main', 'main', false],
])('%s on %s with branch "%s" publishes: %s', async (kind, ref, branch, publishes) => {
  const event = join(mkdtempSync(join(tmpdir(), 'badge-')), 'event.json');
  writeFileSync(event, JSON.stringify({ repository: { default_branch: 'next' } }));
  const body = { object: { sha: 'old' }, tree: { sha: 'base' }, sha: 'new' };
  const fetch = vi.fn(async () => Response.json(body));
  vi.stubGlobal('fetch', fetch);
  for (const [name, value] of Object.entries({
    GITHUB_EVENT_NAME: kind,
    INPUT_BRANCH: branch,
    GITHUB_EVENT_PATH: event,
    GITHUB_REF: ref,
    INPUT_COVERAGE: '98.99',
    INPUT_LABEL: 'Test line coverage',
    INPUT_FILE: 'coverage.svg',
  }))
    vi.stubEnv(name, value);
  try {
    const run = import('./index.mjs?case=' + [kind, ref, branch].join('-'));
    if (publishes) {
      await run;
      expect(fetch.mock.calls.at(-1)[1].method).toBe('PATCH');
    } else {
      await expect(run).rejects.toThrow('publishing branch');
      expect(fetch).not.toHaveBeenCalled();
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(dirname(event), { recursive: true });
  }
});

test('the action rejects pull requests before calling the API', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubEnv('GITHUB_EVENT_NAME', 'pull_request');
  vi.stubEnv('GITHUB_EVENT_PATH', 'package.json');
  try {
    await expect(import('./index.mjs')).rejects.toThrow('publishing branch');
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
