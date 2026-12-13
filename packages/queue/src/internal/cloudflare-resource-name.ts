import { encodeNameHex } from "@vite-hub/internal/integrations/hex"
import { queueErrorDiagnostics } from "../error-diagnostics.ts"

const cloudflareQueueNamePrefix = "queue--"
const cloudflareQueueNamePattern = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i
const cloudflareLegacyQueueDefinitionNamePattern = /^[a-z0-9]+-[a-z0-9]+$/
const cloudflareQueueDigestSuffixPattern = /-[0-9a-f]{32}$/
const maxCloudflareQueueNameLength = 63
const digestLength = 32

function digestCloudflareQueueName(name: string, namePrefix: string): string {
  const crypto = globalThis.process?.getBuiltinModule("node:crypto")
  if (!crypto) {
    throw queueErrorDiagnostics.QUEUE_CRYPTO_UNAVAILABLE()
  }
  return crypto.hash("sha256", JSON.stringify(["vitehub", "cloudflare", "queue", 1, namePrefix, name]), "hex").slice(0, digestLength)
}

function createBoundedCloudflareQueueName(name: string, namePrefix: string): string {
  const legacyName = `${namePrefix}${name}`
  if (
    namePrefix.endsWith("-")
    && cloudflareLegacyQueueDefinitionNamePattern.test(name)
    && !cloudflareQueueDigestSuffixPattern.test(name)
    && legacyName.length <= maxCloudflareQueueNameLength
  ) {
    return legacyName
  }

  const digest = digestCloudflareQueueName(name, namePrefix)
  const readableLength = maxCloudflareQueueNameLength - digest.length - 1
  const readable = legacyName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, readableLength)
    .replace(/-+$/g, "") || "queue"
  return `${readable}-${digest}`
}

export function getCloudflareQueueName(name: string, namePrefix = ""): string {
  const queueName = `${namePrefix}${cloudflareQueueNamePrefix}${encodeNameHex(name)}`
  if (!cloudflareQueueNamePattern.test(queueName)) {
    throw queueErrorDiagnostics.QUEUE_INVALID_NAME({ name: queueName })
  }
  return queueName.length <= maxCloudflareQueueNameLength
    ? queueName
    : createBoundedCloudflareQueueName(name, namePrefix)
}

export function cloudflareQueueDefinitionNames(names: readonly string[], namePrefix = ""): Map<string, string> {
  const definitions = new Map<string, string>()
  for (const name of names) {
    const physicalName = getCloudflareQueueName(name, namePrefix)
    const first = definitions.get(physicalName)
    if (first !== undefined) {
      throw queueErrorDiagnostics.QUEUE_NAME_COLLISION({ first, resolved: physicalName, second: name })
    }
    definitions.set(physicalName, name)
  }
  return definitions
}
