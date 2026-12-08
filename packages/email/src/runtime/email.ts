import definition, { emailPreview, renderEmailTemplate } from "#vitehub/email/definition"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import { createEmail, markRetryable, sendError } from "../client.ts"
import { customEmailCapabilities } from "../driver-capabilities.ts"
import { emailErrorDiagnostics } from "../error-diagnostics.ts"
import { isEmailProviderError } from "../provider.ts"
import { readTimeout, runWithSendOptions } from "../send-options.ts"
import { createTestEmail } from "../test.ts"

import type { EmailClient, EmailEnvelope, EmailMessage, EmailResult, EmailSendMessage, EmailTemplateMessage } from "../types.ts"

type TemplateSend = Omit<EmailEnvelope, "subject"> & { data?: Record<string, unknown>, subject?: string, template: string }

const runtimeDefinition = Symbol.for("vitehub.email.definition")
let client = definition ? createEmail(definition) : undefined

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
    return [markRetryable(emailErrorDiagnostics.EMAIL_TEMPLATE_RENDER_FAILED({ cause, template }), false), undefined]
  }
  const resolvedSubject = subject ?? rendered.subject
  if (resolvedSubject === undefined) throw emailErrorDiagnostics.EMAIL_TEMPLATE_SUBJECT_REQUIRED({ template })
  return [undefined, { ...envelope, html: rendered.html, subject: resolvedSubject, text: rendered.text }]
}

const generatedDefinition = () => (globalThis as typeof globalThis & { [runtimeDefinition]?: typeof definition })[runtimeDefinition]

/**
 * Sends messages through the provider of `vitehub({ email })`. A `template` send renders a template of `server/emails`
 * once, and uses its subject unless the message passes `subject`.
 */
export const email: EmailClient<EmailSendMessage> & { readonly canSend: boolean } = {
  get capabilities() {
    return (definition ?? generatedDefinition())?.capabilities ?? customEmailCapabilities
  },
  get canSend() {
    const current = definition ?? generatedDefinition()
    return current !== undefined && current.canSend !== false
  },
  async send(input, options) {
    const generated = generatedDefinition()
    client ??= generated ? createEmail(generated) : undefined
    if (!client) throw emailErrorDiagnostics.EMAIL_NOT_CONFIGURED({})
    let message: EmailMessage
    let sendOptions = options
    if (isTemplateMessage(input)) {
      const timeout = readTimeout(options)
      const started = Date.now()
      let rendered: EmailResult<EmailMessage>
      try {
        rendered = await runWithSendOptions(options, timeout, () => "email", () => true, () => renderTemplate(input))
      }
      catch (error) {
        if (!isEmailProviderError(error)) throw error
        return [sendError(error, "email"), undefined]
      }
      const [error, renderedMessage] = rendered
      if (error) return [error, undefined]
      message = renderedMessage
      if (timeout !== undefined) sendOptions = { ...options, timeout: `${Math.max(1, timeout - (Date.now() - started))}ms` }
    }
    else message = input
    const test = getViteHubTestMode()
    if (test) return await test.backend("email", () => createTestEmail(email.capabilities)).send(message, sendOptions)
    return await client.send(message, sendOptions)
  },
}
