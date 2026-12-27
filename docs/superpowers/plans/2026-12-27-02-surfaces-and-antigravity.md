# opencode-jailbreaks — Phase 2 + 3 (RPC, TUI part, Desktop GUI part, Antigravity CLI) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the remaining surfaces on top of the Phase 1 server plugin: a plugin RPC contract with `status`/`refresh` methods, a TUI part (palette commands + footer badge), a Desktop GUI part (panel + command), and the `opencode-jailbreaks antigravity` rules-sync CLI. Then publish and verify live.

**Architecture:** Move status building out of `src/index.ts` into `src/status.ts` (pure deps, same `formatStatus` lines). `src/rpc.ts` defines the `jailbreaks` RPC contract (exported as `./rpc`) and `src/index.ts` registers it plus shares the same code with the `/jailbreaks` command. `src/tui.tsx` (export `./tui`) and `gui/init.ts` + `gui/plugin.toml` (export `./gui-experimental`) call the RPC through `context.client.rpc(Jailbreaks)` and `Server.RpcAsync("jailbreaks", …)`. `src/cli.ts` (+ `src/antigravity.ts`) is the `opencode-jailbreaks` bin.

**Tech Stack:** TypeScript loaded directly (no build), Bun (`bun test`, `bun run`), `@opencode/plugin` 2.6.7 (`./rpc`, `./tui`, `./gui-experimental` types), `@opentui/solid` 0.9.19 / `@opentui/core` 0.9.19 / `solid-js` 1.9.21 (devDeps for TUI typecheck), `node:fs/promises` + `node:os` + `node:path` for the CLI.

**Spec:** `docs/superpowers/specs/2026-12-26-opencode-jailbreaks-design.md` (sections "Phase 2 — TUI part + Desktop GUI part" and "Phase 3 — Antigravity rules sync CLI"), plus Phase 1 constraints that still bind.

## Global Constraints

- Plugin stays V2-only (`@opencode/plugin` ^2.6.7). No build step: TS/TSX sources load directly.
- `setup` never throws; every registration is disposed on cleanup and on partial failure.
- `/jailbreaks` and `/jailbreaks refresh` remain the server command (synthetic note with `resume: false`, no model turn).
- RPC contract: `id: "jailbreaks"`, methods `status` and `refresh` with input `{ sessionID?: string; providerID?: string; modelID?: string }` (all optional, no additional props) and the status output described below; event `refreshed` with `{ file: string }`.
- `JailbreaksStatus` payload (also the exact JSON returned over RPC):
  `{ model: { providerID, id } | null, rule: { model, file: string | null } | null, file: string | null, cache: { state: "fresh"|"stale"|"missing"|"error", fetchedAt?: number, bytes?: number, error?: string } | null, lines: string[] }`
  where `lines = formatStatus({model, resolution, cache, now}).split("\n")`.
- Query precedence: `providerID` + `modelID` (both trimmed, non-empty) → that model; else non-empty `sessionID` → `resolveSessionModel`; else `model: null`.
- `refresh` clears the cached file (memory + storage + cooldown) and refetches via `Source.refresh`, then returns the new status; it emits `refreshed` `{ file }` only when a file matched.
- TUI commands are **palette-only** (`palette: true`, NO `slash` — the server `/jailbreaks` command already owns that slash name); ids `jailbreaks.status`, `jailbreaks.refresh`; group `Jailbreaks`; TUI plugin id `jailbreaks.tui`.
- TUI footer badge: `append` to `prompt.footer.status`, text `JB · <basename of mapped file>` (last `/` segment), rendered as `<text fg={context.theme.text.weak}>`, nothing (null) when no model / no match / blocked; it uses the local matcher built from `parseConfig(context.options).overrides` + built-ins (no RPC).
- GUI part: id `jailbreaks`, contract `1.22`, `entry = "init.ts"`, `capabilities = ["server-rpc"]` only; command `panel` titled `Jailbreaks: Toggle panel` with `bind: "mod+shift+j"` and NO `slash`; panel `main` titled `Jailbreaks`; everything else through `Server.RpcAsync("jailbreaks", "status" | "refresh", { sessionID })`.
- GUI folder is self-contained (`gui/plugin.toml`, `gui/init.ts`, `gui/tsconfig.json`); it must not import from `src/`.
- CLI: `opencode-jailbreaks antigravity <model> [--workspace [dir]] [--dry-run]`; global target `~/.gemini/config/rules/opencode-jailbreaks.md`; workspace target `<dir>/.agents/rules/opencode-jailbreaks.md` (dir defaults to cwd); content verbatim; exit 0 on success/dry-run, 1 on no match, fetch failure, IO error, bad args; CLI does not cache (uses `Source` with no storage).
- Built-in mapping stays 60 rules unless upstream drift demands an add (then fix count tests + README).
- Repo `smurfiez/opencode-jailbreaks`, package name `opencode-jailbreaks`, version bumped to `0.2.0` in Task 1.

