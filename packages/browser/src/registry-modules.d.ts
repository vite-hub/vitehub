declare module "#vitehub/browser/registry" {
  export interface BrowserDefinitionModules {}

  const registry: import("./types.ts").BrowserDefinitionRegistry
  export default registry
}

declare module "#vitehub/browser/runtime" {
  export const loadCloudflarePlaywright: (() => Promise<import("./internal/cloudflare-provider.ts").CloudflarePlaywrightDriver>) | undefined
  export const loadHostDriver: (() => Promise<typeof import("./internal/host-driver.ts").hostBrowserDriver>) | undefined

  const config: import("./types.ts").BrowserRuntimeConfig
  export default config
}

declare module "#vitehub/browser/availability" {
  const availability: import("./types.ts").BrowserAvailability
  export default availability
}

declare module "#vitehub/browser/chromium" {
  export const loadChromium: typeof import("./internal/chromium.ts").loadChromium
}

declare module "#vitehub/browser/local" {
  export const localBrowser: typeof import("./providers/local.ts").localBrowser
}
