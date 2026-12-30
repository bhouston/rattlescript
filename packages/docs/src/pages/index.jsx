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

const fix = `const due = price - coupon - credit;
return due > 0n ? due : 0n;`;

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

// Studies on our forks: project, page under /docs/case-studies/ and headline bug.
const studies = [
  [
    'Three.js',
    'threejs',
    'Storing the midpoint of a line in its own start point gave the wrong point. Sharing an object broke 50 methods.',
  ],
  ['lodash', 'lodash', 'lastIndexOf returned an index outside the array.'],
  [
    'date-fns',
    'date-fns',
    'A calendar day skipped by a time zone broke 23 functions, and duration formatting lost weeks.',
  ],
  [
    'PixiJS',
    'pixijs',
    'Multiplying a matrix by itself gave a wrong matrix, and a dot in a query string changed the asset format.',
  ],
  ['Ramda', 'ramda', 'An object without a hasOwnProperty method made 18 functions throw.'],
  ['D3 Array', 'd3-array', 'Missing observations made the median index point to the wrong value.'],
  ['Day.js', 'dayjs', 'A negative duration became positive, and nine locales marked noon as morning.'],
];

// The most used projects that check contracts in their own CI, most stars first: name, repository, GitHub stars and
// last month's npm downloads, summed over the packages published from the repository. The simple-zstd
// package on npm belongs to another project, so zstdify leaves it out.
// ponytail: the numbers are typed in by hand, fetch them at build time if they go stale too often.
const projects = [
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
  'Floating-point rounding': '/docs/comparisons/fast-check',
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
  'null and undefined': '/docs/supported/values#values-that-can-be-null-or-undefined',
  throw: '/docs/supported/statements#functions-that-throw',
  'try, catch and finally': '/docs/supported/statements#try-catch-and-finally',
  'Arrays of objects': '/docs/supported/arrays#arrays-of-objects',
  'Tagged union parameters': '/docs/supported/values#pass-a-tagged-union',
  'Generic functions': '/docs/supported/generics',
  'Closures and function parameters': '/docs/supported/functions#functions-as-arguments',
  'Writes to object parameters': '/docs/supported/arrays#swap-two-elements',
  Classes: '/docs/classes',
  await: '/docs/supported/async#promises-and-await',
};