## Review Focus

Inputs/conditions easy to get wrong — each has a test or a verification step in the task noted:

1. RPC output must satisfy the declared JSON schema exactly (`additionalProperties: false`): `cache` is `null` when unmatched; `rule` is `null` when unmatched; `provider` is NOT in the payload's `rule` (Task 1 — live RPC call in Task 5 is the end-to-end proof).
2. `refresh` on an unmatched model or a `file: null` block must NOT call `Source.refresh` and must NOT emit `refreshed` (Task 1).
3. `setup` partial failure after any registration disposes every registration already made, in reverse order (Task 1).
4. TUI `badgeLabel` must return null for blocked (`file: null`) and unknown models and must work with overrides passed in (Task 2).
5. CLI `--workspace` with no value uses cwd; `--workspace <dir>` uses `<dir>`; `--dry-run` writes nothing; unknown flags exit 1 (Task 4).

---

### Task 1: Status service, RPC contract, server wiring

**Files:**
- Create: `src/status.ts`, `src/rpc.ts`, `tests/status.test.ts`, `tests/rpc.test.ts`
- Modify: `src/index.ts`, `package.json` (version `0.2.0`, exports `"./rpc": "./src/rpc.ts"`), `tests/index.test.ts`

**Interfaces:**
- Consumes: `formatStatus` (`src/format.ts`), `Resolution`/`Rule`/`ModelRef` (`src/mapping.ts`), `CacheStatus`/`Source` (`src/source.ts`), `Rpc` from `@opencode/plugin/rpc`, `resolveSessionModel` (`src/index.ts`).
- Produces:

```ts
// src/status.ts
export interface JailbreaksStatus {
  model: ModelRef | null
  rule: { model: string; file: string | null } | null
  file: string | null
  cache: CacheStatus | null
  lines: string[]
}
export interface StatusQuery { sessionID?: string; providerID?: string; modelID?: string }
export interface StatusDeps {
  resolve(model: ModelRef): Resolution | null
  source: Pick<Source, "refresh" | "status">
  resolveSessionModel(sessionID: string): Promise<ModelRef | null>
  now(): number
}
export async function resolveQueryModel(query: StatusQuery, deps: StatusDeps): Promise<ModelRef | null>
export async function buildStatus(query: StatusQuery, deps: StatusDeps): Promise<JailbreaksStatus>
export async function refreshStatus(query: StatusQuery, deps: StatusDeps): Promise<JailbreaksStatus>

// src/rpc.ts
import { Rpc } from "@opencode/plugin/rpc"
export const Jailbreaks = Rpc.define({ id: "jailbreaks", methods: { status: {...}, refresh: {...} }, events: { refreshed: { schema: {...} } } })
```

