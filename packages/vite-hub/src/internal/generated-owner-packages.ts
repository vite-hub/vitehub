/* Lists the owner packages that generated imports can use. */
import type frameworkPackageManifest from "../../package.json"

type FrameworkDependencyName = Extract<keyof typeof frameworkPackageManifest.dependencies | keyof typeof frameworkPackageManifest.peerDependencies, `@vite-hub/${string}`>

const generatedOwnerPackageAccess = {
  "@vite-hub/agent": true,
  "@vite-hub/analytics": true,
  "@vite-hub/auth": true,
  "@vite-hub/blob": true,
  "@vite-hub/bundle": false,
  "@vite-hub/browser": true,
  "@vite-hub/sandbox": true,
  "@vite-hub/channels": true,
  "@vite-hub/cli": false,
  "@vite-hub/cms": true,
  "@vite-hub/comments": true,
  "@vite-hub/compress": true,
  "@vite-hub/connections": true,
  "@vite-hub/content": true,
  "@vite-hub/daemon": true,
  "@vite-hub/database": true,
  "@vite-hub/choices": true,
  "@vite-hub/device": false,
  "@vite-hub/docs": true,
  "@vite-hub/email": true,
  "@vite-hub/env": true,
  "@vite-hub/forge": true,
  "@vite-hub/flags": true,
  "@vite-hub/forms": true,
  "@vite-hub/gateways": true,
  "@vite-hub/i18n": true,
  "@vite-hub/kv": true,
  "@vite-hub/markdown-template": true,
  "@vite-hub/mcp": true,
  "@vite-hub/payments": true,
  "@vite-hub/quotas": true,
  "@vite-hub/presets": true,
  "@vite-hub/queue": true,
  "@vite-hub/rate-limit": true,
  "@vite-hub/realtime": true,
  "@vite-hub/runtime": true,
  "@vite-hub/schedule": true,
  "@vite-hub/search": true,
  "@vite-hub/shell": true,
  "@vite-hub/source": true,
  "@vite-hub/sync": true,
  "@vite-hub/ui": true,
  "@vite-hub/web-container": false,
  "@vite-hub/webhooks": true,
  "@vite-hub/workflow": true,
  "@vite-hub/workspace": true,
} satisfies Record<FrameworkDependencyName, boolean>

export const generatedOwnerPackageNames = Object.entries(generatedOwnerPackageAccess)
  .filter(([, allowed]) => allowed)
  .map(([name]) => name)
