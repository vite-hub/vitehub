import { describe, expectTypeOf, it } from "vitest"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import { defineChannel } from "@vite-hub/channels"
import { discord, slack, teams, telegram } from "@vite-hub/channels/adapters"
import "../src/channels.ts"
import type { AgentCallbackContext, AgentChannelMessageOf } from "../src/types.ts"

const schema = {
  "~standard": {
    validate: (input: unknown) => ({ value: { id: String(input) } }),
    vendor: "test",
    version: 1,
  },
} satisfies StandardSchemaV1<unknown, { id: string }>

const message = {
  data: schema,
  methods: {
    label(context: { message: { id: string } }, value: string) {
      return context.message.id + value
    },
  },
}

describe("chat adapter factories from vite-hub/channels/adapters", () => {
  it("infers discord message methods and context", () => {
    const channel = discord({
      message: {
        data: schema,
        methods: {
          label(context, value: string) {
            expectTypeOf(context.message).toEqualTypeOf<{ id: string }>()
            return context.message.id + value
          },
          subject: {
            read: true,
            handler(context) {
              expectTypeOf(context.message).toEqualTypeOf<{ id: string }>()
              return context.message.id
            },
          },
        },
      },
    })
    type Message = NonNullable<AgentChannelMessageOf<{ support: typeof channel }>>
    expectTypeOf<Message["data"]>().toEqualTypeOf<{ id: string }>()
    expectTypeOf<Message["label"]>().toEqualTypeOf<(value: string) => Promise<string | undefined>>()
    expectTypeOf<Message["subject"]>().toEqualTypeOf<() => Promise<string>>()
    expectTypeOf(channel.kind).toEqualTypeOf<"discord">()
  })

  it("infers slack message methods and context", () => {
    const channel = slack({
      message: {
        data: schema,
        methods: {
          label(context, value: string) {
            expectTypeOf(context.message).toEqualTypeOf<{ id: string }>()
            return context.message.id + value
          },
          subject: {
            read: true,
            handler(context) {
              expectTypeOf(context.message).toEqualTypeOf<{ id: string }>()
              return context.message.id
            },
          },
        },
      },
    })
    type Message = NonNullable<AgentChannelMessageOf<{ support: typeof channel }>>
    expectTypeOf<Message["data"]>().toEqualTypeOf<{ id: string }>()
    expectTypeOf<Message["label"]>().toEqualTypeOf<(value: string) => Promise<string | undefined>>()
    expectTypeOf<Message["subject"]>().toEqualTypeOf<() => Promise<string>>()
    expectTypeOf(channel.kind).toEqualTypeOf<"slack">()
  })

  it("infers teams message methods and context", () => {
    const channel = teams({
      adapter: {
        appId: (context) => {
          expectTypeOf(context).toExtend<AgentCallbackContext>()
          return "app"
        },
      },
      message: {
        data: schema,
        methods: {
          label(context, value: string) {
            expectTypeOf(context.message).toEqualTypeOf<{ id: string }>()
            return context.message.id + value
          },
          subject: {
            read: true,
            handler(context) {
              expectTypeOf(context.message).toEqualTypeOf<{ id: string }>()
              return context.message.id
            },
          },
        },
      },
    })
    type Message = NonNullable<AgentChannelMessageOf<{ support: typeof channel }>>
    expectTypeOf<Message["data"]>().toEqualTypeOf<{ id: string }>()
    expectTypeOf<Message["label"]>().toEqualTypeOf<(value: string) => Promise<string | undefined>>()
    expectTypeOf<Message["subject"]>().toEqualTypeOf<() => Promise<string>>()
    expectTypeOf(channel.kind).toEqualTypeOf<"teams">()
  })

  it("infers telegram message methods and context", () => {
    const channel = telegram({
      botToken: (context) => {
        expectTypeOf(context).toExtend<AgentCallbackContext>()
        return "token"
      },
      message: {
        data: schema,
        methods: {
          label(context, value: string) {
            expectTypeOf(context.message).toEqualTypeOf<{ id: string }>()
            return context.message.id + value
          },
          subject: {
            read: true,
            handler(context) {
              expectTypeOf(context.message).toEqualTypeOf<{ id: string }>()
              return context.message.id
            },
          },
        },
      },
    })
    type Message = NonNullable<AgentChannelMessageOf<{ support: typeof channel }>>
    expectTypeOf<Message["data"]>().toEqualTypeOf<{ id: string }>()
    expectTypeOf<Message["label"]>().toEqualTypeOf<(value: string) => Promise<string | undefined>>()
    expectTypeOf<Message["subject"]>().toEqualTypeOf<() => Promise<string>>()
    expectTypeOf(channel.kind).toEqualTypeOf<"telegram">()
  })

  it("keeps the methods of a message definition declared outside the call", () => {
    const channel = telegram({ message })
    type Message = NonNullable<AgentChannelMessageOf<{ support: typeof channel }>>
    expectTypeOf<Message["label"]>().toEqualTypeOf<(value: string) => Promise<string | undefined>>()
  })

  it("keeps the methods when defineChannel() wraps the adapter", () => {
    const channel = defineChannel({ adapter: discord({ message }) })
    type Message = NonNullable<AgentChannelMessageOf<{ support: typeof channel.adapter }>>
    expectTypeOf<Message["label"]>().toEqualTypeOf<(value: string) => Promise<string | undefined>>()
  })
})
