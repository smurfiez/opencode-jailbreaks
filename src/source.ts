import type { Config } from "./config"

export interface CacheStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
}

export type Fetcher = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>

export interface CacheStatus {
  state: "fresh" | "stale" | "missing" | "error"
  fetchedAt?: number
  bytes?: number
  error?: string
}

export interface SourceOptions {
  config: Pick<Config, "ttlMs" | "failureCooldownMs" | "fetchTimeoutMs" | "repo" | "branch">
  storage?: CacheStorage
  fetch?: Fetcher
  now?: () => number
  log?: (message: string) => void
}

interface CacheEntry {
  text: string
  fetchedAt: number
}

const encoder = new TextEncoder()

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment)
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29")
}

function parseEntry(value: unknown): CacheEntry | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const v = value as Record<string, unknown>
  if (typeof v.text !== "string") return undefined
  if (typeof v.fetchedAt !== "number" || !Number.isFinite(v.fetchedAt)) return undefined
  return { text: v.text, fetchedAt: v.fetchedAt }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  const text = String(err)
  return text || "error"
}

export class Source {
  private readonly config: SourceOptions["config"]
  private readonly storage?: CacheStorage
  private readonly fetch: Fetcher
  private readonly now: () => number
  private readonly log: (message: string) => void
  private readonly memory = new Map<string, CacheEntry>()
  private readonly hydrated = new Set<string>()
  private readonly inflight = new Map<string, Promise<string | undefined>>()
  private readonly failedAt = new Map<string, number>()
  private readonly lastError = new Map<string, string>()

  constructor(options: SourceOptions) {
    this.config = options.config
    this.storage = options.storage
    this.fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init))
    this.now = options.now ?? Date.now
    this.log = options.log ?? ((message) => console.error(message))
  }

  urlFor(path: string): string {
    const encoded = path.split("/").map(encodeSegment).join("/")
    return `https://raw.githubusercontent.com/${this.config.repo}/${this.config.branch}/${encoded}`
  }

  private keyFor(path: string): string {
    return `cache:v1:${this.config.repo}@${this.config.branch}:${path}`
  }

  private async hydrate(path: string): Promise<CacheEntry | undefined> {
    const cached = this.memory.get(path)
    if (cached) return cached
    if (this.hydrated.has(path) || !this.storage) return undefined
    this.hydrated.add(path)
    try {
      const entry = parseEntry(await this.storage.get(this.keyFor(path)))
      if (entry) {
        this.memory.set(path, entry)
        return entry
      }
    } catch {
      // storage failures must never break a model call
    }
    return undefined
  }

  get(path: string): Promise<string | undefined> {
    const existing = this.inflight.get(path)
    if (existing) return existing
    let promise: Promise<string | undefined>
    promise = this.load(path).finally(() => {
      if (this.inflight.get(path) === promise) this.inflight.delete(path)
    })
    this.inflight.set(path, promise)
    return promise
  }

  private async load(path: string): Promise<string | undefined> {
    const entry = await this.hydrate(path)
    const now = this.now()
    if (entry && now - entry.fetchedAt < this.config.ttlMs) return entry.text

    const failedAt = this.failedAt.get(path)
    if (failedAt !== undefined && now - failedAt < this.config.failureCooldownMs) {
      return entry?.text
    }

    const result = await this.fetchText(this.urlFor(path))
    if (!result.ok) {
      const hadError = this.lastError.has(path)
      this.failedAt.set(path, this.now())
      this.lastError.set(path, result.error)
      if (!hadError) this.log(`[jailbreaks] ${path}: ${result.error}`)
      return entry?.text
    }

    const fetchedAt = this.now()
    const fresh: CacheEntry = { text: result.text, fetchedAt }
    this.memory.set(path, fresh)
    this.hydrated.add(path)
    this.failedAt.delete(path)
    this.lastError.delete(path)
    await this.persist(path, fresh)
    return fresh.text
  }

  private async fetchText(
    url: string,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new Error("timeout"))
      }, this.config.fetchTimeoutMs)
    })
    const work = (async () => {
      const response = await this.fetch(url, { signal: controller.signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return response.text()
    })()
    // If the timeout wins the race, the aborted fetch may still reject later.
    work.catch(() => {})
    try {
      const text = await Promise.race([work, timeout])
      return { ok: true, text }
    } catch (err) {
      return { ok: false, error: errorMessage(err) }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  private async persist(path: string, entry: CacheEntry): Promise<void> {
    if (!this.storage) return
    try {
      await this.storage.set(this.keyFor(path), entry)
    } catch {
      // storage failures must never break a model call
    }
  }

  async refresh(path: string): Promise<{ file: string; ok: boolean; error?: string }> {
    this.memory.delete(path)
    this.failedAt.delete(path)
    this.lastError.delete(path)
    this.inflight.delete(path)
    if (this.storage) {
      try {
        await this.storage.remove(this.keyFor(path))
      } catch {
        // storage failures must never break a refresh
      }
    }
    const text = await this.get(path)
    const error = this.lastError.get(path)
    return error === undefined
      ? { file: path, ok: text !== undefined }
      : { file: path, ok: text !== undefined, error }
  }

  async status(path: string): Promise<CacheStatus> {
    const entry = await this.hydrate(path)
    if (!entry) {
      const error = this.lastError.get(path)
      return error === undefined ? { state: "missing" } : { state: "error", error }
    }
    const age = this.now() - entry.fetchedAt
    const state = age < this.config.ttlMs ? "fresh" : "stale"
    return {
      state,
      fetchedAt: entry.fetchedAt,
      bytes: encoder.encode(entry.text).length,
    }
  }
}
