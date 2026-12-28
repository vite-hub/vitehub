import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { promisify } from "node:util"

import { createClient } from "@libsql/client"

const base = process.env.SEARCH_E2E_URL ?? "http://127.0.0.1:5173"
const run = promisify(execFile)
const database = createClient({ url: `file:${import.meta.dirname}/.vitehub/data/database/sqlite.db` })

async function cli(...args) {
  const { stdout } = await run(process.execPath, ["vitehub.mjs", "search-index", ...args], { cwd: import.meta.dirname })
  return stdout
}

async function write(post) {
  return await fetch(`${base}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", "origin": base },
    body: JSON.stringify(post),
  })
}

async function search(query) {
  const response = await fetch(`${base}/api/search?q=${encodeURIComponent(query)}`)
  assert.equal(response.status, 200, await response.clone().text())
  return (await response.json()).map(row => row.id)
}

await database.execute("DELETE FROM posts")
assert.match(await cli("rebuild", "posts"), /^Rebuilt posts: read 0 rows, added 0, updated 0, removed \d+\.$/m)

for (const post of [
  { id: "p1", title: "Block editor", body: "Write posts with blocks.", published: true },
  { id: "p2", title: "Café menu", body: "Coffee and cake.", published: true },
  { id: "p3", title: "Block drafts", body: "A draft about blocks.", published: false },
]) {
  const response = await write(post)
  assert.equal(response.status, 200, await response.clone().text())
}

assert.deepEqual(await search("block edi"), ["p1"])
assert.deepEqual(await search("cafe"), ["p2"])
assert.deepEqual(await search("block"), ["p1"])
assert.match(await cli("test", "posts", "block"), /p3/)
assert.deepEqual(await search(""), [])
assert.deepEqual(await search("*()\""), [])

const failed = await write({ id: "p1", title: "Zebra", body: "A second p1.", published: true })
assert.equal(failed.status, 500)
assert.match(await cli("test", "posts", "zebra"), /^No rows match\.$/m)
assert.deepEqual(await search("block edi"), ["p1"])

const removed = await fetch(`${base}/api/posts/p2`, { method: "DELETE", headers: { origin: base } })
assert.equal(removed.status, 200, await removed.clone().text())
assert.deepEqual(await search("cafe"), [])

await database.execute("INSERT INTO posts (id, title, body, published) VALUES ('p4', 'Harbour lights', 'A post from before the index.', 1)")
assert.deepEqual(await search("harbour"), [])
assert.match(await cli("rebuild", "posts"), /^Rebuilt posts: read 3 rows, added 1, updated 0, removed 0\.$/m)
assert.deepEqual(await search("harbour"), ["p4"])
assert.match(await cli("list"), /posts\s+title, body\s+3/)

database.close()
console.log("search e2e: ok")
