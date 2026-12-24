function supabasePooler(url: string | undefined): URL | undefined {
  if (!url || !URL.canParse(url)) return
  const parsed = new URL(url)
  return parsed.port === "6543" && (parsed.hostname.endsWith(".pooler.supabase.com") || /^db\.[a-z0-9-]+\.supabase\.co$/.test(parsed.hostname))
    ? parsed
    : undefined
}

/**
 * Whether a Postgres URL reaches a Supabase transaction pooler. It gives each transaction another server session, so
 * prepared statements, session locks and `LISTEN` do not work there.
 */
export function isSupabaseTransactionPooler(url: string | undefined): boolean {
  return supabasePooler(url) !== undefined
}

/** The same database with a session for each connection. Supabase serves it on port 5432 of every pooler host. */
export function supabaseSessionUrl(url: string): string {
  const pooler = supabasePooler(url)
  if (!pooler) return url
  pooler.port = "5432"
  return pooler.toString()
}
