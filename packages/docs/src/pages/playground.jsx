import React, { useEffect, useRef, useState } from 'react';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';
import { watch } from '../playground/watch.js';
import { presets } from '../playground/presets.js';
import styles from './playground.module.css';

const languages = ['js', 'ts', 'vts'];
const reloadKey = 'verifyscript-playground-reload';

// Solver threads need a cross-origin isolated page. The service worker supplies
// the required headers, but only for a page load that it controls, so the first
// visit reloads once. Resolves to a reason when the playground cannot run.
async function isolate(base) {
  if (window.crossOriginIsolated) {
    sessionStorage.removeItem(reloadKey);
    return typeof DecompressionStream === 'undefined' ? 'it cannot decompress the solver' : undefined;
  }
  if (!navigator.serviceWorker) return 'service workers are unavailable';
  if (sessionStorage.getItem(reloadKey)) {
    sessionStorage.removeItem(reloadKey);
    return 'the page could not be isolated, which solver threads require';
  }
  // Some private windows expose the API but give no registration.
  const registration = await navigator.serviceWorker.register(base + 'sw.js');
  if (!registration) return 'service workers are unavailable';
  const pending = registration.installing ?? registration.waiting;
  if (pending && !registration.active)
    await new Promise((resolve, reject) => {
      pending.addEventListener('statechange', () => {
        if (pending.state === 'activated') resolve();
        if (pending.state === 'redundant') reject(new Error('the service worker did not start'));
      });
    });
  sessionStorage.setItem(reloadKey, '1');
  // The service worker's scope starts at the trailing slash.
  if (window.location.pathname.endsWith('/')) window.location.reload();
  else window.location.replace(base + window.location.search + window.location.hash);
  return new Promise(() => {});
}

function shared() {
  const values = new URLSearchParams(window.location.hash.slice(1));
  const source = values.get('code');
  const language = values.get('lang');
  return source !== null && languages.includes(language) ? { source, language } : undefined;
}

function heading({ verified, diagnostics }) {
  if (diagnostics.some((d) => d.counterexample && !d.abstract)) return 'Counterexample found';
  if (diagnostics.some((d) => d.counterexample)) return 'Not proved';
  if (diagnostics.some((d) => /unsupported/i.test(d.message))) return 'Unsupported code';
  if (diagnostics.some((d) => d.message.startsWith('Inconclusive'))) return 'Inconclusive';
  if (diagnostics.length) return 'Not accepted';
  return verified.length ? 'Verified' : 'Nothing to check';
}

const megabytes = (bytes) => (bytes / 1e6).toFixed(1) + ' MB';
const plural = (count, noun) => count + ' ' + noun + (count === 1 ? '' : 's');

