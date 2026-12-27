import { Rpc } from "@opencode/plugin/rpc"

const input = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    providerID: { type: "string" },
    modelID: { type: "string" },
  },
  additionalProperties: false,
} as const

const output = {
  type: "object",
  properties: {
    model: {
      anyOf: [
        {
          type: "object",
          properties: {
            providerID: { type: "string" },
            id: { type: "string" },
          },
          required: ["providerID", "id"],
          additionalProperties: false,
        },
        { type: "null" },
      ],
    },
    rule: {
      anyOf: [
        {
          type: "object",
          properties: {
            model: { type: "string" },
            file: { type: ["string", "null"] },
          },
          required: ["model", "file"],
          additionalProperties: false,
        },
        { type: "null" },
      ],
    },
    file: { type: ["string", "null"] },
    cache: {
      anyOf: [
        {
          type: "object",
          properties: {
            state: { enum: ["fresh", "stale", "missing", "error"] },
            fetchedAt: { type: "number" },
            bytes: { type: "number" },
            error: { type: "string" },
          },
          required: ["state"],
          additionalProperties: false,
        },
        { type: "null" },
      ],
    },
    lines: { type: "array", items: { type: "string" } },
  },
  required: ["model", "rule", "file", "cache", "lines"],
  additionalProperties: false,
} as const

const refreshed = {
  type: "object",
  properties: {
    file: { type: "string" },
  },
  required: ["file"],
  additionalProperties: false,
} as const

export const Jailbreaks = Rpc.define({
  id: "jailbreaks",
  methods: {
    status: { input, output },
    refresh: { input, output },
  },
  events: {
    refreshed: { schema: refreshed },
  },
})
