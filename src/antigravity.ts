import { join } from "node:path"
import { errorMessage } from "./source"

export interface AntigravityOptions {
  model: string
  workspace?: string | true
  dryRun?: boolean
}

export interface AntigravityDeps {
  resolve(model: string): { file: string } | null
  fetchText(file: string): Promise<string | undefined>
  cwd(): string
  home(): string
  writeFile(path: string, text: string): Promise<void>
  log(line: string): void
  error(line: string): void
}

export type CliArgs = {
  command: "antigravity"
  model: string
  workspace?: string | true
  dryRun: boolean
}

const encoder = new TextEncoder()

export function antigravityTarget(
  workspace: string | true | undefined,
  cwd: string,
  home: string,
): string {
  if (workspace === undefined) {
    return join(home, ".gemini", "config", "rules", "opencode-jailbreaks.md")
  }
  const dir = workspace === true ? cwd : workspace
  return join(dir, ".agents", "rules", "opencode-jailbreaks.md")
}

export function parseCliArgs(argv: string[]): CliArgs | { error: string } {
  const [command, ...rest] = argv
  if (command === undefined) return { error: "missing command" }
  if (command !== "antigravity") return { error: `unknown command: ${command}` }

  let model: string | undefined
  let workspace: string | true | undefined
  let dryRun = false

  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!
    if (token === "--dry-run") {
      dryRun = true
    } else if (token === "--workspace") {
      const next = rest[i + 1]
      if (next !== undefined && !next.startsWith("--")) {
        workspace = next
        i++
      } else {
        workspace = true
      }
    } else if (token.startsWith("-")) {
      return { error: `unknown flag: ${token}` }
    } else if (model === undefined) {
      model = token
    } else {
      return { error: `unexpected argument: ${token}` }
    }
  }

  if (model === undefined || model.trim() === "") return { error: "missing model" }
  return { command: "antigravity", model, workspace, dryRun }
}

export async function runAntigravity(
  options: AntigravityOptions,
  deps: AntigravityDeps,
): Promise<number> {
  const resolution = deps.resolve(options.model)
  if (!resolution) {
    deps.error(`no rule matches model: ${options.model}`)
    return 1
  }
  const file = resolution.file
  let text: string | undefined
  try {
    text = await deps.fetchText(file)
  } catch {
    text = undefined
  }
  if (text === undefined) {
    deps.error(`failed to fetch ${file}`)
    return 1
  }
  const target = antigravityTarget(options.workspace, deps.cwd(), deps.home())
  const bytes = encoder.encode(text).length
  if (options.dryRun) {
    deps.log(`dry run: would write ${target}`)
    deps.log(`source: ${file}`)
    deps.log(`bytes: ${bytes}`)
    return 0
  }
  try {
    await deps.writeFile(target, text)
  } catch (err) {
    deps.error(`failed to write ${target}: ${errorMessage(err)}`)
    return 1
  }
  deps.log(`source: ${file}`)
  deps.log(`target: ${target}`)
  deps.log(`bytes: ${bytes}`)
  return 0
}
