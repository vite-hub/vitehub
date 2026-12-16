import { signUpModeIdentifier, writeSignUpMode } from "../src/sign-up-mode.ts"

import type { AuthContext, BetterAuthOptions } from "better-auth"

export async function openSignUps<Options extends BetterAuthOptions>(auth: { $context: Promise<AuthContext<Options>> }): Promise<void> {
  await writeSignUpMode(await auth.$context, "open")
}

export function openSignUpRow(): Record<string, unknown> {
  const now = new Date()
  return { id: "open-sign-ups", identifier: signUpModeIdentifier, value: "open", expiresAt: new Date("9999-12-31T00:00:00Z"), createdAt: now, updatedAt: now }
}
