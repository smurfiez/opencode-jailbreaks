import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import pkg from "../package.json"

const root = join(import.meta.dir, "..")
const tomlText = readFileSync(join(root, "gui/plugin.toml"), "utf8")
const initText = readFileSync(join(root, "gui/init.ts"), "utf8")
const guiTsconfigText = readFileSync(join(root, "gui/tsconfig.json"), "utf8")

const manifest = Bun.TOML.parse(tomlText) as {
  id?: string
  name?: string
  version?: string
  contract?: string
  entry?: string
  capabilities?: string[]
}

describe("gui/plugin.toml", () => {
  test("parses to the expected manifest fields", () => {
    expect(manifest.id).toBe("jailbreaks")
    expect(manifest.name).toBe("Jailbreaks")
    expect(manifest.version).toBe("0.2.0")
    expect(manifest.version).toBe(pkg.version)
    expect(manifest.contract).toBe("1.22")
    expect(manifest.entry).toBe("init.ts")
  })

  test("requests server-rpc and no other capability", () => {
    expect(manifest.capabilities).toEqual(["server-rpc"])
  })

  test("raw text carries the exact manifest lines", () => {
    const lines = [
      'id = "jailbreaks"',
      'name = "Jailbreaks"',
      'version = "0.2.0"',
      'contract = "1.22"',
      'entry = "init.ts"',
      'capabilities = ["server-rpc"]',
    ]
    for (const line of lines) expect(tomlText).toContain(line)
  })
})

describe("gui/init.ts", () => {
  test("calls the jailbreaks RPC with status and refresh methods", () => {
    expect(initText).toContain('"jailbreaks"')
    expect(initText).toContain('"status"')
    expect(initText).toContain('"refresh"')
  })

  test("registers the panel command and main panel", () => {
    expect(initText).toContain('title: "Jailbreaks: Toggle panel"')
    expect(initText).toContain('bind: "mod+shift+j"')
    expect(initText).toContain('Layout.TogglePanel("main")')
    expect(initText).toContain('id: "main"')
    expect(initText).toContain('title: "Jailbreaks"')
  })

  test("does not add a slash command (the server owns /jailbreaks)", () => {
    expect(initText).not.toMatch(/\bslash\s*:/)
  })

  test("is self-contained and does not import from src/", () => {
    expect(initText).not.toMatch(/from\s+["']\.?\.?\/src\//)
  })
})

describe("gui/tsconfig.json", () => {
  test("extends the gui-experimental base config", () => {
    expect(guiTsconfigText).toContain("@opencode/plugin/gui-experimental/tsconfig.json")
  })
})

describe("package.json gui-experimental surface", () => {
  test("exports ./gui-experimental as the plugin manifest", () => {
    expect((pkg.exports as Record<string, string>)["./gui-experimental"]).toBe("./gui/plugin.toml")
  })

  test("ships the gui folder in files", () => {
    expect(pkg.files).toContain("gui")
  })

  test("defines the typecheck:gui script", () => {
    expect((pkg.scripts as Record<string, string>)["typecheck:gui"]).toBe(
      "tsc --noEmit -p gui/tsconfig.json",
    )
  })
})
