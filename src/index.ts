import { Plugin } from "@opencode/plugin"
import type { RpcRegistration } from "@opencode/plugin/promise/rpc"
import { parseConfig } from "./config"
import { createMatcher, loadBuiltinRules, type ModelRef } from "./mapping"
import { Jailbreaks } from "./rpc"
import { Source, errorMessage, type CacheStorage } from "./source"
import { buildStatus, refreshStatus, type StatusDeps, type StatusQuery } from "./status"

export interface ModelSourceCtx {
  session: {
    get(input: { sessionID: string }): Promise<{
      model?: { providerID: string; id: string } | null
      agent?: string | null
    }>
  }
  agent: {
    get(input: { agentID: string }): Promise<{
      data?: { model?: { providerID: string; id: string } | null }
    }>
  }
  model: {
    default(): Promise<{
      data?: { providerID: string; id: string; modelID?: string } | null
    }>
  }
}

function asModelRef(
  model: { providerID?: unknown; id?: unknown; modelID?: unknown } | null | undefined,
): ModelRef | null {
  if (!model) return null
  const providerID = typeof model.providerID === "string" ? model.providerID : ""
  const id =
    typeof model.id === "string" && model.id.length > 0
      ? model.id
      : typeof model.modelID === "string"
        ? model.modelID
        : ""
  if (providerID.length === 0 || id.length === 0) return null
  return { providerID, id }
}

export async function resolveSessionModel(
  ctx: ModelSourceCtx,
  sessionID: string,
): Promise<ModelRef | null> {
  try {
    const session = await ctx.session.get({ sessionID })
    const fromSession = asModelRef(session?.model)
    if (fromSession) return fromSession
    if (session?.agent) {
      try {
        const agent = await ctx.agent.get({ agentID: session.agent })
        const fromAgent = asModelRef(agent?.data?.model)
        if (fromAgent) return fromAgent
      } catch {
        // fall through to the default model
      }
    }
  } catch {
    // fall through to the default model
  }

  try {
    const result = await ctx.model.default()
    const fromDefault = asModelRef(result?.data)
    if (fromDefault) return fromDefault
  } catch {
    // no model resolved
  }

  return null
}

export default Plugin.define({
  id: "jailbreaks",
  async setup(ctx: Plugin.Context) {
    const config = parseConfig(ctx.options)
    const disposers: Array<{ name: string; dispose: () => Promise<void> | void }> = []
    const disposeAll = async () => {
      for (const entry of disposers.splice(0).reverse()) {
        try {
          await entry.dispose()
        } catch (err) {
          console.error(`[jailbreaks] failed to dispose ${entry.name}: ${errorMessage(err)}`)
        }
      }
    }

    try {
      const builtin = loadBuiltinRules()
      const resolve = createMatcher(config.overrides, builtin)
      const storage: CacheStorage = {
        get: (key) => ctx.storage.get(key),
        // ctx.storage stores JSON values; Source only writes { text, fetchedAt } JSON entries.
        set: (key, value) => ctx.storage.set(key, value as Parameters<typeof ctx.storage.set>[1]),
        remove: (key) => ctx.storage.remove(key),
      }
      const source = new Source({
        config,
        storage,
        log: (message) => console.error(message),
      })
      const deps: StatusDeps = {
        resolve,
        source,
        resolveSessionModel: (sessionID) => resolveSessionModel(ctx, sessionID),
        now: () => Date.now(),
      }

      const hookReg = await ctx.session.hook("context", async (event) => {
        if (config.disabled) return
        try {
          const resolution = resolve({ providerID: event.model.providerID, id: event.model.id })
          if (!resolution?.file) return
          const text = await source.get(resolution.file)
          if (text) event.system.push({ type: "text", text })
        } catch (err) {
          console.error(`[jailbreaks] context hook failed: ${errorMessage(err)}`)
        }
      })
      disposers.push({ name: "hook", dispose: () => hookReg.dispose() })

      const cmdReg = await ctx.command.transform((editor) =>
        editor.add({
          name: "jailbreaks",
          description: "Show or refresh the jailbreak prompt mapped to the current model",
          execute: async ({ sessionID, prompt }) => {
            const arg = (prompt.text ?? "").trim().toLowerCase()
            const query: StatusQuery = { sessionID }
            const status =
              arg === "refresh"
                ? await refreshStatus(query, deps)
                : await buildStatus(query, deps)
            await ctx.session.synthetic({
              sessionID,
              text: status.lines.join("\n"),
              description: "jailbreaks",
              resume: false,
            })
          },
        }),
      )
      disposers.push({ name: "command", dispose: () => cmdReg.dispose() })

      let rpcReg: RpcRegistration<typeof Jailbreaks> | undefined
      const reg = await ctx.rpc.register(Jailbreaks, {
        status: async (input) => buildStatus((input ?? {}) as StatusQuery, deps),
        refresh: async (input) => {
          const status = await refreshStatus((input ?? {}) as StatusQuery, deps)
          if (status.file && rpcReg) await rpcReg.events.emit("refreshed", { file: status.file })
          return status
        },
      })
      rpcReg = reg
      disposers.push({ name: "rpc", dispose: () => reg.dispose() })

      console.log(
        `[jailbreaks] loaded — ${builtin.length + config.overrides.length} rules, ttl ${Math.round(config.ttlMs / 3_600_000)}h`,
      )

      return async () => {
        await disposeAll()
      }
    } catch (err) {
      await disposeAll()
      console.error(`[jailbreaks] setup failed: ${errorMessage(err)}`)
      return
    }
  },
})
