---
title: Formal Verification of React
sidebar_label: React
---

# Formal Verification of React

[React](https://github.com/react/react) is a library for user interfaces. We verified contracts on **305 of 5,778 functions and methods** and found six bugs. For example, a custom composition event can throw before React calls the input handler. React also misses a nesting warning for a `<caption>` outside a table, where hydration fails.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 305 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |               305 |                39 |             76 |   145 |        45 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/react.git
cd react
yarn install --ignore-scripts --frozen-lockfile
yarn verify
node --test verifyscript.test.mjs
```

The check verifies 305 functions. Last checked with VerifyScript 0.0.26.

## Example contract

React keeps pending work in the bits of a number, its lanes. [`getHighestPriorityLane`](https://github.com/bhouston/react/blob/verifyscript-contracts/packages/react-reconciler/src/ReactFiberLane.js) returns the lowest bit. The contract says that the result is a single bit, that it is one of the lanes, that no lower lane exists, and that the result is 0 only without lanes.

```js
/**
 * @param {int} lanes
 * @returns {int}
 * @ensures (result & (result - 1)) === 0
 * @ensures (lanes & result) === result
 * @ensures (lanes & (result - 1)) === 0
 * @ensures (result === 0) === ((lanes | 0) === 0)
 */
export function getHighestPriorityLane(lanes /*: Lanes */) /*: Lane */ {
  return lanes & -lanes;
}
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                                 | Affected                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| **No nesting warning for `<caption>`, `<col>` and `<colgroup>` outside a table.** `<div><caption>Title</caption></div>` gives no warning, and hydration of the server's HTML fails.                                                                                                                 | `createRoot`, `hydrateRoot`                   |
| **An error in a hidden `<Activity>` is not retried.** A component that throws once recovers in a visible `<Activity>`. In a hidden one, its error boundary keeps the fallback, also after it becomes visible (the project knows [the unreachable code](https://github.com/react/react/pull/24452)). | `Activity`                                    |
| **An `eslint-disable` comment after a component stops the compiler for it.** This needs a comment without `eslint-enable`, and the option `validateExhaustiveMemoizationDependencies: false`.                                                                                                       | `BabelPluginReactCompiler`                    |
| **The style `WebkitBoxFlexGroup: 1` becomes `1px`.** `MozBoxFlexGroup: 1` stays `1` ([known](https://github.com/react/react/pull/37857)).                                                                                                                                                           | `createRoot`, `hydrateRoot`, `renderToString` |
| **Objects with short property names are not shortened in hydration warnings.** 60 properties `k0` to `k59` give a line of 357 characters, and longer names give 129.                                                                                                                                | `hydrateRoot`                                 |
| **A custom composition event without detail throws before React calls the handler.** This affects all three phases.                                                                                                                                                                                 | `createRoot`                                  |

Mount an input with `createRoot` and an `onCompositionEnd` handler. Dispatch `new CustomEvent('compositionend', {bubbles: true})` on the input. The [event plugin](https://github.com/bhouston/react/blob/verifyscript-contracts/packages/react-dom-bindings/src/events/plugins/BeforeInputEventPlugin.js) says to return `null` when there is no composition data. Instead it checks for a property on `null`, so the browser reports a TypeError and the handler never runs. We reproduced this with `onCompositionStart` and `onCompositionUpdate` too. It takes a custom event to trigger this example.

### No nesting warning for a caption outside a table

**The contract.** The HTML parser ignores the tags of table parts such as `<td>` and `<caption>` inside a `<div>`. React warns about nested tags that the parser changes, because they [cause a hydration error](https://github.com/bhouston/react/blob/verifyscript-contracts/packages/react-dom/src/__tests__/validateDOMNesting-test.js). So [`isTagValidWithParent`](https://github.com/bhouston/react/blob/verifyscript-contracts/packages/react-dom-bindings/src/client/validateDOMNesting.js) must refuse these tags inside a `<div>`:

```text
Counterexample  tag = "colgroup", parentTag = "div", $result = true
```

**The error.** The tags are cases of a `switch` that share one rule: they need a certain parent. The rule for `<input>`, which is only wrong inside a `<select>`, stands between them. So `caption`, `col` and `colgroup` get the rule for `<input>`.

```jsx
createRoot(container).render(
  <div>
    <td />
  </div>,
);
// In HTML, <td> cannot be a child of <div>.
createRoot(container).render(
  <div>
    <caption />
  </div>,
);
// no warning

const page = (
  <div>
    <caption>Title</caption>
  </div>
);
container.innerHTML = renderToString(page); // the browser removes the <caption> tag
hydrateRoot(container, page);
// Hydration failed because the server rendered HTML didn't match the client.
```

**The correct behavior.** React warns that `<caption>` cannot be a child of `<div>`, as for `<td>`.

### An error in a hidden Activity is not retried

**The contract.** After an error in a concurrent render, React renders once more without interruption, because the error may come from a store that changed in between. [`getLanesToRetrySynchronouslyOnError`](https://github.com/bhouston/react/blob/verifyscript-contracts/packages/react-reconciler/src/ReactFiberLane.js) chooses the work for this second attempt. If work is pending and a retry is allowed, there must be something to retry:

```text
@ensures implies((root.errorRecoveryDisabledLanes & originallyAttemptedLanes) === 0 && root.pendingLanes !== 0, result !== 0)
Counterexample  root.pendingLanes = 536870912, $result = 0
```

**The error.** The number 536870912 is the lane of hidden content, `OffscreenLane`. The code removes this lane from the pending lanes and then looks for it in the rest. It never finds it, so the branch that returns `OffscreenLane` cannot run.

```jsx
let renders = 0;
function Child() {
  if (renders++ === 0) throw new Error('flaky');
  return 'ok';
}
const App = ({ mode }) => (
  <Activity mode={mode}>
    <b>
      <ErrorBoundary fallback="fallback">
        <Child />
      </ErrorBoundary>
    </b>
  </Activity>
);
// first render with mode="visible": <b>ok</b>
// first render with mode="hidden":  <b style="display: none;">fallback</b>
// then mode="visible":              <b style="">fallback</b>
```

**The correct behavior.** React retries the hidden content too, and shows `ok`.

### An eslint-disable comment stops the compiler for the component above it

**The contract.** The compiler skips a component if a comment turns off a React lint rule in it or around it. A comment that starts after the end of the component does neither:

```text
Counterexample  disableStart = 0, enableEnd = null, fnEnd = 0, $result = true
```

**The error.** The function [`suppressionAffectsFunction`](https://github.com/bhouston/react/blob/verifyscript-contracts/compiler/packages/babel-plugin-react-compiler/src/Entrypoint/Suppression.ts) says that a comment is within the function if it starts after the start of the function and has no end. It does not compare the start of the comment with the end of the function.

```jsx
// environment: { validateExhaustiveMemoizationDependencies: false }
function First(props) {
  return <div onClick={() => props.go(1)}>{props.a}</div>;
}
/* eslint-disable react-hooks/rules-of-hooks */
// React Compiler has skipped optimizing this component because one or more React ESLint rules were disabled
```

With the default options, the compiler ignores these comments.

**The correct behavior.** The compiler optimizes `First`, as it does without the comment.

### WebkitBoxFlexGroup gets a unit

**The contract.** React adds `px` to a number in a style, except for properties without a unit. A prefix does not change whether a property has a unit, so [`isUnitlessNumber`](https://github.com/bhouston/react/blob/verifyscript-contracts/packages/react-dom-bindings/src/shared/isUnitlessNumber.js) must accept `WebkitBoxFlexGroup` like `boxFlexGroup`. VerifyScript finds that the result is false.

**The error.** The list has the name `WebKitBoxFlexGroup`, with a capital K. React's own spelling of the prefix is `Webkit`.

```jsx
renderToString(<div style={{ WebkitBoxFlexGroup: 1 }} />); // <div style="-webkit-box-flex-group:1px"></div>
renderToString(<div style={{ MozBoxFlexGroup: 1 }} />); // <div style="-moz-box-flex-group:1"></div>
```

**The correct behavior.** The value is `1`.

### Short property names do not count in hydration warnings

**The contract.** A hydration warning shows both versions of an attribute and shortens long values. Each property that it prints uses up a part of the available length. So [`getLengthAfterPropName`](https://github.com/bhouston/react/blob/verifyscript-contracts/packages/react-reconciler/src/ReactFiberHydrationDiffs.js) must not make more room:

```text
@ensures neverGrows: result <= maxLength
Counterexample  propName = "", $result = maxLength + 2
```

**The error.** The code subtracts the length of the name minus 2. A name with two characters is free, and a name with one character adds room.

```jsx
// The server sends <div></div>, and the client renders <div data-x={value} />.
// value = { k0: 1, …, k59: 1 }:                    the line has 357 characters and shows 58 properties
// value = { longerPropertyName0: 1, … }, also 60: the line has 129 characters and shows 5 properties
```

**The correct behavior.** Both lines are about 120 characters long.

## Suspected bugs

| Suspected bug                                                                                                                                                               | Affected                    | Why we are not sure                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------ |
| **The compiler does not recognize the result of `useReducer` as stable.** `isUseReducerType` tests for a function, but the result is an array, which has the kind `Object`. | `isStableTypeContainer`     | We found no difference in the compiled code.                                               |
| **`>>>` is missing in the list of operators with a primitive result.** `>>` and `<<` are in it.                                                                             | `isPrimitiveBinaryOp`       | The compiled code is the same for `x >>> 0` and `x >> 0`.                                  |
| **Two equal phi types are never equal.** Every path of the function returns false.                                                                                          | `phiTypeEquals`             | We found no difference in the compiled code.                                               |
| **`Promise.any` is missing in the list of functions that create a promise.** `Promise.all` and `Promise.race` are in it.                                                    | `isPromiseCreationInternal` | It only affects debug information of Server Components, and we did not see a wrong output. |

## Why coverage stops here

Most React packages use Flow. A checked function with a Flow signature can hide the JSDoc types of other functions in the same file ([#4252](https://github.com/bhouston/verifyscript/issues/4252)). The study uses Flow comments such as `/*: T */` alongside JSDoc for the checked signatures. For the TypeScript files of the compiler and the ESLint plugin, a script removes the types before the check.

This works well for calculations: lanes, text, attribute names, tags and predicates. Most other functions work on fibers, tasks, DOM nodes or syntax trees, change module variables or contain other functions. Another 223 functions have nothing to state. Support for nested functions and callbacks would extend coverage the most.

| Limitation                                                                                                 | Functions | Example                      | Issue                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------- | --------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A nested function, or a function that contains, receives or returns one                                    | 1,843     | `act`                        | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                   |
| A parameter that refers to its own type, such as a fiber, a task, a DOM node or a syntax tree              | 665       | `isFiberContainedByFragment` | [#2194](https://github.com/bhouston/verifyscript/issues/2194)                                                                                                                                                                                                 |
| A module variable that changes                                                                             | 509       | `getWorkInProgressRoot`      | [#2166](https://github.com/bhouston/verifyscript/issues/2166), [#1719](https://github.com/bhouston/verifyscript/issues/1719)                                                                                                                                  |
| `__DEV__`, a constant that only the build defines                                                          | 502       | `popActScope`                | See below                                                                                                                                                                                                                                                     |
| An import by package name, such as `shared/ReactFeatureFlags`                                              | 361       | `cacheSignal`                | [#2260](https://github.com/bhouston/verifyscript/issues/2260)                                                                                                                                                                                                 |
| A file that uses `eval`                                                                                    | 254       | `hasGCedResponse`            | [On purpose](../supported/older-javascript.md#eval-and-function)                                                                                                                                                                                              |
| Nothing to state: the function is empty, always throws, returns a constant or only passes its arguments on | 223       | `useState`                   | None                                                                                                                                                                                                                                                          |
| A TypeScript file with an `enum`, whose types cannot simply be removed                                     | 220       | `CompilerError.create`       | [On purpose](../unsupported.md#enums)                                                                                                                                                                                                                         |
| A change to an object, array or `Map` that the function receives                                           | 190       | `markRootPinged`             | [#1583](https://github.com/bhouston/verifyscript/issues/1583), [#1630](https://github.com/bhouston/verifyscript/issues/1630)                                                                                                                                  |
| A result that is a received object, or a new object with nested or nullable fields                         | 147       | `createUpdate`               | [#1585](https://github.com/bhouston/verifyscript/issues/1585), [#1632](https://github.com/bhouston/verifyscript/issues/1632)                                                                                                                                  |
| A call of a function without a contract, because another cause blocks that function                        | 97        | `onlyChild`                  | The other rows                                                                                                                                                                                                                                                |
| A call to the DOM or the host, or of a method of an object parameter                                       | 92        | `hasRole`                    | [#1637](https://github.com/bhouston/verifyscript/issues/1637), [#1852](https://github.com/bhouston/verifyscript/issues/1852)                                                                                                                                  |
| A method that uses nested objects, or changes an array, in a field or a parameter                          | 85        | `isIdOrNameUsed`             | [#1723](https://github.com/bhouston/verifyscript/issues/1723), [#2001](https://github.com/bhouston/verifyscript/issues/2001), [#2035](https://github.com/bhouston/verifyscript/issues/2035) and [#2264](https://github.com/bhouston/verifyscript/issues/2264) |
| An old-style constructor or its methods                                                                    | 84        | `ReactDOMRoot`               | [On purpose](../supported/older-javascript.md#this-outside-a-class)                                                                                                                                                                                           |
| A value with several types, `in`, `instanceof`, or a loop over unknown properties                          | 40        | `getCurrentGestureOffset`    | [#1927](https://github.com/bhouston/verifyscript/issues/1927), [#2013](https://github.com/bhouston/verifyscript/issues/2013)                                                                                                                                  |
| An imported class, such as `CompilerError`                                                                 | 38        | `makeTypeId`                 | [#2261](https://github.com/bhouston/verifyscript/issues/2261)                                                                                                                                                                                                 |
| A method of an object literal, or a function without a name                                                | 24        | `keyCode`                    | [#1841](https://github.com/bhouston/verifyscript/issues/1841)                                                                                                                                                                                                 |
| Other causes, including the examples below                                                                 | 70        | `murmurhash3_32_gc`          | See below                                                                                                                                                                                                                                                     |

This survey groups functions by the first source pattern we found. We tried contracts on several examples in most groups and searched for similar code. The Flow and Babel parsers used for this survey find 36 fewer functions than the TypeScript parser used for the total. The survey includes seven Flight helpers that now have proofs. The production inventory leaves 5,473 functions without proofs.

A pattern alone need not prevent verification. For instance, 71 functions across 19 files use a compound guard with `__DEV__`. An isolated check can reason about `if (__DEV__ && requested)` with a Boolean parameter, but a guard in React can also depend on a build flag or a field of a mutable task.

These examples show where further coverage stops.

- `byteLengthOfChunk` needs `Buffer.byteLength` in the Node and Bun streams. With `--isolated --types node`, VerifyScript recognizes `Buffer` only as a type ([#4139](https://github.com/bhouston/verifyscript/issues/4139)).
- For `fromHex`, VerifyScript cannot establish that parsing the empty string with radix 16 yields `NaN` ([#4250](https://github.com/bhouston/verifyscript/issues/4250)).

## Scope

The total covers the production code of `react`, `react-dom`, `react-dom-bindings`, `react-reconciler`, `react-server`, `react-client`, `scheduler`, `shared`, `react-is`, `react-refresh`, `use-sync-external-store`, `use-subscription`, `eslint-plugin-react-hooks`, React Compiler and its runtime. Tests, build scripts, developer tools, the React Native renderer and the bundler integrations are not part of it.

The contracts cover lanes and event priorities, the comparison of scheduled tasks, tree identifiers, escaping of HTML, headers and the Server Components protocol, attribute names and styles, nested tags, hydration text, the choice of events, the messages of the ESLint rules, small helpers of the servers, and the type predicates, results, sets and printers of the compiler. They cover 100 of 588 files. [Generated inputs](https://github.com/bhouston/react/blob/verifyscript-contracts/verifyscript.test.mjs) also check Enter, control characters and printable keys in `getEventCharCode`, and how four warning helpers describe missing and empty values.

In [ReactFlightServer.js](https://github.com/bhouston/react/blob/verifyscript-contracts/packages/react-server/src/ReactFlightServer.js), six encoders produce the expected tag and a nonempty suffix. Their contracts fix the full encoding of IDs 0 and 16. The decoder `fromHex` maps `10` to 16 and both `ff` and `FF` to 255. Generated tests also round-trip IDs from 0 through 16,777,215 and try both letter cases. The general round trip remains unproved. Both Flight server tests pass before and after the edits.

The contract review finds 115 contracts that allow only one result. Of those, 76 repeat the body. Another 145 allow more than one result, for example because they cover only certain tags or events. The review leaves the remaining 45 undecided. Many parameters have a smaller type in the contract than in React, with only the fields that the function reads. Where React accepts any type, as in the fields of `Result` in the compiler, the contract covers one type, such as a text.

The bugs occur with the default feature flags of the stable release channel. We confirmed them on the original code through the public API. The contract for key codes assumes that the event has both `charCode` and `keyCode`. It leaves out the fallback for older browsers.

Rewrites keep the behavior: some calculations are now small functions, constants of combined lanes are written as numbers, and `indexOf(x) !== -1` is `includes(x)`. The compiler's type predicates have moved to a file without an `enum`. The stable-channel React Children and DOM Fizz Server suites pass all 277 tests before and after these changes. We installed the dependencies with install scripts disabled.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258158011) verified 298 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. The trial used the inventory before the seven serializer and parser contracts were added. The complete branch verifies 305 functions without switching on either assumption. See [how to interpret these checks](index.md#comparing-check-settings).
