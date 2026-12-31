import { readFileSync } from 'node:fs';
import { publish } from './publish.mjs';

const {
  GITHUB_EVENT_NAME,
  GITHUB_EVENT_PATH,
  GITHUB_REF,
  GITHUB_REPOSITORY,
  GITHUB_API_URL,
  INPUT_BRANCH,
  INPUT_COVERAGE,
  INPUT_LABEL,
  INPUT_FILE,
  INPUT_TOKEN,
} = process.env;
const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8'));
if (
  !['push', 'workflow_dispatch'].includes(GITHUB_EVENT_NAME) ||
  GITHUB_REF !== 'refs/heads/' + (INPUT_BRANCH || event.repository.default_branch) ||
  event.deleted
)
  throw new Error('Publish only from pushes to the publishing branch or manual runs on it');

const request = async (path, method = 'GET', body) => {
  const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/git/${path}`, {
    method,
    headers: { Authorization: 'Bearer ' + INPUT_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (response.status === 404 && path.startsWith('ref/')) return;
  if (!response.ok)
    throw new Error(
      `GitHub returned ${response.status} for ${method} ${path}. Check contents write access and branch rules.`,
    );
  return response.json();
};
await publish(INPUT_COVERAGE, request, INPUT_LABEL, INPUT_FILE);
