import { open } from "node:fs/promises"
import { lock } from "../src/index.ts"

const [target, count] = process.argv.slice(2)
if (!count) {
  const release = await lock(target)
  process.send("locked")
  process.once("message", () => {
    release()
    process.disconnect()
  })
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
