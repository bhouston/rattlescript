import React, { useState } from 'react';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import Layout from '@theme/Layout';
import CodeBlock from '@theme/CodeBlock';
import Link from '@docusaurus/Link';
import styles from './index.module.css';

const contract = `/**
 * @param {bigint} price
 * @param {bigint} coupon
 * @param {bigint} credit
 * @returns {bigint}
 * @requires coupon >= 0n && coupon <= price
 * @requires credit >= 0n && credit <= price
 * @ensures result >= 0n
 */
export function amountDue(price, coupon, credit) {
  return price - coupon - credit;
}`;

const agentPrompt = `Use this guide to set up VerifyScript in this project:
https://verifyscript.org/docs/agent-setup`;

const install = `npm install --save-dev verifyscript
npm pkg set scripts.verify="vsc check"`;

function Terminal({ label, command, children }) {
  return (
    <pre className={styles.terminal} role="region" aria-label={label} tabIndex={0}>
      <code>
        <span className={styles.prompt}>$ </span>
        {command}
        {'\n'}
        {children}
      </code>
    </pre>
  );
}

function CopyPrompt() {
  const [label, setLabel] = useState('Copy prompt');
  async function copy() {
    try {
      await navigator.clipboard.writeText(agentPrompt);
      setLabel('Copied');
    } catch {
      setLabel('Select the prompt above to copy it');
    }
    setTimeout(() => setLabel('Copy prompt'), 2000);
  }
  return (
    <button type="button" className="button button--primary button--lg" onClick={copy}>
      <span aria-live="polite">{label}</span>
    </button>
  );
}

// The most used projects that check contracts in their own CI, most stars first: name, repository, GitHub stars and
// last month's npm downloads, summed over the packages published from the repository. The simple-zstd
// package on npm belongs to another project, so zstdify leaves it out.
// ponytail: the numbers are typed in by hand, fetch them at build time if they go stale too often.
const projects = [
  // Behave-Graph publishes behave-graph and @behave-graph/core. Threeify has no matching npm listing.
  ['Behave-Graph', 'bhouston/behave-graph', 340, 3550],
  ['Threeify', 'bhouston/threeify', 202, null],
  ['HDRify', 'bhouston/hdrify', 49, 36497],
  ['tanstack-router-ga4', 'bhouston/tanstack-router-ga4', 22, 26442],
  ['zstdify', 'bhouston/zstdify', 19, 9522],
  ['vitest-gpu', 'bhouston/vitest-gpu', 18, 3027],
  ['fastify-file-router', 'bhouston/fastify-file-router', 8, 1806],
  ['ies-tools', 'bhouston/ies-tools', 6, 1935],
  ['clidoc', 'bhouston/clidoc', 3, 9255],
  ['humanize-units', 'bhouston/humanize-units', 3, 53244],
  ['yargs-file-commands', 'bhouston/yargs-file-commands', 3, 5266],
];

const comparedTools = [
  ['VerifyScript', '/docs/supported'],
  ['LemmaScript', '/docs/comparisons/lemmascript'],
  ['Theorem', '/docs/comparisons/theoremts'],
  ['formver-ts', '/docs/comparisons/formver-ts'],
  ['esverify', '/docs/comparisons/esverify'],
  ['RefScript', '/docs/comparisons/refscript'],
  ['fast-check', '/docs/comparisons/fast-check'],
];

