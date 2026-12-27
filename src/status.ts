import { formatStatus } from "./format"
import type { ModelRef, Resolution } from "./mapping"
import type { CacheStatus, Source } from "./source"

export interface JailbreaksStatus {
  model: ModelRef | null
  rule: { model: string; file: string | null } | null
  file: string | null
  cache: CacheStatus | null
  lines: string[]
}

export interface StatusQuery {
  sessionID?: string
  providerID?: string
  modelID?: string
}

export interface StatusDeps {
  resolve(model: ModelRef): Resolution | null
  source: Pick<Source, "refresh" | "status">
  resolveSessionModel(sessionID: string): Promise<ModelRef | null>
  now(): number
}

function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

export async function resolveQueryModel(
  query: StatusQuery,
  deps: StatusDeps,
): Promise<ModelRef | null> {
  const providerID = trimmed(query.providerID)
  const modelID = trimmed(query.modelID)
  if (providerID.length > 0 && modelID.length > 0) {
    return { providerID, id: modelID }
  }

  const sessionID = trimmed(query.sessionID)
  if (sessionID.length > 0) {
    try {
      return (await deps.resolveSessionModel(sessionID)) ?? null
    } catch {
      return null
    }
  }

  return null
}

function toStatus(
  model: ModelRef | null,
  resolution: Resolution | null,
  cache: CacheStatus | null,
  deps: StatusDeps,
): JailbreaksStatus {
  const file = resolution?.file ?? null
  const rule = resolution ? { model: resolution.rule.model, file: resolution.rule.file } : null
  const lines = formatStatus({ model, resolution, cache, now: deps.now() }).split("\n")
  return { model, rule, file, cache, lines }
}

export async function buildStatus(
  query: StatusQuery,
  deps: StatusDeps,
): Promise<JailbreaksStatus> {
  const model = await resolveQueryModel(query, deps)
  const resolution = model ? deps.resolve(model) : null
  const file = resolution?.file ?? null
  const cache = file ? await deps.source.status(file) : null
  return toStatus(model, resolution, cache, deps)
}

export async function refreshStatus(
  query: StatusQuery,
  deps: StatusDeps,
): Promise<JailbreaksStatus> {
  const model = await resolveQueryModel(query, deps)
  const resolution = model ? deps.resolve(model) : null
  const file = resolution?.file ?? null
  if (file === null) return toStatus(model, resolution, null, deps)

  await deps.source.refresh(file)
  const cache = await deps.source.status(file)
  return toStatus(model, resolution, cache, deps)
}
