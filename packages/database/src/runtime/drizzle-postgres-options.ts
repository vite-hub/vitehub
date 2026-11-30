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
 * `PGUSERNAME` as an alias of `PGUSER`. TLS follows postgres.js too: `sslmode`, then `ssl`, from the URL, then `PGSSL`.
 * `require`, `allow`, and `prefer` encrypt without a certificate check, and `sslrootcert=system` and each other value
 * check it. Drizzle's driver reads no `PGSSL` and does not check `verify-ca` or `ssl=true`, so it gets `ssl` explicitly.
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
