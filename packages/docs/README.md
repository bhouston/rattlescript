<p align="center">
  <a href="https://verifyscript.org/" target="_blank" rel="noopener noreferrer">
    <img alt="VerifyScript logo" src="static/img/logo.svg" height="96">
  </a>
</p>
<br/>

# @verifyscript/docs

This private Docusaurus site hosts the [VerifyScript documentation](https://verifyscript.org/). From the workspace root run `pnpm docs:dev` to preview or `pnpm docs:build` for production. Both commands regenerate the CLI reference from the compiled CLI with clidoc.

The API tab uses TypeDoc to generate `docs/api/core/` from the JSDoc on public exports in `packages/core/src/index.ts`. Edit the source comments and regenerate the site. Run `pnpm --filter @verifyscript/docs check:api` to check documentation coverage alone.
