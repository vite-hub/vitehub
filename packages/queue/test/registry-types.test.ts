import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import ts from "typescript"
import { expect, it } from "vitest"
import { writeQueueTypes } from "../src/registry-types.ts"

it.each(["@vite-hub/queue", "vite-hub/queue"])("checks %s dispatch through generated definition imports", async (importBase) => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-queue-types-"))
  try {
    await symlink(resolve(import.meta.dirname, "../node_modules"), join(root, "node_modules"), "dir")
    await writeFile(join(root, "package.json"), '{"type":"module"}')
    const handler = join(root, "welcome.queue.ts")
    await writeFile(handler, [
      `import { defineQueue } from ${JSON.stringify(importBase)}`,
      'export default defineQueue<{ email: string }>({ run: ({ payload }) => payload.email })',
    ].join("\n"))
    const audit = join(root, "audit.queue.ts")
    await writeFile(audit, [
      `import { defineQueue } from ${JSON.stringify(importBase)}`,
      'export default defineQueue<{ id: string }>({ run: ({ payload }) => payload.id })',
    ].join("\n"))
    await writeQueueTypes(root, [{ handler, name: "welcome" }, { handler: audit, name: "audit" }], importBase)
    const consumer = join(root, "consumer.ts")
    await writeFile(consumer, [
      `import { useQueue } from ${JSON.stringify(importBase)}`,
      `import type { QueuePayload } from ${JSON.stringify(importBase)}`,
      'const welcomePayload = { email: "ada@example.test" } satisfies QueuePayload<"welcome" | "audit">',
      'const auditPayload = { id: "row-1" } satisfies QueuePayload<"welcome" | "audit">',
      '// @ts-expect-error Lookup excludes payloads that match neither Queue.',
      'const invalid = { count: 1 } satisfies QueuePayload<"welcome" | "audit">',
      'async function publish(topic: "welcome" | "audit") {',
      '  const queue = useQueue(topic)',
      '  await queue.send({ ...welcomePayload, ...auditPayload })',
      '  // @ts-expect-error The selected Queue could be audit.',
      '  await queue.send(welcomePayload)',
      '  // @ts-expect-error The selected Queue could be welcome.',
      '  await queue.sendBatch([{ payload: auditPayload }])',
      '  // @ts-expect-error The selected Queue could be audit.',
      '  queue.defer(welcomePayload)',
      '  if (topic === "welcome") await useQueue(topic).send(welcomePayload)',
      '  else await useQueue(topic).send(auditPayload)',
      '}',
      'const [error, result] = await useQueue("welcome").send({ email: "ada@example.test" }, { delay: "5s" })',
      'if (error) error.code satisfies "QUEUE_DEDUPE_NEEDS_KEY" | "QUEUE_DEDUPE_WINDOW_TOO_LONG" | "QUEUE_DELAY_TOO_LONG" | "QUEUE_IDEMPOTENCY_NEEDS_DATABASE" | "QUEUE_NETLIFY_SEND_REFUSED" | "QUEUE_OPERATION_UNSUPPORTED" | "QUEUE_OUTBOX_PAYLOAD_UNSUPPORTED" | "QUEUE_PAYLOAD_INVALID" | "QUEUE_PROVIDER_FAILED" | "QUEUE_PROVIDER_INVALID_RESPONSE" | "QUEUE_TRANSACTION_DATABASE_MISMATCH" | "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID"',
      'else result.status satisfies "queued" | "duplicate" | "accepted"',
      'const queue = useQueue("welcome")',
      'await queue.send({ email: "ada@example.test" })',
      '// @ts-expect-error Wrong payload for generated definition.',
      'await useQueue("welcome").send({ count: 1 })',
      '// @ts-expect-error The named client also knows its payload.',
      'await queue.send({ count: 1 })',
      '// @ts-expect-error Unknown names are a type error.',
      'useQueue("missing")',
    ].join("\n"))
    const program = ts.createProgram([consumer, join(root, ".vitehub/queue.d.ts")], {
      allowImportingTsExtensions: true,
      module: ts.ModuleKind.NodeNext,
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: ts.ScriptTarget.ESNext,
      types: [],
      paths: {
        "@vite-hub/queue": [resolve(import.meta.dirname, "../dist/index.d.ts")],
        "vite-hub/queue": [resolve(import.meta.dirname, "../../vite-hub/src/queue.ts")],
      },
    })
    expect(ts.getPreEmitDiagnostics(program).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([])
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}, 30_000)
