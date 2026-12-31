<p align="center">
  <a href="https://verifyscript.org/" target="_blank" rel="noopener noreferrer">
    <img alt="VerifyScript" src="https://raw.githubusercontent.com/bhouston/verifyscript/main/packages/docs/static/img/lockup.svg" width="392">
  </a>
</p>
<p align="center">
  <a href="https://verifyscript.org/"><img src="https://raw.githubusercontent.com/bhouston/verifyscript/verifyscript-badges/verified.svg" alt="Monorepo verification coverage (IR, core and CLI)" title="Monorepo verification coverage (IR, core and CLI)"></a>
  <a href="https://github.com/bhouston/verifyscript/actions/workflows/coverage.yml"><img src="https://raw.githubusercontent.com/bhouston/verifyscript/verifyscript-badges/coverage.svg" alt="Monorepo test line coverage" title="Monorepo test line coverage"></a>
</p>
<br/>

# @verifyscript/ir

This package defines the [VerifyScript](https://github.com/bhouston/verifyscript) intermediate language and checks it with [Z3](https://github.com/Z3Prover/z3). It does not parse TypeScript, JSDoc or `.vts` files.

**Any release can change the intermediate language.** Pin an exact version if you build on it. To check JavaScript or TypeScript, use [`verifyscript`](https://www.npmjs.com/package/verifyscript) or [`@verifyscript/core`](https://www.npmjs.com/package/@verifyscript/core) instead.

## Check a function

A function is a plain object. This one returns its parameter and promises a result above zero:

```js
import { solve } from '@verifyscript/ir';

const loc = { file: 'example', line: 1, column: 1 };
const read = (name) => ({ kind: 'var', name, loc });
const zero = { kind: 'literal', value: 0n, loc };

const report = await solve([
  {
    name: 'same',
    loc,
    params: [{ name: 'x', sort: 'bigint' }],
    sort: 'bigint',
    requires: [],
    ensures: [{ result: 'result', expr: { kind: 'binary', op: '>', left: read('result'), right: zero, loc } }],
    body: [{ kind: 'return', expr: read('x'), loc }],
  },
]);
console.log(report.verified, report.diagnostics[0].message, report.diagnostics[0].counterexample);
```

```console
[] Postcondition failed { x: '0', '$result': '0' }
```

`solve` first calls `validate`, which rejects malformed functions: a name that is not declared, sorts that do not agree, a jump without a target, or a call that does not match its signature.

The [internals](https://verifyscript.org/docs/internals) describe the language and the engine, and the [source map](https://verifyscript.org/docs/internals/source-map) lists the modules.
