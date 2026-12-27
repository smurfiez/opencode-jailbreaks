#!/usr/bin/env bun
import { mkdir, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname } from "node:path"
import { parseCliArgs, runAntigravity } from "./antigravity"
import { parseConfig } from "./config"
import { createMatcher, loadBuiltinRules } from "./mapping"
import { Source } from "./source"

const USAGE = "usage: opencode-jailbreaks antigravity <model> [--workspace [dir]] [--dry-run]"

const parsed = parseCliArgs(process.argv.slice(2))
if ("error" in parsed) {
  console.error(parsed.error)
  console.error(USAGE)
  process.exitCode = 1
} else {
  const config = parseConfig(undefined)
  const matcher = createMatcher([], loadBuiltinRules())
  const source = new Source({ config })
  process.exitCode = await runAntigravity(
    { model: parsed.model, workspace: parsed.workspace, dryRun: parsed.dryRun },
    {
      resolve: (model) => {
        const resolution = matcher({ providerID: "antigravity", id: model })
        return resolution && resolution.file !== null ? { file: resolution.file } : null
      },
      fetchText: (file) => source.get(file),
      cwd: () => process.cwd(),
      home: () => homedir(),
      writeFile: async (path, text) => {
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, text, "utf8")
      },
      log: (line) => console.log(line),
      error: (line) => console.error(line),
    },
  )
}
