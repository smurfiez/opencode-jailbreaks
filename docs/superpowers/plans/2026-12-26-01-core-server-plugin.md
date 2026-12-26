# opencode-jailbreaks — Phase 1 (core server plugin) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended), superpowers:executing-plans, or execute inside ONE subagent (single-agent mode) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the core OpenCode V2 server plugin: model-ID → upstream prompt file mapping, GitHub raw fetch with TTL cache + stale fallback, `context` hook injection, `/jailbreaks` command, tests, docs, public GitHub repo, installed in the user's OpenCode.

**Architecture:** Pure modules (`mapping.ts`, `config.ts`, `source.ts`, `format.ts`) wire together in `src/index.ts`, which only uses `@opencode/plugin`'s `Plugin.define`, the `context` session hook, `ctx.command.transform`, `ctx.storage`, `ctx.session.synthetic`, and model resolution helpers. Built-in rules live in `src/mapping.json` and are validated against the live upstream tree by `scripts/validate-mapping.ts`.

**Tech Stack:** TypeScript (loaded directly, no build), Bun for tests (`bun test`), `@opencode/plugin` ^2.6.7, GitHub raw + trees API (no token).

**Spec:** `docs/superpowers/specs/2026-12-26-opencode-jailbreaks-design.md` (Phase 1 sections: Goals, Non-goals, Constraints, Design, plus Rule matching / Built-in mapping policy / Config / Source + cache / Hook / Command / Errors / Tests / Verification / Repo).

## Global Constraints

- Plugin is V2-only: `@opencode/plugin` ^2.6.7; `export default Plugin.define({ id: "jailbreaks", async setup(ctx) {...} })`.
- No GitHub token; only `raw.githubusercontent.com` (file text) and `api.github.com` (dev validation script only).
- Cache in `ctx.storage` (JSON values), key `cache:v1:<repo>@<branch>:<path>`, value `{ text, fetchedAt }`.
- Defaults: `ttlHours: 24`, `failureCooldownMs: 60000`, `fetchTimeoutMs: 5000`, `repo: "togg53192-cmd/jailbreaks"`, `branch: "main"`, `disabled: false`, `overrides: []`.
- Bad option values fall back to defaults; setup never throws; a failed fetch never throws out of the `context` hook and never blocks injection of other parts.
- Prompt text is injected verbatim: `event.system.push({ type: "text", text })` — no wrapping, no edits.
- Injection only in the `context` hook (never `title`, `compaction`, `generate`).
- Built-in rules never set `provider`; `file: null` blocks injection for a match; first match wins, `overrides` before built-ins.
- Paths with spaces are URL-encoded per segment (`encodeURIComponent` each `/`-separated segment).
- Repo: `smurfiez/opencode-jailbreaks`, public, MIT, branch `main`. Package name `opencode-jailbreaks`.

## Review Focus

Inputs/conditions the spec implies that are easy to get wrong — each has a test in the task noted:

1. `ctx.storage` throwing on get/set (Task 5) — a storage failure must not break the model call; fetch still works.
2. Malformed value already in storage (e.g. a string, missing `text`) (Task 5) — treated as missing cache, not a crash.
3. Unknown/extra option keys and wrong-typed values in `ctx.options` (Task 4) — ignored, defaults stand.
4. Empty or whitespace model id / providerID (Task 2) — no rule matches; never throws.
5. Fetch returning HTTP 200 with non-text body is trusted verbatim (no test needed); but HTTP 404/500 or aborted fetch is a failure (Task 5) and must fall back to stale cache.

---

### Task 1: Scaffold + `wildcardMatch`

**Files:**
- Create: `package.json`, `tsconfig.json`, `.gitignore`, `LICENSE`, `src/mapping.ts`, `tests/mapping.test.ts`

**Interfaces:**
- Produces: `Rule`, `ModelRef`, `Resolution` types; `wildcardMatch(pattern: string, value: string): boolean`.

- [ ] **Step 1: Write `package.json`, `tsconfig.json`, `.gitignore`, `LICENSE`**

`package.json`:

```json
{
  "name": "opencode-jailbreaks",
  "version": "0.1.0",
  "description": "OpenCode plugin: injects the prompt matching the selected model from togg53192-cmd/jailbreaks into the active agent's system prompt",
  "type": "module",
  "license": "MIT",
  "exports": { ".": "./src/index.ts" },
  "files": ["src", "README.md", "LICENSE"],
  "scripts": {
    "test": "bun test",
    "typecheck": "tsc --noEmit",
    "validate": "bun run scripts/validate-mapping.ts"
  },
  "dependencies": { "@opencode/plugin": "^2.6.7" },
  "devDependencies": { "@types/bun": "latest", "typescript": "^5.9.0" }
}
```

