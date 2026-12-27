import { isObject } from "../object.ts"

/** The process slot where the Nitro plugin of `@vite-hub/analytics` puts the Analytics of the app. */
export const installedAnalyticsKey: symbol = Symbol.for("vitehub.analytics.installed")

/**
 * Records an event of a ViteHub package in the app's Analytics, and does nothing in an app without it. The package
 * does not depend on Analytics. The event name starts with `vitehub.`, which the browser route refuses, so a visitor
 * cannot send one. `track()` answers with a Result, so a store that fails does not reach the caller.
 */
export function recordPrimitiveEvent(name: string, props: Readonly<Record<string, string>>, event: unknown): void {
  const instance: unknown = Reflect.get(globalThis, installedAnalyticsKey)
  const track: unknown = isObject(instance) ? Reflect.get(instance, "track") : undefined
  if (typeof track === "function") track.call(instance, `vitehub.${name}`, props, { event })
}
