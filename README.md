# SlopCop

<p align="center">
  <img src="assets/slopcop-header.png" alt="SlopCop">
</p>

SlopCop is a CLI for coding agents to check Git changes against your team's rules. It combines source checkers, project commands and optional AI reviews in one report.

**Bring your own rules and checkers.** SlopCop ships with neither. You can keep them in a private profile outside the checkout. [Pi Native](adapters/pi-native-adapter/README.md) is the only included model adapter. You can use a different backend or run without AI.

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

1. In a trusted Git checkout with at least one commit, [create a profile and checker](docs/profiles.md#add-a-rule-to-one-project). The walkthrough uses a release note as a small example and requires no model.
2. Inspect your rules, then check your changes from the target checkout root:

   ```sh
   slopcop list
   slopcop check diff --base HEAD --config .slopcop/profile.json
   ```

`--config` authorizes that profile to run. Review it and its dependencies first. Checkers run as you, even in fast mode. To reuse a private profile across projects, load it from `~/.slopcop/profile.json` with [`extends`](docs/profiles.md#share-extend-or-override). For a trusted local JavaScript module that supplies rules and analyzers together, use a [checker bundle](docs/profiles.md#load-a-local-checker-bundle).

`check diff` includes staged, unstaged and nonignored untracked changes. Use `--base origin/main` or your actual target ref to include branch commits. For the entire checkout without AI, run `slopcop check checkout --mode fast` with the same profile.

## Read the result

- Exit `0`: nothing blocked. Use `--verbose` to see which rules applied and what wasn't verified.
- Exit `1`: a checker reported an error or a project command failed.
- Exit `2`: the check couldn't complete. This includes having no enabled rules.

Use `--show-reviews` for all review questions and `--json` for a machine-readable report. Reports can include source excerpts.

## Optional features

- [Project commands](docs/profiles.md#run-a-project-command) run only with `--commands`.
- [AI reviews](docs/models.md) are off by default for diffs and on by default for checkouts. Only rules with a configured model can call one. Pi Native scan agents can use Bash. Use trusted checkouts and providers approved for your source.
- Agent skills: [run checks](skills/slopcop/SKILL.md), [write rules](skills/craft-slopcop-rule/SKILL.md), [build a model adapter](skills/craft-slopcop-adapter/SKILL.md).

## Development

From the SlopCop checkout, run `npm ci` and `npm test` to verify the CLI and Pi Native without live model credentials. Use `npm pack --dry-run` to inspect the npm package contents.

To use your local CLI and skill while developing:

```sh
npm link
npx skills add . --skill slopcop -g
```

### Releasing

[CI](.github/workflows/ci.yml) tests the CLI and Pi Native on Linux and Windows and installs the packed CLI. The [release workflow](.github/workflows/release.yml) only publishes from a public repository on a `vX.Y.Z` tag matching `package.json` and pointing to a commit on `main`.

Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for `jeffreyhaen/slopcop`, workflow `release.yml`, with direct publishing enabled. No npm token is required. Push the version tag to rerun CI, publish the package and create the GitHub release. An existing npm version or GitHub release is skipped.

## License

[MIT](LICENSE) © 2026 Jeffrey Haen.
