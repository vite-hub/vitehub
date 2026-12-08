export { createEmail } from "./client.ts"
export { email } from "./runtime/email.ts"

export type { EmailCapabilities } from "./capabilities.ts"

export type {
  EmailAddress,
  EmailAddressList,
  EmailAttachment,
  EmailBatchResult,
  EmailClient,
  EmailDefinition,
  EmailDriver,
  EmailDriverFactory,
  EmailDriverSource,
  EmailEnvelope,
  EmailIdempotencyStore,
  EmailError,
  EmailErrorCode,
  EmailMessage,
  EmailResult,
  EmailSendOptions,
  EmailSendMessage,
  EmailSendResult,
  EmailTemplateMessage,
  EmailTemplateName,
  EmailTemplateRegistry,
  RenderedEmail,
} from "./types.ts"