// Each row lists the feature followed by one answer per tool in comparedTools order.
const comparison = [
  [
    'Fit with your project',
    [
      ['JavaScript', 'Yes', 'No', 'No', 'No', 'Yes', 'No', 'Yes'],
      ['TypeScript', 'Yes', 'Yes', 'Yes', 'Yes', 'No', 'Yes', 'Yes'],
      ['JSDoc contracts', 'Yes', 'No', 'No', 'Yes', 'No', 'No', 'No'],
      ['JavaScript types via JSDoc', 'Yes', 'No', 'No', 'No', 'No', 'No', 'No'],
      ['npm-only install', 'Yes', 'No', 'Yes', 'No', 'No', 'No', 'Yes'],
      ['Comment-only annotations', 'Yes', 'Yes', 'No', 'Yes', 'No', 'Yes', 'No'],
      ['Library contracts', 'Yes', 'Yes', 'Yes', 'No', 'Partial', 'Yes', 'No'],
      ['Trust by package or file', 'Yes', 'No', 'No', 'No', 'No', 'No', 'No'],
      ['Export checks at runtime', 'Yes', 'Yes', 'No', 'Yes', 'No', 'No', 'No'],
      ['Editor errors', 'Yes', 'No', 'Yes', 'No', 'Yes', 'Yes', 'No'],
    ],
  ],
  [
    'What a result tells you',
    [
      ['Proof for all permitted inputs', 'Yes', 'Yes', 'Yes', 'Yes', 'Yes', 'Yes', 'No'],
      ['Floating-point rounding', 'Yes', 'No', 'No', 'No', 'No', 'No', 'Yes'],
      ['NaN and Infinity', 'Yes', 'No', 'No', 'No', 'No', 'No', 'Yes'],
      ['Contents of split() results', 'Yes', 'Partial', 'No', 'No', 'No', 'No', 'Yes'],
      ['Loop termination', 'Yes', 'Yes', 'Optional', 'Yes', 'No', 'No', 'No'],
      ['Failing inputs', 'Yes', 'No', 'Yes', 'Yes', 'Yes', 'No', 'Yes'],
      ['Counterexample replay in JS', 'Yes', 'No', 'No', 'No', 'Yes', 'No', 'Yes'],
      ['Regression test generation', 'Yes', 'No', 'Yes', 'No', 'No', 'No', 'No'],
      ['Clause coverage in CI', 'Yes', 'No', 'No', 'No', 'No', 'No', 'No'],
      ['Flags trivial implementations', 'Yes', 'No', 'No', 'No', 'No', 'No', 'No'],
      ['Proofs checked without the solver', 'Partial', 'Partial', 'No', 'Yes', 'No', 'No', 'No'],
    ],
  ],
  [
    'Property-based testing',
    [
      ['Custom generators for nested data', 'Yes', '—', '—', '—', '—', '—', 'Yes'],
      ['Shrinking failing arrays of scalars or records', 'Yes', '—', '—', '—', '—', '—', 'Yes'],
      ['Generated sequences of model commands', 'Yes', '—', '—', '—', '—', '—', 'Yes'],
      ['Randomized delivery of wrapped promises', 'Yes', '—', '—', '—', '—', '—', 'Yes'],
    ],
  ],
  [
    'Help with writing contracts',
    [
      ['Infers loop invariants', 'Yes', 'No', 'Partial', 'No', 'No', 'Yes', 'No'],
      ['Separate loop proof files', 'Yes', 'No', 'No', 'No', 'No', 'No', 'No'],
      ['Suggests pre- and postconditions', 'Yes', 'No', 'Yes', 'No', 'No', 'No', 'No'],
      ['Reads Zod and Effect 3 schemas', 'Partial', 'No', 'Yes', 'No', 'No', 'No', 'No'],
      ['Handwritten lemmas', 'Yes', 'Yes', 'No', 'No', 'Yes', 'No', 'No'],
    ],
  ],
  [
    'Code it accepts',
    [
      ['null and undefined', 'Partial', 'Yes', 'Yes', 'No', 'Yes', 'Yes', 'Yes'],
      ['throw', 'Yes', 'Partial', 'No', 'No', 'No', 'Yes', 'Yes'],
      ['try, catch and finally', 'Yes', 'No', 'Partial', 'No', 'No', 'No', 'Yes'],
      ['Arrays of objects', 'Partial', 'Yes', 'Partial', 'Partial', 'Partial', 'Yes', 'Yes'],
      ['Tagged union parameters', 'Yes', 'Yes', 'Yes', 'Yes', 'No', 'Yes', 'Yes'],
      ['Generic functions', 'Partial', 'Yes', 'Yes', 'Yes', 'Untyped', 'Yes', 'Yes'],
      ['Closures and function parameters', 'Partial', 'Yes', 'Partial', 'No', 'Yes', 'Yes', 'Yes'],
      ['Writes to object parameters', 'Yes', 'No', 'Yes', 'No', 'No', 'Yes', 'Yes'],
      ['Classes', 'Yes', 'Partial', 'Yes', 'No', 'Partial', 'Yes', 'Yes'],
      ['await', 'Yes', 'No', 'Partial', 'No', 'No', 'No', 'Yes'],
    ],
  ],
];

