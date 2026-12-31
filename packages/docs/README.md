<p align="center">
  <a href="https://verifyscript.org/" target="_blank" rel="noopener noreferrer">
    <img alt="VerifyScript logo" src="static/img/logo.svg" height="96">
  </a>
</p>
<br/>

# @verifyscript/docs

Run `pnpm docs:dev` from the workspace root to preview the [VerifyScript documentation](https://verifyscript.org/). Run `pnpm docs:build` for production. Both commands use clidoc to regenerate the CLI reference from the compiled CLI.

TypeDoc generates `docs/api/core/` from JSDoc on public exports in `packages/core/src/index.ts`. Edit those comments and regenerate the site. To check coverage alone, run `pnpm --filter @verifyscript/docs check:api`.
