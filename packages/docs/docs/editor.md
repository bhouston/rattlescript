# See failures in your editor

A plugin for the TypeScript language service shows each failed contract at its position in `.ts` and `.js` files, with the counterexample in the message. It checks what is in the editor, saved or not.

## Set it up

Install the plugin at the root of your workspace.

```sh
npm install --save-dev @rattlescript/typescript-plugin
```

Add it to the `tsconfig.json` of your project. For `.js` files, also turn on `allowJs`.

```json
{
  "compilerOptions": {
    "plugins": [{ "name": "@rattlescript/typescript-plugin" }]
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

## What it reports

The plugin gives the results of [`rts check abs.ts`](tsconfig.md#which-files-are-checked) for each open file, with the same `tsconfig.json`. A file without contracts is not checked.

| Severity | Meaning                                                                                                                                                                                                                                                     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Error    | A failure with a [counterexample or solver model](diagnostics.md#read-a-model), a type error under strict settings, or any problem in a declaration with a contract or outside of functions                                                                 |
| Warning  | A problem without a model in a function that has no contract, such as an unsupported form. Also a problem in an imported file, which can keep functions in this one from being checked, and a check that could not run. These are on the first line of code |

`rts check` fails for warnings too. An edit removes the results of the whole project until they are computed again, so a position never belongs to an older version of the file.

## Match the options of your command

If you run `rts check` with options, set the same ones in the plugin entry.

```json
{ "name": "@rattlescript/typescript-plugin", "numericMode": "float64", "requirePostconditions": true }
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

- `.rts` files are not shown. Use `rts check --watch` for them.
- The check runs in a process of its own for each open project, and never runs your code. The process can use 1 GB of memory. The editor stays responsive during a slow proof, and the next edit cancels it.
- A check of one file stops after five minutes. Run `rts check` for such a file.
- If the process fails three times in a row, the plugin stops until you restart the TypeScript server.
- Messages from the process are in the log of the TypeScript server. In VS Code, run **TypeScript: Open TS Server log**.