const featureDocs = {
  JavaScript: '/docs/supported/files',
  TypeScript: '/docs/jsdoc#check-a-typescript-function',
  'JSDoc contracts': '/docs/jsdoc',
  'JavaScript types via JSDoc': '/docs/jsdoc-reference#javascript-types-and-contract-expressions',
  'npm-only install': '/docs/tutorial#1-install',
  'Comment-only annotations': '/docs/jsdoc#check-a-discount',
  'Library contracts': '/docs/contracts',
  'Trust by package or file': '/docs/contracts#limit-what-is-trusted',
  'Export checks at runtime': '/docs/jsdoc#check-calls-at-run-time',
  'Editor errors': '/docs/editor',
  'Proof for all permitted inputs': '/docs/verification#what-a-passing-check-means',
  'Floating-point rounding': '/docs/numbers#choose-a-rounding-method',
  'NaN and Infinity': '/docs/numbers#check-floating-point-code',
  'Contents of split() results': '/docs/strings#split-a-constant-into-a-lookup-table',
  'Loop termination': '/docs/loop-invariants#write-an-invariant-and-a-measure',
  'Failing inputs': '/docs/tutorial#3-read-the-counterexample',
  'Counterexample replay in JS': '/docs/cli-guide#replay-a-counterexample',
  'Regression test generation': '/docs/diagnostics#turn-counterexamples-into-regression-tests',
  'Clause coverage in CI': '/docs/diagnostics#find-clauses-that-did-not-get-a-proof',
  'Flags trivial implementations': '/docs/diagnostics#check-whether-a-contract-permits-another-result',
  'Proofs checked without the solver': '/docs/exports/lean#save-and-replay-a-certificate',
  'Custom generators for nested data': '/docs/comparisons/fast-check#dependent-inputs',
  'Shrinking failing arrays of scalars or records': '/docs/comparisons/fast-check#smaller-counterexamples',
  'Generated sequences of model commands': '/docs/comparisons/fast-check#command-sequences',
  'Randomized delivery of wrapped promises': '/docs/comparisons/fast-check#promise-order',
  'Infers loop invariants': '/docs/loop-invariants#sum-an-array-in-order',
  'Separate loop proof files': '/docs/loop-invariants#keep-loop-annotations-in-a-separate-file',
  'Suggests pre- and postconditions': '/docs/cli-guide#suggest-a-contract',
  'Reads Zod and Effect 3 schemas': '/docs/contracts#zod-schemas',
  'Handwritten lemmas': '/docs/jsdoc#state-and-use-a-lemma',
  'null and undefined': '/docs/supported/values#optional-dictionaries',
  throw: '/docs/supported/statements#functions-that-throw',
  'try, catch and finally': '/docs/supported/statements#try-catch-and-finally',
  'Arrays of objects': '/docs/supported/arrays#arrays-of-objects',
  'Tagged union parameters': '/docs/supported/values#pass-a-tagged-union',
  'Generic functions': '/docs/supported/generics',
  'Closures and function parameters': '/docs/supported/functions#functions-as-arguments',
  'Writes to object parameters': '/docs/vts/records#change-a-record',
  Classes: '/docs/classes#check-a-class-in-an-ordinary-module',
  await: '/docs/supported/async#promises-and-await',
};

