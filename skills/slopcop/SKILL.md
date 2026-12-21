---
name: slopcop
description: Checks Git changes against user-configured rules using the SlopCop CLI. Use when asked to run SlopCop or when verifying changes during development, at task completion, or before opening a pull request.
compatibility: Requires slopcop on PATH, Node.js 24+, Git and a profile with enabled rules.
---

# SlopCop

Run `slopcop` directly. Use `slopcop --help` for the installed CLI's options. If the command is missing, report that prerequisite rather than silently installing anything. Run `slopcop list` in the target checkout first. Users supply rules, checkers and model adapters. If no rules are enabled, report the missing configuration rather than inventing rules or treating the scan as clean.

## Development playbook

Run SlopCop alongside builds and tests. Scan only trusted checkouts, from the checkout itself or with `--repo PATH`. Set `REF` to `HEAD` for uncommitted changes, including nonignored untracked files. For the entire branch, use the actual PR target (e.g. `origin/main`) to check from the merge base through the working tree. If the target is unavailable, report it rather than substituting `HEAD`.

**During development**, run `slopcop check diff --base REF --mode fast` after meaningful changes. Fix errors and warnings and rerun until clean. Fast makes no model calls. Review questions alone are not issues to fix.

**At task completion**, once fast is clean, run `slopcop check diff --base REF --mode ai --level standard` on the same diff. If opening a PR immediately, skip this separate run and follow the PR workflow instead.

**Before opening a PR**, set `REF` to the PR target. Make sure fast is clean on the entire branch diff, then choose one AI check:

- If standard already covered this exact branch diff and the inputs are unchanged, run `slopcop check diff --base REF --mode ai --level deep`. Deep does not include standard.
- Otherwise, run `slopcop check diff --base REF --mode ai` for both levels. Use this when standard covered only uncommitted changes, when the code or profile changed, or when unsure.

## Other scans and checkpoints

- For the whole checkout, run `slopcop check checkout --checkpoint PATH` for both AI levels or `slopcop check checkout --mode fast` without models.
- For a long AI diff, append `--checkpoint PATH` to the selected command. Keep checkpoints private and outside the checkout. After an interruption or resolved failure, rerun the same command with the same path to reuse completed verdicts. Use a new path when the input or level selection changes.
- `slopcop list --repo PATH` inspects the combined user and checkout profiles without starting checkers. Only use `--config PATH` for a profile authorized by the user; do not grant trust to clear a failed check.

## Act on the result

The default text report shows findings and a short summary. Add `--verbose` to see the Git base and per-rule status, including what was not verified. This changes only the text report, not which checks run or the exit code.

When running AI reviews, wait for the final report and exit code in the same turn. For long scans, relay `AI reviews: n/N processed` from stderr as progress, not verdicts. If shell time limits require a background process, poll that same run at spaced intervals without ending the turn or asking the user to trigger a follow-up.

- Exit `0`: nothing blocked. Do not claim checks marked not run or unverified passed. Warnings and review questions are not blockers.
- Exit `1`: a hard finding or configured command failed. Report the rule and file/line or the failed command. Rerun with the same base and profile after fixes.
- Exit `2`: the run could not complete. Report the failure; do not treat it as a pass.

Deferred reviews are not verdicts. The default report lists only those with analyzer candidates; use `--verbose` or `--json` to see other reviews skipped by level.

Use `--show-reviews` to see all review questions. It does not change whether models run. Report actual verdicts; never substitute your own for a missing verdict. Use `--debug` to diagnose skipped assessments. For a live model failure, `--mode ai --debug --json` can expose the model input, answer, or error; keep that output private.

Only run model reviews with providers approved to receive the source. Review evidence can include code excerpts. In agent reviews the adapter can read unchanged repository files, even outside the scan filters. Use `--commands` only when the configured build, lint, or test executables are trusted and authorized to run.