- [ ] **Step 1: Write failing tests `tests/status.test.ts`** using a `deps()` helper (stub `resolve` = real `createMatcher([], loadBuiltinRules())`; stub `source` = `{ refresh: async (file) => { refreshed.push(file); return { file, ok: true } }, status: async (file) => cached[file] ?? { state: "missing" } }`; `resolveSessionModel` = async (id) => id === "s1" ? { providerID: "tokenrouter", id: "deepseek/deepseek-v4.1-flash-1214" } : null; `now: () => 1_000_000`):
  - `resolveQueryModel({ providerID: "p", modelID: "m" }, deps)` → `{ providerID: "p", id: "m" }`; `{ providerID: "p" }` (no modelID) + no sessionID → null; `{ sessionID: "s1" }` → the session model; `{ sessionID: "nope" }` → null; `{}` → null; whitespace-only values treated as absent; a `resolveSessionModel` that throws → null.
  - `buildStatus({ providerID: "tokenrouter", modelID: "deepseek/deepseek-v4.1-flash-1214" }, deps)` → `model` set, `rule` `{ model: "*deepseek*v4.1*flash*1214*", file: "DeepSeek/deepseekv4-1-flash-1214.md" }`, `file` set, `cache` = stub, `lines` = 3 strings whose first is `jailbreaks — tokenrouter/deepseek/deepseek-v4.1-flash-1214`, second starts `rule: `, third starts `cache: `.
  - unmapped model → `rule: null, file: null, cache: null`, lines contain `rule: no rule matches this model`.
  - `refreshStatus` on a matched model calls `source.refresh(file)` once and `status(file)` after; on an unmapped model or a `file: null` block (`grok-fast-v2`) calls neither and returns `file: null`.
- [ ] **Step 2: Write failing tests `tests/rpc.test.ts`**: `Jailbreaks.id === "jailbreaks"`; `Object.keys(Jailbreaks.methods).sort()` equals `["refresh","status"]`; both have `input`/`output` objects with `additionalProperties: false`; `Object.keys(Jailbreaks.events)` equals `["refreshed"]`; input schema properties are exactly `sessionID`, `providerID`, `modelID`.
- [ ] **Step 3: Run tests → fail.**
- [ ] **Step 4: Implement `src/status.ts` and `src/rpc.ts`.** RPC JSON schemas (as `const` objects):
  - input: `{ type: "object", properties: { sessionID: {type:"string"}, providerID: {type:"string"}, modelID: {type:"string"} }, additionalProperties: false }`
  - output: `{ type: "object", properties: { model: { anyOf: [ { type:"object", properties: { providerID: {type:"string"}, id: {type:"string"} }, required:["providerID","id"], additionalProperties:false }, { type: "null" } ] }, rule: { anyOf: [ { type:"object", properties: { model: {type:"string"}, file: {type:["string","null"]} }, required:["model","file"], additionalProperties:false }, { type: "null" } ] }, file: { type: ["string","null"] }, cache: { anyOf: [ { type:"object", properties: { state: {enum:["fresh","stale","missing","error"]}, fetchedAt: {type:"number"}, bytes: {type:"number"}, error: {type:"string"} }, required:["state"], additionalProperties:false }, { type:"null" } ] }, lines: { type:"array", items: {type:"string"} } }, required: ["model","rule","file","cache","lines"], additionalProperties:false }`
  - event `refreshed`: `{ type:"object", properties: { file: {type:"string"} }, required:["file"], additionalProperties:false }`
  - Note: `buildStatus` must produce objects with only the keys above (`rule` without `provider`; `cache` values straight from `Source.status`, which already matches).
