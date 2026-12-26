import { describe, expect, test } from "bun:test"
import { Source, type CacheStorage, type Fetcher, type SourceOptions } from "../src/source"

const CONFIG: SourceOptions["config"] = {
  ttlMs: 86_400_000,
  failureCooldownMs: 60_000,
  fetchTimeoutMs: 5_000,
  repo: "togg53192-cmd/jailbreaks",
  branch: "main",
}

type FakeResponse = { ok: boolean; status: number; text?: string | (() => Promise<string>) }
type FetchResult = { ok: boolean; status: number; text(): Promise<string> }
type Reply =
  | FakeResponse
  | Error
  | ((url: string, init: { signal: AbortSignal }) => Promise<FetchResult>)

function fakeFetch(...replies: Reply[]) {
  const calls: Array<{ url: string; init: { signal: AbortSignal } }> = []
  const queue = [...replies]
  const fn: Fetcher = async (url, init) => {
    calls.push({ url, init })
    const reply = queue.shift()
    if (reply === undefined) return { ok: true, status: 200, text: async () => "TEXT" }
    if (reply instanceof Error) throw reply
    if (typeof reply === "function") return reply(url, init)
    return {
      ok: reply.ok,
      status: reply.status,
      text: async () => (typeof reply.text === "function" ? reply.text() : reply.text ?? ""),
    }
  }
  return { fetch: fn, calls }
}

function makeMemory(throwOn?: "get" | "set" | "remove") {
  const map = new Map<string, unknown>()
  const storage: CacheStorage = {
    async get(key) {
      if (throwOn === "get") throw new Error("storage get failed")
      return map.get(key)
    },
    async set(key, value) {
      if (throwOn === "set") throw new Error("storage set failed")
      map.set(key, value)
    },
    async remove(key) {
      if (throwOn === "remove") throw new Error("storage remove failed")
      map.delete(key)
    },
  }
  return { storage, map }
}

function makeSource(
  opts: {
    config?: Partial<SourceOptions["config"]>
    storage?: CacheStorage
    fetch?: Fetcher
    now?: () => number
    log?: (message: string) => void
  } = {},
) {
  const logs: string[] = []
  const source = new Source({
    config: { ...CONFIG, ...opts.config },
    storage: opts.storage,
    fetch: opts.fetch,
    now: opts.now,
    log: opts.log ?? ((message) => logs.push(message)),
  })
  return { source, logs }
}

const KEY = "cache:v1:togg53192-cmd/jailbreaks@main:p.md"

describe("Source.urlFor", () => {
  test("encodes each path segment", () => {
    const { source } = makeSource()
    expect(source.urlFor("0x8D jailbreaks/BigPickle-opencode.md")).toBe(
      "https://raw.githubusercontent.com/togg53192-cmd/jailbreaks/main/0x8D%20jailbreaks/BigPickle-opencode.md",
    )
    expect(source.urlFor("0x8D jailbreaks/mistral-small-4 (duck.ai).md")).toBe(
      "https://raw.githubusercontent.com/togg53192-cmd/jailbreaks/main/0x8D%20jailbreaks/mistral-small-4%20%28duck.ai%29.md",
    )
  })

  test("uses configured repo and branch", () => {
    const { source } = makeSource({ config: { repo: "someone/fork", branch: "dev" } })
    expect(source.urlFor("a b/c(d).md")).toBe(
      "https://raw.githubusercontent.com/someone/fork/dev/a%20b/c%28d%29.md",
    )
  })
})

