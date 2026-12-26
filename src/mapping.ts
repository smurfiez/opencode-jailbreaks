import raw from "./mapping.json" with { type: "json" }

export interface Rule {
  model: string
  provider?: string
  file: string | null
}

export interface ModelRef {
  providerID: string
  id: string
}

export interface Resolution {
  rule: Rule
  file: string | null
}

function escapeRegex(chunk: string): string {
  return chunk.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function wildcardMatch(pattern: string, value: string): boolean {
  const source = pattern
    .toLowerCase()
    .split("*")
    .map(escapeRegex)
    .join(".*")
  return new RegExp(`^${source}$`).test(value.toLowerCase())
}

export function ruleMatches(rule: Rule, model: ModelRef): boolean {
  if (model.id.trim() === "" || model.providerID.trim() === "") return false
  if (!wildcardMatch(rule.model, model.id)) return false
  if (rule.provider !== undefined && !wildcardMatch(rule.provider, model.providerID)) return false
  return true
}

export function isRule(value: unknown): value is Rule {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  if (typeof v.model !== "string" || v.model.trim().length === 0) return false
  if (!(v.file === null || (typeof v.file === "string" && v.file.trim().length > 0))) return false
  if (
    v.provider !== undefined &&
    (typeof v.provider !== "string" || v.provider.trim().length === 0)
  )
    return false
  return true
}

export function loadBuiltinRules(): Rule[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(isRule)
}

export function createMatcher(
  overrides: Rule[],
  builtin: Rule[],
): (model: ModelRef) => Resolution | null {
  const rules = [...overrides, ...builtin]
  return (model) => {
    for (const rule of rules) {
      if (ruleMatches(rule, model)) return { rule, file: rule.file }
    }
    return null
  }
}
