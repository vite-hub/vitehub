import { failure, ok } from "./context.ts"

import type { FakeGroup } from "./context.ts"

const forbidden = () => failure(403, "CONSOLE_ENV_FORBIDDEN", "Only owners and admins of the team set, delete, and reveal env values. Members see the names.")

export function fakeAppEnv(): FakeGroup<{ values: Map<string, string> }> {
  const values = new Map<string, string>()
  const stageOf = (body: { stage?: string | boolean }) => String(body.stage ?? "production")
  const keyOf = (stage: string, name: string) => `${stage}/${name}`
  return {
    handlers: {
      "app-env.list": ({ body, role }) => {
        const stage = stageOf(body)
        const variables = [...values.keys()].filter(key => key.startsWith(`${stage}/`)).map(key => ({ name: key.slice(stage.length + 1), updatedAt: "2026-12-01T00:00:00.000Z" }))
        return ok({ canReveal: role !== "member", stage, stages: ["production", "preview"], variables })
      },
      "app-env.set": ({ body, role }) => {
        if (role === "member") return forbidden()
        const stage = stageOf(body)
        values.set(keyOf(stage, String(body.name)), String(body.value))
        return ok({ stage, variable: { name: String(body.name), updatedAt: "2026-12-01T00:00:00.000Z" } })
      },
      "app-env.delete": ({ body, role }) => {
        if (role === "member") return forbidden()
        if (body.confirm !== true) return failure(409, "CONSOLE_OPERATION_UNCONFIRMED", "Pass confirm: true.")
        const stage = stageOf(body)
        if (!values.delete(keyOf(stage, String(body.name)))) return failure(404, "CONSOLE_ENV_NOT_FOUND", `${stage} has no ${String(body.name)}.`)
        return ok({ deleted: String(body.name), stage })
      },
      "app-env.reveal": ({ body, role }) => {
        if (role === "member") return forbidden()
        const stage = stageOf(body)
        const names: unknown = body.names
        const revealed: Record<string, string> = {}
        for (const [key, value] of values) {
          const name = key.slice(stage.length + 1)
          if (key.startsWith(`${stage}/`) && (!Array.isArray(names) || names.includes(name))) revealed[name] = value
        }
        return ok({ stage, values: revealed })
      },
    },
    state: { values },
  }
}
