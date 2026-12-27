import { isRecord } from "@vite-hub/internal/object"

import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { channelEnvValue } from "@vite-hub/channels/server"
import { cleanSecret } from "@vite-hub/channels/server/internal"

import type { ChannelEvent, ChannelReceiveOutcome } from "@vite-hub/channels"
import type { ChatMention } from "@vite-hub/channels/adapters"

/** The Discord Gateway that a Daemon connects to when no `url` is set. */
export const discordGatewayUrl = "wss://gateway.discord.gg/?v=10&encoding=json"

/**
 * `GUILD_MESSAGES` and `DIRECT_MESSAGES`. Discord sends the content of a message that mentions the bot, and of a direct
 * message, without the privileged `MESSAGE_CONTENT` intent.
 */
export const discordGatewayIntents: number = (1 << 9) | (1 << 12)

/** What the Daemon stores in its state, so a new process resumes the session and Discord replays the missed events. */
export interface DiscordGatewaySession {
  botUserId: string
  resumeUrl: string
  /** The sequence number of the last event that the Daemon handled. */
  seq: number | null
  sessionId: string
}

/** The fields of a Discord `MESSAGE_CREATE` event that the Daemon reads. */
export interface DiscordGatewayMessage {
  author: { bot?: boolean, global_name?: string | null, id: string, username: string }
  channel_id: string
  content: string
  guild_id?: string
  id: string
  mentions?: Array<{ id: string }>
}

/** The WebSocket constructor that the Daemon uses. The default is the global `WebSocket` of Node.js and Workers. */
export type DiscordGatewaySocket = new (url: string) => WebSocket

export interface RunDiscordGatewayOptions {
  token: string
  signal: AbortSignal
  /** The first URL. A resumed session uses its `resume_gateway_url`. */
  url?: string
  intents?: number
  /** A saved session to resume. */
  session?: DiscordGatewaySession
  /** Runs after READY, at most every `saveMs` while events arrive, and when a connection ends. `null` drops the session. */
  onSession: (session: DiscordGatewaySession | null) => Promise<void> | void
  /** Runs for each message that mentions the bot, or each direct message to it, one at a time and in order. */
  onMention: (message: DiscordGatewayMessage) => Promise<void> | void
  /** The first delay before a new connection after a failed one. It doubles up to `maxBackoffMs`. Default: 1 s. */
  backoffMs?: number
  /** Default: 60 s. */
  maxBackoffMs?: number
  /** Default: 5 s. */
  saveMs?: number
  WebSocket?: DiscordGatewaySocket
}

interface GatewayPayload {
  d?: unknown
  op: number
  s?: number | null
  t?: string | null
}

interface ConnectionEnd {
  resumable: boolean
  ready: boolean
}

const fatalCloseCodes = new Set([4004, 4010, 4011, 4012, 4013, 4014])
const newSessionCloseCodes = new Set([4007, 4009])
const resumeCloseCode = 4000

function readPayload(data: unknown): GatewayPayload | undefined {
  if (typeof data !== "string") return undefined
  let value: unknown
  try {
    value = JSON.parse(data)
  }
  catch {
    return undefined
  }
  if (!isRecord(value) || typeof value.op !== "number") return undefined
  return { op: value.op, d: value.d, s: typeof value.s === "number" ? value.s : null, t: typeof value.t === "string" ? value.t : null }
}

function readMessage(value: unknown): DiscordGatewayMessage | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.channel_id !== "string" || !isRecord(value.author) || typeof value.author.id !== "string") return undefined
  // SAFETY: Discord sends the documented MESSAGE_CREATE shape; the checks above cover the fields that select the message.
  return value as unknown as DiscordGatewayMessage
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })
}

/** Whether the bot must answer the message: it mentions the bot, or it is a direct message. The bot's own messages do not count. */
export function isDiscordMention(message: DiscordGatewayMessage, botUserId: string): boolean {
  if (message.author.id === botUserId) return false
  return message.guild_id === undefined || (message.mentions ?? []).some(user => user.id === botUserId)
}

/** The `mention` event of a Discord Channel for a Gateway message. */
export function discordMentionEvent(message: DiscordGatewayMessage): ChannelEvent<ChatMention> {
  return {
    name: "mention",
    id: message.id,
    data: {
      author: { id: message.author.id, isBot: message.author.bot === true, name: message.author.global_name || message.author.username },
      direct: message.guild_id === undefined,
      id: message.id,
      text: message.content,
      thread: `discord:${message.guild_id ?? "@me"}:${message.channel_id}`,
    },
  }
}

/**
 * Keeps one Discord Gateway connection open until `signal` aborts. It identifies with `intents`, sends heartbeats,
 * resumes the session with its ID and sequence number after a drop, and waits longer after each failed connection.
 * It throws when Discord rejects the token or the intents, because a new connection fails the same way.
 */
