const base = `http://localhost:${process.env.PORT}`
const timeout = Number(process.argv[2])
const code = process.argv[3]
const steps = []
const cookies = new Map()

async function call(name, path, init = {}) {
  const started = Date.now()
  const cookie = [...cookies].map(([key, value]) => `${key}=${value}`).join("; ")
  const headers = { origin: base, ...(cookie ? { cookie } : {}), ...init.headers }
  const response = await fetch(`${base}${path}`, { redirect: "manual", ...init, headers })
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(";")[0]
    const at = pair.indexOf("=")
    cookies.set(pair.slice(0, at), pair.slice(at + 1))
  }
  const body = await response.text()
  const location = response.headers.get("location") ?? undefined
  steps.push({ name, status: response.status, ms: Date.now() - started, ...(location ? { location } : {}), body: body.slice(0, response.ok ? 200 : 1500) })
  return { status: response.status, body }
}

const json = body => ({ body: JSON.stringify(body), headers: { "content-type": "application/json" }, method: "POST" })

function streamEvents(body) {
  return body.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)))
}

async function chat(name, text) {
  const id = crypto.randomUUID()
  const message = { id: `${id}-m1`, role: "user", parts: [{ type: "text", text }] }
  const { status, body } = await call(`chat ${name}`, `/api/chats/${id}`, json({ model: "openai/gpt-5.1-mini", message }))
  const events = status === 200 ? streamEvents(body) : []
  const reply = events.filter(event => event.type === "text-delta").map(event => event.delta).join("")
  const tools = events.filter(event => event.type === "tool-input-available" || event.type === "tool-output-available" || event.type === "tool-output-error")
    .map(({ type, toolName, input, output, errorText }) => ({ type, toolName, input, output: output === undefined ? undefined : JSON.stringify(output).slice(0, 600), errorText }))
  return { status, reply, tools, eventTypes: [...new Set(events.map(event => event.type))] }
}

const started = Date.now()
const polls = []
while (Date.now() - started < timeout) {
  try {
    const response = await fetch(`${base}/`, { redirect: "manual" })
    await response.arrayBuffer()
    polls.push(response.status)
    if (response.status !== 503) break
  }
  catch (error) { polls.push(String(error.cause?.code ?? error.message)) }
  await new Promise(done => setTimeout(done, 1000))
}

const result = { readyMs: Date.now() - started, polls: [...new Set(polls)] }
await call("root", "/")
await call("login page", "/login")
await call("sign up", "/api/auth/sign-up/email", json({ email: "owner@example.com", name: "Owner", password: "correct-horse-battery" }))
const session = await call("get session", "/api/auth/get-session")
result.sessionUser = session.status === 200 ? JSON.parse(session.body)?.user?.email : undefined
await call("claim page", "/claim")
const claim = await call("admin claim", "/api/auth/vitehub/admin-claim", json({ code }))
result.claim = claim.body.slice(0, 200)
await call("chats", "/api/chats")
await call("setup page", "/setup")
await call("setup api", "/api/setup")
result.hello = await chat("hello", "hello")
result.docs = await chat("docs", "What do the docs say about the rate limit?")
result.steps = steps
result.statuses = steps.map(step => `${step.name}=${step.status}`)
result.serverErrors = steps.filter(step => step.status >= 500).length
console.log(JSON.stringify(result))
