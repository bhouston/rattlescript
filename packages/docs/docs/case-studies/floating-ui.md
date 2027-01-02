---
title: Formal Verification of Floating UI
sidebar_label: Floating UI
---

# Formal Verification of Floating UI

[Floating UI](https://github.com/floating-ui/floating-ui) positions tooltips, menus and other floating elements, and handles their keyboard and pointer events in React. We previously verified contracts on **71 of 783 functions and methods** and found that typing in a list never reaches a second item with the same label, that the up arrow in a grid can select a disabled item, and that `limitShift` can move an element that already fits.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 71 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   32 |                21 |                14 |              3 |    32 |         4 |      18 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/floating-ui.git
cd floating-ui
pnpm install --frozen-lockfile
pnpm verify
```

The batch review reproduced 53 of the 71 contract proofs and left 18 unmatched.

## Example contract

[`getAvailableLength`](https://github.com/bhouston/floating-ui/blob/verifyscript-contracts/packages/core/src/middleware/size.ts) tells how long an element can be along one axis. The last clause covers a centered element, which grows to both sides. It holds only without `shift`. The [bug report](#bugs-found) shows when `availableWidth` can be too large.

```ts
/**
 * @requires !isShifted || hasShift
 * @ensures moves: !isShifted || Object.is(result, length - startOverflow - endOverflow)
 * @ensures growsToEnd: isShifted || isCentered || growsToStart || !(result > length - endOverflow)
 * @ensures growsToStart: isShifted || isCentered || !growsToStart || !(result > length - startOverflow)
 * @ensures growsBothWays: hasShift || !isCentered || Object.is(result, length - 2 * Math.max(startOverflow, endOverflow))
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                        | Affected                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| **Typing never reaches a second item with the same label.** In the list `Apple`, `Avocado`, `Apple`, pressing `a` four times selects the items 0, 1, 0 and 1. ([known](https://github.com/floating-ui/floating-ui/issues/3538))                                                            | `useTypeahead`                                            |
| **Typing skips the first item after a key without a match.** In the list `Apple`, `Apricot`, pressing `x`, waiting 750 ms and pressing `a` selects item 1. Without the `x` it selects item 0. ([known](https://github.com/floating-ui/floating-ui/pull/3536))                              | `useTypeahead`                                            |
| **The up arrow can select a disabled item of a grid.** In a grid of 9 items in 3 columns with item 7 disabled, `ArrowUp` on item 1 wraps to item 7. ([known](https://github.com/floating-ui/floating-ui/pull/3540))                                                                        | `getGridNavigatedIndex`, `useListNavigation`, `Composite` |
| **The down arrow does not wrap if the last items of a column are disabled.** In the same grid, `getGridNavigatedIndex` keeps `ArrowDown` on item 4, and `Composite` moves to item 5. Item 1 is the next one in the column. ([known](https://github.com/floating-ui/floating-ui/pull/3540)) | `getGridNavigatedIndex`, `useListNavigation`, `Composite` |
| **`useFloating` keeps old middleware options.** If an option such as `boundary` changes from one element to another, and both come from `document.createElement`, the position is still calculated with the first one. A changed `Map` or `Date` has the same problem.                     | `useFloating`                                             |
| **`limitShift` moves an element that does not overflow.** With the documented offset `rects.reference.width`, a floating element 40 pixels wide next to a reference 100 pixels wide moves from 130 to 160.                                                                                 | `limitShift`                                              |
| **A client point at 0 is lost.** With `x: 0` and `y: 0`, the second measurement of the position returns the corner of the reference element. With `x: 1` and `y: 1` it returns the point.                                                                                                  | `useClientPoint`                                          |
| **`staticOffset={0}` has no effect.** The arrow stays at its calculated position, such as 43 pixels. The text `'0'` places it at 0.                                                                                                                                                        | `FloatingArrow`                                           |
| **Vendor-prefixed styles and custom properties get wrong transition names.** The list of transition properties contains `webkit-backdrop-filter` without the leading dash for `WebkitBackdropFilter`, and `--my-offset` for `--myOffset`.                                                  | `useTransitionStyles`                                     |
| **`availableWidth` is too large if `shift` only checks the cross axis.** With `mainAxis: false` and `crossAxis: true`, a reference 100 pixels wide at `x = 50` in a view of 300 pixels gives 250. An element of that width starts at -25. These options are unusual.                       | `size`                                                    |

The maintainers no longer develop `@floating-ui/react`, and closed the linked reports for this reason. They still develop the core and the DOM packages, with `limitShift`, `size` and the `useFloating` of `@floating-ui/react-dom`.

### Typing never reaches a second item with the same label

**The contract.** The search goes through the items after the last match and finds one of them. The index it reports has to be the index of this item.

**The error.** The search finds the text of the item, and then looks for the first item with this text. VerifyScript refutes that both are the same item. In [`useTypeahead`](https://github.com/bhouston/floating-ui/blob/verifyscript-contracts/packages/react/src/hooks/useTypeahead.ts), the search from item 1 finds the last item and reports item 0.

```tsx
const listRef = useRef(['Apple', 'Avocado', 'Apple']);
useTypeahead(context, { listRef, activeIndex, onMatch: setActiveIndex });
// pressing a four times calls onMatch with 0, 1, 0, 1
```

**The correct behavior.** The calls are 0, 1, 2 and 0.

### The up arrow can select a disabled item of a grid

**The contract.** If the item that has the focus and the last item are enabled, the up arrow ends on an enabled item.

**The error.** From the first row, [`getGridNavigatedIndex`](https://github.com/bhouston/floating-ui/blob/verifyscript-contracts/packages/react/src/utils/composite.ts) calculates the last item of the same column and does not look whether it is disabled. VerifyScript refutes the contract for a grid with 9 items.

```ts
getGridNavigatedIndex(
  { current: Array(9).fill(null) },
  {
    event,
    orientation: 'both',
    loop: true,
    rtl: false,
    cols: 3,
    disabledIndices: [7],
    minIndex: 0,
    maxIndex: 8,
    prevIndex: 1,
  },
); // 7, for the key ArrowUp
```

**The correct behavior.** The result is 4, the next enabled item above in the column.

### `useFloating` keeps old middleware options

**The contract.** The hook calculates the position again if the middleware changes. The function that compares the old and the new options may only call two values equal if they are.

**The error.** [`deepEqual`](https://github.com/bhouston/floating-ui/blob/verifyscript-contracts/packages/react-dom/src/utils/deepEqual.ts) compares the enumerable keys of two objects. An element from `document.createElement`, a `Map` and a `Date` have none, so any two of them count as equal. VerifyScript finds the case of an empty object and an empty array. React adds keys to the elements that it renders, so these work.

```tsx
const boundary = second ? elementB : elementA; // both from document.createElement
useFloating({ middleware: [shift({ boundary })] });
// after second becomes true, the middleware still receives elementA
```

**The correct behavior.** The middleware receives `elementB`.

### `limitShift` moves an element that does not overflow

**The contract.** The limiter “limits the shifting done in order to prevent detachment”. Its result has to lie between its lower and its upper limit.

**The error.** An offset larger than the floating element puts the lower limit above the upper one, and VerifyScript shows a result outside of the range. The documentation uses `rects.reference.width` as an offset, and references are often wider than their tooltips. [`limitShift`](https://github.com/bhouston/floating-ui/blob/verifyscript-contracts/packages/core/src/middleware/shift.ts) then moves an element to the lower limit even if there is nothing to shift.

```ts
// reference: x 100, width 100; floating element: width 40; view: width 300
shift({ limiter: limitShift({ offset: ({ rects }) => rects.reference.width }) });
// x is 160
```

**The correct behavior.** `x` is 130, as without the limiter.

### `availableWidth` is too large if `shift` only checks the cross axis

**The contract.** `availableWidth` “represents how wide the floating element can be before it will overflow its clipping context”. A centered element grows to both sides, so the smaller free space counts twice.

**The error.** VerifyScript refutes this if a `shift` middleware exists that does not move the element along this axis. [`size`](https://github.com/bhouston/floating-ui/blob/verifyscript-contracts/packages/core/src/middleware/size.ts) checks only that `shift` exists, and then takes the space on one side.

```ts
// reference: x 50, width 100; view: width 300; placement: bottom
[
  shift({ mainAxis: false, crossAxis: true }),
  size({ apply: ({ availableWidth }) => console.log(availableWidth) }), // 250
];
```

**The correct behavior.** The result is 200, as without `shift`.

## Suspected bugs

| Suspected bug                                                                                                                                                                                                  | Affected                | Why we are not sure                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------- |
| **An arrow can stick out by one pixel.** For an arrow of 10 pixels in a floating element of 10 pixels, shifted away from its reference, `arrow.x` is -1.                                                       | `arrow`                 | The code subtracts the pixel on purpose, and an arrow as wide as its element is unusual. |
| **A press on the left edge of a right-to-left element does not close.** With scrollbars that take no space, a press at `offsetX` 0 of a scrollable element counts as a press on the scrollbar. At 1 it closes. | `useDismiss`            | It affects a single column of pixels.                                                    |
| **The right arrow does nothing in a grid without an active item.** `ArrowRight` from -1 stays at -1, and `ArrowDown` goes to item 0.                                                                           | `getGridNavigatedIndex` | The documentation does not say where the navigation starts.                              |

## Why coverage stops here

Most of the code is React hooks and components, middleware and functions that read the page. The hooks and the middleware consist of closures, which VerifyScript does not verify. Support for closures would extend coverage the most, followed by DOM objects that can be `null` or that one function passes to another.

The table lists all 712 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                                                 | Functions | Example            | Issue                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------ | --------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Closures, callbacks and local functions                                                                                                    | 501       | `runFocus`         | [#491](https://github.com/bhouston/verifyscript/issues/491), [#1841](https://github.com/bhouston/verifyscript/issues/1841)                                                                                                                                       |
| DOM objects that can be `null`, that go to another function, or whose field or method is not supported, such as `scrollLeft` and `matches` | 76        | `getNodeScroll`    | [#1858](https://github.com/bhouston/verifyscript/issues/1858), [#2152](https://github.com/bhouston/verifyscript/issues/2152), [#2153](https://github.com/bhouston/verifyscript/issues/2153), [#2154](https://github.com/bhouston/verifyscript/issues/2154)       |
| React and Vue components and hooks, which call imported functions without a contract                                                       | 47        | `useHover`         | [#491](https://github.com/bhouston/verifyscript/issues/491), by design for imported packages                                                                                                                                                                     |
| Options and results that hold a function, and unions of such options                                                                       | 25        | `offset`           | [#491](https://github.com/bhouston/verifyscript/issues/491), [#1898](https://github.com/bhouston/verifyscript/issues/1898), [#2013](https://github.com/bhouston/verifyscript/issues/2013)                                                                        |
| An options parameter with the default `{}`                                                                                                 | 9         | `flip`             | [#1897](https://github.com/bhouston/verifyscript/issues/1897)                                                                                                                                                                                                    |
| Type parameters in a union or a cast, and a parameter that is a number or an object                                                        | 9         | `evaluate`         | [#1898](https://github.com/bhouston/verifyscript/issues/1898), [#1927](https://github.com/bhouston/verifyscript/issues/1927), [#2158](https://github.com/bhouston/verifyscript/issues/2158)                                                                      |
| Tests of the browser with `navigator`                                                                                                      | 7         | `isMac`            | [#1859](https://github.com/bhouston/verifyscript/issues/1859)                                                                                                                                                                                                    |
| Async functions that return an object                                                                                                      | 6         | `detectOverflow`   | [#1660](https://github.com/bhouston/verifyscript/issues/1660)                                                                                                                                                                                                    |
| `instanceof` with a class of another window or of a package                                                                                | 5         | `isElement`        | [on purpose](../supported/values.md), [#2005](https://github.com/bhouston/verifyscript/issues/2005)                                                                                                                                                              |
| Module variables that change                                                                                                               | 5         | `isWebKit`         | [#2166](https://github.com/bhouston/verifyscript/issues/2166)                                                                                                                                                                                                    |
| Arrays of DOM elements in a field, and arrays that can be missing                                                                          | 5         | `getMinListIndex`  | [#2155](https://github.com/bhouston/verifyscript/issues/2155)                                                                                                                                                                                                    |
| Untyped values, the `in` operator and a comparison of two `typeof` results                                                                 | 5         | `isReactEvent`     | [#2012](https://github.com/bhouston/verifyscript/issues/2012), [#2013](https://github.com/bhouston/verifyscript/issues/2013), [#2160](https://github.com/bhouston/verifyscript/issues/2160)                                                                      |
| Statements and loops such as `do … while` and `clearTimeout`, and an array local that takes a new array                                    | 5         | `getNodeAncestors` | [#1708](https://github.com/bhouston/verifyscript/issues/1708), [#1418](https://github.com/bhouston/verifyscript/issues/1418), [#2156](https://github.com/bhouston/verifyscript/issues/2156)                                                                      |
| Lookahead in a regular expression, arrays of tuples, `lastIndexOf` and a suppressed type error                                             | 4         | `contains`         | [#1932](https://github.com/bhouston/verifyscript/issues/1932), [#1716](https://github.com/bhouston/verifyscript/issues/1716), [#2164](https://github.com/bhouston/verifyscript/issues/2164), [on purpose](../tsconfig.md#suppressed-type-errors) for type errors |
| Sorting and searching in arrays of objects                                                                                                 | 2         | `getRectsByLine`   | [#598](https://github.com/bhouston/verifyscript/issues/598), [#1681](https://github.com/bhouston/verifyscript/issues/1681)                                                                                                                                       |
| A function without a result to describe                                                                                                    | 1         | `NOOP`             |                                                                                                                                                                                                                                                                  |

Other limitations made us rewrite code or drop a claim:

- `a / 2 - b / 2 >= 0` is undecided for `b <= a` ([#2165](https://github.com/bhouston/verifyscript/issues/2165)), so no contract claims it.
- `(count || 0) + 1` is undecided, and `count ? count + 1 : 1` verifies ([#1642](https://github.com/bhouston/verifyscript/issues/1642)).
- The remainder of a number with a fraction is not supported ([#1848](https://github.com/bhouston/verifyscript/issues/1848)), so the contracts say nothing about the column of a grid item.
- `Math.min(...values)` ([#2161](https://github.com/bhouston/verifyscript/issues/2161)), a conditional spread ([#2162](https://github.com/bhouston/verifyscript/issues/2162)) and a `flatMap` that returns an empty array for some elements ([#2163](https://github.com/bhouston/verifyscript/issues/2163)) have to become loops or statements.
- An object type written as a mapped type, such as `{ [key in Side]: number }`, is not accepted as a parameter ([#2159](https://github.com/bhouston/verifyscript/issues/2159)).

## Scope

The total covers the `src` folders of the packages `utils`, `core`, `dom`, `react-dom`, `react-native`, `react` and `vue`. It leaves out `devtools`, which is the page side of a browser extension. We tried every function in these seven packages.

The contracts cover placements and sides, overflow and shifting, the available size, scale and rounding, the position of the arrow, list and grid navigation, pointer checks and the safe area for hovering. Most of the verified functions are calculations that the branch moves out of a larger function, and the original functions call them. The unit tests of the project give the same results before and after these changes, with 480 passed and 37 skipped. We did not run its visual tests in a browser.

Many contracts state part of the behavior, such as a range or the result for a special value. A clause that is narrower than the documentation names a known limit. The contract for a bug often looks at the calculation alone, in a small model with single numbers. We confirmed each bug by calling the original library. The tests for the React bugs run in jsdom.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 53 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 32 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
