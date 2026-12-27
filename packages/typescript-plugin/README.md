# @rattlescript/typescript-plugin

Shows failed [RattleScript](https://github.com/bhouston/rattlescript) contracts in your editor, each with a counterexample. It works in `.ts` and `.js` files, in editors that run `tsserver`. Experimental.

```sh
npm install --save-dev @rattlescript/typescript-plugin
```

```json
{
  "compilerOptions": {
    "plugins": [{ "name": "@rattlescript/typescript-plugin" }]
  }
}
```

VS Code needs one more setting. The [guide](https://bhouston.github.io/rattlescript/docs/editor) explains it, along with the options and limits.
