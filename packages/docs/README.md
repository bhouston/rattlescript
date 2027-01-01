<p align="center">
  <a href="https://verifyscript.org/" target="_blank" rel="noopener noreferrer">
    <img alt="VerifyScript" src="static/img/lockup.svg" width="392">
  </a>
</p>
<p align="center">
  <a href="https://verifyscript.org/"><img src="https://raw.githubusercontent.com/bhouston/verifyscript/verifyscript-badges/verified.svg" alt="Monorepo verification coverage (IR, core and CLI)" title="Monorepo verification coverage (IR, core and CLI)"></a>
  <a href="https://github.com/bhouston/verifyscript/actions/workflows/coverage.yml"><img src="https://raw.githubusercontent.com/bhouston/verifyscript/verifyscript-badges/coverage.svg" alt="Monorepo test line coverage" title="Monorepo test line coverage"></a>
</p>
<br/>

# @verifyscript/docs

Run `pnpm docs:dev` from the workspace root to preview the [VerifyScript documentation](https://verifyscript.org/). Run `pnpm docs:build` for production. Both commands use clidoc to regenerate the CLI reference from the compiled CLI.

With the preview running on port 4000, run `pnpm docs:link-check` from the workspace root in another terminal. The script installs Playwright’s Chromium headless shell if needed and checks internal links and assets. Add `--allow-external` to check external URLs too.

TypeDoc generates `docs/api/core/` from JSDoc on public exports in `packages/core/src/index.ts`. Edit those comments and regenerate the site. To check coverage alone, run `pnpm --filter @verifyscript/docs check:api`.
