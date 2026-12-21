# Profiles and source checkers

Use the same JSON format for rules you want on your machine and rules that travel with a checkout. SlopCop reads these layers in order:

1. [Default review budgets](../defaults.json). No rules, checkers or adapters are included.
2. `.slopcop/profile.json` in your home directory (`%USERPROFILE%` on Windows).
3. `.slopcop/profile.json` at the target Git root, including when you use `--repo` or run from a subdirectory.
4. An explicit `--config PATH`, if supplied.

Define rules in `extraRules` and override them by ID in `rules`. `slopcop list --repo PATH --json` shows the effective rules and attached checker IDs without executing checkers. Outside a checkout, plain `list` shows only user rules. `check` exits 2 if no rules are enabled after all layers are loaded. An enabled rule with no matching files is not an error.

## Load a local checker bundle

For an existing JavaScript bundle, set `checkerBundle` in **your home profile only** (`~/.slopcop/profile.json`). Use an absolute path to the module, not a directory:

```json
{"version":1,"checkerBundle":"/absolute/path/to/team-checks/index.mjs"}
```

On Windows use a path such as `C:/work/team-checks/index.mjs`. Install dependencies in the bundle's own checkout. Changes take effect on the next invocation without reinstalling SlopCop. Repository profiles, extended files and `--config` cannot select a bundle.

