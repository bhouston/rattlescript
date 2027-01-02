import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import projects from './projects.json' with { type: 'json' };

function github(path) {
  return JSON.parse(execFileSync('gh', ['api', 'repos/' + path], { encoding: 'utf8', stdio: 'pipe' }));
}

function readJson(api, path) {
  return JSON.parse(Buffer.from(api(path).content, 'base64').toString('utf8'));
}

function lastSuccess(api, repo) {
  const [run] = api(
    repo + '/actions/workflows/ci.yml/runs?branch=next&event=push&status=success&per_page=1',
  ).workflow_runs;
  if (!run) return;
  try {
    const manifest = readJson(api, repo + '/contents/studies/integration/projects.json?ref=' + run.head_sha);
    return { manifest, date: run.updated_at, url: run.html_url };
  } catch (error) {
    // The last green commit may predate integration checks.
    if (!error.stderr?.includes('HTTP 404')) throw error;
  }
}

export function inspect(api, name, project, latest, success, now) {
  const repo = 'bhouston/' + name;
  const { ref, branch = 'verifyscript-contracts' } = project;
  const { parent } = api(repo);
  const tip = api(repo + '/branches/' + encodeURIComponent(branch)).commit.sha;
  const compare = (head) => api(repo + '/compare/' + ref + '...' + head + '?per_page=1');
  const upstream = compare(parent.owner.login + ':' + encodeURIComponent(parent.default_branch));
  const candidate = compare(tip);
  const configs = (sha) =>
    Object.fromEntries(
      api(repo + '/contents?ref=' + sha)
        .filter((entry) => /^verify(\..+)?\.config\.[cm]?[jt]s$|^verifyscript\.tsconfig\.json$/.test(entry.name))
        .map((entry) => [entry.name, entry.sha]),
    );
  const pkg = readJson(api, repo + '/contents/package.json?ref=' + ref);
  const version = pkg.devDependencies?.verifyscript ?? pkg.dependencies?.verifyscript;
  return {
    name,
    ref,
    branch,
    tip,
    status: candidate.status,
    comparison: candidate.html_url,
    upstream: parent.full_name,
    upstreamChanges: upstream.ahead_by,
    upstreamComparison: upstream.html_url,
    configChanged: tip !== ref && !isDeepStrictEqual(configs(ref), configs(tip)),
    version,
    dependency: !version
      ? 'absent'
      : version === latest
        ? 'current'
        : /^\d+\.\d+\.\d+$/.test(version)
          ? 'different pin'
          : 'check range',
    checked:
      success?.manifest[name]?.ref !== ref
        ? 'no matching run'
        : now - Date.parse(success.date) > 7 * 86400000
          ? 'over 7 days ago'
          : 'recent',
  };
}

export function markdown({ latest, success, rows }) {
  const updates = rows.filter((row) => row.status === 'ahead');
  const lines = [
    '## Integration study maintenance',
    '',
    success
      ? 'Last [successful CI push on next](' + success.url + ') at ' + success.date
      : 'No successful CI push on next with an integration manifest.',
    'CI freshness uses the pinned revision in that run. Upstream counts show commits missing from the pin.',
    'Dependency checks compare the root manifest with VerifyScript ' +
      latest +
      '. Integration tests use the workspace build.',
    '',
    '| Project | Contract branch vs pin | Upstream commits | Root configs | Dependency | CI |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map((row) => {
      if (row.error) return `| ${row.name} | incomplete | — | — | — | — |`;
      const contract = `[${row.status}](${row.comparison})`;
      const upstream = `[${row.upstreamChanges}](${row.upstreamComparison})`;
      const config = row.configChanged ? 'changed' : 'same';
      const dependency = row.dependency === 'different pin' ? row.version + ' (different pin)' : row.dependency;
      return `| ${row.name} | ${contract} | ${upstream} | ${config} | ${dependency} | ${row.checked} |`;
    }),
    '',
  ];
  if (updates.length)
    lines.push(
      'Review these fast-forward candidates together after building the workspace. Each command tests the pin before writing it.',
      '',
      '```sh',
      ...updates.map((row) => 'pnpm studies update ' + row.name + ' ' + row.tip),
      '```',
      '',
    );
  return lines.join('\n');
}

if (import.meta.main) {
  const repo = process.env.GITHUB_REPOSITORY ?? 'bhouston/verifyscript';
  const latest = github(repo + '/releases/latest').tag_name.replace(/^v/, '');
  const success = lastSuccess(github, repo);
  const rows = Object.entries(projects).map(([name, project]) => {
    try {
      return inspect(github, name, project, latest, success, Date.now());
    } catch (error) {
      process.exitCode = 1;
      return { name, error: error.message };
    }
  });
  const report = { latest, success, rows };
  const summary = markdown(report);
  writeFileSync('study-maintenance.json', JSON.stringify(report, null, 2) + '\n');
  writeFileSync('study-maintenance.md', summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log(summary);
}
