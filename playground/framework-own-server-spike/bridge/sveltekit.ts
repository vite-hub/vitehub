/**
 * SvelteKit part. The adapter is in the `vite-hub` package (`src/internal/framework-sveltekit.ts`) and has no public
 * entry yet, so this file loads the built module by path. It adds the dev half of `host.ts` to it. An app that only
 * builds can import the package file itself.
 */
import { frameworkHost } from "./host.ts"
import type * as Adapter from "../../../packages/vite-hub/src/internal/framework-sveltekit.ts"

const { vitehub: adapter }: typeof Adapter = await import(new URL("../node_modules/vite-hub/dist/internal/framework-sveltekit.js", import.meta.url).href)

export const vitehub = (options: Parameters<typeof frameworkHost>[0] = {}) => adapter(options, frameworkHost(options))
