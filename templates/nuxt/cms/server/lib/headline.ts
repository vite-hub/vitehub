import { defineAgent, runAgent } from "vite-hub/agent"
import { content } from "vite-hub/agent/capabilities"
import { z } from "zod"
import publication from "../content"

const failure = z.object({ ok: z.literal(false), error: z.object({ message: z.string() }) })
const draft = z.object({ data: z.record(z.string(), z.unknown()), body: z.string(), digest: z.string() })
const read = z.union([failure, z.object({ ok: z.literal(true), document: draft })])
const save = z.union([failure, z.object({ ok: z.literal(true) })])

export async function draftHeadline(id: string, title: string) {
  const agent = defineAgent({
    capabilities: [content({ collections: ["pages"], operations: ["read", "write"] })],
    driver: {
      async run({ tools }) {
        const target = { collection: "pages", id }
        const current = read.parse(await tools!.content_get_document!.execute!({ ...target, ref: "draft" }))
        if (!current.ok) throw new Error(current.error.message)
        const { data, body, digest } = current.document
        const saved = save.parse(await tools!.content_save_draft!.execute!({
          ...target, data: { ...data, title }, body, ifDigest: digest,
        }))
        if (!saved.ok) throw new Error(saved.error.message)
        return title
      },
    },
  })
  const invoker = { kind: "editor", id: "headline", meta: { pageId: id } }
  const [error] = await runAgent(agent, { prompt: title, context: { invoker } }, {
    runtimeContext: { capabilities: { content: publication } },
  })
  if (error) throw error
}
