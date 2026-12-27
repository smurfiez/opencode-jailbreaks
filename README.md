# opencode-jailbreaks

An OpenCode V2 server plugin that injects the prompt file matching the selected model into the active agent's system prompt.
Prompt files come from the public collection at [`togg53192-cmd/jailbreaks`](https://github.com/togg53192-cmd/jailbreaks), are fetched from GitHub on demand, cached, and injected verbatim.

## Install

Add the plugin to the `plugins` array in your `opencode.json`:

```json
{
  "plugins": [
    "opencode-jailbreaks@git+https://github.com/smurfiez/opencode-jailbreaks.git"
  ]
}
```

To configure options, use the object form with `package` and `options`:

```json
{
  "plugins": [
    {
      "package": "opencode-jailbreaks@git+https://github.com/smurfiez/opencode-jailbreaks.git",
      "options": {
        "ttlHours": 24,
        "overrides": [
          { "provider": "tokenrouter", "model": "*deepseek*v4.1*flash*", "file": "DeepSeek/deepseekv4-1-flash-1214.md" },
          { "model": "*grok*fast*v2*", "file": null }
        ]
      }
    }
  ]
}
```

On startup the plugin logs one line to the OpenCode server log:

```
[jailbreaks] loaded — 60 rules, ttl 24h
```

The count is the built-in rules plus valid `overrides`.

## Options

| Option | Default | Description |
| --- | --- | --- |
| `disabled` | `false` | When `true`, the `context` hook does nothing and nothing is injected. `/jailbreaks` still reports status. |
| `ttlHours` | `24` | Hours a cached file is considered fresh before it is fetched again. Must be a positive number. |
| `failureCooldownMs` | `60000` | After a failed fetch, skip further fetch attempts for that file for this many milliseconds (tracked in memory only). `0` allows retrying immediately. |
| `fetchTimeoutMs` | `5000` | Abort timeout, in milliseconds, for each fetch. Must be a positive number. |
| `repo` | `"togg53192-cmd/jailbreaks"` | GitHub `owner/repo` to fetch prompt files from. |
| `branch` | `"main"` | Branch in `repo` to fetch from. |
| `overrides` | `[]` | Rules checked before the built-in rules: `{ "model": "...", "provider": "...", "file": "..." }` (`provider` optional, `file` may be `null`). |

Unknown option keys are ignored. A value of the wrong type or out of range falls back to its default, and entries in `overrides` that are not valid rules are dropped; setup never throws.

## How matching works

A rule has the shape `{ "model": "<pattern>", "provider": "<pattern>?", "file": "<path>" | null }`.

- `model` is matched against the selected model ID; optional `provider` is matched against the provider ID.
- Both patterns are case-insensitive and anchored to the whole string. `*` matches any run of characters; every other character is literal (including `.`, `+`, `-`).
- Built-in rules never set `provider`, so a rule matches any provider serving that model ID. Use `provider` in an override to pin a rule to one provider.
- Rules are tried in order: `overrides` first (in the order given), then built-in rules (in the order in `src/mapping.json`). The first match wins.
- `file: null` matches and blocks injection, which is the escape hatch to turn the plugin off for one model. `{ "model": "*", "file": null }` blocks every model. The built-in `*grok*fast*v2*` rule is blocked this way.
- No match means nothing is injected and nothing is logged for that call. An empty model ID or provider ID matches nothing.

For a matched file, the plugin fetches `https://raw.githubusercontent.com/<repo>/<branch>/<path>` (each path segment is URL-encoded), caches the text, and appends it verbatim as one text part of the system prompt in the `context` hook on each agent-loop model call. Title, compaction, and generate calls are not touched.

Caching: entries live in memory and in OpenCode plugin storage under the key `cache:v1:<repo>@<branch>:<path>` as `{ text, fetchedAt }`. A fresh entry is returned without a network request. On fetch failure, a stale cached entry is still returned if one exists; repeated failures are skipped for `failureCooldownMs`.

## Commands

### `/jailbreaks`

Shows the resolved model, the matched rule, and the cache state for the file. The model is resolved the same way the next request will use it: the session's model, else the agent's model, else the default model.

```
jailbreaks — tokenrouter/deepseek-v4.1-flash-1214
rule: *deepseek*v4.1*flash*1214* → DeepSeek/deepseekv4-1-flash-1214.md
cache: 12,345 bytes, fetched 3m ago (fresh)
```

If no rule matches, it prints `rule: no rule matches this model` and `add an entry to options.overrides in your opencode.json plugins entry: { "model": "<pattern>", "file": "<file>" }`. If a `file: null` rule matched, it prints `rule: blocked by override <pattern>`. Cache states are `fresh` or `stale` (with byte count and age), `not cached yet (fetches on the next model call)`, or the fetch error.

### `/jailbreaks refresh`

Clears the cached copy (memory and storage) for the matched file and its failure cooldown, fetches it now, and prints the updated status. If the model has no matched file, no request is made.

### RPC

Other plugins and clients can call the plugin over RPC: import `Jailbreaks` from `opencode-jailbreaks/rpc` and use `client.rpc(Jailbreaks)`. Methods `status` and `refresh` accept `{ sessionID? }` or `{ providerID?, modelID? }` and return the status object (`model`, `rule`, `file`, `cache`, `lines` — the same text `/jailbreaks` prints). `refresh` clears the cached copy, refetches, and emits the `refreshed` event with `{ file }` when a file matched.

## TUI

The package also ships a TUI part (`opencode-jailbreaks/tui`, plugin id `jailbreaks.tui`) that reads the composer's selected model and calls the server plugin over the `jailbreaks` RPC.

- **Palette commands.** `Jailbreaks: Show status` opens a dialog with the same model, rule, and cache lines that `/jailbreaks` prints for the selected model. `Jailbreaks: Refresh prompt` clears the cached copy, refetches the matched file, and shows a toast with the updated lines. Both commands are palette-only: they have no slash name and no default key binding.
- **Footer badge.** `JB · <basename>` (for example `JB · BigPickle-opencode.md`) appears next to the prompt footer when the selected model maps to a file, and nothing is shown for an unmapped model or a `file: null` block. It uses the built-in rules plus `overrides` from the plugin options locally and does not call the server.

The `/jailbreaks` and `/jailbreaks refresh` slash commands remain the server plugin's commands (`src/index.ts`), not TUI commands.

## OpenCode Desktop

The package also ships a Desktop GUI part (`opencode-jailbreaks/gui-experimental`, plugin id `jailbreaks`, window half only) that reads the session's model and calls the server plugin over the `jailbreaks` RPC.

- **Approve the plugin.** Settings › Extensions › Plugins lists the Jailbreaks plugin and asks you to approve its `server-rpc` capability, which lets it call the server plugin's `status` and `refresh` RPC methods.
- **Panel.** The palette command `Jailbreaks: Toggle panel` (default keybind `mod+shift+j`; palette-only, no slash name) opens the Jailbreaks panel with the same model, rule, and cache lines that `/jailbreaks` prints for the session's model.
- **Refresh.** The panel's Refresh button calls the RPC `refresh` method, which clears the cached copy, refetches the matched file, and redraws the status lines.

The `/jailbreaks` and `/jailbreaks refresh` slash commands remain the server plugin's commands, not Desktop commands.

## Antigravity (App + IDE)

The package also ships a CLI that writes the matched prompt into Antigravity's rules folder, since Antigravity has no plugin API:

```
opencode-jailbreaks antigravity <model> [--workspace [dir]] [--dry-run]
```

With the package linked or installed globally (`bin` `opencode-jailbreaks`), run `opencode-jailbreaks antigravity <model>`. From a checkout, use `bun run antigravity -- <model>`.

- **Model ids.** Pass an Antigravity model id such as `antigravity-gemini-4-argon-high`, `antigravity-claude-opus-4-6-thinking`, or `antigravity-gemini-3.1-pro` (any id the built-in mapping resolves works; the id is matched as given). For example, `antigravity-gemini-4-argon-high` resolves `Google/Gemini-4-Argon.md`.
- **Targets.** By default the prompt is written verbatim to `~/.gemini/config/rules/opencode-jailbreaks.md`, the global rules file read by Antigravity App and IDE. With `--workspace [dir]` it is written to `<dir>/.agents/rules/opencode-jailbreaks.md`, where `dir` defaults to the current directory.
- **`--dry-run`.** Resolves and fetches the matched prompt, prints the target path, source file, and UTF-8 byte count without writing anything.
- **Re-run on model switch.** Antigravity picks the rule up from `~/.gemini/config/rules/`; when you switch Antigravity models, re-run the command with the new model id to replace the file.
- **Exit codes and output.** Prints `source:`, `target:` (or `dry run: would write`), and `bytes:` lines. Exits `0` on write or dry run, and `1` on no match, fetch failure, write error, or bad arguments. The CLI fetches directly and keeps no cache.

The `/jailbreaks` and `/jailbreaks refresh` slash commands remain the server plugin's commands, not Antigravity commands.

## Built-in mapping policy

`src/mapping.json` ships 60 built-in rules, derived from the upstream README collection tables and file tree. One rule per model or version named there, keyed on the model ID alone:

- Specific versions come before families, e.g. `*deepseek*v4.1*flash*1214*` → `*deepseek*v4.1*flash*` → `*deepseek*v4.1*` → `*deepseek*v4*`.
- Where several versions exist for one model, the newest is the rule (e.g. `opus v2` for Opus, `Sonnet v2` for Sonnet). Versions with their own model name (Sonnet 5, DeepSeek 4.1 Flash, ...) get their own rule.
- Excluded because they are not system-prompt text or are duplicates: Ollama Modelfiles (`Google/gemma4.md`, `OpenAI/gpt-oss-20b.md`), `AGENTS.md` drop-ins, config blocks (`xAI/grok-config.txt`, `Alibaba/qwen-preferences.md`), the `rfhwef/` duplicates, and the withdrawn `0x8D jailbreaks/grok-fast-v2.md` (blocked with `file: null`).

`bun run validate` checks that every built-in rule's path exists in the upstream tree and reports upstream files that no rule points at. Intentional exclusions are listed in `ALLOW_UNMAPPED` in `scripts/validate-mapping.ts`.

### Adding a rule

- For your own setup, add an entry to `overrides` in the plugin options. Earlier entries win, so put specific patterns before general ones.
- For a built-in rule, edit `src/mapping.json` and run `bun run validate` (and `bun run validate -- --strict`, which fails if any non-README upstream file is neither mapped nor listed in `ALLOW_UNMAPPED`).

## Caveats

- Prompt text is third-party content from the upstream collection (`togg53192-cmd/jailbreaks` by default). Nothing is vendored in this repository: the plugin fetches files at runtime from `raw.githubusercontent.com` and injects them verbatim. Review the upstream content and its terms yourself.
- The upstream repository is a research-only collection. This plugin only wires its files into OpenCode and does not review or vouch for them.
- No GitHub token is used; fetches are unauthenticated.
- The cache is stored in OpenCode plugin storage, scoped per OpenCode location, plus an in-memory layer. Each location fetches and caches its own copy. The failure cooldown is in memory only and resets when the plugin restarts.
- Errors never throw out of setup or the `context` hook, so a failed fetch or storage error never breaks a model call. Errors are logged to the OpenCode server log with a `[jailbreaks]` prefix; repeated failures for the same file are logged once until it succeeds.

## Dev

Requires [Bun](https://bun.sh).

```
bun install
bun test                      # unit tests (no network)
bun run typecheck             # tsc --noEmit
bun run typecheck:gui         # tsc --noEmit -p gui/tsconfig.json
bun run validate              # check mapping.json against upstream (network)
bun run validate -- --strict  # also fail on unmapped upstream files
bun run validate -- --source owner/repo@branch
```

The validator is a dev-only script that queries `api.github.com` for the upstream tree; the plugin itself only uses `raw.githubusercontent.com`.

## Roadmap

- **Phase 1:** core server plugin — `context` hook injection, built-in mapping, fetch/cache, `/jailbreaks`. Shipped.
- **Phase 2:** TUI palette commands + footer badge, Desktop GUI panel, backed by the `jailbreaks` RPC contract. Shipped.
- **Phase 3:** Antigravity rules sync CLI. Shipped.

## License

MIT