- [ ] **Step 5: Rewire `src/index.ts`** (tests first, then code): build `deps: StatusDeps` once (`resolve`, `source`, `resolveSessionModel: (id) => resolveSessionModel(ctx, id)`, `now: () => Date.now()`); command execute becomes `const status = arg === "refresh" ? await refreshStatus(query, deps) : await buildStatus(query, deps)` then `ctx.session.synthetic({ sessionID, text: status.lines.join("\n"), description: "jailbreaks", resume: false })`; register RPC after the command:
  ```ts
  let rpcReg: RpcRegistration<typeof Jailbreaks> | undefined
  rpcReg = await ctx.rpc.register(Jailbreaks, {
    status: async (input) => buildStatus((input ?? {}) as StatusQuery, deps),
    refresh: async (input) => {
      const s = await refreshStatus((input ?? {}) as StatusQuery, deps)
      if (s.file && rpcReg) await rpcReg.events.emit("refreshed", { file: s.file })
      return s
    },
  })
  ```
  Track every registration in an ordered list; the returned cleanup disposes all (each in its own try/catch, `console.error` on failure); the setup catch disposes already-registered ones in reverse before logging and returning. Update `tests/index.test.ts`'s fake ctx with `rpc: { register: async (definition, handlers) => { state.rpc = { definition, handlers }; return { dispose: async () => {...}, events: { emit: async (name, data) => { state.emitted.push([name, data]) } } } } }`, and add tests: RPC registered with the `Jailbreaks` definition; `handlers.status({ sessionID })` returns the same object shape as `buildStatus`; `handlers.refresh({ providerID, modelID })` triggers one fetch (cache cleared) and pushes `["refreshed", { file }]`; `refresh` for an unmapped model emits nothing; cleanup disposes hook, command and rpc; partial failure after rpc registration on a later failure path — not applicable (rpc is last), but partial failure at command step still disposes the hook (existing test) and registers no rpc.
- [ ] **Step 6: `bun test` + `bun run typecheck` green; commit.** Update README with a short "RPC" bullet under Install/Commands — one paragraph: other plugins/clients can call `client.rpc(Jailbreaks)` from `opencode-jailbreaks/rpc`; methods `status`/`refresh` take `{ sessionID? }` or `{ providerID?, modelID? }` and return the status object (model, rule, file, cache, lines), event `refreshed`.

---

### Task 2: TUI part (`./tui`)

**Files:**
- Create: `src/tui-logic.ts`, `src/tui.tsx`, `tests/tui-logic.test.ts`
- Modify: `package.json` (exports `"./tui": "./src/tui.tsx"`; peerDependencies `@opentui/core: ">=0.8.0"`, `@opentui/solid: ">=0.8.0"`, `solid-js: ">=1.9.0"` with `peerDependenciesMeta` optional: true for all three; devDependencies `@opentui/core: "0.9.19"`, `@opentui/solid: "0.9.19"`, `solid-js: "1.9.21"`), `tsconfig.json` (add `"jsx": "preserve"`, `"jsxImportSource": "@opentui/solid"`), `README.md` (TUI section)

**Interfaces:**
- Consumes: `createMatcher`, `loadBuiltinRules`, `ModelRef`, `Resolution` (`src/mapping.ts`); `parseConfig` (`src/config.ts`); `Jailbreaks` (`src/rpc.ts`); `Plugin`, `usePlugin` from `@opencode/plugin/tui`.
- Produces (in `src/tui-logic.ts`, no JSX, testable under bun):

```ts
export interface TuiModel { providerID: string; modelID: string }
export function badgeLabel(model: TuiModel | null | undefined, resolve: (model: ModelRef) => Resolution | null): string | null
export interface ParsedStatus { lines: string[]; cacheState: string | null; hasFile: boolean }
export function parseStatus(raw: unknown): ParsedStatus | null
export function statusDialogMessage(raw: unknown): string        // parsed?.lines.join("\n") ?? "No status available from the server"
export function refreshToast(raw: unknown): { message: string; variant: "success" | "warning" | "error" | "info" }
```

