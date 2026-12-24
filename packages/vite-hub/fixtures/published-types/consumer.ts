import { defineConfig } from "vite"
import { vitehub } from "vite-hub"
import { codexDriver, defineAgent } from "vite-hub/agent"
import { otlp } from "vite-hub/agent/capabilities"
import type {
  BuiltInAgentDriver,
  BuiltInAgentDriverName,
  ClaudeCodeDriverOptions,
  CodexDriverOptions,
} from "vite-hub/agent"
import * as agentCloudflare from "vite-hub/agent/cloudflare"
import * as agentEval from "vite-hub/agent/eval"
import * as agentServer from "vite-hub/agent/server"
import * as agentSqliteState from "vite-hub/agent/state"
import { useAgent, useChat } from "vite-hub/agent/vue"
import * as authAgent from "vite-hub/auth/agent"
import { createAuthClient, useUserSession } from "vite-hub/auth/vue"
import { analytics } from "vite-hub/analytics"
import { track } from "vite-hub/analytics/client"
import { webPush } from "vite-hub/web-push"
import { webPush as webPushClient } from "vite-hub/web-push/client"
import { createCompressor, type Compressor, type Encoding } from "vite-hub/compress"
import { decodeUrlState, encodeUrlState } from "vite-hub/compress/url"
import { useUrlState } from "vite-hub/compress/vue"
import { defineChannel, type ChannelEvent, type ChannelHandler } from "vite-hub/channels"
import { discord, type ChatMention } from "vite-hub/channels/adapters"
import type { SandboxDefinition } from "vite-hub/sandbox"
import { useDatabase } from "vite-hub/database"
import { defineEnvProvider, env, type SecretEnv } from "vite-hub/env"
import * as markdownTemplate from "vite-hub/markdown-template"
import viteHubNuxtModule from "vite-hub/nuxt"
import * as scheduleOs from "vite-hub/schedule/os"
import * as justBashShell from "vite-hub/shell/providers/just-bash"
import * as workspaceLoader from "vite-hub/workspace/loader"
import * as workspaceServer from "vite-hub/workspace/server"

declare module "vite-hub/database" {
  interface DatabaseRegistry {
    default: {
      schema: { notes: { title: string } }
    }
  }
}

export const appFacingModules = [
  agentCloudflare,
  agentEval,
  agentServer,
  agentSqliteState,
  authAgent,
  markdownTemplate,
  scheduleOs,
  justBashShell,
  workspaceLoader,
  workspaceServer,
]

export const responseCompressor: Compressor = createCompressor({ encodings: ["br", "gzip"] satisfies Encoding[] })
export const compressedToken: string = encodeUrlState({ page: 1 })
export const decodedToken: unknown = decodeUrlState(compressedToken)
export const urlFilters = useUrlState("f", { page: 1 })
export const compressDefaults = vitehub({ compress: true })
export const analyticsKv = vitehub({ analytics: { driver: "kv", retention: "30d" } })
export const webPushApp = vitehub({ auth: true, webPush: true })
export const pushed = webPush.send({ to: { user: "ada" }, title: "Build finished", url: "/builds/42" })
export const webPushStatus = webPushClient.status()
export const visitorsByDay = analytics.query({ metric: "visitors", every: "day", since: "7d" })
export const trackBrowserEvent: typeof track = track
export const compressAlways = vitehub({ compress: { mode: "always", encodings: ["gzip"] } })

export const nuxtModule = viteHubNuxtModule
export const customAuthClient = createAuthClient({ basePath: "/auth" })
export const userSession = useUserSession(customAuthClient)
export const supportChat = useChat(useAgent("support"))
const onMention = ((event: ChannelEvent<ChatMention>) => event.data.thread) satisfies ChannelHandler<ChatMention>
export const supportChannel = defineChannel({ adapter: discord(), on: { mention: onMention } })
export const notesTable = useDatabase("default").schema.notes
export const builtInAgent = defineAgent({
  capabilities: [otlp({
    endpoint: "https://telemetry.example/otlp",
    headers: context => ({ "x-otlp-signal": context.signal }),
    live: true,
  })],
  driver: codexDriver(),
  runtime: false,
})
export const builtInSandbox = { runtime: "trusted-host" } satisfies SandboxDefinition
export const builtInAgentName = "codex" satisfies BuiltInAgentDriverName
export const configuredCodex = codexDriver({ permissions: "ask" }) satisfies BuiltInAgentDriver
export const codexOptions = { model: "gpt-5.5" } satisfies CodexDriverOptions
export const claudeCodeOptions = { env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } } satisfies ClaudeCodeDriverOptions
export const credentialsProvider = defineEnvProvider<{
  credentialsGatewayKey: SecretEnv<string>
}>({
  read: async ({ env: serverEnv, keys }) => Object.fromEntries(keys.map(key => [key, serverEnv.credentialsGatewayKey.unseal()])),
})

export default defineConfig({
  plugins: [vitehub({
    name: "published-consumer",
    host: "node",
    agent: true,
    blob: true,
    database: true,
    env: {
      providers: { credentials: "./credentials-provider.ts" },
      server: {
        GH_TOKEN: env(),
        credentialsGatewayKey: env({ secret: true }),
        githubToken: env({ secret: true, source: env.provider("credentials", "github/token") }),
      },
    },
    workflow: true,
    workspace: true,
  })],
})
