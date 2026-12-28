# @rattlescript/typescript-plugin

[![npm version](https://img.shields.io/npm/v/%40rattlescript%2Ftypescript-plugin)](https://www.npmjs.com/package/@rattlescript/typescript-plugin)
[![npm downloads](https://img.shields.io/npm/dw/%40rattlescript%2Ftypescript-plugin)](https://www.npmjs.com/package/@rattlescript/typescript-plugin)
[![CI](https://github.com/bhouston/rattlescript/actions/workflows/ci.yml/badge.svg)](https://github.com/bhouston/rattlescript/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/bhouston/rattlescript/blob/main/LICENSE)
[![Documentation](https://img.shields.io/badge/docs-editor-blue)](https://bhouston.github.io/rattlescript/docs/editor)
[![Discord](https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&logoColor=white)](https://discord.gg/vSYc5CfRWH)

See failed [RattleScript](https://github.com/bhouston/rattlescript) contracts and counterexamples in your editor as you type. This experimental plugin checks JavaScript and TypeScript files using the TypeScript language service (`tsserver`).

[Editor guide](https://bhouston.github.io/rattlescript/docs/editor) · [Tutorial](https://bhouston.github.io/rattlescript/docs/tutorial) · [Playground](https://bhouston.github.io/rattlescript/playground) · [GitHub](https://github.com/bhouston/rattlescript)

## Set up the plugin

Install the plugin at the root of your workspace.

```sh
npm install --save-dev @rattlescript/typescript-plugin
```

Add the plugin to your `tsconfig.json`. For JavaScript files, also set `allowJs` to `true`.

```json
{
  "compilerOptions": {
    "plugins": [{ "name": "@rattlescript/typescript-plugin" }]
  }
}
```

In VS Code, run **TypeScript: Select TypeScript Version**, choose **Use Workspace Version** with TypeScript 5 or 6, then run **TypeScript: Restart TS Server**. See the [editor guide](https://bhouston.github.io/rattlescript/docs/editor) for other setups and troubleshooting.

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

To check the same contracts in CI, install [`@rattlescript/cli`](https://www.npmjs.com/package/@rattlescript/cli).
