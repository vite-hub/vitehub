/** The key of the request runtime on the root of `defineContent({ tenants })`. It is registered, so a package finds it without importing Content. */
export const contentRequestRuntimeKey: unique symbol = Symbol.for("vitehub.content.request-runtime")

/** The app's Content as a built-in surface takes it: the runtime itself, or the root of `defineContent({ tenants })`. */
export type ContentHost<TRuntime> = TRuntime | { readonly [contentRequestRuntimeKey]: TRuntime }

/** The runtime whose reads use the tenant of the current request. Every built-in Content surface reads through it. */
export function contentRequestRuntime<TRuntime extends object>(content: ContentHost<TRuntime>): TRuntime {
  return contentRequestRuntimeKey in content ? content[contentRequestRuntimeKey] : content
}
