import { registerHooks } from "node:module"

import { expect, it, onTestFinished } from "vitest"

import { workflowErrorDiagnostics } from "../src/error-diagnostics.ts"
import { hasVercelNativeWorkflowEntry } from "../src/internal/vite-build.ts"

function hidePackage(packageName: string) {
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier !== packageName && !specifier.startsWith(`${packageName}/`)) return nextResolve(specifier, context)
      throw Object.assign(new Error(`Cannot find module '${specifier}'`), { code: "MODULE_NOT_FOUND" })
    },
  })
  return () => hooks.deregister()
}

it("stops the Vercel build with a coded error when the app did not install the Workflow DevKit", async () => {
  const restore = hidePackage("workflow")
  let error: unknown
  try {
    hasVercelNativeWorkflowEntry(["/app/.vitehub/workflow/vercel-native/recap.ts"])
  }
  catch (caught) {
    error = caught
  }
  finally {
    restore()
  }
  expect(workflowErrorDiagnostics.WORKFLOW_R0006.is(error)).toBe(true)
  expect(error).toHaveProperty("message", expect.stringContaining("Install them in your app with: pnpm add workflow @workflow/builders"))
})

it("detects the generated entries when the Workflow DevKit is installed", () => {
  expect(hasVercelNativeWorkflowEntry(["/app/.vitehub/workflow/vercel-native/recap.ts"])).toBe(true)
})

it("does not ask for the Workflow DevKit when the build generated no entry", () => {
  const restore = hidePackage("workflow")
  onTestFinished(() => restore())
  expect(hasVercelNativeWorkflowEntry([])).toBe(false)
})