export async function runDiscordGateway(options: RunDiscordGatewayOptions): Promise<void> {
  const Socket = options.WebSocket ?? globalThis.WebSocket
  const backoffMs = options.backoffMs ?? 1_000
  const maxBackoffMs = options.maxBackoffMs ?? 60_000
  const saveMs = options.saveMs ?? 5_000
  const { signal } = options
  let session = options.session
  let failures = 0
  let saved = JSON.stringify(session ?? null)
  let savedAt = 0

  async function save(force = false): Promise<void> {
    const value = JSON.stringify(session ?? null)
    if (value === saved || (!force && Date.now() - savedAt < saveMs)) return
    await options.onSession(session ? { ...session } : null)
    saved = value
    savedAt = Date.now()
  }

  function connect(): Promise<ConnectionEnd> {
    return new Promise((resolve, reject) => {
      const socket = new Socket(session?.resumeUrl ? withGatewayQuery(session.resumeUrl) : options.url ?? discordGatewayUrl)
      let received = session?.seq ?? null
      let acknowledged = true
      let ready = false
      let handoffFailed = false
      let ending: ConnectionEnd | Error | undefined
      let heartbeat: ReturnType<typeof setTimeout> | undefined
      let queue = Promise.resolve()
      const helloTimer = setTimeout(() => close({ ready, resumable: true }), 30_000)

      function send(payload: GatewayPayload) {
        if (socket.readyState === 1) socket.send(JSON.stringify(payload))
      }
      function close(end: ConnectionEnd | Error, code = resumeCloseCode) {
        ending ??= end
        clearTimeout(helloTimer)
        clearTimeout(heartbeat)
        if (socket.readyState === 0 || socket.readyState === 1) socket.close(code)
        else finish()
      }
      function finish() {
        clearTimeout(helloTimer)
        clearTimeout(heartbeat)
        signal.removeEventListener("abort", abort)
        const end = ending ?? { ready, resumable: true }
        void queue.then(() => {
          if (end instanceof Error) reject(end)
          else resolve(handoffFailed ? { ...end, ready: false } : end)
        })
      }
      function startHeartbeat(interval: number) {
        const beat = () => {
          if (!acknowledged) {
            close({ ready, resumable: true })
            return
          }
          acknowledged = false
          send({ op: 1, d: received })
          heartbeat = setTimeout(beat, interval)
        }
        heartbeat = setTimeout(beat, Math.floor(interval * Math.random()))
      }
      function abort() {
        close({ ready, resumable: true })
      }
      function enqueue(task: () => Promise<void>, failure: string) {
        queue = queue.then(task).catch((error: unknown) => console.error(`[vitehub:agent] ${failure}`, error))
      }
      function handleDispatch(seq: number | null, message?: DiscordGatewayMessage) {
        enqueue(async () => {
          if (!session || handoffFailed) return
          if (message && isDiscordMention(message, session.botUserId)) {
            try {
              await options.onMention(message)
            }
            catch (error) {
              handoffFailed = true
              console.error(`[vitehub:agent] The Discord Gateway Daemon could not hand message ${message.id} to the Channel.`, error)
              close({ ready: false, resumable: true })
              return
            }
          }
          session.seq = seq
          await save()
        }, "The Discord Gateway Daemon could not save its session.")
      }

      signal.addEventListener("abort", abort, { once: true })
      socket.addEventListener("close", (event) => {
        if (!ending) {
          if (fatalCloseCodes.has(event.code)) ending = agentDiagnostics.AGENT_R0896({ message: `Discord closed the Gateway with ${event.code}${event.reason ? ` (${event.reason})` : ""}. Check the bot token and the intents of the bot.` })
          else ending = { ready, resumable: !newSessionCloseCodes.has(event.code) }
        }
        finish()
      })
      socket.addEventListener("message", (event) => {
        const payload = readPayload(event.data)
        if (!payload) return
        if (typeof payload.s === "number") received = payload.s
        if (payload.op === 10) {
          clearTimeout(helloTimer)
          const interval = isRecord(payload.d) && typeof payload.d.heartbeat_interval === "number" ? payload.d.heartbeat_interval : 41_250
          startHeartbeat(interval)
          if (session) send({ op: 6, d: { token: options.token, session_id: session.sessionId, seq: session.seq } })
          else send({ op: 2, d: { token: options.token, intents: options.intents ?? discordGatewayIntents, properties: { os: "linux", browser: "vitehub", device: "vitehub" } } })
          return
        }
        if (payload.op === 11) acknowledged = true
        else if (payload.op === 1) send({ op: 1, d: received })
        else if (payload.op === 7) close({ ready, resumable: true })
        else if (payload.op === 9) {
          close({ ready, resumable: payload.d === true })
        }
        else if (payload.op === 0 && payload.t === "READY" && isRecord(payload.d) && isRecord(payload.d.user)) {
          const { resume_gateway_url: resumeUrl, session_id: sessionId, user } = payload.d
          if (typeof sessionId !== "string" || typeof user.id !== "string") return
          ready = true
          session = { botUserId: user.id, resumeUrl: typeof resumeUrl === "string" ? resumeUrl : options.url ?? discordGatewayUrl, seq: received, sessionId }
          enqueue(() => save(true), "The Discord Gateway Daemon could not save its session.")
        }
        else if (payload.op === 0 && typeof payload.s === "number") {
          if (payload.t === "RESUMED") ready = true
          handleDispatch(payload.s, payload.t === "MESSAGE_CREATE" ? readMessage(payload.d) : undefined)
        }
      })
    })
  }

  while (!signal.aborted) {
    const end = await connect()
    if (!end.resumable) session = undefined
    await save(true)
    if (signal.aborted) return
    failures = end.ready ? 0 : failures + 1
    const wait = failures === 0 ? 0 : Math.min(maxBackoffMs, backoffMs * 2 ** (failures - 1))
    await delay(end.resumable ? wait : Math.max(wait, 1_000 + Math.random() * 4_000), signal)
  }
}

