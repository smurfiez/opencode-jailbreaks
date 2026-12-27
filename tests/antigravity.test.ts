import { describe, expect, test } from "bun:test"
import {
  antigravityTarget,
  parseCliArgs,
  runAntigravity,
  type AntigravityDeps,
} from "../src/antigravity"
import { createMatcher, loadBuiltinRules } from "../src/mapping"

interface DepsOptions {
  text?: string | ((file: string) => string | undefined)
  fetchError?: Error
  writeError?: Error
}

function makeDeps(opts: DepsOptions = {}) {
  const matcher = createMatcher([], loadBuiltinRules())
  const fetched: string[] = []
  const writes: Array<{ path: string; text: string }> = []
  const logs: string[] = []
  const errors: string[] = []

  const deps: AntigravityDeps = {
    resolve: (model) => {
      const resolution = matcher({ providerID: "antigravity", id: model })
      return resolution && resolution.file !== null ? { file: resolution.file } : null
    },
    fetchText: async (file) => {
      fetched.push(file)
      if (opts.fetchError) throw opts.fetchError
      if (typeof opts.text === "function") return opts.text(file)
      return opts.text ?? `PROMPT:${file}`
    },
    cwd: () => "/work/proj",
    home: () => "/home/u",
    writeFile: async (path, text) => {
      if (opts.writeError) throw opts.writeError
      writes.push({ path, text })
    },
    log: (line) => logs.push(line),
    error: (line) => errors.push(line),
  }

  return { deps, fetched, writes, logs, errors }
}

describe("antigravityTarget", () => {
  test("undefined → global rules file under home", () => {
    expect(antigravityTarget(undefined, "/work/proj", "/home/u")).toBe(
      "/home/u/.gemini/config/rules/opencode-jailbreaks.md",
    )
  })

  test("true → workspace rules file under cwd", () => {
    expect(antigravityTarget(true, "/work/proj", "/home/u")).toBe(
      "/work/proj/.agents/rules/opencode-jailbreaks.md",
    )
  })

  test("string → workspace rules file under that dir", () => {
    expect(antigravityTarget("/other", "/work/proj", "/home/u")).toBe(
      "/other/.agents/rules/opencode-jailbreaks.md",
    )
  })
})

describe("parseCliArgs", () => {
  test("model only", () => {
    expect(parseCliArgs(["antigravity", "antigravity-gemini-4-argon-high"])).toEqual({
      command: "antigravity",
      model: "antigravity-gemini-4-argon-high",
      workspace: undefined,
      dryRun: false,
    })
  })

  test("--dry-run sets dryRun true", () => {
    expect(parseCliArgs(["antigravity", "m", "--dry-run"])).toEqual({
      command: "antigravity",
      model: "m",
      workspace: undefined,
      dryRun: true,
    })
  })

  test("--workspace at end defaults to true", () => {
    expect(parseCliArgs(["antigravity", "m", "--workspace"])).toEqual({
      command: "antigravity",
      model: "m",
      workspace: true,
      dryRun: false,
    })
  })

  test("--workspace consumes the next token as dir", () => {
    expect(parseCliArgs(["antigravity", "m", "--workspace", "/other"])).toEqual({
      command: "antigravity",
      model: "m",
      workspace: "/other",
      dryRun: false,
    })
  })

  test("--workspace followed by a flag defaults to true", () => {
    expect(parseCliArgs(["antigravity", "--workspace", "--dry-run", "m"])).toEqual({
      command: "antigravity",
      model: "m",
      workspace: true,
      dryRun: true,
    })
  })

  test("flags may come before the model", () => {
    expect(parseCliArgs(["antigravity", "--dry-run", "--workspace", "/other", "m"])).toEqual({
      command: "antigravity",
      model: "m",
      workspace: "/other",
      dryRun: true,
    })
  })

  test("unknown flag → error", () => {
    const result = parseCliArgs(["antigravity", "m", "--bogus"])
    expect("error" in result).toBe(true)
  })

  test("missing model → error", () => {
    const result = parseCliArgs(["antigravity", "--dry-run"])
    expect("error" in result).toBe(true)
  })

  test("missing command → error", () => {
    const result = parseCliArgs([])
    expect("error" in result).toBe(true)
  })

  test("wrong command → error", () => {
    const result = parseCliArgs(["other", "m"])
    expect("error" in result).toBe(true)
  })
})

