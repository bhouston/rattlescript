---
title: Formal Verification of React
sidebar_label: React
---

# Formal Verification of React

[React](https://github.com/react/react) is a library for user interfaces. We used VerifyScript to formally check contracts on **305 functions and methods** and found **6 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/react.git
cd react
yarn install --ignore-scripts --frozen-lockfile
yarn verify
```

## Example contract

React keeps pending work in the bits of a number, its lanes. [`getHighestPriorityLane`](https://github.com/bhouston/react/blob/verifyscript-case-study/packages/react-reconciler/src/ReactFiberLane.js) returns the lowest bit. The contract says that the result is a single bit, that it is one of the lanes, that no lower lane exists, and that the result is 0 only without lanes.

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

Mount an input with `createRoot` and an `onCompositionEnd` handler. Dispatch `new CustomEvent('compositionend', {bubbles: true})` on the input. The [event plugin](https://github.com/bhouston/react/blob/verifyscript-case-study/packages/react-dom-bindings/src/events/plugins/BeforeInputEventPlugin.js) says to return `null` when there is no composition data. Instead it checks for a property on `null`, so the browser reports a TypeError and the handler never runs. We reproduced this with `onCompositionStart` and `onCompositionUpdate` too. It takes a custom event to trigger this example.

### No nesting warning for a caption outside a table

**The contract.** The HTML parser ignores the tags of table parts such as `<td>` and `<caption>` inside a `<div>`. React warns about nested tags that the parser changes, because they [cause a hydration error](https://github.com/bhouston/react/blob/verifyscript-case-study/packages/react-dom/src/__tests__/validateDOMNesting-test.js). So [`isTagValidWithParent`](https://github.com/bhouston/react/blob/verifyscript-case-study/packages/react-dom-bindings/src/client/validateDOMNesting.js) must refuse these tags inside a `<div>`:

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

**The contract.** After an error in a concurrent render, React renders once more without interruption, because the error may come from a store that changed in between. [`getLanesToRetrySynchronouslyOnError`](https://github.com/bhouston/react/blob/verifyscript-case-study/packages/react-reconciler/src/ReactFiberLane.js) chooses the work for this second attempt. If work is pending and a retry is allowed, there must be something to retry:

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

**The error.** The function [`suppressionAffectsFunction`](https://github.com/bhouston/react/blob/verifyscript-case-study/compiler/packages/babel-plugin-react-compiler/src/Entrypoint/Suppression.ts) says that a comment is within the function if it starts after the start of the function and has no end. It does not compare the start of the comment with the end of the function.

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

**The contract.** React adds `px` to a number in a style, except for properties without a unit. A prefix does not change whether a property has a unit, so [`isUnitlessNumber`](https://github.com/bhouston/react/blob/verifyscript-case-study/packages/react-dom-bindings/src/shared/isUnitlessNumber.js) must accept `WebkitBoxFlexGroup` like `boxFlexGroup`. VerifyScript finds that the result is false.

**The error.** The list has the name `WebKitBoxFlexGroup`, with a capital K. React's own spelling of the prefix is `Webkit`.

```jsx
renderToString(<div style={{ WebkitBoxFlexGroup: 1 }} />); // <div style="-webkit-box-flex-group:1px"></div>
renderToString(<div style={{ MozBoxFlexGroup: 1 }} />); // <div style="-moz-box-flex-group:1"></div>
```

**The correct behavior.** The value is `1`.

### Short property names do not count in hydration warnings

**The contract.** A hydration warning shows both versions of an attribute and shortens long values. Each property that it prints uses up a part of the available length. So [`getLengthAfterPropName`](https://github.com/bhouston/react/blob/verifyscript-case-study/packages/react-reconciler/src/ReactFiberHydrationDiffs.js) must not make more room:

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

Most React packages use Flow. A Flow signature can hide JSDoc types on another function in the same file ([#4252](https://github.com/bhouston/verifyscript/issues/4252)). The study uses Flow comments alongside JSDoc, and the compiler and ESLint checks erase TypeScript in memory. A parameter may describe only the fields a helper reads. For example, the keyboard event contract requires both `charCode` and `keyCode`, excluding the fallback for older browsers.

The Node and Bun versions of `byteLengthOfChunk` use `Buffer.byteLength`, but the isolated check sees `Buffer` only as a type ([#4139](https://github.com/bhouston/verifyscript/issues/4139)). For `fromHex`, the solver cannot show that parsing empty text in radix 16 returns `NaN` ([#4250](https://github.com/bhouston/verifyscript/issues/4250)). The study excludes developer tools, the React Native renderer and bundler integrations.
