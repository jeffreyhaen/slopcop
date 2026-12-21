# SlopCop Pi Native Adapter

A standalone SlopCop model adapter. It gives each scan-review agent its rule, candidate hints and the selected checkout scope or Git patch. Pi chooses how to investigate with its built-in tools.

## Set up

Requires Node.js 24+, Git and an available Pi model. Sign in to the provider in Pi first. For Bash on Windows, use Git for Windows; WSL is not required.

The SlopCop CLI includes this adapter and its dependencies by default. For development, run `npm ci` from the SlopCop checkout. For a standalone adapter checkout, run `npm ci` from this package directory. If you keep Pi credentials in a custom directory, list `PI_CODING_AGENT_DIR` in the model's `env`.

To select a separate installation explicitly, point `modelAdapter` at its entrypoint in your own profile or a local file passed with `--config`:

```json
{
  "version": 1,
  "modelAdapter": {
    "command": "node",
    "args": ["/absolute/path/to/pi-native-adapter/cli.mjs"]
  }
}
```

Run `slopcop check diff --base HEAD --mode ai --config /absolute/path/to/profile.json`. SlopCop still chooses the model and review level from the rule. Remove the adapter override to return to the default backend.

## Scope and trust

The adapter uses the existing JSON protocol. It supports v2 scan reviews on diffs and checkouts and v1 finding reviews. Only scan reviews expose Bash. The adapter does not load project extensions, skills or prompt templates. It has no SlopCop runtime dependency and does not change `fast` mode.

The system prompt limits the task to inspection and prohibits changes or side effects. **It is not a sandbox.** Native tools, including Bash, run under your account. Run AI reviews only on trusted checkouts with a provider approved for the source. Keep profile overrides under your control rather than accepting them from a pull request.

SlopCop still validates locations and controls the review deadline. The adapter honors the configured tool-call budget and returns partial coverage if that limit stops investigation. It prepares the selected files, hints and diff in a temporary directory instead of sending the full patch in the initial prompt.

Run `npm test` from this package to verify the adapter.
