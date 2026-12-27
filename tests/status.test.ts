import { describe, expect, test } from "bun:test"
import { createMatcher, loadBuiltinRules, type ModelRef } from "../src/mapping"
import type { CacheStatus } from "../src/source"
import {
  buildStatus,
  refreshStatus,
  resolveQueryModel,
  type StatusDeps,
} from "../src/status"

const MATCHED: ModelRef = { providerID: "tokenrouter", id: "deepseek/deepseek-v4.1-flash-1214" }
const MATCHED_RULE = "*deepseek*v4.1*flash*1214*"
const MATCHED_FILE = "DeepSeek/deepseekv4-1-flash-1214.md"

function deps() {
  const refreshed: string[] = []
  const statusCalls: string[] = []
  const order: string[] = []
  const cached: Record<string, CacheStatus> = {}
  const d: StatusDeps = {
    resolve: createMatcher([], loadBuiltinRules()),
    source: {
      refresh: async (file) => {
        refreshed.push(file)
        order.push("refresh")
        return { file, ok: true }
      },
      status: async (file) => {
        statusCalls.push(file)
        order.push("status")
        return cached[file] ?? { state: "missing" }
      },
    },
    resolveSessionModel: async (id) =>
      id === "s1" ? { providerID: "tokenrouter", id: "deepseek/deepseek-v4.1-flash-1214" } : null,
    now: () => 1_000_000,
  }
  return { deps: d, refreshed, statusCalls, order, cached }
}

describe("resolveQueryModel", () => {
  test("providerID + modelID → that model", async () => {
    const { deps: d } = deps()
    expect(await resolveQueryModel({ providerID: "p", modelID: "m" }, d)).toEqual({
      providerID: "p",
      id: "m",
    })
  })

  test("trims providerID and modelID", async () => {
    const { deps: d } = deps()
    expect(await resolveQueryModel({ providerID: "  p  ", modelID: "  m  " }, d)).toEqual({
      providerID: "p",
      id: "m",
    })
  })

  test("providerID without modelID and without sessionID → null", async () => {
    const { deps: d } = deps()
    expect(await resolveQueryModel({ providerID: "p" }, d)).toBeNull()
  })

  test("sessionID resolves the session model", async () => {
    const { deps: d } = deps()
    expect(await resolveQueryModel({ sessionID: "s1" }, d)).toEqual({
      providerID: "tokenrouter",
      id: "deepseek/deepseek-v4.1-flash-1214",
    })
  })

  test("unknown sessionID → null", async () => {
    const { deps: d } = deps()
    expect(await resolveQueryModel({ sessionID: "nope" }, d)).toBeNull()
  })

  test("empty query → null", async () => {
    const { deps: d } = deps()
    expect(await resolveQueryModel({}, d)).toBeNull()
  })

  test("whitespace-only values are treated as absent", async () => {
    const { deps: d } = deps()
    expect(await resolveQueryModel({ sessionID: "   " }, d)).toBeNull()
    expect(
      await resolveQueryModel({ providerID: "  ", modelID: "\t", sessionID: "  s1  " }, d),
    ).toEqual({ providerID: "tokenrouter", id: "deepseek/deepseek-v4.1-flash-1214" })
  })

  test("providerID + modelID win over sessionID", async () => {
    const { deps: d } = deps()
    expect(
      await resolveQueryModel(
        { sessionID: "s1", providerID: "p", modelID: "mystery-model" },
        d,
      ),
    ).toEqual({ providerID: "p", id: "mystery-model" })
  })

  test("resolveSessionModel that throws → null", async () => {
    const { deps: d } = deps()
    d.resolveSessionModel = async () => {
      throw new Error("session lookup failed")
    }
    expect(await resolveQueryModel({ sessionID: "s1" }, d)).toBeNull()
  })
})

