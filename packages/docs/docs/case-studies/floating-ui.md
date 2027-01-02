---
title: Formal Verification of Floating UI
sidebar_label: Floating UI
---

# Formal Verification of Floating UI

[Floating UI](https://github.com/floating-ui/floating-ui) positions tooltips, menus and other floating elements, and handles their keyboard and pointer events in React. We used VerifyScript to formally check contracts on **71 functions and methods** and found **10 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/floating-ui.git
cd floating-ui
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

[`getAvailableLength`](https://github.com/bhouston/floating-ui/blob/verifyscript-case-study/packages/core/src/middleware/size.ts) tells how long an element can be along one axis. The last clause covers a centered element, which grows to both sides. It holds only without `shift`. The [bug report](#bugs-found) shows when `availableWidth` can be too large.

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

**The error.** The search finds the text of the item, and then looks for the first item with this text. VerifyScript refutes that both are the same item. In [`useTypeahead`](https://github.com/bhouston/floating-ui/blob/verifyscript-case-study/packages/react/src/hooks/useTypeahead.ts), the search from item 1 finds the last item and reports item 0.

```tsx
const listRef = useRef(['Apple', 'Avocado', 'Apple']);
useTypeahead(context, { listRef, activeIndex, onMatch: setActiveIndex });
// pressing a four times calls onMatch with 0, 1, 0, 1
```

**The correct behavior.** The calls are 0, 1, 2 and 0.

### The up arrow can select a disabled item of a grid

**The contract.** If the item that has the focus and the last item are enabled, the up arrow ends on an enabled item.

**The error.** From the first row, [`getGridNavigatedIndex`](https://github.com/bhouston/floating-ui/blob/verifyscript-case-study/packages/react/src/utils/composite.ts) calculates the last item of the same column and does not look whether it is disabled. VerifyScript refutes the contract for a grid with 9 items.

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

**The error.** [`deepEqual`](https://github.com/bhouston/floating-ui/blob/verifyscript-case-study/packages/react-dom/src/utils/deepEqual.ts) compares the enumerable keys of two objects. An element from `document.createElement`, a `Map` and a `Date` have none, so any two of them count as equal. VerifyScript finds the case of an empty object and an empty array. React adds keys to the elements that it renders, so these work.

```tsx
const boundary = second ? elementB : elementA; // both from document.createElement
useFloating({ middleware: [shift({ boundary })] });
// after second becomes true, the middleware still receives elementA
```

**The correct behavior.** The middleware receives `elementB`.

### `limitShift` moves an element that does not overflow

**The contract.** The limiter “limits the shifting done in order to prevent detachment”. Its result has to lie between its lower and its upper limit.

**The error.** An offset larger than the floating element puts the lower limit above the upper one, and VerifyScript shows a result outside of the range. The documentation uses `rects.reference.width` as an offset, and references are often wider than their tooltips. [`limitShift`](https://github.com/bhouston/floating-ui/blob/verifyscript-case-study/packages/core/src/middleware/shift.ts) then moves an element to the lower limit even if there is nothing to shift.

```ts
// reference: x 100, width 100; floating element: width 40; view: width 300
shift({ limiter: limitShift({ offset: ({ rects }) => rects.reference.width }) });
// x is 160
```

**The correct behavior.** `x` is 130, as without the limiter.

### `availableWidth` is too large if `shift` only checks the cross axis

**The contract.** `availableWidth` “represents how wide the floating element can be before it will overflow its clipping context”. A centered element grows to both sides, so the smaller free space counts twice.

**The error.** VerifyScript refutes this if a `shift` middleware exists that does not move the element along this axis. [`size`](https://github.com/bhouston/floating-ui/blob/verifyscript-case-study/packages/core/src/middleware/size.ts) checks only that `shift` exists, and then takes the space on one side.

```ts
// reference: x 50, width 100; view: width 300; placement: bottom
[
  shift({ mainAxis: false, crossAxis: true }),
  size({ apply: ({ availableWidth }) => console.log(availableWidth) }), // 250
];
```

**The correct behavior.** The result is 200, as without `shift`.

### A zero offset is ignored

**The contract.** A numeric offset of zero should place the arrow at the edge, overriding its calculated coordinate. The study checks this in [`getArrowPosition`](https://github.com/bhouston/floating-ui/blob/verifyscript-case-study/packages/react/src/components/FloatingArrow.tsx), the calculation extracted from `FloatingArrow`.

```text
@ensures zero: staticOffset !== 0 || result === 0
```

**The error.** VerifyScript finds a calculated coordinate of 1 and a static offset of 0 for which the helper returns 1. The expression `staticOffset || coord` discards a numeric zero because it is falsy. With a calculated position of 43 pixels, `staticOffset={0}` leaves the arrow at 43 pixels. The string `'0'` works because it is truthy.

**The correct behavior.** Both forms place the arrow at 0.

## Suspected bugs

| Suspected bug                                                                                                                                                                                                  | Affected                | Why we are not sure                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------- |
| **An arrow can stick out by one pixel.** For an arrow of 10 pixels in a floating element of 10 pixels, shifted away from its reference, `arrow.x` is -1.                                                       | `arrow`                 | The code subtracts the pixel on purpose, and an arrow as wide as its element is unusual. |
| **A press on the left edge of a right-to-left element does not close.** With scrollbars that take no space, a press at `offsetX` 0 of a scrollable element counts as a press on the scrollbar. At 1 it closes. | `useDismiss`            | It affects a single column of pixels.                                                    |
| **The right arrow does nothing in a grid without an active item.** `ArrowRight` from -1 stays at -1, and `ArrowDown` goes to item 0.                                                                           | `getGridNavigatedIndex` | The documentation does not say where the navigation starts.                              |

## Why coverage stops here

The command reports 52 verified declarations, 12 diagnostics and 63 unchecked declarations. One diagnostic gives the [zero-offset counterexample](#a-zero-offset-is-ignored) in `getArrowPosition`. Others concern missing proofs for functions called by the middleware.

Hooks and middleware such as `useHover` and `offset` retain state in closures ([#491](https://github.com/bhouston/verifyscript/issues/491)). The geometry proofs leave browser reads and event handling unchecked. `getRectsByLine` additionally depends on operations on arrays of records ([#598](https://github.com/bhouston/verifyscript/issues/598)).
