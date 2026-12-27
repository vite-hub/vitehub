import { strictEqual } from "node:assert"
import { mkdtemp, open, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { build } from "esbuild"
import { lock as baseline } from "proper-lockfile"

import { lock } from "../dist/index.js"

for (const name of ["proper-lockfile", "../dist/index.js"]) {
  const { outputFiles } = await build({
    stdin: { contents: `export { lock } from "${name}"`, resolveDir: import.meta.dirname },
    bundle: true, minify: true, format: "cjs", platform: "node", target: "node24", write: false,
  })
  const bytes = outputFiles[0].contents
  console.log(`${name}: ${bytes.length} B minified, ${gzipSync(bytes).length} B gzip`)
}

const dir = await mkdtemp(join(tmpdir(), "vitehub-lock-bench-"))
const target = join(dir, "record")
const counter = await open(target, "w+")
const locks = {
  "proper-lockfile": writers => baseline(target, { realpath: false, retries: writers === 1 ? 0 : { retries: 500, minTimeout: 1, maxTimeout: 20 } }),
  "@vite-hub/lock": writers => lock(target, { timeout: writers === 1 ? 0 : 10_000 }),
}

async function measure(acquire, writers, count) {
  const times = []
  await counter.write(Buffer.alloc(4), 0, 4, 0)
  async function write() {
    const bytes = Buffer.alloc(4)
    for (let i = 0; i < count; i++) {
      const start = performance.now()
      const release = await acquire(writers)
      try {
        if (writers > 1) {
          await counter.read(bytes, 0, 4, 0)
          bytes.writeUInt32LE(bytes.readUInt32LE() + 1)
          await counter.write(bytes, 0, 4, 0)
        }
      }
      finally {
        await release()
      }
      times.push((performance.now() - start) * 1000)
    }
  }
  const start = performance.now()
  const results = await Promise.allSettled(Array.from({ length: writers }, write))
  const elapsed = performance.now() - start
  for (const result of results) {
    if (result.status === "rejected") throw result.reason
  }
  if (writers > 1) {
    const { buffer } = await counter.read(Buffer.alloc(4), 0, 4, 0)
    strictEqual(buffer.readUInt32LE(), writers * count)
  }
  return { times, elapsed }
}

try {
  console.log(`Node ${process.version}. One process. Times in µs include release and, for four writers, a counter increment.`)
  for (const writers of [1, 4]) {
    const rows = []
    const entries = Object.entries(locks)
    const samples = new Map()
    for (const [name, acquire] of entries) {
      await measure(acquire, writers, 10)
      samples.set(name, { times: [], elapsed: 0 })
    }
    for (let round = 0; round < 10; round++) {
      for (const [name, acquire] of entries.reverse()) {
        const { times, elapsed } = await measure(acquire, writers, 100 / writers)
        const sample = samples.get(name)
        sample.times.push(...times)
        sample.elapsed += elapsed
      }
    }
    for (const [name, { times, elapsed }] of samples) {
      times.sort((a, b) => a - b)
      const percentile = p => times[Math.ceil(times.length * p) - 1].toFixed(1)
      rows.push({ name, writers, p50: percentile(0.5), p99: percentile(0.99), max: percentile(1), "ops/s": Math.round(times.length * 1000 / elapsed) })
    }
    console.table(rows)
  }
}
finally {
  await counter.close()
  await rm(dir, { recursive: true, force: true })
}
