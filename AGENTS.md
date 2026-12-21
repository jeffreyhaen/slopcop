# SlopCop

SlopCop is built for agents, not humans. Coding agents use the `slopcop` CLI alongside builds and tests to check their own changes against team or project rules before opening a PR. The CLI shows what needs fixing and what needs a closer look. SlopCop reports findings rather than editing code. This is the public opensource repo of slopcop.

## How coding agents use SlopCop in other projects

- Run `slopcop list` in the target checkout first. SlopCop ships without rules, checkers or model adapters. If no rules are enabled, report the missing configuration rather than treating the check as clean.
- During development, run `slopcop check diff --base HEAD` on uncommitted changes. Diff checks default to `fast` mode, which makes no model calls. Fix errors and warnings and rerun until the fast check is clean.
- At task completion, run `slopcop check diff --base HEAD --mode ai --level standard` on the same diff. Only run AI reviews on trusted checkouts with a provider approved for the source.
- Before opening a PR, check the entire branch against its actual target (e.g. `--base origin/main`). Run fast first, then both review levels with `--mode ai`. If standard already covered that exact branch diff and the inputs haven't changed, run only `--mode ai --level deep`. Deep does not include standard.

## Shared rules and project overrides

- Keep language checkers, team rules, project profiles and model adapters out of the CLI. Use synthetic examples in documentation and tests.
- Load shared rules through a user profile or trusted local checker bundle. With those rules enabled, a plain `slopcop check diff` should run shared lint checks without requiring a project profile. Use project profiles for project-specific additions and overrides.
- Never grant trust or run unreviewed code to clear a failed check. See [profile trust](docs/profiles.md#trust-a-profile).

## Testing with real examples

- Use a supplied PR, diff or checkout as a test case when the goal is to test or improve the CLI. Do not review the example project or suggest improvements unless asked. Quote source code only to explain the CLI result.
- Report what the CLI actually finds. Add `--show-reviews` to see all review questions and use `--mode ai` for approved model assessments. Do not substitute your own judgment for a missing model verdict.
- Add `--debug` to see why an assessment was skipped. Use `--mode ai --debug --json` to inspect the model input, answer or error. Keep diagnostics private. See [model diagnostics](docs/models.md#read-and-debug-the-result) for status meanings.

## Where to look

- See [profiles and source checkers](docs/profiles.md) for a runnable example and [model reviews](docs/models.md) for adapter contracts.
- Read [craft-slopcop-rule](skills/craft-slopcop-rule/SKILL.md) when designing, adding or refining a rule.
- Read [craft-slopcop-adapter](skills/craft-slopcop-adapter/SKILL.md) when building ai model adapters.
- Find change selection in [src/worktree.mjs](src/worktree.mjs), check execution in [src/check.mjs](src/check.mjs) and CLI output in [cli.mjs](cli.mjs).
- Run `npm ci` and `npm test` for the CLI and its adapter contract. See the [README](README.md#development) for package verification.
