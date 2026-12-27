import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { createMemo, Show } from "solid-js"
import { parseConfig } from "./config"
import { createMatcher, loadBuiltinRules } from "./mapping"
import { Jailbreaks } from "./rpc"
import { badgeLabel, refreshToast, statusDialogMessage } from "./tui-logic"

export default Plugin.define({
  id: "jailbreaks.tui",
  async setup(context) {
    const rpc = context.client.rpc(Jailbreaks)
    const overrides = parseConfig(context.options).overrides
    const resolve = createMatcher(overrides, loadBuiltinRules())
    const query = () => {
      const m = context.ui.model.current()
      return m ? { providerID: m.providerID, modelID: m.modelID } : {}
    }
    const openStatus = async () => {
      try {
        const res = await rpc.status(query())
        await context.ui.dialog.alert({
          title: "Jailbreaks",
          message: statusDialogMessage(res),
        })
      } catch (err) {
        const message = "Status failed: " + (err instanceof Error ? err.message : String(err))
        context.ui.toast.show({ title: "Jailbreaks", message, variant: "error" })
      }
    }
    const refresh = async () => {
      try {
        const res = await rpc.refresh(query())
        context.ui.toast.show({ title: "Jailbreaks", ...refreshToast(res) })
      } catch (err) {
        const message = "Refresh failed: " + (err instanceof Error ? err.message : String(err))
        context.ui.toast.show({ title: "Jailbreaks", message, variant: "error" })
      }
    }
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "jailbreaks.status",
          title: "Jailbreaks: Show status",
          group: "Jailbreaks",
          palette: true,
          run: openStatus,
        },
        {
          id: "jailbreaks.refresh",
          title: "Jailbreaks: Refresh prompt",
          group: "Jailbreaks",
          palette: true,
          run: refresh,
        },
      ],
    }))
    function Badge() {
      const pluginContext = usePlugin()
      const label = createMemo(() => badgeLabel(pluginContext.ui.model.current(), resolve))
      return (
        <Show when={label()}>
          {(l) => <text fg={pluginContext.theme.text.weak}>{l()}</text>}
        </Show>
      )
    }
    const unregister = context.ui.slot({ append: "prompt.footer.status", render: () => <Badge /> })
    return () => unregister()
  },
})
