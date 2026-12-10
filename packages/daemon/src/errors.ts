import { defineErrors } from "@vite-hub/runtime"

export const daemonErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/daemon/diagnostics",
  codes: {
    DAEMON_DATABASE_RESULT_INVALID: {
      status: 500,
      why: "The Daemon Database did not return an array of row objects.",
      fix: "Use a ViteHub Default Database. If you supply a custom adapter, return an array of row objects or an object with a `rows` array.",
    },
    DAEMON_DEFINITION_INVALID: {
      why: ({ message }: { message: string }) => message,
      fix: "Default-export `defineDaemon({ run })` from each file of `server/daemons/` or each `*.daemon.ts` file. `run` is a function. `shutdownTimeout` is a duration such as `\"25s\"`. `memory` is a string literal such as `\"1GB\"` or `\"512MB\"`. `instances` is the literal `0` or `1`. `disabled` is a function.",
    },
    DAEMON_HOST_UNSUPPORTED: {
      why: ({ host, files }: { host: string, files: string }) => `The ${host} host cannot run a Daemon. It has no process that stays on, and no ViteHub output that keeps one on. These files define Daemons: ${files}.`,
      fix: "Deploy the app to the node host, such as with Docker, or to the cloudflare or vercel host, or remove the Daemon files.",
    },
    DAEMON_NOT_FOUND: {
      status: 404,
      why: ({ name }: { name: string }) => `No Daemon is named ${JSON.stringify(name)} in this server.`,
      fix: "Run `vitehub daemon list` to see the Daemons. Add `server/daemons/<name>.ts` with `export default defineDaemon({ run })` to add one.",
    },
    DAEMON_RUN_ENDED: {
      why: ({ name }: { name: string }) => `The run() function of the Daemon ${JSON.stringify(name)} returned before ViteHub aborted its signal. A Daemon must keep running until the signal aborts.`,
      fix: "Keep run() pending until `signal` aborts, such as with `await once(signal, \"abort\")` after you start the work. ViteHub starts run() again with a backoff.",
    },
    DAEMON_STATE_CLOSED: {
      status: 409,
      why: ({ name }: { name: string }) => `The Daemon ${JSON.stringify(name)} finished stopping or lost its Lease. A later state.set() could overwrite the state of the next holder.`,
      fix: "Store state while run() runs or in an onStop() callback. Make the work after the stop shorter than `shutdownTimeout`, or set a longer `shutdownTimeout`.",
    },
    DAEMON_STATE_INVALID: {
      status: 400,
      why: ({ name }: { name: string }) => `The Daemon ${JSON.stringify(name)} passed a value to state.set() that JSON cannot store.`,
      fix: "Pass a JSON value to state.set(), such as `{ cursor: 123 }`. Functions, `undefined`, BigInt values, and cycles are not JSON.",
    },
    DAEMON_STATE_TOO_LARGE: {
      status: 413,
      why: ({ name, bytes }: { name: string, bytes: number }) => `The Daemon ${JSON.stringify(name)} passed ${bytes} bytes of JSON to state.set(). The limit is 65536 bytes.`,
      fix: "Store a cursor or a small summary in Daemon state, and keep large data in the Database, KV, or Blob.",
    },
    DAEMON_STATE_TRANSACTION_UNSUPPORTED: {
      status: 400,
      why: ({ name }: { name: string }) => `The Daemon ${JSON.stringify(name)} passed \`transaction\` to state.set(), and its state is not in the Default Database. The app has no Default Database, or the host keeps Daemon state outside it, such as in a Durable Object on Cloudflare.`,
      fix: "Add a Postgres or libSQL Default Database, so Daemon state lives in it. Otherwise call state.set(value) without `transaction` after the transaction commits, and make the work safe to run twice.",
    },
    DAEMON_STORE_FAILED: {
      status: 500,
      why: ({ name }: { name: string }) => `ViteHub could not read or write the record of the Daemon ${JSON.stringify(name)}.`,
      fix: "Read `cause` for the Database or file system error. With a Database, check that the server can reach it. Without one, check that the server can write `.vitehub/data/daemons/`.",
    },
    DAEMON_VERCEL_CONFIG_STALE: {
      why: ({ files, missing }: { files: string, missing: string }) => `Vercel builds and runs the Daemons from the \`daemons\` of vercel.json and from Dockerfile.vitehub. These files do not match the Daemons of the app: ${files}.${missing ? ` Missing: ${missing}.` : ""} Vercel reads them from your repository before the build, so this build cannot write them for this deployment.`,
      fix: ({ command }: { command: string }) => `Run \`${command}\`, then commit vercel.json, Dockerfile.vitehub, and Dockerfile.vitehub.dockerignore, and deploy again.`,
    },
    DAEMON_VERCEL_DATABASE_REQUIRED: {
      why: ({ files }: { files: string }) => `On Vercel, a Daemon runs in its own container and the app runs in Functions. They share the Daemon records and Leases only through a Database. These files define Daemons: ${files}.`,
      fix: "Add a Database that every container reaches: `server/databases/default.ts` with `dialect: 'postgresql'` and `connection: { url: process.env.DATABASE_URL }`, or a remote libSQL in `TURSO_DATABASE_URL`. A local SQLite file is not shared. See https://vitehub.dev/docs/database/postgres.",
    },
    DAEMON_VERCEL_RUNTIME_UNSUPPORTED: {
      why: ({ runtime }: { runtime: string }) => `A Daemon image runs the Vercel bundle on Node.js 24, and this build targets ${runtime}. Vercel builds new projects on Node.js 26 by default.`,
      fix: "Set `engines.node` to `24.x` in `package.json`. A range such as `>=24.15` can still select Node.js 26. If `engines.node` is not set, select Node.js 24.x in the Vercel project settings. Remove `bunVersion` from `vercel.json`. Then deploy again.",
    },
  },
})
