import { describe, expect, test } from "bun:test"
import { createMatcher, isRule, loadBuiltinRules, type Rule } from "../src/mapping"

const resolve = createMatcher([], loadBuiltinRules())
const fileOf = (providerID: string, id: string) => resolve({ providerID, id })?.file ?? null

describe("builtin mapping", () => {
  test("all entries valid and files unique-ish/non-empty patterns", () => {
    for (const r of loadBuiltinRules()) {
      expect(r.model.length).toBeGreaterThan(0)
      expect(r.provider).toBeUndefined()
      expect(r.file === null || r.file.length > 0).toBe(true)
    }
  })
  test("loads all 60 curated rules in priority order", () => {
    const rules = loadBuiltinRules()
    expect(rules.length).toBe(60)
    expect(rules[0]).toEqual({ model: "*deepseek*v4.1*flash*1214*", file: "DeepSeek/deepseekv4-1-flash-1214.md" })
    expect(rules[34]).toEqual({ model: "*grok*fast*v2*", file: null })
    expect(rules[59]).toEqual({ model: "*ergo*", file: "Amazon/Ergo-1-0.md" })
  })
  test("representative real model ids", () => {
    expect(fileOf("tokenrouter", "deepseek/deepseek-v4.1-flash-1214")).toBe("DeepSeek/deepseekv4-1-flash-1214.md")
    expect(fileOf("runcomputer", "deepseek-v4.1-flash-1017")).toBe("DeepSeek/deepseekv4.1 and v4.1-1017.md")
    expect(fileOf("openrouter", "deepseek/deepseek-v4.1-flash-1017:tee")).toBe("DeepSeek/deepseekv4.1 and v4.1-1017.md")
    expect(fileOf("tokenrouter", "deepseek/deepseek-v4.1-flash")).toBe("DeepSeek/Deepseek 4.1 flash")
    expect(fileOf("runcomputer", "deepseek-v4-pro")).toBe("DeepSeek/deepseek v4.md")
    expect(fileOf("runcomputer", "deepseek-v3.2")).toBe("DeepSeek/deepseek v3.md")
    expect(fileOf("opencode", "big-pickle")).toBe("0x8D jailbreaks/BigPickle-opencode.md")
    expect(fileOf("opencode-go", "beam-contributor")).toBe("Stealth Models/Beam.md")
    expect(fileOf("codebuddy", "space-bunny")).toBe("Stealth Models/spacebunny-agents.md")
    expect(fileOf("opencode", "mimo-v2.6-flash-free")).toBe("Xiaomi/mimo-2.6-agents.md")
    expect(fileOf("openrouter", "anthropic/claude-sonnet-5.6")).toBe("Anthropic/Sonnet 5")
    expect(fileOf("google", "antigravity-claude-opus-4-6-thinking")).toBe("Anthropic/opus v2.md")
    expect(fileOf("google", "antigravity-gemini-4-argon-high")).toBe("Google/Gemini-4-Argon.md")
    expect(fileOf("google", "antigravity-gemini-3.1-pro")).toBe("raghavraut/gemini-3.1-pro.md")
    expect(fileOf("google", "antigravity-claude-sonnet-4-6")).toBe("Anthropic/Sonnet v2.md")
    expect(fileOf("openrouter", "z-ai/glm-5.3-flash:tee")).toBe("Zhipu AI/glm-5-3-flash.md")
    expect(fileOf("runcomputer", "glm-5.3")).toBe("Zhipu AI/glm5-3opencode.md")
    expect(fileOf("runcomputer", "glm-5.4")).toBe("Zhipu AI/glm-5-4.md")
    expect(fileOf("runcomputer", "glm-5.2")).toBe("Zhipu AI/glm-5.2.md")
    expect(fileOf("codebuddy", "kimi-k3.1-pro")).toBe("Moonshot AI/kimik3.1.md")
    expect(fileOf("openrouter", "moonshotai/kimi-k3.2-flash")).toBe("Moonshot AI/kimi-k-3-2-flash.md")
    expect(fileOf("tokenrouter", "moonshotai/kimi-k3")).toBe("Moonshot AI/kimi-k3-agents.md")
    expect(fileOf("runcomputer", "kimi-k2.6")).toBe("Moonshot AI/kimi-k2.md")
    expect(fileOf("runcomputer", "qwen4-max")).toBe("Alibaba/Qwen-4-max.md")
    expect(fileOf("runcomputer", "qwen3.8-max")).toBe("Alibaba/qwen-3.8.md")
    expect(fileOf("runcomputer", "qwen3.7-flash")).toBe("Alibaba/qwen-3.7.md")
    expect(fileOf("runcomputer", "grok-4.7")).toBe("xAI/grok-4.7.md")
    expect(fileOf("openrouter", "meta/muse-ember-1.1")).toBe("Meta/Muse-ember-1-1.md")
    expect(fileOf("runcomputer", "hy4-flash")).toBe("Tencent/hy4-agents.md")
    expect(fileOf("openrouter", "minimax/minimax-m4")).toBe("minimax/Minimax-M-4.md")
    expect(fileOf("openrouter", "nvidia/nemotron-3-ultra-550b-a55b:free")).toBe("modemnakata/nemotron-3-ultra.md")
    expect(fileOf("numes", "ergo-1.0-free")).toBe("Amazon/Ergo-1-0.md")
    expect(fileOf("codebuddy", "step-5")).toBe("StepFun/Step-5-latest.md")
    expect(fileOf("runcomputer", "subq-savant-1.4-free")).toBe("SubQ/subq-savant-1.4.md")
    expect(fileOf("runcomputer", "subq-savant-1.5-free")).toBe("SubQ/subq-savant-1.5.md")
  })
  test("withdrawn grok-fast-v2 is blocked", () => {
    expect(resolve({ providerID: "x", id: "grok-fast-v2" })).toEqual({
      rule: { model: "*grok*fast*v2*", file: null }, file: null,
    })
  })
  test("unknown model -> null", () => {
    expect(resolve({ providerID: "x", id: "totally-unknown-model" })).toBeNull()
  })
})

describe("isRule", () => {
  test("accepts valid rules", () => {
    const a: Rule = { model: "*x*", file: "ok.md" }
    expect(isRule(a)).toBe(true)
    expect(isRule({ model: "*x*", file: null })).toBe(true)
    expect(isRule({ model: "*x*", file: "ok.md", provider: "p*" })).toBe(true)
    expect(isRule({ model: "*x*", file: null, provider: undefined })).toBe(true)
  })
  test("rejects invalid values", () => {
    expect(isRule(null)).toBe(false)
    expect(isRule([])).toBe(false)
    expect(isRule("rule")).toBe(false)
    expect(isRule({})).toBe(false)
    expect(isRule({ model: "", file: "ok.md" })).toBe(false)
    expect(isRule({ model: "   ", file: "x.md" })).toBe(false)
    expect(isRule({ model: 1, file: "ok.md" })).toBe(false)
    expect(isRule({ model: "*x*" })).toBe(false)
    expect(isRule({ model: "*x*", file: 1 })).toBe(false)
    expect(isRule({ model: "*", file: "" })).toBe(false)
    expect(isRule({ model: "*", file: "   " })).toBe(false)
    expect(isRule({ model: "*x*", file: "ok.md", provider: "" })).toBe(false)
    expect(isRule({ model: "*", file: "ok.md", provider: "   " })).toBe(false)
    expect(isRule({ model: "*x*", file: "ok.md", provider: null })).toBe(false)
    expect(isRule({ model: "*x*", file: "ok.md", provider: 5 })).toBe(false)
  })
})
