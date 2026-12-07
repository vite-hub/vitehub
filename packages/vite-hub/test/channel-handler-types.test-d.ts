import { describe, expectTypeOf, it } from "vitest"

import { defineChannel, type ChannelEvent, type ChannelHandler } from "vite-hub/channels"
import { discord, type ChatMention } from "vite-hub/channels/adapters"

describe("types of an `on` handler from the public entries", () => {
  it("types the mention that a chat adapter gives an extracted handler", () => {
    const onMention = (event: ChannelEvent<ChatMention>) => event.data.thread

    defineChannel({ adapter: discord(), on: { mention: onMention } })
    defineChannel({ adapter: discord(), on: { mention: (event) => { expectTypeOf(event.data).toEqualTypeOf<ChatMention>() } } })

    expectTypeOf(onMention).toExtend<ChannelHandler<ChatMention>>()
    expectTypeOf<ChatMention>().toEqualTypeOf<{
      author: { id: string, isBot: boolean, name: string }
      direct: boolean
      id: string
      text: string
      thread: string
    }>()
  })
})
