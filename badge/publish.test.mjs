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
  expect(file.content).toContain('RattleScript verified 83.33%');
  expect(request.mock.calls[2][2].parents).toEqual([]);
  expect(request).toHaveBeenLastCalledWith('refs', 'POST', { ref: 'refs/heads/rattlescript-badges', sha: 'new' });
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
    expect(request).toHaveBeenLastCalledWith('refs/heads/rattlescript-badges', 'PATCH', { sha: 'new', force: false });
  }
});

test('invalid percentages never reach GitHub', async () => {
  const request = vi.fn();
  for (const input of ['', '-1', '100.01', '1</text>', 'NaN'])
    await expect(publish(input, request)).rejects.toThrow('percentage');
  expect(request).not.toHaveBeenCalled();
});

test('the action rejects pull requests before calling the API', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubEnv('GITHUB_EVENT_NAME', 'pull_request');
  vi.stubEnv('GITHUB_EVENT_PATH', 'package.json');
  try {
    await expect(import('./index.mjs')).rejects.toThrow('default branch');
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
