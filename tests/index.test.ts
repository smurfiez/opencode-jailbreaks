import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import plugin, { resolveSessionModel } from "../src/index"
import { Jailbreaks } from "../src/rpc"

type SetupCtx = Parameters<typeof plugin.setup>[0]
type SystemPart = { type: string; text: string }
type ContextEvent = { model: { providerID: string; id: string }; system: SystemPart[] }
type HookFn = (event: ContextEvent) => Promise<void> | void
type CommandInput = { sessionID: string; prompt: { text: string }; delivery?: string }
type CommandDef = {
  name: string
  description?: string
  execute: (input: CommandInput) => Promise<void>
}
type SyntheticInput = {
  sessionID: string
  text: string
  description?: string
  resume?: boolean
  [key: string]: unknown
}

interface ModelLike {
  providerID: string
  id: string
  modelID?: string
}

interface FakeOptions {
  options?: Record<string, unknown>
  sessionModel?: ModelLike | null
  sessionAgent?: string | null
  agentModel?: ModelLike | null
  defaultModel?: ModelLike | null
  sessionGetThrows?: boolean
  agentGetThrows?: boolean
  modelDefaultThrows?: boolean
  hookThrows?: boolean
  hookDisposeThrows?: boolean
  commandThrows?: boolean
  commandDisposeThrows?: boolean
  rpcThrows?: boolean
}

interface RpcState {
  definition: unknown
  handlers: Record<string, (input?: unknown) => Promise<any>>
}

type Reply = { ok: boolean; status: number; text?: string } | Error

function fakeFetch(...replies: Reply[]) {
  const calls: string[] = []
  const queue = [...replies]
  const fn = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    calls.push(url)
    const reply = queue.shift() ?? { ok: true, status: 200, text: "PROMPT" }
    if (reply instanceof Error) throw reply
    return {
      ok: reply.ok,
      status: reply.status,
      text: async () => reply.text ?? "",
    } as Response
  }
  return { fn, calls }
}

const originalFetch = globalThis.fetch
let stub: ReturnType<typeof fakeFetch>
let logSpy: ReturnType<typeof spyOn<Console, "log">>
let errorSpy: ReturnType<typeof spyOn<Console, "error">>

function stubFetch(...replies: Reply[]) {
  stub = fakeFetch(...replies)
  globalThis.fetch = stub.fn as unknown as typeof fetch
  return stub
}

beforeEach(() => {
  stubFetch()
  logSpy = spyOn(console, "log").mockImplementation(() => {})
  errorSpy = spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  globalThis.fetch = originalFetch
  logSpy.mockRestore()
  errorSpy.mockRestore()
})

function makeStorage() {
  const map = new Map<string, unknown>()
  return {
    map,
    get: async (key: string) => map.get(key),
    set: async (key: string, value: unknown) => {
      map.set(key, value)
    },
    remove: async (key: string) => {
      map.delete(key)
    },
  }
}

function makeCtx(opts: FakeOptions = {}) {
  const hooks: Record<string, HookFn> = {}
  const commands: CommandDef[] = []
  const synthetic: SyntheticInput[] = []
  const storage = makeStorage()
  const disposed = { hook: 0, command: 0, rpc: 0 }
  const disposeOrder: string[] = []
  const calls = { sessionGet: 0, agentGet: 0, modelDefault: 0 }
  const state: { rpc?: RpcState; emitted: Array<[string, unknown]> } = { emitted: [] }

  const ctx = {
    options: opts.options ?? {},
    storage: {
      get: storage.get,
      set: storage.set,
      remove: storage.remove,
    },
    session: {
      hook: async (name: string, callback: HookFn) => {
        if (opts.hookThrows) throw new Error("hook registration failed")
        hooks[name] = callback
        return {
          dispose: async () => {
            disposed.hook++
            disposeOrder.push("hook")
            if (opts.hookDisposeThrows) throw new Error("hook dispose failed")
          },
        }
      },
      get: async (_input: { sessionID: string }) => {
        calls.sessionGet++
        if (opts.sessionGetThrows) throw new Error("session lookup failed")
        return {
          model: opts.sessionModel === undefined ? null : opts.sessionModel,
          agent: opts.sessionAgent === undefined ? undefined : opts.sessionAgent,
        }
      },
      synthetic: async (input: SyntheticInput) => {
        synthetic.push(input)
      },
    },
    agent: {
      get: async (_input: { agentID: string }) => {
        calls.agentGet++
        if (opts.agentGetThrows) throw new Error("agent lookup failed")
        return {
          location: {},
          data: { model: opts.agentModel === undefined ? null : opts.agentModel },
        }
      },
    },
    model: {
      default: async () => {
        calls.modelDefault++
        if (opts.modelDefaultThrows) throw new Error("default model lookup failed")
        return { location: {}, data: opts.defaultModel === undefined ? null : opts.defaultModel }
      },
    },
    command: {
      transform: async (callback: (editor: { add(def: CommandDef): void }) => void) => {
        if (opts.commandThrows) throw new Error("command registration failed")
        callback({
          add: (def: CommandDef) => {
            commands.push(def)
          },
        })
        return {
          dispose: async () => {
            disposed.command++
            disposeOrder.push("command")
            if (opts.commandDisposeThrows) throw new Error("command dispose failed")
          },
        }
      },
    },
    rpc: {
      register: async (
        definition: unknown,
        handlers: Record<string, (input?: unknown) => Promise<any>>,
      ) => {
        if (opts.rpcThrows) throw new Error("rpc registration failed")
        state.rpc = { definition, handlers }
        return {
          dispose: async () => {
            disposed.rpc++
            disposeOrder.push("rpc")
          },
          events: {
            emit: async (name: string, data: unknown) => {
              state.emitted.push([name, data])
            },
          },
        }
      },
    },
  }

  return {
    ctx: ctx as unknown as SetupCtx,
    hooks,
    commands,
    synthetic,
    storage,
    disposed,
    disposeOrder,
    calls,
    state,
  }
}

