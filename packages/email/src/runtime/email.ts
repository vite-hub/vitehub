import definition, { emailPreview, renderEmailTemplate } from "#vitehub/email/definition"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { withRetryable } from "@vite-hub/runtime"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import { createEmailClient, messageTemplates, sendError } from "../client.ts"
import { unresolvedEmailCapabilities } from "../driver-capabilities.ts"
import { emailErrorDiagnostics } from "../error-diagnostics.ts"
import { isEmailProviderError } from "../provider.ts"
import { readTimeout, runWithSendOptions } from "../send-options.ts"
import { createMemoryEmailDriver } from "../test.ts"

import type { EmailBatchResult, EmailClient, EmailEnvelope, EmailMessage, EmailResult, EmailSendMessage, EmailSendOptions, EmailTemplateMessage } from "../types.ts"

type TemplateSend = Omit<EmailEnvelope, "subject"> & { data?: Record<string, unknown>, subject?: string, template: string }

const runtimeDefinition = Symbol.for("vitehub.email.definition")
const PREPARE_CONCURRENCY = 10
const createClient = (current: NonNullable<typeof definition>) => createEmailClient(current, () => getViteHubTestMode()?.backend("email", createMemoryEmailDriver))
let client = definition ? createClient(definition) : undefined

function isTemplateMessage(message: EmailSendMessage): message is EmailTemplateMessage {
  return message.template !== undefined
}

async function renderTemplate(message: TemplateSend): Promise<EmailResult<EmailMessage>> {
  const { data, subject, template, ...envelope } = message
  const entry = emailPreview.templates.find(entry => entry.name === template)
  if (!entry || !renderEmailTemplate) {
    throw emailErrorDiagnostics.EMAIL_TEMPLATE_NOT_FOUND({
      available: emailPreview.templates.map(entry => entry.name).join(", "),
      roots: emailPreview.roots.join(", ") || "server/emails",
      template,
    })
  }
  let rendered
  try {
    rendered = await renderEmailTemplate(entry.source, data, entry.name)
  }
  catch (cause) {
    return [withRetryable(emailErrorDiagnostics.EMAIL_TEMPLATE_RENDER_FAILED({ cause, template }), false), undefined]
  }
  const resolvedSubject = subject ?? rendered.subject
  if (resolvedSubject === undefined) throw emailErrorDiagnostics.EMAIL_TEMPLATE_SUBJECT_REQUIRED({ template })
  const outgoing = { ...envelope, html: rendered.html, subject: resolvedSubject, text: rendered.text }
  messageTemplates.set(outgoing, template)
  return [undefined, outgoing]
}

const generatedDefinition = () => (globalThis as typeof globalThis & { [runtimeDefinition]?: typeof definition })[runtimeDefinition]

function configuredClient() {
  const generated = generatedDefinition()
  return client ??= generated ? createClient(generated) : undefined
}

async function prepare(input: EmailSendMessage, options: EmailSendOptions | undefined): Promise<{ message: EmailMessage, options: EmailSendOptions | undefined } | { error: ReturnType<typeof sendError> }> {
  if (!isTemplateMessage(input)) return { message: input, options }
  const timeout = readTimeout(options)
  const started = performance.now()
  let rendered: EmailResult<EmailMessage>
  try {
    rendered = await runWithSendOptions(options, timeout, () => "email", () => true, () => renderTemplate(input))
  }
  catch (error) {
    if (!isEmailProviderError(error)) throw error
    return { error: sendError(error, "email") }
  }
  const [error, message] = rendered
  if (error) return { error }
  if (timeout === undefined || timeout >= Number.MAX_SAFE_INTEGER) return { message, options }
  return { message, options: { ...options, timeout: `${Math.max(0, Math.ceil(timeout - (performance.now() - started)))}ms` } }
}

/**
 * Sends messages through the provider of `vitehub({ email })`. A `template` send renders a template of `server/emails`
 * once, and uses its subject unless the message passes `subject`.
 */
export const email: EmailClient<EmailSendMessage> & { readonly canSend: boolean } = {
  get capabilities() {
    return configuredClient()?.capabilities ?? unresolvedEmailCapabilities
  },
  get canSend() {
    const current = definition ?? generatedDefinition()
    return current !== undefined && current.canSend !== false
  },
  async send(input, options) {
    const client = configuredClient()
    if (!client) throw emailErrorDiagnostics.EMAIL_NOT_CONFIGURED({})
    const prepared = await prepare(input, options)
    if ("error" in prepared) return [prepared.error, undefined]
    return await client.send(prepared.message, prepared.options)
  },
  async sendBatch(inputs, options) {
    const client = configuredClient()
    if (!client) throw emailErrorDiagnostics.EMAIL_NOT_CONFIGURED({})
    const timeout = readTimeout(options)
    const started = performance.now()
    const remaining = (): EmailSendOptions | undefined => timeout === undefined || timeout >= Number.MAX_SAFE_INTEGER
      ? options
      : { ...options, timeout: `${Math.max(0, Math.ceil(timeout - (performance.now() - started)))}ms` }
    const errors: EmailBatchResult["errors"] = []
    const messages: EmailMessage[] = []
    const indexes: number[] = []
    type PreparedBatchItem =
      | { error: ReturnType<typeof sendError>, index: number }
      | { index: number, message: EmailMessage }
    const preparedItems = await mapWithLimit<EmailSendMessage, PreparedBatchItem>(inputs, PREPARE_CONCURRENCY, async (input, index) => {
      try {
        const prepared = await prepare(input, remaining())
        if ("error" in prepared) return { error: prepared.error, index }
        return { index, message: prepared.message }
      }
      catch (error) {
        if (!emailErrorDiagnostics.EMAIL_TEMPLATE_NOT_FOUND.is(error) && !emailErrorDiagnostics.EMAIL_TEMPLATE_SUBJECT_REQUIRED.is(error)) throw error
        return { error: withRetryable(emailErrorDiagnostics.EMAIL_INVALID_MESSAGE({ cause: error, driver: "email" }), false), index }
      }
    })
    for (const item of preparedItems) {
      if ("error" in item) errors.push(item)
      else {
        messages.push(item.message)
        indexes.push(item.index)
      }
    }
    const result = await client.sendBatch(messages, remaining())
    return {
      created: result.created.map(item => ({ ...item, index: indexes[item.index]! })),
      errors: [...errors, ...result.errors.map(item => ({ ...item, index: indexes[item.index]! }))].sort((a, b) => a.index - b.index),
    }
  },
}
