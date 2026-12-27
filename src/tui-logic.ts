import type { ModelRef, Resolution } from "./mapping"

export function errorText(err: unknown): string {
  if (typeof err === "object" && err !== null) {
    const message = (err as { message?: unknown }).message
    if (typeof message === "string" && message.length > 0) return message
  }
  return String(err)
}

export interface TuiModel {
  providerID: string
  modelID: string
}

export function badgeLabel(
  model: TuiModel | null | undefined,
  resolve: (model: ModelRef) => Resolution | null,
): string | null {
  if (!model) return null
  const resolution = resolve({ providerID: model.providerID, id: model.modelID })
  const file = resolution?.file
  if (!file) return null
  const basename = file.split("/").pop()
  if (!basename) return null
  return `JB · ${basename}`
}

export interface ParsedStatus {
  lines: string[]
  cacheState: string | null
  hasFile: boolean
}

const NO_STATUS = "No status available from the server"

export function parseStatus(raw: unknown): ParsedStatus | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  const lines = value.lines
  if (!Array.isArray(lines) || !lines.every((line): line is string => typeof line === "string")) {
    return null
  }
  const cache = value.cache
  const cacheObject =
    typeof cache === "object" && cache !== null && !Array.isArray(cache)
      ? (cache as Record<string, unknown>)
      : null
  const cacheState = typeof cacheObject?.state === "string" ? cacheObject.state : null
  const hasFile = typeof value.file === "string" && value.file.length > 0
  return { lines, cacheState, hasFile }
}

export function statusDialogMessage(raw: unknown): string {
  return parseStatus(raw)?.lines.join("\n") ?? NO_STATUS
}

export function refreshToast(raw: unknown): {
  message: string
  variant: "success" | "warning" | "error" | "info"
} {
  const parsed = parseStatus(raw)
  if (!parsed) return { message: NO_STATUS, variant: "error" }

  let variant: "success" | "warning" | "error" | "info"
  switch (parsed.cacheState) {
    case "fresh":
      variant = "success"
      break
    case "stale":
    case "missing":
      variant = "warning"
      break
    case "error":
      variant = "error"
      break
    default:
      variant = "info"
  }
  return { message: parsed.lines.join(" · "), variant }
}
