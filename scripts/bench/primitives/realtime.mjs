import { resolve } from "node:path"

import { compareOptions, importFrom, loadVariants, printGain } from "./compare.mjs"
import { measure, parseBenchArgs, report } from "./harness.mjs"

const args = parseBenchArgs(compareOptions)
const out = args.out ? resolve(args.out) : undefined
const load = name => importFrom("packages/realtime", name)
const Y = await load("yjs")
const awarenessProtocol = await load("y-protocols/awareness")
const servers = await loadVariants("packages/realtime", "internal/server.ts", args.baseline)
const awarenesses = await loadVariants("packages/realtime", "awareness.ts", args.baseline)

const maxAwarenessClients = 1024
const always = () => true

function seedText(size) {
  const document = new Y.Doc()
  const text = document.getText("body")
  let seed = 1
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648)
  document.transact(() => {
    text.insert(0, "x")
    for (let index = 1; index < size; index++) text.insert(next() % text.length, "a")
  })
  return document
}

function pair(size) {
  const server = new Y.Doc()
  Y.applyUpdate(server, Y.encodeStateAsUpdate(seedText(size)))
  const client = new Y.Doc()
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server))
  return { client, server }
}

function editOf(client, index) {
  let captured
  const handler = (update) => { captured = update }
  client.on("update", handler)
  const text = client.getText("body")
  text.insert((index * 7919) % (text.length + 1), "b")
  client.off("update", handler)
  return captured
}

const results = []
for (const n of args.sizes) {
  const labels = Object.keys(servers)
  const docs = Object.fromEntries(labels.map(label => [label, pair(n)]))
  const rawDoc = pair(n)
  const cases = {
    "sync update, one edit": {
      raw: async (index) => {
        Y.applyUpdate(rawDoc.server, editOf(rawDoc.client, index), "raw")
        return true
      },
      variants: label => async (index) => {
        const message = servers[label].encodeSyncUpdate(editOf(docs[label].client, index))
        servers[label].applyRealtimeSyncMessage(message, docs[label].server, "peer")
        return true
      },
    },
  }
  if (n <= maxAwarenessClients) {
    const rooms = Object.fromEntries(labels.map((label) => {
      const awareness = new awarenessProtocol.Awareness(new Y.Doc())
      awareness.setLocalState(null)
      const owners = awarenesses[label].createRealtimeAwarenessOwners()
      const peers = Array.from({ length: n }, () => ({}))
      const states = peers.map((_, index) => {
        const local = new awarenessProtocol.Awareness(new Y.Doc())
        local.setLocalState({ cursor: index })
        return { local, peer: peers[index] }
      })
      for (const { local, peer } of states) owners.apply(awareness, peer, awarenessProtocol.encodeAwarenessUpdate(local, [local.clientID]))
      return [label, { awareness, owners, state: states[0] }]
    }))
    const rawAwareness = new awarenessProtocol.Awareness(new Y.Doc())
    rawAwareness.setLocalState(null)
    const rawStates = Array.from({ length: n }, (_, index) => {
      const local = new awarenessProtocol.Awareness(new Y.Doc())
      local.setLocalState({ cursor: index })
      awarenessProtocol.applyAwarenessUpdate(rawAwareness, awarenessProtocol.encodeAwarenessUpdate(local, [local.clientID]), "raw")
      return local
    })
    cases["awareness update, one client of n"] = {
      raw: async (index) => {
        rawStates[0].setLocalState({ cursor: index + n })
        awarenessProtocol.applyAwarenessUpdate(rawAwareness, awarenessProtocol.encodeAwarenessUpdate(rawStates[0], [rawStates[0].clientID]), "raw")
        return true
      },
      variants: label => async (index) => {
        const { awareness, owners, state } = rooms[label]
        state.local.setLocalState({ cursor: index + n })
        owners.apply(awareness, state.peer, awarenessProtocol.encodeAwarenessUpdate(state.local, [state.local.clientID]))
        return true
      },
    }
  }
  for (const [name, spec] of Object.entries(cases)) {
    const variants = { raw: spec.raw }
    for (const label of labels) variants[label] = spec.variants(label)
    const iterations = n >= 100000 ? 30 : args.iterations
    results.push(await measure({ check: always, iterations, name, rounds: args.rounds, size: n, variants }))
    console.error(`realtime ${name} n=${n} done`)
  }
}
await report(results, out, "calls")
printGain(results)
process.exit(0)