const issue = (number, label) => [`${label} #${number}`, `https://github.com/bhouston/verifyscript/issues/${number}`];
const openIssues = {
  'Proofs checked without the solver': issue(503, 'Rounded arithmetic'),
  'Arrays of objects': issue(1628, 'Element writes in loops'),
  'Closures and function parameters': issue(491, 'Writes to captured variables'),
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
              VerifyScript is a JSDoc-powered <Link to="/docs/formal-verification">formal verification</Link> tool for
              JavaScript and TypeScript inspired by{' '}
              <a href="https://github.com/anthropics/rattle">Anthropic’s Rattle</a>. It is designed to be adopted
              incrementally: start with one function and grow coverage over time.
            </p>
            <div className={styles.actions}>
              <Link className="button button--primary button--lg" to="/playground">
                Try the playground
              </Link>
              <Link className="button button--outline button--primary button--lg" to="/docs">
                Get started
              </Link>
            </div>
            <p className={styles.status}>
              VerifyScript checks your code locally. <Link to="/docs/supported">See supported language features</Link>.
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
          <div>
            <p className={styles.kicker}>Installation</p>
            <h2 id="install">Add it to your project</h2>
          </div>
          <CodeBlock language="bash">{install}</CodeBlock>
        </section>

        <section className={styles.agentSetup} aria-labelledby="agent-setup">
          <h2 id="agent-setup">
            Set up VerifyScript using your <Link to="/docs/agent-setup">coding agent</Link>
          </h2>
          <ul>
            <li>Installs the VerifyScript CLI.</li>
            <li>Adds an initial set of VerifyScript JSDoc contracts to your code.</li>
            <li>Runs an initial verify.</li>
          </ul>
          <CodeBlock language="text" className={styles.agentPrompt}>
            {agentPrompt}
          </CodeBlock>
          <CopyPrompt />
        </section>

        <section aria-labelledby="difference">
          <h2 id="difference">What types and tests miss here</h2>
          <div className={styles.columns}>
            <div>
              <p>
                The price is one cent. The customer has a one-cent coupon and one cent of credit. Each discount fits the
                bill on its own. Together they push the total below zero.
              </p>
              <p>
                TypeScript accepts the result because −1 is a valid bigint. A test such as{' '}
                <code>amountDue(100n, 10n, 20n)</code> returns <code>70n</code>, as expected, and the bug stays hidden
                until someone thinks to try a large coupon with a large credit. Add{' '}
                <code>@ensures result &gt;= 0n</code> and VerifyScript finds the combination that breaks the rule.
              </p>
              <p>
                <Link to="/docs/formal-verification">Formal verification</Link> checks the rule for every input the
                contract permits, within the verifier’s model. Keep the tests too. They run the code you ship.
              </p>
            </div>
            <div>
              <h3>Confirm the bug and fix it</h3>
              <p>
                On this example,{' '}
                <Link to="/docs/cli-guide#replay-a-counterexample">
                  <code>npx vsc replay checkout.js</code>
                </Link>{' '}
                calls the exported function in Node and reports <code>confirmed result = -1n</code>. Only replay code
                you trust.
              </p>
              <p>Replace the last line of the function. The comment stays as it is, and there is no build step.</p>
              <CodeBlock language="js" title="checkout.js">
                {fix}
              </CodeBlock>
              <p>
                <code>npm run verify -- checkout.js</code> then ends with <code>1 verified, 0 diagnostics</code>: no
                permitted price, coupon and credit gives a negative total.
              </p>
              <Link to="/docs/tutorial">Follow the tutorial</Link>
            </div>
          </div>
        </section>

        <section aria-labelledby="case-studies">
          <h2 id="case-studies">Bugs found in open-source projects</h2>
          <p>
            We found <strong>278 bugs affecting 504 functions in 36 of 44 projects</strong> that are tested and widely
            used, while adding contracts to our forks.
          </p>
          <table className={styles.studies}>
            <thead>
              <tr>
                <th scope="col">Project</th>
                <th scope="col">Bug found</th>
              </tr>
            </thead>
            <tbody>
              {studies.map(([name, slug, bug]) => (
                <tr key={slug}>
                  <th scope="row">
                    <Link to={`/docs/case-studies/${slug}`}>{name}</Link>
                  </th>
                  <td>{bug}</td>
                </tr>
              ))}
            </tbody>
          </table>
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
                <span role="img" aria-label={`${downloads.toLocaleString('en-US')} npm downloads in the last month`}>
                  {downloads.toLocaleString('en-US')}{' '}
                  <svg viewBox="0 0 16 16" width="0.85em" height="0.85em" aria-hidden="true">
                    <path d="M8 1v9M4 6.5 8 10.5l4-4M2 14.5h12" fill="none" stroke="currentColor" strokeWidth="2" />
                  </svg>
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="comparison">
          <h2 id="comparison">Compare verification and property-based testing</h2>
          <p>
            VerifyScript checks a contract for every permitted input in its model.{' '}
            <Link to="/docs/comparisons/fast-check">fast-check</Link> runs JavaScript on generated inputs. The
            property-based testing rows describe runtime checks for both tools. A passing test covers only the inputs it
            exercised.
          </p>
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
                          {i === 0 && openIssues[capability] && (
                            <Link className={styles.exampleLink} to={openIssues[capability][1]}>
                              {openIssues[capability][0]}
                            </Link>
                          )}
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
            documentation and source. Feature names link to the docs. Open issues appear below the VerifyScript rating.
          </p>
          <p>
            For example, VerifyScript can{' '}
            <Link to="/docs/loop-invariants#sum-an-array-in-order">infer the running sum</Link> of a floating-point
            array and prove that a forward loop agrees with <code>reduce</code>. Order matters. Adding{' '}
            <code>[1e20, -1e20, 1]</code> gives 1, while adding the same numbers in reverse gives 0.
          </p>
          <p>
            Also compare VerifyScript with <Link to="/docs/comparisons/dafny">Dafny</Link>,{' '}
            <Link to="/docs/comparisons/javert">JaVerT</Link>, <Link to="/docs/comparisons/rattle">Rattle</Link> and{' '}
            <Link to="/docs/comparisons/verus">Verus</Link>. <Link to="/docs/comparisons">All comparisons</Link>
          </p>
        </section>
      </main>
    </Layout>
  );
}
