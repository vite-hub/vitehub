export type JustBashBrowserModule = typeof import("just-bash/browser")
export type JustBashInstance = InstanceType<JustBashBrowserModule["Bash"]>

let justBashBrowserPromise: Promise<JustBashBrowserModule> | undefined

export function loadJustBashBrowser(): Promise<JustBashBrowserModule> {
  justBashBrowserPromise ??= import("just-bash/browser").catch((error: unknown) => {
    justBashBrowserPromise = undefined
    throw error
  })
  return justBashBrowserPromise
}
