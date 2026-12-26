import { isRule, type Rule } from "./mapping"

export interface Config {
  disabled: boolean
  ttlMs: number
  failureCooldownMs: number
  fetchTimeoutMs: number
  repo: string
  branch: string
  overrides: Rule[]
}

const DEFAULTS: Config = {
  disabled: false,
  ttlMs: 24 * 3_600_000,
  failureCooldownMs: 60_000,
  fetchTimeoutMs: 5_000,
  repo: "togg53192-cmd/jailbreaks",
  branch: "main",
  overrides: [],
}

function positiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
}

function nonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

export function parseConfig(options: unknown): Config {
  const opts =
    typeof options === "object" && options !== null && !Array.isArray(options)
      ? (options as Record<string, unknown>)
      : {}

  return {
    disabled: typeof opts.disabled === "boolean" ? opts.disabled : DEFAULTS.disabled,
    ttlMs:
      positiveNumber(opts.ttlHours) && Number.isFinite(opts.ttlHours * 3_600_000)
        ? opts.ttlHours * 3_600_000
        : DEFAULTS.ttlMs,
    failureCooldownMs: nonNegativeNumber(opts.failureCooldownMs)
      ? opts.failureCooldownMs
      : DEFAULTS.failureCooldownMs,
    fetchTimeoutMs: positiveNumber(opts.fetchTimeoutMs) ? opts.fetchTimeoutMs : DEFAULTS.fetchTimeoutMs,
    repo: nonEmptyString(opts.repo) ? opts.repo : DEFAULTS.repo,
    branch: nonEmptyString(opts.branch) ? opts.branch : DEFAULTS.branch,
    overrides: Array.isArray(opts.overrides) ? opts.overrides.filter(isRule) : [],
  }
}