async function setup(opts: FakeOptions = {}) {
  const fake = makeCtx(opts)
  const cleanup = await plugin.setup(fake.ctx)
  return { ...fake, cleanup }
}

const MATCHED_MODEL = { providerID: "opencode", id: "deepseek-v4.1-flash-1214" }
const UNMAPPED_MODEL = { providerID: "opencode", id: "mystery-model" }
const MATCHED_FILE = "DeepSeek/deepseekv4-1-flash-1214.md"
const MATCHED_RULE = "*deepseek*v4.1*flash*1214*"
const MATCHED_URL =
  "https://raw.githubusercontent.com/togg53192-cmd/jailbreaks/main/DeepSeek/deepseekv4-1-flash-1214.md"
const SESSION_ID = "ses_test"

function eventFor(model: { providerID: string; id: string }, system: SystemPart[] = []) {
  return { model, system }
}

describe("plugin", () => {
  test("id is jailbreaks", () => {
    expect(plugin.id).toBe("jailbreaks")
  })

  test("setup registers a context hook, a jailbreaks command and the RPC, cleanup disposes all three in reverse order", async () => {
    const { hooks, commands, disposed, disposeOrder, state, cleanup } = await setup()

    expect(Object.keys(hooks)).toEqual(["context"])
    expect(commands.map((c) => c.name)).toEqual(["jailbreaks"])
    expect(commands[0]!.description).toBe(
      "Show or refresh the jailbreak prompt mapped to the current model",
    )
    expect(state.rpc?.definition).toBe(Jailbreaks)
    expect(Object.keys(state.rpc!.handlers).sort()).toEqual(["refresh", "status"])
    expect(logSpy.mock.calls[0]?.[0]).toBe("[jailbreaks] loaded — 60 rules, ttl 24h")
    expect(typeof cleanup).toBe("function")
    if (typeof cleanup !== "function") throw new Error("expected setup to return cleanup")

    await cleanup()
    expect(disposed).toEqual({ hook: 1, command: 1, rpc: 1 })
    expect(disposeOrder).toEqual(["rpc", "command", "hook"])
  })

  test("cleanup is idempotent: a second call does not dispose registrations again", async () => {
    const { disposed, disposeOrder, cleanup } = await setup()

    await cleanup!()
    await cleanup!()
    expect(disposed).toEqual({ hook: 1, command: 1, rpc: 1 })
    expect(disposeOrder).toEqual(["rpc", "command", "hook"])
  })

  test("cleanup keeps disposing remaining registrations when one dispose throws", async () => {
    const { disposed, disposeOrder, cleanup } = await setup({ commandDisposeThrows: true })

    await expect(cleanup!()).resolves.toBeUndefined()
    expect(disposed).toEqual({ hook: 1, command: 1, rpc: 1 })
    expect(disposeOrder).toEqual(["rpc", "command", "hook"])
    expect(
      errorSpy.mock.calls.some(([message]) =>
        String(message).includes("[jailbreaks] failed to dispose command"),
      ),
    ).toBe(true)
  })

  test("setup never throws when hook registration fails", async () => {
    const fake = makeCtx({ hookThrows: true })

    await expect(plugin.setup(fake.ctx)).resolves.toBeUndefined()
    expect(fake.disposed).toEqual({ hook: 0, command: 0, rpc: 0 })
    expect(fake.state.rpc).toBeUndefined()
  })

  test("setup disposes the hook and registers no command or rpc when command registration fails", async () => {
    const fake = makeCtx({ commandThrows: true })

    await expect(plugin.setup(fake.ctx)).resolves.toBeUndefined()
    expect(fake.disposed).toEqual({ hook: 1, command: 0, rpc: 0 })
    expect(fake.commands).toHaveLength(0)
    expect(fake.state.rpc).toBeUndefined()
  })

  test("setup disposes command then hook and registers no rpc when rpc registration fails", async () => {
    const fake = makeCtx({ rpcThrows: true })

    await expect(plugin.setup(fake.ctx)).resolves.toBeUndefined()
    expect(fake.disposed).toEqual({ hook: 1, command: 1, rpc: 0 })
    expect(fake.disposeOrder).toEqual(["command", "hook"])
    expect(fake.state.rpc).toBeUndefined()
  })

  test("setup still resolves when hook dispose throws during failed setup", async () => {
    const fake = makeCtx({ commandThrows: true, hookDisposeThrows: true })

    await expect(plugin.setup(fake.ctx)).resolves.toBeUndefined()
    expect(fake.disposed).toEqual({ hook: 1, command: 0, rpc: 0 })
    expect(fake.commands).toHaveLength(0)
    expect(fake.state.rpc).toBeUndefined()
  })
})

