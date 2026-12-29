# See failures in your editor

A plugin for the TypeScript language service shows each failed contract at its position in `.ts` and `.js` files, with the counterexample in the message. It checks what is in the editor, saved or not. It gives the same results as the `verifyscript check` command, so run [a first check on the command line](tutorial.md) before you set it up.

## Set it up

Install the plugin at the root of your workspace.

```sh
npm install --save-dev @verifyscript/typescript-plugin
```

Add it to the `tsconfig.json` of your project. For `.js` files, also turn on `allowJs`.

```json
{
  "compilerOptions": {
    "plugins": [{ "name": "@verifyscript/typescript-plugin" }]
  }
}
```

**VS Code and editors based on it** look for plugins next to the TypeScript that they run. Do one of these:

- Add this line to your user settings. It works with the TypeScript of the editor in every workspace that has the plugin installed.

  ```json
  "js/ts.tsserver.pluginPaths": ["."]
  ```

- If your project uses TypeScript 5 or 6, run **TypeScript: Select TypeScript Version** and choose **Use Workspace Version**.

Then run **TypeScript: Restart TS Server**.

**Other editors** need no more settings if they run `tsserver` from the TypeScript 5 or 6 in your project.

The plugin needs `tsserver`. The language server of TypeScript 7 loads no plugins, so turn it off in the editor to use this one. Your build can still use TypeScript 7.

## Try it

Save this as `abs.ts`.

```ts
/**
 * @ensures positive: result >= 0n
 */
export function abs(x: bigint): bigint {
  if (x < -1n) return -x;
  return x;
}
```

The editor underlines the guarantee:

```text
Postcondition failed [positive]
Counterexample: x = -1, $result = -1
```

Change `-1n` to `0n`. The error disappears shortly after you stop typing.

### If nothing is underlined

Check these in order.

1. **The plugin is in the `tsconfig.json` that includes the file.** For a `.js` file, `allowJs` must be on.
2. **The TypeScript server has restarted.** Run **TypeScript: Restart TS Server** after each change of the setup.
3. **The editor runs `tsserver` and can find the plugin.** In VS Code, set `js/ts.tsserver.pluginPaths` or use the workspace version of TypeScript 5 or 6, as in [Set it up](#set-it-up). The language server of TypeScript 7 loads no plugins.
4. **The file has a contract.** A file without contracts is not checked, and `.rts` files are not shown.
5. **The command agrees.** Run `verifyscript check abs.ts`. If it reports the failure and the editor does not, read the log of the TypeScript server. In VS Code, run **TypeScript: Open TS Server log**. Messages from the check are there.
6. **The plugin has not stopped.** If the process of the check fails three times in a row, the plugin stops until you restart the TypeScript server.

## What it reports

The plugin gives the results of [`verifyscript check abs.ts`](tsconfig.md#which-files-are-checked) for each open file, with the same `tsconfig.json`. A file without contracts is not checked.

| Severity | Meaning                                                                                                                                                                                                                                                     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Error    | A failure with a [counterexample or solver model](diagnostics.md#read-a-model), a type error under strict settings, or any problem in a declaration with a contract or outside of functions                                                                 |
| Warning  | A problem without a model in a function that has no contract, such as an unsupported form. Also a problem in an imported file, which can keep functions in this one from being checked, and a check that could not run. These are on the first line of code |

`verifyscript check` fails for warnings too. An edit removes the results of the whole project until they are computed again, so a position never belongs to an older version of the file.

## Match the options of your command

If you run `verifyscript check` with options, set the same ones in the plugin entry.

```json
{ "name": "@verifyscript/typescript-plugin", "numericMode": "float64", "requirePostconditions": true }
```

| Option                                                                    | Command                                                       |
| ------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `"numericMode": "float64"`, `"mixed"` or `"safe-integer"`                 | `--float64`, `--mixed` or `--safe-integer`                    |
| `"isolated": true`                                                        | `--isolated`, for JavaScript files                            |
| `"approvedContracts": ["es", "node"]`                                     | `--approved-contracts es,node`. An empty list means `none`    |
| `requirePostconditions`, `requireCertificates`, `inlineCalls`, `failFast` | The option of the same name, such as `--require-certificates` |

With `"warnNumberTypes": true`, the editor also shows a warning at each [number without a numeric type](numbers.md#narrow-your-numbers), as `--warn-number-types` does.

Set `lib` and `types` in `compilerOptions`.

## Limits

- `.rts` files are not shown. Use `verifyscript check --watch` for them.
- The check runs in a process of its own for each open project, and never runs your code. The process can use 1 GB of memory. The editor stays responsive during a slow proof, and the next edit cancels it.
- A check of one file stops after five minutes. Run `verifyscript check` for such a file.
- If the process fails three times in a row, the plugin stops until you restart the TypeScript server.
- Messages from the process are in the log of the TypeScript server. In VS Code, run **TypeScript: Open TS Server log**.
