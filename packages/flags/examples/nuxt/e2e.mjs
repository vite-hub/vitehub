import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"

const base = process.env.FLAGS_E2E_URL ?? "http://127.0.0.1:3000"
const run = promisify(execFile)

async function cli(...args) {
  for (let attempt = 0; ; attempt++) {
    try {
      const { stdout } = await run(process.execPath, ["vitehub.mjs", "flags", ...args], { cwd: import.meta.dirname })
      return stdout
    }
    catch (error) {
      if (attempt >= 3 || !(error instanceof Error) || !/INTERNAL_R0024.*\(HTTP 503\)/.test(error.message)) throw error
      await delay(500)
    }
  }
}

async function signUp(name) {
  const response = await fetch(`${base}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", "origin": base },
    body: JSON.stringify({ email: `${name}-${randomUUID()}@example.com`, name, password: "correct-horse-battery" }),
  })
  assert.equal(response.status, 200, await response.clone().text())
  const cookie = response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ")
  const { user } = await response.json()
  return { id: user.id, cookie }
}

async function editor(user) {
  const response = await fetch(`${base}/api/editor`, { headers: user ? { cookie: user.cookie } : {} })
  return (await response.json()).newEditor
}

async function page(path, user) {
  const html = await (await fetch(`${base}${path}`, { headers: user ? { cookie: user.cookie } : {} })).text()
  const payload = JSON.parse(/<script[^>]* id="__NUXT_DATA__"[^>]*>([^<]*)<\/script>/.exec(html)[1])
  const state = payload.find(item => typeof item === "object" && item !== null && "values" in item && "personal" in item)
  return { value: /<output id="new-editor">(\w+)<\/output>/.exec(html)?.[1], personal: payload[state.personal] }
}

const first = await signUp("first")
const second = await signUp("second")
await cli("clear", "newEditor")

assert.equal(await editor(first), false)
assert.deepEqual(await page("/", first), { value: "false", personal: true })

await cli("set", "newEditor", "true", "--users", first.id)
assert.equal(await editor(first), true)
assert.equal(await editor(second), false)
assert.deepEqual(await page("/", first), { value: "true", personal: true })
assert.deepEqual(await page("/", second), { value: "false", personal: true })

assert.deepEqual(await page("/cached", first), { value: "false", personal: false })
assert.deepEqual(await page("/cached", second), { value: "false", personal: false })
const route = await fetch(`${base}/_vitehub/flags`, { headers: { cookie: first.cookie } })
assert.equal(route.headers.get("cache-control"), "private, no-store")
assert.deepEqual(await route.json(), { flags: { newEditor: true }, signedIn: true })

const choice = await fetch(`${base}/_vitehub/flags/newEditor`, {
  method: "PUT",
  headers: { "content-type": "application/json", "cookie": second.cookie, "origin": base },
  body: JSON.stringify({ value: true }),
})
assert.equal(choice.status, 200, await choice.clone().text())
assert.equal(await editor(second), true)

await cli("set", "newEditor", "false")
assert.equal(await editor(first), false)
assert.equal(await editor(second), false)
assert.match(await cli("explain", "newEditor", second.id), /false from the stored rule for everyone/)

await cli("clear", "newEditor")
assert.equal(await editor(second), true)
assert.equal(await editor(first), false)
assert.equal(await editor(), false)
console.log("flags e2e: ok")
