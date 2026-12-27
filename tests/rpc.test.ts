import { describe, expect, test } from "bun:test"
import { Jailbreaks } from "../src/rpc"

// The contract schemas are plain JSON Schema objects; narrow them loosely for assertions.
type LooseSchema = Record<string, any>
const methods = Jailbreaks.methods as unknown as Record<string, { input: LooseSchema; output: LooseSchema }>
const events = Jailbreaks.events as unknown as Record<string, { schema: LooseSchema }>

describe("Jailbreaks RPC contract", () => {
  test("id is jailbreaks", () => {
    expect(Jailbreaks.id).toBe("jailbreaks")
  })

  test("methods are status and refresh", () => {
    expect(Object.keys(Jailbreaks.methods).sort()).toEqual(["refresh", "status"])
  })

  test("both methods declare strict input and output object schemas", () => {
    for (const name of ["status", "refresh"]) {
      const method = methods[name]!
      expect(method.input.type).toBe("object")
      expect(method.input.additionalProperties).toBe(false)
      expect(method.output.type).toBe("object")
      expect(method.output.additionalProperties).toBe(false)
    }
  })

  test("input schema properties are exactly sessionID, providerID, modelID", () => {
    for (const name of ["status", "refresh"]) {
      const input = methods[name]!.input
      expect(Object.keys(input.properties).sort()).toEqual(["modelID", "providerID", "sessionID"])
      expect(input.properties.sessionID).toEqual({ type: "string" })
      expect(input.properties.providerID).toEqual({ type: "string" })
      expect(input.properties.modelID).toEqual({ type: "string" })
      expect(input.required).toBeUndefined()
    }
  })

  test("output schema requires model, rule, file, cache, lines with no additional properties", () => {
    const output = methods.status!.output
    expect(methods.refresh!.output).toEqual(output)
    expect(Object.keys(output.properties).sort()).toEqual([
      "cache",
      "file",
      "lines",
      "model",
      "rule",
    ])
    expect([...output.required].sort()).toEqual(["cache", "file", "lines", "model", "rule"])
    expect(output.additionalProperties).toBe(false)

    const props = output.properties as LooseSchema

    // model: { providerID, id } | null
    expect(Object.keys(props.model.anyOf[0].properties).sort()).toEqual(["id", "providerID"])
    expect(props.model.anyOf[0].required).toEqual(["providerID", "id"])
    expect(props.model.anyOf[0].additionalProperties).toBe(false)
    expect(props.model.anyOf[1]).toEqual({ type: "null" })

    // rule: { model, file } | null — no provider key
    expect(Object.keys(props.rule.anyOf[0].properties).sort()).toEqual(["file", "model"])
    expect(props.rule.anyOf[0].properties).toEqual({
      model: { type: "string" },
      file: { type: ["string", "null"] },
    })
    expect(props.rule.anyOf[0].required).toEqual(["model", "file"])
    expect(props.rule.anyOf[0].additionalProperties).toBe(false)
    expect(props.rule.anyOf[1]).toEqual({ type: "null" })

    expect(props.file).toEqual({ type: ["string", "null"] })

    // cache: { state, fetchedAt?, bytes?, error? } | null
    expect(Object.keys(props.cache.anyOf[0].properties).sort()).toEqual([
      "bytes",
      "error",
      "fetchedAt",
      "state",
    ])
    expect(props.cache.anyOf[0].properties.state).toEqual({
      enum: ["fresh", "stale", "missing", "error"],
    })
    expect(props.cache.anyOf[0].required).toEqual(["state"])
    expect(props.cache.anyOf[0].additionalProperties).toBe(false)
    expect(props.cache.anyOf[1]).toEqual({ type: "null" })

    expect(props.lines).toEqual({ type: "array", items: { type: "string" } })
  })

  test("events are exactly refreshed with a strict { file } schema", () => {
    expect(Object.keys(events)).toEqual(["refreshed"])
    const schema = events.refreshed!.schema
    expect(schema.type).toBe("object")
    expect(schema.properties).toEqual({ file: { type: "string" } })
    expect(schema.required).toEqual(["file"])
    expect(schema.additionalProperties).toBe(false)
  })
})
