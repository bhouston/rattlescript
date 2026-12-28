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
  ['RattleScript', '/docs/supported'],
  ['LemmaScript', 'https://github.com/midspiral/LemmaScript'],
  ['Theorem', 'https://github.com/theoremts/theorem'],
  ['formver-ts', 'https://github.com/n3m6/formver-ts'],
  ['esverify', 'https://github.com/levjj/esverify'],
  ['RefScript', 'https://github.com/UCSD-PL/refscript'],
];

// Each row is a capability, the issue that tracks what RattleScript lacks, then one cell per tool in the order above.
// The page does not show the issue. docs/comparisons/README.md has the evidence and links each issue. Update both
// together.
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
      ['Runs a solver counterexample in JavaScript', null, 'Yes', 'No', 'No', 'No', 'Yes', 'No'],
      ['Writes a regression test', null, 'Yes', 'No', 'Yes', 'No', 'No', 'No'],
      ['Can require proof coverage of individual clauses in CI', null, 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['Checks whether a contract allows trivial implementations', null, 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['Proofs checked without the solver', 503, 'Partial', 'Partial', 'No', 'Yes', 'No', 'No'],
    ],
  ],
  [
    'Help with writing contracts',
    [
      ['Infers loop invariants', 997, 'Partial', 'No', 'Partial', 'No', 'No', 'Yes'],
      ['Reads loop annotations from a separate file', null, 'Yes', 'No', 'No', 'No', 'No', 'No'],
      ['Suggests preconditions and postconditions', null, 'Yes', 'No', 'Yes', 'No', 'No', 'No'],
      ['Reads Zod and Effect 3 schemas', 910, 'Partial', 'No', 'Yes', 'No', 'No', 'No'],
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
                Try the checkout example
              </Link>
              <Link className="button button--outline button--primary button--lg" to="/docs">
                Check your own function
              </Link>
            </div>
            <p className={styles.status}>
              Experimental. Works best on small functions such as price calculations, array lookups and geometry.{' '}
              <Link to="/docs/supported">Check which language features are supported.</Link> Runs locally with the Z3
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
                <code>@ensures result &gt;= 0n</code> and RattleScript finds the combination that breaks the rule.
              </p>
              <p>
                Keep your types and tests. A contract is also short enough to review when an AI wrote the function under
                it. <Link to="/docs/ai-agents">Use RattleScript with coding agents</Link>
              </p>
            </div>
            <div>
              <h3>Confirm the bug and fix it</h3>
              <p>
                On this example,{' '}
                <Link to="/docs/cli-guide#replay-a-counterexample">
                  <code>rts replay checkout.js</code>
                </Link>{' '}
                calls the exported function in Node and reports <code>confirmed result = -1n</code>. Only replay code
                you trust.
              </p>
              <p>Replace the last line of the function. The comment stays as it is, and there is no build step.</p>
              <CodeBlock language="js" title="checkout.js">
                {fix}
              </CodeBlock>
              <p>
                <code>rts check checkout.js</code> then ends with <code>1 verified, 0 diagnostics</code>: no permitted
                price, coupon and credit gives a negative total.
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
                <Link to="/docs/case-studies/threejs">Three.js: a midpoint in the wrong place</Link>
              </h3>
              <p>
                Take a line from 1 to 5 and store its midpoint in its own start point. In Three.js r188,{' '}
                <code>line.at(0.5, line.start)</code> gives 4. The midpoint is 3. RattleScript found it when we wrote a
                contract for the method.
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

        <section aria-labelledby="entry-points">
          <h2 id="entry-points">Two ways to write a contract</h2>
          <p>
            The example above uses JSDoc, on the code you have: add <code>@requires</code> and <code>@ensures</code> to
            an existing function. Some loops also need an invariant, which can be a comment too.{' '}
            <Link to="/docs/jsdoc">Check JavaScript and TypeScript</Link>
          </p>
          <p>
            For new code, a <code>.rts</code> module makes the contract part of the function signature.{' '}
            <code>rts build checkout.rts</code> checks it, then emits plain JavaScript and a <code>.d.ts</code> file.{' '}
            <Link to="/docs/rts">Write a RattleScript module</Link>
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
          <h2 id="comparison">Which verifier can I use on my existing JavaScript?</h2>
          <p>
            Other tools check contracts in JavaScript and TypeScript too. The first rows show which of them read the
            files you have. Each tool accepts a subset of its input language. For example, RattleScript can{' '}
            <Link to="/docs/cli-guide#replay-a-counterexample">replay scalar counterexamples</Link> and read{' '}
            <Link to="/docs/loop-invariants#keep-loop-annotations-in-a-separate-file">loop annotations in JSON</Link>{' '}
            for TypeScript functions.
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
                  {rows.map(([capability, , ...cells]) => (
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
            , with what each partial answer leaves out.
          </p>
        </section>
      </main>
    </Layout>
  );
}