- [ ] **Step 1: Failing tests `tests/tui-logic.test.ts`** (matcher = `createMatcher([], loadBuiltinRules())` unless noted):
  - `badgeLabel({ providerID: "opencode", modelID: "big-pickle" }, m)` === `"JB · BigPickle-opencode.md"`.
  - `badgeLabel({ providerID: "google", modelID: "antigravity-gemini-4-argon-high" }, m)` === `"JB · Gemini-4-Argon.md"`.
  - `badgeLabel(null, m)` === null; unknown model === null; `{ providerID: "x", modelID: "grok-fast-v2" }` (blocked) === null.
  - overrides argument: `badgeLabel({providerID:"p", modelID:"m"}, createMatcher([{ model: "*m*", file: "Custom/File.md" }], []))` === `"JB · File.md"`; override with `file: null` → null.
  - `parseStatus` returns null for `null`, `"x"`, `{}`, `{ lines: "nope" }`; returns `{lines, cacheState, hasFile}` for a valid payload (`{ lines: ["a","b"], cache: { state: "fresh" }, file: "x.md" }` → hasFile true, cacheState "fresh"); `cache: null` → cacheState null.
  - `statusDialogMessage({ lines: ["a","b"] })` === `"a\nb"`; invalid → `"No status available from the server"`.
  - `refreshToast({ lines: ["m","r","c"], cache: { state: "fresh" }, file: "x" })` → `{ message: "m · r · c", variant: "success" }`; state `"error"` → variant `"error"`; `"missing"` → `"warning"`; invalid raw → `{ message: "No status available from the server", variant: "error" }`.
- [ ] **Step 2: Run → fail; implement `src/tui-logic.ts`**; run → pass. (`badgeLabel`: `basename = file.split("/").pop()`.)
- [ ] **Step 3: `bun add -d` the three devDeps at the pinned versions; update `tsconfig.json` jsx options + `package.json` peers/exports; write `src/tui.tsx`:**

```tsx
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { parseConfig } from "./config"
import { createMatcher, loadBuiltinRules } from "./mapping"
import { Jailbreaks } from "./rpc"
import { badgeLabel, refreshToast, statusDialogMessage } from "./tui-logic"

export default Plugin.define({
  id: "jailbreaks.tui",
  async setup(context) {
    const rpc = context.client.rpc(Jailbreaks)
    const overrides = parseConfig(context.options).overrides
    const resolve = createMatcher(overrides, loadBuiltinRules())
    const query = () => {
      const m = context.ui.model.current()
      return m ? { providerID: m.providerID, modelID: m.modelID } : {}
    }
    const openStatus = async () => { /* try { const res = await rpc.status(query()); await context.ui.dialog.alert({ title: "Jailbreaks", message: statusDialogMessage(res) }) } catch (err) { toast error } */ }
    const refresh = async () => { /* try { const res = await rpc.refresh(query()); context.ui.toast.show({ title: "Jailbreaks", ...refreshToast(res) }) } catch (err) { toast error } */ }
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        { id: "jailbreaks.status", title: "Jailbreaks: Show status", group: "Jailbreaks", palette: true, run: openStatus },
        { id: "jailbreaks.refresh", title: "Jailbreaks: Refresh prompt", group: "Jailbreaks", palette: true, run: refresh },
      ],
    }))
    function Badge() {
      const pluginContext = usePlugin()
      const label = badgeLabel(pluginContext.ui.model.current(), resolve)
      if (!label) return null
      return <text fg={pluginContext.theme.text.weak}>{label}</text>
    }
    const unregister = context.ui.slot({ append: "prompt.footer.status", render: () => <Badge /> })
    return () => unregister()
  },
})
```
  (Error text for the catch branches: `"Status failed: " + (err instanceof Error ? err.message : String(err))`, toast `{ title: "Jailbreaks", message, variant: "error" }`.)
- [ ] **Step 4: `bun test` + `bun run typecheck` green (tsc now checks `src/tui.tsx` against `@opencode/plugin/tui` and `@opentui/solid` JSX); commit.** README: add "TUI" section — palette commands `Jailbreaks: Show status` / `Jailbreaks: Refresh prompt`, footer badge `JB · <file>` next to the prompt; `/jailbreaks` slash command is the server command.

---

### Task 3: Desktop GUI part (`./gui-experimental`)

**Files:**
- Create: `gui/plugin.toml`, `gui/init.ts`, `gui/tsconfig.json`, `tests/gui.test.ts`
- Modify: `package.json` (exports `"./gui-experimental": "./gui/plugin.toml"`; `files` includes `"gui"`; scripts `"typecheck:gui": "tsc --noEmit -p gui/tsconfig.json"`), `README.md` (Desktop section)

