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
  test("ttlHours overflow falls back to default 24h", () => {
    expect(parseConfig({ ttlHours: 1e308 }).ttlMs).toBe(86_400_000)
  })
  test("invalid override entries are dropped", () => {
    const c = parseConfig({ overrides: [
      { model: "*ok*", file: "ok.md" },
      { model: "", file: "x.md" },
      { model: "   ", file: "x.md" },
      { model: "*x*" },
      { model: "*x*", file: 7 },
      { model: "*x*", file: "   " },
      { model: "*x*", file: "ok.md", provider: "" },
      { model: "*x*", file: "ok.md", provider: "   " },
      "garbage", null,
    ]})
    expect(c.overrides).toEqual([{ model: "*ok*", file: "ok.md" }])
  })
})
