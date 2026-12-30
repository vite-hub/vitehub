/*
 * The options of the default `authClient` of the React and Svelte entries: the app's `auth.client.ts` with its parts,
 * at the Auth route below the base path of the build.
 */
import options, { extensions } from "#vitehub/auth/client"

import { applyAuthClientExtensions } from "../client-extension.ts"
import { resolveAuthMountPath } from "../application-path.ts"

import type { BetterAuthClientOptions } from "better-auth"

export function withDefaultBasePath<Option extends BetterAuthClientOptions>(options: Option | undefined): Option {
  // SAFETY: `basePath` is a Better Auth client option, so adding it changes no type of the client.
  return { basePath: resolveAuthMountPath("/api/auth"), ...options } as Option
}

export function registeredClientOptions(): BetterAuthClientOptions {
  return withDefaultBasePath(applyAuthClientExtensions(options, extensions))
}
