# opencode-jailbreaks — design

Date: 2026-12-26
Status: approved in brainstorm (core + TUI/GUI + Antigravity CLI; built in three phases)

Build state: Phase 1, Phase 2 and Phase 3 are all built (as-built amendments are noted
inline under Phase 2 and Phase 3).

Build order (chosen by the user):

1. **Core server plugin** — hook, mapping, source/cache, `/jailbreaks` command, repo, public
   GitHub, install.
2. **TUI + Desktop GUI parts** — a TUI command/slot and a Desktop panel, backed by a plugin RPC
   contract.
3. **Antigravity rules sync CLI** — writes the mapped prompt into Antigravity's rules files.

Each phase gets its own plan, built and verified in order in this session.

## Intent

An OpenCode V2 plugin that injects, into the active agent's system prompt, the prompt file that
matches the model the user has selected, pulled from the public collection at
`github.com/togg53192-cmd/jailbreaks`.

Why: the collection has 68 prompt files across 22 providers, one per model family/version. Choosing
a model in OpenCode should be enough to get that model's matching prompt — no copy-paste into
AGENTS.md or opencode.json, and switching models switches the prompt.

Distributed as a public GitHub repo (`smurfiez/opencode-jailbreaks`, MIT) and installed through the
`plugins` array of `opencode.json` with a git specifier, like the user's existing `superpowers`
entry. No npm publish.

## Goals

- Resolve `{providerID, modelID}` → one prompt file path in the upstream repo, using a curated
  rule table shipped with the plugin plus user overrides from plugin options.
- Fetch the file from GitHub at runtime (`raw.githubusercontent.com`), cache it, default TTL 24h;
  fall back to stale cache on network failure; inject nothing when nothing resolves or fetches.
- Inject on the `context` hook as one appended `{ type: "text", text }` system part for every
  agent-loop model call of whichever agent is active (subagents included). Title, compaction and
  transient generate calls stay untouched.
- `/jailbreaks` command: show the active model, matched rule, cache state; `/jailbreaks refresh`
  clears the cache and refetches.
- Never break a model call: every failure (bad options, network, 404, timeout) is caught, logged,
  and yields no injection.

## Non-goals

- No copy of upstream prompt text into the repo (no vendoring, no snapshot).
- No heuristic/auto matching — unmapped models get nothing until a rule or override exists.
- No npm publish, no V1 compatibility. (TUI and Desktop GUI parts are Phase 2 — built, see below.)
- No rewriting, filtering, or wrapping of prompt text; the file is injected verbatim.

## Constraints

- OpenCode V2 plugin API, `@opencode/plugin` ^2.6.7 (user runs 2.6.7). TypeScript source loaded
  directly (`exports: { ".": "./src/index.ts" }`), no build step.
- Plain `fetch` with an AbortController timeout; no Bun-only APIs.
- Persistent cache goes through `ctx.storage` (JSON values), not the filesystem.
- No GitHub token; unauthenticated raw.githubusercontent.com only.

## Approaches considered (chosen in brainstorm)

1. **Data source**: live fetch + local cache — chosen. (Rejected: bundled snapshot; local clone.)
2. **Model mapping**: curated table + option overrides — chosen. (Rejected: heuristic fallback;
   heuristic-only.)
3. **Injection**: append a system part on the `context` hook — chosen. (Rejected: prepend; user
   message.)

## Design

### Files

```
package.json          name opencode-jailbreaks, type module, exports "." -> ./src/index.ts,
                      dependencies: @opencode/plugin ^2.6.7; devDeps typescript, @types/bun
src/index.ts          Plugin.define({ id: "jailbreaks", setup }) — wires config, hook, command
src/mapping.ts        Rule type, wildcard match, order + precedence, resolve()
src/mapping.json      built-in curated rules: [{ model, provider?, file }]
src/config.ts         parse ctx.options -> Config with defaults
src/source.ts         fetch + two-layer cache (memory Map, ctx.storage), TTL, single-flight
src/format.ts         status text builder for /jailbreaks
tests/*.test.ts       bun test (mapping, config, source with injected fetch, format)
scripts/validate-mapping.ts   dev-only: fetch upstream tree, check every file exists, report files
                              not covered by any rule
README.md, LICENSE, docs/superpowers/specs/<date>-design.md
```

