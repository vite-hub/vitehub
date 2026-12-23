import { open } from "node:fs/promises"
import { setImmediate } from "node:timers/promises"
import { lock } from "../src/index.ts"

const [target, count] = process.argv.slice(2)
if (!count) {
  await lock(target)
  await setImmediate()
  global.gc()
  process.send("locked")
  process.once("message", () => process.disconnect())
}
else {
  const counter = await open(target, "r+")
  const bytes = Buffer.alloc(4)
  for (let i = 0; i < Number(count); i++) {
    const release = await lock(target, { timeout: 30_000 })
    try {
      await counter.read(bytes, 0, 4, 0)
      bytes.writeUInt32LE(bytes.readUInt32LE() + 1)
      await counter.write(bytes, 0, 4, 0)
    }
    finally {
      release()
    }
  }
  await counter.close()
}