The module must export `builtinRules` (an array of rule definitions with unique IDs and `scope` arrays) and `builtinAnalyzers` (an array of analyzer factories). SlopCop loads these rules before applying profile overrides. The factories receive `{root, profile, rules}`; see [analyzer execution](../src/analyzers.mjs). Prefer [process checkers](#checker-process-contract) for independent scripts.

**Trust the module and its dependencies before enabling it.** Even `slopcop list` imports the module and runs its top-level code as you. A missing or invalid module stops the command. Remove `checkerBundle` to disconnect it.

## Add a rule to one project

Suppose release notes must not contain a line consisting solely of `TODO`. Save this as `.slopcop/profile.json` in a Git checkout:

```json
{
  "version": 1,
  "extraRules": [{
    "id": "project.release-note-placeholder",
    "title": "Remove release note placeholders",
    "methods": ["lint"],
    "why": "Placeholder text must not ship to readers.",
    "question": "Does a changed release note still contain a TODO placeholder?",
    "boundary": "Only checks standalone TODO lines in release notes."
  }],
  "checkers": {
    "release-notes": {
      "rule": "project.release-note-placeholder",
      "paths": ["release-notes/**/*.md"],
      "command": "node",
      "args": ["./release-notes.mjs"]
    }
  }
}
```

Save the detector alongside it as `.slopcop/release-notes.mjs`:

```js
import { readFileSync } from 'node:fs';

const {files} = JSON.parse(readFileSync(0, 'utf8'));
const findings = [];
for (const {path, text, ranges} of files) {
  const lines = text.split(/\r?\n/);
  for (const [first, last] of ranges) {
    for (let line = first; line <= last; line++) {
      if (lines[line - 1].trim() === 'TODO') {
        findings.push({path, line, kind:'error', message:'Replace the release note placeholder.'});
      }
    }
  }
}
console.log(JSON.stringify(findings));
```

Add `release-notes/next.md` with `TODO` on its own line. From the checkout root, after reviewing the profile and checker, run:

```sh
slopcop check diff --base HEAD --config .slopcop/profile.json
```

The result is an error at the placeholder line (exit 1). Replacing it removes the finding. To use the rule across checkouts on your machine, put the same files in your home `.slopcop` directory instead. Don't install two copies under the same IDs.

## Run a project command

For an existing build, linter or test suite, define a named entry in `checks` with `command`, optional `args`, checkout-relative `paths` and a `method` (`lint`, `type-api` or `behavior`). Link its name in the rule's `checks` array. The optional `cwd` is relative to the checkout root. SlopCop runs the command without a shell only when files match and you pass `--commands`. A nonzero exit blocks the check.

## Configure review levels

`review.level` selects when a model runs, independently of its type and review unit. It defaults to `standard`. Set `deep` for investigations that can wait until the full branch is ready. `--mode ai` includes both levels; [select one](models.md#choose-a-review-level) with `--level`.

For example, to defer the [release note scan](#configure-a-scan-review), use this override after defining the rule:

```json
{
  "version": 1,
  "rules": {
    "project.notes": {"review": {"level": "deep"}}
  }
}
```

`review.unit` defaults to `finding`. An override of `level` preserves the rule's existing unit, trigger, scan kinds and budget. Only scan reviews accept `trigger`, `scans` and `budget`.

## Filter one rule by path

Rule `paths` match checkout-relative paths. Prefix a glob with `!` to exclude matches. Positive patterns are alternatives; exclusions always win, regardless of order. With only exclusions, the rule keeps its normal scope minus the excluded paths. A leading `!(...)` is still an extglob, not a whole-path exclusion.

```json
{"version":1,"rules":{"project.notes":{"paths":["release-notes/**/*.md","!release-notes/drafts/**"]}}}
```

For a rule with a checker, `paths` filters the checker's findings and review hints without generating additional questions. A per-finding review without a checker still generates a question per matching change range. Scan reviews use the same filter for hints, selected files and reported locations. Agents can still read excluded files as supporting evidence. Checker input globs and configured commands are unchanged.

An override replaces the entire list. Use `slopcop list --json` to inspect the effective patterns.

## Configure a scan review

Set `"review": {"unit":"scan","trigger":"always"}` on an `extraRules` entry with `methods: ["review"]`, an agent model, and explicit `paths`. It needs no checker. For `"trigger":"candidates"`, register or use a checker for the rule instead. Only `kind: "review"` hints in scope activate it; zero hints or a failed checker don't trigger a session. An agent model alone does not make a rule a scan review.

To review changed release notes, [configure a model adapter](models.md#configure-a-model-adapter) in your home profile. In the project profile below, replace `provider/model` with a model available to that adapter:

```json
{
  "version": 1,
  "extraRules": [{
    "id": "project.notes",
    "title": "Review release notes",
    "methods": ["review"],
    "why": "Readers need to know what to do after upgrading.",
    "question": "Do these notes omit a required upgrade step?",
    "boundary": "Only report omissions supported by the checkout.",
    "paths": ["release-notes/**/*.md"],
    "model": {"type":"agent","modelId":"provider/model"},
    "review": {"unit":"scan","trigger":"always","scans":["diff"]}
  }]
}
```

Use `check diff --mode ai --config PATH` to run it on changes. Without `scans`, the rule is also eligible on `check checkout` (AI by default). For candidates, `paths` is optional; when absent the agent can report within the profile-filtered text selection. When set, paths bound both hints and findings. Checker globs still control what each checker receives, and agent context reads can reach outside the selection. Disable an individual agent with `"model": null`. See [model setup and output](models.md#review-one-rule-per-scan).

## Set scan review budgets

The default for a scan review is 120 seconds and 40 tool calls per adapter attempt. Use `reviewBudget` at the profile root for project defaults. Set `review.budget` on a rule definition or `rules.<id>` override to tune one rule. The same budget applies to `diff` and `checkout`.

```json
{
  "version": 1,
  "reviewBudget": {"timeoutMs": 180000, "toolCalls": 60},
  "rules": {
    "project.notes": {
      "review": {"budget": {"timeoutMs": 240000}}
    }
  }
}
```

This gives the release note scan 240 seconds and 60 tool calls. Each field inherits separately: SlopCop defaults, profile defaults, rule definition, then profile overrides for that rule. An explicit `model.timeoutMs` overrides the profile default when that rule has no `review.budget.timeoutMs`. Existing rule-level `reviewBudget` entries still work; do not specify both forms in the same entry.

`timeoutMs` accepts 1–600000 milliseconds and `toolCalls` accepts 1–200 calls. Rule-level budgets require `review.unit: "scan"`. Per-finding reviews are unchanged. See [budget stops](models.md#read-and-debug-the-result) for output and retry behavior.

## Trust a profile

Discovery does **not** authorize execution. A scan with a discovered repository profile stops with exit 2 unless you explicitly select that profile with `--config` or have trusted the checkout. Selecting an unrelated config doesn't implicitly trust the repository layer. Selecting the repository profile doesn't load it twice.

For plain `slopcop check diff` on a checkout you control, add its absolute Git root to your **user** profile. For example:

```json
{"version":1,"trustedRepositories":["C:/work/my-app"]}
```

Trust covers the whole profile, its local dependencies and future changes in that checkout. Checkers run as you, without a sandbox, even in fast mode. Do not trust repositories or branches that can receive unreviewed executable code. CI can explicitly select a reviewed profile on a trusted checkout; do not do this on untrusted PRs. Configured build/lint/test `checks` still require `--commands`; AI assessments still follow `--mode`.

## Share, extend or override

- To add detection in another language, define only a named `checkers` entry in your extension. Set `rule` to the existing policy ID (for example `project.release-note-placeholder`), `paths` to the relevant files, and `command`/`args` to the detector. Different checkers can report under the same ID. No new catalog entry or change to the original checker is necessary.
- `paths`, `include` and `exclude` select what to check. They do not restrict the [repository context available in agent reviews](models.md#choose-what-the-reviewer-can-see).
- To disable a rule for one project, use `"rules":{"project.release-note-placeholder":{"enabled":false}}`. This disables all its checkers. Overrides merge by field and can change `enabled`, `model`, linked command `checks`, rule `paths` or individual fields in `review` and `review.budget`. Redefining a rule, checker, named model or named command is an error, not an override.
- To share rules or checkers, reference a profile with `"extends":["./team/profile.json"]`. Extended profiles load before the declaring profile, in list order; a file loads once. References are local, relative to the declaring file. Missing files and cycles are errors. No download or installer is involved: keep the profile and checkers in Git or install a pinned version with your project's existing tooling.
- Later `include` and `exclude` values replace earlier values for that setting. Source globs remain checkout-relative. Checker script arguments, unlike source globs, resolve from the declaring profile's directory.

## Checker process contract

SlopCop runs each enabled, matching checker once per scan, with its declaring directory as the working directory. `command` may be an executable on `PATH` or a path to an executable; `args` are passed without a shell. Use e.g. `"command":"php","args":["./checker.php"]` for a PHP script. No PHP, Java or other runtime is required unless a matching checker uses it.

Read one UTF-8 JSON object from stdin through EOF: `{root, rule, files}`. `root` is the absolute checkout root; `rule` is the stable rule ID. Each file has a repo-relative `path`, full `text`, inclusive one-based changed-line `ranges`, and `deletions` (Git new-side anchors for deletion-only hunks; an anchor can be zero). A diff may supply a file with only deletion anchors. Use unchanged text as context, not as newly changed code.

Exit successfully and write **one JSON reply** to stdout:

- A findings array. Each finding needs a batch `path`, one-based `line`, `kind` (`error`, `warning` or `review`), and `message`. Optional `context` supplies evidence for per-finding review. For a scan review, a `review` item is a hint: place it on an in-scope change (including a deletion anchor) or a checkout line. The agent can look for additional findings. The host attaches the configured rule ID. `[]` means applicable but no candidates.
- `{"status":"not-applicable"}` when path selection matched but the checker determined the language/framework rule does not apply to this batch.

A missing executable, timeout (30 seconds), excessive output (8 MiB capture limit), nonzero exit or invalid reply makes the affected rule incomplete (exit 2). Findings from other successful checkers are retained. For an ordinary linter that only communicates success or failure via its exit code, use a [command check](#run-a-project-command) instead.
