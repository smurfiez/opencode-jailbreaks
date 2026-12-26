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