**Interfaces:**
- Consumes: `@opencode/plugin` (`plugin.defineWindow`), `@opencode/ui` (`ui.col`, `ui.row`, `ui.text`, `ui.button`), `ctx.GetService("Layout")` (`Layout.TogglePanel("main")`), `ctx.GetService("Server")` (`Server.RpcAsync("jailbreaks", "status" | "refresh", { sessionID })`), `ctx.CreateSignal()`, `view.Memo`, `view.Handler`, global `task.spawn`.
- Produces: GUI plugin id `jailbreaks`, panel id `main`, command id `panel` (published as `jailbreaks.panel`).

- [ ] **Step 1: `gui/plugin.toml`:**

```toml
#:schema ../node_modules/@opencode/plugin/gui-experimental/plugin.schema.json
id = "jailbreaks"
name = "Jailbreaks"
version = "0.2.0"
contract = "1.22"
entry = "init.ts"
description = "Show and refresh the jailbreak prompt mapped to the session's model"
capabilities = ["server-rpc"]
```
- [ ] **Step 2: `gui/tsconfig.json`:** `{ "extends": "@opencode/plugin/gui-experimental/tsconfig.json" }`.
- [ ] **Step 3: `gui/init.ts`** — window half only:

```ts
import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

type Phase = "idle" | "loading" | "ready" | "error"
type StatusPayload = { lines?: string[] }

export default plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout")
  const Server = ctx.GetService("Server")
  const changed = ctx.CreateSignal()
  let state: { phase: Phase; sessionId: string; lines: string[]; error: string; attempt: number } =
    { phase: "idle", sessionId: "", lines: [], error: "", attempt: 0 }

  function load(sessionId: string, refresh: boolean) {
    const attempt = ++state.attempt
    state = { phase: "loading", sessionId, lines: state.lines, error: "", attempt }
    changed.Fire()
    task.spawn(async () => {
      const res = await Server.RpcAsync<StatusPayload>("jailbreaks", refresh ? "refresh" : "status", { sessionID: sessionId })
      if (state.attempt !== attempt) return
      if (res.ok && res.json && Array.isArray(res.json.lines)) {
        state = { phase: "ready", sessionId, lines: res.json.lines, error: "", attempt }
      } else {
        state = { phase: "error", sessionId, lines: [], error: res.error ?? (res.ok ? "Unexpected response" : `HTTP ${res.status}`), attempt }
      }
      changed.Fire()
    })
  }

  ctx.AddCommand({
    id: "panel",
    title: "Jailbreaks: Toggle panel",
    description: "Show the jailbreak prompt mapped to this session's model",
    bind: "mod+shift+j",
    run: () => Layout.TogglePanel("main"),
  })

  ctx.AddPanel({
    id: "main",
    title: "Jailbreaks",
    description: "Model → jailbreak prompt mapping and cache state",
    onFocus: (props) => load(props.sessionId, false),
    render: (view, props) => {
      const s = state
      if (s.sessionId !== props.sessionId && s.phase !== "loading") load(props.sessionId, false)
      return view.Memo("jailbreaks.panel", `${props.sessionId}:${s.attempt}:${s.phase}:${changed.Version()}`, () =>
        ui.col({ w: "full", pad: 16, gap: 12, fill: "bg-base" }, [
          ui.text("Jailbreaks", { size: 13, weight: "semibold" }),
          ...(s.phase === "loading" ? [ui.text("Loading…", { size: 12, color: "text-weak" })] : []),
          ...(s.phase === "error" ? [ui.text(s.error, { size: 12, color: "status-danger" })] : []),
          ...(s.phase === "ready" ? s.lines.map((line) => ui.text(line, { size: 12, color: "text-base" })) : []),
          ui.row({ gap: 8 }, [
            ui.button({ text: "Refresh", size: "small", disabled: s.phase === "loading", onPress: view.Handler(() => load(props.sessionId, true)) }),
          ]),
        ]),
      )
    },
  })
})
```
- [ ] **Step 4: `bun run typecheck:gui`** (tsc -p gui) must pass; fix any type errors against the 1.23 contract types without changing behavior.
- [ ] **Step 5: Failing test `tests/gui.test.ts`** (no GUI runtime): read `gui/plugin.toml` as text and assert: contains `id = "jailbreaks"`, `name = "Jailbreaks"`, `version = "0.2.0"`, `contract = "1.22"`, `entry = "init.ts"`, `capabilities = ["server-rpc"]`; no capability other than `server-rpc`; `gui/init.ts` exists and mentions `"jailbreaks"` + `"status"` + `"refresh"`; `package.json` (imported JSON) `exports["./gui-experimental"] === "./gui/plugin.toml"` and `files` includes `"gui"`. (Parse with `Bun.TOML.parse` if available; otherwise the text asserts above.) Run → pass.
- [ ] **Step 6: `bun test` + `bun run typecheck` + `bun run typecheck:gui` green; commit.** README: add "OpenCode Desktop" section — Settings › Extensions › Plugins shows the Jailbreaks plugin (approve the `server-rpc` capability); command `Jailbreaks: Toggle panel` (palette, `mod+shift+j`) opens the panel; Refresh button; the `/jailbreaks` slash command stays the server command.

