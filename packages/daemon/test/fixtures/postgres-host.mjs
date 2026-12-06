import { createSqlLeaseStore } from "@vite-hub/runtime"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"

import { createDatabaseDaemonStore } from "../../src/database.ts"
import { defineDaemon } from "../../src/index.ts"
import { startDaemonHost } from "../../src/runtime.ts"

const [url, name, leaseTtlMs, leaseIntervalMs] = process.argv.slice(2)
const sql = postgres(url, { max: 3, onnotice: () => {} })
const db = drizzle({ client: sql })
const leases = createSqlLeaseStore({ dialect: "postgresql", query: async (text, params) => await sql.unsafe(text, params) })
const print = value => process.stdout.write(`${JSON.stringify({ instance: process.env.VITEHUB_INSTANCE_ID, at: Date.now(), ...value })}\n`)

const host = startDaemonHost({
  name,
  store: createDatabaseDaemonStore(() => db),
  leases,
  timing: { leaseTtlMs: Number(leaseTtlMs), leaseIntervalMs: Number(leaseIntervalMs), heartbeatMs: 200 },
  onError: error => print({ error: String(error) }),
  definition: defineDaemon({
    async run({ signal, state, onStop }) {
      const saved = await state.get()
      print({ started: true, cursor: saved?.cursor })
      await state.set({ cursor: (saved?.cursor ?? 0) + 1 })
      onStop(async () => {
        await new Promise(resolve => setTimeout(resolve, Number(leaseTtlMs) + 2 * Number(leaseIntervalMs)))
        print({ closed: true })
      })
      await new Promise(resolve => signal.aborted ? resolve() : signal.addEventListener("abort", resolve, { once: true }))
    },
  }),
})

process.on("SIGTERM", async () => {
  await host.stop()
  print({ exited: true })
  await sql.end()
  process.exit(0)
})
print({ ready: true })
