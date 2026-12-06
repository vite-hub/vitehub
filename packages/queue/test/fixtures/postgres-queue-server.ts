// One server process of an app on the postgres provider, started as the generated Nitro plugin starts it. It runs with
// the QUEUE_WORKERS of its env, sends SEND jobs, prints `queue.list`, and records each job it runs in `<RUNS_TABLE>`.
import postgres from "postgres"

import { closePostgresQueues, createPostgresQueueRuntimeClient, startPostgresQueue } from "../../src/internal/runtime/postgres-client.ts"
import { setQueueRuntimeConfig, setQueueRuntimeRegistry } from "../../src/internal/runtime/state.ts"
import { namedQueueHandle } from "../../src/runtime/client.ts"
import { listQueues } from "../../src/runtime/operations.ts"

const queue = process.env.QUEUE_NAME ?? ""
const server = process.env.SERVER_NAME ?? "server"
const runs = postgres(process.env.VITEHUB_TEST_POSTGRES_URL ?? "", { max: 2, onnotice: () => {} })
const config = { driver: "postgres" } as const

setQueueRuntimeRegistry({
  [queue]: async () => ({
    async handler({ payload }) {
      await runs`insert into ${runs(process.env.RUNS_TABLE ?? "")} (key, worker) values (${String(payload)}, ${server})`
    },
  }),
})
setQueueRuntimeConfig(config, createPostgresQueueRuntimeClient)
startPostgresQueue(config)

for (let index = 0; index < Number(process.env.SEND ?? 0); index++) {
  const [error] = await namedQueueHandle(queue).send(`${server}-${index}`)
  if (error) throw error
}
console.log(`list ${JSON.stringify(await listQueues())}`)
process.on("SIGTERM", () => {
  void closePostgresQueues().then(() => runs.end()).then(() => process.exit(0))
})
console.log("ready")