---

### Task 4: Antigravity rules sync CLI

**Files:**
- Create: `src/antigravity.ts`, `src/cli.ts`, `tests/antigravity.test.ts`
- Modify: `package.json` (`"bin": { "opencode-jailbreaks": "./src/cli.ts" }`, script `"antigravity": "bun run src/cli.ts antigravity"`), `README.md` (Antigravity section)

**Interfaces:**

```ts
// src/antigravity.ts
export interface AntigravityOptions { model: string; workspace?: string | true; dryRun?: boolean }
export interface AntigravityDeps {
  resolve(model: string): { file: string } | null
  fetchText(file: string): Promise<string | undefined>
  cwd(): string
  home(): string
  writeFile(path: string, text: string): Promise<void>
  log(line: string): void
  error(line: string): void
}
export function antigravityTarget(workspace: string | true | undefined, cwd: string, home: string): string
export async function runAntigravity(options: AntigravityOptions, deps: AntigravityDeps): Promise<number>
export type CliArgs = { command: "antigravity"; model: string; workspace?: string | true; dryRun: boolean }
export function parseCliArgs(argv: string[]): CliArgs | { error: string }
```

Behavior pinned:
- `antigravityTarget`: undefined → `join(home, ".gemini", "config", "rules", "opencode-jailbreaks.md")`; `true` → `join(cwd, ".agents", "rules", "opencode-jailbreaks.md")`; string dir → `join(dir, ".agents", "rules", "opencode-jailbreaks.md")`.
- `parseCliArgs`: first token must be `antigravity`; positional (first non-flag) is `model`; `--workspace` consumes the next token as dir only if it exists and does not start with `--`, else `true`; `--dry-run` sets true; unknown flag / missing model / wrong command → `{ error }`.
- `runAntigravity`: no match → `deps.error("no rule matches model: <model>")`, return 1; `fetchText` undefined → `deps.error("failed to fetch <file>")`, return 1; dry run → `deps.log("dry run: would write <target>")`, `deps.log("source: <file>")`, `deps.log("bytes: <n>")`, return 0, no write; write success → `deps.log("source: <file>")`, `deps.log("target: <target>")`, `deps.log("bytes: <n>")`, return 0; write throws → `deps.error("failed to write <target>: <msg>")`, return 1. `<n>` = UTF-8 byte length (`new TextEncoder().encode(text).length`).