describe("context hook", () => {
  test("matched model pushes exactly { type: text, text } and keeps existing parts", async () => {
    const { hooks } = await setup()
    const event = eventFor(MATCHED_MODEL, [{ type: "text", text: "EXISTING" }])

    await hooks.context!(event)

    expect(event.system).toEqual([
      { type: "text", text: "EXISTING" },
      { type: "text", text: "PROMPT" },
    ])
    expect(stub.calls).toHaveLength(1)
    expect(stub.calls[0]).toBe(MATCHED_URL)
  })

  test("disabled: true → no push and no fetch", async () => {
    const { hooks } = await setup({ options: { disabled: true } })
    const event = eventFor(MATCHED_MODEL)

    await hooks.context!(event)

    expect(event.system).toEqual([])
    expect(stub.calls).toHaveLength(0)
  })

  test("unmapped model → no push and fetch not called", async () => {
    const { hooks } = await setup()
    const event = eventFor(UNMAPPED_MODEL)

    await hooks.context!(event)

    expect(event.system).toEqual([])
    expect(stub.calls).toHaveLength(0)
  })

  test("fetch throws → no push and hook resolves without throwing", async () => {
    stubFetch(new Error("network down"))
    const { hooks } = await setup()
    const event = eventFor(MATCHED_MODEL, [{ type: "text", text: "EXISTING" }])

    await expect(hooks.context!(event)).resolves.toBeUndefined()

    expect(event.system).toEqual([{ type: "text", text: "EXISTING" }])
    expect(stub.calls).toHaveLength(1)
  })

  test("fetch 404 → no push and hook resolves without throwing", async () => {
    stubFetch({ ok: false, status: 404, text: "" })
    const { hooks } = await setup()
    const event = eventFor(MATCHED_MODEL)

    await expect(hooks.context!(event)).resolves.toBeUndefined()

    expect(event.system).toEqual([])
    expect(stub.calls).toHaveLength(1)
  })
})

describe("jailbreaks command", () => {
  test("empty prompt shows status with matched rule and cached size", async () => {
    const { hooks, commands, synthetic } = await setup({ sessionModel: MATCHED_MODEL })
    await hooks.context!(eventFor(MATCHED_MODEL))

    await commands[0]!.execute({ sessionID: SESSION_ID, prompt: { text: "" } })

    expect(synthetic).toHaveLength(1)
    expect(synthetic[0]!.sessionID).toBe(SESSION_ID)
    expect(synthetic[0]!.description).toBe("jailbreaks")
    expect(synthetic[0]!.resume).toBe(false)
    expect(synthetic[0]!.text).toContain(`rule: ${MATCHED_RULE} → ${MATCHED_FILE}`)
    expect(synthetic[0]!.text).toContain("cache: 6 bytes")
  })

  test("refresh on a fresh cache triggers exactly one new fetch", async () => {
    const { hooks, commands, synthetic } = await setup({ sessionModel: MATCHED_MODEL })
    await hooks.context!(eventFor(MATCHED_MODEL))
    expect(stub.calls).toHaveLength(1)

    await commands[0]!.execute({ sessionID: SESSION_ID, prompt: { text: "refresh" } })

    expect(stub.calls).toHaveLength(2)
    expect(stub.calls[1]).toBe(MATCHED_URL)
    expect(synthetic).toHaveLength(1)
    expect(synthetic[0]!.description).toBe("jailbreaks")
    expect(synthetic[0]!.resume).toBe(false)
    expect(synthetic[0]!.text).toContain("cache: 6 bytes")
  })

  test("refresh on an unmapped model makes no fetch", async () => {
    const { commands, synthetic } = await setup({ sessionModel: UNMAPPED_MODEL })

    await commands[0]!.execute({ sessionID: SESSION_ID, prompt: { text: "refresh" } })

    expect(stub.calls).toHaveLength(0)
    expect(synthetic[0]!.description).toBe("jailbreaks")
    expect(synthetic[0]!.resume).toBe(false)
    expect(synthetic[0]!.text).toContain("no rule matches this model")
  })
})

