import { expectTypeOf, it } from "vitest"

import { defineFlags } from "../src/index.ts"

import type { ChoiceFlagName, PublicChoiceFlagName } from "../src/index.ts"
import type { PublicFlagValues } from "../src/vue.ts"

const definition = defineFlags({
  newEditor: { default: false, public: true, userChoice: true },
  listLayout: { values: ["list", "grid"], default: "list", public: true },
  betaSearch: { default: false, userChoice: true },
  internalTool: { default: false },
})

type Flags = typeof definition.flags

it("lets the server choose only flags with userChoice", () => {
  expectTypeOf<ChoiceFlagName<Flags>>().toEqualTypeOf<"newEditor" | "betaSearch">()
})

it("lets the browser choose only flags with public and userChoice", () => {
  expectTypeOf<PublicChoiceFlagName<Flags>>().toEqualTypeOf<"newEditor">()
})

it("takes any name before the app registers its flags", () => {
  expectTypeOf<ChoiceFlagName>().toEqualTypeOf<string>()
  expectTypeOf<PublicChoiceFlagName>().toEqualTypeOf<string>()
  expectTypeOf<PublicFlagValues>().toEqualTypeOf<Readonly<Record<string, boolean | string | undefined>>>()
})
