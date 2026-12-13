import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { describe, expectTypeOf, it } from "vitest"

import { emit, on, stageEvent } from "../src/events.ts"

import type { EventDelivery, EventListener, HubEvent } from "../src/events.ts"
import type { RuntimeDrizzleDatabase } from "../src/index.ts"

declare module "../src/events.ts" {
  interface HubEvents {
    "invoice.sent": { invoice: string, total: number }
  }
}

const invoices = sqliteTable("invoices", { id: text("id").primaryKey() })
declare const db: RuntimeDrizzleDatabase<{ invoices: typeof invoices }>
declare const tx: Parameters<Parameters<typeof db.transaction>[0]>[0]

describe("on()", () => {
  it("types the data of a built-in event", () => {
    const listener = on("forms.submit", async ({ data, id }) => {
      expectTypeOf(id).toEqualTypeOf<string>()
      expectTypeOf(data.form).toEqualTypeOf<string>()
      expectTypeOf(data.submission).toEqualTypeOf<string>()
    })
    expectTypeOf(listener).toEqualTypeOf<EventListener<"forms.submit">>()
    expectTypeOf(listener).toMatchTypeOf<EventListener>()
  })

  it("types the data of an event the app declares", () => {
    on("invoice.sent", (event) => {
      expectTypeOf(event).toEqualTypeOf<HubEvent<"invoice.sent">>()
      expectTypeOf(event.data.total).toEqualTypeOf<number>()
    })
  })

  it("rejects an event that nobody declares", () => {
    // @ts-expect-error "invoice.lost" is not in HubEvents.
    on("invoice.lost", () => {})
  })
})

describe("emit()", () => {
  it("takes the data of the event and a transaction", async () => {
    const result = await emit("invoice.sent", { invoice: "inv_1", total: 3 }, { key: "inv_1", transaction: tx })
    expectTypeOf(result.listeners).toEqualTypeOf<string[]>()
    expectTypeOf(result.duplicate).toEqualTypeOf<boolean>()
  })

  it("rejects wrong data", async () => {
    // @ts-expect-error `total` is a number.
    await emit("invoice.sent", { invoice: "inv_1", total: "3" })
    // @ts-expect-error `form` is missing.
    await emit("forms.submit", { submission: "sub_1" })
  })
})

describe("stageEvent()", () => {
  it("gives statements that db.batch() takes", async () => {
    const { statements } = await stageEvent("invoice.sent", { invoice: "inv_1", total: 3 })
    await db.batch([db.insert(invoices).values({ id: "inv_1" }), ...statements])
  })
})

describe("deliveries", () => {
  it("have no event data", () => {
    expectTypeOf<EventDelivery>().not.toHaveProperty("data")
  })
})