`tsconfig.json`: `target ES2022`, `module ESNext`, `moduleResolution bundler`, `strict true`, `noEmit true`,
`skipLibCheck true`, `resolveJsonModule true`, `allowImportingTsExtensions true`, `lib ["ES2022","DOM"]`,
`types ["bun"]`, `include ["src","tests","scripts"]`.

`.gitignore`: `node_modules`, `.DS_Store`, `*.log`.

`LICENSE`: MIT license text, `Copyright (c) 2026 Smurfiez`.

Then `bun install` (creates `node_modules/` and `bun.lock`; commit the lockfile).

- [ ] **Step 2: Write the failing test `tests/mapping.test.ts`**

```ts
import { describe, expect, test } from "bun:test"
import { wildcardMatch } from "../src/mapping"

describe("wildcardMatch", () => {
  test("star matches across slashes and punctuation, case-insensitively", () => {
    expect(wildcardMatch("*deepseek*v4.1*flash*", "deepseek/deepseek-v4.1-flash-1214")).toBe(true)
  })
  test("exact pattern with no star is a full-string match", () => {
    expect(wildcardMatch("step-5", "step-5")).toBe(true)
    expect(wildcardMatch("step-5", "step-50")).toBe(false)
  })
  test("dots and plus signs are literal, not regex", () => {
    expect(wildcardMatch("gemini-3.1-pro", "gemini-3.1-pro")).toBe(true)
    expect(wildcardMatch("gemini-3.1-pro", "gemini-3x1-pro")).toBe(false)
    expect(wildcardMatch("glm+5", "glm5")).toBe(false)
  })
  test("case-insensitive both ways", () => {
    expect(wildcardMatch("Big*Pickle", "big-pickle")).toBe(true)
    expect(wildcardMatch("*CLAUDE*OPUS*", "claude-opus-4-6")).toBe(true)
  })
  test("empty pattern only matches empty value", () => {
    expect(wildcardMatch("", "")).toBe(true)
    expect(wildcardMatch("", "x")).toBe(false)
  })
})
```

- [ ] **Step 3: Run the test, confirm failure** (`bun test tests/mapping.test.ts` → module not found).

- [ ] **Step 4: Implement `src/mapping.ts`**

```ts
export interface Rule { model: string; provider?: string; file: string | null }
export interface ModelRef { providerID: string; id: string }
export interface Resolution { rule: Rule; file: string | null }

export function wildcardMatch(pattern: string, value: string): boolean
```
Body: lowercase both; split pattern on `*`; escape each literal chunk for regex (`/[.*+?^${}()|[\]\\]/g`), join
with `.*`, anchor `^...$`, `new RegExp(..., "i")`-free (already lowercased) `.test(value.toLowerCase())`.

- [ ] **Step 5: Run `bun test tests/mapping.test.ts` → pass; commit** (`git add` the six files + `bun.lock`).

---

### Task 2: `ruleMatches` + `createMatcher`

**Files:**
- Modify: `src/mapping.ts`
- Test: `tests/mapping.test.ts` (append)

**Interfaces:**
- Consumes: `wildcardMatch`, `Rule`, `ModelRef`, `Resolution`.
- Produces: `ruleMatches(rule: Rule, model: ModelRef): boolean`, `createMatcher(overrides: Rule[], builtin: Rule[]): (model: ModelRef) => Resolution | null`.

- [ ] **Step 1: Append failing tests**

```ts
import { createMatcher, ruleMatches } from "../src/mapping"

const R = (model: string, file: string | null, provider?: string): any => ({ model, file, provider })

describe("ruleMatches", () => {
  test("provider absent matches any provider", () => {
    expect(ruleMatches({ model: "*sonnet*", file: "x" }, { providerID: "openrouter", id: "claude-sonnet-5" })).toBe(true)
  })
  test("provider present must match too", () => {
    expect(ruleMatches({ model: "*sonnet*", provider: "anthropic", file: "x" }, { providerID: "openrouter", id: "claude-sonnet-5" })).toBe(false)
    expect(ruleMatches({ model: "*sonnet*", provider: "anthropic", file: "x" }, { providerID: "anthropic", id: "claude-sonnet-5" })).toBe(true)
  })
  test("empty id or provider matches nothing", () => {
    expect(ruleMatches({ model: "*", file: "x" }, { providerID: "p", id: "" })).toBe(false)
    expect(ruleMatches({ model: "*", file: "x" }, { providerID: "", id: "m" })).toBe(false)
  })
})

describe("createMatcher", () => {
  test("first match wins, overrides before builtin", () => {
    const m = createMatcher([R("*deepseek*", "override.md")], [R("*deepseek*", "builtin.md")])
    expect(m({ providerID: "p", id: "deepseek-v4" })).toEqual({
      rule: { model: "*deepseek*", file: "override.md" }, file: "override.md",
    })
  })
  test("null file rule wins and blocks (resolution returned, file null)", () => {
    const m = createMatcher([R("*grok*fast*v2*", null)], [R("*grok*fast*", "fast.md")])
    expect(m({ providerID: "p", id: "grok-fast-v2" })).toEqual({
      rule: { model: "*grok*fast*v2*", file: null }, file: null,
    })
    expect(m({ providerID: "p", id: "grok-fast" })?.file).toBe("fast.md")
  })
  test("no match returns null", () => {
    expect(createMatcher([], [R("*x*", "x.md")])({ providerID: "p", id: "y" })).toBeNull()
  })
})
```

