import { expect, it } from "vitest"

import { createDatabaseDaemonStore } from "../src/database.ts"

it("reports a diagnostic when the Database adapter returns no rows array", async () => {
  const store = createDatabaseDaemonStore(() => ({ all: async () => ({ changes: 0 }) }))

  await expect(store.read("reader")).rejects.toMatchObject({ code: "DAEMON_DATABASE_RESULT_INVALID" })
})
