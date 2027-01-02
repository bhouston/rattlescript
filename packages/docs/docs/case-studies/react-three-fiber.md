---
title: Formal Verification of React Three Fiber
sidebar_label: React Three Fiber
---

# Formal Verification of React Three Fiber

[React Three Fiber](https://github.com/pmndrs/react-three-fiber) is a React renderer for three.js. We previously verified contracts on **32 of 514 functions and methods** and found that the size of the viewport ignores the zoom of a perspective camera, that removing a prop of a light sets it to 0 instead of its default, and that an object with a pointer capture can get each event twice.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 32 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                 0 |                 0 |              0 |     0 |         0 |      32 |

32 study proofs have no matching result in the review run.

## Run it yourself

`yarn verify` checks the contracts kept on the study branch. It does not run the small models or the public API examples we used to find the 11 bugs. The branch keeps the original behavior. Some contracts deliberately leave out cases that fail.

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/react-three-fiber.git
cd react-three-fiber
yarn install --frozen-lockfile
yarn verify
```

The batch check did not finish. The table retains the previous review. The bundled React reconciler temporarily sets Error.prepareStackTrace. The study keeps this code in scope.

### Reproduce the lost frame delta

[`getFrameDelta`](https://github.com/bhouston/react-three-fiber/blob/verifyscript-contracts/packages/test-renderer/src/helpers/frames.ts) returns `deltas[frame] || undefined`. Its postcondition starts with `deltas[frame] === 0 ||`, so it says nothing about the result for zero. To require the helper to preserve zero, remove that exception in a temporary copy. From the root of the fork, run this in a POSIX shell with the pinned CLI.

```sh
tmpdir=$(mktemp -d)
sed 's/deltas\[frame\] === 0 || //' packages/test-renderer/src/helpers/frames.ts > "$tmpdir/frames.ts"
cli="$PWD/node_modules/.bin/vsc"
(cd "$tmpdir" && "$cli" check frames.ts)
```

Expect `Postcondition failed [given]` and exit code 1. A counterexample is `deltas = [-0]`, `frame = 0`, and `result = undefined`. Both signs of zero are falsy in JavaScript. This checks the helper alone, outside the project's import graph.

## Example contract

[`compareHits`](https://github.com/bhouston/react-three-fiber/blob/verifyscript-contracts/packages/fiber/src/core/calculations.ts) orders the objects below the pointer. A higher priority comes first, and then the nearer object.

```ts
/**
 * @requires Number.isInteger(aPriority) && aPriority >= -1000 && aPriority <= 1000
 * @requires Number.isInteger(bPriority) && bPriority >= -1000 && bPriority <= 1000
 * @requires Number.isFinite(aDistance) && Number.isFinite(bDistance)
 * @ensures higher: !(aPriority > bPriority) || result < 0
 * @ensures lower: !(aPriority < bPriority) || result > 0
 * @ensures nearer: aPriority !== bPriority || !(aDistance < bDistance) || result < 0
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                 | Affected                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| **Removing a prop of a light or an instanced mesh sets it to 0.** When `<pointLight color="red" intensity={5} />` becomes `<pointLight />`, the light is black with the intensity 0. The defaults are white and 1. An `<instancedMesh>` that loses `visible` or `scale` disappears. | `diffProps`               |
| **The viewport ignores the zoom of a perspective camera.** At `zoom: 2`, `viewport.height` is 7.67, as at `zoom: 1`. The visible height is 3.84.                                                                                                                                    | `createStore`, `useThree` |
| **`viewport.factor` is always 1 for an orthographic camera.** With `zoom: 50` and a canvas of 1,280 pixels, `viewport.width` is 25.6, and `size.width / viewport.width` is 50.                                                                                                      | `createStore`, `useThree` |
| **The `quaternion` of the `camera` prop has no effect.** The camera looks at the center instead. The same orientation as `rotation` works.                                                                                                                                          | `createRoot`, `Canvas`    |
| **An object that captures the pointer gets events twice.** If a group captures the pointer and the pointer is over its child, one movement calls `onPointerMove` of the group twice. ([known](https://github.com/pmndrs/react-three-fiber/issues/2248))                             | `createEvents`            |
| **A child that is added before a material goes to the end.** In a mesh with the children `a`, a material and `b`, adding `a` later gives the order `b`, `a`.                                                                                                                        | `insertBefore`            |
| **`useLoader.preload` does not help with a nested list of URLs.** After `useLoader.preload(L, [['a.png', 'b.png']])`, the component with the same list loads the files again.                                                                                                       | `useLoader`               |
| **`matcap` textures are not marked as sRGB.** The texture of `map` gets the color space `srgb`, and the one of `matcap` keeps none. The migration guide says that color textures of built-in materials are handled automatically.                                                   | `applyProps`              |
| **`advanceFrames` loses values of a list.** `advanceFrames(2, [0.5, 0])` calls `useFrame` with 0.5 and `undefined`, and `advanceFrames(3, [0.5, 0.25])` ends with `undefined`.                                                                                                      | `advanceFrames`           |
| **Objects share their `userData` after the prop is removed.** If two meshes lose their `userData` prop, setting `userData.selected` on one also sets it on the other.                                                                                                               | `diffProps`               |
| **A removed prop without a default stays.** When `<mesh customDepthMaterial={material} />` becomes `<mesh />`, the mesh keeps the material.                                                                                                                                         | `diffProps`, `applyProps` |

### Removing a prop of a light sets it to 0

**The contract.** A removed prop gets the default of the object again. For a `<mesh>` it does: `visible` returns to `true` and `scale` to 1.

**The error.** [`diffProps`](https://github.com/bhouston/react-three-fiber/blob/verifyscript-contracts/packages/fiber/src/core/utils.tsx) reads the default from a new object, but only if the constructor declares no required parameters. Otherwise it takes 0. VerifyScript refutes that the result equals the default. `THREE.PointLight` declares two parameters without a default value, and `THREE.InstancedMesh` three.

```tsx
root.render(<pointLight color="red" intensity={5} decay={1} />);
root.render(<pointLight />);
// color 000000, intensity 0, decay 0
```

**The correct behavior.** The color is `ffffff`, the intensity 1 and the decay 2, as in `new THREE.PointLight()`.

### The viewport ignores the zoom of a perspective camera

**The contract.** `viewport` is the “canvas viewport size in three.js units”, which is the size of the visible area at the center. A zoom of 2 halves it.

**The error.** [`createStore`](https://github.com/bhouston/react-three-fiber/blob/verifyscript-contracts/packages/fiber/src/core/store.ts) uses the field of view and the distance, and divides by the zoom only for an orthographic camera. VerifyScript shows that a zoom of 2 gives the height of a zoom of 1. A plane that should fill the view is then twice as large.

```tsx
<Canvas camera={{ zoom: 2, position: [0, 0, 5] }}>
// useThree().viewport.height is 7.673269879789604
```

**The correct behavior.** The height is 3.836634939894802, as from the method `getViewSize` of the three.js camera.

### `viewport.factor` is always 1 for an orthographic camera

**The contract.** The type describes `factor` as `size.width / viewport.width`, so it converts pixels to units of the scene.

**The error.** The same function returns the constant 1 for an orthographic camera. VerifyScript refutes the contract for a zoom other than 1.

```tsx
<Canvas orthographic camera={{ zoom: 50 }}>
// 1,280 pixels wide: viewport.width is 25.6 and viewport.factor is 1
```

**The correct behavior.** The factor is 50. For a perspective camera, `factor` matches its description.

### The `quaternion` of the `camera` prop has no effect

**The contract.** The prop takes “props that go into the default camera”. A camera with a given orientation keeps it.

**The error.** [`applyRootConfiguration`](https://github.com/bhouston/react-three-fiber/blob/verifyscript-contracts/packages/fiber/src/core/configuration.ts) turns the camera to the center unless the prop contains `rotation`. VerifyScript finds the case with a `quaternion` and no `rotation`. The form `'rotation-y': 1` is lost in the same way.

```tsx
const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 1, 0));
<Canvas camera={{ position: [0, 0, 5], quaternion }}>
// camera.quaternion is [0, 0, 0, 1]
```

**The correct behavior.** The camera has the given orientation, [0, 0.479, 0, 0.878], as with `rotation: [0, 1, 0]`.

### An object that captures the pointer gets events twice

**The contract.** One pointer event calls a handler of an object once.

**The error.** [`createEvents`](https://github.com/bhouston/react-three-fiber/blob/verifyscript-contracts/packages/fiber/src/core/events.ts) adds the captured object to the hits unless it is there already. It compares the captured object with the object that the ray hit, and not with the parents that the event bubbles to. VerifyScript finds a parent that is added a second time.

```tsx
<group
  onPointerDown={(event) => event.target.setPointerCapture(event.pointerId)}
  onPointerMove={() => console.log('move')}
>
  <mesh geometry={geometry} />
</group>
// one movement over the mesh after a press logs move twice
```

**The correct behavior.** It logs `move` once, as before the press.

## Suspected bugs

| Suspected bug                                                                                                                                                                                      | Affected                | Why we are not sure                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| **A request for one frame cancels earlier requests.** With `frameloop="demand"`, `invalidate(10)` requests 10 frames, and a following `invalidate()` leaves 1.                                     | `invalidate`            | The maintainers changed this function to keep frames from piling up.                                       |
| **`onLostPointerCapture` and `onPointerCancel` are never called.** The types offer both handlers. After a press, a `pointercancel` and a `lostpointercapture` event, only `onPointerDown` has run. | `createEvents`          | The documentation does not list these two events.                                                          |
| **`performance.max` does not limit the first value.** With `performance={{ max: 0.8 }}`, `performance.current` is 1.                                                                               | `createStore`           | The documentation says that the value is between `min` and `max`, but perhaps only after the first change. |
| **Some DOM events have another priority than in React.** An update in a `toggle` listener runs later, and React handles this event at once.                                                        | `resolveUpdatePriority` | It only changes the time of an update, and the list depends on the version of React.                       |
| **Two hits of one object can count as the same.** A hit with the index 1 and the instance 11 hides one with the index 11 and the instance 1.                                                       | `createEvents`          | It needs a custom `raycast` function, since no object of three.js reports both numbers.                    |
| **A data URI without `base64` does not load in React Native.** `data:text/plain,hello` fails, and the same text in Base64 loads.                                                                   | `polyfills`             | We ran it with stand-ins for the native modules, and such textures are unusual.                            |
| **An error message can name the wrong part of a prop.** For `position-x-x` it says `before setting "x-x"`, and for `position-x-y` it says `before setting "y"`.                                    | `applyProps`            | Both props are mistakes of the caller.                                                                     |
| **The test renderer writes some types in lower case.** A `DirectionalLight` inside a `<primitive>` has the type `directionallight`, and an element has `directionalLight`.                         | `createVirtualInstance` | It only shows in a field of the internal instance.                                                         |

## Why coverage stops here

React Three Fiber connects React to three.js. Most of its functions are callbacks, methods of an object literal such as the configuration of the React reconciler, or functions that change objects of three.js. Support for closures and for methods of object literals would extend coverage the most, followed by objects that refer to others of their own type.

All files that import the reconciler also stop at the package `react-reconciler`, which has `.d.ts` files beside its `.js` files ([#1672](https://github.com/bhouston/verifyscript/issues/1672)). The branch therefore keeps 26 calculations in a file without imports. The table lists all 482 functions that are not verified, under the blocker that remains without this one. Some have more than one, and the table counts them once.

| Limitation                                                                                                 | Functions | Example            | Issue                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------- | --------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Closures, callbacks, local functions and methods of an object literal                                      | 370       | `handleIntersects` | [#491](https://github.com/bhouston/verifyscript/issues/491), [#1841](https://github.com/bhouston/verifyscript/issues/1841)                                                                         |
| Objects that refer to others of their own type, such as an instance with its parent and children           | 22        | `getRootState`     | [#2194](https://github.com/bhouston/verifyscript/issues/2194)                                                                                                                                      |
| React components and hooks, which contain JSX or call imported functions without a contract                | 20        | `useThree`         | [#491](https://github.com/bhouston/verifyscript/issues/491), by design for imported packages                                                                                                       |
| Types from another package of the same repository                                                          | 12        | `toGraph`          | [#2204](https://github.com/bhouston/verifyscript/issues/2204)                                                                                                                                      |
| Maps with objects, tables of classes and module variables that change                                      | 11        | `extend`           | [#1581](https://github.com/bhouston/verifyscript/issues/1581), [#1719](https://github.com/bhouston/verifyscript/issues/1719), [#2166](https://github.com/bhouston/verifyscript/issues/2166)        |
| Untyped values, and `for...in`                                                                             | 9         | `isRef`            | [#1655](https://github.com/bhouston/verifyscript/issues/1655), [#2012](https://github.com/bhouston/verifyscript/issues/2012), [on purpose](../supported/older-javascript.md#for-in) for `for...in` |
| Stores, whose fields are functions                                                                         | 8         | `createStore`      | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                        |
| Promises of objects, and intersection types as results                                                     | 8         | `deferred`         | [#1660](https://github.com/bhouston/verifyscript/issues/1660), [#1898](https://github.com/bhouston/verifyscript/issues/1898), [#2197](https://github.com/bhouston/verifyscript/issues/2197)        |
| Packages with `.d.ts` files beside their `.js` files                                                       | 7         | `flushSync`        | [#1672](https://github.com/bhouston/verifyscript/issues/1672)                                                                                                                                      |
| Objects of three.js classes as parameters                                                                  | 5         | `updateCamera`     | [#2005](https://github.com/bhouston/verifyscript/issues/2005)                                                                                                                                      |
| Replacements with a callback, imports that run inside a function and suppressed type errors                | 4         | `uuidv4`           | [#1586](https://github.com/bhouston/verifyscript/issues/1586), [on purpose](../tsconfig.md#suppressed-type-errors) for type errors                                                                 |
| Classes and objects with an index signature                                                                | 3         | `getParameter`     | [#2195](https://github.com/bhouston/verifyscript/issues/2195), [#2196](https://github.com/bhouston/verifyscript/issues/2196)                                                                       |
| A parameter that is a number or a pair, a canvas of two kinds, and a type that is a class and an interface | 3         | `calculateDpr`     | [#1927](https://github.com/bhouston/verifyscript/issues/1927), [#2198](https://github.com/bhouston/verifyscript/issues/2198)                                                                       |

Other limitations made us rewrite code or drop a claim:

- A JSON import stops the check of every file that is connected to it, also with `resolveJsonModule` ([#2202](https://github.com/bhouston/verifyscript/issues/2202)).
- With `skipLibCheck`, a type error in a package still stops all files if the project extends a type of this package ([#2203](https://github.com/bhouston/verifyscript/issues/2203)). The branch declares the missing type.
- `Math.round(Math.sqrt(x * x + y * y)) >= 0` is undecided, so no contract claims that a distance is positive.
- An index with `Number.isInteger(index)` inside the bounds of an array is undecided, and it verifies with `Number.isSafeInteger(index)` ([#2201](https://github.com/bhouston/verifyscript/issues/2201)).
- `String(index)` is not accepted for a number that can be `undefined` ([#2199](https://github.com/bhouston/verifyscript/issues/2199)), and a comparison of two arrays with `===` neither ([#2200](https://github.com/bhouston/verifyscript/issues/2200)).
- `Math.tan` of an angle between 0 and 90 degrees is not known to be positive ([#1904](https://github.com/bhouston/verifyscript/issues/1904)), so the contracts say nothing about the visible height.

## Scope

The total covers the `src` folders of the packages `fiber`, `test-renderer` and `eslint-plugin`. The package `shared` contains only the setup of the tests. We tried every function in these three packages.

The contracts cover the pixel ratio, pointer positions and clicks, the order of hits and frame callbacks, the count of requested frames, the sides of an orthographic camera, the position of a moved child, the names of props and color textures, the states of a root, the kinds of DOM events and helpers of the test renderer and the lint rules. Most of the verified functions are calculations that the branch moves out of a larger function, and the original functions call them. The unit tests of the project give the same results before and after these changes, with 292 passed.

Many contracts state part of the behavior, such as a range or the result for a special value. The contract for a bug looks at the calculation alone, in a small model. We confirmed each bug by calling the original library in Node with jsdom and a stand-in for the WebGL renderer. We did not run it in a browser or on a device.

## Comparing check settings

Each check had a separate worker with an 8 GiB heap. All five reached the five-hour limit before producing a report. The runs covered [regular checking](https://github.com/bhouston/verifyscript/actions/runs/53268440664), [modular checking](https://github.com/bhouston/verifyscript/actions/runs/53268443033), [no external aliases](https://github.com/bhouston/verifyscript/actions/runs/53268445791), [stable globals](https://github.com/bhouston/verifyscript/actions/runs/53268448099) and [both assumptions](https://github.com/bhouston/verifyscript/actions/runs/53268450630). See [#3418](https://github.com/bhouston/verifyscript/issues/3418).
