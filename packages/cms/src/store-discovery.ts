/*
 * Exposes static CMS discovery to tools that do not load Vite.
 * Callers supply a parser. Discovery never runs the Definition.
 */

import { cmsStoreSync } from "./build.ts"

export { cmsStoreSync }
