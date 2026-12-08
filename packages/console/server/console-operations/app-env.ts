import { consoleEnvRoute } from "../utils/env-values.ts"
import { projectRouteAnswer } from "./route.ts"

import type { ConsoleOperationOutput } from "@vite-hub/internal/console-operations"
import type { ConsoleOperationGroup } from "./context.ts"

const defaultStage = "production"

const envPath = (id: string, stage = defaultStage, rest = "") => `/api/projects/${encodeURIComponent(id)}/env/${encodeURIComponent(stage)}${rest}`

export const appEnvHandlers: ConsoleOperationGroup<"app-env"> = {
  "app-env.list": async ({ id, stage }, { member, origin }) =>
    // SAFETY: `GET /env/:stage` answers `{ canReveal, stage, stages, variables }`.
    await projectRouteAnswer(consoleEnvRoute, await member(), origin, envPath(id, stage)) as ConsoleOperationOutput<"app-env.list">,
  "app-env.set": async ({ id, name, stage = defaultStage, value }, { member, origin }) => {
    // SAFETY: `PUT /env/:stage/:name` answers `{ variable }`.
    const { variable } = await projectRouteAnswer(consoleEnvRoute, await member(), origin, envPath(id, stage, `/${encodeURIComponent(name)}`), { body: { value }, method: "PUT" }) as Pick<ConsoleOperationOutput<"app-env.set">, "variable">
    return { stage, variable }
  },
  "app-env.delete": async ({ id, name, stage = defaultStage }, { member, origin }) => {
    await projectRouteAnswer(consoleEnvRoute, await member(), origin, envPath(id, stage, `/${encodeURIComponent(name)}`), { method: "DELETE" })
    return { deleted: name, stage }
  },
  "app-env.reveal": async ({ id, names, stage = defaultStage }, { member, origin }) =>
    // SAFETY: `POST /env/:stage/reveal` answers `{ stage, values }`.
    await projectRouteAnswer(consoleEnvRoute, await member(), origin, envPath(id, stage, "/reveal"), { body: names ? { names } : {}, method: "POST" }) as ConsoleOperationOutput<"app-env.reveal">,
}