function withGatewayQuery(url: string): string {
  const parsed = new URL(url)
  if (!parsed.searchParams.has("v")) parsed.searchParams.set("v", "10")
  if (!parsed.searchParams.has("encoding")) parsed.searchParams.set("encoding", "json")
  return parsed.toString()
}

/** The context of a Daemon run, as `@vite-hub/daemon` passes it. */
export interface DiscordGatewayDaemonContext {
  signal: AbortSignal
  state: {
    get(): Promise<DiscordGatewaySession | null | undefined>
    set(value: DiscordGatewaySession | null): Promise<void>
  }
}

export interface DiscordGatewayDaemonOptions {
  /** Default: the `botToken` of `env.server.discord`, or `DISCORD_BOT_TOKEN`. */
  token?: string
  url?: string
  intents?: number
  backoffMs?: number
  WebSocket?: DiscordGatewaySocket
  /** Default: `useChannel(channel).receive`. */
  receive?: (event: ChannelEvent<ChatMention>) => Promise<ChannelReceiveOutcome>
}

async function channelReceiver(channel: string): Promise<(event: ChannelEvent<ChatMention>) => Promise<ChannelReceiveOutcome>> {
  const { useChannel } = await import("@vite-hub/channels/server")
  const client = useChannel(channel)
  return async event => await client.receive(event)
}

/**
 * The Daemon that `vitehub()` generates for a Discord Channel with an `on.mention` handler. It keeps the Gateway open
 * and hands each message that mentions the bot to `useChannel(channel).receive()`, so the handler runs once per
 * message, and through the Queue when the app has one.
 */
export function discordGatewayDaemon(channel: string, options: DiscordGatewayDaemonOptions = {}): {
  disabled: () => Promise<string | undefined>
  run: (context: DiscordGatewayDaemonContext) => Promise<void>
} {
  return {
    async disabled() {
      if (cleanSecret(options.token ?? await channelEnvValue("discord", "botToken", {}))) return undefined
      return `Set DISCORD_BOT_TOKEN to turn on the Discord Channel "${channel}".`
    },
    async run({ signal, state }) {
      const token = cleanSecret(options.token ?? await channelEnvValue("discord", "botToken", { abortSignal: signal }))
      if (!token) throw agentDiagnostics.AGENT_R0896({ message: `The Discord Channel "${channel}" has an \`on.mention\` handler, so its Daemon keeps the Discord Gateway open. Set DISCORD_BOT_TOKEN.` })
      const receive = options.receive ?? await channelReceiver(channel)
      await runDiscordGateway({
        ...options.backoffMs === undefined ? {} : { backoffMs: options.backoffMs },
        ...options.intents === undefined ? {} : { intents: options.intents },
        ...options.url === undefined ? {} : { url: options.url },
        ...options.WebSocket ? { WebSocket: options.WebSocket } : {},
        ...await state.get().then(session => session ? { session } : {}),
        token,
        signal,
        onSession: session => state.set(session),
        async onMention(message) {
          const [error, result] = await receive(discordMentionEvent(message))
          if (error) throw error
          if (result.status === "ignored") console.warn(`[vitehub:agent] The Discord Channel "${channel}" has no \`on.mention\` handler, so message ${message.id} was ignored.`)
        },
      })
    },
  }
}
