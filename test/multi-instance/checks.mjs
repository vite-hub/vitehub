import { randomUUID } from "node:crypto"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const pass = detail => ({ detail, status: "pass" })
const fail = detail => ({ detail, status: "fail" })

async function request(instance, path, init) {
  const response = await fetch(`${instance.origin}${path}`, {
    ...init,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${init?.method ?? "GET"} ${path} on ${instance.name} answered ${response.status}: ${text.slice(0, 300)}`)
  return JSON.parse(text)
}

const post = (instance, path, body) => request(instance, path, { body: JSON.stringify(body), method: "POST" })

async function settle(read, done, { idleMs = 15_000, timeoutMs = 120_000 } = {}) {
  const deadline = Date.now() + timeoutMs
  let last = await read()
  let lastChange = Date.now()
  while (!done(last) && Date.now() < deadline && Date.now() - lastChange < idleMs) {
    await sleep(500)
    const next = await read()
    if (JSON.stringify(next) !== JSON.stringify(last)) lastChange = Date.now()
    last = next
  }
  return last
}

function bootFailures(context) {
  return context.instances.filter((_, index) => !context.boot[index].ok).map(instance => instance.name)
}

function needInstances(context, names) {
  const down = bootFailures(context).filter(name => names.includes(name))
  if (down.length) throw new Error(`instance ${down.join(", ")} did not start (see the boot check)`)
  return names.map(name => context.instances.find(instance => instance.name === name))
}

const distribution = rows => rows.map(row => `${row.instance}=${row.count}`).join(" ") || "none"

async function poll(read, done, timeoutMs, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs
  let value = await read()
  while (!done(value) && Date.now() < deadline) {
    await sleep(intervalMs)
    value = await read()
  }
  return value
}

async function modelCalls(context, token) {
  return (await context.emulator.calls()).filter(call => JSON.stringify(call.messages).includes(token))
}

const journal = "vitehub_agent_invocations"

async function logClaims(context) {
  await context.sql`create table if not exists claim_log (invocation text not null, claim_id text not null, at timestamptz not null default now())`
  await context.sql.unsafe(`create or replace function log_claim() returns trigger language plpgsql as $$ begin
    if new.claim_id is not null and (tg_op = 'INSERT' or new.claim_id is distinct from old.claim_id) then
      insert into claim_log (invocation, claim_id) values (new.id, new.claim_id);
    end if;
    return new;
  end $$`)
  await context.sql.unsafe(`create or replace trigger log_claim after insert or update on ${journal} for each row execute function log_claim()`)
}

const journalEnd = async context => (await context.sql`select coalesce(max(sequence), 0)::int as sequence from ${context.sql(journal)}`)[0].sequence
const journalRows = (context, after) => context.sql`select id, status, claim_id from ${context.sql(journal)} where sequence > ${after} and agent_name = 'echo' order by sequence`

function chatBody(token) {
  const id = randomUUID().slice(0, 8)
  return { id: `chat-${id}`, messages: [{ id: `message-${id}`, parts: [{ text: token, type: "text" }], role: "user" }], submissionId: `submission-${id}` }
}

const chatPath = "/_vitehub/agents/echo/chat"

function chatRequest(instance, body, init) {
  return fetch(`${instance.origin}${chatPath}`, { body: JSON.stringify(body), headers: { "content-type": "application/json" }, method: "POST", ...init })
}

function streamEvents(text) {
  return text.split("\n\n").flatMap((block) => {
    const data = block.split("\n").find(line => line.startsWith("data: "))?.slice(6)
    if (!data || data === "[DONE]") return []
    try {
      return [JSON.parse(data)]
    }
    catch {
      return []
    }
  })
}

const streamText = events => events.filter(event => event.type === "text-delta").map(event => event.delta).join("")
const streamWords = Array.from({ length: 40 }, (_, index) => `word${index + 1}`).join(" ")

async function hostRoles(instances) {
  return Promise.all(instances.map(instance => request(instance, "/_vitehub/host/health").then(
    health => ({ name: instance.name, ...health.agents?.keeper }),
    error => ({ error: error.message, name: instance.name }),
  )))
}

const roleSummary = roles => roles.map(role => `${role.name}=${role.role ?? role.reason ?? role.error ?? role.status}`).join(" ")

export const checks = [
  {
    id: "boot",
    title: "three instances start and answer /api/health",
    async run(context) {
      const failed = context.instances.flatMap((instance, index) =>
        context.boot[index].ok ? [] : [`${instance.name}: ${context.boot[index].error}`])
      if (failed.length) return fail(failed.join("\n"))
      const expected = context.mode === "with-redis" ? "set" : "unset"
      const wrong = []
      for (const instance of context.instances) {
        const health = await request(instance, "/api/health")
        if (health.buildRedis !== expected) wrong.push(`the build saw REDIS_URL ${health.buildRedis}`)
        if (health.serverRedis !== expected) wrong.push(`${instance.name} saw REDIS_URL ${health.serverRedis}`)
      }
      if (wrong.length) return fail(`${context.mode}: ${[...new Set(wrong)].join(", ")}`)
      return pass(`a, b and c answer, REDIS_URL ${expected} in the build and the instances`)
    },
  },
  {
    id: "queue-once",
    title: "1,000 jobs each run exactly once",
    async run(context) {
      const [a] = needInstances(context, ["a", "b", "c"])
      const run = randomUUID().slice(0, 8)
      const ids = Array.from({ length: 1000 }, (_, index) => `${run}-${index}`)
      for (let start = 0; start < ids.length; start += 100) {
        const { errors } = await post(a, "/api/queue", { ids: ids.slice(start, start + 100) })
        if (errors.length) return fail(`useQueue().send failed: ${errors[0]}`)
      }
      const read = async () => {
        const [totals] = await context.sql`select count(*)::int as total, count(distinct key)::int as distinct from oracle_events where kind = 'job' and key like ${`${run}-%`}`
        return totals
      }
      await settle(read, value => value.distinct === ids.length)
      await sleep(2000)
      const final = await read()
      const byInstance = await context.sql`select instance, count(*)::int as count from oracle_events where kind = 'job' and key like ${`${run}-%`} group by instance order by instance`
      const detail = `${final.distinct}/${ids.length} jobs ran, ${final.total} runs (spread: ${distribution(byInstance)})`
      return final.distinct === ids.length && final.total === ids.length ? pass(detail) : fail(detail)
    },
  },
  {
    id: "rate-limit-shared",
    title: "a 10 per minute limit allows exactly 10 of 60 concurrent requests across all instances",
    async run(context) {
      const instances = needInstances(context, ["a", "b", "c"])
      if (new Date().getSeconds() > 45) await sleep((61 - new Date().getSeconds()) * 1000)
      const key = randomUUID()
      let allowed = 0
      for (let batch = 0; batch < 2; batch++) {
        const answers = await Promise.all(Array.from({ length: 30 }, (_, index) =>
          request(instances[index % 3], `/api/rate-limit?key=${key}`)))
        allowed += answers.filter(answer => answer.allowed).length
      }
      const detail = `${allowed} of 60 concurrent requests allowed over a, b and c (limit 10)`
      return allowed === 10 ? pass(detail) : fail(detail)
    },
  },
  {
    id: "realtime-fanout",
    title: "a Realtime message sent on A reaches a peer on B",
    async run(context) {
      const [a, b] = needInstances(context, ["a", "b"])
      const Y = context.appRequire("yjs")
      const { WebsocketProvider } = context.appRequire("y-websocket")
      const WebSocket = context.appRequire("ws")
      const room = `room-${randomUUID().slice(0, 8)}`
      const token = randomUUID()
      const connect = instance => new WebsocketProvider(
        `${instance.origin.replace("http", "ws")}/_vitehub/realtime/notes`,
        room,
        new Y.Doc(),
        { WebSocketPolyfill: WebSocket, disableBc: true },
      )
      const sender = connect(a)
      const control = connect(a)
      const peer = connect(b)
      const providers = [sender, control, peer]
      const sees = provider => [...provider.awareness.getStates().values()].some(state => state.token === token)
      try {
        const synced = await waitFor(() => providers.every(provider => provider.synced), 15_000)
        if (!synced) return fail(`peers did not sync with their rooms: ${providers.map(provider => provider.synced).join(", ")}`)
        sender.awareness.setLocalStateField("token", token)
        await waitFor(() => sees(control) && sees(peer), 5000)
        if (!sees(control)) return fail("the control peer on A did not get the message, so the room does not relay on one instance")
        if (!sees(peer)) return fail("the peer on B did not get the message from A in 5 s (the control peer on A did)")
        return pass("the peer on B got the message from A")
      }
      finally {
        for (const provider of providers) provider.destroy()
      }
    },
  },
  {
    id: "schedule-once",
    title: "each schedule occurrence runs once across instances",
    async run(context) {
      needInstances(context, ["a", "b", "c"])
      const after = new Date(context.startedAt)
      const read = () => context.sql`select key, count(*)::int as count, string_agg(instance, '' order by instance) as instances from oracle_events where kind = 'schedule' and key::timestamptz > ${after} group by key order by key`
      const rows = await settle(read, value => value.length > 0, { idleMs: 75_000, timeoutMs: 75_000 })
      if (!rows.length) return fail("no occurrence ran in 75 s")
      await sleep(10_000)
      const final = await read()
      const detail = final.map(row => `${row.key.slice(11, 16)}: ${row.count} run(s) on ${row.instances}`).join(", ")
      return final.every(row => row.count === 1) ? pass(detail) : fail(detail)
    },
  },
  {
    id: "migrations-once",
    title: "three cold starts apply the Database migrations once",
    async run(context) {
      needInstances(context, ["a", "b", "c"])
      const journal = await readdir(join(context.appDir, "server/databases/default/migrations"), { withFileTypes: true })
      const expected = journal.filter(entry => entry.isDirectory() && /^\d{14}_/.test(entry.name)).length
      const [state] = await context.sql`select to_regclass('drizzle.__drizzle_migrations') is not null as ledger, to_regclass('public.notes') is not null as notes`
      const applied = state.ledger ? (await context.sql`select count(*)::int as count from drizzle.__drizzle_migrations`)[0].count : 0
      const queries = await Promise.all(context.instances.map(instance =>
        request(instance, "/api/notes").then(() => "ok", () => "error")))
      const failed = context.instances.filter((_, index) => queries[index] !== "ok").map(instance => instance.name)
      const detail = [
        `${applied} of ${expected} migrations in the ledger`,
        `table notes ${state.notes ? "exists" : "is missing"}`,
        failed.length ? `/api/notes failed on ${failed.join(", ")}` : "/api/notes works on a, b and c",
      ].join(", ")
      return applied === expected && !failed.length ? pass(detail) : fail(detail)
    },
  },
  {
    id: "kv-shared",
    title: "a KV write on A is read on B",
    async run(context) {
      const [a, b] = needInstances(context, ["a", "b"])
      const key = `kv-${randomUUID()}`
      await post(a, "/api/kv", { key, value: "from-a" })
      const { value } = await request(b, `/api/kv?key=${key}`)
      return value === "from-a" ? pass("B read the value that A wrote") : fail(`B read ${JSON.stringify(value)} instead of "from-a"`)
    },
  },
  {
    id: "blob-shared",
    title: "a Blob written on A is read on B (shared store set in the config)",
    async run(context) {
      const [a, b] = needInstances(context, ["a", "b"])
      const path = `blob-${randomUUID()}.txt`
      await post(a, "/api/blob", { path, value: "from-a" })
      const { value } = await request(b, `/api/blob?path=${path}`)
      return value === "from-a" ? pass("B read the Blob that A wrote") : fail(`B read ${JSON.stringify(value)} instead of "from-a"`)
    },
  },
  {
    id: "workflow-shared",
    title: "a Workflow started on A completes once and B reads its result (OpenWorkflow set in the config)",
    async run(context) {
      const [a, b] = needInstances(context, ["a", "b", "c"])
      const token = randomUUID()
      const { id } = await post(a, "/api/workflow", { token })
      const run = await settle(() => request(b, `/api/workflow?id=${id}`), value => value.status === "completed" || value.status === "failed", { timeoutMs: 60_000 })
      const [{ count }] = await context.sql`select count(*)::int as count from oracle_events where kind = 'workflow' and key = ${token}`
      const detail = [
        `status ${run.status} on B with result ${JSON.stringify(run.result)}`,
        `the body ran ${count} time(s)`,
      ].join(", ")
      const ok = run.status === "completed" && run.result?.token === token && count === 1
      return ok ? pass(detail) : fail(detail)
    },
  },
  {
    id: "agent-journal-shared",
    title: "30 Agent Invocations over three instances give 30 journal rows, each claimed once and read on every instance",
    async run(context) {
      const instances = needInstances(context, ["a", "b", "c"])
      await logClaims(context)
      const after = await journalEnd(context)
      const run = `harness-${randomUUID().slice(0, 8)}`
      const prompts = Array.from({ length: 30 }, (_, index) => `${run}-${String(index).padStart(2, "0")}`)
      const answers = await Promise.all(prompts.map((prompt, index) => post(instances[index % 3], "/api/agent/run", { prompt }).then(
        answer => answer.text,
        error => `error: ${error.message}`,
      )))
      const wrong = answers.filter(answer => answer !== "harness reply")
      if (wrong.length) return fail(`${wrong.length} of 30 runs did not return the emulator reply: ${wrong[0]}`)
      const rows = await journalRows(context, after)
      if (!rows.length) return fail(`the 30 runs returned the emulator reply, but ${journal} has no row for them`)
      const claims = await context.sql`select invocation, count(distinct claim_id)::int as owners, min(claim_id) as claim from claim_log where invocation in ${context.sql(rows.map(row => row.id))} group by invocation`
      const calls = await modelCalls(context, run)
      const perPrompt = prompts.map(prompt => ({
        calls: calls.filter(call => JSON.stringify(call.messages).includes(prompt)).length,
        rows: 0,
      }))
      const reads = await Promise.all(rows.flatMap(row => instances.map(instance => request(instance, `/api/agent/invocation?id=${row.id}`).then(
        record => record?.status === "completed" ? "ok" : `${instance.name} read ${JSON.stringify(record)}`,
        error => error.message,
      ))))
      const unread = reads.filter(read => read !== "ok")
      const owners = Object.entries(Object.groupBy(claims, claim => claim.claim.split("/")[0])).map(([instance, items]) => ({ count: items.length, instance }))
      const detail = [
        `${rows.length} rows, ${rows.filter(row => row.status === "completed").length} completed`,
        `${claims.filter(claim => claim.owners === 1).length} claimed by one run (owners: ${distribution(owners)})`,
        `${calls.length} model calls (${perPrompt.filter(item => item.calls === 1).length} prompts called once)`,
        unread.length ? `${unread.length} of ${reads.length} reads failed: ${unread[0]}` : `a, b and c read all ${rows.length} rows`,
      ].join(", ")
      const ok = rows.length === 30
        && rows.every(row => row.status === "completed")
        && claims.length === 30 && claims.every(claim => claim.owners === 1)
        && perPrompt.every(item => item.calls === 1)
        && !unread.length
      return ok ? pass(detail) : fail(detail)
    },
  },
  {
    id: "agent-chat-turn-once",
    title: "a chat message sent to A, then to B after A restarts, gives one model call",
    async run(context) {
      const [a, b] = needInstances(context, ["a", "b"])
      const token = `harness-${randomUUID().slice(0, 8)}`
      const body = chatBody(token)
      const after = await journalEnd(context)
      const first = await chatRequest(a, body)
      const firstText = streamText(streamEvents(await first.text()))
      if (first.status !== 200 || firstText !== "harness reply") return fail(`A answered ${first.status} with ${JSON.stringify(firstText)}`)
      await context.restart("a")
      const second = await chatRequest(b, body)
      const secondText = streamText(streamEvents(await second.text()))
      const calls = await modelCalls(context, token)
      const rows = await journalRows(context, after)
      const detail = `A and B answered ${JSON.stringify(firstText)} and ${second.status} ${JSON.stringify(secondText)}, ${calls.length} model call(s), ${rows.length} journal row(s)`
      return second.status === 200 && secondText === firstText && calls.length === 1 && rows.length === 1 ? pass(detail) : fail(detail)
    },
  },
  {
    id: "agent-recovery",
    title: "an Invocation on A that A leaves when it is killed gets one final state from B or C within the claim expiry",
    async run(context) {
      const [a] = needInstances(context, ["a", "b", "c"])
      await logClaims(context)
      const token = `slow-${randomUUID().slice(0, 8)}`
      const after = await journalEnd(context)
      await post(a, "/api/agent/start", { prompt: token })
      const readInvocation = async () => (await journalRows(context, after))[0]
      const runningOnA = row => row?.status === "running" && row.claim_id?.startsWith("a/")
      const running = await poll(readInvocation, runningOnA, 30_000)
      if (!runningOnA(running)) return fail(`the Invocation did not run on A in 30 s: ${JSON.stringify(running)}`)
      const started = await poll(() => modelCalls(context, token), calls => calls.length > 0, 10_000)
      if (!started.length) return fail("A did not call the model in 10 s")
      const active = await readInvocation()
      if (!runningOnA(active) || active.id !== running.id || active.claim_id !== running.claim_id) {
        return fail(`A lost its original claim before it could be killed: ${JSON.stringify(active)}`)
      }
      const killedAt = Date.now()
      try {
        await context.kill("a")
        const readKilledInvocation = async () => (await journalRows(context, after)).find(row => row.id === running.id)
        const settled = await poll(readKilledInvocation, row => row && row.status !== "running" && row.status !== "pending", 90_000, 1000)
        const seconds = Math.round((Date.now() - killedAt) / 1000)
        await sleep(20_000)
        const rows = await journalRows(context, after)
        const claims = (await context.sql`select claim_id from claim_log where invocation = ${running.id} order by at`).map(row => row.claim_id)
        const owners = claims.map(claim => claim.split("/")[0])
        const originalClaim = claims.indexOf(running.claim_id)
        const tookOver = originalClaim >= 0 && originalClaim < claims.length - 1 && ["b", "c"].includes(owners.at(-1))
        const calls = await modelCalls(context, token)
        const detail = [
          `status ${settled?.status ?? "missing"} ${seconds} s after A was killed`,
          `${rows.length} row(s), status ${rows.map(row => row.status).join(", ")} 20 s later`,
          `claims by ${owners.join(", ")}`,
          `${calls.length} model call(s)`,
        ].join(", ")
        const ok = settled?.status === "failed" && seconds <= 60 && tookOver && rows.length === 1 && rows[0].id === running.id && rows[0].status === "failed" && calls.length === 1
        return ok ? pass(detail) : fail(detail)
      }
      finally {
        await context.restart("a")
      }
    },
  },
  {
    id: "agent-process-host-single",
    title: "one instance holds the Agent process host, and another one takes it over after the holder stops",
    async run(context) {
      const instances = needInstances(context, ["a", "b", "c"])
      const holders = roles => roles.filter(role => role.role === "holder")
      const steady = roles => holders(roles).length === 1 && roles.filter(role => role.role === "standby").length === roles.length - 1
      const before = await poll(() => hostRoles(instances), steady, 45_000, 1000)
      if (!steady(before)) return fail(`no single holder in 45 s: ${roleSummary(before)}`)
      const holder = instances.find(instance => instance.name === holders(before)[0].name)
      const lease = async () => (await context.sql`select owner, expires_at > (extract(epoch from clock_timestamp()) * 1000)::bigint as live from vitehub_leases where key = 'agent-process-host:keeper'`)[0]
      const owner = await lease()
      if (owner?.owner !== holder.name || !owner.live) return fail(`${holder.name} reports holder, but the Lease names ${JSON.stringify(owner)}`)
      const since = new Date()
      const others = instances.filter(instance => instance !== holder)
      try {
        await context.stop(holder.name)
        const stoppedAt = Date.now()
        const readHandoff = async () => ({
          roles: await hostRoles(others),
          events: await context.sql`select kind, instance from oracle_events where key = 'keeper' and kind in ('host-start', 'host-close') and at >= ${since} order by id`,
        })
        const { roles: after, events } = await poll(readHandoff, ({ roles, events }) => steady(roles) && events.some(event => event.kind === "host-start"), 45_000, 1000)
        const seconds = Math.round((Date.now() - stoppedAt) / 1000)
        if (!steady(after)) return fail(`no instance took over in 45 s after ${holder.name} stopped: ${roleSummary(after)}`)
        const next = await lease()
        const detail = [
          `${holder.name} held the host, ${holders(after)[0].name} took it over ${seconds} s after ${holder.name} stopped`,
          `Lease owner ${next?.owner}`,
          `host events: ${events.map(event => `${event.kind}@${event.instance}`).join(", ") || "none"}`,
        ].join(", ")
        const starts = events.filter(event => event.kind === "host-start")
        const ok = next?.owner === holders(after)[0].name && next.live && starts.length === 1 && starts[0].instance === next.owner
          && events.findIndex(event => event.kind === "host-close" && event.instance === holder.name) === 0
        return ok ? pass(detail) : fail(detail)
      }
      finally {
        await context.restart(holder.name)
      }
    },
  },
  {
    id: "agent-stream-resume",
    title: "a chat stream read in part on A and then on B is complete and in order",
    async run(context) {
      const [a, b] = needInstances(context, ["a", "b"])
      const token = `stream-${randomUUID().slice(0, 8)}`
      const body = chatBody(token)
      const [{ sequence }] = await context.sql`select coalesce(max(sequence), 0) as sequence from vitehub_agent_chat_streams`
      const controller = new AbortController()
      const response = await chatRequest(a, body, { signal: controller.signal })
      if (response.status !== 200) return fail(`A answered ${response.status}: ${(await response.text()).slice(0, 300)}`)
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let read = ""
      let prefix = ""
      let deltas = 0
      let finished = false
      while (deltas < 5 && !finished) {
        const { done, value } = await reader.read()
        if (done) break
        read += decoder.decode(value, { stream: true })
        const end = read.lastIndexOf("\n\n")
        prefix = end < 0 ? "" : read.slice(0, end + 2)
        const events = streamEvents(prefix)
        deltas = events.filter(event => event.type === "text-delta").length
        finished = events.some(event => event.type === "finish")
      }
      controller.abort()
      if (deltas < 5 || finished) return fail(`A sent ${deltas} text deltas, finish ${finished ? "seen" : "missing"}; expected at least five deltas from a live stream`)
      const partial = streamText(streamEvents(prefix))
      const resumed = await fetch(`${b.origin}${chatPath}?id=${body.id}`)
      const streams = await context.sql`select state from vitehub_agent_chat_streams where sequence > ${sequence}`
      if (streams.length !== 1 || streams[0].state !== "open") {
        await resumed.body?.cancel()
        return fail(`expected one open stream when B connected; found ${streams.map(stream => stream.state).join(", ") || "none"}`)
      }
      const replay = await resumed.text()
      const events = streamEvents(replay)
      const calls = await modelCalls(context, token)
      const detail = [
        `A sent ${JSON.stringify(partial)}`,
        `B answered ${resumed.status} with ${streamText(events).split(" ").length} words${replay.startsWith(prefix) ? ", A's bytes first" : ", not starting with A's bytes"}`,
        `finish ${events.some(event => event.type === "finish") ? "seen" : "missing"}`,
        `${calls.length} model call(s)`,
      ].join(", ")
      const ok = resumed.status === 200 && partial.length > 0 && replay.startsWith(prefix)
        && streamText(events) === streamWords && events.some(event => event.type === "finish") && calls.length === 1
      return ok ? pass(detail) : fail(detail)
    },
  },
  {
    id: "agent-workspace-shared",
    title: "a Workspace snapshot on A is read on B, and two snapshots on one head give exactly one conflict",
    async run(context) {
      const [a, b] = needInstances(context, ["a", "b"])
      const path = `notes/${randomUUID().slice(0, 8)}.txt`
      const { head } = await request(a, "/api/workspace/read")
      const first = await post(a, "/api/workspace/commit", { ifHead: head, path, value: "from-a" })
      if (!first.id) return fail(`the snapshot on A failed: ${JSON.stringify(first)}`)
      const seen = await request(b, `/api/workspace/read?path=${path}`)
      if (seen.head !== first.id || seen.value !== "from-a") return fail(`B read head ${seen.head} with ${JSON.stringify(seen.value)}, A wrote ${first.id} with "from-a"`)
      const results = await Promise.all([
        post(a, "/api/workspace/commit", { ifHead: first.id, path, value: "second-a" }),
        post(b, "/api/workspace/commit", { ifHead: first.id, path, value: "second-b" }),
      ])
      const winners = results.filter(result => result.id)
      const conflicts = results.filter(result => result.conflict).length
      const final = await request(b, `/api/workspace/read?path=${path}`)
      const detail = `B read A's snapshot, then ${winners.length} of 2 snapshots on one head won and ${conflicts} conflicted, head ${final.value}`
      const winner = results.findIndex(result => result.id)
      const ok = winners.length === 1 && conflicts === 1 && final.head === winners[0].id && final.value === ["second-a", "second-b"][winner]
      return ok ? pass(detail) : fail(detail)
    },
  },
  {
    id: "queue-failover",
    title: "jobs queued on A run on another instance after A stops",
    async run(context) {
      const [a] = needInstances(context, ["a", "b", "c"])
      const run = randomUUID().slice(0, 8)
      const ids = Array.from({ length: 20 }, (_, index) => `${run}-${index}`)
      const { errors } = await post(a, "/api/queue", { delay: "5s", ids })
      if (errors.length) return fail(`useQueue().send failed: ${errors[0]}`)
      await context.stop("a")
      const read = async () => {
        const [totals] = await context.sql`select count(*)::int as total, count(distinct key)::int as distinct from oracle_events where kind = 'job' and key like ${`${run}-%`}`
        return totals
      }
      const final = await settle(read, value => value.distinct === ids.length, { idleMs: 20_000, timeoutMs: 60_000 })
      const byInstance = await context.sql`select instance, count(*)::int as count from oracle_events where kind = 'job' and key like ${`${run}-%`} group by instance order by instance`
      const detail = `${final.distinct}/${ids.length} delayed jobs ran after A stopped, ${final.total} runs (spread: ${distribution(byInstance)})`
      return final.distinct === ids.length && final.total === ids.length ? pass(detail) : fail(detail)
    },
  },
]

async function waitFor(condition, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) return false
    await sleep(100)
  }
  return true
}
