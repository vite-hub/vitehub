/**
 * Installs Vite's KV and Server Env modules in the native Channels runtime.
 * The dev server loads this entry before the first request, even in apps without adapters.
 */
export { installChannelServerEnv } from "../env/server-env.ts"
export { installChannelKV } from "../runtime/optional-kv.ts"