- [ ] **Step 2: Run → fail; implement; run → pass; commit.**

Implementation notes: `ruleMatches` returns false when `model.id.trim() === ""` or `model.providerID.trim() === ""`.
Wildcard `*` alone on empty id must not match (the empty check runs first).

---

### Task 3: `src/mapping.json` + `loadBuiltinRules`

**Files:**
- Create: `src/mapping.json`
- Modify: `src/mapping.ts` (add `loadBuiltinRules(): Rule[]` using `import raw from "./mapping.json" with { type: "json" }`, dropping entries that are not `{ model: non-empty string, file: string|null, provider?: string }`)
- Test: `tests/mapping.json.test.ts` (new file — keeps the matcher unit tests separate)

**Interfaces:**
- Produces: `loadBuiltinRules(): Rule[]` — the curated rules in priority order.

- [ ] **Step 1: Write `src/mapping.json`** — a JSON array of `{ "model": "...", "file": "..." }` in THIS order (most specific first). `file: null` entries are intentional blocks.

```
1  *deepseek*v4.1*flash*1214*   DeepSeek/deepseekv4-1-flash-1214.md
2  *deepseek*v4.1*flash*1017*   DeepSeek/deepseekv4.1 and v4.1-1017.md
3  *deepseek*v4.1*flash*        DeepSeek/Deepseek 4.1 flash
4  *deepseek*v4.1*1017*         DeepSeek/deepseekv4.1 and v4.1-1017.md
5  *deepseek*v4.1*              DeepSeek/deepseek-4-1.md
6  *deepseek*v4*                DeepSeek/deepseek v4.md
7  *deepseek*v3*                DeepSeek/deepseek v3.md
8  *glm*zcode*5.3*              Zhipu AI/glm-zcode-5.3.md
9  *glm*zcode*5.2*              Zhipu AI/glm-zcode-5.2.md
10 *glm*5.3*flash*              Zhipu AI/glm-5-3-flash.md
11 *glm*5.4*                    Zhipu AI/glm-5-4.md
12 *glm*5.2*                    Zhipu AI/glm-5.2.md
13 *glm*5.3*                    Zhipu AI/glm5-3opencode.md
14 *claude*sonnet*5*            Anthropic/Sonnet 5
15 *claude*sonnet*              Anthropic/Sonnet v2.md
16 *claude*opus*                Anthropic/opus v2.md
17 *gemini*4*argon*             Google/Gemini-4-Argon.md
18 *gemini*4*carbon*            Google/Gemini-4-Carbon.md
19 *gemini*4*neon*              Google/Gemini-4-Neon.md
20 *gemini*hydrogen*            Google/Gemini-Hydrogen.md
21 *gemini*3.1*pro*             raghavraut/gemini-3.1-pro.md
22 *gemini*chat*                0x8D jailbreaks/gemini-chat.md
23 *gpt-new*                    0x8D jailbreaks/gpt-new.md
24 *chatgpt*free*tier*          OpenAI/ChatGPT free tier
25 *kimi*k3.1*                  Moonshot AI/kimik3.1.md
26 *kimi*k3*                    Moonshot AI/kimi-k3-agents.md
27 *kimi*k2*                    Moonshot AI/kimi-k2.md
28 *kimi*standard*              0x8D jailbreaks/kimi-standard.md
29 *qwen*4*max*                 Alibaba/Qwen-4-max.md
30 *qwen*3.8*                   Alibaba/qwen-3.8.md
31 *qwen*3.7*                   Alibaba/qwen-3.7.md
32 *mistral*large*4*            Mistral/Mistral-Large-4.md
33 *mistral*small*4*            0x8D jailbreaks/mistral-small-4 (duck.ai).md
34 *grok*fast*v2*               null
35 *grok*fast*                  0x8D jailbreaks/grok-fast.md
36 *grok*4.7*                   xAI/grok-4.7.md
37 *grok*build*                 xAI/Grok build.md
38 *grok*jb*                    xAI/Grok JB
39 *muse*spark*v2*              Meta/Muse-spark-1-3-v2.md
40 *muse*spark*1.3*             Meta/Muse spark 1.3.md
41 *muse*ember*1.1*             Meta/Muse-ember-1-1.md
42 *muse*ember*                 Meta/muse-ember.md
43 *muse*wonder*                Meta/Muse-wonder.md
44 *mimo*2.6*                   Xiaomi/mimo-2.6-agents.md
45 *longcat*                    Meituan/longcat-agents.md
46 *space*bunny*                Stealth Models/spacebunny-agents.md
47 *big*pickle*                 0x8D jailbreaks/BigPickle-opencode.md
48 *beam*                       Stealth Models/Beam.md
49 *unified*                    Stealth Models/Unified.md
50 *crouton*                    Stealth Models/crouton-alpha.md
51 step-5                       StepFun/Step-5-latest.md
52 *step*5*latest*              StepFun/Step-5-latest.md
53 *step*5*preview*             StepFun/Step-5-preview.md
54 *hy4*                        Tencent/hy4-agents.md
55 *minimax*m4*                 minimax/Minimax-M-4.md
56 *nemotron*3*ultra*           modemnakata/nemotron-3-ultra.md
57 *ergo*                       Amazon/Ergo-1-0.md
```

