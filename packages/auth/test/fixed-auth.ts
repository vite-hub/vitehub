import { defineAuth } from "../src/definition.ts"

import type { AuthResolvedDefinitionOptions } from "../src/types.ts"

export function defineFixedAuth<const TOptions extends AuthResolvedDefinitionOptions>(options: TOptions) {
  return defineAuth(() => options)
}
