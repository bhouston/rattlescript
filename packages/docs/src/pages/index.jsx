import React from 'react';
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

const comparedTools = [
  ['VerifyScript', '/docs/supported'],
  ['LemmaScript', '/docs/comparisons/lemmascript'],
  ['Theorem', '/docs/comparisons/theoremts'],
  ['formver-ts', '/docs/comparisons/formver-ts'],
  ['esverify', '/docs/comparisons/esverify'],
  ['RefScript', '/docs/comparisons/refscript'],
];

// Each row lists the feature followed by one answer per tool in comparedTools order.
const comparison = [
  [
    'Fit with your project',
    [
      ['JavaScript', 'Yes', 'No', 'No', 'No', 'Yes', 'No'],
      ['TypeScript', 'Yes', 'Yes', 'Yes', 'Yes', 'No', 'Yes'],
      ['JSDoc contracts', 'Yes', 'No', 'No', 'Yes', 'No', 'No'],
      ['JavaScript types via JSDoc', 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['npm-only install', 'Yes', 'No', 'Yes', 'No', 'No', 'No'],
      ['Comment-only annotations', 'Yes', 'Yes', 'No', 'Yes', 'No', 'Yes'],
      ['Library contracts', 'Yes', 'Yes', 'Yes', 'No', 'Partial', 'Yes'],
      ['Trust by package or file', 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['Export checks at runtime', 'Yes', 'Yes', 'No', 'Yes', 'No', 'No'],
      ['Editor errors', 'Yes', 'No', 'Yes', 'No', 'Yes', 'Yes'],
    ],
  ],
  [
    'What a result tells you',
    [
      ['Floating-point rounding', 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['NaN and Infinity', 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['Contents of split() results', 'Yes', 'Partial', 'No', 'No', 'No', 'No'],
      ['Loop termination', 'Yes', 'Yes', 'Optional', 'Yes', 'No', 'No'],
      ['Failing inputs', 'Yes', 'No', 'Yes', 'Yes', 'Yes', 'No'],
      ['Counterexample replay in JS', 'Yes', 'No', 'No', 'No', 'Yes', 'No'],
      ['Regression test generation', 'Yes', 'No', 'Yes', 'No', 'No', 'No'],
      ['Clause coverage in CI', 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['Flags trivial implementations', 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['Proofs checked without the solver', 'Partial', 'Partial', 'No', 'Yes', 'No', 'No'],
    ],
  ],
  [
    'Help with writing contracts',
    [
      ['Infers loop invariants', 'Partial', 'No', 'Partial', 'No', 'No', 'Yes'],
      ['Separate loop proof files', 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['Suggests pre- and postconditions', 'Yes', 'No', 'Yes', 'No', 'No', 'No'],
      ['Reads Zod and Effect 3 schemas', 'Partial', 'No', 'Yes', 'No', 'No', 'No'],
      ['Handwritten lemmas', 'Partial', 'Yes', 'No', 'No', 'Yes', 'No'],
    ],
  ],
  [
    'Code it accepts',
    [
      ['null and undefined', 'Partial', 'Yes', 'Yes', 'No', 'Yes', 'Yes'],
      ['throw', 'Yes', 'Partial', 'No', 'No', 'No', 'Yes'],
      ['try, catch and finally', 'Yes', 'No', 'Partial', 'No', 'No', 'No'],
      ['Arrays of objects', 'Partial', 'Yes', 'Partial', 'Partial', 'Partial', 'Yes'],
      ['Tagged union parameters', 'Yes', 'Yes', 'Yes', 'Yes', 'No', 'Yes'],
      ['Generic functions', 'Partial', 'Yes', 'Yes', 'Yes', 'Untyped', 'Yes'],
      ['Closures and function parameters', 'Partial', 'Yes', 'Partial', 'No', 'Yes', 'Yes'],
      ['Writes to object parameters', 'Yes', 'No', 'Yes', 'No', 'No', 'Yes'],
      ['Classes', 'Partial', 'Partial', 'Yes', 'No', 'Partial', 'Yes'],
      ['await', 'Partial', 'No', 'Partial', 'No', 'No', 'No'],
    ],
  ],
];

const verifiedExamples = {
  'JSDoc contracts': ['Tag syntax', '/docs/jsdoc'],
  'Infers loop invariants': ['Index bounds', '/docs/loop-invariants'],
  'Reads Zod and Effect 3 schemas': ['Zod safeParse', '/docs/contracts#zod-schemas'],
  'Handwritten lemmas': ['JSDoc lemmas', '/docs/jsdoc#state-and-use-a-lemma'],
  'null and undefined': ['Nullable fields', '/docs/supported/values'],
  'Generic functions': ['Typed callbacks', '/docs/supported/functions'],
  'Writes to object parameters': ['Async writes', '/docs/supported/async'],
  Classes: ['Async methods', '/docs/classes/rules#async-methods'],
  await: ['Promise.all', '/docs/supported/async#promiseall'],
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
            <h1>
              Write a contract in a comment.
              <br />
              <em>Get an input that breaks it.</em>
            </h1>
            <p className={styles.lead}>
              VerifyScript is a JSDoc-powered <Link to="/docs/formal-verification">formal verification</Link> tool for
              JavaScript and TypeScript inspired by{' '}
              <a href="https://github.com/anthropics/rattle">Anthropic’s Rattle</a>.
            </p>
            <CodeBlock language="bash" className={styles.install}>
              npm install -g verifyscript
            </CodeBlock>
            <div className={styles.actions}>
              <Link className="button button--primary button--lg" to="/playground">
                Try the checkout example
              </Link>
              <Link className="button button--outline button--primary button--lg" to="/docs">
                Check your own function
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
            <Terminal label="Failing check" command="vsc checkout.js">
              <span className={styles.fail}>checkout.js:8:13{'  '}Postcondition failed</span>
              {'\n  8 |  * @ensures result >= 0n\n    |             '}
              <span className={styles.fail}>^</span>
              {'\n  Counterexample  '}
              <strong>price = 1, coupon = 1, credit = 1, $result = -1</strong>
              {'\n0 verified, 1 diagnostics'}
            </Terminal>
          </div>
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
                  <code>vsc replay checkout.js</code>
                </Link>{' '}
                calls the exported function in Node and reports <code>confirmed result = -1n</code>. Only replay code
                you trust.
              </p>
              <p>Replace the last line of the function. The comment stays as it is, and there is no build step.</p>
              <CodeBlock language="js" title="checkout.js">
                {fix}
              </CodeBlock>
              <p>
                <code>vsc checkout.js</code> then ends with <code>1 verified, 0 diagnostics</code>: no permitted price,
                coupon and credit gives a negative total.
              </p>
              <Link to="/docs/tutorial">Follow the tutorial</Link>
            </div>
          </div>
        </section>

        <section aria-labelledby="case-studies">
          <h2 id="case-studies">Case studies</h2>
          <div className={styles.columns}>
            <div>
              <h3>
                <Link to="/docs/case-studies/threejs">Verifying Three.js</Link>
              </h3>
              <p>
                Take a line from 1 to 5 and store its midpoint in its own start point. In Three.js r188,{' '}
                <code>line.at(0.5, line.start)</code> gives 4. The midpoint is 3. VerifyScript found it when we wrote a
                contract for the method.
              </p>
            </div>
            <div>
              <h3>
                <Link to="/docs/case-studies/zstdify">Verifying zstdify</Link>
              </h3>
              <p>
                Ask for a compression dictionary of at most 64 bytes and zstdify could return 256. We verified that the
                corrected size calculation respects the limit.
              </p>
            </div>
          </div>
          <p>
            <Link to="/docs/case-studies/lodash">Verifying lodash</Link> ·{' '}
            <Link to="/docs/case-studies/axios-eventsource">Verifying axios-eventsource</Link>
          </p>
          <Link to="/docs/case-studies">See all 20 studies and 1,764 verified functions and methods</Link>
        </section>

        <section aria-labelledby="entry-points">
          <h2 id="entry-points">Two ways to write a contract</h2>
          <p>
            The example above uses JSDoc, on the code you have: add <code>@requires</code> and <code>@ensures</code> to
            an existing function. Some loops also need an invariant, which can be a comment too.{' '}
            <Link to="/docs/jsdoc">Check JavaScript and TypeScript</Link>
          </p>
          <p>
            For new code, a <code>.vts</code> module makes the contract part of the function signature.{' '}
            <code>vsc build checkout.vts</code> checks it, then emits plain JavaScript and a <code>.d.ts</code> file.{' '}
            <Link to="/docs/vts">Write a VerifyScript module</Link>
          </p>
        </section>

        <section aria-labelledby="limits">
          <h2 id="limits">What it does not do</h2>
          <ul className={styles.limits}>
            <li>
              <strong>It does not prove your program correct.</strong> It checks the contracts you wrote and built-in
              safety rules such as array bounds. A weak contract can pass on wrong code.
            </li>
            <li>
              <strong>It does not cover all of JavaScript.</strong> Async methods can update fields, but other code can
              change shared objects during an <code>await</code>. The checker drops facts about those fields when it
              resumes. <Link to="/docs/supported">See what is supported</Link>
            </li>
            <li>
              <strong>It does not guard your callers at runtime.</strong> JSDoc contracts are comments, so validate
              outside input yourself.
            </li>
            <li>
              <strong>It does not verify itself.</strong> You trust the translator, the solver, the JavaScript emitter
              and the runtime.{' '}
              <Link to="/docs/verification#what-you-still-have-to-trust">Read the trust assumptions</Link>
            </li>
          </ul>
        </section>

        <section aria-labelledby="comparison">
          <h2 id="comparison">Compare JavaScript and TypeScript verifiers</h2>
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
                      <th scope="row">{capability}</th>
                      {cells.map((cell, i) => (
                        <td key={comparedTools[i][0]}>
                          {marks[cell] ? (
                            <span className={marks[cell][1]} role="img" aria-label={cell} title={cell}>
                              {marks[cell][0]}
                            </span>
                          ) : (
                            cell
                          )}
                          {i === 0 && verifiedExamples[capability] && (
                            <Link className={styles.exampleLink} to={verifiedExamples[capability][1]}>
                              {verifiedExamples[capability][0]}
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
            <span className={styles.no}>■</span> no. “No” means rejected, or not found in the project’s documentation
            and source.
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