function Report({ run, source, onLocate }) {
  const { report, summaries, elapsedMs } = run;
  const lines = run.source.split('\n');
  const title = heading(report);
  return (
    <>
      <h2 className={title === 'Verified' ? styles.good : styles.bad}>{title}</h2>
      {run.source !== source && <p>The code has changed since this check.</p>}
      {title === 'Nothing to check' && !report.trusted && <p>No top-level function was found.</p>}
      {report.diagnostics.map((d, i) => (
        <section key={i} className={styles.diagnostic}>
          <p>
            <strong>{d.message}</strong>
            {d.clause && ' [' + d.clause + ']'}{' '}
            <button type="button" className={styles.link} onClick={() => onLocate(d)}>
              line {d.line}, column {d.column}
            </button>
          </p>
          <pre>
            <code>{lines[d.line - 1]?.trim()}</code>
          </pre>
          {d.counterexample && (
            <>
              <p>{d.abstract ? 'Solver model, which may describe an unreachable state:' : 'It fails for:'}</p>
              <dl className={styles.model}>
                {Object.entries(d.counterexample)
                  .filter(([name]) => !d.irrelevant?.includes(name))
                  .map(([name, value]) => (
                    <div key={name}>
                      <dt>{name === '$result' ? 'result' : name}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
              </dl>
            </>
          )}
          {d.hint && <p>{d.hint}.</p>}
        </section>
      ))}
      {title === 'Unsupported code' && (
        <p>
          VerifyScript checks a <Link to="/docs/verification">subset of JavaScript and TypeScript</Link>. This is not a
          bug report about your code.
        </p>
      )}
      {title === 'Inconclusive' && <p>The solver gave up or reached a limit without an answer.</p>}
      {report.verified.map((name, i) => {
        const summary = summaries[i];
        return (
          <p key={name}>
            ✓ <strong>{name}</strong>
            {summary && (
              <>
                {': '}
                {plural(summary.preconditions, 'precondition')}, {plural(summary.postconditions, 'postcondition')},
                built-in checks passed.
                {summary.requiresPostcondition && summary.postconditions === summary.trivialPostconditions && (
                  <> No functional guarantee from explicit postconditions.</>
                )}
              </>
            )}
          </p>
        );
      })}
      {report.trusted?.map((name) => (
        <p key={name}>
          ? <strong>{name}</strong> is trusted, not checked.
        </p>
      ))}
      {report.unchecked > 0 && <p>{plural(report.unchecked, 'function')} not checked.</p>}
      {title === 'Verified' && (
        <p>
          To check the files on your machine, <Link to="/docs">install the CLI</Link>.
        </p>
      )}
      <p className={styles.note}>Checked in {(elapsedMs / 1000).toFixed(2)} s in this browser.</p>
    </>
  );
}

export default function Playground() {
  const base = useBaseUrl('/playground/');
  const [source, setSource] = useState(presets[0].source);
  const [language, setLanguage] = useState(presets[0].language);
  const [preset, setPreset] = useState('0');
  // undefined while the page is being isolated, then '' or a reason.
  const [unavailable, setUnavailable] = useState();
  const [run, setRun] = useState({ status: 'idle' });
  const [notice, setNotice] = useState('');
  const cancelWorker = useRef();
  const solver = useRef();
  const editor = useRef();
  const busy = run.status === 'loading' || run.status === 'checking';

  function stop() {
    cancelWorker.current?.();
    cancelWorker.current = undefined;
  }

  function edit(next, index = '') {
    setSource(next.source);
    setLanguage(next.language);
    setPreset(index);
    setNotice('');
  }

  useEffect(() => {
    const open = () => {
      const code = shared();
      if (!code) return;
      stop();
      setRun({ status: 'idle' });
      edit(code);
    };
    open();
    window.addEventListener('hashchange', open);
    isolate(base).then(
      (reason) => setUnavailable(reason ?? ''),
      (error) => setUnavailable(error.message),
    );
    return () => {
      window.removeEventListener('hashchange', open);
      stop();
    };
  }, [base]);

  function check() {
    if (busy || unavailable !== '') return;
    setNotice('');
    setRun(solver.current ? { status: 'checking' } : { status: 'loading', loaded: 0 });
    // Use a new worker for each check. Z3 keeps state between queries, so reuse
    // could give a different counterexample from a fresh CLI run.
    try {
      const current = new Worker(base + 'worker.js');
      cancelWorker.current = watch(
        current,
        (data) => {
          if (data.type === 'progress') setRun({ status: 'loading', loaded: data.loaded, total: data.total });
          else if (data.type === 'ready') {
            solver.current = data.solver;
            setRun({ status: 'checking' });
          } else {
            cancelWorker.current = undefined;
            setRun({ status: 'done', source, ...data });
          }
        },
        (message) => {
          cancelWorker.current = undefined;
          setRun({ status: 'error', message });
        },
      );
      current.postMessage({ name: 'playground.' + language, source, solver: solver.current });
    } catch (error) {
      stop();
      setRun({ status: 'error', message: error.message });
    }
  }

  function cancel() {
    stop();
    setRun({ status: 'cancelled' });
  }

  async function share() {
    const hash = '#' + new URLSearchParams({ lang: language, code: source });
    window.history.replaceState(window.history.state, '', hash);
    try {
      await navigator.clipboard.writeText(window.location.href);
      setNotice('Link copied. The code is in the link itself.');
    } catch {
      setNotice('Copy the link from the address bar. The code is in the link itself.');
    }
  }

  function locate({ line, column }) {
    const start =
      source
        .split('\n')
        .slice(0, line - 1)
        .join('\n').length + (line > 1 ? 1 : 0);
    editor.current.focus();
    editor.current.setSelectionRange(start + column - 1, start + (source.split('\n')[line - 1]?.length ?? 0));
  }

  return (
    <Layout
      title="Contract playground"
      description="Try VerifyScript in your browser. Edit a JavaScript or TypeScript function, check its contract and inspect a counterexample without installing the CLI."
    >
      <main className={styles.main}>
        <h1>Playground</h1>
        <p>
          Press Check. In the checkout example, a coupon and store credit can together be worth more than the price.
          Replace the last line of the function with the two commented lines above it and check again. Then edit the
          code or its contract, or paste your own function.
        </p>
        <div className={styles.controls}>
          <label>
            Example{' '}
            <select
              value={preset}
              disabled={busy}
              onChange={(event) => {
                edit(presets[event.target.value], event.target.value);
                setRun({ status: 'idle' });
              }}
            >
              {preset === '' && <option value="">Your code</option>}
              {presets.map(({ name }, i) => (
                <option key={name} value={i}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Language{' '}
            <select value={language} disabled={busy} onChange={(event) => setLanguage(event.target.value)}>
              {languages.map((name) => (
                <option key={name} value={name}>
                  .{name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className={styles.columns}>
          <div>
            <label htmlFor="source">Code</label>
            <textarea
              id="source"
              ref={editor}
              className={styles.editor}
              value={source}
              wrap="off"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              onChange={(event) => edit({ source: event.target.value, language })}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
                event.preventDefault();
                check();
              }}
            />
            <div className={styles.controls}>
              {busy ? (
                <button type="button" className="button button--secondary" onClick={cancel}>
                  Cancel
                </button>
              ) : (
                <button
                  type="button"
                  className="button button--primary"
                  disabled={unavailable !== ''}
                  aria-keyshortcuts="Control+Enter Meta+Enter"
                  onClick={check}
                >
                  Check
                </button>
              )}
              <button type="button" className="button button--secondary" onClick={share}>
                Copy link
              </button>
              <span className={styles.note}>Ctrl+Enter or ⌘+Enter to check</span>
            </div>
            <p className={styles.note}>
              This runs the VerifyScript verifier and the Z3 solver in your browser. Your code stays here: it is not
              uploaded, and it is analyzed without being run. The first check downloads about 11 MB.
            </p>
            <p role="status" className={styles.note}>
              {notice}
            </p>
          </div>
          <div className={styles.result} role="status">
            {unavailable ? (
              <>
                <h2>Unavailable in this browser</h2>
                <p>The playground cannot run here because {unavailable}. Private windows can cause this.</p>
                <p>
                  Try a current desktop browser, or check a file with <code>vsc check</code> after{' '}
                  <Link to="/docs">installing the CLI</Link>.
                </p>
              </>
            ) : run.status === 'done' ? (
              <Report run={run} source={source} onLocate={locate} />
            ) : run.status === 'loading' ? (
              <>
                <h2>Loading the verifier</h2>
                <progress aria-label="Solver download" value={run.loaded} max={run.total || undefined} />
                {/* Hidden from the live region, which would announce every update. */}
                <p aria-hidden="true">
                  {megabytes(run.loaded)}
                  {run.total ? ' of ' + megabytes(run.total) : ''}
                </p>
              </>
            ) : run.status === 'checking' ? (
              <h2>Checking…</h2>
            ) : run.status === 'error' ? (
              <>
                <h2 className={styles.bad}>The verifier did not run</h2>
                <p>{run.message}</p>
                <p>This says nothing about your code. Try again, or use the CLI.</p>
              </>
            ) : (
              <>
                <h2>{run.status === 'cancelled' ? 'Cancelled' : 'Result'}</h2>
                <p>Press Check to look for an input that breaks the contract.</p>
              </>
            )}
          </div>
        </div>
        <p className={styles.note}>
          The playground checks one file with the default settings of <code>vsc check</code>. VerifyScript is
          experimental. Read <Link to="/docs/verification">what a passing check means</Link> before relying on it.{' '}
          <a href={base + 'licenses.txt'}>Third-party licenses</a>
        </p>
      </main>
    </Layout>
  );
}
