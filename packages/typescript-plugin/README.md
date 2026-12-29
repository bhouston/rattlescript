<p align="center">
  <a href="https://verifyscript.org/" target="_blank" rel="noopener noreferrer">
    <img alt="VerifyScript logo" src="https://raw.githubusercontent.com/bhouston/verifyscript/main/packages/docs/static/img/logo.svg" height="96">
  </a>
</p>
<br/>
<p align="center">
  <a href="https://www.npmjs.com/package/@verifyscript/typescript-plugin"><img src="https://img.shields.io/npm/v/%40verifyscript%2Ftypescript-plugin" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@verifyscript/typescript-plugin"><img src="https://img.shields.io/npm/dw/%40verifyscript%2Ftypescript-plugin" alt="npm downloads"></a>
  <a href="https://github.com/bhouston/verifyscript/actions/workflows/ci.yml"><img src="https://github.com/bhouston/verifyscript/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/bhouston/verifyscript/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="https://verifyscript.org/docs/editor"><img src="https://img.shields.io/badge/docs-editor-blue" alt="Documentation"></a>
  <a href="https://discord.gg/vSYc5CfRWH"><img src="https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&amp;logoColor=white" alt="Discord"></a>
</p>
<br/>

# @verifyscript/typescript-plugin

See failed [VerifyScript](https://github.com/bhouston/verifyscript) contracts and counterexamples in your editor as you type. This experimental plugin checks JavaScript and TypeScript files using the TypeScript language service (`tsserver`).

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
