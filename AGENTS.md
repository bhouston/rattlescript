# VerifyScript repository instructions

See [CONTRIBUTING.md](CONTRIBUTING.md) for project setup and the contribution workflow.

## Maintaining the case studies

- Check the repository owner, fork status and default branch on GitHub. For original projects maintained by `bhouston`, including clidoc and HDRify, submit the contracts to the original repository in a pull request against its default branch. Follow that project's contribution instructions. A patch stored in VerifyScript alone does not complete an update to an owned project.
- Run the project's GitHub Actions checks, including verification. Resolve failures and merge each pull request once its checks pass, unless the user asks to leave it open. Confirm the merge and record the pull request link. Keep changes to third-party projects on the study forks unless the user requests upstream contributions.
- Check all studies affected by a verifier change. Preserve existing proofs and record reproducible blockers and verifier bugs as issues in `bhouston/verifyscript`. Check for existing issues first.
- Count each eligible verified function or method once. Stronger guarantees on an already counted function do not increase the total. Keep the report, case-study index and homepage counts consistent. After verifier changes merge, refresh the homepage comparison examples and links to open limitations.
- Link readers to branch names for source files and repositories. Keep exact revisions in the study tooling for reproducibility. Describe current properties, assumptions and main blockers in reports. Omit verifier version comparisons and descriptions of limitations as new.
