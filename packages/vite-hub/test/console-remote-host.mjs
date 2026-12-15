import { mkdir } from "node:fs/promises"
import { resolve } from "node:path"
import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { migrate } from "drizzle-orm/libsql/migrator"
import { createServer } from "vite"

await mkdir(".data/database", { recursive: true })
const client = createClient({ url: "file:" + resolve(".data/database/sqlite.db") })
await migrate(drizzle({ client }), { migrationsFolder: resolve("server/databases/default/migrations") })
client.close()

const server = await createServer({
  cacheDir: resolve(".cache"),
  configFile: resolve("vite.config.ts"),
  logLevel: "warn",
  server: {
    host: "127.0.0.1",
    port: Number(new URL(process.env.VITEHUB_PUBLIC_URL).port),
    fs: { allow: [resolve(import.meta.dirname, "../../..")] },
    strictPort: true,
    hmr: false,
  },
})
process.on("disconnect", () => server.close())
await server.listen()
process.send("ready")
