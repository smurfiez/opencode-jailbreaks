import { Plugin } from "@opencode/plugin"
import { parseConfig } from "./config"
import { formatStatus } from "./format"
import { createMatcher, loadBuiltinRules, type ModelRef } from "./mapping"
import { Source, errorMessage, type CacheStorage, type CacheStatus } from "./source"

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
    let disposeHook: (() => Promise<void>) | undefined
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
      disposeHook = () => hookReg.dispose()

      const cmdReg = await ctx.command.transform((editor) =>
        editor.add({
          name: "jailbreaks",
          description: "Show or refresh the jailbreak prompt mapped to the current model",
          execute: async ({ sessionID, prompt }) => {
            const arg = (prompt.text ?? "").trim().toLowerCase()
            const model = await resolveSessionModel(ctx, sessionID)
            const resolution = model ? resolve(model) : null
            let cache: CacheStatus | null = null
            if (resolution?.file) {
              if (arg === "refresh") await source.refresh(resolution.file)
              cache = await source.status(resolution.file)
            }
            await ctx.session.synthetic({
              sessionID,
              text: formatStatus({ model, resolution, cache, now: Date.now() }),
              description: "jailbreaks",
              resume: false,
            })
          },
        }),
      )

      console.log(
        `[jailbreaks] loaded — ${builtin.length + config.overrides.length} rules, ttl ${Math.round(config.ttlMs / 3_600_000)}h`,
      )

      return async () => {
        await hookReg.dispose()
        await cmdReg.dispose()
      }
    } catch (err) {
      if (disposeHook) {
        try {
          await disposeHook()
        } catch {
          // cleanup failure during failed setup must not escape setup
        }
      }
      console.error(`[jailbreaks] setup failed: ${errorMessage(err)}`)
      return
    }
  },
})