const issue = (number, label) => [`${label} #${number}`, `https://github.com/bhouston/verifyscript/issues/${number}`];
const featureLinks = {
  'Counterexample replay in JS': [
    ['Compare a model with Node', '/docs/cli-guide#compare-a-replacement-with-its-model'],
    ['Replay a default export', '/docs/cli-guide#replay-a-default-export'],
  ],
  'Library contracts': [['Inverse angles on a known runtime', '/docs/numbers#inverse-angles-on-a-known-runtime']],
  'Floating-point rounding': [
    ['Modulo near the safe integer limit', '/docs/case-studies/threeify#adding-a-period-changes-an-in-range-value'],
  ],
  'Reads Zod and Effect 3 schemas': [
    ['Effect 4 record inputs', '/docs/contracts#effect-4-input-records'],
    [
      'T3 Code skill formatter',
      'https://github.com/bhouston/t3code/blob/verifyscript-case-study/packages/shared/src/skillDisplayName.ts',
    ],
    issue(3208, 'Effect 4 schema limits'),
  ],
  'null and undefined': [issue(2698, 'Unguarded reads with arbitrary dictionary keys')],
  'Generic functions': [issue(2767, 'Mapped results and overlapping fields')],
  Classes: [
    ['Update a field in a method or function', '/docs/classes#update-a-field-in-a-method-or-function'],
    issue(3110, 'Sharing partially initialized instances'),
    issue(3322, 'Early reads in imported classes'),
  ],
  'Proofs checked without the solver': [issue(503, 'Rounded arithmetic')],
  'Writes to object parameters': [issue(3108, 'Unrelated writes'), issue(4017, 'Fields preserved across loops')],
  'Arrays of objects': [issue(2679, 'Unions of array types')],
  'Closures and function parameters': [issue(491, 'Writes to captured variables')],
};

// A different shape for each answer, so the table does not depend on colour alone.
const marks = {
  Yes: ['✓', styles.yes],
  Partial: ['●', styles.partial],
  No: ['■', styles.no],
};

