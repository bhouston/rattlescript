import type { Options, ReviewOptions } from '@verifyscript/core';
import { recovery } from './recovery.js';
import { printSummary } from './cli-shared.js';

/** Only the unfinished line is ever rewritten. Keep both redirected streams append-only. */
export function progress(plain: boolean) {
  const live =
    !plain &&
    !!process.stdout.isTTY &&
    (recovery.startup?.stderrTTY ?? !!process.stderr.isTTY) &&
    !process.env.CI &&
    process.env.TERM !== 'dumb';
  const color = live && !process.env.NO_COLOR && process.env.FORCE_COLOR !== '0' && process.stdout.hasColors();
  const paint = (code: string, text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const error = (text: string) => paint('31', text);
  const warning = (text: string) => paint(color && process.stdout.getColorDepth() >= 8 ? '38;5;208' : '33', text);
  let pending = false;
  function clear() {
    if (pending) process.stdout.write('\r\x1b[2K');
    pending = false;
  }
  function checking(label: string) {
    if (!live) return;
    clear();
    // Leave room for double-width characters, and never wrap the temporary line.
    const width = Math.floor((process.stdout.columns - 1) / 2);
    process.stdout.write(paint('36', label.replace(/\p{Cc}/gu, ' ').slice(0, Math.max(0, width))));
    pending = true;
  }
  const update: NonNullable<Options['onProgress']> = (event) => {
    if (event.status === 'checking') return checking('Checking ' + event.name);
    clear();
    if (event.status !== 'verified') return console.error(error('✗ ' + event.name));
    console.log(paint('32', '✓ ' + event.name));
    if (event.mayThrow) console.log('  May throw. Its postconditions hold whenever it returns');
    printSummary(event.summary);
  };
  checking('Loading project…');
  return { update, clear, error, warning, live, [Symbol.dispose]: clear };
}

function logProgress(status: string, name: string, completed: number, phase: string) {
  const label = completed === 1 ? phase : phase + 's';
  console.error(`${status} ${name.replace(/\p{Cc}/gu, ' ')} (${completed} ${label} completed)`);
}

/** Emit append-only status lines separately from the final report, even on a terminal. */
export function stderrProgress() {
  let checks = 0;
  let reviews = 0;
  const check: NonNullable<Options['onProgress']> = ({ name, status }) => {
    if (status !== 'checking') checks++;
    logProgress(status, name, checks, 'check');
  };
  const review: NonNullable<ReviewOptions['onProgress']> = (name, status) => {
    if (status === 'reviewed') reviews++;
    logProgress(status, name, reviews, 'review');
  };
  return { check, review };
}
