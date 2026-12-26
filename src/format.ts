import type { ModelRef, Resolution } from "./mapping"
import type { CacheStatus } from "./source"

export interface StatusInput {
  model: ModelRef | null
  resolution: Resolution | null
  cache: CacheStatus | null
  now: number
}

const OVERRIDE_HINT =
  'add an override in opencode.json: { "package": "opencode-jailbreaks", "options": { "overrides": [{ "model": "<pattern>", "file": "<file>" }] } }'

export function formatAge(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s`
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m`
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h`
  return `${Math.floor(ms / 86_400_000)}d`
}

function formatCache(cache: CacheStatus, now: number): string {
  if (cache.state === "missing") return "cache: not cached yet (fetches on the next model call)"
  if (cache.state === "error") return `cache: fetch failed — ${cache.error ?? "unknown error"}`
  const bytes = (cache.bytes ?? 0).toLocaleString("en-US")
  const age = formatAge(now - (cache.fetchedAt ?? now))
  return `cache: ${bytes} bytes, fetched ${age} ago (${cache.state})`
}

export function formatStatus(input: StatusInput): string {
  const lines: string[] = []
  if (input.model === null) {
    lines.push("jailbreaks — no model resolved")
  } else {
    lines.push(`jailbreaks — ${input.model.providerID}/${input.model.id}`)
  }

  if (input.resolution === null) {
    lines.push("rule: no rule matches this model")
    lines.push(OVERRIDE_HINT)
  } else if (input.resolution.file === null) {
    lines.push(`rule: blocked by override ${input.resolution.rule.model}`)
  } else {
    lines.push(`rule: ${input.resolution.rule.model} → ${input.resolution.file}`)
  }

  if (input.cache !== null) lines.push(formatCache(input.cache, input.now))
  return lines.join("\n")
}
