<p align="center">
  <a href="https://verifyscript.org/" target="_blank" rel="noopener noreferrer">
    <img alt="VerifyScript" src="https://raw.githubusercontent.com/bhouston/verifyscript/main/packages/docs/static/img/lockup.svg" width="392">
  </a>
</p>
<p align="center">
  <a href="https://www.npmjs.com/package/@verifyscript/typescript-plugin"><img src="https://img.shields.io/npm/v/%40verifyscript%2Ftypescript-plugin" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@verifyscript/typescript-plugin"><img src="https://img.shields.io/npm/dw/%40verifyscript%2Ftypescript-plugin" alt="npm downloads"></a>
  <a href="https://github.com/bhouston/verifyscript/actions/workflows/ci.yml"><img src="https://github.com/bhouston/verifyscript/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://verifyscript.org/"><img src="https://raw.githubusercontent.com/bhouston/verifyscript/verifyscript-badges/verified.svg" alt="Monorepo verification coverage (IR, core and CLI)" title="Monorepo verification coverage (IR, core and CLI)"></a>
  <a href="https://github.com/bhouston/verifyscript/actions/workflows/coverage.yml"><img src="https://raw.githubusercontent.com/bhouston/verifyscript/verifyscript-badges/coverage.svg" alt="Monorepo test line coverage" title="Monorepo test line coverage"></a>
  <a href="https://github.com/bhouston/verifyscript/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="https://verifyscript.org/docs/editor"><img src="https://img.shields.io/badge/docs-editor-blue" alt="Documentation"></a>
  <a href="https://discord.gg/vSYc5CfRWH"><img src="https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&amp;logoColor=white" alt="Discord"></a>
</p>
<br/>

# @verifyscript/typescript-plugin

The [VerifyScript](https://github.com/bhouston/verifyscript) plugin shows failed contracts and counterexamples as you type. It uses the TypeScript language service (`tsserver`) to check JavaScript and TypeScript files.

[Editor guide](https://verifyscript.org/docs/editor) · [Tutorial](https://verifyscript.org/docs/tutorial) · [Playground](https://verifyscript.org/playground) · [GitHub](https://github.com/bhouston/verifyscript)

## Set up the plugin

Install the plugin at the root of your workspace.

```sh
npm install --save-dev @verifyscript/typescript-plugin
```

Add the plugin to your `tsconfig.json`. For JavaScript files, also set `allowJs` to `true`.

```json
{
  "compilerOptions": {
    "plugins": [{ "name": "@verifyscript/typescript-plugin" }]
  }
}
```

In VS Code, run **TypeScript: Select TypeScript Version**, choose **Use Workspace Version** with TypeScript 5 or 6, then run **TypeScript: Restart TS Server**. See the [editor guide](https://verifyscript.org/docs/editor) for other setups and troubleshooting.

## Try it

Save this as `abs.ts` in your project.

```ts
/** @ensures result >= 0n */
export function abs(x: bigint): bigint {
  if (x < -1n) return -x;
  return x;
}
```

The editor flags the contract because `abs(-1n)` returns `-1n`. Change the condition to `x < 0n` and the error disappears.

To check the same contracts in CI, install [`verifyscript`](https://www.npmjs.com/package/verifyscript).
