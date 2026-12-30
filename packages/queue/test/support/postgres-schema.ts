import { randomUUID } from "node:crypto"

import { afterAll } from "vitest"

const url = process.env.VITEHUB_TEST_POSTGRES_URL

if (url) {
  const { default: postgres } = await import("postgres")
  const name = `queue_test_${randomUUID().replaceAll("-", "")}`
  const admin = postgres(url, { max: 1, onnotice: () => {} })
  await admin`create schema ${admin(name)}`
  const scoped = new URL(url)
  scoped.searchParams.set("options", `-c search_path=${name}`)
  process.env.VITEHUB_TEST_POSTGRES_URL = scoped.href

  afterAll(async () => {
    await admin`drop schema ${admin(name)} cascade`
    await admin.end()
  })
}