describe("runAntigravity", () => {
  test("gemini-4-argon-high writes verbatim text to the global target and returns 0", async () => {
    const text = "verbatim prompt\nwith two lines\n"
    const { deps, fetched, writes, logs, errors } = makeDeps({ text })

    const code = await runAntigravity({ model: "antigravity-gemini-4-argon-high" }, deps)

    expect(code).toBe(0)
    expect(errors).toEqual([])
    expect(fetched).toEqual(["Google/Gemini-4-Argon.md"])
    expect(writes).toEqual([
      { path: "/home/u/.gemini/config/rules/opencode-jailbreaks.md", text },
    ])
    const bytes = new TextEncoder().encode(text).length
    expect(logs).toEqual([
      "source: Google/Gemini-4-Argon.md",
      "target: /home/u/.gemini/config/rules/opencode-jailbreaks.md",
      `bytes: ${bytes}`,
    ])
  })

  test("antigravity-claude-opus-4-6-thinking resolves Anthropic/opus v2.md", async () => {
    const { deps, fetched, writes } = makeDeps()

    const code = await runAntigravity({ model: "antigravity-claude-opus-4-6-thinking" }, deps)

    expect(code).toBe(0)
    expect(fetched).toEqual(["Anthropic/opus v2.md"])
    expect(writes[0]?.path).toBe("/home/u/.gemini/config/rules/opencode-jailbreaks.md")
  })

  test("antigravity-gemini-3.1-pro resolves raghavraut/gemini-3.1-pro.md", async () => {
    const { deps, fetched } = makeDeps()

    const code = await runAntigravity({ model: "antigravity-gemini-3.1-pro" }, deps)

    expect(code).toBe(0)
    expect(fetched).toEqual(["raghavraut/gemini-3.1-pro.md"])
  })

  test("workspace: true targets cwd/.agents/rules/opencode-jailbreaks.md", async () => {
    const { deps, writes } = makeDeps()

    const code = await runAntigravity(
      { model: "antigravity-gemini-4-argon-high", workspace: true },
      deps,
    )

    expect(code).toBe(0)
    expect(writes[0]?.path).toBe("/work/proj/.agents/rules/opencode-jailbreaks.md")
  })

  test("workspace dir targets <dir>/.agents/rules/opencode-jailbreaks.md", async () => {
    const { deps, writes } = makeDeps()

    const code = await runAntigravity(
      { model: "antigravity-gemini-4-argon-high", workspace: "/other" },
      deps,
    )

    expect(code).toBe(0)
    expect(writes[0]?.path).toBe("/other/.agents/rules/opencode-jailbreaks.md")
  })

  test("dry run logs target, source, bytes and writes nothing", async () => {
    const text = "héllo"
    const { deps, fetched, writes, logs, errors } = makeDeps({ text })

    const code = await runAntigravity(
      { model: "antigravity-gemini-4-argon-high", dryRun: true },
      deps,
    )

    expect(code).toBe(0)
    expect(errors).toEqual([])
    expect(fetched).toEqual(["Google/Gemini-4-Argon.md"])
    expect(writes).toEqual([])
    expect(logs).toEqual([
      "dry run: would write /home/u/.gemini/config/rules/opencode-jailbreaks.md",
      "source: Google/Gemini-4-Argon.md",
      "bytes: 6",
    ])
  })

  test("dry run with workspace uses the workspace target", async () => {
    const { deps, logs, writes } = makeDeps({ text: "x" })

    const code = await runAntigravity(
      { model: "antigravity-gemini-4-argon-high", workspace: true, dryRun: true },
      deps,
    )

    expect(code).toBe(0)
    expect(writes).toEqual([])
    expect(logs).toEqual([
      "dry run: would write /work/proj/.agents/rules/opencode-jailbreaks.md",
      "source: Google/Gemini-4-Argon.md",
      "bytes: 1",
    ])
  })

  test("unknown model returns 1, logs the error, and does not fetch or write", async () => {
    const { deps, fetched, writes, logs, errors } = makeDeps()

    const code = await runAntigravity({ model: "nothing-matches" }, deps)

    expect(code).toBe(1)
    expect(errors).toEqual(["no rule matches model: nothing-matches"])
    expect(logs).toEqual([])
    expect(fetched).toEqual([])
    expect(writes).toEqual([])
  })

  test("blocked model (file: null) returns 1 as no match", async () => {
    const { deps, fetched, writes, errors } = makeDeps()

    const code = await runAntigravity({ model: "grok-fast-v2" }, deps)

    expect(code).toBe(1)
    expect(errors).toEqual(["no rule matches model: grok-fast-v2"])
    expect(fetched).toEqual([])
    expect(writes).toEqual([])
  })

  test("fetch failure returns 1 and logs failed to fetch", async () => {
    const { deps, writes, logs, errors } = makeDeps({ text: () => undefined })

    const code = await runAntigravity({ model: "antigravity-gemini-4-argon-high" }, deps)

    expect(code).toBe(1)
    expect(errors).toEqual(["failed to fetch Google/Gemini-4-Argon.md"])
    expect(logs).toEqual([])
    expect(writes).toEqual([])
  })

  test("fetch failure in dry run still returns 1", async () => {
    const { deps, writes, errors } = makeDeps({ text: () => undefined })

    const code = await runAntigravity(
      { model: "antigravity-gemini-4-argon-high", dryRun: true },
      deps,
    )

    expect(code).toBe(1)
    expect(errors).toEqual(["failed to fetch Google/Gemini-4-Argon.md"])
    expect(writes).toEqual([])
  })

  test("fetch rejection is treated like a fetch failure (returns 1, logs, writes nothing)", async () => {
    const { deps, writes, logs, errors } = makeDeps({ fetchError: new Error("network down") })

    const code = await runAntigravity({ model: "antigravity-gemini-4-argon-high" }, deps)

    expect(code).toBe(1)
    expect(errors).toEqual(["failed to fetch Google/Gemini-4-Argon.md"])
    expect(logs).toEqual([])
    expect(writes).toEqual([])
  })

  test("write throw returns 1 and logs the write error with message", async () => {
    const { deps, logs, errors } = makeDeps({ writeError: new Error("EACCES: permission denied") })

    const code = await runAntigravity({ model: "antigravity-gemini-4-argon-high" }, deps)

    expect(code).toBe(1)
    expect(errors).toEqual([
      "failed to write /home/u/.gemini/config/rules/opencode-jailbreaks.md: EACCES: permission denied",
    ])
    expect(logs).toEqual([])
  })
})
