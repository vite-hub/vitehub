import { authRenames, requireCallerRewrite } from "./auth.ts"
import { blobRenames } from "./blob.ts"
import { browserRenames } from "./browser.ts"
import { channelsRenames } from "./channels.ts"
import { connectionsRenames } from "./connections.ts"
import { databaseRenames } from "./database.ts"
import { emailRenames } from "./email.ts"
import { envRenames } from "./env.ts"
import { kvRenames } from "./kv.ts"
import { queueRenames } from "./queue.ts"
import { rateLimitRenames } from "./rate-limit.ts"
import { realtimeRenames } from "./realtime.ts"
import { sandboxRenames } from "./sandbox.ts"
import { sandboxTaskRenames } from "./sandbox-task.ts"
import { scheduleRenames } from "./schedule.ts"
import { shellRenames } from "./shell.ts"
import { sourceRenames } from "./source.ts"
import { workflowRenames } from "./workflow.ts"
import { workspaceRenames } from "./workspace.ts"

import type { NumberUnit, RenameRow } from "./types.ts"

export type {
  ContextField,
  NumberDuration,
  NumberUnit,
  RemovedExport,
  RemovedMethod,
  RemovedOption,
  RenamedErrorCode,
  RenamedHandleField,
  RenamedMethod,
  RenamedOption,
  RenamedResultField,
  RenameRow,
  TupleResult,
} from "./types.ts"

export { requireCallerRewrite }

export const renames: readonly RenameRow[] = [
  ...authRenames,
  ...blobRenames,
  ...browserRenames,
  ...channelsRenames,
  ...connectionsRenames,
  ...databaseRenames,
  ...emailRenames,
  ...envRenames,
  ...kvRenames,
  ...queueRenames,
  ...rateLimitRenames,
  ...realtimeRenames,
  ...sandboxRenames,
  ...sandboxTaskRenames,
  ...scheduleRenames,
  ...shellRenames,
  ...sourceRenames,
  ...workflowRenames,
  ...workspaceRenames,
]

const milliseconds: Record<NumberUnit, number> = { ms: 1, s: 1000 }
const durationUnits: readonly (readonly [string, number])[] = [["d", 86_400_000], ["h", 3_600_000], ["m", 60_000], ["s", 1000]]

export function durationText(value: number, unit: NumberUnit): string {
  const total = value * milliseconds[unit]
  if (total === 0) return "0s"
  const exact = durationUnits.find(([, size]) => total % size === 0)
  return exact ? `${total / exact[1]}${exact[0]}` : `${total}ms`
}
