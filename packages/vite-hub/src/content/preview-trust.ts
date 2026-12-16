/**
 * The frame trust that `vite-hub/content/preview` adds to the Content preview plugin: the Console of this app may post
 * a preview frame from its own origin. `trustedFrameOrigins` of the app options replaces this default. The module reads
 * the Console origin on each call, so a test or a late Server Env value takes effect.
 */
import { configuredConsoleOrigin } from "@vite-hub/runtime/internal/console"

import type { ContentPreviewPluginOptions } from "@vite-hub/content/preview"

export function withConsoleFrameOrigin(options: ContentPreviewPluginOptions = {}): ContentPreviewPluginOptions {
  return { trustedFrameOrigins: () => [configuredConsoleOrigin()], ...options }
}
