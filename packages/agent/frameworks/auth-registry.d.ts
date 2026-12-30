import type abilities from "../../auth/test/fixtures/abilities.ts"

declare global {
  namespace ViteHub {
    interface AuthRegistry {
      abilities: typeof abilities
    }
  }
}
