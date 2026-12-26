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
