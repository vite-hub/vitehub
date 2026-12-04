import { createCommentVNode, createSSRApp, h } from "vue"
import { renderToString } from "vue/server-renderer"
import { expect, it } from "vitest"

import { emailSubjectContextKey, EmailSubject } from "../src/vue.ts"

import type { EmailVueContext } from "../src/vue.ts"

it("leaves comment nodes out of the EmailSubject text", async () => {
  const context: EmailVueContext = {}
  const app = createSSRApp({ render: () => h(EmailSubject, null, { default: () => ["Join Docs", createCommentVNode("v-if"), " (free trial)", createCommentVNode("note")] }) })
  await renderToString(app, context)
  expect(context[emailSubjectContextKey]).toBe("Join Docs (free trial)")
})
