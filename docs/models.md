# Model reviews

A finding review answers a question about one existing finding. A scan review gives one agent one rule to investigate across the selected diff or checkout. It can return multiple findings. Neither type produces hard errors; hard findings are never sent to a model.

## Choose a review strategy

Use a **finding review** when you can identify what to ask the model about. A checker can flag newly added comments, for example, and the model can judge whether each comment explains a decision or just repeats the code. A rule can also generate review questions from matching paths without a checker.

Use a **scan review** when finding the problem is part of the job. For example, an agent can investigate whether a change puts a responsibility in the wrong component by looking across changed files and reading unchanged code for context. Checker hints can give it a starting point without limiting it to those locations.

## Run a model review

1. [Configure your own adapter](#configure-a-model-adapter) in your home profile. Use a provider approved for your source and a trusted checkout.
2. Define your own rule and model, for example the [release note scan](profiles.md#configure-a-scan-review). Save the profile as `.slopcop/profile.json` in your target checkout.
3. From the target checkout root, inspect the rules and run the reviewed profile:

   ```sh
   slopcop list
   slopcop check diff --base HEAD --mode ai --config .slopcop/profile.json
   ```

`check checkout` enables AI review by default. Use `check checkout --mode fast` to scan the whole checkout without models. Only models assigned to rules are called. SlopCop runs up to five reviews concurrently per provider, shared across models and reviewer types. Each provider starts scan reviews first so longer scans can overlap with individual findings. Named models that run a command without a provider share a separate pool of five. There is no fallback model or scan-wide limit on assessments.

SlopCop retries a provider error, rate limit or per-finding timeout once. A rate limit pauses new calls to that provider for five seconds. A model route stops taking new reviews after three consecutive failures; a successful review resets the count before that threshold. Scan deadlines are not retried and do not count toward route failures.

The CLI waits for model reviews before writing the final report. During review it periodically writes `AI reviews: n/N processed` to stderr, including with `--json`; stdout remains reserved for the report. Processed jobs include resumed, failed and route-skipped reviews, so the counter is not a verdict count. `modelCalls` counts adapter attempts in the current run, including retries. An agent attempt can take multiple model turns.

## Choose a review level

`--mode ai` runs all eligible reviews. Use `--level standard` or `--level deep` to run **only** that level. Deep does not repeat standard reviews. Static checks run either way. `--level` requires AI mode, including on diffs where fast is the default.

```sh
slopcop check diff --base origin/main --mode ai --level standard
slopcop check diff --base origin/main --mode ai --level deep
```

Run standard when finishing a task. Before a PR, run deep alone only if standard already covered the same branch diff and the inputs have not changed. Otherwise run the full branch diff with `--mode ai`. SlopCop does not track completion across levels. Use `slopcop list` to see each rule's [configured level](profiles.md#configure-review-levels).

The default report lists deferred reviews only when an analyzer flagged candidates. `--verbose` and JSON also identify skipped reviews triggered by paths alone. In JSON, `level` records the selection and `rules[].deferred` gives the other level and its analyzer candidate count. A deferred scan has `skipped: "level-not-selected"`; a deferred finding has assessment status `deferred` (use `--show-reviews` for hidden questions). Deferral is not a verdict or a failure.

## Resume an interrupted or incomplete scan

Start the scan with `--checkpoint PATH`, using a private file outside the scanned checkout. For example, from the SlopCop checkout:

```sh
node cli.mjs check checkout --repo ../my-app --checkpoint ../my-app-reviews.jsonl
```

Run the same command again after a failure or interruption. SlopCop reuses saved outcomes, including partial scan reviews with their findings, and retries only jobs without an outcome. The JSON report counts reused jobs in `modelReused`. The checkpoint must match the scan type, review level selection, scope, candidates, model settings, effective review budget and agent-readable source. Use a new file if the scan changes or you want a fresh assessment. Do not share a file between running scans. Keep it private: review reasons may cite source.

## Choose what the reviewer can see

| Type | What it does |
| --- | --- |
| `decision` | A classifier picks a verdict using the rule and supplied evidence. No explanation. |
| `llm` | A chat model uses the same evidence and can explain its verdict. |
| `agent` | A chat model can also inspect repository files, including unchanged files. Available tools depend on the adapter. |

Use AI reviews only on trusted checkouts, with a provider approved for the source. Read the selected adapter's documentation to understand its tool permissions. Scan filters limit discovery and reporting scope, not the agent's access to supporting context.

## Review one rule per scan

`slopcop list` distinguishes `agent · per finding` from `agent · per scan`. In AI mode, a [scan review](profiles.md#configure-a-scan-review) starts once for a rule with matching paths (`always`) or at least one valid analyzer hint (`candidates`). Hints aren't verdicts or the only possible locations. Both `diff` and `checkout` are allowed unless the rule restricts `review.scans`. Fast mode starts no agents.

SlopCop supplies the rule, selected paths, candidate locations and budget. The adapter decides how to present the evidence to the agent. SlopCop validates findings against the selected paths and, for a diff, the changed lines.

Limit large scans with profile `include`/`exclude` or rule `paths`. [Set the timeout and tool call budget](profiles.md#set-scan-review-budgets) per project or rule. Larger scans can return partial coverage with findings already confirmed.

## Override a model for one project

No model is selected until you configure one. To change the model for the [release note scan](profiles.md#configure-a-scan-review), replace `provider/another-model` with an available chat model. Apply this override in a profile that already defines or extends that rule:

```json
{
  "version": 1,
  "rules": {
    "project.notes": {
      "model": {
        "type": "agent",
        "modelId": "provider/another-model",
        "thinkingLevel": "medium"
      }
    }
  }
}
```

Other rules keep their shared settings. Set `"model": null` to turn off model review without disabling static checks, or define a reusable entry under `models` and use its name instead of the object. Scan reviews require an `agent` when a model is assigned.

`thinkingLevel` is optional for `llm` and `agent`; supported levels depend on the model. If using an API key from the environment, list its **variable name** in `env`, never the key itself. `model.timeoutMs` limits each per-finding assessment (default 30 seconds; 120 for `agent`). For a scan review it is the explicit rule-specific fallback for the time limit, behind `review.budget.timeoutMs` on the rule.

## Read and debug the result

Errors and warnings are always shown. A review question with a `concern` verdict becomes a non-blocking warning labeled `AI review` (`kind: "warning"` and `source: "ai-review"` in JSON). It keeps the model's verdict and any reason. A question with an `unavailable` assessment is still shown as a review. The other questions are counted separately: `clear` (not a concern), `unknown` (model couldn't settle it), and `unassessed` (no model called). `unknown` is not approval.

Use `--show-reviews` to see every question and any assessment. It does not change whether models are called. In text, `not assessed (AI review disabled)` explains the JSON assessment status `not-requested`. JSON `findings` contains visible findings; `hiddenReviews` and `hiddenReviewOutcomes` count omitted questions. Rule counts include all findings.

Scan review results are separate in `scanReviews` in JSON. Each validated concern becomes its own `ai-review` warning in `findings`, with the rule ID and source location. In a diff, `side: "old"` points into the base revision and `side: "new"` into the working tree; checkout findings use working-tree locations. `--show-reviews` or `--verbose` shows all scan review statuses in text. Partial coverage is shown even without those flags and is not approval; a technical failure instead reports `unavailable` and exits 2.

A budget stop is shown in normal text with the limit that stopped the review. In JSON, `scanReviews[].budget` contains the effective limits and `assessment.budgetStop` identifies `timeout` or `tool-calls` when applicable. Reaching the last allowed tool call is not a stop by itself. After a denied call, a usable answer keeps its findings with partial coverage. After the hard timeout, the review is unavailable (exit 2) without another attempt.

Use `--verbose` to identify slow rules, or inspect `rules[].reviewStats` in JSON. These are sums across reviews started in this run, not scan wall time: reviews can overlap. `reviews` counts jobs, `attempts` includes retries, `queueMs` measures the wait for the first attempt and `durationMs` runs from that attempt through completion, including retry delays. A resumed verdict adds no runtime or usage to this run.

When reported by the adapter, `turns`, `toolCalls`, `tokens`, `modelMs` and `toolMs` also include usage from earlier attempts. A killed adapter may have no usage to report.

Add `--debug` for model input, answer and errors under `findings[].debug` (per finding) or `scanReviews[].debug` (per scan). Skip reasons such as `models-not-enabled` and `no-candidates` explain why no job ran. Scan assessment usage reports tool calls, output bytes and token totals when the adapter supplies them. Diagnostics don't change which models run. Keep these reports private: they can contain source.

## Configure a model adapter

SlopCop doesn't ship a model adapter. Use your executable or [build one](https://github.com/jeffreyhaen/slopcop/blob/main/skills/craft-slopcop-adapter/SKILL.md) that implements the protocol below.

For rules with a provider/model ID, set `modelAdapter` in `~/.slopcop/profile.json` (`%USERPROFILE%\.slopcop\profile.json` on Windows). Replace the example path with the absolute path to your script:

```json
{"version":1,"modelAdapter":{"command":"node","args":["/absolute/path/to/review.mjs"]}}
```

SlopCop appends the provider and model ID as two separate arguments, after `args`. The JSON request still arrives on stdin. Relative script arguments resolve from the CLI installation directory. The last profile to specify `modelAdapter` replaces the whole command.

For `llm` or `decision`, define a named profile with `command` and `args` instead of `modelId`. Use a trusted executable. It runs without a shell and isn't sandboxed. Relative file paths in `args` resolve from the CLI installation directory. The adapter reads one UTF-8 JSON request from stdin through EOF and writes one JSON reply to stdout, then exits successfully. Return `{"error":"rate-limit"}` to signal a rate limit. See [`src/models.mjs`](../src/models.mjs) for the common request fields and errors.

- **Finding review** (`version: 1`): the adapter receives one `finding` and returns a verdict such as `{"verdict":"unknown"}`. The reply limit is 16 KiB.
- **Scan review** (`version: 2`): the adapter receives `type: "agent"`, `rule`, `workspace.root` and a `scan` object in place of `finding`. `scan` contains `kind`, `revision` (`null` for checkout), `trigger`, `paths` when set, file and candidate counts, `budget` (`timeoutMs`, `toolCalls`), and an absolute `index` path. SlopCop enforces the timeout; the adapter must enforce the tool call limit. The temporary JSON index has `files` keyed by repo-relative path, with inclusive new `ranges`, old `removed` ranges and new-side `deletions` anchors. An untracked file in a diff has `untracked: true`. The index also has `candidates` keyed by rule ID. The host filters the index by the rule's `paths`, including exclusions. Only positive globs are forwarded in `scan.paths`, omitted if there are none. The index is local to the run; don't send it wholesale to the model.

Both versions can return an optional `usage` object with nonnegative integer values for `turns`, `toolCalls`, `textBytes`, `tokens`, `modelMs` and `toolMs` for that attempt.

A scan review reply can be up to 128 KiB. It must include `verdict` (`clear`, `concern`, `unknown`), `coverage` (`complete` or `partial`) and `findings`; `reason` can explain the overall result or incomplete coverage. Set `budgetStop` to `tool-calls` only when that limit stopped tool use. Use `concern` when there are findings. For example, on a diff:

```json
{
  "verdict": "concern",
  "coverage": "partial",
  "reason": "Other notes were not assessed.",
  "findings": [{"path": "release-notes/next.md", "line": 12, "side": "new", "reason": "The upgrade requires a restart but the instructions omit it."}]
}
```

Omit `side` for checkout; it defaults to `new` for diff. Each location must be in the selected scan and on a changed line for diff. SlopCop removes identical findings and keeps any valid findings from a mixed reply, with partial coverage if it discarded invalid locations. If the adapter only supports finding reviews, scan reviews fail. SlopCop does not fall back to reviewing individual findings.
