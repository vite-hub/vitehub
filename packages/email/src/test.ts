import { createEmail } from "./client.ts"

import type { EmailCapabilities } from "./capabilities.ts"
import type { EmailClient, EmailDriver, EmailMessage } from "./types.ts"

export interface MemoryEmailDriver extends EmailDriver {
  clear: () => void
  readonly messages: EmailMessage[]
}

export interface TestEmailClient extends EmailClient {
  clear: () => void
  readonly messages: EmailMessage[]
}

export function createMemoryEmailDriver(): MemoryEmailDriver {
  const messages: EmailMessage[] = []
  let nextId = 1

  return {
    name: "memory",
    messages,
    clear(): void {
      messages.splice(0)
      nextId = 1
    },
    async send(message) {
      messages.push(structuredClone(message))
      return [undefined, {
        at: new Date(),
        driver: "memory",
        id: `memory-${nextId++}`,
      }]
    },
  }
}

export function createTestEmail(capabilities?: EmailCapabilities): TestEmailClient {
  const driver = createMemoryEmailDriver()
  const client = createEmail({ capabilities, driver })
  return {
    capabilities: client.capabilities,
    clear: driver.clear,
    messages: driver.messages,
    send: client.send,
    sendBatch: client.sendBatch,
  }
}
