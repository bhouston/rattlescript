import React from 'react';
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

const fix = `export function amountDue(price, coupon, credit) {
  const due = price - coupon - credit;
  return due > 0n ? due : 0n;
}`;

const nativeModule = `export function amountDue(
  price: bigint,
  coupon: bigint,
  credit: bigint,
): bigint
  requires coupon >= 0n && coupon <= price;
  requires credit >= 0n && credit <= price;
  ensures result >= 0n;
{
  const due = price - coupon - credit;
  return due > 0n ? due : 0n;
}`;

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

const rattle = <a href="https://github.com/anthropics/rattle">Anthropic’s Rattle</a>;

const comparedTools = [
  ['RattleScript', '/docs/supported'],
  ['LemmaScript', 'https://github.com/midspiral/LemmaScript'],
  ['Theorem', 'https://github.com/theoremts/theorem'],
  ['formver-ts', 'https://github.com/n3m6/formver-ts'],
  ['esverify', 'https://github.com/levjj/esverify'],
  ['RefScript', 'https://github.com/UCSD-PL/refscript'],
];

// Each row is a capability, the issue that tracks what RattleScript lacks, then one cell per tool in the order above.
// docs/comparisons/README.md has the evidence. Update both together.
const comparison = [
  [
    'Fit with your project',
    [
      ['JavaScript', null, 'Yes', 'No', 'No', 'No', 'Yes', 'No'],
      ['TypeScript', null, 'Yes', 'Yes', 'Yes', 'Yes', 'No', 'Yes'],
      ['JSDoc contracts', null, 'Yes', 'No', 'No', 'Yes', 'No', 'No'],
      ['Reads JavaScript types from JSDoc', null, 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['Installs with npm alone', null, 'Yes', 'No', 'Yes', 'No', 'No', 'No'],
      ['Every annotation can be a comment', null, 'Yes', 'Yes', 'No', 'Yes', 'No', 'Yes'],
      ['Contracts for library functions', null, 'Yes', 'Yes', 'Yes', 'No', 'Partial', 'Yes'],
      ['Restricts trusted contracts by package or file', null, 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['Runtime checks on exports', null, 'Yes', 'Yes', 'No', 'Yes', 'No', 'No'],
      ['Errors in the editor', null, 'Yes', 'No', 'Yes', 'No', 'Yes', 'Yes'],
    ],
  ],
  [
    'What a result tells you',
    [
      ['Models floating-point rounding', null, 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['Models NaN and Infinity', null, 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['Verifies the contents of split() results', null, 'Yes', 'Partial', 'No', 'No', 'No', 'No'],
      ['Proves that loops end', null, 'Yes', 'Yes', 'Optional', 'Yes', 'No', 'No'],
      ['Gives a failing input', null, 'Yes', 'No', 'Yes', 'Yes', 'Yes', 'No'],
      ['Writes a regression test', null, 'Yes', 'No', 'Yes', 'No', 'No', 'No'],
      ['Checks whether a contract allows trivial implementations', null, 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['Proofs checked without the solver', 503, 'Partial', 'Partial', 'No', 'Yes', 'No', 'No'],
    ],
  ],
  [
    'Help with writing contracts',
    [
      ['Infers loop invariants', 997, 'Partial', 'No', 'Partial', 'No', 'No', 'Yes'],
      ['Suggests contracts', null, 'Yes', 'No', 'Yes', 'No', 'No', 'No'],
      ['Reads Zod schemas', 910, 'Partial', 'No', 'Yes', 'No', 'No', 'No'],
      ['Handwritten lemmas', 993, 'Partial', 'Yes', 'No', 'No', 'Yes', 'No'],
    ],
  ],
  [
    'Code it accepts',
    [
      ['null and undefined', 1025, 'Partial', 'Yes', 'Yes', 'No', 'Yes', 'Yes'],
      ['throw', null, 'Yes', 'Partial', 'No', 'No', 'No', 'Yes'],
      ['try, catch and finally', null, 'Yes', 'No', 'Partial', 'No', 'No', 'No'],
      ['Arrays of objects', 598, 'Partial', 'Yes', 'Partial', 'Partial', 'Partial', 'Yes'],
      ['Tagged union parameters', null, 'Yes', 'Yes', 'Yes', 'Yes', 'No', 'Yes'],
      ['Generic functions', 392, 'Partial', 'Yes', 'Yes', 'Yes', 'Untyped', 'Yes'],
      ['Closures and function parameters', 491, 'Partial', 'Yes', 'Partial', 'No', 'Yes', 'Yes'],
      ['Writes to object parameters', null, 'Yes', 'No', 'Yes', 'No', 'No', 'Yes'],
      ['Classes', 811, 'Partial', 'Partial', 'Yes', 'No', 'Partial', 'Yes'],
      ['await', 894, 'Partial', 'No', 'Partial', 'No', 'No', 'No'],
    ],
  ],
];

// A different shape for each answer, so the table does not depend on colour alone.
const marks = {
  Yes: ['✓', styles.yes],
  Partial: ['●', styles.partial],
  No: ['■', styles.no],
};

export default function Home() {
  return (
    <Layout
      title="Find the inputs that break your JavaScript"
      description="Write a contract in a comment on ordinary JavaScript or TypeScript and get an input that breaks it. RattleScript is an experimental static verifier that runs locally."
    >
      <main className={styles.page}>
        <section className={styles.hero}>
          <div className={styles.intro}>
            <h1>
              Write a contract in a comment.
              <br />
              <em>Get an input that breaks it.</em>
            </h1>
            <p className={styles.lead}>
              RattleScript checks JavaScript and TypeScript against every input your contract permits, within its model.
              JSDoc contracts are comments and add nothing at runtime.
            </p>
            <CodeBlock language="bash" className={styles.install}>
              npm install -g @rattlescript/cli
            </CodeBlock>
            <div className={styles.actions}>
              <Link className="button button--primary button--lg" to="/playground">
                Try it in the browser
              </Link>
              <Link className="button button--outline button--primary button--lg" to="/docs/tutorial">
                Follow the tutorial
              </Link>
            </div>
            <p className={styles.status}>
              Experimental. Covers <Link to="/docs/supported">a subset of the language</Link>. Runs locally with the Z3
              solver.
            </p>
          </div>
          <div className={styles.demo}>
            <CodeBlock language="js" title="checkout.js" metastring="{8}">
              {contract}
            </CodeBlock>
            <Terminal label="Failing check" command="rts check checkout.js">
              <span className={styles.fail}>checkout.js:8:13{'  '}Postcondition failed</span>
              {'\n  8 |  * @ensures result >= 0n\n    |             '}
              <span className={styles.fail}>^</span>
              {'\n  Counterexample  '}
              <strong>price = 1, coupon = 1, credit = 1, $result = -1</strong>
              {'\n0 verified, 1 diagnostics'}
            </Terminal>
            <p className={styles.caption}>
              The coupon and the credit are each valid alone. Used together, the shop owes the customer.
            </p>
          </div>
        </section>

        <section aria-labelledby="entry-points">
          <h2 id="entry-points">Two ways to write a contract</h2>
          <div className={styles.columns}>
            <div>
              <h3>JSDoc, on the code you have</h3>
              <p>
                Add <code>@requires</code> and <code>@ensures</code> to an existing function. There is no build step.
                Some loops also need an invariant, which can be a comment too. Here is the fix, under the same comment:
              </p>
              <CodeBlock language="js" title="checkout.js">
                {fix}
              </CodeBlock>
              <Terminal label="Passing check" command="rts check checkout.js">
                <span className={styles.pass}>✓ amountDue</span>
                {
                  '\n  2 preconditions, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64\n1 verified, 0 diagnostics'
                }
              </Terminal>
              <Link to="/docs/jsdoc">Check JavaScript and TypeScript</Link>
            </div>
            <div>
              <h3>.rts modules, for new code</h3>
              <p>
                Write contracts as part of the function signature. <code>rts build checkout.rts</code> checks them, then
                emits plain JavaScript and a <code>.d.ts</code> file.
              </p>
              <CodeBlock language="ts" title="checkout.rts">
                {nativeModule}
              </CodeBlock>
              <Link to="/docs/rts">Write a RattleScript module</Link>
            </div>
          </div>
        </section>

        <section aria-labelledby="difference">
          <h2 id="difference">What types and tests miss here</h2>
          <dl className={styles.difference}>
            <div>
              <dt>Types</dt>
              <dd>
                <code>amountDue</code> returns a <code>bigint</code>. So is <code>-1n</code>. The type is right and the
                total is wrong.
              </dd>
            </div>
            <div>
              <dt>Tests</dt>
              <dd>
                <code>amountDue(100n, 10n, 20n)</code> returns <code>70n</code>, as expected. The bug stays hidden until
                someone thinks to try a large coupon with a large credit.
              </dd>
            </div>
            <div>
              <dt>Contracts</dt>
              <dd>
                <code>result &gt;= 0n</code> covers every permitted price, coupon and credit. The solver looks for one
                that breaks it.
              </dd>
            </div>
          </dl>
          <p>
            Keep your types and tests. A contract is also short enough to review when an AI wrote the function under it.{' '}
            <Link to="/docs/ai-agents">Use RattleScript with coding agents</Link>
          </p>
        </section>

        <section aria-labelledby="case-studies">
          <h2 id="case-studies">Case studies</h2>
          <div className={styles.columns}>
            <div>
              <h3>
                <Link to="/docs/case-studies/threejs">Three.js: a midpoint in the wrong place</Link>
              </h3>
              <p>
                Take a line from 1 to 5 and store its midpoint in its own start point. In Three.js r188,{' '}
                <code>line.at(0.5, line.start)</code> gives 4. The midpoint is 3. Running the code exposed it, and the
                solver then confirmed it from a contract.
              </p>
            </div>
            <div>
              <h3>
                <Link to="/docs/case-studies/checkout">Checkout: money that has to add up</Link>
              </h3>
              <p>
                Five short functions, each with a bug we planted and unit tests that pass. The solver finds an input
                that breaks each one, such as a one-cent bill split into two shares of zero.
              </p>
            </div>
          </div>
        </section>

        <section aria-labelledby="limits">
          <h2 id="limits">What it does not do</h2>
          <ul className={styles.limits}>
            <li>
              <strong>It does not prove your program correct.</strong> It checks the contracts you wrote and built-in
              safety rules such as array bounds. A weak contract can pass on wrong code.
            </li>
            <li>
              <strong>It does not cover all of JavaScript.</strong> An <code>async</code> function can only read the
              objects it gets, and a class method cannot be async.{' '}
              <Link to="/docs/supported">See what is supported</Link>
            </li>
            <li>
              <strong>It does not guard your callers at runtime.</strong> JSDoc contracts are comments, so validate
              outside input yourself.
            </li>
            <li>
              <strong>It does not verify itself.</strong> You trust the translator, Z3, the JavaScript emitter and the
              runtime. <Link to="/docs/verification#what-you-still-have-to-trust">Read the trust assumptions</Link>
            </li>
          </ul>
        </section>

        <section aria-labelledby="comparison">
          <h2 id="comparison">How it compares</h2>
          <p>
            RattleScript is inspired by {rattle}, a research preview of a Rust-like language whose verified backend
            carries proofs from its intermediate representation to x86-64 executables. RattleScript has no verified
            backend. It is an independent project, not affiliated with or endorsed by Anthropic.
          </p>
          <p>
            Other tools check contracts in JavaScript and TypeScript too. The goal is for RattleScript to do what each
            of them does, in one tool. It does not yet, and each gap links to its issue.
          </p>
          <div className={styles.tableWrap} role="region" aria-labelledby="comparison" tabIndex={0}>
            <table className={styles.comparison}>
              <thead>
                <tr>
                  <th scope="col">Capability</th>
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
                      {group}
                    </th>
                  </tr>
                  {rows.map(([capability, issue, ...cells]) => (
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
                          {i === 0 && issue && (
                            <>
                              {' '}
                              <a href={`https://github.com/bhouston/rattlescript/issues/${issue}`}>#{issue}</a>
                            </>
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
            and source. JavaScript number rules decide whether a proof holds when the code runs: Theorem 0.11.0 proves{' '}
            <code>0.1 + 0.2 === 0.3</code>, and RattleScript reports <code>0.30000000000000004</code>. esverify was last
            updated in 2023 and RefScript in 2019.{' '}
            <a href="https://github.com/bhouston/rattlescript/blob/main/docs/comparisons/README.md#how-the-javascript-and-typescript-tools-compare">
              See the evidence for each row
            </a>
          </p>
          <Link to="/docs/verification#how-it-compares-with-rattle">Compare RattleScript and Rattle in detail</Link>
        </section>
      </main>
    </Layout>
  );
}