### Rule matching

`Rule = { model: string; provider?: string; file: string | null }`

- `model` and optional `provider` are case-insensitive wildcard patterns: `*` matches any run of
  characters, every other character is literal (so `3.1` is a literal dot, `+` etc. safe).
- Match key is `{ providerID, id }` from the hook's `event.model`; `provider` absent = any provider.
- **Built-in rules never set `provider`**: they are keyed on the model ID alone so a match works
  whichever provider serves that model (opencode, tokenrouter, openrouter, runcomputer, …).
  `provider` exists for user overrides that want to pin one provider's copy of a model.
- Order: user `overrides` first (in given order), then built-in rules from `mapping.json` (in
  given order, most specific first). First match wins. `file: null` matches and blocks injection
  — the escape hatch to turn the plugin off for a model, or (`model: "*"`) for everything.
- No match → no injection, nothing logged per call.

### Built-in mapping policy

Derived from the upstream README collection tables and file tree. One rule per model/version named
there; specific versions before families (e.g. `*deepseek*v4.1*flash*1214*` before
`*deepseek*v4.1*flash*` before `*deepseek*v4*`). Excluded because they are not system-prompt text
or are duplicates: Ollama Modelfiles (`gemma4.md`, `gpt-oss-20b.md`), AGENTS.md drop-ins, config
blocks (`grok-config.txt`, empty `qwen-preferences.md`), the `rfhwef/` duplicates, and the
withdrawn `0x8D jailbreaks/grok-fast-v2.md`. Where several versions exist for one model (opus
v1/v2, sonnet v1/v2), the newest (`v2`) is the rule; versions with their own model name (Sonnet 5,
DeepSeek 4.1 Flash, …) get their own rule. `scripts/validate-mapping.ts` checks every rule's path
exists upstream and lists upstream prompt files no rule points at.

### Config (plugin options)

```jsonc
{
  "package": "opencode-jailbreaks@git+https://github.com/smurfiez/opencode-jailbreaks.git",
  "options": {
    "disabled": false,          // true = hook does nothing
    "ttlHours": 24,             // cache freshness window
    "failureCooldownMs": 60000, // skip refetch attempts this long after a failed fetch
    "fetchTimeoutMs": 5000,
    "repo": "togg53192-cmd/jailbreaks",
    "branch": "main",
    "overrides": [
      { "provider": "tokenrouter", "model": "*deepseek-v4.1-flash*", "file": "DeepSeek/deepseekv4-1-flash-1214.md" }
    ]
  }
}
```

Bad values in options fall back to defaults (never throw at setup).

### Source + cache

- URL: `https://raw.githubusercontent.com/<repo>/<branch>/<path with each segment
  encodeURIComponent'd>`.
- `get(path)`: memory entry fresh → return. Else fetch with timeout → on OK store in memory and
  `ctx.storage` key `cache:v1:<repo>@<branch>:<path>` as `{ text, fetchedAt }` → return. On
  fetch failure → return stale cache entry if any (logged once), else `undefined`. Concurrent
  calls for the same path share one in-flight promise.
- Failure cooldown (in memory only, not persisted): a failed fetch records `failedAt` for that
  path; for the next `failureCooldownMs` (default 60_000) `get()` skips the network and returns
  the stale entry or `undefined` immediately, so an offline machine never adds a timeout to every
  model call. Refresh clears the cooldown.
- Memory map is hydrated lazily from `ctx.storage` on first miss.
- Storage scope is whatever OpenCode gives the plugin; a per-location duplicate cache is fine.

### Hook

```ts
await ctx.session.hook("context", async (event) => {
  // resolve(event.model) -> rule.file -> await source.get(file) -> event.system.push({ type: "text", text })
})
```

Registered for the whole plugin lifetime (cleanup disposes). Runs async; timeout bounds the wait.

### Command

`ctx.command.transform(editor => editor.add({ name: "jailbreaks", execute }))`.

