import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

type Phase = "idle" | "loading" | "ready" | "error"
type StatusPayload = { lines?: string[] }

export default plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout")
  const Server = ctx.GetService("Server")
  const changed = ctx.CreateSignal()
  let state: { phase: Phase; sessionId: string; lines: string[]; error: string; attempt: number } =
    { phase: "idle", sessionId: "", lines: [], error: "", attempt: 0 }

  function errorText(err: unknown): string {
    if (typeof err === "object" && err !== null) {
      const message = (err as { message?: unknown }).message
      if (typeof message === "string" && message.length > 0) return message
    }
    return String(err)
  }

  function load(sessionId: string, refresh: boolean) {
    const attempt = ++state.attempt
    state = { phase: "loading", sessionId, lines: state.lines, error: "", attempt }
    changed.Fire()
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<StatusPayload>("jailbreaks", refresh ? "refresh" : "status", { sessionID: sessionId })
        if (state.attempt !== attempt) return
        if (res.ok && res.json && Array.isArray(res.json.lines)) {
          state = { phase: "ready", sessionId, lines: res.json.lines, error: "", attempt }
        } else {
          state = { phase: "error", sessionId, lines: [], error: res.error ?? (res.ok ? "Unexpected response" : `HTTP ${res.status}`), attempt }
        }
      } catch (err) {
        if (state.attempt !== attempt) return
        state = { phase: "error", sessionId, lines: [], error: errorText(err), attempt }
      }
      changed.Fire()
    })
  }

  ctx.AddCommand({
    id: "panel",
    title: "Jailbreaks: Toggle panel",
    description: "Show the jailbreak prompt mapped to this session's model",
    bind: "mod+shift+j",
    run: () => Layout.TogglePanel("main"),
  })

  ctx.AddPanel({
    id: "main",
    title: "Jailbreaks",
    description: "Model → jailbreak prompt mapping and cache state",
    onFocus: (props) => load(props.sessionId, false),
    render: (view, props) => {
      const s = state
      if (s.sessionId !== props.sessionId) load(props.sessionId, false)
      return view.Memo("jailbreaks.panel", `${props.sessionId}:${s.attempt}:${s.phase}:${changed.Version()}`, () =>
        ui.col({ w: "full", pad: 16, gap: 12, fill: "bg-base" }, [
          ui.text("Jailbreaks", { size: 13, weight: "semibold" }),
          ...(s.phase === "loading" ? [ui.text("Loading…", { size: 12, color: "text-weak" })] : []),
          ...(s.phase === "error" ? [ui.text(s.error, { size: 12, color: "status-danger" })] : []),
          ...(s.phase === "ready" ? s.lines.map((line) => ui.text(line, { size: 12, color: "text-base" })) : []),
          ui.row({ gap: 8 }, [
            ui.button({ text: "Refresh", size: "small", disabled: s.phase === "loading", onPress: view.Handler(() => load(props.sessionId, true)) }),
          ]),
        ]),
      )
    },
  })
})
