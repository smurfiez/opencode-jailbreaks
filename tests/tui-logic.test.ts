import { describe, expect, test } from "bun:test"
import { createMatcher, loadBuiltinRules } from "../src/mapping"
import { badgeLabel, errorText, parseStatus, refreshToast, statusDialogMessage } from "../src/tui-logic"

const m = createMatcher([], loadBuiltinRules())

describe("errorText", () => {
  test("extracts message from Errors and plain objects with a string message", () => {
    expect(errorText(new Error("boom"))).toBe("boom")
    expect(errorText({ type: "rpc.unavailable", message: "Server plugin not running" })).toBe(
      "Server plugin not running",
    )
  })

  test("falls back to String for non-objects and empty messages", () => {
    expect(errorText("plain")).toBe("plain")
    expect(errorText({ message: "" })).toBe("[object Object]")
    expect(errorText(null)).toBe("null")
  })
})

describe("badgeLabel", () => {
  test("built-in rules render JB · basename of the mapped file", () => {
    expect(badgeLabel({ providerID: "opencode", modelID: "big-pickle" }, m)).toBe(
      "JB · BigPickle-opencode.md",
    )
    expect(
      badgeLabel({ providerID: "google", modelID: "antigravity-gemini-4-argon-high" }, m),
    ).toBe("JB · Gemini-4-Argon.md")
  })

  test("null, undefined and unknown models → null", () => {
    expect(badgeLabel(null, m)).toBeNull()
    expect(badgeLabel(undefined, m)).toBeNull()
    expect(badgeLabel({ providerID: "p", modelID: "mystery-model" }, m)).toBeNull()
  })

  test("blocked model (file: null) → null", () => {
    expect(badgeLabel({ providerID: "x", modelID: "grok-fast-v2" }, m)).toBeNull()
  })

  test("overrides argument is honored, including file: null blocks", () => {
    expect(
      badgeLabel(
        { providerID: "p", modelID: "m" },
        createMatcher([{ model: "*m*", file: "Custom/File.md" }], []),
      ),
    ).toBe("JB · File.md")
    expect(
      badgeLabel(
        { providerID: "p", modelID: "m" },
        createMatcher([{ model: "*m*", file: null }], []),
      ),
    ).toBeNull()
  })
})

describe("parseStatus", () => {
  test("rejects non-status payloads", () => {
    expect(parseStatus(null)).toBeNull()
    expect(parseStatus(undefined)).toBeNull()
    expect(parseStatus("x")).toBeNull()
    expect(parseStatus({})).toBeNull()
    expect(parseStatus({ lines: "nope" })).toBeNull()
    expect(parseStatus([])).toBeNull()
    expect(parseStatus({ lines: ["a", 1] })).toBeNull()
  })

  test("extracts lines, cacheState and hasFile from a valid payload", () => {
    expect(
      parseStatus({ lines: ["a", "b"], cache: { state: "fresh" }, file: "x.md" }),
    ).toEqual({ lines: ["a", "b"], cacheState: "fresh", hasFile: true })
  })

  test("null cache → cacheState null; missing file → hasFile false", () => {
    expect(parseStatus({ lines: ["a"], cache: null, file: null })).toEqual({
      lines: ["a"],
      cacheState: null,
      hasFile: false,
    })
    expect(parseStatus({ lines: [] })).toEqual({
      lines: [],
      cacheState: null,
      hasFile: false,
    })
  })
})

describe("statusDialogMessage", () => {
  test("joins lines with newlines", () => {
    expect(statusDialogMessage({ lines: ["a", "b"] })).toBe("a\nb")
  })

  test("invalid payload → fallback message", () => {
    expect(statusDialogMessage(null)).toBe("No status available from the server")
    expect(statusDialogMessage({ lines: "nope" })).toBe("No status available from the server")
  })
})

describe("refreshToast", () => {
  test("joins lines with · and maps fresh → success", () => {
    expect(refreshToast({ lines: ["m", "r", "c"], cache: { state: "fresh" }, file: "x" })).toEqual({
      message: "m · r · c",
      variant: "success",
    })
  })

  test("maps cache states to toast variants", () => {
    expect(refreshToast({ lines: ["m"], cache: { state: "error" }, file: "x" }).variant).toBe(
      "error",
    )
    expect(refreshToast({ lines: ["m"], cache: { state: "missing" }, file: "x" }).variant).toBe(
      "warning",
    )
    expect(refreshToast({ lines: ["m"], cache: { state: "stale" }, file: "x" }).variant).toBe(
      "warning",
    )
    expect(refreshToast({ lines: ["m"], cache: null, file: null }).variant).toBe("info")
  })

  test("invalid payload → error toast", () => {
    expect(refreshToast(null)).toEqual({
      message: "No status available from the server",
      variant: "error",
    })
    expect(refreshToast({ lines: "nope" })).toEqual({
      message: "No status available from the server",
      variant: "error",
    })
  })
})
