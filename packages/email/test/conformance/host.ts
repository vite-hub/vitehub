import type { EmailCapabilities } from "../../src/capabilities.ts"
import type { EmailClient, EmailErrorCode } from "../../src/types.ts"

export interface EmailConformanceFailure {
  arm: () => void
  code: EmailErrorCode
  retryable: boolean
}

export interface EmailConformanceHost {
  name: string
  capabilities: EmailCapabilities
  client: () => EmailClient
  delivered: () => number
  failure?: EmailConformanceFailure
}
