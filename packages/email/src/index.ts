export { createEmail } from "./client.ts"
export { email } from "./runtime/email.ts"
export { outboxRuntimeId as emailOutboxRuntimeId } from "#vitehub/email/definition"

export type { EmailCapabilities } from "./capabilities.ts"

export type {
  EmailAddress,
  EmailAddressList,
  EmailAttachment,
  EmailClient,
  EmailDefinition,
  EmailDriver,
  EmailDriverFactory,
  EmailDriverSource,
  EmailEnvelope,
  EmailError,
  EmailErrorCode,
  EmailMessage,
  EmailResult,
  EmailSendMessage,
  EmailSendResult,
  EmailTemplateMessage,
  EmailTemplateName,
  EmailTemplateRegistry,
  RenderedEmail,
} from "./types.ts"
