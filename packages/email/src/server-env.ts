import { isRecord } from "@vite-hub/internal/object"

import type { PackageServerEnvFields } from "@vite-hub/internal/build/vite"

const optionDescriptions: Record<string, string> = {
  apiKey: "The Resend API key that sends the email of this app.",
  endpoint: "The Resend API URL that receives the email requests.",
  host: "The SMTP server that sends the email of this app.",
  port: "The port of the SMTP server.",
  secure: "Set to true when the SMTP server uses TLS from the start of the connection.",
  user: "The user name that signs in to the SMTP server.",
  pass: "The password that signs in to the SMTP server.",
}

function isNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(name => typeof name === "string")
}

/**
 * The Server Env fields of the provider options in `vitehub({ email })` that read env, such as `RESEND_API_KEY`, so
 * Setup pages show them. The application's description of an option comes first. Literal options read none.
 */
export function emailServerEnv(options: Readonly<Record<string, unknown>> | undefined): PackageServerEnvFields {
  const fields: PackageServerEnvFields = {}
  for (const [key, value] of Object.entries(options ?? {})) {
    if (!isRecord(value) || value.kind === "literal") continue
    const source = value.source
    if (!isRecord(source)) {
      const nested = emailServerEnv(value)
      if (Object.keys(nested).length) fields[key] = nested
      continue
    }
    if (source.kind !== "env" || typeof source.name !== "string") continue
    fields[key] = {
      names: isNames(source.names) ? source.names : [source.name],
      secret: value.secret === true,
      description: typeof value.description === "string" ? value.description : optionDescriptions[key] ?? `The ${key} option of the Email driver.`,
    }
  }
  return fields
}
