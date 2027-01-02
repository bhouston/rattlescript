import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Reduced calculations from packages/docs/docs/case-studies. Keep both bodies
// here so a study branch can fix its bug without erasing our negative control.
const cases = [
  {
    example: 'Leaflet panBy([100, 0], { duration: 0 })',
    inputs: { duration: 0 },
    original: 'duration || 0.25',
    corrected: 'duration ?? 0.25',
    observed: 0.25,
    expected: 0,
  },
  {
    example: "date-fns parseISO('2024-01-01T00:00+32:02') offset validation",
    inputs: { hours: 32, minutes: 2 },
    original: 'minutes >= 0 && minutes < 60',
    corrected: 'hours >= 0 && hours < 24 && minutes >= 0 && minutes < 60',
    observed: true,
    expected: false,
  },
  {
    example: "date-fns parseISO('2024-01-01T24.5Z') time validation",
    inputs: { hours: 24.5, minutes: 0, seconds: 0 },
    original:
      'hours === 24 ? minutes === 0 && seconds === 0 : hours >= 0 && hours < 25 && minutes >= 0 && minutes < 60 && seconds >= 0 && seconds < 60',
    corrected:
      'hours === 24 ? minutes === 0 && seconds === 0 : hours >= 0 && hours < 24 && minutes >= 0 && minutes < 60 && seconds >= 0 && seconds < 60',
    observed: true,
    expected: false,
  },
  {
    example: 'fflate unzipSync for a file dated June 15, 2050 at noon',
    // The ZIP timestamp packs year since 1980, month, day, hour, minute and second pairs.
    inputs: { timestamp: (2050 - 1980) * 2 ** 25 + (6 << 21) + (15 << 16) + (12 << 11) },
    original: '1980 + (timestamp >> 25)',
    corrected: '1980 + (timestamp >>> 25)',
    observed: 1922,
    expected: 2050,
  },
];

test.each(cases)('$example', async ({ inputs, original, corrected, observed, expected }) => {
  const names = Object.keys(inputs);
  const values = Object.values(inputs);
  const run = (body: string) => new Function(...names, 'return ' + body)(...values) as unknown;
  expect(run(original)).toBe(observed);
  expect(run(corrected)).toBe(expected);

  const source = (name: string, body: string) => `/**
${names.map((key) => ' * @param {number} ' + key).join('\n')}
 * @returns {${typeof expected}}
 * @requires ${names.map((key, i) => key + ' === ' + values[i]).join(' && ')}
 * @ensures documented: result === ${expected}
 */
function ${name}(${names.join(', ')}) { return ${body}; }`;

  const dir = mkdtempSync(join(tmpdir(), 'study-bug-'));
  try {
    const file = join(dir, 'pair.js');
    const buggy = source('original', original);
    writeFileSync(file, buggy + '\n' + source('corrected', corrected));
    const report = await verify([file], { isolated: true, numericMode: 'float64' });
    expect(report.verified).toEqual(['corrected']);
    expect(report.diagnostics).toMatchObject([
      {
        file,
        line: buggy.slice(0, buggy.indexOf('@ensures')).split('\n').length,
        clause: 'documented',
        counterexample: {
          ...Object.fromEntries(Object.entries(inputs).map(([key, value]) => [key, String(value)])),
          $result: String(observed),
        },
      },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