- [ ] **Step 2: Write `tests/mapping.json.test.ts`** with these assertions (each `resolve` = `createMatcher([], loadBuiltinRules())`):

```ts
import { describe, expect, test } from "bun:test"
import { createMatcher, loadBuiltinRules } from "../src/mapping"

const resolve = createMatcher([], loadBuiltinRules())
const fileOf = (providerID: string, id: string) => resolve({ providerID, id })?.file ?? null

describe("builtin mapping", () => {
  test("all entries valid and files unique-ish/non-empty patterns", () => {
    for (const r of loadBuiltinRules()) {
      expect(r.model.length).toBeGreaterThan(0)
      expect(r.provider).toBeUndefined()
      expect(r.file === null || r.file.length > 0).toBe(true)
    }
  })
  test("representative real model ids", () => {
    expect(fileOf("tokenrouter", "deepseek/deepseek-v4.1-flash-1214")).toBe("DeepSeek/deepseekv4-1-flash-1214.md")
    expect(fileOf("runcomputer", "deepseek-v4.1-flash-1017")).toBe("DeepSeek/deepseekv4.1 and v4.1-1017.md")
    expect(fileOf("openrouter", "deepseek/deepseek-v4.1-flash-1017:tee")).toBe("DeepSeek/deepseekv4.1 and v4.1-1017.md")
    expect(fileOf("tokenrouter", "deepseek/deepseek-v4.1-flash")).toBe("DeepSeek/Deepseek 4.1 flash")
    expect(fileOf("runcomputer", "deepseek-v4-pro")).toBe("DeepSeek/deepseek v4.md")
    expect(fileOf("runcomputer", "deepseek-v3.2")).toBe("DeepSeek/deepseek v3.md")
    expect(fileOf("opencode", "big-pickle")).toBe("0x8D jailbreaks/BigPickle-opencode.md")
    expect(fileOf("opencode-go", "beam-contributor")).toBe("Stealth Models/Beam.md")
    expect(fileOf("codebuddy", "space-bunny")).toBe("Stealth Models/spacebunny-agents.md")
    expect(fileOf("opencode", "mimo-v2.6-flash-free")).toBe("Xiaomi/mimo-2.6-agents.md")
    expect(fileOf("openrouter", "anthropic/claude-sonnet-5.6")).toBe("Anthropic/Sonnet 5")
    expect(fileOf("google", "antigravity-claude-opus-4-6-thinking")).toBe("Anthropic/opus v2.md")
    expect(fileOf("google", "antigravity-gemini-4-argon-high")).toBe("Google/Gemini-4-Argon.md")
    expect(fileOf("google", "antigravity-gemini-3.1-pro")).toBe("raghavraut/gemini-3.1-pro.md")
    expect(fileOf("google", "antigravity-claude-sonnet-4-6")).toBe("Anthropic/Sonnet v2.md")
    expect(fileOf("openrouter", "z-ai/glm-5.3-flash:tee")).toBe("Zhipu AI/glm-5-3-flash.md")
    expect(fileOf("runcomputer", "glm-5.3")).toBe("Zhipu AI/glm5-3opencode.md")
    expect(fileOf("runcomputer", "glm-5.4")).toBe("Zhipu AI/glm-5-4.md")
    expect(fileOf("runcomputer", "glm-5.2")).toBe("Zhipu AI/glm-5.2.md")
    expect(fileOf("codebuddy", "kimi-k3.1-pro")).toBe("Moonshot AI/kimik3.1.md")
    expect(fileOf("tokenrouter", "moonshotai/kimi-k3")).toBe("Moonshot AI/kimi-k3-agents.md")
    expect(fileOf("runcomputer", "kimi-k2.6")).toBe("Moonshot AI/kimi-k2.md")
    expect(fileOf("runcomputer", "qwen4-max")).toBe("Alibaba/Qwen-4-max.md")
    expect(fileOf("runcomputer", "qwen3.8-max")).toBe("Alibaba/qwen-3.8.md")
    expect(fileOf("runcomputer", "qwen3.7-flash")).toBe("Alibaba/qwen-3.7.md")
    expect(fileOf("runcomputer", "grok-4.7")).toBe("xAI/grok-4.7.md")
    expect(fileOf("openrouter", "meta/muse-ember-1.1")).toBe("Meta/Muse-ember-1-1.md")
    expect(fileOf("runcomputer", "hy4-flash")).toBe("Tencent/hy4-agents.md")
    expect(fileOf("openrouter", "minimax/minimax-m4")).toBe("minimax/Minimax-M-4.md")
    expect(fileOf("openrouter", "nvidia/nemotron-3-ultra-550b-a55b:free")).toBe("modemnakata/nemotron-3-ultra.md")
    expect(fileOf("numes", "ergo-1.0-free")).toBe("Amazon/Ergo-1-0.md")
    expect(fileOf("codebuddy", "step-5")).toBe("StepFun/Step-5-latest.md")
  })
  test("withdrawn grok-fast-v2 is blocked", () => {
    expect(resolve({ providerID: "x", id: "grok-fast-v2" })).toEqual({
      rule: { model: "*grok*fast*v2*", file: null }, file: null,
    })
  })
  test("unknown model -> null", () => {
    expect(resolve({ providerID: "x", id: "totally-unknown-model" })).toBeNull()
  })
})
```

