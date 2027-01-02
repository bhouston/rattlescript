import { expect, test } from 'vitest';
import { inspect, markdown } from './maintenance.mjs';

const success = { manifest: { sample: { ref: 'pin' } }, date: '2027-01-01T00:00:00Z' };
const now = Date.parse('2027-01-02T00:00:00Z');
const responses = {
  'bhouston/sample': { parent: { owner: { login: 'original' }, full_name: 'original/sample', default_branch: 'main' } },
  'bhouston/sample/branches/verifyscript-contracts': { commit: { sha: 'tip' } },
  'bhouston/sample/compare/pin...original:main?per_page=1': { ahead_by: 7, html_url: 'upstream' },
  'bhouston/sample/compare/pin...tip?per_page=1': { status: 'ahead', html_url: 'branch' },
  'bhouston/sample/contents?ref=pin': [{ name: 'verify.config.js', sha: 'a' }],
  'bhouston/sample/contents?ref=tip': [{ name: 'verify.config.js', sha: 'b' }],
  'bhouston/sample/contents/package.json?ref=pin': {
    content: Buffer.from(JSON.stringify({ devDependencies: { verifyscript: '0.0.26' } })).toString('base64'),
  },
};
const check = (run, date = now) => inspect((path) => responses[path], 'sample', { ref: 'pin' }, '0.0.27', run, date);

test('reports upstream, config, dependency and CI signals separately', () => {
  expect(check(success)).toMatchObject({
    upstreamChanges: 7,
    configChanged: true,
    dependency: 'different pin',
    version: '0.0.26',
    checked: 'recent',
  });
  expect(check(undefined).checked).toBe('no matching run');
  expect(check({ ...success, manifest: { sample: { ref: 'old' } } }).checked).toBe('no matching run');
  expect(check(success, Date.parse('2027-01-10')).checked).toBe('over 7 days ago');
});

test('only recommends fast-forward updates and keeps partial reports visible', () => {
  const row = check(success);
  const summary = markdown({
    latest: '0.0.27',
    success,
    rows: [row, { ...row, name: 'other', status: 'diverged' }, { name: 'missing', error: 'unavailable' }],
  });
  expect(summary).toContain('pnpm studies update sample tip');
  expect(summary).not.toContain('pnpm studies update other');
  expect(summary).toContain('missing | incomplete');
});