describe("Source.get", () => {
  test("fetches, stores memory + storage under the pinned key, and passes a signal", async () => {
    const { storage, map } = makeMemory()
    const f = fakeFetch()
    const clock = { t: 1_000_000 }
    const { source } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    expect(await source.get("0x8D jailbreaks/BigPickle-opencode.md")).toBe("TEXT")
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0]!.url).toBe(
      "https://raw.githubusercontent.com/togg53192-cmd/jailbreaks/main/0x8D%20jailbreaks/BigPickle-opencode.md",
    )
    expect(f.calls[0]!.init.signal).toBeInstanceOf(AbortSignal)
    expect(
      map.get("cache:v1:togg53192-cmd/jailbreaks@main:0x8D jailbreaks/BigPickle-opencode.md"),
    ).toEqual({ text: "TEXT", fetchedAt: 1_000_000 })
  })

  test("fresh cache (age < ttlMs) returns without fetching", async () => {
    const { storage } = makeMemory()
    const f = fakeFetch()
    const clock = { t: 1_000_000 }
    const { source } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    expect(await source.get("p.md")).toBe("TEXT")
    clock.t += CONFIG.ttlMs - 1
    expect(await source.get("p.md")).toBe("TEXT")
    expect(f.calls).toHaveLength(1)
  })

  test("hydrates lazily from storage and serves a fresh persisted entry without fetching", async () => {
    const { storage, map } = makeMemory()
    map.set(KEY, { text: "PERSISTED", fetchedAt: 1_000_000 })
    const f = fakeFetch()
    const { source } = makeSource({ storage, fetch: f.fetch, now: () => 1_000_000 })

    expect(await source.get("p.md")).toBe("PERSISTED")
    expect(f.calls).toHaveLength(0)
    expect(await source.status("p.md")).toEqual({ state: "fresh", fetchedAt: 1_000_000, bytes: 9 })
  })

  test("stale + successful fetch updates text and fetchedAt in memory and storage", async () => {
    const { storage, map } = makeMemory()
    const clock = { t: 1_000_000 }
    const f = fakeFetch(
      { ok: true, status: 200, text: "OLD" },
      { ok: true, status: 200, text: "NEW" },
    )
    const { source } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    expect(await source.get("p.md")).toBe("OLD")
    clock.t += CONFIG.ttlMs
    expect(await source.get("p.md")).toBe("NEW")
    expect(f.calls).toHaveLength(2)
    expect(map.get(KEY)).toEqual({ text: "NEW", fetchedAt: clock.t })
    expect(await source.get("p.md")).toBe("NEW")
    expect(f.calls).toHaveLength(2)
  })

  test("stale + HTTP 404 returns stale text, logs once, and keeps the stale entry", async () => {
    const { storage } = makeMemory()
    const clock = { t: 1_000_000 }
    const f = fakeFetch(
      { ok: true, status: 200, text: "STALE" },
      { ok: false, status: 404 },
    )
    const { source, logs } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    expect(await source.get("p.md")).toBe("STALE")
    clock.t += CONFIG.ttlMs
    expect(await source.get("p.md")).toBe("STALE")
    expect(f.calls).toHaveLength(2)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain("HTTP 404")
    expect(await source.status("p.md")).toEqual({ state: "stale", fetchedAt: 1_000_000, bytes: 5 })
  })

  test("missing + HTTP 500 returns undefined and status reports the error", async () => {
    const { storage } = makeMemory()
    const f = fakeFetch({ ok: false, status: 500 })
    const { source, logs } = makeSource({ storage, fetch: f.fetch })

    expect(await source.get("p.md")).toBeUndefined()
    expect(logs).toHaveLength(1)
    expect(await source.status("p.md")).toEqual({ state: "error", error: "HTTP 500" })
  })

  test("thrown fetch error is recorded via err.message and returns stale", async () => {
    const { storage } = makeMemory()
    const clock = { t: 1_000_000 }
    const f = fakeFetch(
      { ok: true, status: 200, text: "STALE" },
      new Error("boom"),
    )
    const { source } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    expect(await source.get("p.md")).toBe("STALE")
    clock.t += CONFIG.ttlMs
    expect(await source.get("p.md")).toBe("STALE")
    expect(await source.status("p.md")).toEqual({ state: "stale", fetchedAt: 1_000_000, bytes: 5 })
  })

  test("thrown fetch error with no cache returns undefined and status reports err.message", async () => {
    const f = fakeFetch(new Error("boom"))
    const { source, logs } = makeSource({ fetch: f.fetch })

    expect(await source.get("p.md")).toBeUndefined()
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain("boom")
    expect(await source.status("p.md")).toEqual({ state: "error", error: "boom" })
  })

  test("cooldown skips fetch and logs once per failure streak; after cooldown it retries", async () => {
    const { storage } = makeMemory()
    const clock = { t: 1_000_000 }
    const f = fakeFetch(
      { ok: false, status: 404 },
      { ok: false, status: 404 },
      { ok: true, status: 200, text: "OK" },
    )
    const { source, logs } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    expect(await source.get("p.md")).toBeUndefined()
    expect(f.calls).toHaveLength(1)
    expect(logs).toHaveLength(1)

    // inside cooldown: no fetch attempt, no extra log
    clock.t += CONFIG.failureCooldownMs - 1
    expect(await source.get("p.md")).toBeUndefined()
    expect(f.calls).toHaveLength(1)
    expect(logs).toHaveLength(1)

    // cooldown elapsed: retries, still same failure streak so no new log
    clock.t += 1
    expect(await source.get("p.md")).toBeUndefined()
    expect(f.calls).toHaveLength(2)
    expect(logs).toHaveLength(1)

    // retry succeeds and clears lastError
    clock.t += CONFIG.failureCooldownMs
    expect(await source.get("p.md")).toBe("OK")
    expect(f.calls).toHaveLength(3)
    expect(logs).toHaveLength(1)
    expect(await source.status("p.md")).toEqual({ state: "fresh", fetchedAt: clock.t, bytes: 2 })
  })

  test("a new failure streak after a success logs again", async () => {
    const clock = { t: 1_000_000 }
    const f = fakeFetch(
      { ok: false, status: 404 },
      { ok: true, status: 200, text: "OK" },
      new Error("down"),
    )
    const { source, logs } = makeSource({ fetch: f.fetch, now: () => clock.t, config: { ttlMs: 10 } })

    expect(await source.get("p.md")).toBeUndefined()
    expect(logs).toHaveLength(1)
    clock.t += CONFIG.failureCooldownMs
    expect(await source.get("p.md")).toBe("OK")
    clock.t += 10 // ttlMs: entry now stale
    expect(await source.get("p.md")).toBe("OK") // fresh fetch fails -> stale fallback
    expect(logs).toHaveLength(2)
    expect(logs[1]).toContain("down")
    expect(await source.status("p.md")).toEqual({
      state: "stale",
      fetchedAt: clock.t - 10,
      bytes: 2,
    })
  })

  test("timeout aborts a never-resolving fetch and records timeout", async () => {
    const { storage } = makeMemory()
    const f = fakeFetch(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise<FetchResult>((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")))
        }),
    )
    const { source, logs } = makeSource({
      config: { fetchTimeoutMs: 10 },
      storage,
      fetch: f.fetch,
    })

    expect(await source.get("p.md")).toBeUndefined()
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0]!.init.signal.aborted).toBe(true)
    expect(await source.status("p.md")).toEqual({ state: "error", error: "timeout" })
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain("timeout")
  })

  test("timeout with stale cache falls back to stale text", async () => {
    const { storage } = makeMemory()
    const clock = { t: 1_000_000 }
    const f = fakeFetch(
      { ok: true, status: 200, text: "STALE" },
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise<FetchResult>((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")))
        }),
    )
    const { source } = makeSource({
      config: { fetchTimeoutMs: 10 },
      storage,
      fetch: f.fetch,
      now: () => clock.t,
    })

    expect(await source.get("p.md")).toBe("STALE")
    clock.t += CONFIG.ttlMs
    expect(await source.get("p.md")).toBe("STALE")
    expect(f.calls).toHaveLength(2)
  })

  test("single-flight: concurrent gets on the same path share one fetch", async () => {
    const { storage } = makeMemory()
    let startedResolve!: () => void
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve
    })
    let resolveFetch!: (result: FetchResult) => void
    const f = fakeFetch((_url: string, _init: { signal: AbortSignal }) => {
      startedResolve()
      return new Promise<FetchResult>((resolve) => {
        resolveFetch = resolve
      })
    })
    const { source, logs } = makeSource({ storage, fetch: f.fetch })

    const p1 = source.get("p.md")
    const p2 = source.get("p.md")
    expect(p2).toBe(p1)
    await started
    expect(f.calls).toHaveLength(1)
    resolveFetch({ ok: true, status: 200, text: async () => "SHARED" })
    expect(await Promise.all([p1, p2])).toEqual(["SHARED", "SHARED"])
    expect(f.calls).toHaveLength(1)
    expect(logs).toHaveLength(0)
  })

  test("single-flight: concurrent gets on different paths fetch separately", async () => {
    const f = fakeFetch(
      { ok: true, status: 200, text: "A" },
      { ok: true, status: 200, text: "B" },
    )
    const { source } = makeSource({ fetch: f.fetch })
    expect(await Promise.all([source.get("a.md"), source.get("b.md")])).toEqual(["A", "B"])
    expect(f.calls).toHaveLength(2)
  })

  test("storage.get throwing is swallowed: get falls through to fetch", async () => {
    const { storage, map } = makeMemory("get")
    const clock = { t: 1_000_000 }
    const f = fakeFetch()
    const { source } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    expect(await source.get("p.md")).toBe("TEXT")
    expect(f.calls).toHaveLength(1)
    expect(map.get(KEY)).toEqual({ text: "TEXT", fetchedAt: 1_000_000 })
  })

  test("storage.get throwing with a failed fetch returns undefined without throwing", async () => {
    const { storage } = makeMemory("get")
    const f = fakeFetch({ ok: false, status: 404 })
    const { source } = makeSource({ storage, fetch: f.fetch })

    expect(await source.get("p.md")).toBeUndefined()
    expect(await source.status("p.md")).toEqual({ state: "error", error: "HTTP 404" })
  })

  test("storage.set throwing is swallowed and get still returns text", async () => {
    const { storage } = makeMemory("set")
    const clock = { t: 1_000_000 }
    const f = fakeFetch()
    const { source } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    expect(await source.get("p.md")).toBe("TEXT")
    expect(await source.get("p.md")).toBe("TEXT")
    expect(f.calls).toHaveLength(1)
  })

  test("malformed stored values are treated as missing", async () => {
    const malformed: unknown[] = [
      "garbage",
      42,
      null,
      [],
      {},
      { text: "x" },
      { text: 42, fetchedAt: 1 },
      { text: "x", fetchedAt: "y" },
      { text: "x", fetchedAt: NaN },
    ]
    for (const value of malformed) {
      const { storage, map } = makeMemory()
      map.set(KEY, value)
      const clock = { t: 1_000_000 }
      const f = fakeFetch({ ok: true, status: 200, text: "FRESH" })
      const { source } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

      expect(await source.status("p.md")).toEqual({ state: "missing" })
      expect(await source.get("p.md")).toBe("FRESH")
      expect(f.calls).toHaveLength(1)
      expect(map.get(KEY)).toEqual({ text: "FRESH", fetchedAt: 1_000_000 })
    }
  })

  test("uses global fetch with a signal when options.fetch is omitted", async () => {
    const original = globalThis.fetch
    const calls: Array<{ url: string; init: RequestInit | undefined }> = []
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? undefined })
      return new Response("GLOBAL TEXT", { status: 200 })
    }) as unknown as typeof fetch
    try {
      const { source } = makeSource()
      expect(await source.get("a b.md")).toBe("GLOBAL TEXT")
    } finally {
      globalThis.fetch = original
    }
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe("https://raw.githubusercontent.com/togg53192-cmd/jailbreaks/main/a%20b.md")
    expect(calls[0]!.init?.signal).toBeInstanceOf(AbortSignal)
  })
})