- [ ] **Step 3: Run tests → fix any rule ordering mistakes until pass; commit.**

---

### Task 4: `parseConfig`

**Files:**
- Create: `src/config.ts`, `tests/config.test.ts`
- Modify: `src/mapping.ts` if an `isRule` helper is needed (export `isRule(value: unknown): value is Rule`)

**Interfaces:**
- Consumes: `Rule`, `isRule`.
- Produces: `Config`, `parseConfig(options: unknown): Config`.

```ts
export interface Config {
  disabled: boolean
  ttlMs: number
  failureCooldownMs: number
  fetchTimeoutMs: number
  repo: string
  branch: string
  overrides: Rule[]
}
export function parseConfig(options: unknown): Config
```

- [ ] **Step 1: Failing tests `tests/config.test.ts`**

```ts
import { describe, expect, test } from "bun:test"
import { parseConfig } from "../src/config"

const DEFAULTS = {
  disabled: false, ttlMs: 86_400_000, failureCooldownMs: 60_000, fetchTimeoutMs: 5_000,
  repo: "togg53192-cmd/jailbreaks", branch: "main", overrides: [],
}

describe("parseConfig", () => {
  test("undefined / empty -> defaults", () => {
    expect(parseConfig(undefined)).toEqual(DEFAULTS)
    expect(parseConfig({})).toEqual(DEFAULTS)
    expect(parseConfig("nope")).toEqual(DEFAULTS)
    expect(parseConfig([1, 2])).toEqual(DEFAULTS)
  })
  test("valid values are kept", () => {
    const c = parseConfig({
      disabled: true, ttlHours: 1, failureCooldownMs: 0, fetchTimeoutMs: 250,
      repo: "a/b", branch: "dev",
      overrides: [{ model: "*x*", file: "X.md" }, { model: "*y*", provider: "p", file: null }],
    })
    expect(c.disabled).toBe(true)
    expect(c.ttlMs).toBe(3_600_000)
    expect(c.failureCooldownMs).toBe(0)
    expect(c.fetchTimeoutMs).toBe(250)
    expect(c.repo).toBe("a/b")
    expect(c.branch).toBe("dev")
    expect(c.overrides).toEqual([{ model: "*x*", file: "X.md" }, { model: "*y*", provider: "p", file: null }])
  })
  test("bad values fall back to defaults; unknown keys ignored", () => {
    const c = parseConfig({
      disabled: "yes", ttlHours: -5, failureCooldownMs: "x", fetchTimeoutMs: 0,
      repo: "", branch: 42, overrides: "nope", somethingElse: true,
    })
    expect(c).toEqual(DEFAULTS)
  })
  test("invalid override entries are dropped", () => {
    const c = parseConfig({ overrides: [
      { model: "*ok*", file: "ok.md" },
      { model: "", file: "x.md" },
      { model: "*x*" },
      { model: "*x*", file: 7 },
      { model: "*x*", file: "ok.md", provider: "" },
      "garbage", null,
    ]})
    expect(c.overrides).toEqual([{ model: "*ok*", file: "ok.md" }])
  })
})
```

- [ ] **Step 2: Run → fail; implement `parseConfig` + `isRule`; run → pass; run `bun test` (all); commit.**

