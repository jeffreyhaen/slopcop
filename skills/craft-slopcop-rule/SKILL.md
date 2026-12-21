---
name: craft-slopcop-rule
description: Designs, implements, and validates executable SlopCop profile rules. Use when the user asks for a new rule, wants to refine a rule from examples or false positives, or asks whether to use lint, a signal, behavior checks, or AI review.
---

# Write SlopCop rules

## Choose the rule type

1. Define acceptance criteria before implementation: which CLI command should flag the real example, and which counterexample should the same command leave unflagged? For a design question, propose a rule first. Change code only when the user asks for implementation.
2. Get as much as possible from fast, deterministic analysis. First check whether an existing linter, analyzer, or compiler check is sufficient. Choose based on what the question requires:
   - `lint` / `type-api`: static analysis can prove the violation. Do not use AI.
   - `behavior`: only observable behavior or an effect can answer the question.
   - `signal`: an objective pattern is suspicious but does not prove a violation.
   - `review`: the conclusion still requires judgment about intent, context, or readability after static analysis.
3. Separate strict rules from subjective preferences when their boundaries differ. Do not turn a heuristic into a hard violation to avoid AI. Do not flag an alternative just because it is different.

## Make the rule executable

- Work in the user's chosen profile, not SlopCop core. Use `extraRules` to define a policy once with a stable `id`, `title`, `methods`, rationale (`why`), check question (`question`) and applicability limits (`boundary`). Reference its ID from each `checkers` entry. Use `rules` for overrides only. See [profiles and source checkers](../../docs/profiles.md). Put concrete advice in the optional `remediation` field; it appears with an error or warning and is not sent to the model. Wire up a detector or an existing project check, or configure a scan review that starts on matching paths.
- Start source detection with changed code. Look up only the unchanged declarations or other context needed to assess the candidate.
- By default, give `review` rules targeted candidate detection on changed code and a model. Choose the model type based on the evidence needed:
  - `llm`: the supplied code excerpt is enough. Use this by default; no additional search is needed.
  - `agent`: a reliable verdict requires a targeted search for declarations, callers, or other source context.
- Use `review: {"unit":"scan","trigger":"candidates"}` for one agent to jointly review a rule's hints and the selected scan, or `"trigger":"always"` with explicit `paths` when no analyzer is useful. Both still require an agent model. See [scan review configuration](../../docs/profiles.md#configure-a-scan-review).
- Keep the default `standard` review level for task feedback. Set `review.level` to `deep` for expensive investigations best done on the full branch. This does not change static checks or turn a per-finding review into a scan.
- Pass the relevant evidence through unchanged, including indentation when it matters. Have the model return `unknown` when evidence is missing.

## Verify in the CLI

- Run the agreed CLI command on the real example and the counterexample. Verify that only the intended case is reported.
