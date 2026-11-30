type DrizzlePostgresTls = false | "require" | "verify-full"

interface DrizzlePostgresPoolOptions {
  database?: string
  host?: string
  password?: string
  port?: number
  ssl: DrizzlePostgresTls
  url?: string
  user?: string
}

/**
 * The TLS setting of postgres.js for a URL and the environment, in the form of Drizzle's driver. postgres.js reads
 * `sslmode`, then `ssl`, from the URL, then `PGSSL`. `sslrootcert=system` asks for a verified certificate.
 * `require`, `allow`, and `prefer` encrypt without verification. Each other value verifies the certificate and the
 * host name, so it maps to `verify-full`. Drizzle's driver reads only `sslmode` and `ssl` from the URL, reads no
 * `PGSSL`, and does not verify `verify-ca` or `ssl=true`, so it gets the setting explicitly.
 */
function postgresJsTls(url: string | undefined, env: NodeJS.ProcessEnv): DrizzlePostgresTls {
  const query = url ? readUrlQuery(url) : undefined
  const value = query?.get("sslrootcert") === "system"
    ? "verify-full"
    : query?.get("sslmode") ?? query?.get("ssl") ?? env.PGSSL
  if (!value || /^(?:disable|false)$/i.test(value)) return false
  return /^(?:require|allow|prefer)$/i.test(value) ? "require" : "verify-full"
}

function readUrlQuery(url: string): URLSearchParams | undefined {
  try {
    return new URL(url).searchParams
  }
  catch {
    return undefined
  }
}

/**
 * The options of a Drizzle Postgres Pool with the connection rules of postgres.js: `url`, else the PG* variables, with
 * `PGUSERNAME` as an alias of `PGUSER`. The TLS setting is explicit, so the driver never opens a weaker connection
 * than postgres.js does with the same settings.
 */
export function drizzlePostgresPoolOptions(url: string | undefined, env: NodeJS.ProcessEnv): DrizzlePostgresPoolOptions {
  const ssl = postgresJsTls(url, env)
  if (url) return { ssl, url }
  return {
    database: env.PGDATABASE,
    host: env.PGHOST,
    password: env.PGPASSWORD,
    port: env.PGPORT ? Number(env.PGPORT) : undefined,
    ssl,
    user: env.PGUSERNAME ?? env.PGUSER,
  }
}