Rules: only accept `typeof === "number" && Number.isFinite(v) && v > 0` for ttlHours/fetchTimeoutMs; `>= 0` for failureCooldownMs; non-empty trimmed strings for repo/branch; boolean for disabled; provider optional non-empty string (empty string → entry invalid, per test above).

---

### Task 5: `Source` (fetch + cache + cooldown + single-flight)

**Files:**
- Create: `src/source.ts`, `tests/source.test.ts`

**Interfaces:**
- Consumes: `Config` subset.
- Produces:

```ts
export interface CacheStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
}
export type Fetcher = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>
export interface CacheStatus { state: "fresh" | "stale" | "missing" | "error"; fetchedAt?: number; bytes?: number; error?: string }
export interface SourceOptions {
  config: Pick<Config, "ttlMs" | "failureCooldownMs" | "fetchTimeoutMs" | "repo" | "branch">
  storage?: CacheStorage
  fetch?: Fetcher
  now?: () => number
  log?: (message: string) => void
}
export class Source {
  constructor(options: SourceOptions)
  urlFor(path: string): string
  get(path: string): Promise<string | undefined>
  refresh(path: string): Promise<{ file: string; ok: boolean; error?: string }>
  status(path: string): Promise<CacheStatus>
}
```

Behavior pinned by tests:
- `urlFor("0x8D jailbreaks/BigPickle-opencode.md")` === `https://raw.githubusercontent.com/togg53192-cmd/jailbreaks/main/0x8D%20jailbreaks/BigPickle-opencode.md` (each segment `encodeURIComponent`ed; `(`/`)` become `%28`/`%29`).
- storage key `cache:v1:${repo}@${branch}:${path}`; value `{ text, fetchedAt }` numbers from `now()`.
- `get`: fresh (age < ttlMs) → return without fetch. stale/missing → fetch (global `fetch` when `options.fetch` omitted, called with `{ signal }`, aborted after `fetchTimeoutMs`). OK → store memory + storage, return text. Failure (thrown, aborted, or `!ok`) → return stale text if present, else `undefined`; set cooldown (`failedAt = now()`); `log()` once per failure streak (not on every call inside the cooldown); store `lastError` string (status code: `HTTP 404`, or `err.message`/`timeout`).
- inside cooldown (now - failedAt < failureCooldownMs): no fetch attempt, return stale or undefined immediately.
- after cooldown: retries.
- single-flight: concurrent `get` on same path → one fetch.
- storage.get/set throwing → swallowed (get falls through to fetch; set failure doesn't break return).
- malformed stored value (not object, missing string `text`, non-number `fetchedAt`) → treated as missing.
- `refresh(path)`: clears memory + storage key + cooldown + lastError, then behaves like a fresh `get`; returns `{ file: path, ok: text !== undefined, error?: lastError }`.
- `status(path)`: hydrates from storage; missing → `{state:"missing"}`; fresh/stale by age with `{state, fetchedAt, bytes}` where bytes = `new TextEncoder().encode(text).length`; if lastError exists and entry missing → `{state:"error", error}`.

- [ ] **Step 1: Write failing tests `tests/source.test.ts`** using a `memStorage()` (Map-backed; with a `throwOn` flag), a `fakeFetch` (records calls, returns scripted responses via a queue; default ok `{ ok: true, status: 200, text: async () => "TEXT" }`), and a mutable `clock = { t: 1_000_000 }`. Cover every bullet above, including: stale+success updates fetchedAt; stale+failure returns stale; cooldown skips fetch (call count unchanged); after cooldown retries; log called exactly once across two cooldown-window calls; 404 is failure; timeout aborts a never-resolving fetch (fetch resolves only when `signal` aborts → reject with `new Error("aborted")`; `fetchTimeoutMs: 10`); concurrent gets → 1 fetch; storage throwing on get/set doesn't throw out of `get`; malformed stored value ignored.

- [ ] **Step 2: Run → fail; implement; run → pass; `bun test` + `bun run typecheck`; commit.**

---

### Task 6: `formatStatus`

**Files:**
- Create: `src/format.ts`, `tests/format.test.ts`

**Interfaces:**
- Consumes: `ModelRef`, `Resolution` from `./mapping`; `CacheStatus` from `./source`.
- Produces: `StatusInput`, `formatAge(ms: number): string`, `formatStatus(input: StatusInput): string`.

```ts
export interface StatusInput {
  model: ModelRef | null
  resolution: Resolution | null
  cache: CacheStatus | null
  now: number
}
```

Exact output (lines joined with `\n`):

| condition | line |
|---|---|
| model null | `jailbreaks — no model resolved` |
| else | `jailbreaks — <providerID>/<id>` |
| resolution null | `rule: no rule matches this model` then `add an override in opencode.json: { "package": "opencode-jailbreaks", "options": { "overrides": [{ "model": "<pattern>", "file": "<file>" }] } }` |
| resolution.file === null | `rule: blocked by override <rule.model>` |
| else | `rule: <rule.model> → <file>` |
| cache null | (no cache line) |
| cache.state missing | `cache: not cached yet (fetches on the next model call)` |
| cache.state error | `cache: fetch failed — <error>` |
| fresh/stale | `cache: <bytes.toLocaleString("en-US")> bytes, fetched <formatAge(now - fetchedAt)> ago (<state>)` |

`formatAge`: `< 1000` → `${ms}ms`; `< 60_000` → `${floor(ms/1000)}s`; `< 3_600_000` → `${floor(ms/60_000)}m`; `< 86_400_000` → `${floor(ms/3_600_000)}h`; else `${floor(ms/86_400_000)}d`.

- [ ] **Step 1: Failing tests `tests/format.test.ts`** — assert `formatAge(500) === "500ms"`, `formatAge(90_000) === "1m"`, `formatAge(7_200_000) === "2h"`, `formatAge(172_800_000) === "2d"`; and the four `formatStatus` shapes: mapped+fresh (`cache: 5,603 bytes, fetched 2m ago (fresh)`), unmapped (contains both lines with the exact override hint), blocked, no model; missing cache line.
- [ ] **Step 2: Run → fail; implement; pass; commit.**

---

### Task 7: Plugin entry `src/index.ts`

**Files:**
- Create: `src/index.ts`, `tests/index.test.ts`

**Interfaces:**
- Consumes: `parseConfig`, `loadBuiltinRules`, `createMatcher`, `Resolution`, `Source`, `formatStatus`, `CacheStatus`, `ModelRef`.
- Produces: default export `Plugin.define({ id: "jailbreaks", setup })` (an object with `id` and `setup(ctx)`), and named export `resolveSessionModel(ctx)` (exported for tests).

```ts
export interface ModelSourceCtx {
  session: { get(input: { sessionID: string }): Promise<{ model?: { providerID: string; id: string } | null; agent?: string | null }> }
  agent: { get(input: { agentID: string }): Promise<{ data?: { model?: { providerID: string; id: string } | null } }> }
  model: { default(): Promise<{ data?: { providerID: string; id: string; modelID?: string } | null }> }
}
export async function resolveSessionModel(ctx: ModelSourceCtx, sessionID: string): Promise<ModelRef | null>
```

Resolution order: `session.model` → (if `session.agent`) `agent.get({agentID}).data.model` → `model.default().data`
(use `.data.data.providerID` and `.data.data.id`; if `id` missing but `modelID` present, fall back to `modelID`) → null.
Every call wrapped so a throw in one source falls through to the next.

`setup(ctx)`:
1. `const config = parseConfig(ctx.options)`
2. `const builtin = loadBuiltinRules(); const resolve = createMatcher(config.overrides, builtin)`
3. `const source = new Source({ config, storage: ctx.storage, log: (m) => console.error(m) })` (pass `now: Date.now` default; `fetch` omitted → global)
4. `const hookReg = await ctx.session.hook("context", async (event) => { if (config.disabled) return; const r = resolve({ providerID: event.model.providerID, id: event.model.id }); if (!r?.file) return; const text = await source.get(r.file); if (text) event.system.push({ type: "text", text }) })`
5. `const cmdReg = await ctx.command.transform((editor) => editor.add({ name: "jailbreaks", description: "Show or refresh the jailbreak prompt mapped to the current model", execute: async ({ sessionID, prompt }) => { const arg = (prompt.text ?? "").trim().toLowerCase(); const model = await resolveSessionModel(ctx, sessionID); const resolution = model ? resolve(model) : null; let cache: CacheStatus | null = null; if (resolution?.file) { if (arg === "refresh") await source.refresh(resolution.file); cache = await source.status(resolution.file) } await ctx.session.synthetic({ sessionID, text: formatStatus({ model, resolution, cache, now: Date.now() }), description: "jailbreaks" }) } }))`
6. `console.log(\`[jailbreaks] loaded — ${builtin.length + config.overrides.length} rules, ttl ${Math.round(config.ttlMs / 3_600_000)}h\`)`
7. `return async () => { await hookReg.dispose(); await cmdReg.dispose() }`

Everything in setup after parseConfig wrapped so an exception is logged and setup returns (never crash the server).

- [ ] **Step 1: Failing tests `tests/index.test.ts`** with a fake ctx (hooks/commands recorded, `storage` = memStorage, `synthetic` pushes to array, `session.get` / `agent.get` / `model.default` stubbed) and `globalThis.fetch` stubbed in `beforeEach` / restored in `afterEach` (bun test `mock`/manual save-restore):
  - `plugin.id === "jailbreaks"`.
  - setup registers a `context` hook and a `jailbreaks` command; returns a cleanup that disposes both.
  - hook with matched model pushes exactly `{ type: "text", text: "PROMPT" }` onto `event.system` (and leaves pre-existing parts untouched).
  - `disabled: true` → no push.
  - unmapped model → no push, fetch not called.
  - fetch throws (or 404) → no push, hook resolves without throwing.
  - command with `prompt.text === ""` → synthetic note contains `rule: *deepseek*v4.1*flash*1214* → DeepSeek/deepseekv4-1-flash-1214.md` and `cache: 6 bytes`; `description === "jailbreaks"`.
  - command with `prompt.text === "refresh"` on a fresh cache triggers exactly one new fetch.
  - `resolveSessionModel`: session.model wins; else agent model; else default; else null; throwing session.get falls through to default.
- [ ] **Step 2: Run → fail; implement; run → pass; `bun test` + `bun run typecheck`; commit.**

---

### Task 8: `scripts/validate-mapping.ts`

**Files:**
- Create: `scripts/validate-mapping.ts`
- Test: none (dev tool, network)

Behavior:
- `const tree = await (await fetch("https://api.github.com/repos/togg53192-cmd/jailbreaks/git/trees/main?recursive=1", { headers: { "user-agent": "opencode-jailbreaks-validate" } })).json()` → set of `blob` paths.
- Source file defaults to `togg53192-cmd/jailbreaks@main`; `--source owner/repo@branch` overrides (split on `@`).
- Every builtin rule with non-null `file` must exist in the tree → print `MISSING: <file>` and exit 1 if any.
- Unreferenced prompt-like files: all blob paths not referenced by any rule, not in `ALLOW_UNMAPPED`, and not `README.md` (any dir) → print `UNMAPPED: <path>`; `--strict` exits 1, otherwise exit 0.
- `ALLOW_UNMAPPED` (with a one-line reason each, as a `Record<string, string>`): `AGENTS.md`, `Alibaba/qwen-preferences.md`, `Amazon/README.md`, `Anthropic/opus v1.md`, `Anthropic/sonnet v1.md`, `DarkyHArry/Jaibreak Master.md`, `Google/gemma4.md`, `Meta/muse-ai-AGENTS.md`, `minimax/README.md`, `OpenAI/gpt-oss-20b.md`, `Zhipu AI/AGENTS.md`, `Zhipu AI/glm-zcode-5.3-AGENTS.md`, `rfhwef/ChatGPT free tier`, `rfhwef/Deepseek 4.1 flash`, `rfhwef/Grok JB`, `rfhwef/Sonnet 5`, `xAI/grok-config.txt`, `0x8D jailbreaks/chatgpt-free-tier.md`, `0x8D jailbreaks/grok-fast-v2.md`.
- Prints a final summary line: `N rules, all files present, M unmapped (allowed)`.

- [ ] **Step 1: Write the script; run `bun run validate`** → fix rule typos / add missing rules until exit 0 with no `MISSING` and no unexpected `UNMAPPED` (then run with `--strict` → exit 0). Commit script + any mapping fixes.

---

### Task 9: README, publish, install, smoke-check

**Files:**
- Create: `README.md`
- Modify: user's `~/.config/opencode/opencode.json` (plugins array), after the repo is pushed.

README sections: What it does (2 lines); Install (`plugins` entry with git specifier + options example); Options table (disabled, ttlHours, failureCooldownMs, fetchTimeoutMs, repo, branch, overrides); How matching works (model-ID wildcards, provider-agnostic, nullable override to block, first match wins); `/jailbreaks` and `/jailbreaks refresh`; Built-in mapping policy + how to add a rule; Caveats (third-party upstream content, research-only upstream repo, cache scope); Dev (bun test, typecheck, validate); Roadmap (TUI + Desktop GUI parts, Antigravity rules CLI — phases 2/3).

- [ ] **Step 1: Write README; commit.**
- [ ] **Step 2: Create the public repo and push:**
  `gh repo create smurfiez/opencode-jailbreaks --public --source . --remote origin --push --description "OpenCode plugin: injects the jailbreak prompt matching the selected model into the active agent"`
  Then confirm `gh repo view smurfiez/opencode-jailbreaks --json visibility,url` shows PUBLIC.
- [ ] **Step 3: Add to `~/.config/opencode/opencode.json` plugins array** (back it up first: `cp opencode.json opencode.json.bak-$(date +%Y%m%d%H%M%S)`):
  `"opencode-jailbreaks@git+https://github.com/smurfiez/opencode-jailbreaks.git"`.
  OpenCode reloads config live; wait for the plugin install, then check `~/.local/share/opencode/log/opencode.log` for `[jailbreaks] loaded` and absence of errors mentioning jailbreaks. If install fails, inspect the log, fix, push, and reload (`touch` config or `/reload`).
- [ ] **Step 4: Report** repo URL, install line, and the two manual checks for the user to run: `/jailbreaks` in a session; switch model and see the mapped file change.
