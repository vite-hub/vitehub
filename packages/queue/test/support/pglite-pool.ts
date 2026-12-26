import type { PGlite, Results } from "@electric-sql/pglite"

type Row = Record<string, unknown>
type Notification = { channel?: string, payload?: string }
interface PGlitePoolOptions { pglite: PGlite }

const locks = new WeakMap<PGlite, Promise<void>>()

async function lock(db: PGlite): Promise<() => void> {
  const previous = locks.get(db) ?? Promise.resolve()
  let release!: () => void
  const next = new Promise<void>(resolve => { release = resolve })
  locks.set(db, previous.then(() => next))
  await previous
  return release
}

function toResult(result: Results<Row> | undefined) {
  const rows = result?.rows ?? []
  return { rowCount: Math.max(result?.affectedRows ?? 0, rows.length), rows }
}

async function run(db: PGlite, text: string, params: unknown[] = []) {
  return toResult(params.length ? await db.query<Row>(text, params) : (await db.exec(text)).at(-1) as Results<Row> | undefined)
}

class PGliteClient {
  readonly database = "pglite"
  readonly host = "memory"
  readonly port = 0
  private notify?: (event: Notification) => void
  private unlisten?: () => Promise<void>

  constructor(private readonly options: PGlitePoolOptions) {}

  async connect() {}

  async end() {
    await this.unlisten?.()
  }

  on(event: "error" | "notification", listener: (event: Notification) => void) {
    if (event === "notification") this.notify = listener
  }

  async query(text: string) {
    const channel = /^listen "(.+)"$/.exec(text)?.[1]
    if (channel) this.unlisten = await this.options.pglite.listen(channel, message => this.notify?.({ channel, payload: message }))
    return { rowCount: 0, rows: [] }
  }
}

export class PGlitePool {
  readonly Client = PGliteClient

  constructor(readonly options: PGlitePoolOptions) {}

  async connect() {
    const release = await lock(this.options.pglite)
    return { query: (text: string, params?: unknown[]) => run(this.options.pglite, text, params), release: () => release() }
  }

  async end() {}

  on() {}

  async query(text: string, params?: unknown[]) {
    const release = await lock(this.options.pglite)
    try {
      return await run(this.options.pglite, text, params)
    }
    finally {
      release()
    }
  }
}