export default function Home() {
  const { siteConfig } = useDocusaurusContext();
  return (
    <Layout title="Formal verification for JavaScript and TypeScript" description={siteConfig.customFields.description}>
      <main className={styles.page}>
        <section className={styles.hero}>
          <div className={styles.intro}>
            <p className={styles.kicker}>Formal verification &nbsp; / &nbsp; JS + TS</p>
            <h1>
              Write a contract
              <br />
              in a comment.
              <br />
              <em>
                Get an input
                <br />
                that breaks it.
              </em>
            </h1>
            <p className={styles.lead}>
              VerifyScript uses <Link to="/docs/formal-verification">formal verification</Link> to check JSDoc contracts
              in JavaScript and TypeScript. Start with one function in your project.
            </p>
          </div>
          <div className={styles.demo}>
            <CodeBlock language="js" title="checkout.js" metastring="{8}">
              {contract}
            </CodeBlock>
            <Terminal label="Failing check" command="npm run verify -- checkout.js">
              <span className={styles.fail}>checkout.js:8:13{'  '}Postcondition failed</span>
              {'\n  8 |  * @ensures result >= 0n\n    |             '}
              <span className={styles.fail}>^</span>
              {'\n  Counterexample  '}
              <strong>price = 1, coupon = 1, credit = 1, $result = -1</strong>
              {'\n0 verified, 1 diagnostics'}
            </Terminal>
          </div>
        </section>

        <section className={styles.install} aria-labelledby="install">
          <h2 id="install">Installation</h2>
          <div className={styles.columns}>
            <section aria-labelledby="agent-setup">
              <h3 id="agent-setup">Agent Instructions</h3>
              <p>
                Give your <Link to="/docs/agent-setup">coding agent</Link> this prompt.
              </p>
              <CodeBlock language="text">{agentPrompt}</CodeBlock>
              <CopyPrompt />
            </section>
            <section aria-labelledby="manual-setup">
              <h3 id="manual-setup">Manual Setup</h3>
              <p>Run these commands in your project directory.</p>
              <CodeBlock language="bash">{install}</CodeBlock>
              <Link className="button button--outline button--primary button--lg" to="/docs#check-a-function">
                Check your first function
              </Link>
            </section>
          </div>
        </section>

        <section aria-labelledby="why">
          <h2 id="why">Why formal verification?</h2>
          <div className={styles.why}>
            <section aria-labelledby="why-proof">
              <h3 id="why-proof">A test checks one input. A proof covers them all.</h3>
              <p>
                State a rule in a contract. VerifyScript proves that it holds for every input you allow, or it gives you
                the input that breaks it.
              </p>
            </section>
            <section aria-labelledby="why-ai">
              <h3 id="why-ai">AI makes it practical.</h3>
              <p>
                Writing contracts by hand was slow and tedious, so few teams did it. Coding agents are excellent at
                thinking in proofs. Your agent writes the contracts, and VerifyScript checks its work.
              </p>
            </section>
            <section aria-labelledby="why-tests">
              <h3 id="why-tests">It finds the bugs your tests miss.</h3>
              <p>
                Formal verification complements unit tests. The projects below are widely used and have test suites of
                their own. VerifyScript still found hundreds of bugs in them.
              </p>
            </section>
          </div>
          <Link to="/docs/formal-verification">Read why to use formal verification</Link>
        </section>

        <section aria-labelledby="case-studies">
          <h2 id="case-studies">Bugs found in open-source projects</h2>
          <p>
            We used VerifyScript to check 67 open-source projects. We found{' '}
            <strong>569 bugs affecting 855 functions and methods</strong> in 60 of them.
          </p>
          <ul className={`${styles.projects} ${styles.studies}`}>
            {siteConfig.customFields.studies.map(({ name, slug, bugs }) => (
              <li key={slug}>
                <Link to={`/docs/case-studies/${slug}`}>{name}</Link>
                <span role="img" aria-label={`${bugs} ${bugs === 1 ? 'bug' : 'bugs'} found`}>
                  <svg
                    viewBox="0 0 24 24"
                    width="1em"
                    height="1em"
                    aria-hidden="true"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  >
                    <rect x="6" y="7" width="12" height="14" rx="6" />
                    <path d="M9 7V6a3 3 0 0 1 6 0v1M6 12h12m-6 0v9M3 5l4 4m10 0 4-4M2 13h4m12 0h4M3 21l4-4m10 0 4 4" />
                  </svg>
                  {bugs}
                </span>
              </li>
            ))}
          </ul>
          <Link to="/docs/case-studies">See all case studies</Link>
        </section>

        <section aria-labelledby="projects">
          <h2 id="projects">Projects that use VerifyScript</h2>
          <ul className={styles.projects}>
            {projects.map(([name, repo, stars, downloads]) => (
              <li key={repo}>
                <a href={`https://github.com/${repo}`}>{name}</a>
                <span role="img" aria-label={`${stars} GitHub ${stars === 1 ? 'star' : 'stars'}`}>
                  ★ {stars}
                </span>
                {downloads !== null && (
                  <span role="img" aria-label={`${downloads.toLocaleString('en-US')} npm downloads in the last month`}>
                    {downloads.toLocaleString('en-US')}{' '}
                    <svg viewBox="0 0 16 16" width="0.85em" height="0.85em" aria-hidden="true">
                      <path d="M8 1v9M4 6.5 8 10.5l4-4M2 14.5h12" fill="none" stroke="currentColor" strokeWidth="2" />
                    </svg>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="comparison">
          <h2 id="comparison">VerifyScript Feature List</h2>
          <p className={styles.scrollHint}>
            Scroll for more tools <span aria-hidden="true">→</span>
          </p>
          <div className={styles.tableWrap} role="region" aria-labelledby="comparison" tabIndex={0}>
            <table className={styles.comparison}>
              <thead>
                <tr>
                  <th scope="col">Feature</th>
                  {comparedTools.map(([name, url]) => (
                    <th scope="col" key={name}>
                      <Link to={url}>{name}</Link>
                    </th>
                  ))}
                </tr>
              </thead>
              {comparison.map(([group, rows]) => (
                <tbody key={group}>
                  <tr>
                    <th scope="rowgroup" colSpan={comparedTools.length + 1}>
                      <span>{group}</span>
                    </th>
                  </tr>
                  {rows.map(([capability, ...cells]) => (
                    <tr key={capability}>
                      <th scope="row">
                        <Link to={featureDocs[capability]}>{capability}</Link>
                      </th>
                      {cells.map((cell, i) => (
                        <td key={comparedTools[i][0]}>
                          {marks[cell] ? (
                            <span className={marks[cell][1]} role="img" aria-label={cell} title={cell}>
                              {marks[cell][0]}
                            </span>
                          ) : (
                            cell
                          )}
                          {i === 0 &&
                            featureLinks[capability]?.map(([label, url]) => (
                              <Link key={url} className={styles.exampleLink} to={url}>
                                {label}
                              </Link>
                            ))}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
          <p>
            <span className={styles.yes}>✓</span> yes, <span className={styles.partial}>●</span> partial,{' '}
            <span className={styles.no}>■</span> no, — unassessed. “No” means rejected, or not found in the project’s
            documentation and source.
          </p>
        </section>
      </main>
    </Layout>
  );
}
