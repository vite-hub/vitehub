import { describe, expectTypeOf, it } from "vitest"

import { env } from "../src/core/declarations.ts"
import { defineEnv } from "../src/define-env.ts"
import type { SecretEnv } from "../src/secret.ts"

describe("defineEnv()", () => {
  it("infers the Server Env type from the declarations", () => {
    const appEnv = defineEnv({
      prefix: false,
      server: {
        accessToken: env({ secret: true, source: env.source("ACCESS_TOKEN") }),
        handle: env({ optional: true }),
        maxPerHour: env.number({ default: 60 }),
        enabled: env.boolean(),
        mode: env.enum(["draft", "send"], { default: "draft" }),
        dids: env.list(),
        ports: env.list(env.number()),
        settings: env.json({ optional: true }),
        release: "1.0.0",
        discord: { guildId: env({ optional: true }) },
      },
    })
    const values = appEnv.useServerEnv()
    expectTypeOf(values.accessToken).toEqualTypeOf<SecretEnv<string>>()
    expectTypeOf(values.handle).toEqualTypeOf<string | undefined>()
    expectTypeOf(values.maxPerHour).toEqualTypeOf<number>()
    expectTypeOf(values.enabled).toEqualTypeOf<boolean>()
    expectTypeOf(values.mode).toEqualTypeOf<"draft" | "send">()
    expectTypeOf(values.dids).toEqualTypeOf<string[]>()
    expectTypeOf(values.ports).toEqualTypeOf<number[]>()
    expectTypeOf(values.settings).toEqualTypeOf<unknown>()
    expectTypeOf(values.release).toEqualTypeOf<"1.0.0">()
    expectTypeOf(values.discord.guildId).toEqualTypeOf<string | undefined>()
    expectTypeOf(appEnv.prefix).toEqualTypeOf<false>()
  })
})
