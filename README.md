# SlopCop

[![ci](https://github.com/jeffreyhaen/slopcop/actions/workflows/ci.yml/badge.svg)](https://github.com/jeffreyhaen/slopcop/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/%40jeffreyhaen%2Fslopcop.svg)](https://www.npmjs.com/package/@jeffreyhaen/slopcop)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D24-brightgreen.svg)](package.json)

<p align="center">
  <img src="assets/slopcop-header.png" alt="SlopCop">
</p>

SlopCop is a CLI for coding agents to check their own Git changes against your rules before opening a pull request. Checkers flag patterns in the code. AI reviewers investigate questions that need context and report concerns on specific lines.

Code can compile and pass tests while still violating your team’s engineering standards. `AGENTS.md` tells agents what to follow; SlopCop gives them a way to check their own changes against those standards.

**Bring your own rules, checkers and model adapter.** SlopCop ships with none of them. You choose what to check, which model reviews it and what that model can read. You can keep all three in a private checkout.

## Install

You'll need Node.js 24+ and Git. Install the CLI globally:

```sh
npm install -g @jeffreyhaen/slopcop
slopcop --help
```

For a one-off invocation without a global install:

```sh
npx -y @jeffreyhaen/slopcop --help
```

## Agent integration

The optional `slopcop` skill tells coding agents when to check changes and how to interpret the results. Install it separately from the CLI:

```sh
npx skills add jeffreyhaen/slopcop --skill slopcop -g
```

Omit `-g` to install the skill for the current project only.

## Run your first check

1. [Configure your model adapter](docs/models.md#configure-a-model-adapter) in `~/.slopcop/profile.json`. If you don't have one, use the [adapter skill](https://github.com/jeffreyhaen/slopcop/blob/main/skills/craft-slopcop-adapter/SKILL.md) to build one for your provider. This example requires an adapter that supports scan reviews.
2. In a trusted Git checkout with at least one commit, save the [release note review rule](docs/profiles.md#configure-a-scan-review) as `.slopcop/profile.json`. Replace `provider/model` with a model your adapter supports.
3. Add or edit `release-notes/next.md`. From the checkout root, inspect the rule and run the review:

   ```sh
   slopcop list
   slopcop check diff --base HEAD --config .slopcop/profile.json --mode ai --show-reviews
   ```

The rule asks whether the notes omit a required upgrade step. It runs on matching paths without a checker. For a more targeted review, [write a checker](docs/profiles.md#add-a-rule-to-one-project) that flags candidates for the model to investigate.

`--config` authorizes the profile to run. Review it and its dependencies first. Checkers and adapters run as you. Use a provider approved for your source.

## Check changes during development

`check diff` includes staged, unstaged and nonignored untracked changes. It defaults to fast checks without models. Add `--mode ai --level standard` when finishing a task. Before a pull request, use `--base origin/main` or your actual target ref with `--mode ai` to run both review levels across the branch. `check checkout` reviews the entire checkout with AI by default.

## The output

Here's what an AI warning looks like when the review finds a missing upgrade step:

```text
WARNING project.notes release-notes/next.md:1  The notes omit the required restart after upgrading. [AI review; provider/model: concern]
SCAN REVIEW project.notes: concern; 0 candidate(s), 1 finding(s)
1 warning · 1 file in scope · model assessments attempted: 1 · exit 0
```

This AI warning doesn't block the check. It tells the agent where to investigate. The agent can fix the release notes and rerun the check; SlopCop reports findings but doesn't apply fixes.

- Exit `0`: nothing blocked. Use `--verbose` to see which rules applied and what wasn't verified.
- Exit `1`: a checker reported an error or a project command failed.
- Exit `2`: the check couldn't complete. This includes having no enabled rules.

Use `--show-reviews` for all review questions and `--json` for a machine-readable report. Reports can include source excerpts.

## Configuration

- [AI reviews](docs/models.md): choose review levels, set budgets and resume interrupted scans.
- [Shared profiles](docs/profiles.md#share-extend-or-override): reuse private rules across projects with `extends` or load a local [checker bundle](docs/profiles.md#load-a-local-checker-bundle).
- [Project commands](docs/profiles.md#run-a-project-command) run only with `--commands`.
- Agent skills: [run checks](https://github.com/jeffreyhaen/slopcop/blob/main/skills/slopcop/SKILL.md), [write rules](https://github.com/jeffreyhaen/slopcop/blob/main/skills/craft-slopcop-rule/SKILL.md), [build a model adapter](https://github.com/jeffreyhaen/slopcop/blob/main/skills/craft-slopcop-adapter/SKILL.md).

## Development

From the SlopCop checkout, run `npm ci` and `npm test` to verify the CLI with synthetic rules and adapters. No model credentials are needed. Use `npm pack --dry-run` to inspect the npm package contents.

To use your local CLI and skill while developing:

```sh
npm link
npx skills add . --skill slopcop -g
```

### Releasing

1. Move the `Unreleased` entries in [CHANGELOG.md](CHANGELOG.md) under `## [X.Y.Z] - YYYY-MM-DD`.
2. Bump `version` in `package.json` and `package-lock.json` with `npm version X.Y.Z --no-git-tag-version`.
3. Commit on `main` as `chore: release vX.Y.Z`, then tag and push:

```sh
git tag -a vX.Y.Z -m "Release vX.Y.Z"
git push --follow-tags
```

Pushing the tag runs the [release workflow](.github/workflows/release.yml). It tests the CLI on Linux and Windows, verifies the version, publishes to npm and creates a GitHub release with the matching [CHANGELOG.md](CHANGELOG.md) section as its body. Existing npm versions and GitHub releases are left untouched on reruns.

## License

[MIT](LICENSE) © 2026 Jeffrey Haen.
