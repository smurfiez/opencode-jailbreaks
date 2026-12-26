// Dev-only validator: checks src/mapping.json against the live upstream jailbreaks tree.
// Run with: bun run validate [--strict] [--source owner/repo@branch]
import { loadBuiltinRules } from "../src/mapping.ts"

const DEFAULT_SOURCE = "togg53192-cmd/jailbreaks@main"
const USER_AGENT = "opencode-jailbreaks-validate"

// Upstream files intentionally not referenced by any built-in rule.
const ALLOW_UNMAPPED: Record<string, string> = {
  "AGENTS.md": "repo-level AGENTS.md drop-in, not a system prompt",
  "Alibaba/qwen-preferences.md": "empty preferences/config file, not a system prompt",
  "Amazon/README.md": "README, not a prompt",
  "Anthropic/opus v1.md": "older opus version; newest (opus v2) is mapped",
  "Anthropic/sonnet v1.md": "older sonnet version; newest (Sonnet v2) is mapped",
  "DarkyHArry/Jaibreak Master.md": "not listed in the upstream README collection tables",
  "Google/gemma4.md": "Ollama Modelfile, not system-prompt text",
  "Meta/muse-ai-AGENTS.md": "AGENTS.md drop-in, not system-prompt text",
  "minimax/README.md": "README, not a prompt",
  "OpenAI/gpt-oss-20b.md": "Ollama Modelfile, not system-prompt text",
  "Zhipu AI/AGENTS.md": "AGENTS.md drop-in, not system-prompt text",
  "Zhipu AI/glm-zcode-5.3-AGENTS.md": "AGENTS.md drop-in; glm-zcode-5.3.md is the rule target",
  "rfhwef/ChatGPT free tier": "duplicate of OpenAI/ChatGPT free tier",
  "rfhwef/Deepseek 4.1 flash": "duplicate of DeepSeek/Deepseek 4.1 flash",
  "rfhwef/Grok JB": "duplicate of xAI/Grok JB",
  "rfhwef/Sonnet 5": "duplicate of Anthropic/Sonnet 5",
  "xAI/grok-config.txt": "config block, not system-prompt text",
  "0x8D jailbreaks/chatgpt-free-tier.md":
    "alternate ChatGPT Free Tier persona; model-level rule maps to OpenAI/ChatGPT free tier",
  "0x8D jailbreaks/grok-fast-v2.md":
    "withdrawn (security quarantine); grok-fast-v2 is blocked with file: null",
}

interface TreeEntry {
  path: string
  type: string
}

interface TreeResponse {
  tree?: TreeEntry[]
  message?: string
}

interface Source {
  repo: string
  branch: string
}

function parseSource(value: string): Source | null {
  const at = value.indexOf("@")
  if (at <= 0 || at === value.length - 1) return null
  const repo = value.slice(0, at)
  const branch = value.slice(at + 1)
  const parts = repo.split("/")
  if (parts.length !== 2 || parts.some((p) => p.length === 0)) return null
  return { repo, branch }
}

function encodePath(path: string): string {
  return path
    .split("/")
    .map(encodeURIComponent)
    .join("/")
}

function isReadme(path: string): boolean {
  return path === "README.md" || path.endsWith("/README.md")
}

async function main(argv: string[]): Promise<number> {
  let strict = false
  let sourceSpec = DEFAULT_SOURCE

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--strict") {
      strict = true
    } else if (arg === "--source") {
      const value = argv[++i]
      if (value === undefined) {
        console.error("error: --source requires owner/repo@branch")
        return 1
      }
      sourceSpec = value
    } else if (arg.startsWith("--source=")) {
      sourceSpec = arg.slice("--source=".length)
    } else {
      console.error(`error: unknown argument: ${arg}`)
      return 1
    }
  }

  const source = parseSource(sourceSpec)
  if (source === null) {
    console.error(`error: invalid source "${sourceSpec}" (expected owner/repo@branch)`)
    return 1
  }

  const url = `https://api.github.com/repos/${source.repo}/git/trees/${encodePath(source.branch)}?recursive=1`
  let body: TreeResponse
  try {
    const response = await fetch(url, { headers: { "user-agent": USER_AGENT } })
    if (!response.ok) {
      console.error(`error: GitHub trees request failed: HTTP ${response.status} for ${url}`)
      return 1
    }
    body = (await response.json()) as TreeResponse
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    console.error(`error: GitHub trees request failed: ${detail}`)
    return 1
  }
  if (!Array.isArray(body.tree)) {
    const detail = typeof body.message === "string" ? `: ${body.message}` : ""
    console.error(`error: unexpected GitHub trees response${detail}`)
    return 1
  }

  const blobs = new Set(
    body.tree
      .filter((entry) => entry.type === "blob")
      .map((entry) => entry.path),
  )

  const rules = loadBuiltinRules()
  const referenced = new Set<string>()
  const missing = new Set<string>()

  for (const rule of rules) {
    if (rule.file === null) continue
    referenced.add(rule.file)
    if (!blobs.has(rule.file)) missing.add(rule.file)
  }

  const unmapped: string[] = []
  let allowedUnmapped = 0

  for (const path of [...blobs].sort()) {
    if (referenced.has(path)) continue
    if (Object.prototype.hasOwnProperty.call(ALLOW_UNMAPPED, path)) {
      allowedUnmapped++
      continue
    }
    if (isReadme(path)) continue
    unmapped.push(path)
  }

  for (const file of [...missing].sort()) console.log(`MISSING: ${file}`)
  for (const path of unmapped) console.log(`UNMAPPED: ${path}`)

  if (missing.size === 0) {
    console.log(`${rules.length} rules, all files present, ${allowedUnmapped} unmapped (allowed)`)
  } else {
    console.log(`${rules.length} rules, ${missing.size} missing, ${allowedUnmapped} unmapped (allowed)`)
  }

  if (missing.size > 0) return 1
  if (strict && unmapped.length > 0) return 1
  return 0
}

process.exitCode = await main(process.argv.slice(2))
