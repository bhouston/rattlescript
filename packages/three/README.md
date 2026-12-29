<p align="center">
  <a href="https://verifyscript.org/" target="_blank" rel="noopener noreferrer">
    <img alt="VerifyScript logo" src="../docs/static/img/logo.svg" height="96">
  </a>
</p>
<br/>

# @verifyscript/three

The [study branch](https://github.com/bhouston/three.js/tree/proofscript-math) and [comparison PR](https://github.com/bhouston/three.js/pull/447) live on the Three.js fork. Run `pnpm check:three` from the VerifyScript workspace root for verification and regression checks.

`pnpm setup:three` downloads the archive for the revision in [three-baseline.txt](scripts/three-baseline.txt) using curl and extracts the source with tar. The tests reuse `build/three.js` after checking the source digest. CI checks out only the source tree at that revision. To work offline, copy the study branch's `src` directory into `build/three.js/src` before running the command. If the digest differs, move the old snapshot aside and run the command again.

See the [Three.js verification report](threejs-formal-verification.md) for the results and limitations.