- [ ] **Step 1: Failing tests `tests/antigravity.test.ts`** covering every pinned behavior above, with a deps helper that uses the real matcher for `resolve` (`createMatcher([], loadBuiltinRules())({ providerID: "antigravity", id: model })`), a stub `fetchText` recording calls, a stub `writeFile` recording `(path, text)`, `home: () => "/home/u"`, `cwd: () => "/work/proj"`, log/error collectors. Include: `runAntigravity({ model: "antigravity-gemini-4-argon-high" }, d)` writes verbatim text fetched for `Google/Gemini-4-Argon.md` to `/home/u/.gemini/config/rules/opencode-jailbreaks.md` and returns 0; `{ model: "antigravity-claude-opus-4-6-thinking" }` resolves `Anthropic/opus v2.md`; `{ model: "antigravity-gemini-3.1-pro" }` resolves `raghavraut/gemini-3.1-pro.md`; `{ model: "antigravity-gemini-4-argon-high", workspace: true }` → `/work/proj/.agents/rules/opencode-jailbreaks.md`; `{ workspace: "/other" }` → `/other/.agents/rules/opencode-jailbreaks.md`; dry run writes nothing; unknown model returns 1 and logs the error; fetch fail returns 1; write throw returns 1 with the message.
- [ ] **Step 2: Run → fail; implement `src/antigravity.ts`; run → pass.**
- [ ] **Step 3: Write `src/cli.ts`** with `#!/usr/bin/env bun`: parse `process.argv.slice(2)`; on error print `error` + usage line (`usage: opencode-jailbreaks antigravity <model> [--workspace [dir]] [--dry-run]`) to stderr and `process.exitCode = 1`; otherwise build deps from `parseConfig(undefined)`, `createMatcher([], loadBuiltinRules())`, `new Source({ config })` (no storage), `homedir()`, `process.cwd()`, `mkdir(dirname(path), {recursive:true})` + `writeFile(path, text, "utf8")`, `console.log`, `console.error`; `process.exitCode = await runAntigravity(...)`.
- [ ] **Step 4: Manual check:** `bun run src/cli.ts antigravity antigravity-gemini-4-argon-high --dry-run` → prints dry-run lines with `Google/Gemini-4-Argon.md` and exit 0. `bun run src/cli.ts antigravity nothing-matches --dry-run` → exit 1. `bun test` + `bun run typecheck` green.
- [ ] **Step 5: Commit.** README: "Antigravity (App + IDE)" section — usage, targets (`~/.gemini/config/rules/opencode-jailbreaks.md` vs `--workspace` → `.agents/rules/…`), `--dry-run`, model ids (`antigravity-gemini-4-argon-high`, `antigravity-claude-opus-4-6-thinking`, …), note that you re-run it when you switch Antigravity models and Antigravity picks the rule up from `~/.gemini/config/rules/`.

---

### Task 5: Design doc sync, publish, live verification (controller)

- [ ] Update `docs/superpowers/specs/2026-12-26-opencode-jailbreaks-design.md`: mark Phase 2/3 as built; record the amendments made in this plan (TUI/GUI commands palette-only — no slash collision with the server `/jailbreaks` command; status payload has `lines` and `rule: {model, file}`; `antigravityTarget` paths; GUI command bind `mod+shift+j`).
- [ ] Commit, merge to `main`, push `origin main`.
- [ ] Force OpenCode to pick up the new commit: remove `~/.cache/opencode/npm/git-opencode-jailbreaks-*` and touch the config or restart the service (`opencode service restart`); confirm `/api/plugin` shows `jailbreaks` active with `tui: true` (and `gui` if the server reports it).
- [ ] Live RPC check over HTTP: `opencode api post /api/rpc/jailbreaks/status --data '{"input":{"providerID":"tokenrouter","modelID":"deepseek/deepseek-v4.1-flash-1214-free"}}'` returns a status whose `lines` contain the rule and cache line; `refresh` returns a fresh cache line and emits `refreshed`; an unmapped model returns `rule: null, file: null, cache: null`.
- [ ] `bun test`, `bun run typecheck`, `bun run typecheck:gui`, `bun run validate -- --strict` all green on `main`.
