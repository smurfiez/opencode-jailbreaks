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