describe("buildStatus", () => {
  test("matched model returns full status payload and formatted lines", async () => {
    const { deps: d, statusCalls } = deps()

    const status = await buildStatus(
      { providerID: "tokenrouter", modelID: "deepseek/deepseek-v4.1-flash-1214" },
      d,
    )

    expect(Object.keys(status).sort()).toEqual(["cache", "file", "lines", "model", "rule"])
    expect(status.model).toEqual(MATCHED)
    expect(status.rule).toEqual({ model: MATCHED_RULE, file: MATCHED_FILE })
    expect(Object.keys(status.rule!).sort()).toEqual(["file", "model"])
    expect(status.file).toBe(MATCHED_FILE)
    expect(status.cache).toEqual({ state: "missing" })
    expect(status.lines).toHaveLength(3)
    expect(status.lines[0]).toBe("jailbreaks — tokenrouter/deepseek/deepseek-v4.1-flash-1214")
    expect(status.lines[1]!.startsWith("rule: ")).toBe(true)
    expect(status.lines[2]!.startsWith("cache: ")).toBe(true)
    expect(statusCalls).toEqual([MATCHED_FILE])
  })

  test("cache entry is passed through and rendered in lines", async () => {
    const { deps: d, cached } = deps()
    cached[MATCHED_FILE] = { state: "fresh", fetchedAt: 999_000, bytes: 6 }

    const status = await buildStatus({ providerID: "tokenrouter", modelID: MATCHED.id }, d)

    expect(status.cache).toEqual({ state: "fresh", fetchedAt: 999_000, bytes: 6 })
    expect(status.lines[2]).toBe("cache: 6 bytes, fetched 1s ago (fresh)")
  })

  test("sessionID query builds status for the session model", async () => {
    const { deps: d } = deps()

    const status = await buildStatus({ sessionID: "s1" }, d)

    expect(status.model).toEqual(MATCHED)
    expect(status.rule).toEqual({ model: MATCHED_RULE, file: MATCHED_FILE })
    expect(status.file).toBe(MATCHED_FILE)
    expect(status.lines[0]).toBe("jailbreaks — tokenrouter/deepseek/deepseek-v4.1-flash-1214")
  })

  test("unmapped model → rule/file/cache null and no-match text", async () => {
    const { deps: d, statusCalls } = deps()

    const status = await buildStatus({ providerID: "p", modelID: "mystery-model" }, d)

    expect(status.model).toEqual({ providerID: "p", id: "mystery-model" })
    expect(status.rule).toBeNull()
    expect(status.file).toBeNull()
    expect(status.cache).toBeNull()
    expect(status.lines.some((line) => line.includes("rule: no rule matches this model"))).toBe(
      true,
    )
    expect(status.lines.some((line) => line.startsWith("cache: "))).toBe(false)
    expect(statusCalls).toEqual([])
  })

  test("no model resolved → null model and matching text", async () => {
    const { deps: d } = deps()

    const status = await buildStatus({}, d)

    expect(status.model).toBeNull()
    expect(status.rule).toBeNull()
    expect(status.file).toBeNull()
    expect(status.cache).toBeNull()
    expect(status.lines[0]).toBe("jailbreaks — no model resolved")
    expect(status.lines).toContain("rule: no rule matches this model")
  })

  test("file: null block has rule with null file and does not touch source", async () => {
    const { deps: d, statusCalls } = deps()

    const status = await buildStatus({ providerID: "xai", modelID: "grok-fast-v2" }, d)

    expect(status.model).toEqual({ providerID: "xai", id: "grok-fast-v2" })
    expect(status.rule).toEqual({ model: "*grok*fast*v2*", file: null })
    expect(status.file).toBeNull()
    expect(status.cache).toBeNull()
    expect(status.lines.some((line) => line.startsWith("rule: blocked by override"))).toBe(true)
    expect(statusCalls).toEqual([])
  })
})

describe("refreshStatus", () => {
  test("matched model refreshes then reads status", async () => {
    const { deps: d, refreshed, statusCalls, order, cached } = deps()
    cached[MATCHED_FILE] = { state: "fresh", fetchedAt: 999_000, bytes: 6 }

    const status = await refreshStatus({ providerID: "tokenrouter", modelID: MATCHED.id }, d)

    expect(refreshed).toEqual([MATCHED_FILE])
    expect(statusCalls).toEqual([MATCHED_FILE])
    expect(order).toEqual(["refresh", "status"])
    expect(status.model).toEqual(MATCHED)
    expect(status.rule).toEqual({ model: MATCHED_RULE, file: MATCHED_FILE })
    expect(status.file).toBe(MATCHED_FILE)
    expect(status.cache).toEqual({ state: "fresh", fetchedAt: 999_000, bytes: 6 })
    expect(status.lines).toHaveLength(3)
    expect(status.lines[0]).toBe("jailbreaks — tokenrouter/deepseek/deepseek-v4.1-flash-1214")
  })

  test("session query refreshes the session model's file", async () => {
    const { deps: d, refreshed, statusCalls } = deps()

    const status = await refreshStatus({ sessionID: "s1" }, d)

    expect(refreshed).toEqual([MATCHED_FILE])
    expect(statusCalls).toEqual([MATCHED_FILE])
    expect(status.file).toBe(MATCHED_FILE)
  })

  test("unmapped model calls neither refresh nor status", async () => {
    const { deps: d, refreshed, statusCalls } = deps()

    const status = await refreshStatus({ providerID: "p", modelID: "mystery-model" }, d)

    expect(refreshed).toEqual([])
    expect(statusCalls).toEqual([])
    expect(status.rule).toBeNull()
    expect(status.file).toBeNull()
    expect(status.cache).toBeNull()
    expect(status.lines.some((line) => line.includes("rule: no rule matches this model"))).toBe(
      true,
    )
  })

  test("file: null block calls neither refresh nor status", async () => {
    const { deps: d, refreshed, statusCalls } = deps()

    const status = await refreshStatus({ providerID: "xai", modelID: "grok-fast-v2" }, d)

    expect(refreshed).toEqual([])
    expect(statusCalls).toEqual([])
    expect(status.rule).toEqual({ model: "*grok*fast*v2*", file: null })
    expect(status.file).toBeNull()
    expect(status.cache).toBeNull()
    expect(status.lines.some((line) => line.startsWith("rule: blocked by override"))).toBe(true)
  })
})