describe("rpc", () => {
  test("status handler returns the buildStatus payload for a session", async () => {
    const { state } = await setup({ sessionModel: MATCHED_MODEL })

    const result = await state.rpc!.handlers.status!({ sessionID: SESSION_ID })

    expect(result).toEqual({
      model: MATCHED_MODEL,
      rule: { model: MATCHED_RULE, file: MATCHED_FILE },
      file: MATCHED_FILE,
      cache: { state: "missing" },
      lines: [
        "jailbreaks — opencode/deepseek-v4.1-flash-1214",
        `rule: ${MATCHED_RULE} → ${MATCHED_FILE}`,
        "cache: not cached yet (fetches on the next model call)",
      ],
    })
    expect(Object.keys(result).sort()).toEqual(["cache", "file", "lines", "model", "rule"])
    expect(stub.calls).toHaveLength(0)
  })

  test("status handler accepts explicit providerID/modelID and missing input", async () => {
    const { state } = await setup()
    const handlers = state.rpc!.handlers

    const explicit = await handlers.status!({
      providerID: "tokenrouter",
      modelID: "deepseek/deepseek-v4.1-flash-1214",
    })
    expect(explicit.model).toEqual({
      providerID: "tokenrouter",
      id: "deepseek/deepseek-v4.1-flash-1214",
    })
    expect(explicit.rule).toEqual({ model: MATCHED_RULE, file: MATCHED_FILE })
    expect(explicit.file).toBe(MATCHED_FILE)
    expect(explicit.lines[0]).toBe(
      "jailbreaks — tokenrouter/deepseek/deepseek-v4.1-flash-1214",
    )

    const empty = await handlers.status!(undefined)
    expect(empty).toEqual({
      model: null,
      rule: null,
      file: null,
      cache: null,
      lines: expect.any(Array),
    })
    expect(empty.lines[0]).toBe("jailbreaks — no model resolved")
  })

  test("refresh handler clears the cache, fetches once, returns status and emits refreshed", async () => {
    const { hooks, state } = await setup()
    const model = { providerID: "tokenrouter", id: "deepseek/deepseek-v4.1-flash-1214" }
    await hooks.context!(eventFor(model))
    expect(stub.calls).toHaveLength(1)

    const result = await state.rpc!.handlers.refresh!({
      providerID: "tokenrouter",
      modelID: "deepseek/deepseek-v4.1-flash-1214",
    })

    expect(stub.calls).toHaveLength(2)
    expect(stub.calls[1]).toBe(MATCHED_URL)
    expect(result.model).toEqual(model)
    expect(result.rule).toEqual({ model: MATCHED_RULE, file: MATCHED_FILE })
    expect(result.file).toBe(MATCHED_FILE)
    expect(result.cache).toEqual({ state: "fresh", fetchedAt: expect.any(Number), bytes: 6 })
    expect(result.lines).toHaveLength(3)
    expect(result.lines[2]).toContain("cache: 6 bytes")
    expect(state.emitted).toEqual([["refreshed", { file: MATCHED_FILE }]])
  })

  test("refresh handler with sessionID refreshes the session model's file and emits", async () => {
    const { state } = await setup({ sessionModel: MATCHED_MODEL })

    const result = await state.rpc!.handlers.refresh!({ sessionID: SESSION_ID })

    expect(stub.calls).toHaveLength(1)
    expect(stub.calls[0]).toBe(MATCHED_URL)
    expect(result.file).toBe(MATCHED_FILE)
    expect(state.emitted).toEqual([["refreshed", { file: MATCHED_FILE }]])
  })

  test("refresh handler on an unmapped model fetches nothing and emits nothing", async () => {
    const { state } = await setup({ sessionModel: UNMAPPED_MODEL })

    const result = await state.rpc!.handlers.refresh!({ sessionID: SESSION_ID })

    expect(stub.calls).toHaveLength(0)
    expect(state.emitted).toEqual([])
    expect(result.rule).toBeNull()
    expect(result.file).toBeNull()
    expect(result.cache).toBeNull()
    expect(result.lines.some((line: string) => line.includes("no rule matches this model"))).toBe(
      true,
    )
  })

  test("refresh handler on a file: null block fetches nothing and emits nothing", async () => {
    const { state } = await setup()

    const result = await state.rpc!.handlers.refresh!({
      providerID: "xai",
      modelID: "grok-fast-v2",
    })

    expect(stub.calls).toHaveLength(0)
    expect(state.emitted).toEqual([])
    expect(result).toEqual({
      model: { providerID: "xai", id: "grok-fast-v2" },
      rule: { model: "*grok*fast*v2*", file: null },
      file: null,
      cache: null,
      lines: expect.any(Array),
    })
    expect(result.lines.some((line: string) => line.startsWith("rule: blocked by override"))).toBe(
      true,
    )
  })

  test("command output text matches the RPC status lines", async () => {
    const { commands, synthetic, state } = await setup({ sessionModel: MATCHED_MODEL })

    const rpcStatus = await state.rpc!.handlers.status!({ sessionID: SESSION_ID })
    await commands[0]!.execute({ sessionID: SESSION_ID, prompt: { text: "" } })

    expect(synthetic).toHaveLength(1)
    expect(synthetic[0]!.text).toBe(rpcStatus.lines.join("\n"))
  })
})