describe("Source.refresh", () => {
  test("refresh on a fresh cache clears everything and fetches again", async () => {
    const { storage, map } = makeMemory()
    const clock = { t: 1_000_000 }
    const f = fakeFetch(
      { ok: true, status: 200, text: "OLD" },
      { ok: true, status: 200, text: "NEW" },
    )
    const { source } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    expect(await source.get("p.md")).toBe("OLD")
    clock.t += 5
    expect(await source.refresh("p.md")).toEqual({ file: "p.md", ok: true })
    expect(f.calls).toHaveLength(2)
    expect(map.get(KEY)).toEqual({ text: "NEW", fetchedAt: clock.t })
    expect(await source.get("p.md")).toBe("NEW")
    expect(f.calls).toHaveLength(2)
  })

  test("refresh clears cooldown and lastError after a failed get", async () => {
    const { storage, map } = makeMemory()
    const clock = { t: 1_000_000 }
    const f = fakeFetch(
      { ok: true, status: 200, text: "OLD" },
      { ok: false, status: 404 },
      { ok: true, status: 200, text: "NEW" },
    )
    const { source, logs } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    expect(await source.get("p.md")).toBe("OLD")
    clock.t += CONFIG.ttlMs
    expect(await source.get("p.md")).toBe("OLD")
    expect(logs).toHaveLength(1)
    expect(await source.status("p.md")).toEqual({ state: "stale", fetchedAt: 1_000_000, bytes: 3 })

    clock.t += 1_000
    expect(await source.refresh("p.md")).toEqual({ file: "p.md", ok: true })
    expect(f.calls).toHaveLength(3)
    expect(map.get(KEY)).toEqual({ text: "NEW", fetchedAt: clock.t })
    expect(await source.status("p.md")).toEqual({ state: "fresh", fetchedAt: clock.t, bytes: 3 })
  })

  test("refresh removes the storage key before fetching and reports failures", async () => {
    const { storage, map } = makeMemory()
    const clock = { t: 1_000_000 }
    let keyPresentDuringFetch: boolean | undefined
    const f = fakeFetch(
      { ok: true, status: 200, text: "OLD" },
      async (_url: string, _init: { signal: AbortSignal }) => {
        keyPresentDuringFetch = map.has(KEY)
        return { ok: false, status: 500, text: async () => "" }
      },
    )
    const { source, logs } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    expect(await source.get("p.md")).toBe("OLD")
    expect(await source.refresh("p.md")).toEqual({ file: "p.md", ok: false, error: "HTTP 500" })
    expect(keyPresentDuringFetch).toBe(false)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain("HTTP 500")
    // stale entry was cleared: cooldown call returns undefined without fetching
    expect(await source.get("p.md")).toBeUndefined()
    expect(f.calls).toHaveLength(2)
    expect(await source.status("p.md")).toEqual({ state: "error", error: "HTTP 500" })
  })

  test("refresh on a missing path reports timeout failures", async () => {
    const f = fakeFetch(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise<FetchResult>((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")))
        }),
    )
    const { source } = makeSource({ config: { fetchTimeoutMs: 10 }, fetch: f.fetch })
    expect(await source.refresh("p.md")).toEqual({ file: "p.md", ok: false, error: "timeout" })
  })

  test("storage.remove throwing during refresh is swallowed", async () => {
    const { storage } = makeMemory("remove")
    const clock = { t: 1_000_000 }
    const f = fakeFetch(
      { ok: true, status: 200, text: "OLD" },
      { ok: true, status: 200, text: "NEW" },
    )
    const { source } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    expect(await source.get("p.md")).toBe("OLD")
    expect(await source.refresh("p.md")).toEqual({ file: "p.md", ok: true })
    expect(f.calls).toHaveLength(2)
  })
})

