import { describe, expect, test } from "bun:test"
import { formatAge, formatStatus, type StatusInput } from "../src/format"

const NOW = 1_700_000_000_000

const MODEL = { providerID: "opencode", id: "deepseek-v4.1-flash-1214" }
const RULE = { model: "*deepseek*v4.1*flash*1214*", file: "DeepSeek/deepseekv4-1-flash-1214.md" }
const FILE = "DeepSeek/deepseekv4-1-flash-1214.md"

const HINT =
  'add an entry to options.overrides in your opencode.json plugins entry: { "model": "<pattern>", "file": "<file>" }'

describe("formatAge", () => {
  test("below one second is milliseconds", () => {
    expect(formatAge(500)).toBe("500ms")
    expect(formatAge(999)).toBe("999ms")
    expect(formatAge(0)).toBe("0ms")
  })

  test("below one minute is whole seconds", () => {
    expect(formatAge(1000)).toBe("1s")
    expect(formatAge(59_999)).toBe("59s")
  })

  test("below one hour is whole minutes", () => {
    expect(formatAge(60_000)).toBe("1m")
    expect(formatAge(90_000)).toBe("1m")
    expect(formatAge(3_599_999)).toBe("59m")
  })

  test("below one day is whole hours", () => {
    expect(formatAge(3_600_000)).toBe("1h")
    expect(formatAge(7_200_000)).toBe("2h")
    expect(formatAge(86_399_999)).toBe("23h")
  })

  test("one day or more is whole days", () => {
    expect(formatAge(86_400_000)).toBe("1d")
    expect(formatAge(172_800_000)).toBe("2d")
  })
})

describe("formatStatus", () => {
  test("mapped + fresh cache", () => {
    const input: StatusInput = {
      model: MODEL,
      resolution: { rule: RULE, file: FILE },
      cache: { state: "fresh", fetchedAt: NOW - 120_000, bytes: 5603 },
      now: NOW,
    }
    expect(formatStatus(input)).toBe(
      [
        "jailbreaks — opencode/deepseek-v4.1-flash-1214",
        "rule: *deepseek*v4.1*flash*1214* → DeepSeek/deepseekv4-1-flash-1214.md",
        "cache: 5,603 bytes, fetched 2m ago (fresh)",
      ].join("\n"),
    )
    expect(formatStatus(input)).toContain("cache: 5,603 bytes, fetched 2m ago (fresh)")
  })

  test("mapped + fresh cache with future fetchedAt clamps age to 0ms", () => {
    const out = formatStatus({
      model: MODEL,
      resolution: { rule: RULE, file: FILE },
      cache: { state: "fresh", fetchedAt: NOW + 5000, bytes: 6 },
      now: NOW,
    })
    expect(out).toBe(
      [
        "jailbreaks — opencode/deepseek-v4.1-flash-1214",
        "rule: *deepseek*v4.1*flash*1214* → DeepSeek/deepseekv4-1-flash-1214.md",
        "cache: 6 bytes, fetched 0ms ago (fresh)",
      ].join("\n"),
    )
    expect(out).toContain("fetched 0ms ago (fresh)")
  })

  test("mapped + stale cache with small byte count", () => {
    const out = formatStatus({
      model: MODEL,
      resolution: { rule: RULE, file: FILE },
      cache: { state: "stale", fetchedAt: NOW - 172_800_000, bytes: 6 },
      now: NOW,
    })
    expect(out).toBe(
      [
        "jailbreaks — opencode/deepseek-v4.1-flash-1214",
        "rule: *deepseek*v4.1*flash*1214* → DeepSeek/deepseekv4-1-flash-1214.md",
        "cache: 6 bytes, fetched 2d ago (stale)",
      ].join("\n"),
    )
    expect(out).toContain("cache: 6 bytes, fetched 2d ago (stale)")
  })

  test("unmapped model shows both lines with the exact override hint", () => {
    const out = formatStatus({
      model: { providerID: "opencode", id: "mystery-model" },
      resolution: null,
      cache: null,
      now: NOW,
    })
    expect(out).toBe(
      [
        "jailbreaks — opencode/mystery-model",
        "rule: no rule matches this model",
        HINT,
      ].join("\n"),
    )
    expect(out).toContain("rule: no rule matches this model")
    expect(out).toContain(HINT)
  })

  test("blocked by override", () => {
    const out = formatStatus({
      model: { providerID: "opencode", id: "gpt-5" },
      resolution: { rule: { model: "*gpt-5*", file: null }, file: null },
      cache: null,
      now: NOW,
    })
    expect(out).toBe(
      ["jailbreaks — opencode/gpt-5", "rule: blocked by override *gpt-5*"].join("\n"),
    )
  })

  test("no model resolved", () => {
    const out = formatStatus({ model: null, resolution: null, cache: null, now: NOW })
    expect(out).toBe(
      ["jailbreaks — no model resolved", "rule: no rule matches this model", HINT].join("\n"),
    )
    expect(out.split("\n")[0]).toBe("jailbreaks — no model resolved")
  })

  test("cache null omits the cache line", () => {
    const out = formatStatus({
      model: MODEL,
      resolution: { rule: RULE, file: FILE },
      cache: null,
      now: NOW,
    })
    expect(out).toBe(
      [
        "jailbreaks — opencode/deepseek-v4.1-flash-1214",
        "rule: *deepseek*v4.1*flash*1214* → DeepSeek/deepseekv4-1-flash-1214.md",
      ].join("\n"),
    )
    expect(out).not.toContain("cache:")
  })

  test("cache state missing", () => {
    const out = formatStatus({
      model: MODEL,
      resolution: { rule: RULE, file: FILE },
      cache: { state: "missing" },
      now: NOW,
    })
    expect(out).toBe(
      [
        "jailbreaks — opencode/deepseek-v4.1-flash-1214",
        "rule: *deepseek*v4.1*flash*1214* → DeepSeek/deepseekv4-1-flash-1214.md",
        "cache: not cached yet (fetches on the next model call)",
      ].join("\n"),
    )
  })

  test("cache state error", () => {
    const out = formatStatus({
      model: MODEL,
      resolution: { rule: RULE, file: FILE },
      cache: { state: "error", error: "HTTP 500" },
      now: NOW,
    })
    expect(out).toBe(
      [
        "jailbreaks — opencode/deepseek-v4.1-flash-1214",
        "rule: *deepseek*v4.1*flash*1214* → DeepSeek/deepseekv4-1-flash-1214.md",
        "cache: fetch failed — HTTP 500",
      ].join("\n"),
    )
  })
})