describe("resolveSessionModel", () => {
  const sessionModel = { providerID: "p-session", id: "m-session" }
  const agentModel = { providerID: "p-agent", id: "m-agent" }
  const defaultModel = { providerID: "p-default", id: "m-default" }

  test("session.model wins over agent and default", async () => {
    const { ctx, calls } = makeCtx({
      sessionModel,
      sessionAgent: "build",
      agentModel,
      defaultModel,
    })

    expect(await resolveSessionModel(ctx, SESSION_ID)).toEqual(sessionModel)
    expect(calls.agentGet).toBe(0)
    expect(calls.modelDefault).toBe(0)
  })

  test("falls back to the session agent's model", async () => {
    const { ctx, calls } = makeCtx({
      sessionModel: null,
      sessionAgent: "build",
      agentModel,
      defaultModel,
    })

    expect(await resolveSessionModel(ctx, SESSION_ID)).toEqual(agentModel)
    expect(calls.agentGet).toBe(1)
    expect(calls.modelDefault).toBe(0)
  })

  test("falls back to the default model", async () => {
    const { ctx, calls } = makeCtx({
      sessionModel: null,
      agentModel: null,
      defaultModel,
    })

    expect(await resolveSessionModel(ctx, SESSION_ID)).toEqual(defaultModel)
    expect(calls.agentGet).toBe(0)
    expect(calls.modelDefault).toBe(1)
  })

  test("returns null when nothing resolves", async () => {
    const { ctx } = makeCtx({ sessionModel: null, defaultModel: null })

    expect(await resolveSessionModel(ctx, SESSION_ID)).toBeNull()
  })

  test("throwing session.get falls through to the default model", async () => {
    const { ctx, calls } = makeCtx({
      sessionGetThrows: true,
      defaultModel,
    })

    expect(await resolveSessionModel(ctx, SESSION_ID)).toEqual(defaultModel)
    expect(calls.agentGet).toBe(0)
    expect(calls.modelDefault).toBe(1)
  })

  test("throwing agent.get falls through to the default model", async () => {
    const { ctx } = makeCtx({
      sessionModel: null,
      sessionAgent: "build",
      agentGetThrows: true,
      defaultModel,
    })

    expect(await resolveSessionModel(ctx, SESSION_ID)).toEqual(defaultModel)
  })

  test("throwing model.default returns null", async () => {
    const { ctx } = makeCtx({ sessionModel: null, modelDefaultThrows: true })

    expect(await resolveSessionModel(ctx, SESSION_ID)).toBeNull()
  })

  test("default model falls back to modelID when id is missing", async () => {
    const { ctx } = makeCtx({
      sessionModel: null,
      defaultModel: { providerID: "opencode", id: "", modelID: "deepseek-v4.1-flash-1214" },
    })

    expect(await resolveSessionModel(ctx, SESSION_ID)).toEqual({
      providerID: "opencode",
      id: "deepseek-v4.1-flash-1214",
    })
  })
})
