import { execFile } from "node:child_process"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { describe, expect, it } from "vitest"

const run = promisify(execFile)
const script = fileURLToPath(new URL("./fixtures/plain-node-env/read.ts", import.meta.url))

async function read(env: Record<string, string>) {
  return await run(process.execPath, [script], { env: { PATH: process.env.PATH, ...env } })
}

describe("defineEnv() in plain Node", () => {
  it("reads typed Server Env without a Vite build", async () => {
    const { stdout } = await read({ ACCESS_TOKEN: "token-1", FIREHOSE_ENABLED: "0", MAX_DETECTS_PER_HOUR: "5" })
    expect(JSON.parse(stdout)).toEqual({ accessToken: "token-1", blueskyHandle: null, firehoseEnabled: false, maxDetectsPerHour: 5 })
  })

  it("applies defaults and reads values set after import", async () => {
    const { stdout } = await read({ ACCESS_TOKEN: "token-2", BLUESKY_HANDLE: "bot.example" })
    expect(JSON.parse(stdout)).toEqual({ accessToken: "token-2", blueskyHandle: "bot.example", firehoseEnabled: true, maxDetectsPerHour: 60 })
  })

  it("names the missing variable", async () => {
    await expect(read({})).rejects.toMatchObject({ stderr: expect.stringContaining("ACCESS_TOKEN") })
  })
})
