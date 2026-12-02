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
  if (query?.sslrootcert === "system") return "verify-full"
  const urlValue = query?.sslmode || query?.ssl
  if (urlValue === "disable" || urlValue === "false") return false
  const value = urlValue ?? env.PGSSL
  if (!value) return false
  return value === "require" || value === "allow" || value === "prefer" ? "require" : "verify-full"
}

function readUrlQuery(url: string) {
  try {
    return Object.fromEntries(new URL(url).searchParams)
  }
  catch {
    return undefined
  }
}

/**
 * The options of a Drizzle Postgres Pool with the connection rules of postgres.js: `url`, else the PG* variables, with
 * `PGUSERNAME` as an alias of `PGUSER`. TLS follows postgres.js too: nonempty `sslmode`, then `ssl`, from the URL,
 * then `PGSSL`. The last URL value for each key wins. Only URL values `disable` and `false` turn TLS off.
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
