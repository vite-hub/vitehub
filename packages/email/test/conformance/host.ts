import type { EmailCapabilities } from "../../src/capabilities.ts"
import type { EmailClient, EmailDefinition, EmailErrorCode } from "../../src/types.ts"

export interface EmailConformanceFailure {
  arm: () => void
  code: EmailErrorCode
  retryable: boolean
}

export interface EmailConformanceHost {
  name: string
  capabilities: EmailCapabilities
  client: (definition?: Pick<EmailDefinition, "idempotency">) => EmailClient
  delivered: () => number
  failure?: EmailConformanceFailure
}