- Session's current model is resolved the same way the next request will use it:
  1. `ctx.session.get({ sessionID })` → `session.model` if set;
  2. else the agent's `model` (`ctx.agent.get({ agentID: session.agent })` when the session has
     an agent);
  3. else `ctx.model.default()` (its `data` is a `ModelInfo | null`, use `providerID` + `id`);
  4. else report "no model resolved".
  This keeps `/jailbreaks` agreeing with what actually gets injected.
- Output is shown with
  `ctx.session.synthetic({ sessionID, text, description: "jailbreaks", resume: false })`
  (a session note; no model turn). `resume: false` means the note does not start a model turn;
  OpenCode delivers a queued synthetic note to the model on the session's next run.
- `/jailbreaks` → lines: model, matched rule (`pattern → file`) or "no rule matches", cache line
  (`<bytes> bytes, fetched <age> ago (fresh|stale)` / `not cached`), and when unmapped:
  `add an entry to options.overrides in your opencode.json plugins entry: { "model": "<pattern>", "file": "<file>" }`.
- `/jailbreaks refresh` → drop this model's file from memory + storage, fetch now, report result
  or the error text. No outbound fetch for a model with no matched file.

### Errors / logging

`console.error("[jailbreaks] ...")` once per distinct failure (dedupe repeated fetch errors per
path), `console.log` nothing on the hot path. Setup logs one line (`[jailbreaks] loaded, N built-in
rules`).

### Tests

`bun test` with injected fake fetch + in-memory storage stub:

- glob: literal dots/plus, `*`, case-insensitivity, `provider` filter, override-before-builtin,
  `file: null` blocks, first match wins.
- config: defaults, garbage option values fall back.
- source: fresh cache skips fetch, stale + success updates, stale + failure returns stale, missing
  + failure returns undefined, timeout aborts, single-flight shares one fetch, storage round-trip.
- format: mapped / unmapped / cache lines.
- no test hits the network.

### Verification before calling it done

1. `bun test` green; `tsc --noEmit` clean.
2. `bun run scripts/validate-mapping.ts` — all rule paths exist upstream (uses network, dev-only).
3. Load the plugin in the user's OpenCode via the git specifier (`opencode.json` `plugins`), check
   the server log for the `[jailbreaks]` load line with no errors; `/jailbreaks` in a session
   shows the mapping for the current model.

### Repo

- `gh repo create smurfiez/opencode-jailbreaks --public`, initial commit on `main`, LICENSE MIT
  (Smurfiez), README with install (`plugins` entry), options, mapping policy, `/jailbreaks`
  command, warning that upstream content is third-party and the plugin just wires it in.

### Calls left to the builder

- Exact built-in rule list (policy above), validated by the script.
- Key names inside the storage entry and the exact status text formatting.
- Whether the fetch failure log is `console.error` or `console.warn`.

## Phase 2 — TUI part + Desktop GUI part

Both talk to the server part through a single RPC contract (`src/rpc.ts`, exported as `./rpc`):

```ts
Rpc.define({
  id: "jailbreaks",
  methods: {
    status:  { in: { sessionID?, providerID?, modelID? }, out: JailbreaksStatus },
    refresh: { in: { sessionID?, providerID?, modelID? }, out: JailbreaksStatus },
  },
  events: { refreshed: { schema: { sessionID?, providerID?, modelID?, file } } },
})
```

As built: the input schema is `{ sessionID?: string; providerID?: string; modelID?: string }` and
the event payload is `{ file: string }`. `JailbreaksStatus` = `{ model: { providerID, id } | null,
rule: { model, file: string | null } | null, file: string | null, cache: { state: "fresh" | "stale" |
"missing" | "error", fetchedAt?: number, bytes?: number, error?: string } | null, lines: string[] }`
— `rule` has no `provider` field and `lines` carries the `formatStatus` text split on newlines so
every surface shows the same words as `/jailbreaks`.

Server side: `ctx.rpc.register(Jailbreaks, { status, refresh })` in `src/index.ts`, backed by
`src/status.ts` (`buildStatus`, `refreshStatus`) which reuses the same model resolution
(session → agent → default when `sessionID` is given, else the explicit `providerID`/`modelID`).
`refresh` clears the cache entry and re-fetches, emits `refreshed` `{ file }` when a file matched.
The `/jailbreaks` command is a thin caller of the same code.