describe("Source.status", () => {
  test("reports missing without fetching", async () => {
    const f = fakeFetch()
    const { source } = makeSource({ storage: makeMemory().storage, fetch: f.fetch })
    expect(await source.status("p.md")).toEqual({ state: "missing" })
    expect(f.calls).toHaveLength(0)
  })

  test("hydrates from storage and computes UTF-8 byte length", async () => {
    const { storage, map } = makeMemory()
    map.set(KEY, { text: "héllo", fetchedAt: 1_000_000 })
    const clock = { t: 1_000_000 }
    const f = fakeFetch()
    const { source } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    expect(await source.status("p.md")).toEqual({ state: "fresh", fetchedAt: 1_000_000, bytes: 6 })
    clock.t += CONFIG.ttlMs
    expect(await source.status("p.md")).toEqual({ state: "stale", fetchedAt: 1_000_000, bytes: 6 })
    expect(f.calls).toHaveLength(0)
  })

  test("lastError with a stale entry still reports the stale entry", async () => {
    const { storage } = makeMemory()
    const clock = { t: 1_000_000 }
    const f = fakeFetch(
      { ok: true, status: 200, text: "STALE" },
      { ok: false, status: 404 },
    )
    const { source } = makeSource({ storage, fetch: f.fetch, now: () => clock.t })

    await source.get("p.md")
    clock.t += CONFIG.ttlMs
    await source.get("p.md")
    expect(await source.status("p.md")).toEqual({ state: "stale", fetchedAt: 1_000_000, bytes: 5 })
  })
})
