---
title: Formal Verification of gltf-progressive
sidebar_label: gltf-progressive
---

# Formal Verification of gltf-progressive

[gltf-progressive](https://github.com/needle-tools/gltf-progressive) loads the meshes and textures of a glTF file in three.js at the level of detail (LOD) that the view needs. We used VerifyScript to formally check contracts on **36 functions and methods** and found **19 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/gltf-progressive.git
cd gltf-progressive
npm ci
npm run verify
```

## Example contract

[`selectTextureLevel`](https://github.com/bhouston/gltf-progressive/blob/verifyscript-case-study/src/lods.manager.ts) chooses the texture for the size of an object on the screen. The result has more pixels than the object needs, and the next smaller texture does not. With the data saver, a texture of 2,048 pixels or more is never chosen.

```ts
/**
 * @ensures inRange: -1 <= result && result < heights.length
 * @ensures found: implies(!saveData && !isMobile && heights.length > 0, result >= 0)
 * @ensures saveData: implies(saveData && result >= 0, !(heights[result] >= 2048))
 * @ensures sharp: implies(result > 0, heights[result] > pixelSize)
 * @ensures smallest: implies(!saveData && !isMobile && result >= 0 && result + 1 < heights.length, !(heights[result + 1] > pixelSize))
 */
```

The result -1 stands for the case in which the original sets no level.

## Bugs found

| Bug                                                                                                                                                                                                                                                               | Affected                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **A texture loses its UV channel, rotation and center when a LOD loads.** An ambient occlusion map with `channel: 1` and `rotation: 0.5` has 0 for both afterwards.                                                                                               | `NEEDLE_progressive.assignTextureLOD`                                     |
| **A mesh that is far away can get its most detailed version.** With LODs of the densities 100,000, 20,000, 4,000 and 800, a mesh that moves from a distance of 2 to 100 gets level 3. If it moves to 300, it keeps level 0.                                       | `LODsManager.update`                                                      |
| **A LOD path that starts with `./` is loaded from the folder of the page.** For a model on another server, the request goes to the server of the page. The same happens if the name of the file starts with `http`, as in `http_logo_1024.glb`.                   | `NEEDLE_progressive.assignTextureLOD`, `NEEDLE_progressive.assignMeshLOD` |
| **An image as a LOD also loses the offset, the repetition, the wrapping and the anisotropy.** With `b.webp`, a repetition of 4 × 4 becomes 1 × 1. With a glTF file as the LOD, these settings stay.                                                               | `NEEDLE_progressive.assignTextureLOD`                                     |
| **The data saver can load a 4K texture.** If the LODs are 4096, 2048, 1024 and 512 pixels high, a large object gets level 0 when an object without LODs comes before it. Alone, it gets level 3.                                                                  | `LODsManager.update`                                                      |
| **An override does not change an object with several materials a second time.** `overrideLodLevel = 0` and then `overrideLodLevel = 3` leaves both materials at level 0. An object with one material changes to level 3.                                          | `LODsManager.update`                                                      |
| **`manual = true` has no effect.** After four calls of `renderer.render`, the levels are updated.                                                                                                                                                                 | `LODsManager.enable`                                                      |
| **Low-poly raycasting misses a mesh with several materials.** A ray that hits a box with six materials twice has no hit after `useRaycastMeshes(true)`.                                                                                                           | `useRaycastMeshes`, `registerRaycastMesh`, `getRaycastMesh`               |
| **Low-poly raycasting ignores skinned meshes.** The ray hits a `SkinnedMesh` at its detailed version, although the low version is registered.                                                                                                                     | `useRaycastMeshes`                                                        |
| **The deprecated call with three arguments throws.** `useNeedleProgressive(url, renderer, loader)`, as in the example of its documentation, gives `TypeError: loader.setDRACOLoader is not a function`.                                                           | `useNeedleProgressive`                                                    |
| **The limit of concurrent loads does not count images.** With `maxConcurrentLoadingTasks = 1`, five `.webp` files are requested at once. Of five glTF files, one is.                                                                                              | `NEEDLE_progressive.maxConcurrentLoadingTasks`                            |
| **Meshes in `<model-viewer>` stay at the best level.** The plugin passes the level and the index in the wrong order, so a mesh with three LODs is registered as primitive 3 at level 0. With `GLTFLoader`, the same mesh gets level 2.                            | `patchModelViewer`                                                        |
| **The number of LODs is wrong for a list of materials.** If two materials were looked at before, the list gives a minimum of `Infinity` and a maximum of 0. If the list comes first, a material with 5 LODs then has a minimum of 2, which is from the other one. | `NEEDLE_progressive.getMaterialMinMaxLODsCount`                           |
| **The LODs of a shader material are reported as missing.** For a texture in a uniform with 3 LODs, the result is `false`, although `assignTextureLOD` loads them.                                                                                                 | `NEEDLE_progressive.hasLODLevelAvailable`                                 |
| **Two loaders share their options.** If both are configured with the same object, a change for the first loader also changes the second one and the object of the caller.                                                                                         | `configureLoader`                                                         |
| **The original version of a mesh can be lost.** Level 1 of a mesh with one LOD is the version of the root file. After a garbage collection the result is `null`, although that version is still in use.                                                           | `NEEDLE_progressive.assignMeshLOD`                                        |
| **After `dispose`, a geometry has the LOD information `undefined`.** The documentation promises the information or `null`.                                                                                                                                        | `NEEDLE_progressive.getMeshLODExtension`                                  |
| **`dispose('mesh_1')` also removes the files of `mesh_10`.** This needs an id that is part of another one.                                                                                                                                                        | `NEEDLE_progressive.dispose`                                              |
| **The logged memory of a texture ignores its format.** With `?gltf-progressive-gc`, a texture of 1024 × 1024 with one channel is logged with 5.33 MB, as one with four channels. It takes 1.33 MB. The mistake only shows in this log.                            | `NEEDLE_progressive.assignTextureLOD`                                     |

### A texture loses its UV channel and rotation

**The contract.** A LOD is the same texture in another resolution, so it keeps the settings of the texture that it replaces.

**The error.** [`copySettings`](https://github.com/bhouston/gltf-progressive/blob/verifyscript-case-study/src/extension.ts) copies the offset, the repetition, the filters and the wrapping, and leaves out `channel`, `rotation` and `center`. VerifyScript refutes that the settings are equal afterwards. An ambient occlusion map or light map on the second UV set then uses the first one.

```ts
const material = new THREE.MeshStandardMaterial({ aoMap: texture });
material.aoMap.channel = 1;
material.aoMap.rotation = 0.5;
await NEEDLE_progressive.assignTextureLOD(material, 0);
// material.aoMap.channel is 0 and material.aoMap.rotation is 0
```

**The correct behavior.** The channel stays 1 and the rotation 0.5.

### A mesh that is far away keeps its best version

**The contract.** `targetTriangleDensity` is the “desired max amount of triangles on screen”. A mesh that is so small on the screen that every level exceeds it gets the level with the fewest triangles.

**The error.** [`calculateLodLevel`](https://github.com/bhouston/gltf-progressive/blob/verifyscript-case-study/src/lods.manager.ts) looks for the first level below the target. If there is none, it keeps the last level. VerifyScript finds a small coverage for which the result is level 0. This happens when an object or the camera jumps, or when the last LOD still has many triangles.

```ts
// mesh is at a distance of 2 and has the LOD densities 100000, 20000, 4000 and 800
mesh.position.z = -300;
mesh.updateMatrixWorld();
lodsManager.update(scene, camera);
// LODsManager.getObjectLODState(mesh).lastLodLevel_Mesh is 0
```

**The correct behavior.** The level is 3, as at a distance of 100.

### A path that starts with `./` is loaded from the wrong folder

**The contract.** The documentation of the extension calls the path of a LOD a “relative path”, and its example is `./textures/image_diffuse_1024.glb`. In glTF, a relative path starts at the folder of the file.

**The error.** [`resolveUrl`](https://github.com/bhouston/gltf-progressive/blob/verifyscript-case-study/src/utils.internal.ts) returns a path unchanged if it starts with `./` or `http`. The browser then resolves it with the address of the page. VerifyScript refutes that the result starts with the folder of the model.

```ts
// The page is https://app.example.com/viewer/index.html
const url = 'https://cdn.example.com/models/car.glb';
const extension = { guid: 'diffuse', lods: [{ path: './textures/image_diffuse_1024.glb', width: 1024, height: 1024 }] };
NEEDLE_progressive.registerTexture(url, texture, 1, 0, extension);
NEEDLE_progressive.assignTextureLOD(texture, 0);
// requests https://app.example.com/viewer/textures/image_diffuse_1024.glb
```

**The correct behavior.** It requests `https://cdn.example.com/models/textures/image_diffuse_1024.glb`, as for the path without `./`.

### The data saver can load a 4K texture

**The contract.** With `navigator.saveData`, a texture of 2,048 pixels or more is never chosen.

**The error.** [`calculateLodLevel`](https://github.com/bhouston/gltf-progressive/blob/verifyscript-case-study/src/lods.manager.ts) skips these textures. If the remaining ones are too small for the object, it sets no level. The object that holds the result is shared, so it still contains the level of the object before. VerifyScript refutes the contract with a previous level of 0.

```ts
// navigator.saveData is true. The object plain has no LODs, and the texture of mesh has the heights 4096, 2048, 1024 and 512.
scene.add(plain, mesh);
// The texture of mesh gets level 0. Without plain, it gets level 3.
```

**The correct behavior.** It gets level 2, the best one below 2,048 pixels. The same can happen on a mobile device, where textures above 4,096 pixels are skipped.

### An override does not change several materials again

**The contract.** `overrideLodLevel` forces “the LOD level for all objects (meshes + textures)”.

**The error.** [`loadProgressiveTextures`](https://github.com/bhouston/gltf-progressive/blob/verifyscript-case-study/src/lods.manager.ts) calls itself for each material of a list and does not pass the override on. For one material, a level that is worse than the current one is only accepted with the override. VerifyScript finds a level 3 that a list ignores.

```ts
const mesh = new THREE.Mesh(geometry, [first, second]);
lodsManager.overrideLodLevel = 0; // after an update, both materials get level 0
lodsManager.overrideLodLevel = 3; // both materials stay at level 0
```

**The correct behavior.** Both materials change to level 3, as with a single material.

## Suspected bugs

| Suspected bug                                                                                                                                                                               | Affected                                  | Why we are not sure                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------- |
| **A screen with a high pixel density gets smaller textures.** With `devicePixelRatio` 1, 2 and 3, the same object gets the texture levels 0, 1 and 2.                                       | `LODsManager.update`                      | It may save memory on phones on purpose.                                              |
| **A mesh around the camera is not at the best level.** Inside a box with a size of 20, the camera sees level 1. The code has a test for this case that gives level 0, but it is false here. | `LODsManager.update`                      | The test has no description.                                                          |
| **The bounds of skinned meshes update more rarely than stated.** With an interval of 30 frames and `updateInterval = 10`, there are 2 updates in 600 frames.                                | `LODsManager.update`                      | The interval may count only the frames in which LODs are updated.                     |
| **A slash in the query of the model's address gives a wrong LOD address.** For `car.glb?key=a/b`, the LOD `lod0.glb` becomes `car.glb?key=a/lod0.glb`.                                      | `NEEDLE_progressive.assignTextureLOD`     | three.js cuts an address in the same way.                                             |
| **A LOD path that starts with a slash is added to the folder.** `/lods/lod0.glb` becomes `models/lods/lod0.glb`, and not a path from the root of the server.                                | `NEEDLE_progressive.assignTextureLOD`     | The code removes the slash explicitly.                                                |
| **A glTF file with a query in its path is loaded as an image.** `q.gltf?key=abc` is not parsed as glTF.                                                                                     | `NEEDLE_progressive.assignTextureLOD`     | The documentation shows only paths without a query.                                   |
| **A level below 0 counts as available.** `hasLODLevelAvailable(mesh, -1)` is `true`.                                                                                                        | `NEEDLE_progressive.hasLODLevelAvailable` | A negative level is a mistake of the caller.                                          |
| **The header for Needle servers goes to other servers.** It is also set for the host `evilneedle.tools`, and it stays on the loader for later files from any server.                        | `configureLoader`                         | The header contains only loading hints.                                               |
| **The web worker never answers for a missing file.** There is no answer after 500 ms, and finished requests are kept. A `file:` address loads its own text as the content.                  | `NEEDLE_progressive.assignTextureLOD`     | The worker is internal and is only used with the parameter `gltf-progressive-worker`. |

## Why coverage stops here

The loader and cache change meshes, materials and textures across asynchronous callbacks. In `processTexture`, the result depends on values captured by the callback ([#491](https://github.com/bhouston/verifyscript/issues/491)). Local calculations leave changes to the surrounding three.js objects unchecked.
