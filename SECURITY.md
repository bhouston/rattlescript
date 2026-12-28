# Security

## Report a vulnerability

Please report vulnerabilities privately through [GitHub security advisories](https://github.com/bhouston/rattlescript/security/advisories/new). Do not open a public issue for them. Include the version, the smallest input that shows the problem, and what an attacker could do with it.

Examples are code execution or file access caused by running `rts check` or `rts build` on an untrusted source file. Run `rts replay`, `rts explore-aliases` and `rts explore-numerics` only on trusted code. These commands execute project modules or fixtures and their dependencies with your permissions.

Fixes go into the latest release. RattleScript is experimental and older versions are not maintained.

## Report a false "verified" result

If RattleScript reports a function as verified and you can find a permitted input that breaks its contract, that is a soundness bug. It is the most serious kind of bug in this project, and reports are very welcome.

Use the [soundness bug form](https://github.com/bhouston/rattlescript/issues/new?template=soundness.yml) for these. A public issue is fine. If the result protects something sensitive in code people already run, report it privately instead.

Before reporting, check the [assumptions behind a verified result](packages/docs/docs/verification.md#what-you-still-have-to-trust). For example, an input that violates `@requires` or a declared parameter type is outside the contract. If you are unsure, report it anyway.
