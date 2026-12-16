import { defineContentPreviewPlugin as defineOwnerPreviewPlugin } from "@vite-hub/content/preview"
import { configuredConsoleOrigin } from "@vite-hub/runtime/internal/console"

import type { ContentPreviewHost, ContentPreviewHostLoader, ContentPreviewPluginOptions } from "@vite-hub/content/preview"

export * from "@vite-hub/content/preview"

/**
 * `defineContentPreviewPlugin` of `@vite-hub/content` with the Console of this app as a trusted frame origin, so a
 * Console on another origin shows the page preview beside the editor. Same-origin Consoles need no trust and are
 * unchanged. `trustedFrameOrigins` of the options replaces this default.
 */
export function defineContentPreviewPlugin(content: ContentPreviewHost | ContentPreviewHostLoader, options: ContentPreviewPluginOptions = {}): (nitroApp: unknown) => void {
  return defineOwnerPreviewPlugin(content, { trustedFrameOrigins: () => [configuredConsoleOrigin()], ...options })
}
