declare module "#vitehub-ui-registry" {
  const registry: ReturnType<typeof import("./modules/vitehub-docs/ui-registry").uiRegistry>
  export default registry
}