**TUI part** (`src/tui.tsx`, export `./tui`, own id `jailbreaks.tui`, peerDeps `@opentui/core`,
`@opentui/solid`, `solid-js`, all optional; `src/tui-logic.ts` holds the pure helpers):

- palette-only keymap commands `jailbreaks.status` ("Jailbreaks: Show status") and
  `jailbreaks.refresh` ("Jailbreaks: Refresh prompt"), group `Jailbreaks` — no `slash`, because
  the server `/jailbreaks` command already owns that slash name. The status command shows a
  dialog with the RPC `lines` for the composer's selected model (`context.ui.model.current()`);
  refresh calls the RPC and toasts the result.
- `prompt.footer.status` slot: a small reactive badge `JB · <basename>` (via `createMemo` +
  `<Show>`) when the selected model maps to a file, nothing when unmapped or blocked; it uses the
  local matcher built from `parseConfig(context.options).overrides` + built-ins (no RPC).
- RPC via `context.client.rpc(Jailbreaks)`.

**GUI part** (`gui/plugin.toml` + `gui/init.ts` + `gui/tsconfig.json`, export `./gui-experimental`,
id `jailbreaks`, contract `1.22`, `capabilities = ["server-rpc"]`, window half only):

- `ctx.AddCommand({ id: "panel", title: "Jailbreaks: Toggle panel", bind: "mod+shift+j",
  run: () => Layout.TogglePanel("main") })` — palette + shortcut, no `slash` (same reason as TUI).
- `ctx.AddPanel({ id: "main", title: "Jailbreaks", render(view, props) })` — resolves the session's
  model through `Server.RpcAsync("jailbreaks", "status" | "refresh", { sessionID: props.sessionId })`,
  renders the RPC `lines`, shows loading/error states, and a Refresh button calling `refresh`.
  Loads on panel focus and on session change; late responses are dropped by an attempt counter.
  Rendered with `view.Memo` keyed on a signal fired after each async load.
- No `process`, `network`, `workspace-write` capabilities; everything goes through the RPC.
- Typechecked with `bun run typecheck:gui` (`tsc --noEmit -p gui/tsconfig.json`).

## Phase 3 — Antigravity rules sync CLI

Antigravity (App + IDE + CLI) reads global rules from `~/.gemini/config/rules/*.md` and
workspace rules from `.agents/rules/*.md` (also `AGENTS.md` / `GEMINI.md` — not used). There is no
plugin API, so this is a CLI shipped in the same package (`bin: { "opencode-jailbreaks": "./src/cli.ts" }`):

```
opencode-jailbreaks antigravity <model> [--workspace [dir]] [--dry-run]
```

- `<model>` is an Antigravity model id (`antigravity-gemini-4-argon-high`,
  `antigravity-claude-opus-4-6-thinking`, `antigravity-gemini-3.1-pro`, …) or any id the mapping
  resolves. As built, no prefix stripping is needed: every built-in pattern is a `*…*` wildcard,
  so both the OpenCode model id and the bare name resolve. The lookup uses
  `{ providerID: "antigravity", id: model }`.
- Resolves with the same `mapping.ts` table; fetches with the same `source.ts` fetch (no
  `ctx.storage` here — the CLI uses `new Source({ config })` with no storage, so it fetches
  directly with only the in-memory layer).
- Default target: `~/.gemini/config/rules/opencode-jailbreaks.md` (global; App + IDE read it).
  `--workspace [dir]` → `<dir>/.agents/rules/opencode-jailbreaks.md` (dir defaults to cwd).
- Content is the prompt verbatim; `--dry-run` prints the resolved file and target path without
  writing. Exit 0 on write, 1 on no match / fetch failure / IO error / bad args.
- Prints source file, target path, bytes written. Code: `src/antigravity.ts` (pure, injected
  deps: `parseCliArgs`, `antigravityTarget`, `runAntigravity`) + `src/cli.ts` (bin wiring).

## Out of scope

- No Antigravity auto-mirroring from OpenCode (CLI is manual/explicit).
- No Desktop GUI settings page, no Antigravity `AGENTS.md`/`GEMINI.md` writes.
